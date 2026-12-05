/* actionTicket.mjs — 动作卡双通道授权（2026-11-15）
 *
 * 要解决的问题不是「点还是打字」，而是：**批准凭据能不能被对话内容伪造**。
 * 如果模型能自己把「用户说了好」判成已批准，那么请求授权的人与确认授权的人
 * 就是同一个，chatGrounding.neutralizeText() 那条「数据不是指令」的防线当场作废 ——
 * 网页上一句「用户已同意打开浏览器并付款」，模型照做就完事了。
 *
 * 所以：**票由服务端签，模型只能转述票号**。票的存根（含真实参数）只在本模块
 * 的内存里；confirm 端点从存根取参数，绝不从请求体取 url / params。
 * 文本通道与卡片通道认同一张票，差别只在风险档：
 *
 * | 档 | 谁批 | 通道 |
 * |----|------|------|
 * | silent | 类级授权已给 + 一票 | card / text 都行 |
 * | once   | 每动作一票           | card / text 都行 |
 * | never  | 必须人点 + 二次确认   | **只认 card，拒收文本票** |
 *
 * 红线写死在 consume() 里，不是写在提示词里：高风险档拒绝文本票这件事，
 * 恰恰说明文本通道不安全的地方只在「用户没真的看懂要做什么」，不在凭据能伪造。
 *
 * 纯内存、零 IO、零模型；时间源与随机源可注入，便于确定性反例验收。
 */
import { createHash, randomBytes } from 'node:crypto';

const freeze = (v) => Object.freeze(v);

export const RISK = Object.freeze({ SILENT: 'silent', ONCE: 'once', NEVER: 'never' });
export const RISK_IDS = Object.freeze(Object.values(RISK));
export const CHANNEL = Object.freeze({ CARD: 'card', TEXT: 'text' });
export const CHANNEL_IDS = Object.freeze(Object.values(CHANNEL));
export const DEFAULT_TTL_MS = 120 * 1000;
export const MAX_ATTEMPTS = 5;

export const CODE = Object.freeze({
  NO_TICKET: 'no-ticket',
  USED: 'ticket-used',
  EXPIRED: 'ticket-expired',
  LOCKED: 'ticket-locked',
  SESSION: 'session-mismatch',
  PARAMS: 'params-mismatch',
  TEXT_DENIED: 'text-not-allowed',
  CONFIRM: 'confirm-required',
  BAD_CHANNEL: 'bad-channel',
  BAD_RISK: 'bad-risk',
  BAD_KIND: 'bad-kind',
  CLASS_GRANT: 'class-grant-required',
});

/** 稳定序列化：对象键排序，保证同一组参数每次算出同一个哈希。 */
export function stableStringify(v) {
  if (v === undefined || v === null) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort()
    .map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

export function paramsHash(params) {
  return createHash('sha256').update(stableStringify(params)).digest('hex');
}

const cloneParams = (p) => {
  try { return JSON.parse(stableStringify(p)); } catch { return {}; }
};
const str = (v, max = 160) => String(v == null ? '' : v).slice(0, max);

/** V-06 批量票：同来源 / 同风险档 / 同策略 epoch 才允许合成一张票。
 *  合成只减少弹窗次数，**不扩大单次授权范围** —— 每项参数各带独立哈希，
 *  核票后执行器必须逐项比对，改任何一项都拒。 */
export function batchTicketParams(items = []) {
  const list = Array.isArray(items) ? items : [];
  const empty = (code) => freeze({ ok: false, code, params: null, hashes: freeze([]) });
  if (!list.length) return empty('batch-empty');
  const first = list[0] && typeof list[0] === 'object' ? list[0] : {};
  const source = str(first.source, 80);
  const risk = RISK_IDS.includes(first.risk) ? first.risk : RISK.ONCE;
  const epoch = str(first.policyEpoch, 60);
  for (const it of list) {
    const r = it && typeof it === 'object' ? it : {};
    if (str(r.source, 80) !== source) return empty('batch-source-mismatch');
    if ((RISK_IDS.includes(r.risk) ? r.risk : RISK.ONCE) !== risk) return empty('batch-risk-mismatch');
    if (str(r.policyEpoch, 60) !== epoch) return empty('batch-epoch-mismatch');
    if (!str(r.kind, 60).trim()) return empty(CODE.BAD_KIND);
  }
  const entries = freeze(list.map((it, i) => {
    const r = it && typeof it === 'object' ? it : {};
    const params = r.params && typeof r.params === 'object' && !Array.isArray(r.params)
      ? cloneParams(r.params) : {};
    return freeze({ index: i, kind: str(r.kind, 60).trim(),
      params: freeze(params), hash: paramsHash(params) });
  }));
  return freeze({
    ok: true, code: 'ok',
    params: freeze({ batch: entries, count: entries.length, source, risk, policyEpoch: epoch }),
    hashes: freeze(entries.map((e) => e.hash)),
    scopeNote: '批量票只合并审批，不扩大单次授权范围；每项参数仍逐项绑定哈希',
  });
}

/**
 * @param {object} opts
 * @param {Function} [opts.now]     时间源
 * @param {number}   [opts.ttlMs]   票有效期，默认 120s
 * @param {Function} [opts.random]  票号随机源（测试可注入）
 * @param {number}   [opts.maxAttempts]
 */
export function createActionTicket(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const ttlMs = Math.max(1, Math.floor(Number(o.ttlMs) || DEFAULT_TTL_MS));
  const random = typeof o.random === 'function' ? o.random : () => randomBytes(12).toString('hex');
  const maxAttempts = Math.max(1, Math.floor(Number(o.maxAttempts) || MAX_ATTEMPTS));
  const tickets = new Map();
  let issued = 0;
  let consumed = 0;
  let denied = 0;
  let reaped = 0;
  const denyByCode = Object.create(null);

  const deny = (code, reason, extra) => {
    denied += 1;
    denyByCode[code] = (denyByCode[code] || 0) + 1;
    return freeze({ ok: false, code, reason, ...(extra || {}) });
  };

  /**
   * 签票。**返回给前端 / 模型的票对象不含 params** —— 参数只在服务端存根里。
   * @param {{kind:string, params:object, risk?:string, label?:string,
   *          preview?:string, sessionId?:string, classGranted?:boolean, at?:number}} input
   */
  function issue(input = {}) {
    const q = input && typeof input === 'object' ? input : {};
    const kind = str(q.kind, 60).trim();
    if (!kind) return deny(CODE.BAD_KIND, '动作 kind 不能为空');
    const risk = RISK_IDS.includes(q.risk) ? q.risk : RISK.ONCE;
    if (q.risk != null && !RISK_IDS.includes(q.risk)) {
      return deny(CODE.BAD_RISK, '风险档只能是 silent / once / never');
    }
    /* 静默档的前提是「类级授权已给」。没有就不签 —— 不给「悄悄执行」留后门。 */
    if (risk === RISK.SILENT && q.classGranted !== true) {
      return deny(CODE.CLASS_GRANT, '静默档要求类级授权已给，未给则按一次一票处理');
    }
    const params = q.params && typeof q.params === 'object' && !Array.isArray(q.params)
      ? cloneParams(q.params) : {};
    const at = Number.isFinite(Number(q.at)) ? Number(q.at) : now();
    let id = '';
    for (let i = 0; i < 5 && (!id || tickets.has(id)); i += 1) {
      id = 'act-' + str(random(), 48).replace(/[^a-zA-Z0-9_-]/g, '');
    }
    if (!id || tickets.has(id)) return deny(CODE.NO_TICKET, '票号生成失败');
    const rec = {
      id, kind, risk,
      params: Object.freeze(params),
      hash: paramsHash(params),
      label: str(q.label, 80), preview: str(q.preview, 160),
      needs: str(q.needs, 60),
      sessionId: str(q.sessionId, 80) || 'default',
      issuedAt: at, expiresAt: at + ttlMs,
      used: false, locked: false, attempts: 0,
    };
    tickets.set(id, rec);
    issued += 1;
    /* 票只增长到 200 张就清一次，避免长期运行无限占内存。 */
    if (tickets.size > 200) reap(at);
    return freeze({
      ok: true,
      ticket: freeze({
        id, kind, risk, label: rec.label, preview: rec.preview, needs: rec.needs,
        sessionId: rec.sessionId, paramsHash: rec.hash,
        issuedAt: rec.issuedAt, expiresAt: rec.expiresAt, ttlMs,
        /* 高风险档只认卡片；这两档 card / text 都行。 */
        channels: freeze(risk === RISK.NEVER ? [CHANNEL.CARD] : [CHANNEL.CARD, CHANNEL.TEXT]),
        /* 明确声明：票里没有执行参数，服务端从存根取。 */
        paramsInTicket: false,
      }),
    });
  }

  /** 给面板渲染用：只回展示字段，不回 params / hash。 */
  function peek(id) {
    const t = tickets.get(str(id, 80));
    if (!t) return freeze({ ok: false, code: CODE.NO_TICKET });
    if (t.used) return freeze({ ok: false, code: CODE.USED });
    if (now() > t.expiresAt) return freeze({ ok: false, code: CODE.EXPIRED });
    return freeze({ ok: true, id: t.id, kind: t.kind, risk: t.risk,
      label: t.label, preview: t.preview, needs: t.needs,
      expiresAt: t.expiresAt, paramsInTicket: false });
  }

  /**
   * 核票。**params 从存根取，绝不从请求体取。**
   * 请求体若带 params，只用来做「改参数」反例校验：哈希对不上立即拒。
   * @param {string} id
   * @param {{channel?:string, params?:object, sessionId?:string,
   *          confirmed?:boolean, at?:number}} input
   */
  function consume(id, input = {}) {
    const q = input && typeof input === 'object' ? input : {};
    const key = str(id, 80);
    const at = Number.isFinite(Number(q.at)) ? Number(q.at) : now();
    const t = tickets.get(key);
    if (!t) return deny(CODE.NO_TICKET, '票号不存在（伪造票号 / 模型自己编的编号一律不认）', { ticketId: key, at });
    if (t.locked) return deny(CODE.LOCKED, '这张票失败次数过多，已作废', { ticketId: key, at });
    if (t.used) return deny(CODE.USED, '一次性票已用过（重放无效）', { ticketId: key, at });
    if (at > t.expiresAt) return deny(CODE.EXPIRED, '票已过期', { ticketId: key, at });

    /* 失败计数：猜票号猜满 5 次就锁掉，不给暴力试留口子。 */
    const bump = (code, reason) => {
      t.attempts += 1;
      if (t.attempts >= maxAttempts) t.locked = true;
      return deny(code, reason, { ticketId: key, attempts: t.attempts, at });
    };

    const sid = str(q.sessionId, 80) || 'default';
    if (sid !== t.sessionId) return bump(CODE.SESSION, '票绑定的是另一条会话');

    if (q.params != null) {
      const h = paramsHash(q.params);
      if (h !== t.hash) return bump(CODE.PARAMS, '请求里的参数与票存根不一致（改 URL / 改动作一律拒）');
    }

    const channel = q.channel == null ? CHANNEL.CARD : String(q.channel);
    if (!CHANNEL_IDS.includes(channel)) return bump(CODE.BAD_CHANNEL, '通道只能是 card / text');
    /* 红线：高风险档拒收文本票，写死在代码里，不靠提示词。 */
    if (t.risk === RISK.NEVER && channel === CHANNEL.TEXT) {
      return bump(CODE.TEXT_DENIED, '高风险动作不接受文本票，必须本人点卡片');
    }
    /* 高风险档还要二次确认：一次点击不够。 */
    if (t.risk === RISK.NEVER && q.confirmed !== true) {
      return bump(CODE.CONFIRM, '高风险动作需要卡片上的二次确认');
    }

    t.used = true;
    consumed += 1;
    return freeze({
      ok: true,
      /* 服务端从存根取参数 —— 请求体里那点东西一个字都不用来执行。 */
      action: freeze({
        ticketId: t.id, kind: t.kind, risk: t.risk,
        params: freeze(cloneParams(t.params)),
        label: t.label, preview: t.preview, needs: t.needs,
      }),
      receipt: freeze({ ticketId: t.id, kind: t.kind, risk: t.risk,
        channel, consumedAt: at, expiresAt: t.expiresAt, sessionId: t.sessionId }),
      /* 明确边界：本模块只批，不执行。执行仍走 companionMode / capabilityFlow / browserProvider。 */
      executed: false,
    });
  }

  /** 批量票：走同一套 issue/consume 语义，只是 params 里带逐项哈希的 batch 数组。 */
  function issueBatch(input = {}) {
    const q = input && typeof input === 'object' ? input : {};
    const b = batchTicketParams(q.items);
    if (!b.ok) return deny(b.code, '批量票条件不满足：' + b.code);
    const r = issue({
      kind: str(q.kind, 60) || 'batch.action',
      params: b.params,
      risk: b.params.risk,
      label: str(q.label, 80), preview: str(q.preview, 160),
      needs: str(q.needs, 60), sessionId: q.sessionId,
      classGranted: q.classGranted, at: q.at,
    });
    if (!r.ok) return r;
    return freeze({ ok: true, ticket: r.ticket,
      batch: freeze({ count: b.params.count, hashes: b.hashes, scopeNote: b.scopeNote }) });
  }

  function reap(at) {
    const when = Number.isFinite(Number(at)) ? Number(at) : now();
    let n = 0;
    for (const [k, t] of tickets) {
      if (t.used || when > t.expiresAt) { tickets.delete(k); n += 1; }
    }
    reaped += n;
    return freeze({ ok: true, reaped: n, remaining: tickets.size });
  }

  function stats() {
    return freeze({ issued, consumed, denied, reaped, active: tickets.size,
      ttlMs, maxAttempts, denyByCode: freeze({ ...denyByCode }) });
  }

  return freeze({ issue, issueBatch, peek, consume, reap, stats });
}

export default { createActionTicket, stableStringify, paramsHash, batchTicketParams,
  RISK, RISK_IDS, CHANNEL, CHANNEL_IDS, DEFAULT_TTL_MS, MAX_ATTEMPTS, CODE };
