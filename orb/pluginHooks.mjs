/* pluginHooks.mjs — 原生只读插件的注册与调度（2026-11-13）
 *
 * 定位：市场 / pluginHost 负责「插件的生命周期」，本模块负责「插件怎么被核心调用」。
 * 只挂 3 个 hook，全部是纯内存、零模型、零写盘、零外发的确定性调用。
 *
 * 纪律：
 *  - 白名单：只有 registerBuiltins 登记过的 id 才能被 invoke，外部装进来的插件永远不进 hook 链。
 *  - 隔离：单个插件抛异常 / 返回非法结构只跳过它自己，不拖垮主链路。
 *  - 有界：同步纯函数无法硬超时（JS 单线程），故改用「耗时记账 + 返回体积上限 +
 *    超预算后续插件不再执行」，并把每次调用写进影子账；这是可核对的降级，不假装超时杀线程。
 *  - 诚实：invoke 永不抛，失败一律 fallback 并在 shadow 里留 reason。
 */
import { createHash } from "node:crypto";

export const HOOKS = Object.freeze({
  RECALL: "H_RECALL",
  TICK: "H_TICK",
  GROUNDING: "H_GROUNDING",
});

export const HOOK_IDS = Object.freeze(Object.values(HOOKS));
const SHADOW_MAX = 200;
const RESULT_MAX_CHARS = 8000;
const BUDGET_MS = 12;

function sha(v) {
  return createHash("sha256").update(String(v)).digest("hex").slice(0, 16);
}

export function createPluginHooks(opts = {}) {
  const host = opts.host;
  if (!host || typeof host.register !== "function" || typeof host.run !== "function") {
    throw new Error("pluginHooks: 需要真实的 pluginHost 实例");
  }
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const budgetMs = Number.isFinite(Number(opts.budgetMs)) ? Number(opts.budgetMs) : BUDGET_MS;
  const allowed = new Set();
  const byHook = new Map(HOOK_IDS.map((h) => [h, []]));
  const shadow = [];
  const stats = { registered: 0, failed: 0, invocations: 0, pluginRuns: 0, fallback: 0, skipped: 0 };
  let head = "0".repeat(16);

  function record(row) {
    const at = now();
    const digest = sha([head, row.hook, row.plugin || "-", row.outcome, at].join("|"));
    const entry = Object.freeze({ seq: shadow.length + 1, at, ...row, digest, prev: head });
    head = digest;
    shadow.push(entry);
    if (shadow.length > SHADOW_MAX) shadow.shift();
  }

  /** 把随包发布的原生插件注册进真实宿主；仍走 artifactGate + capabilityFlow 两道闸门。 */
  function registerBuiltins(defs = []) {
    const rows = [];
    for (const def of defs) {
      const p = def && def.plugin;
      if (!p || typeof p.run !== "function") {
        rows.push({ id: String((p && p.id) || "?"), ok: false, error: "bad-definition" });
        stats.failed += 1;
        continue;
      }
      const manifest = {
        ...p,
        origin: { kind: "builtin", sourceHash: "sha256:orb-builtin-" + p.id },
      };
      let r;
      try { r = host.register(manifest); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
      if (!r || r.ok !== true) {
        rows.push({ id: p.id, ok: false, error: String((r && r.error) || "register-failed") });
        stats.failed += 1;
        record({ hook: "register", plugin: p.id, outcome: "rejected", reason: rows[rows.length - 1].error });
        continue;
      }
      allowed.add(p.id);
      const hook = HOOK_IDS.includes(def.hook) ? def.hook : null;
      if (hook) byHook.get(hook).push({ id: p.id, op: def.hookOp || "" });
      stats.registered += 1;
      rows.push({ id: p.id, ok: true, hook });
    }
    return rows;
  }

  /** 单插件直调（给需要精确结果的场景，如预算报价）。不走 hook 链。 */
  function runOne(id, args = {}) {
    if (!allowed.has(id)) return { ok: false, error: "not-allowlisted" };
    try {
      const r = host.run(id, args);
      stats.pluginRuns += 1;
      return r && r.ok === true ? { ok: true, result: r.result } : { ok: false, error: String((r && r.error) || "run-failed") };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  /**
   * 跑一条 hook 链。插件按注册顺序串行，前一个的结构化结果以 __prev 传给后一个。
   * @returns {{ok:boolean, hook:string, results:Array, fallbackUsed:boolean, ms:number, reasons:string[]}}
   */
  function invoke(hookId, args = {}, fallback = null) {
    const t0 = now();
    const out = { ok: true, hook: hookId, results: [], fallbackUsed: false, ms: 0, reasons: [] };
    const chain = byHook.get(hookId) || [];
    stats.invocations += 1;
    let spent = 0;
    let prev = null;

    for (const step of chain) {
      if (spent > budgetMs) {
        stats.skipped += 1;
        out.reasons.push(step.id + ":budget-exceeded");
        break;
      }
      const callArgs = { ...(args && typeof args === "object" ? args : {}), op: step.op || args.op || "tick", __prev: prev };
      const s = now();
      let r;
      try { r = host.run(step.id, callArgs); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      spent += Math.max(0, now() - s);
      stats.pluginRuns += 1;
      if (!r || r.ok !== true || !r.result || typeof r.result !== "object" || r.result.ok !== true) {
        stats.skipped += 1;
        out.reasons.push(step.id + ":" + String((r && r.error) || "bad-result"));
        continue;
      }
      const size = JSON.stringify(r.result).length;
      if (size > RESULT_MAX_CHARS) {
        stats.skipped += 1;
        out.reasons.push(step.id + ":result-too-large");
        continue;
      }
      prev = r.result;
      out.results.push({ id: step.id, result: r.result });
    }

    if (!out.results.length && fallback != null) {
      out.fallbackUsed = true;
      stats.fallback += 1;
      out.results.push({ id: "fallback", result: fallback });
    }
    out.ms = Math.max(0, now() - t0);
    out.ok = out.results.length > 0;
    record({
      hook: hookId,
      outcome: out.fallbackUsed ? "fallback" : (out.reasons.length ? "partial" : "ok"),
      count: out.results.length,
      reasons: out.reasons.slice(0, 4).join(","),
      ms: out.ms,
    });
    return out;
  }

  function snapshot() {
    return {
      ok: true,
      hooks: Object.fromEntries(HOOK_IDS.map((h) => [h, byHook.get(h).map((x) => x.id)])),
      allowed: [...allowed],
      stats: { ...stats },
      shadowTail: shadow.slice(-8).map((r) => ({ seq: r.seq, hook: r.hook, outcome: r.outcome, ms: r.ms })),
      head,
      persistent: false,
    };
  }

  return Object.freeze({ registerBuiltins, invoke, runOne, snapshot, HOOKS });
}
