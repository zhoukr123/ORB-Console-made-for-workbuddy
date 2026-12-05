/* 受限语义前置（2026-11-17 P2-1）。
 *
 * 位置：确定性检索已经拿到候选之后、结果进入行动之前。只做语义筛选/重排的建议，
 * 绝不替换权限、凭据、急停、artifactGate、日志脱敏等硬闸。
 *
 * 四个硬约束：
 *   ① 白名单任务（当前只放只读的 search.rerank / note.route）；
 *   ② 硬闸全绿才调用 judge，任一 false/undefined 直接拒，judge 根本没有执行机会；
 *   ③ 有界预算 + 超时 + 异常/坏回执一律 fail-closed；
 *   ④ 审计只记任务、决策、阻塞闸、预算，不记候选正文或提示词原文。
 */
const freeze = Object.freeze;

export const CODE = freeze({
  OK: "ok",
  HARD_GATE_BLOCKED: "hard-gate-blocked",
  TASK_NOT_ALLOWED: "task-not-allowed",
  BUDGET_EXHAUSTED: "budget-exhausted",
  NO_JUDGE: "no-judge",
  JUDGE_FAILED: "judge-failed",
  JUDGE_TIMEOUT: "judge-timeout",
  BAD_JUDGE_RESULT: "bad-judge-result",
});

export const TASKS = freeze({ SEARCH_RERANK: "search.rerank", NOTE_ROUTE: "note.route" });
export const HARD_GATES = freeze(["permissionOk", "credentialOk", "stopOk", "artifactOk"]);
const DECISIONS = freeze(["accept", "reject", "defer"]);

export function createSemanticPrecheck(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const judge = typeof o.judge === "function" ? o.judge : null;
  const audit = typeof o.audit === "function" ? o.audit : () => {};
  const now = typeof o.now === "function" ? o.now : Date.now;
  const maxCalls = Number.isFinite(Number(o.maxCalls)) && Number(o.maxCalls) > 0
    ? Math.floor(Number(o.maxCalls)) : 3;
  const windowMs = Number.isFinite(Number(o.windowMs)) && Number(o.windowMs) > 0
    ? Math.floor(Number(o.windowMs)) : 60_000;
  const timeoutMs = Number.isFinite(Number(o.timeoutMs)) && Number(o.timeoutMs) > 0
    ? Math.floor(Number(o.timeoutMs)) : 2000;
  const allowed = new Set(Array.isArray(o.tasks) && o.tasks.length ? o.tasks : Object.values(TASKS));
  const calls = [];

  function note(ev) {
    try {
      audit(freeze({
        kind: "semantic.precheck", at: now(), task: ev.task || "", code: ev.code,
        decision: ev.decision || "", blockedGates: [...(ev.blockedGates || [])],
        judgeCalled: ev.judgeCalled === true, budgetUsed: calls.length,
        /* rawOmitted 是可证伪字段：审计事件里没有 candidates / context / prompt。 */
        rawOmitted: true,
      }));
    } catch { /* 审计失败不影响主流程，放行/拒绝仍按 fail-closed */ }
  }

  function result(input, patch) {
    const out = freeze({
      ok: false,
      advisoryOnly: true,
      task: String(input && input.task || ""),
      decision: "",
      reasonCode: "",
      judgeCalled: false,
      blockedGates: [],
      budget: freeze({ used: calls.length, maxCalls, windowMs }),
      ...patch,
    });
    note(out);
    return out;
  }

  async function evaluate(input = {}) {
    const i = input && typeof input === "object" ? input : {};
    const gates = i.gates && typeof i.gates === "object" ? i.gates : {};
    const blockedGates = HARD_GATES.filter((k) => gates[k] !== true);
    if (blockedGates.length) {
      return result(i, {
        code: CODE.HARD_GATE_BLOCKED,
        blockedGates,
        reasonCode: "hard-gate-blocked",
      });
    }
    const task = String(i.task || "").trim();
    if (!allowed.has(task)) {
      return result(i, { code: CODE.TASK_NOT_ALLOWED, reasonCode: "task-not-allowed" });
    }

    const t = now();
    while (calls.length && t - calls[0] >= windowMs) calls.shift();
    if (calls.length >= maxCalls) {
      return result(i, { code: CODE.BUDGET_EXHAUSTED, reasonCode: "budget-exhausted" });
    }
    if (!judge) {
      return result(i, { code: CODE.NO_JUDGE, reasonCode: "no-judge" });
    }

    calls.push(t);
    let timer = null;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("semantic-judge-timeout")), timeoutMs);
      });
      const raw = await Promise.race([
        Promise.resolve().then(() => judge({
          task,
          candidates: i.candidates,
          context: i.context,
        })),
        timeout,
      ]);
      if (!raw || typeof raw !== "object" || !DECISIONS.includes(raw.decision)) {
        return result(i, { code: CODE.BAD_JUDGE_RESULT, judgeCalled: true, reasonCode: "bad-judge-result" });
      }
      const ok = raw.decision !== "reject";
      return result(i, {
        ok,
        code: ok ? CODE.OK : CODE.JUDGE_FAILED,
        decision: raw.decision,
        judgeCalled: true,
        reasonCode: String(raw.reasonCode || (ok ? "judge-ok" : "judge-reject")),
      });
    } catch (err) {
      const timedOut = String(err && err.message || "").includes("timeout");
      return result(i, {
        code: timedOut ? CODE.JUDGE_TIMEOUT : CODE.JUDGE_FAILED,
        judgeCalled: true,
        reasonCode: timedOut ? "judge-timeout" : "judge-failed",
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function stats() {
    return { ok: true, calls: calls.length, maxCalls, windowMs, timeoutMs, tasks: [...allowed] };
  }

  return { evaluate, stats };
}

export default { CODE, TASKS, HARD_GATES, createSemanticPrecheck };
