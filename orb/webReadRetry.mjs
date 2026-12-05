/* webReadRetry.mjs —— 「读取失败 → 授权开页 → 开页后自动重读」的待读登记（2026-11-23）。
 *
 * 背景：/api/web/read 静态抓取失败、扩展又只读不到活动标签时，正文仍然拿不到。
 * 仓库里早已有完整的「tab.open 授权开页」链（动作票 → sink:browser.write 闸门 →
 * tab.open confirm:true）。本模块只补中间那一小段可单测的纯逻辑：
 *   ① 读取失败时登记一条「待读意图」（url + 会话），返回一个 token 给前端当提示；
 *   ② 用户经既有授权链开页成功后，按 url + 会话找出意图，触发一次重读；
 *   ③ 重读结果按会话暂存，下一轮聊天注入一次即清除（one-shot，不会重复喂给模型）。
 *
 * 安全纪律：
 *   · 不缓存未净化的正文 —— complete() 收的是调用方已过 textGate.guard 的 data；
 *   · 只按 url + sessionId 匹配，跨会话不命中；
 *   · TTL 到期即失效，不落盘、不调模型、不注册定时器；
 *   · 本模块绝不下发任何浏览器命令，也不签票、不改授权态 —— 那些仍走各自单一真源。
 */
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_INTENTS = 200;

function str(v) {
  return typeof v === "string" ? v : (v == null ? "" : String(v));
}

function sid(v) {
  return str(v).slice(0, 80) || "default";
}

/** URL 归一：去 hash、去尾斜杠、小写 host —— 只用于「是不是同一个页面」的匹配。 */
export function normalizeUrl(v) {
  const s = str(v).trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    let pathname = u.pathname.replace(/\/+$/, "");
    if (!pathname) pathname = "";
    return host + pathname;
  } catch {
    return s.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
  }
}

function prune(intents, results, at, ttl) {
  for (const [k, v] of intents) {
    if (!v || at - v.at > ttl) intents.delete(k);
  }
  for (const [k, v] of results) {
    if (!v || at - v.at > ttl) results.delete(k);
  }
  /* 超出容量时先丢最老的意图；results 靠 TTL 与 consume 自然收口。 */
  while (intents.size > MAX_INTENTS) {
    let oldest = null;
    let oldestAt = Infinity;
    for (const [k, v] of intents) {
      if (v.at < oldestAt) { oldestAt = v.at; oldest = k; }
    }
    if (oldest === null) break;
    intents.delete(oldest);
  }
}

export function createWebReadRetry(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const ttl = Number.isFinite(Number(o.ttlMs)) && Number(o.ttlMs) > 0
    ? Math.floor(Number(o.ttlMs)) : DEFAULT_TTL_MS;
  const now = typeof o.now === "function" ? o.now : () => Date.now();
  const intents = new Map();   // token -> { token, url, host, sessionId, at }
  const results = new Map();   // token -> { token, url, title, data, chars, sessionId, at }

  return Object.freeze({
    /** 登记一条待读意图；返回 token。同会话同 URL 重读只保留最新一条。 */
    register(input) {
      const i = input && typeof input === "object" ? input : {};
      const url = str(i.url).slice(0, 2000);
      if (!url) return { ok: false, reason: "no-url" };
      const at = now();
      prune(intents, results, at, ttl);
      const session = sid(i.sessionId);
      /* 同会话同 URL 先清旧的，避免同一页开两次留下两条待读。 */
      const key = normalizeUrl(url);
      for (const [k, v] of intents) {
        if (v.sessionId === session && normalizeUrl(v.url) === key) intents.delete(k);
      }
      const token = "wrr-" + str(at) + "-" + Math.random().toString(36).slice(2, 10);
      const rec = Object.freeze({
        token, url, host: str(i.host).slice(0, 200), sessionId: session, at,
      });
      intents.set(token, rec);
      return { ok: true, token, intent: rec };
    },

    /** 开页成功后按 url + 会话找意图；不命中返回 null，绝不跨会话猜。 */
    findForUrl(url, sessionIdRaw) {
      const at = now();
      prune(intents, results, at, ttl);
      const session = sid(sessionIdRaw);
      const key = normalizeUrl(url);
      if (!key) return null;
      for (const rec of intents.values()) {
        if (rec.sessionId !== session) continue;
        if (normalizeUrl(rec.url) === key) return rec;
      }
      return null;
    },

    /** 调用方必须传入已过 textGate.guard 的 data；本模块不再净化，也不编造。 */
    complete(token, payload) {
      const at = now();
      prune(intents, results, at, ttl);
      const rec = intents.get(str(token));
      if (!rec || at - rec.at > ttl) return { ok: false, reason: "intent-expired" };
      const p = payload && typeof payload === "object" ? payload : {};
      const data = str(p.data);
      if (!data.trim()) return { ok: false, reason: "empty-data" };
      const saved = Object.freeze({
        token: rec.token, url: rec.url, sessionId: rec.sessionId,
        title: str(p.title).slice(0, 200),
        data: data.slice(0, 20_000),
        chars: Number.isFinite(Number(p.chars)) ? Math.max(0, Math.floor(Number(p.chars))) : data.length,
        at,
      });
      results.set(rec.token, saved);
      intents.delete(rec.token);   // 意图一次性：重读完就不再等第二次
      return { ok: true, result: saved };
    },

    /** 登记后始终没等到开页：由调用方显式作废。 */
    cancel(token) {
      const t = str(token);
      const had = intents.delete(t);
      results.delete(t);
      return { ok: had };
    },

    /** 下一轮聊天取走一次；取后即删，绝不重复注入。 */
    consumeForSession(sessionIdRaw) {
      const at = now();
      prune(intents, results, at, ttl);
      const session = sid(sessionIdRaw);
      for (const [k, v] of results) {
        if (v.sessionId !== session) continue;
        results.delete(k);
        return v;
      }
      return null;
    },

    stats() {
      const at = now();
      prune(intents, results, at, ttl);
      return { intents: intents.size, results: results.size, ttlMs: ttl };
    },
  });
}

export default { createWebReadRetry, normalizeUrl };
