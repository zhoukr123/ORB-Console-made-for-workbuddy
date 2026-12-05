/* taskReflection.mjs — 任务后反思触发（2026-11-15）
 *
 * 依据：dsh-meow-memory 的「单次任务连续 ≥7 个工具 step 后问模型『有没有值得记的』；
 * 最后一步是 memory_* 就跳过」。
 *
 * 为什么值得抄：写回闸门（memoryWriteGate）管的是「写得对不对、该不该写」，
 * 但没人管「根本没人想起来要写」。连做七步的人最可能刚解决了个真问题，
 * 这时候不问一句，成果就只留在聊天记录里。
 *
 * 三条纪律：
 *   1. **只产出提问，不自动写回**。写不写、写什么由宿主与用户定；绝不因为
 *      「反思了」就偷偷落库 —— 那会绕过写回闸门；
 *   2. 最后一步是 `memory_*` / `memory.` 说明刚记过，跳过，不做复读机；
 *   3. 问过一次就置 pending，dismiss 之前不再问第二遍。
 *
 * 纯逻辑、零 IO、零模型、零随机。
 */
const freeze = (v) => Object.freeze(v);

export const REFLECT_THRESHOLD = 7;
export const PROMPT = '刚才这一串操作里，有没有哪件是值得记下来的？（只记实质工作：建/改了东西、修了 bug、定了方案、约好的事。搜索结果、临时路径、报错原文不要记。）';

/** memory_* 与 memory. 两种命名都算「刚记过」。 */
export function isMemoryStep(kind) {
  return /^memory[._*]/i.test(String(kind == null ? '' : kind).trim());
}

/** 反思查询自身不算工具步，否则「查一下要不要反思」会自己把计数顶上去。 */
export function isCountableStep(kind) {
  const k = String(kind == null ? '' : kind).trim();
  return k.length > 0 && !/^(task\.reflect|task\.step)$/i.test(k);
}

export function createTaskReflection(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const threshold = Math.max(1, Math.floor(Number(o.threshold) || REFLECT_THRESHOLD));
  const sessions = new Map();   // sessionId -> { steps, lastKind, pending, asked, lastAt }
  let stepsTotal = 0;
  let asks = 0;
  let skips = 0;
  let dismissed = 0;

  const sid = (v) => String(v == null ? '' : v).slice(0, 80) || 'default';
  const recOf = (k) => {
    if (!sessions.has(k)) sessions.set(k, { steps: 0, lastKind: '', pending: false, asked: 0, lastAt: 0 });
    return sessions.get(k);
  };

  /** 记一个工具步。返回当前连续步数与是否已达阈值。 */
  function noteStep(sessionId, input = {}) {
    const q = input && typeof input === 'object' ? input : {};
    const kind = String(q.kind == null ? '' : q.kind).slice(0, 80);
    const k = sid(sessionId);
    const r = recOf(k);
    if (String(q.reset) === 'true' || q.newTask === true) {
      r.steps = 0; r.lastKind = ''; r.pending = false;
    }
    if (!isCountableStep(kind)) return freeze({ ok: true, counted: false, steps: r.steps, sessionId: k });
    r.steps += 1;
    r.lastKind = kind;
    r.lastAt = Number.isFinite(Number(q.at)) ? Number(q.at) : now();
    stepsTotal += 1;
    return freeze({ ok: true, counted: true, steps: r.steps, lastKind: kind,
      reached: r.steps >= threshold, sessionId: k });
  }

  /**
   * 该不该问。ask=true 时置 pending，之后 check 不再重复返回 true，直到 dismiss。
   * @returns {{ask, reason, steps, lastStepKind, prompt, pending, sessionId}}
   */
  function check(sessionId, input = {}) {
    const k = sid(sessionId);
    const r = recOf(k);
    const q = input && typeof input === 'object' ? input : {};
    const steps = Number.isFinite(Number(q.steps)) ? Math.max(0, Number(q.steps)) : r.steps;
    const lastKind = q.lastStepKind != null ? String(q.lastStepKind) : r.lastKind;
    const noAsk = (reason, extra) => freeze({ ok: true, ask: false, reason, steps,
      lastStepKind: lastKind, prompt: '', pending: r.pending, sessionId: k, ...(extra || {}) });

    if (r.pending) return noAsk('already-pending');
    if (steps < threshold) { skips += 1; return noAsk('below-threshold', { need: threshold - steps }); }
    if (isMemoryStep(lastKind)) { skips += 1; return noAsk('last-step-was-memory'); }

    r.pending = true;
    r.asked += 1;
    asks += 1;
    return freeze({
      ok: true, ask: true, reason: 'long-task', steps, lastStepKind: lastKind,
      prompt: PROMPT, pending: true, threshold, sessionId: k,
      /* 明确边界：这是「问一句」，不是「记一笔」。 */
      writes: 0, modelCalls: 0, autoWrite: false,
    });
  }

  /** 用户答过 / 明确跳过：清 pending，并把连续步数归零重新数。 */
  function dismiss(sessionId, input = {}) {
    const k = sid(sessionId);
    const r = recOf(k);
    const wasPending = r.pending;
    r.pending = false;
    r.steps = 0;
    r.lastKind = '';
    dismissed += 1;
    return freeze({ ok: true, sessionId: k, wasPending,
      reason: String((input && input.reason) || '').slice(0, 60) });
  }

  function stats() {
    return freeze({ stepsTotal, asks, skips, dismissed, threshold,
      sessions: sessions.size,
      pending: [...sessions.values()].filter((r) => r.pending).length });
  }

  return freeze({ noteStep, check, dismiss, stats });
}

export default { createTaskReflection, isMemoryStep, isCountableStep,
  REFLECT_THRESHOLD, PROMPT };
