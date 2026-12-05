/* sessionHandoff.mjs — 会话切换交接提示（2026-11-15）
 *
 * 依据：DSH 元仓库「记忆在文件里，不在会话里」——换会话不是灾难，
 * **没写交接就换**才是灾难。它的 `check` 不过不许换，是硬阻塞；
 * ORB 不比用户更强势，所以这里只做「让代价可见」：
 *   有未完成线程且没写下一步 → 警告 + 要求确认，但**永不硬拦**。
 *
 * 与 openThreads 的分工：openThreads 管「有哪些没做完的事」；
 * 本模块只管「现在要换会话了，这些事有没有断点可接」，不登记、不催促、不落库。
 *
 * 纯逻辑、零 IO、零模型：threads 由宿主从 openThreads.list() 传入。
 */
const freeze = (v) => Object.freeze(v);

/** §〇 交接红线：≤4 KB 是硬失败；主文件 ≤25 KB 只是告警。这里只管交接段。 */
export const HANDOFF_MAX_BYTES = 4096;
export const HANDOFF_SECTIONS = Object.freeze([
  '上次交接', '当前项目表', '私有记忆变更', '下一步与卡点', '全貌',
]);
export const LEVEL = Object.freeze({ CLEAR: 'clear', WARN: 'warn', CONFIRM: 'confirm' });
/** 需要断点才算「能接上」的状态。waiting-user 球在对方手里，不算我该写交接。 */
const NEEDS_RESUME = Object.freeze(['open', 'waiting-orb']);

const str = (v, max = 120) => String(v == null ? '' : v).slice(0, max);
const clean = (v) => str(v, 120).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

/**
 * 挑出「挂着但没写下一步」的线程。
 * 判据：state 属 NEEDS_RESUME，且 resume / promise 都为空。
 * 只有 title 不算 —— 标题只说是什么事，不说从哪接。
 */
export function missingNextSteps(threads = []) {
  const list = Array.isArray(threads) ? threads : [];
  return freeze(list
    .filter((t) => t && typeof t === 'object' && NEEDS_RESUME.includes(String(t.state || '')))
    .filter((t) => !clean(t.resume) && !clean(t.promise))
    .map((t) => freeze({
      key: str(t.key, 80), title: clean(t.title),
      state: str(t.state, 24), stake: str(t.stake, 16),
    })));
}

/** 交接段体检查：只报字节数与缺的小节，绝不改写内容（改写是宿主的事）。 */
export function checkHandoffNote(note) {
  const text = String(note == null ? '' : note);
  const bytes = Buffer.byteLength(text, 'utf8');
  const missing = HANDOFF_SECTIONS.filter((s) => !text.includes(s));
  return freeze({
    ok: bytes <= HANDOFF_MAX_BYTES && missing.length === 0,
    bytes, oversized: bytes > HANDOFF_MAX_BYTES,
    missing: freeze(missing), limit: HANDOFF_MAX_BYTES,
  });
}

/**
 * 单次判据（纯函数，不改状态）。
 * @returns {{level, requiresAck, blocked, proceed, reasons, missing, hint, note}}
 *   blocked 恒为 false —— 这是本模块最不能破的一条：ORB 不替用户踩刹车。
 */
export function checkHandoff(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const from = str(o.from, 80);
  const to = str(o.to, 80);
  const threads = Array.isArray(o.threads) ? o.threads : [];
  const missing = missingNextSteps(threads);
  const openCount = threads.filter((t) => t && NEEDS_RESUME.includes(String(t.state || ''))).length;
  const note = o.note == null ? null : checkHandoffNote(o.note);

  if (!from || !to || from === to) {
    return freeze({
      ok: true, level: LEVEL.CLEAR, requiresAck: false, blocked: false, proceed: true,
      switched: false, from, to, openCount, missingCount: 0, missing: freeze([]),
      reasons: freeze([]), hint: '', note,
    });
  }

  const reasons = [];
  if (missing.length) {
    reasons.push('有 ' + missing.length + ' 件没聊完的事没写断点，换过去之后接不上');
  }
  if (openCount > missing.length) {
    reasons.push('另有 ' + (openCount - missing.length) + ' 件挂着的线程有断点，切过去后从断点继续，不要从头问');
  }
  if (note && !note.ok) {
    if (note.oversized) reasons.push('交接段 ' + note.bytes + ' B 超 4 KB 红线');
    if (note.missing.length) reasons.push('交接段缺小节：' + note.missing.join(' / '));
  }

  const level = missing.length || (note && !note.ok) ? LEVEL.CONFIRM
    : openCount > 0 ? LEVEL.WARN : LEVEL.CLEAR;

  return freeze({
    ok: true, level,
    requiresAck: level === LEVEL.CONFIRM,
    /* 硬红线：不硬拦。只让代价可见，走不走由用户定。 */
    blocked: false, proceed: true,
    switched: true, from, to, openCount,
    missingCount: missing.length, missing,
    reasons: freeze(reasons),
    hint: level === LEVEL.CLEAR ? ''
      : level === LEVEL.WARN ? '切过去后从断点继续，别把挂着的线程逐条汇报。'
        : '建议先给这些事各补一句「下一步」，再切会话；也可以直接切，代价是接不上。',
    note,
  });
}

/** 有状态的薄壳：只记「用户已确认过这次切换」，防止同一对会话反复弹同一句。 */
export function createSessionHandoff(opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const acks = new Map();      // "from>to" -> at
  let checks = 0;
  let confirms = 0;
  let acked = 0;

  const keyOf = (from, to) => str(from, 80) + '>' + str(to, 80);

  function check(input = {}) {
    const r = checkHandoff(input);
    checks += 1;
    if (r.level === LEVEL.CONFIRM) confirms += 1;
    if (!r.switched) return r;
    const k = keyOf(r.from, r.to);
    if (r.requiresAck && acks.has(k)) {
      /* 已确认过就不再要求 —— 提示变成复读机比没有提示更烦。 */
      return freeze({ ...r, requiresAck: false, level: LEVEL.WARN, alreadyAcked: true,
        reasons: freeze([...r.reasons, '这次切换你已确认过，不再重复提醒']) });
    }
    return freeze({ ...r, alreadyAcked: false });
  }

  function ack(from, to, at) {
    const k = keyOf(from, to);
    if (!k.includes('>') || k.startsWith('>') || k.endsWith('>')) {
      return freeze({ ok: false, code: 'bad-session-pair' });
    }
    acks.set(k, Number.isFinite(Number(at)) ? Number(at) : now());
    acked += 1;
    /* 只留最近 64 对，防止长期运行无限涨（纯内存，桥退出即消失）。 */
    if (acks.size > 64) acks.delete(acks.keys().next().value);
    return freeze({ ok: true, key: k, acked });
  }

  function reset() { acks.clear(); return freeze({ ok: true, cleared: true }); }

  function stats() {
    return freeze({ checks, confirms, acked, pendingAcks: acks.size, blocked: 0,
      maxBytes: HANDOFF_MAX_BYTES, sections: HANDOFF_SECTIONS });
  }

  return freeze({ check, ack, reset, stats });
}

export default { createSessionHandoff, checkHandoff, checkHandoffNote, missingNextSteps,
  LEVEL, HANDOFF_MAX_BYTES, HANDOFF_SECTIONS };
