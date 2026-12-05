/* recallCadence.mjs — 首轮不跑关键词命中（2026-11-15）
 *
 * 依据：dsh-meow-memory 处理的一个很实在的坑 ——
 *   「首轮不跑关键词命中」，因为首轮注入的是 soul/user/rules 的**静态快照**，
 *   跑命中会让这段随用户那句话变化，把 system 前缀的 KV cache 自己打掉。
 *
 * ORB 此前每轮都跑 semanticRecall.recall(text, docs)，首轮也不例外。
 * 优化不是「首轮不给记忆」——那会把最该一直在场的规则也弄丢——
 * 而是：首轮给一份只由记忆库决定的固定集合，第二轮起才按这句话做命中。
 *
 * 纯逻辑、零 IO、零模型；计数按会话隔离，压缩 / 新会话可显式重置。
 */
const freeze = (v) => Object.freeze(v);

export const REASON = Object.freeze({
  FIRST_TURN: 'first-turn-static-snapshot',
  NORMAL: 'normal',
});
/** 首轮静态快照只认这三层：身份、规矩、用户画像。它们不随这一句话变。 */
export const STATIC_LEVELS = Object.freeze(['soul', 'rules', 'user']);
export const STATIC_MAX = 8;

export function recallForTurn(turn) {
  const t = Math.max(1, Math.floor(Number(turn) || 1));
  const first = t === 1;
  return freeze({
    shouldRecall: !first,
    turn: t,
    firstTurn: first,
    reason: first ? REASON.FIRST_TURN : REASON.NORMAL,
    /* 首轮用静态快照，后续轮次才用 k 命中。 */
    k: first ? 0 : 4,
  });
}

export function createTurnCounter() {
  const counts = new Map();
  const sid = (v) => String(v == null ? '' : v).slice(0, 80) || 'default';

  /** 记一轮并返回这是本会话第几轮（从 1 开始）。 */
  function next(sessionId) {
    const k = sid(sessionId);
    const n = (counts.get(k) || 0) + 1;
    counts.set(k, n);
    /* 只留最近 64 条会话，桥长期跑也不会无限涨。 */
    if (counts.size > 64) counts.delete(counts.keys().next().value);
    return freeze({ ok: true, sessionId: k, turn: n, ...recallForTurn(n) });
  }

  function peek(sessionId) {
    const k = sid(sessionId);
    const n = counts.get(k) || 0;
    return freeze({ ok: true, sessionId: k, turn: n, ...recallForTurn(n + 1) });
  }

  /** 压缩 / 换会话 / 手工重置后，下一轮重新算首轮。 */
  function reset(sessionId) {
    const k = sid(sessionId);
    const had = counts.has(k);
    counts.delete(k);
    return freeze({ ok: true, sessionId: k, reset: had });
  }

  function stats() {
    return freeze({ sessions: counts.size, maxTurn: Math.max(0, ...counts.values()) });
  }

  return freeze({ next, peek, reset, stats });
}

export default { createTurnCounter, recallForTurn, REASON, STATIC_LEVELS, STATIC_MAX };
