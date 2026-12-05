/* 外传审计（2026-11-17，讲义 P0-1）
 *
 * 用户收到的教训：本地推理不等于零外传，查询词本身就是一种外发内容。
 * ORB 已有协议闸、域名白名单与凭据脱敏，但纯 query 检索 `authorizeDomain`
 * 直接放行、没有目标域名与字段类别的审计。本模块只补可追溯事实：
 *   · 记录谁发起、发往哪个域名、发了哪类字段、是否被授权拦下；
 *   · 绝不接收也不记录查询词原文，只留长度；
 *   · 纯逻辑、零 IO、零网络，日志落盘交给调用方（logBus）。
 */
export const KIND = "outbound.search";
export const FIELD_CLASS = Object.freeze({
  QUERY: "query",
  URL: "url",
  STRUCTURED: "structured",
});

const MAX_EVENTS = 200;
const MAX_HOST = 200;

const str = (v, max = 120) => String(v == null ? "" : v).trim().slice(0, max);

/** 从配置/请求 URL 里取域名；取不到就给固定标记，绝不回退到原文。 */
export function hostOf(url) {
  const s = String(url || "").trim();
  if (!s) return "(unknown)";
  try {
    const u = new URL(s);
    return str(u.hostname, MAX_HOST) || "(unknown)";
  } catch {
    return "(unknown)";
  }
}

/** 生成一条审计事件。query/text 原文字段一律只折算成长度，不进事件。 */
export function makeEvent(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const rawText = str(src.query || src.text || src.raw || "", 0);
  const queryLength = Number.isFinite(Number(src.queryLength))
    ? Math.max(0, Math.floor(Number(src.queryLength)))
    : rawText.length;
  const allowed = src.allowed === true;
  return Object.freeze({
    kind: KIND,
    at: Number.isFinite(Number(src.at)) ? Number(src.at) : 0,
    phase: str(src.phase, 40) || "search",
    targetHost: str(src.targetHost, MAX_HOST) || "(unknown)",
    fieldClass: Object.values(FIELD_CLASS).includes(src.fieldClass) ? src.fieldClass : FIELD_CLASS.QUERY,
    allowed,
    reasonCode: str(src.reasonCode, 60) || (allowed ? "allowed" : "blocked"),
    queryLength,
    rawOmitted: !!(src.query || src.text || src.raw),
  });
}

/** 折成一行 JSON 给 logBus：字段固定、无自由文本、无原文。 */
export function messageOf(ev) {
  const e = makeEvent(ev);
  return JSON.stringify({
    kind: e.kind, phase: e.phase, targetHost: e.targetHost,
    fieldClass: e.fieldClass, allowed: e.allowed,
    reasonCode: e.reasonCode, queryLength: e.queryLength,
    rawOmitted: e.rawOmitted,
  });
}

/** 有界环形账：只用于状态页自检，不替代日志落盘。 */
export function createOutboundAudit(opts = {}) {
  const max = Number.isFinite(Number(opts.max)) && Number(opts.max) > 0
    ? Math.min(2000, Math.floor(Number(opts.max))) : MAX_EVENTS;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const events = [];
  const counts = { allowed: 0, blocked: 0, rawOmitted: 0 };

  function record(input) {
    const ev = makeEvent(Object.assign({}, input, { at: now() }));
    events.push(ev);
    while (events.length > max) events.shift();
    counts[ev.allowed ? "allowed" : "blocked"] += 1;
    if (ev.rawOmitted) counts.rawOmitted += 1;
    return ev;
  }

  function snapshot() {
    return Object.freeze({
      readOnly: true,
      count: events.length,
      counts: Object.freeze({ ...counts }),
      events: Object.freeze(events.slice()),
    });
  }

  return Object.freeze({ record, snapshot, messageOf });
}
