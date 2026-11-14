/* desktopAgent.mjs — 伙伴形态电脑操纵的原生执行适配器（2026-11-13）
 *
 * 这是**原生模块**，不是插件：伙伴态的执行能力绝不能放进 pluginHost.run
 * （那里没有统一 admission）。所有动作在桥内收敛到这一处，走同一条授权与审计链。
 *
 * 七层风险可控机制（对齐 CUA / Coopanion 前沿做法）：
 *  L1 能力开关默认 off + readiness probe（探测不到执行器就不给动）
 *  L2 看 / 动分离审批 + fail-closed（observe 与 control 是不同 sink；执行必须持一次性审批票）
 *  L3 可中断工具与用户让位（AbortController + guiLock.yieldByUser）
 *  L4 敏感操作硬拒（登录 / 付款 / 验证码，与措辞无关）
 *  L5 单任务队列 + 取消语义（同一时刻只允许一个动作；协作式取消，不假装强杀外部进程）
 *  L6 提示注入防护（动作白名单 + 参数净化 + 外部文本一律当数据）
 *  L7 可核对回执与审计（sha256 链，记录授权 / 动作 hash / 结果 / 耗时）
 *
 * 授权路线：默认不授予任何能力，用户按 token 逐项下放；授权纯内存、重启清零、急停覆盖一切。
 * 本模块不读写盘、不联网、不持久化；真实执行由宿主注入的 executor 完成。
 */
import { createHash } from "node:crypto";
import { assess as assessHardReject } from "./coopanionSafety.mjs";

export const DESKTOP_SINKS = Object.freeze({
  OBSERVE: "desktop.observe",
  CONTROL: "desktop.control",
});

export const DESKTOP_OPS = Object.freeze({
  ENABLE: "op:desktop.enable",
  EXECUTE: "op:desktop.execute",
  PROPOSE: "op:desktop.propose",
  CANCEL: "op:desktop.cancel",
});

export const DEFAULT_GRANT_TOKENS = Object.freeze([
  "sink:desktop.observe", "sink:desktop.control",
  DESKTOP_OPS.ENABLE, DESKTOP_OPS.EXECUTE,
]);

/* 动作白名单：observe 只读 / control 会动键鼠。未登记一律拒（fail-closed）。 */
export const ACTIONS = Object.freeze({
  "screen.read": { side: "observe", fields: ["region"] },
  "window.list": { side: "observe", fields: [] },
  "app.launch": { side: "control", fields: ["target", "args"] },
  "key.press": { side: "control", fields: ["target"] },
  "text.type": { side: "control", fields: ["value"] },
  "mouse.click": { side: "control", fields: ["x", "y"] },
});

const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
const str = (v, max = 200) => typeof v === "string" ? v.slice(0, max) : "";
const TICKET_TTL_MS = 30_000;
const PROBE_TTL_MS = 60_000;   // readiness 证据会过期，不能一次探测永久有效

/* L1 readiness 的证据契约：只有宿主明确给出「已验证 + 可核对的证据摘要」才算就绪。
 * 「没抛错 / 返回了个空壳」不是可用性证据 —— 2026-11-13 真起桥冒烟暴露的缺陷：
 * 当时 probe 只判 r.isError，桥内 executor 又恒为函数，导致执行器其实没核实时就 enabled。
 * 证据只许是工具/会话摘要，不许带屏幕原文或像素。 */
function verifiedProbe(p) {
  return !!(p && p.ok === true && p.verified === true &&
    typeof p.evidence === "string" && p.evidence.length > 0);
}
const AUDIT_MAX = 300;
const FORBIDDEN_PARAM = /(https?:\/\/|password|passwd|otp|验证码|token|secret|api[_-]?key|creditcard|银行卡)/i;
const FORBIDDEN_KEY = /^(__proto__|constructor|prototype)$/i;

/** L6：动作与参数净化。只留白名单字段；命中可疑串即拒；返回可核对的规范化动作。 */
export function sanitizeAction(raw) {
  const a = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!a) return { ok: false, code: "bad-action" };
  const type = str(a.type, 32);
  const rule = ACTIONS[type];
  if (!rule) return { ok: false, code: "action-not-allowlisted", reason: "动作不在白名单内" };

  const clean = { type, side: rule.side, asData: true };
  for (const key of rule.fields) {
    if (FORBIDDEN_KEY.test(key)) return { ok: false, code: "bad-key" };
    const v = a[key];
    if (v === undefined || v === null) continue;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return { ok: false, code: "bad-number" };
      clean[key] = Math.max(-100000, Math.min(100000, v));
      continue;
    }
    if (Array.isArray(v)) {
      const arr = v.slice(0, 8).map((x) => str(x, 120));
      if (arr.some((x) => FORBIDDEN_PARAM.test(x))) return { ok: false, code: "forbidden-param" };
      clean[key] = arr;
      continue;
    }
    const s = str(v, 500).replace(/[\u0000-\u001f\u007f]/g, " ");
    if (FORBIDDEN_PARAM.test(s)) return { ok: false, code: "forbidden-param" };
    clean[key] = s;
  }
  /* 硬拒的文本面：动作描述本身也要过一遍，与用户怎么措辞无关。 */
  const probeText = [type, ...Object.values(clean).map((x) => typeof x === "string" ? x : JSON.stringify(x))].join(" ");
  const hard = assessHardReject(probeText);
  if (hard.hardRejected) {
    return { ok: false, code: "hard-rejected", category: hard.category, reason: "登录 / 付款 / 凭证类操作一律不代劳" };
  }
  clean.hash = sha(JSON.stringify(clean));
  return { ok: true, action: Object.freeze(clean) };
}

export function createDesktopAgent(opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const executor = typeof opts.executor === "function" ? opts.executor : null;
  const guiLock = opts.guiLock || null;
  const probe = typeof opts.probe === "function" ? opts.probe : null;
  const isStopped = typeof opts.isStopped === "function" ? opts.isStopped : () => false;
  const hasGrant = typeof opts.hasGrant === "function" ? opts.hasGrant : () => false;

  let enabled = false;                 // L1 默认关
  let current = null;                  // L5 单任务
  const tickets = new Map();           // L2 一次性审批票
  const receipts = [];                 // L7 append-only 链
  const stats = { proposed: 0, executed: 0, observed: 0, denied: 0, cancelled: 0, yielded: 0, failed: 0 };
  let seq = 0;
  let head = "0".repeat(64);
  let probeCache = null;

  function receipt(kind, detail) {
    const at = now();
    const row = {
      seq: ++seq, at, kind,
      actionHash: detail.actionHash || null,
      grants: (detail.grants || []).slice(),
      outcome: detail.outcome,
      /* 取消原因来自外部请求，净化控制字符，防止往审计链里塞换行 / 伪记录。 */
      reason: str(detail.reason || "", 200).replace(/[\u0000-\u001f\u007f]/g, " "),
      /* L7：把 readiness 证据一起钉进链里，事后能核对「凭什么开的 / 凭什么拒的」。 */
      verified: detail.verified === undefined ? null : Boolean(detail.verified),
      evidence: detail.evidence ? str(detail.evidence, 160) : null,
      /* L3 安全点：回执要写清「停下前做到了哪一步」，不能只留一个 aborted 了事。 */
      stage: detail.stage ? str(detail.stage, 80) : null,
      interrupted: detail.interrupted === true,
      note: detail.note ? str(detail.note, 160) : null,
      ms: Number(detail.ms) || 0,
      prev: head,
    };
    row.digest = sha([head, row.seq, row.kind, row.actionHash, row.outcome, row.reason, at].join("|"));
    head = row.digest;
    const frozen = Object.freeze(row);
    receipts.push(frozen);
    if (receipts.length > AUDIT_MAX) receipts.shift();
    return frozen;
  }

  function deny(code, reason, extra = {}) {
    stats.denied += 1;
    receipt("denied", {
      outcome: "denied",
      reason: code + (reason ? ":" + reason : ""),
      actionHash: extra.actionHash || null,
      grants: Array.isArray(extra.grants) ? extra.grants : (extra.needGrant ? [].concat(extra.needGrant) : []),
      verified: extra.verified === undefined ? null : Boolean(extra.verified),
      evidence: extra.evidence || null,
      stage: extra.stage ? str(extra.stage, 80) : null,
      interrupted: extra.interrupted === true,
      note: extra.note ? str(extra.note, 160) : null,
    });
    return { ok: false, code, reason: reason || code, ...extra };
  }

  function grantsFor(side) {
    return side === "observe"
      ? ["sink:desktop.observe"]
      : ["sink:desktop.control", DESKTOP_OPS.EXECUTE];
  }

  /** L1 readiness：拿不到可核对证据就明确报告不可用，不假装能力就绪。 */
  async function readiness(force = false) {
    const cached = probeCache;
    const fresh = cached && now() - cached.checkedAt < PROBE_TTL_MS && !isStopped();
    if (!force && fresh) return cached;
    let probeResult = { ok: false, verified: false, reason: "no-probe-wired" };
    if (probe) {
      try {
        const p = await probe();
        probeResult = p && typeof p === "object"
          ? p : { ok: false, verified: false, reason: "probe-empty" };
      } catch (e) {
        probeResult = { ok: false, verified: false, reason: "probe-threw:" + String((e && e.message) || e).slice(0, 100) };
      }
    }
    const executorWired = typeof executor === "function";
    const verified = verifiedProbe(probeResult);
    const stopped = Boolean(isStopped());
    probeCache = Object.freeze({
      ok: executorWired && verified && !stopped,
      verified,
      evidence: verified ? str(probeResult.evidence, 160) : null,
      probeReason: verified ? "" : str(probeResult.reason || "probe-unverified", 120),
      enabled,
      executorWired,
      guiLockWired: Boolean(guiLock),
      /* 只透传摘要字段，宿主 probe 的其它返回（可能含屏幕内容）一律不进缓存 / 审计。 */
      probe: Object.freeze({
        ok: Boolean(probeResult.ok), verified,
        reason: str(probeResult.reason || "", 120),
        evidence: verified ? str(probeResult.evidence, 160) : null,
      }),
      stopped,
      grants: Object.fromEntries(DEFAULT_GRANT_TOKENS.map((t) => [t, hasGrant(t)])),
      checkedAt: now(),
    });
    return probeCache;
  }

  function status() {
    return {
      ok: true, enabled, busy: Boolean(current && !current.done),
      current: current ? { id: current.id, type: current.type, startedAt: current.startedAt, cancelled: current.cancelled } : null,
      actions: Object.keys(ACTIONS), sinks: { ...DESKTOP_SINKS },
      stats: { ...stats }, head, receipts: receipts.length,
      defaultOff: true, persistent: false,
      probe: probeCache ? {
        ok: probeCache.ok, verified: probeCache.verified,
        evidence: probeCache.evidence, reason: probeCache.probeReason,
        checkedAt: probeCache.checkedAt,
      } : null,
    };
  }

  /** L1 能力开关：必须显式授权，且 readiness 拿出可核对证据才放行。 */
  async function setEnabled(on, ctx = {}) {
    let r = null;
    if (on) {
      if (isStopped()) return deny("stopped", "急停期间不开启能力");
      if (!hasGrant(DESKTOP_OPS.ENABLE) || !hasGrant("sink:desktop.control")) {
        return deny("needs-grant", "需要 op:desktop.enable 与 sink:desktop.control", { needGrant: [DESKTOP_OPS.ENABLE, "sink:desktop.control"] });
      }
      r = await readiness(true);
      if (!r.ok) {
        return deny("not-ready", "执行器或环境探测未通过（缺少可核对证据）", {
          readiness: r, verified: false, evidence: r.probeReason || "probe-unverified",
        });
      }
    }
    enabled = Boolean(on);
    /* 回执必须复述真实探测结果：旧版先清空 probeCache 再读它，probeOk 恒 false 却回 ok:true。 */
    const sw = receipt("switch", {
      outcome: enabled ? "enabled" : "disabled",
      grants: [DESKTOP_OPS.ENABLE],
      verified: r ? r.verified : null,
      evidence: r ? r.evidence : null,
    });
    probeCache = null;
    return {
      ok: true, enabled,
      readiness: {
        executorWired: typeof executor === "function",
        probeOk: r ? r.verified : null,
        evidence: r ? r.evidence : null,
      },
      receipt: sw,
    };
  }

  /** L2 计划：只算不做，产出一次性审批票。票绑定动作 hash，30 秒过期，用完即废。 */
  function propose(raw, ctx = {}) {
    const s = sanitizeAction(raw);
    if (!s.ok) return deny(s.code, s.reason || "");
    if (isStopped()) return deny("stopped", "急停期间不产出新计划");
    if (!enabled) return deny("disabled", "能力开关默认关闭");
    const need = grantsFor(s.action.side);
    const missing = need.filter((t) => !hasGrant(t));
    stats.proposed += 1;
    const ticket = {
      id: "dt-" + (++seq) + "-" + s.action.hash.slice(0, 8),
      actionHash: s.action.hash,
      side: s.action.side,
      issuedAt: now(),
      expiresAt: now() + TICKET_TTL_MS,
      used: false,
    };
    tickets.set(ticket.id, ticket);
    receipt("propose", { outcome: "proposed", actionHash: s.action.hash, grants: need });
    return {
      ok: true, ticket, plan: { type: s.action.type, side: s.action.side, fields: { ...s.action } },
      risk: { hardRejectChecked: true, paramSanitized: true, singleTaskQueue: true, cancellable: true, asData: true },
      needGrant: need, missingGrant: missing,
      executable: missing.length === 0,
    };
  }

  async function runAction(side, action, ctx = {}) {
    /* L5：单任务队列在派发层统一兜住，observe 也不许并发插队覆盖 current。 */
    if (current && !current.done) return deny("busy", "单任务队列：已有动作在执行", {
      actionHash: action.hash, stage: "before-dispatch", note: "没有派发新动作",
    });
    const t0 = now();
    const controller = new AbortController();
    current = {
      id: "run-" + (++seq), type: action.type, actionHash: action.hash,
      startedAt: t0, cancelled: false, done: false, controller,
    };
    let lease = null;
    try {
      /* L5：动键鼠前先拿 GUI 独占锁，用户一动就让位。 */
      if (side === "control" && guiLock && typeof guiLock.acquire === "function") {
        lease = guiLock.acquire({ owner: "desktopAgent", ttlMs: 20000, meta: { actionHash: action.hash } });
        if (!lease || lease.ok === false) return deny("gui-busy", "GUI 锁被占用，本轮不动", {
          actionHash: action.hash, stage: "gui-lock", note: "未取得 GUI 独占锁，键鼠未动",
        });
      }
      if (current.cancelled || isStopped()) return deny("aborted", "任务在派发前被取消或急停", {
        actionHash: action.hash, stage: "before-dispatch", interrupted: true,
        note: "尚未派发任何外部动作",
      });
      if (!executor) return deny("no-executor", "真实执行器未接入", {
        actionHash: action.hash, stage: "before-dispatch", note: "执行器未接线，未派发",
      });
      const r = await executor(action, { signal: controller.signal, side });
      /* 安全点：本地取消不证明外部没执行，回执必须把这句诚实话一起钉进去。 */
      if (current.cancelled || isStopped()) return deny("aborted", "任务执行后被取消或急停，结果不采信", {
        actionHash: action.hash, stage: "after-dispatch", interrupted: true,
        note: "外部动作可能已发生；本地不采信其结果，请核对桌面状态",
      });
      if (r && r.interrupted === true) return deny("aborted", "执行器在安全点停下", {
        actionHash: action.hash, stage: "executor-interrupted", interrupted: true,
        note: "本地已停止等待；外部调用可能仍在收尾，结果不采信",
      });
      const ok = !r || r.isError !== true;
      if (!ok) stats.failed += 1;
      else if (side === "observe") stats.observed += 1;
      else stats.executed += 1;
      const rec = receipt(side === "observe" ? "observe" : "execute", {
        outcome: ok ? "ok" : "failed", actionHash: action.hash,
        grants: grantsFor(side), ms: Math.max(0, now() - t0),
        reason: ok ? "" : str((r && r.error) || "executor-error", 120),
      });
      return { ok, receipt: rec, result: ok ? { toolResult: true } : null, reason: ok ? "" : "执行器返回错误" };
    } catch (e) {
      stats.failed += 1;
      return deny("executor-threw", String((e && e.message) || e).slice(0, 160), { actionHash: action.hash });
    } finally {
      if (lease && lease.token && guiLock && typeof guiLock.release === "function") {
        try { guiLock.release(lease.token, "desktopAgent-done"); } catch {}
      }
      if (current) current.done = true;
      current = null;
    }
  }

  /** L2 看：只读动作，只需 sink:desktop.observe，走同一条净化 / 队列 / 回执链。 */
  async function observe(raw, ctx = {}) {
    const s = sanitizeAction({ ...(raw || {}), type: str(raw && raw.type, 32) || "window.list" });
    if (!s.ok) return deny(s.code, s.reason || "");
    if (s.action.side !== "observe") return deny("side-mismatch", "observe 不接受会动键鼠的动作");
    if (!enabled) return deny("disabled", "能力开关默认关闭");
    if (!hasGrant("sink:desktop.observe")) return deny("needs-grant", "需要 sink:desktop.observe", { needGrant: "sink:desktop.observe" });
    if (isStopped()) return deny("stopped", "急停期间不观察");
    return runAction("observe", s.action, ctx);
  }

  /** L2 动：必须持一次性票 + 逐项授权，票与动作 hash 绑定，过期 / 复用 / 篡改一律拒。 */
  async function execute(raw, ctx = {}) {
    const ticketId = str(ctx && (ctx.ticketId || raw.ticketId), 80);
    const ticket = tickets.get(ticketId);
    if (!ticket) return deny("no-ticket", "执行必须先 propose 并持票");
    if (ticket.used) return deny("ticket-used", "审批票是一次性的");
    if (now() > ticket.expiresAt) return deny("ticket-expired", "审批票已过期");
    if (!ticket || !ticketId.startsWith("dt-") || typeof ticket.actionHash !== "string") {
      return deny("bad-ticket", "票校验失败");
    }
    ticket.used = true;
    tickets.delete(ticketId);

    const s = sanitizeAction(raw);
    if (!s.ok) return deny(s.code, s.reason || "");
    if (s.action.hash !== ticket.actionHash) return deny("action-mismatch", "执行动作与审批时的动作不一致");
    if (s.action.side !== "control") return deny("side-mismatch", "execute 只接受 control 侧动作");
    if (!enabled) return deny("disabled", "能力开关默认关闭");
    if (isStopped()) return deny("stopped", "急停期间不执行");
    if (current && !current.done) return deny("busy", "单任务队列：已有动作在执行");
    const missing = grantsFor("control").filter((t) => !hasGrant(t));
    if (missing.length) return deny("needs-grant", "缺少授权 " + missing.join("、"), { needGrant: missing });
    return runAction("control", s.action, ctx);
  }

  /** L3 取消：安全方向，默认放行，不需要授权。协作式，不强杀已派发的外部进程。 */
  function cancel(reason = "user-cancel") {
    if (current && !current.done) {
      current.cancelled = true;
      try { current.controller.abort(); } catch {}
      stats.cancelled += 1;
      receipt("cancel", {
        outcome: "cancelled", reason: str(reason, 80),
        actionHash: current.actionHash || null, stage: "user-cancel", interrupted: true,
        note: "协作式取消：本地已停，外部动作可能仍在收尾，结果不采信",
      });
      return { ok: true, cancelled: true, cooperative: true };
    }
    return { ok: true, cancelled: false, cooperative: true };
  }

  /** L3 让位：用户物理输入 → GUI 锁作废 + 当前任务取消。 */
  function yieldByUser(reason = "user-took-control") {
    stats.yielded += 1;
    if (guiLock && typeof guiLock.yieldByUser === "function") {
      try { guiLock.yieldByUser(reason); } catch {}
    }
    const c = cancel(reason);
    receipt("yield", { outcome: "yielded", reason: str(reason, 80) });
    return { ok: true, yielded: true, cancelled: c.cancelled };
  }

  function audit(limit = 50) {
    return {
      ok: true, format: "orb-desktop-audit-v1", head,
      items: receipts.slice(-Math.max(1, Math.min(limit, AUDIT_MAX))).map((r) => ({ ...r })),
      stats: { ...stats }, persistent: false, containsChatText: false,
    };
  }

  return Object.freeze({
    readiness, status, setEnabled, propose, observe, execute, cancel, yieldByUser, audit,
  });
}

export default { createDesktopAgent, sanitizeAction, ACTIONS, DESKTOP_SINKS, DESKTOP_OPS, DEFAULT_GRANT_TOKENS };
