/**
 * Module — 纯静态 AI 额度面板
 * ---------------------------------------------------------------
 * 没有服务端。浏览器直接调用各家服务的余额接口（实测均允许跨域），
 * 凭证加密存在本机。部署在 GitHub Pages 只是把这份程序发给所有人，
 * 每个访问者的数据互不相通。
 */

import { ADAPTERS, byId, CATEGORY_LABEL } from './adapters/index.js';
import { setProxyContext } from './adapters/_base.js';
import {
  loadState,
  saveState,
  encryptText,
  decryptText,
  deobfuscateKey,
  maskKey,
  loadHistory,
  pushHistory,
  clearHistory,
  exportSnapshot,
  newAccountId,
} from './storage.js';

/* ---------------- 基础工具 ---------------- */

const $ = (sel) => document.querySelector(sel);

const state = {
  stored: loadState(),
  results: [],
  history: loadHistory(),
  loading: false,
  refreshAt: 0,
  timer: null,
  filter: { q: '', cat: 'all' },
};

const CAT_LABEL = CATEGORY_LABEL;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function timeAgo(ts) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 10) return '刚刚';
  if (s < 60) return `${s} 秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

let toastTimer = null;
function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', isErr);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------------- 主题（系统 / 浅色 / 深色） ---------------- */

const darkMq = window.matchMedia('(prefers-color-scheme: dark)');

/** 用户偏好：'system' | 'light' | 'dark'；存储里空串视为 system */
function savedTheme() {
  const t = state.stored.settings.theme;
  return t === 'dark' || t === 'light' ? t : 'system';
}

/** 偏好 → 实际生效的深浅；system 时看系统当前值 */
function resolvedTheme(pref = savedTheme()) {
  return pref === 'dark' || (pref === 'system' && darkMq.matches) ? 'dark' : 'light';
}

function applyTheme(pref = savedTheme()) {
  const resolved = resolvedTheme(pref);
  document.documentElement.dataset.theme = resolved;
  // 三段式切换按钮的按下态
  for (const btn of document.querySelectorAll('#themeToggle [data-theme-option]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.themeOption === pref));
  }
  // 系统选项的提示带上当前实际生效的深浅
  document.querySelector('#themeToggle [data-theme-option="system"]')
    ?.setAttribute('title', `系统（当前${resolvedTheme('system') === 'dark' ? '深色' : '浅色'}）`);
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'dark' ? '#09090b' : '#fafafa');
}

function setThemePreference(pref) {
  if (pref !== 'system' && pref !== 'light' && pref !== 'dark') return;
  // system 不落盘，等价于「跟随系统」
  state.stored.settings.theme = pref === 'system' ? '' : pref;
  saveState(state.stored);
  applyTheme(pref);
}

// 偏好为 system 时，跟随系统深浅色实时变化
darkMq.addEventListener('change', () => applyTheme());

/* ---------------- 拉取流程 ---------------- */

/** 把一家服务的查询包成统一的 result，异常也变成 result 而不是抛出 */
async function runOne(adapter, apiKey, base = {}) {
  const started = Date.now();
  const identity = {
    id: base.id || adapter.id,
    providerId: base.providerId || adapter.id,
    accountLabel: base.accountLabel || '',
    name: adapter.name,
    vendor: adapter.vendor,
    category: adapter.category,
  };
  try {
    // fields = 账号级参数（自定义接口的 URL / 路径等，明文存储，不是机密）
    const r = await adapter.fetchQuota(apiKey, base.fields || {});
    return {
      ...identity,
      latency: Date.now() - started,
      fetchedAt: Date.now(),
      ...r,
    };
  } catch (err) {
    return {
      ...identity,
      ok: false,
      code: err.code || 'FETCH_FAILED',
      error: err.message || String(err),
      raw: err.raw,
      latency: Date.now() - started,
      fetchedAt: Date.now(),
    };
  }
}

async function loadQuota() {
  if (state.loading) return;
  state.loading = true;
  const btn = $('#refreshBtn');
  btn.disabled = true;
  btn.querySelector('svg')?.classList.add('spin');

  try {
    // 展开成「账号」粒度：一个服务商下每个启用的账号各拉一次、各出一张卡
    const jobs = [];
    for (const [pid, conf] of Object.entries(state.stored.providers || {})) {
      const adapter = byId[pid];
      if (!adapter) continue;
      for (const acc of conf.accounts || []) {
        if (acc && acc.enabled !== false && acc.key) jobs.push({ adapter, acc });
      }
    }

    if (!jobs.length) {
      state.results = [];
      renderCards();
      $('#brandSub').textContent = '等待配置';
      return;
    }

    const results = [];
    for (let i = 0; i < jobs.length; i += 4) {
      const slice = jobs.slice(i, i + 4);
      const batch = await Promise.all(
        slice.map(async ({ adapter, acc }) => {
          const key = await decryptText(acc.key);
          const base = {
            id: acc.id,             // 卡片唯一标识 = 账号 id
            providerId: adapter.id, // 服务商标识，用于排序与筛选
            accountLabel: acc.label || '',
            name: adapter.name,
            vendor: adapter.vendor,
            category: adapter.category,
            fields: acc.fields || {}, // adapter 声明了 accountFields 时才有内容
          };
          if (!key && !adapter.allowEmptyKey) {
            return {
              ...base, ok: false, code: 'NO_KEY',
              error: '本机密钥丢失，无法解密已保存的 Key，请重新填写',
              latency: 0, fetchedAt: Date.now(),
            };
          }
          return runOne(adapter, key, base);
        })
      );
      results.push(...batch);
    }

    // 按 catalog 顺序排列，同一服务商的多个账号排在一起，保证卡片位置稳定
    const order = ADAPTERS.map((a) => a.id);
    results.sort((a, b) => order.indexOf(a.providerId) - order.indexOf(b.providerId));
    state.results = results;

    state.history = pushHistory(results);
    renderCards();

    const okCount = results.filter((r) => r.ok).length;
    $('#brandSub').textContent = `${okCount}/${results.length} 正常`;
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.loading = false;
    btn.disabled = false;
    btn.querySelector('svg')?.classList.remove('spin');
    state.refreshAt = Date.now() + state.stored.settings.refreshInterval * 1000;
  }
}

/* ---------------- 卡片渲染 ---------------- */

const CORNERS =
  '<span class="corner one"></span><span class="corner two"></span>' +
  '<span class="corner three"></span><span class="corner four"></span>';

function sparkline(points) {
  if (!points || points.length < 2) return '';
  const pts = points.slice(-48);
  const vals = pts.map((p) => p.v);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || Math.abs(max) || 1;
  const W = 64;
  const H = 16;
  const pad = 2;

  const d = pts.map((p, i) => {
    const x = (i / (pts.length - 1)) * W;
    const y = H - pad - ((p.v - min) / span) * (H - pad * 2);
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return `<svg class="spark" viewBox="0 0 ${W} ${H}" fill="none" aria-hidden="true">
    <path d="${d}" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round" opacity="0.75"/>
  </svg>`;
}

/** 按账号 id 反查存储里的账号配置（读订阅记录用） */
function findAccount(id) {
  for (const conf of Object.values(state.stored.providers || {})) {
    for (const acc of conf.accounts || []) {
      if (acc && acc.id === id) return acc;
    }
  }
  return null;
}

/** 订阅记录 → 卡片上的一行指标；没记录返回 null */
function planRowOf(acc) {
  const p = acc?.plan;
  if (!p || typeof p.price !== 'number') return null;
  let value = `${formatPlanPrice(p)}/月`;
  if (p.renewAt) {
    const d = new Date(`${p.renewAt}T00:00:00`);
    if (!Number.isNaN(d.getTime())) {
      const days = Math.ceil((d.getTime() - Date.now()) / 86_400_000);
      const dateText = `${d.getMonth() + 1}月${d.getDate()}日`;
      value += days > 0 ? ` · ${dateText}续费（${days} 天）`
        : days === 0 ? ' · 今天续费'
        : ` · ${dateText}已到期`;
    }
  }
  return { label: '订阅', value };
}

function statusOf(r) {
  if (!r.ok) return { text: '失败', cls: 'is-err' };
  if (r.level === 'warn') return { text: '限流', cls: 'is-warn' };
  return { text: '正常', cls: '' };
}

/** 把错误归类成一句人话，显示在错误卡片的大位置 */
function errKindOf(r) {
  const code = String(r.code || '').toUpperCase();
  const msg = String(r.error || '');
  // CORS 要排在 NETWORK 之前：这个原因更需要说清楚，不能笼统说成「连接失败」
  if (code === 'CORS_BLOCKED') return '接口未开放跨域';
  if (code === 'PROXY') return '代理不可用';
  if (code === 'NO_PLAN') return '无生效套餐';
  if (code === 'NO_ENTITLEMENT') return '无订阅权限';
  // 排除 NO_PLAN 的场景后再判 AUTH，避免把「没套餐」误报成「凭证无效」
  if (code === 'AUTH' || (/鉴权|unauthor|invalid.*key/i.test(msg) && !/no active token plan/i.test(msg))) return '凭证无效';
  if (code === 'NO_KEY' || /未配置|没有.*key/i.test(msg)) return '尚未配置';
  if (code === 'RATE_LIMIT' || /限流|rate.?limit|429/i.test(msg)) return '触发限流';
  if (code === 'NETWORK' || /网络|timeout|fetch|ENOTFOUND|ECONN/i.test(msg)) return '连接失败';
  if (code === 'HTTP' || /HTTP\s*\d{3}/i.test(msg)) return '接口报错';
  return '拉取失败';
}

function cardHtml(r) {
  const hist = state.history[r.id] || [];
  const cat = CAT_LABEL[r.category] || '按量计费';
  const name = esc(r.name);
  const vendor = esc(r.vendor || '');

  // 同一服务商挂了多个账号时，标题里带上账号名以示区分；只有一个账号就不必占位
  const multiAccount = state.results.filter((x) => x.providerId === r.providerId).length > 1;
  const accountTag = multiAccount && r.accountLabel
    ? `<span class="acct">${esc(r.accountLabel)}</span>`
    : '';

  if (!r.ok) {
    const rawBlock = r.raw
      ? `<details class="raw"><summary>原始返回</summary><pre>${esc(JSON.stringify(r.raw, null, 2))}</pre></details>`
      : '';
    const errKind = errKindOf(r);
    return `
      <article class="card is-error" data-id="${esc(r.id)}">
        ${CORNERS}
        <div class="media">
          <div class="media-top"><span class="badge is-err">失败</span></div>
          <div class="figure">
            <div class="err-kind">${esc(errKind)}</div>
            <div class="err-msg">${esc(r.error)}</div>
          </div>
        </div>
        <div class="card-body">
          <h3 class="title">${name}${accountTag}<span class="dash">—</span><span class="sub">${vendor}</span></h3>
          <div class="meta">${cat} · ${esc(r.code || 'ERROR')} · ${timeAgo(r.fetchedAt)}</div>
          <div class="stats">
            <div class="stat"><span>操作</span><button class="link" data-retry="${esc(r.id)}">重新拉取</button></div>
          </div>
          ${rawBlock}
        </div>
      </article>`;
  }

  const h = r.headline || {};
  const isMoney = ['CNY', 'USD', 'EUR'].includes(h.unit);
  const valueText = h.display ?? (typeof h.value === 'number' ? h.value.toFixed(2) : '—');
  const needUnit = h.unit && !isMoney && !String(valueText).includes(h.unit);
  const unitHtml = needUnit ? `<span class="unit">${esc(h.unit)}</span>` : '';
  const st = statusOf(r);

  const planRow = planRowOf(findAccount(r.id));
  const stats = [...(r.metrics || []), ...(planRow ? [planRow] : [])].map((m) => `
    <div class="stat"><span>${esc(m.label)}</span><b>${esc(m.value)}${m.unit ? ` ${esc(m.unit)}` : ''}</b></div>
  `).join('');

  // 额度条统一显示「剩余」：接口只给 used/limit 的，在这里自行换算成剩余比例。
  // 填充条也按剩余比例画，数值与视觉方向保持一致；剩余少时才告警。
  let barHtml = '';
  if (r.progress && r.progress.limit > 0) {
    const limit = Number(r.progress.limit);
    const used = Math.min(limit, Math.max(0, Number(r.progress.used) || 0));
    const remainPct = Math.min(100, Math.max(0, ((limit - used) / limit) * 100));
    const label = r.progress.label ? `${r.progress.label}剩余` : '额度剩余';
    barHtml = `
      <div class="bar ${remainPct <= 15 ? 'is-warn' : ''}"><i style="width:${remainPct}%"></i></div>
      <div class="bar-label"><span>${esc(label)}</span><span>${remainPct.toFixed(1)}%</span></div>`;
  }

  return `
    <article class="card" data-id="${esc(r.id)}">
      ${CORNERS}
      <div class="media">
        <div class="media-top">
          <span class="badge ${st.cls}">${st.text}</span>
          ${sparkline(hist)}
        </div>
        <div class="figure">
          <div class="num">${esc(valueText)}${unitHtml}</div>
          <div class="num-label">${esc(h.label || '')}</div>
        </div>
      </div>
      <div class="card-body">
        <h3 class="title">${name}${accountTag}<span class="dash">—</span><span class="sub">${vendor}</span></h3>
        <div class="meta">${cat} · ${timeAgo(r.fetchedAt)} · ${r.latency ?? 0}MS</div>
        ${stats ? `<div class="stats">${stats}</div>` : ''}
        ${barHtml}
        ${r.note ? `<div class="note">${esc(r.note)}</div>` : ''}
      </div>
    </article>`;
}

function visibleResults() {
  const q = state.filter.q.trim().toLowerCase();
  return state.results.filter((r) => {
    if (state.filter.cat !== 'all' && r.category !== state.filter.cat) return false;
    if (!q) return true;
    return `${r.name} ${r.vendor || ''} ${r.accountLabel || ''}`.toLowerCase().includes(q);
  });
}

function renderCards() {
  const grid = $('#grid');
  const empty = $('#emptyState');
  const list = visibleResults();

  const total = state.results.length;
  // 卡片数按「账号」算，服务商数单独统计，多账号时两个数字才说得清
  const providerCount = new Set(state.results.map((r) => r.providerId)).size;
  const listProviders = new Set(list.map((r) => r.providerId)).size;
  const cardText = (n) => (n === 1 ? '1 张卡' : `${n} 张卡`);
  $('#countLabel').textContent = total === 0
    ? '0 张卡'
    : list.length === total
      ? `${providerCount} 个服务商 · ${cardText(total)}`
      : `${listProviders} / ${providerCount} 个服务商 · ${cardText(list.length)}`;

  if (!list.length) {
    grid.innerHTML = '';
    empty.hidden = false;
    if (total === 0) {
      $('#emptyTitle').textContent = '还没有配置任何服务商';
      $('#emptyDesc').textContent = '点右上角设置，填入 API Key 就能看到余额。Key 只存在你这台设备上。';
      $('#emptySettingsBtn').hidden = false;
    } else {
      $('#emptyTitle').textContent = '没有匹配的服务商';
      $('#emptyDesc').textContent = '换个关键词，或者切回「全部」。';
      $('#emptySettingsBtn').hidden = true;
    }
    return;
  }

  empty.hidden = true;
  grid.innerHTML = list.map(cardHtml).join('');
}

/* ---------------- 设置抽屉 ---------------- */

function renderProviderList() {
  const wrap = $('#providerList');
  wrap.innerHTML = ADAPTERS.map((item) => {
    const conf = state.stored.providers[item.id] || { accounts: [] };
    const accounts = conf.accounts || [];
    const activeCount = accounts.filter((a) => a.enabled !== false).length;

    const statusCls = accounts.length ? 'on' : 'off';
    const statusText = accounts.length
      ? `${activeCount}/${accounts.length} 启用`
      : '未配置';

    // adapter 声明的账号级参数（目前只有自定义接口在用）：跟在 Key 输入框后面
    const extraInputs = (item.accountFields || []).map((f) => {
      if (f.type === 'select') {
        const opts = (f.options || []).map((o) => `<option value="${esc(o)}" ${o === f.default ? 'selected' : ''}>${esc(o)}</option>`).join('');
        return `<select class="field-input" data-field="${esc(f.name)}" aria-label="${esc(f.label)}">${opts}</select>`;
      }
      return `<input type="text" class="field-input" data-field="${esc(f.name)}" placeholder="${esc(f.label)}：${esc(f.placeholder || '')}" autocomplete="off" spellcheck="false" />`;
    }).join('');

    const rows = accounts.map((acc) => `
      <div class="account-row" data-acc="${esc(acc.id)}">
        <div class="account-main">
          <span class="account-label" title="${esc(acc.label || '')}">${esc(acc.label || '未命名账号')}</span>
          <span class="account-mask">${esc(acc.keyMask || '已配置')}</span>
          ${acc.plan && typeof acc.plan.price === 'number' ? `<span class="account-tag" title="订阅记录">${esc(formatPlanPrice(acc.plan))}/月</span>` : ''}
        </div>
        <div class="account-actions">
          <button class="btn btn-outline btn-sm" data-act="rename">改名</button>
          <button class="btn btn-outline btn-sm" data-act="plan" data-acc="${esc(acc.id)}">订阅</button>
          ${item.accountFields ? `<button class="btn btn-outline btn-sm" data-act="editfields" data-acc="${esc(acc.id)}">改配置</button>` : ''}
          <button class="btn btn-outline btn-sm" data-act="toggle" data-acc="${esc(acc.id)}">${acc.enabled !== false ? '停用' : '启用'}</button>
          <button class="btn btn-outline btn-sm" data-act="delete" data-acc="${esc(acc.id)}">删除</button>
        </div>
      </div>`).join('');

    return `
      <div class="provider-item" data-id="${esc(item.id)}">
        <div class="provider-top">
          <span class="provider-name">${esc(item.name)}</span>
          <span class="provider-vendor">${esc(item.vendor)}</span>
          <span class="provider-status ${statusCls}">${statusText}</span>
        </div>
        ${rows ? `<div class="account-list">${rows}</div>` : ''}
        <div class="provider-form ${extraInputs ? 'multi' : ''}">
          <input type="password" class="key-input" placeholder="${esc(item.keyHint || 'API Key')}" autocomplete="off" spellcheck="false" />
          ${extraInputs}
          <button class="btn btn-primary btn-sm" data-act="save">添加</button>
        </div>
        <div class="provider-actions">
          ${item.consoleUrl ? `<a class="link" href="${esc(item.consoleUrl)}" target="_blank" rel="noreferrer noopener">获取 Key</a>` : ''}
          ${item.helpHtml ? `<button type="button" class="link" data-act="help">填写教程</button>` : ''}
          ${!item.consoleUrl && !item.helpHtml ? '<span></span>' : ''}
          <span class="spacer"></span>
          ${accounts.length ? `<span class="hint-inline">同一家可加多个账号，各自出卡</span>` : ''}
        </div>
      </div>`;
  }).join('');
}

/** 订阅记录的价格展示：CNY/USD/EUR 用符号，其它币种带缩写 */
function formatPlanPrice(plan) {
  const sym = { CNY: '¥', USD: '$', EUR: '€' }[plan.currency] || `${plan.currency || ''} `;
  return `${sym}${plan.price}`;
}

async function handleProviderAction(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const item = btn.closest('.provider-item');
  const pid = item.dataset.id;
  const act = btn.dataset.act;
  const providers = state.stored.providers;
  const conf = providers[pid] || (providers[pid] = { accounts: [] });
  if (!Array.isArray(conf.accounts)) conf.accounts = [];

  try {
    // 教程弹窗（自定义余额接口等声明了 helpHtml 的 adapter）
    if (act === 'help') {
      const adapter = byId[pid];
      if (adapter?.helpHtml) openHelp(adapter);
      return;
    }

    if (act === 'save') {
      const input = item.querySelector('.key-input');
      const val = input.value.trim();
      const adapter = byId[pid];
      if (!val && !adapter?.allowEmptyKey) { toast('先填一个 API Key', true); return; }

      // 收集 adapter 声明的账号级参数（自定义接口的 URL / 路径等）
      let fields;
      if (adapter?.accountFields) {
        fields = {};
        for (const f of adapter.accountFields) {
          const el = item.querySelector(`[data-field="${f.name}"]`);
          fields[f.name] = String(el?.value ?? f.default ?? '').trim();
        }
        for (const f of adapter.accountFields) {
          if (f.required && !fields[f.name]) { toast(`「${f.label}」还没填`, true); return; }
        }
      }

      btn.disabled = true;
      const seq = conf.accounts.length + 1;
      conf.accounts.push({
        id: newAccountId(),
        label: `账号 ${seq}`,
        // 空令牌也照常加密存储（无鉴权接口），配 isEmpty 标记与「解密失败」区分
        key: await encryptText(val),
        keyMask: val ? maskKey(val) : '无需令牌',
        enabled: true,
        ...(fields ? { fields } : {}),
        ...(val ? {} : { isEmpty: true }),
      });
      saveState(state.stored);
      input.value = '';
      if (fields) {
        for (const el of item.querySelectorAll('.field-input')) {
          const f = adapter.accountFields.find((x) => x.name === el.dataset.field);
          el.value = f?.default ?? '';
        }
      }
      renderProviderList();
      toast('已添加，正在拉取额度');
      await loadQuota();
    }

    if (act === 'editfields') {
      const adapter = byId[pid];
      const row = btn.closest('.account-row');
      const acc = conf.accounts.find((a) => a.id === row.dataset.acc);
      if (!acc || !adapter?.accountFields) return;
      const fields = { ...(acc.fields || {}) };
      for (const f of adapter.accountFields) {
        const cur = fields[f.name] ?? f.default ?? '';
        const next = prompt(`${adapter.name} · ${f.label}\n（取消 = 保留当前值）`, cur);
        if (next === null) continue;
        fields[f.name] = next.trim();
      }
      for (const f of adapter.accountFields) {
        if (f.required && !fields[f.name]) { toast(`「${f.label}」不能为空，没有保存`, true); return; }
      }
      acc.fields = fields;
      saveState(state.stored);
      renderProviderList();
      toast('配置已更新，正在重新拉取');
      await loadQuota();
    }

    if (act === 'plan') {
      const row = btn.closest('.account-row');
      const acc = conf.accounts.find((a) => a.id === row.dataset.acc);
      if (!acc) return;
      const cur = acc.plan || {};
      const curPrice = typeof cur.price === 'number'
        ? `${cur.price}${cur.currency && cur.currency !== 'CNY' ? ` ${cur.currency}` : ''}`
        : '';
      const priceInput = prompt(
        '订阅月费：数字，可跟币种（如 99 或 99 USD）。\n留空并确定 = 清除订阅记录',
        curPrice
      );
      if (priceInput === null) return;
      const trimmed = priceInput.trim();
      if (!trimmed) {
        delete acc.plan;
        saveState(state.stored);
        renderProviderList();
        renderCards();
        toast('已清除订阅记录');
        return;
      }
      const m = trimmed.match(/^(\d+(?:\.\d+)?)\s*([A-Za-z]{2,8})?$/);
      if (!m) { toast('格式：数字，可跟币种，例如 99 或 99 USD', true); return; }
      const renewInput = prompt('续费/到期日期（YYYY-MM-DD，可留空）', cur.renewAt || '');
      if (renewInput === null) return;
      const renewAt = renewInput.trim();
      if (renewAt && !/^\d{4}-\d{2}-\d{2}$/.test(renewAt)) { toast('日期格式：YYYY-MM-DD', true); return; }
      acc.plan = { price: Number(m[1]), currency: (m[2] || 'CNY').toUpperCase(), renewAt };
      saveState(state.stored);
      renderProviderList();
      renderCards();
      toast('订阅记录已保存');
    }

    if (act === 'rename') {
      const row = btn.closest('.account-row');
      const acc = conf.accounts.find((a) => a.id === row.dataset.acc);
      if (!acc) return;
      const next = prompt('给这个账号起个名字', acc.label || '');
      if (next === null) return;
      const label = next.trim();
      if (!label) { toast('名字不能为空', true); return; }
      acc.label = label;
      saveState(state.stored);
      // 已渲染的结果里也同步改名，否则要等下次刷新卡片才变
      for (const r of state.results) {
        if (r.id === acc.id) r.accountLabel = label;
      }
      renderProviderList();
      renderCards();
    }

    if (act === 'toggle') {
      const acc = conf.accounts.find((a) => a.id === btn.dataset.acc);
      if (!acc) return;
      acc.enabled = acc.enabled === false;
      saveState(state.stored);
      renderProviderList();
      await loadQuota();
    }

    if (act === 'delete') {
      const id = btn.dataset.acc;
      const acc = conf.accounts.find((a) => a.id === id);
      if (!acc) return;
      if (!confirm(`删除账号「${acc.label || '未命名'}」？需要重新填 Key 才能恢复。`)) return;
      conf.accounts = conf.accounts.filter((a) => a.id !== id);
      if (!conf.accounts.length) delete providers[pid];
      saveState(state.stored);
      renderProviderList();
      state.results = state.results.filter((r) => r.id !== id);
      renderCards();
      toast('已删除');
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function openDrawer() {
  $('#drawer').hidden = false;
  $('#drawerMask').hidden = false;
}

function closeDrawer() {
  $('#drawer').hidden = true;
  $('#drawerMask').hidden = true;
}

/* ---------------- 教程弹窗 ---------------- */

/**
 * adapter 声明了 helpHtml（目前是自定义余额接口）才有入口。
 * helpHtml 是本仓库自己写的静态教程，与 index.html 同级信任，直接注入不过 esc。
 */
function openHelp(adapter) {
  $('#helpTitle').textContent = `${adapter.name} · 填写教程`;
  $('#helpBody').innerHTML = adapter.helpHtml;
  $('#helpModal').hidden = false;
  $('#helpMask').hidden = false;
}

function closeHelp() {
  $('#helpModal').hidden = true;
  $('#helpMask').hidden = true;
}

/* ---------------- 转发代理（可选，仅小米用） ---------------- */

function applyProxyContext() {
  setProxyContext({ url: state.stored.settings.proxyUrl || '' });
  const on = !!state.stored.settings.proxyUrl;
  const el = $('#proxyState');
  if (el) {
    el.textContent = on ? '已启用' : '未启用';
    el.classList.toggle('on', on);
  }
}

function saveProxyUrl() {
  const input = $('#proxyUrl');
  const raw = input.value.trim().replace(/\/+$/, '');
  if (raw && !/^https?:\/\//i.test(raw)) {
    toast('代理地址要以 http:// 或 https:// 开头', true);
    return;
  }
  state.stored.settings.proxyUrl = raw;
  saveState(state.stored);
  input.value = raw;
  applyProxyContext();
  toast(raw ? '已启用代理，正在重新拉取' : '已恢复直连');
  loadQuota();
}

/* ---------------- 自动刷新 ---------------- */

function startAutoRefresh() {
  clearInterval(state.timer);
  const iv = state.stored.settings.refreshInterval;
  state.refreshAt = Date.now() + iv * 1000;
  $('#countdown').textContent = `${iv}S`;
  state.timer = setInterval(() => {
    const left = Math.max(0, Math.round((state.refreshAt - Date.now()) / 1000));
    $('#countdown').textContent = left > 0 ? `${left}S` : '';
    if (left <= 0 && !state.loading) loadQuota();
  }, 1000);
}

/* ---------------- 备份导出 / 导入 ---------------- */

function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importJson(file) {
  const text = await file.text();
  const data = JSON.parse(text);
  if (data.app !== 'module') throw new Error('不是 Module 的备份文件');
  // 注意：故意不恢复 proxyUrl——别人的备份不该把请求改道到不受信任的代理。
  if (data.settings?.refreshInterval) {
    state.stored.settings.refreshInterval = data.settings.refreshInterval;
  }

  // 恢复账号：备份里的 Key 是固定口令加扰的（防君子不防小人），先解开成明文，
  // 再用本机的加密主密钥重新加密入库，「导出 → 换浏览器 → 导入」完整走通、无需输口令。
  // 账号 id 一并恢复，走势历史才能按 id 对上。
  let restoredKeys = false;
  let skipped = 0; // 备份里有 Key 但解不开的账号数
  if (data.providers && typeof data.providers === 'object') {
    const providers = {};
    for (const [pid, conf] of Object.entries(data.providers)) {
      if (!conf || !Array.isArray(conf.accounts)) continue;
      const accounts = [];
      for (const a of conf.accounts) {
        if (!a) continue;
        let plain = '';
        if (a.keyBox) {
          plain = await deobfuscateKey(a.keyBox); // v4：加扰 Key
          // 空令牌（无鉴权的自定义接口）是合法状态，别当成解密失败跳过
          if (!plain && !a.isEmpty) { skipped++; continue; }
        } else if (a.key) {
          plain = String(a.key); // v3：明文 Key（旧备份），继续兼容
        } else {
          continue; // v2：只有打码 Key，没有可恢复内容
        }
        accounts.push({
          id: a.id || newAccountId(),
          label: a.label || '',
          key: await encryptText(plain),
          keyMask: plain ? maskKey(plain) : '无需令牌',
          enabled: a.enabled !== false,
          // v5：账号级参数（自定义接口的 URL/路径）与订阅记录一并恢复
          ...(a.fields && typeof a.fields === 'object' ? { fields: a.fields } : {}),
          ...(a.plan && typeof a.plan === 'object' ? { plan: a.plan } : {}),
          ...(a.isEmpty && !plain ? { isEmpty: true } : {}),
        });
      }
      if (accounts.length) providers[pid] = { accounts };
    }
    if (Object.keys(providers).length) {
      // 备份里有可恢复的 Key：整体替换，以备份为准
      state.stored.providers = providers;
      state.results = []; // 旧账号的卡片结果立即作废，等 loadQuota 重拉
      restoredKeys = true;
    }
    // 一个 Key 都解不开时不动现有账号，避免导入把 Key 清掉
  }

  saveState(state.stored);
  if (data.history) {
    localStorage.setItem('module.history.v1', JSON.stringify(data.history));
    state.history = data.history;
  }
  $('#refreshInterval').value = state.stored.settings.refreshInterval;
  renderProviderList();
  renderCards();
  if (restoredKeys) loadQuota(); // 拉一次余额，卡片立即有数据
  if (restoredKeys && !skipped) {
    toast('已导入：账号、Key、设置与历史全部恢复');
  } else if (restoredKeys) {
    toast(`已导入，但备份里 ${skipped} 个账号的 Key 解不开，已跳过`, true);
  } else if (skipped) {
    toast('导入失败：备份里的 Key 全部解不开（文件损坏或版本不符），账号未动', true);
  } else {
    toast('已导入设置与历史（备份不含可恢复的 Key，账号未动）');
  }
}

/* ---------------- 事件绑定 ---------------- */

$('#refreshBtn').addEventListener('click', () => loadQuota());

$('#themeToggle').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-theme-option]');
  if (btn) setThemePreference(btn.dataset.themeOption);
});
$('#settingsBtn').addEventListener('click', openDrawer);
$('#emptySettingsBtn').addEventListener('click', openDrawer);
$('#closeDrawer').addEventListener('click', closeDrawer);
$('#drawerMask').addEventListener('click', closeDrawer);
$('#helpClose').addEventListener('click', closeHelp);
$('#helpMask').addEventListener('click', closeHelp);

$('#providerList').addEventListener('click', handleProviderAction);
$('#providerList').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.target.classList.contains('key-input') || e.target.classList.contains('field-input'))) {
    e.preventDefault();
    e.target.closest('.provider-item').querySelector('[data-act="save"]').click();
  }
});

$('#grid').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-retry]');
  if (!btn) return;
  btn.textContent = '拉取中';
  loadQuota();
});

$('#chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  state.filter.cat = chip.dataset.cat;
  for (const c of document.querySelectorAll('.chip')) c.classList.toggle('is-active', c === chip);
  renderCards();
});

$('#searchInput').addEventListener('input', (e) => {
  state.filter.q = e.target.value;
  $('#searchClear').hidden = !e.target.value;
  renderCards();
});

$('#searchClear').addEventListener('click', () => {
  const input = $('#searchInput');
  input.value = '';
  state.filter.q = '';
  $('#searchClear').hidden = true;
  renderCards();
  input.focus();
});

$('#refreshInterval').addEventListener('change', (e) => {
  const v = Number(e.target.value);
  if (!Number.isFinite(v) || v < 15) { e.target.value = 60; return; }
  state.stored.settings.refreshInterval = v;
  saveState(state.stored);
  startAutoRefresh();
  toast('已更新刷新间隔');
});

$('#proxySave').addEventListener('click', saveProxyUrl);
$('#proxyUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveProxyUrl(); }
});

$('#exportBtn').addEventListener('click', async () => {
  try {
    const snap = await exportSnapshot(state.stored);
    downloadJson(snap, `module-backup-${Date.now()}.json`);
    toast('已导出（Key 已混淆存储，请妥善保管）');
  } catch (err) {
    toast(`导出失败：${err.message}`, true);
  }
});

$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    await importJson(file);
  } catch (err) {
    toast(`导入失败：${err.message}`, true);
  } finally {
    e.target.value = '';
  }
});

$('#clearBtn').addEventListener('click', async () => {
  if (!confirm('会清空所有 Key、设置和走势历史，且无法恢复。确定吗？')) return;
  localStorage.removeItem('module.state.v1');
  clearHistory();
  state.stored = loadState();
  state.results = [];
  state.history = {};
  renderProviderList();
  renderCards();
  $('#refreshInterval').value = state.stored.settings.refreshInterval;
  $('#proxyUrl').value = state.stored.settings.proxyUrl || '';
  applyProxyContext();
  // 主题偏好也被一并清掉，回到跟随系统
  applyTheme();
  toast('已清空');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // 教程弹窗压在抽屉之上：先关弹窗，下一次 Esc 才关抽屉
    if (!$('#helpModal').hidden) closeHelp();
    else closeDrawer();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    $('#searchInput').focus();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() > state.refreshAt && !state.loading) {
    loadQuota();
  }
});

/* ---------------- 起飞 ---------------- */

function boot() {
  applyTheme();
  renderProviderList();
  $('#refreshInterval').value = state.stored.settings.refreshInterval;
  $('#proxyUrl').value = state.stored.settings.proxyUrl || '';
  applyProxyContext();

  const configured = Object.values(state.stored.providers)
    .flatMap((c) => c.accounts || [])
    .filter((a) => a && a.key).length;
  $('#brandSub').textContent = configured ? `${configured} 个账号` : '等待配置';
  renderCards();
  loadQuota();
  startAutoRefresh();
}

boot();
