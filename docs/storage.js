/**
 * 本地存储层（纯浏览器，无服务端）
 * ---------------------------------------------------------------
 * 数据全部存在访问者自己的 localStorage 里，不上传任何地方。
 * 面板托管在 GitHub Pages 只是「发一份程序」，每个人的数据是各自独立的。
 *
 * 安全说明（必须对用户诚实）：
 *   - API Key 用 AES-GCM 加密后存储，密钥由浏览器随机生成、同样存在本机。
 *     这能防止「别人翻你的 localStorage 直接看到明文」，但挡不住能在这台机器上
 *     执行 JS 的攻击者，也挡不住你自己被骗着粘贴 Key。
 *   - 所以：不要用主账号的 Key，尽量给面板创建一个只读/限额的专用 Key。
 */

const LS_KEY = 'module.state.v1';
const LS_HISTORY = 'module.history.v1';
const DB_NAME = 'module-crypto';
const DB_STORE = 'keys';

/* ---------------- AES-GCM 加解密封装 ---------------- */

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(key) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readonly');
        const req = tx.objectStore(DB_STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

function idbPut(key, val) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      })
  );
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** 取出（或首次生成）本机的加密主密钥 */
async function masterKey() {
  let raw = await idbGet('master');
  if (!raw) {
    raw = crypto.getRandomValues(new Uint8Array(32));
    await idbPut('master', raw);
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptText(plain) {
  const key = await masterKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain));
  return { v: 1, iv: b64(iv), data: b64(data) };
}

export async function decryptText(box) {
  if (!box || !box.data) return '';
  try {
    const key = await masterKey();
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(box.iv) },
      key,
      unb64(box.data)
    );
    return dec.decode(plain);
  } catch {
    // 换了浏览器 / 清了 IndexedDB，密文就解不开了
    return '';
  }
}

/* ---------------- 状态读写 ---------------- */

const DEFAULT_STATE = {
  // proxyUrl：用户自建转发代理地址，默认空 = 全部直连。
  // 导入备份时不会恢复这个字段（见 app.js importJson），
  // 避免别人的备份悄悄把请求改道到不受信任的代理。
  settings: { refreshInterval: 60, proxyUrl: '' },
  // { [providerId]: { accounts: [{ id, label, key: <密文>, keyMask, enabled }] } }
  // 同一服务商可以挂多个账号（多份 Key），每份各自一张卡片
  providers: {},
};

/** 账号的稳定 id：卡片的 data-id、走势历史都按它索引 */
export function newAccountId() {
  return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * 旧格式迁移：{ enabled, key, keyMask } → { accounts: [...] }
 * 迁移出来的账号 id 直接沿用服务商 id，这样老用户已有的走势历史还能对上。
 */
function migrateProviders(raw) {
  const out = {};
  for (const [pid, conf] of Object.entries(raw || {})) {
    if (!conf || typeof conf !== 'object') continue;
    if (Array.isArray(conf.accounts)) {
      const accounts = conf.accounts.filter((a) => a && typeof a === 'object' && a.key);
      if (accounts.length) out[pid] = { accounts };
    } else if (conf.key) {
      out[pid] = {
        accounts: [{
          id: pid,
          label: '默认账号',
          key: conf.key,
          keyMask: conf.keyMask || '',
          enabled: conf.enabled !== false,
        }],
      };
    }
  }
  return out;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const s = JSON.parse(raw);
    const providers = migrateProviders(s.providers);
    const next = {
      settings: { ...DEFAULT_STATE.settings, ...(s.settings || {}) },
      providers,
    };
    // 老格式迁移后立刻落盘：否则每次刷新都会重新生成账号 id，走势历史接不上
    if (JSON.stringify(providers) !== JSON.stringify(s.providers || {})) {
      try { saveState(next); } catch { /* 配额满就下次再说，不影响本次渲染 */ }
    }
    return next;
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(s) {
  localStorage.setItem(LS_KEY, JSON.stringify(s));
}

/** 打码：sk-ab****wxyz，用于回显「已配置」而不泄露完整 Key */
export function maskKey(key) {
  if (!key) return '';
  const s = String(key);
  if (s.length <= 10) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}****${s.slice(-4)}`;
}

/* ---------------- 历史采样 ---------------- */

const MAX_POINTS = 240;

export function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(LS_HISTORY) || '{}');
  } catch {
    return {};
  }
}

/** 记录一次成功的余额采样，供卡片走势图使用 */
export function pushHistory(results) {
  const h = loadHistory();
  const now = Date.now();
  for (const r of results) {
    if (!r.ok || !r.headline || typeof r.headline.value !== 'number') continue;
    const arr = h[r.id] || (h[r.id] = []);
    const last = arr[arr.length - 1];
    // 同一次刷新不重复记录
    if (last && now - last.t < 30_000) continue;
    arr.push({ t: now, v: r.headline.value });
    if (arr.length > MAX_POINTS) arr.splice(0, arr.length - MAX_POINTS);
  }
  try {
    localStorage.setItem(LS_HISTORY, JSON.stringify(h));
  } catch {
    /* 配额满了就不记，不影响主流程 */
  }
  return h;
}

export function clearHistory() {
  localStorage.removeItem(LS_HISTORY);
}

/* ---------------- 导出 / 导入（手动备份） ---------------- */

/**
 * 导出完整备份（含明文 Key）。
 * 备份的意义就是换浏览器 / 换设备后能原样恢复，所以导出前先解密；
 * 账号 id 一并导出，导入后走势历史才能按 id 对上。
 * 注意：产物是普通 JSON、里面是明文凭证，务必提醒用户妥善保管。
 */
export async function exportSnapshot(state) {
  const providers = {};
  const undecryptable = [];
  for (const [pid, conf] of Object.entries(state.providers || {})) {
    const accounts = [];
    for (const a of conf.accounts || []) {
      if (!a || !a.key) continue;
      const plain = await decryptText(a.key);
      // 解不开（如换了浏览器、IndexedDB 被清）就中止导出，
      // 宁可不给备份，也不能给一份「看起来完整、其实缺 Key」的残缺备份。
      if (!plain) { undecryptable.push(a.label ? `${pid}/${a.label}` : pid); continue; }
      accounts.push({
        id: a.id || '',
        label: a.label || '',
        key: plain,
        enabled: a.enabled !== false,
      });
    }
    if (accounts.length) providers[pid] = { accounts };
  }
  if (undecryptable.length) {
    throw new Error(`以下账号的 Key 解密失败，为避免导出残缺备份已中止：${undecryptable.join('、')}`);
  }
  return {
    app: 'module',
    version: 3,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    providers,
    history: loadHistory(),
  };
}
