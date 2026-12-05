/* lookupFollowup.mjs —— 「我这就去查」承诺的后台检索回灌登记（2026-11-23）。
 *
 * 背景（用户反馈）：让他查资料时，他回一句「我这就去查」就没下文，非要用户再问一次才答。
 * 根因：此前这句只被登记成 openThreads 的 waiting-orb 线程（1 天后才提醒、且永不主动催），
 *       从来没有真的发起检索。桥侧需要一个「兑现承诺」的最小闭环：
 *         承诺去查 → register 占位 → 后台异步检索 → complete 填结果 → 主动开口 drain 取走口播。
 *
 * 本模块只做纯状态机（零网络 / 零模型 / 零 IO / 零定时器），可单测：
 *   · register(query, sessionId)  承诺时登记一条 pending（同会话同 query 去重）；
 *   · complete(token, block)      检索完成把资料块填进去，转 ready；
 *   · takeReady()                 drain 时一次性取走所有 ready（取后即从队列消失）；
 *   · cancel / expire / stats     承诺取消（查失败）与惰性过期。
 *
 * 安全纪律：
 *   · block 是调用方已生成的资料块（含 fetchedContext 的「不可信数据」声明），本模块不净化、不编造；
 *   · 只按 query 匹配，不存用户原文、不跨会话串台；
 *   · TTL 到期即失效，不落盘、不注册定时器 —— 惰性 prune，读时顺手扫。
 */

const freeze = (v) => Object.freeze(v);
const DEFAULT_TTL_MS = 10 * 60 * 1000;   // 承诺后 10 分钟内有效，过期就别再突然冒出来
const MAX_PENDING = 32;
const MAX_READY = 16;

function str(v) {
  return typeof v === "string" ? v : (v == null ? "" : String(v));
}

function sid(v) {
  return str(v).slice(0, 80) || "default";
}

/** query 归一：压空白、去首尾，只用于去重 key；原 query 另存供展示。 */
export function normalizeQuery(v) {
  return str(v).replace(/\s+/g, " ").trim().slice(0, 96);
}

export function createLookupFollowup(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const ttl = Number.isFinite(Number(o.ttlMs)) && Number(o.ttlMs) > 0
    ? Math.floor(Number(o.ttlMs)) : DEFAULT_TTL_MS;
  const maxPending = Number.isFinite(Number(o.maxPending)) && Number(o.maxPending) > 0
    ? Math.floor(Number(o.maxPending)) : MAX_PENDING;
  const maxReady = Number.isFinite(Number(o.maxReady)) && Number(o.maxReady) > 0
    ? Math.floor(Number(o.maxReady)) : MAX_READY;
  const now = typeof o.now === "function" ? o.now : () => Date.now();

  const pending = new Map();   // token -> { token, query, key, sessionId, at }
  const ready = [];            // [{ id, query, block, sessionId, at }]
  let seq = 0;
  let expired = 0;
  let duplicates = 0;

  function prune(at) {
    for (const [k, v] of pending) {
      if (at - v.at > ttl || pending.size > maxPending) { pending.delete(k); if (at - v.at > ttl) expired += 1; }
    }
    for (let i = ready.length - 1; i >= 0; i -= 1) {
      if (at - ready[i].at > ttl) { ready.splice(i, 1); expired += 1; }
    }
    while (pending.size > maxPending) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    while (ready.length > maxReady) ready.shift();
  }

  const tokenFor = (session, key) => session + "\u0000" + key;

  /** 承诺去查时登记。同会话同 query 去重：查一次就够，别排队重复查。 */
  function register(input = {}) {
    const i = input && typeof input === "object" ? input : {};
    const query = normalizeQuery(i.query);
    if (!query) return freeze({ ok: false, reason: "empty-query" });
    const at = Number.isFinite(Number(i.at)) ? Number(i.at) : now();
    prune(at);
    const session = sid(i.sessionId);
    const key = query.toLowerCase();
    const token = tokenFor(session, key);
    if (pending.has(token)) {
      duplicates += 1;
      return freeze({ ok: false, reason: "duplicate", token });
    }
    /* ready 里还压着同一件没被取走，也不再重复登记。 */
    if (ready.some((r) => r.sessionId === session && r.query.toLowerCase() === key)) {
      duplicates += 1;
      return freeze({ ok: false, reason: "already-ready" });
    }
    const rec = freeze({ token, query, key, sessionId: session, at });
    pending.set(token, rec);
    return freeze({ ok: true, token, record: rec });
  }

  /** 检索完成填结果。token 必须来自 register；填完 pending 即销，转 ready。
   *  event 可选（默认 lookup.followup）：多步冲浪传 surf.followup，回报话术走不同分支。 */
  function complete(tokenRaw, payload = {}) {
    const token = str(tokenRaw);
    const p = payload && typeof payload === "object" ? payload : {};
    const event = str(p.event) === "surf.followup" ? "surf.followup" : "lookup.followup";
    const block = str(p.block);
    if (!block.trim()) return freeze({ ok: false, reason: "empty-block" });
    const at = Number.isFinite(Number(p.at)) ? Number(p.at) : now();
    prune(at);
    const rec = pending.get(token);
    if (!rec) return freeze({ ok: false, reason: "not-pending" });
    if (at - rec.at > ttl) {
      pending.delete(token);
      expired += 1;
      return freeze({ ok: false, reason: "expired" });
    }
    pending.delete(token);
    seq += 1;
    const item = freeze({
      id: "lookup-" + seq + "-" + at,
      query: rec.query,
      block: block.slice(0, 4000),
      sessionId: rec.sessionId,
      at,
      event,
      generatedText: false, modelCalls: 0, writes: 0, outbound: 1,
    });
    ready.push(item);
    while (ready.length > maxReady) ready.shift();
    return freeze({ ok: true, item });
  }

  /** 承诺兑现失败（查不到 / 急停 / 检索异常）就撤掉占位，不让空头承诺挂着。 */
  function cancel(tokenRaw) {
    const token = str(tokenRaw);
    const had = pending.delete(token);
    return freeze({ ok: had });
  }

  /** drain 时一次性取走全部 ready；取后为空，不会重复口播。 */
  function takeReady() {
    const at = now();
    prune(at);
    if (!ready.length) return freeze([]);
    const out = ready.slice();
    ready.length = 0;
    return freeze(out);
  }

  function stats() {
    const at = now();
    prune(at);
    return freeze({ pending: pending.size, ready: ready.length, expired, duplicates, ttlMs: ttl });
  }

  return freeze({ register, complete, cancel, takeReady, stats });
}

export default { createLookupFollowup, normalizeQuery };
