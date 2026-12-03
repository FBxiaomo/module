/**
 * Module — 纯静态 AI 额度面板
 * ---------------------------------------------------------------
 * 没有服务端。浏览器直接调用各家服务的余额接口（实测均允许跨域），
 * 凭证加密存在本机。部署在 GitHub Pages 只是把这份程序发给所有人，
 * 每个访问者的数据互不相通。
 */

import { ADAPTERS, byId, CATEGORY_LABEL } from './adapters/index.js';
import {
  loadState,
  saveState,
  encryptText,
  decryptText,
  maskKey,
  loadHistory,
  pushHistory,
  clearHistory,
  exportSnapshot,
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

/* ---------------- 拉取流程 ---------------- */

/** 把一家服务的查询包成统一的 result，异常也变成 result 而不是抛出 */
async function runOne(adapter, apiKey) {
  const started = Date.now();
  try {
    const r = await adapter.fetchQuota(apiKey);
    return {
      id: adapter.id,
      name: adapter.name,
      vendor: adapter.vendor,
      category: adapter.category,
      latency: Date.now() - started,
      fetchedAt: Date.now(),
      ...r,
    };
  } catch (err) {
    return {
      id: adapter.id,
      name: adapter.name,
      vendor: adapter.vendor,
      category: adapter.category,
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
    const confs = state.stored.providers;
    const active = Object.entries(confs).filter(([, c]) => c && c.enabled && c.key);

    if (!active.length) {
      state.results = [];
      renderCards();
      $('#brandSub').textContent = '等待配置';
      return;
    }

    // 并发但限制在 4 个以内，避免一瞬间打满
    const jobs = active.map(([id, c]) => ({ adapter: byId[id], conf: c })).filter((j) => j.adapter);
    const results = [];
    for (let i = 0; i < jobs.length; i += 4) {
      const slice = jobs.slice(i, i + 4);
      const batch = await Promise.all(
        slice.map(async ({ adapter, conf }) => {
          const key = await decryptText(conf.key);
          if (!key) {
            return {
              id: adapter.id, name: adapter.name, vendor: adapter.vendor,
              category: adapter.category, ok: false, code: 'NO_KEY',
              error: '本机密钥丢失，无法解密已保存的 Key，请重新填写',
              latency: 0, fetchedAt: Date.now(),
            };
          }
          return runOne(adapter, key);
        })
      );
      results.push(...batch);
    }

    // 按 catalog 顺序排列，保证卡片位置稳定
    const order = ADAPTERS.map((a) => a.id);
    results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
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
  const W = 84;
  const H = 22;
  const pad = 2.5;

  const d = pts.map((p, i) => {
    const x = (i / (pts.length - 1)) * W;
    const y = H - pad - ((p.v - min) / span) * (H - pad * 2);
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  return `<svg class="spark" viewBox="0 0 ${W} ${H}" fill="none" aria-hidden="true">
    <path d="${d}" stroke="#09090b" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round" opacity="0.75"/>
  </svg>`;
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
  if (code === 'AUTH' || /鉴权|unauthor|invalid.*key|token/i.test(msg)) return '凭证无效';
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
          <h3 class="title">${name}<span class="dash">—</span><span class="sub">${vendor}</span></h3>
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

  const stats = (r.metrics || []).map((m) => `
    <div class="stat"><span>${esc(m.label)}</span><b>${esc(m.value)}${m.unit ? ` ${esc(m.unit)}` : ''}</b></div>
  `).join('');

  let barHtml = '';
  if (r.progress && r.progress.limit > 0) {
    const pct = Math.min(100, Math.max(0, (r.progress.used / r.progress.limit) * 100));
    barHtml = `
      <div class="bar ${pct >= 85 ? 'is-warn' : ''}"><i style="width:${pct}%"></i></div>
      <div class="bar-label"><span>${esc(r.progress.label || '使用率')}</span><span>${pct.toFixed(1)}%</span></div>`;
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
        <h3 class="title">${name}<span class="dash">—</span><span class="sub">${vendor}</span></h3>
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
    return `${r.name} ${r.vendor || ''}`.toLowerCase().includes(q);
  });
}

/** 当前栅格上限列数，要和 CSS 断点保持一致 */
function columnCount() {
  if (window.matchMedia('(max-width: 620px)').matches) return 1;
  if (window.matchMedia('(max-width: 880px)').matches) return 2;
  if (window.matchMedia('(max-width: 1180px)').matches) return 3;
  return 4;
}

/**
 * 卡片数不足以铺满一整行时，让卡片平分整行，而不是留出带分隔线的空列。
 */
function applyGridLayout(grid, count) {
  const max = columnCount();
  const cols = Math.min(max, Math.max(1, count));
  grid.style.setProperty('--cols', String(cols));
  grid.classList.toggle('grid--tight', cols < max);
  grid.classList.toggle('grid--single', cols === 1);
}

function renderCards() {
  const grid = $('#grid');
  const empty = $('#emptyState');
  const list = visibleResults();

  const total = state.results.length;
  $('#countLabel').textContent = total === 0
    ? '0 个服务商'
    : list.length === total
      ? `${total} 个服务商`
      : `${list.length} / ${total} 个服务商`;

  if (!list.length) {
    grid.innerHTML = '';
    grid.style.removeProperty('--cols');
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
  applyGridLayout(grid, list.length);
  grid.innerHTML = list.map(cardHtml).join('');
}

/* ---------------- 设置抽屉 ---------------- */

function renderProviderList() {
  const wrap = $('#providerList');
  wrap.innerHTML = ADAPTERS.map((item) => {
    const conf = state.stored.providers[item.id] || {};
    const has = !!conf.key;
    const statusCls = has ? 'on' : 'off';
    const statusText = has ? (conf.enabled ? '启用' : '停用') : '未配置';

    return `
      <div class="provider-item" data-id="${esc(item.id)}">
        <div class="provider-top">
          <span class="provider-name">${esc(item.name)}</span>
          <span class="provider-vendor">${esc(item.vendor)}</span>
          <span class="provider-status ${statusCls}">${statusText}</span>
        </div>
        <div class="provider-form">
          <input type="password" class="key-input" placeholder="${has ? esc(conf.keyMask || '已配置') : esc(item.keyHint || 'API Key')}" autocomplete="off" spellcheck="false" />
          <button class="btn btn-primary btn-sm" data-act="save">保存</button>
        </div>
        <div class="provider-actions">
          ${item.consoleUrl ? `<a class="link" href="${esc(item.consoleUrl)}" target="_blank" rel="noreferrer noopener">获取 Key</a>` : '<span></span>'}
          <span class="spacer"></span>
          ${has ? `<button class="btn btn-outline btn-sm" data-act="toggle">${conf.enabled ? '停用' : '启用'}</button>
                   <button class="btn btn-outline btn-sm" data-act="delete">删除</button>` : ''}
        </div>
      </div>`;
  }).join('');
}

async function handleProviderAction(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const item = btn.closest('.provider-item');
  const id = item.dataset.id;
  const act = btn.dataset.act;
  const providers = state.stored.providers;

  try {
    if (act === 'save') {
      const input = item.querySelector('.key-input');
      const val = input.value.trim();
      if (!val) { toast('先填一个 API Key', true); return; }
      btn.disabled = true;
      providers[id] = {
        enabled: true,
        key: await encryptText(val),
        keyMask: maskKey(val),
      };
      saveState(state.stored);
      input.value = '';
      renderProviderList();
      toast('已保存，正在拉取额度');
      await loadQuota();
    }

    if (act === 'toggle') {
      if (providers[id]) providers[id].enabled = !providers[id].enabled;
      saveState(state.stored);
      renderProviderList();
      await loadQuota();
    }

    if (act === 'delete') {
      if (!confirm('删除后需要重新填 Key，确定吗？')) return;
      delete providers[id];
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
  // 备份里不含明文 Key，只能恢复设置与历史；Key 需要重填
  if (data.settings?.refreshInterval) {
    state.stored.settings.refreshInterval = data.settings.refreshInterval;
  }
  saveState(state.stored);
  if (data.history) {
    localStorage.setItem('module.history.v1', JSON.stringify(data.history));
    state.history = data.history;
  }
  $('#refreshInterval').value = state.stored.settings.refreshInterval;
  renderCards();
  toast('已导入（Key 需重新填写）');
}

/* ---------------- 事件绑定 ---------------- */

$('#refreshBtn').addEventListener('click', () => loadQuota());

$('#settingsBtn').addEventListener('click', openDrawer);
$('#emptySettingsBtn').addEventListener('click', openDrawer);
$('#closeDrawer').addEventListener('click', closeDrawer);
$('#drawerMask').addEventListener('click', closeDrawer);

$('#providerList').addEventListener('click', handleProviderAction);
$('#providerList').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('key-input')) {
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
  renderCards();
});

$('#refreshInterval').addEventListener('change', (e) => {
  const v = Number(e.target.value);
  if (!Number.isFinite(v) || v < 15) { e.target.value = 60; return; }
  state.stored.settings.refreshInterval = v;
  saveState(state.stored);
  startAutoRefresh();
  toast('已更新刷新间隔');
});

$('#exportBtn').addEventListener('click', () => {
  downloadJson(exportSnapshot(state.stored), `module-backup-${Date.now()}.json`);
  toast('已导出（不含 Key）');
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
  toast('已清空');
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDrawer();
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

let lastCols = columnCount();
window.addEventListener('resize', () => {
  const c = columnCount();
  if (c !== lastCols) {
    lastCols = c;
    renderCards();
  }
});

/* ---------------- 起飞 ---------------- */

function boot() {
  renderProviderList();
  $('#refreshInterval').value = state.stored.settings.refreshInterval;

  const configured = Object.values(state.stored.providers).filter((c) => c && c.key).length;
  $('#brandSub').textContent = configured ? `${configured} 个已配置` : '等待配置';
  renderCards();
  loadQuota();
  startAutoRefresh();
}

boot();
