/* 三段判定与 stop 回执的统一口径（2026-11-17 P1-3）。
 *
 * 命令跑成功 ≠ 控件动作成功 ≠ 业务结果成立。ORB 里这三件事原先散在
 * p3VerifyLite / outcomeEvidence / creditLedger / 面板 OUTCOME 里，各写各的；
 * 用户看到的是「明明停了却说完成」。这里只做**归一化**，不新建状态机：
 *   · commandOk / controlOk / businessOk 三段各自独立，互不替代；
 *   · stopped / aborted / stale 的结果一律 adoption=not-adopted，不进成功链路；
 *   · 缺失证据一律 false（fail-closed），不许把「没记」当成「成功」。
 */
const freeze = Object.freeze;

export const CODE = freeze({
  OK: "ok",
  PENDING: "pending",
  COMMAND_FAILED: "command-failed",
  CONTROL_FAILED: "control-failed",
  BUSINESS_FAILED: "business-failed",
  STOPPED_NOT_ADOPTED: "stopped-not-adopted",
});

export const ADOPTION = freeze({ PENDING: "pending", ADOPTED: "adopted", NOT_ADOPTED: "not-adopted" });

const boolOf = (v) => (typeof v === "boolean" ? v : null);

function stageOf(explicit, evidence) {
  const direct = boolOf(explicit);
  if (direct !== null) return direct;
  if (typeof evidence === "boolean") return evidence;
  const e = evidence && typeof evidence === "object" ? evidence : null;
  if (!e) return false;
  if (boolOf(e.ok) !== null) return e.ok;
  if (e.exitCode !== undefined) return Number(e.exitCode) === 0;
  if (Array.isArray(e.signals)) return e.signals.length > 0 && e.signals.every((x) => Boolean(x));
  return false;
}

function stoppedOf(input) {
  const stopped = input.stopped === true || input.aborted === true || input.stale === true;
  const kind = stopped
    ? (input.aborted === true ? "aborted" : input.stale === true ? "stale" : "stopped")
    : "";
  return { stopped, kind };
}

/** 统一判定。三段都真且未被停，才允许 adopted=true。 */
export function decide(input = {}) {
  const i = input && typeof input === "object" ? input : {};
  const { stopped, kind } = stoppedOf(i);
  const commandOk = stageOf(i.commandOk, i.commandEvidence);
  const controlOk = stageOf(i.controlOk, i.controlEvidence);
  const businessOk = stageOf(i.businessOk, i.businessEvidence);
  const success = !stopped && commandOk && controlOk && businessOk;
  const adoption = success ? ADOPTION.ADOPTED : ADOPTION.NOT_ADOPTED;
  const reasonCode = stopped ? CODE.STOPPED_NOT_ADOPTED
    : !commandOk ? CODE.COMMAND_FAILED
      : !controlOk ? CODE.CONTROL_FAILED
        : !businessOk ? CODE.BUSINESS_FAILED
          : CODE.OK;
  const stopReason = String(i.stopReason || "").trim().slice(0, 160);
  const verdictText = stopped
    ? `已作废/未采纳（${kind}${stopReason ? "：" + stopReason : ""}）`
    : success
      ? "三段均成立，结果采纳"
      : `未采纳（${reasonCode}）：命令 ${commandOk ? "成" : "败"} / 控件 ${controlOk ? "成" : "败"} / 业务 ${businessOk ? "成" : "败"}`;
  return freeze({
    ok: success,
    success,
    adopted: success,
    adoption,
    stopped,
    stopKind: kind,
    commandOk,
    controlOk,
    businessOk,
    reasonCode,
    verdictText,
  });
}

/** stop / 作废专用：即使业务段本来为真，也不许进入成功链路。 */
export function stopReceipt(input = {}) {
  const i = input && typeof input === "object" ? input : {};
  return decide({
    ...i,
    stopped: true,
    commandOk: i.commandOk,
    controlOk: i.controlOk,
    businessOk: i.businessOk,
  });
}

/** 任务开工时的占位回执：三段一律未证，绝不默认成功。 */
export function pending() {
  return freeze({
    ok: false,
    success: false,
    adopted: false,
    adoption: ADOPTION.PENDING,
    stopped: false,
    stopKind: "",
    commandOk: false,
    controlOk: false,
    businessOk: false,
    reasonCode: CODE.PENDING,
    verdictText: "执行中，三段尚未判定",
  });
}

/** 把判定写回 job 回执：嵌套 verdict 是权威，顶层字段给面板/旧调用方兜底。 */
export function withVerdict(job = {}, verdict = pending()) {
  const j = job && typeof job === "object" ? job : {};
  const v = verdict && typeof verdict === "object" ? verdict : pending();
  return freeze({
    ...j,
    verdict: v,
    commandOk: v.commandOk,
    controlOk: v.controlOk,
    businessOk: v.businessOk,
    adoption: v.adoption,
    verdictText: v.verdictText,
  });
}

/** 反例自检：必须证明 command 成而 control 败不报成功、stop 不采纳。 */
export function selfTest() {
  const cases = [
    ["all-ok", decide({ commandOk: true, controlOk: true, businessOk: true }).ok === true],
    ["control-failed", decide({ commandOk: true, controlOk: false, businessOk: true }).reasonCode === CODE.CONTROL_FAILED],
    ["business-failed", decide({ commandOk: true, controlOk: true, businessOk: false }).reasonCode === CODE.BUSINESS_FAILED],
    ["stop-not-adopted", stopReceipt({ commandOk: true, controlOk: true, businessOk: true, stopReason: "急停" }).adoption === ADOPTION.NOT_ADOPTED],
    ["missing-evidence-fails", decide({}).ok === false],
    ["pending-never-success", pending().ok === false],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  return freeze({
    ok: failed.length === 0,
    failed: freeze(failed),
    note: "三段判定必须能证明该失败时失败；停掉的结果不许冒充成功。",
  });
}

export default { CODE, ADOPTION, decide, stopReceipt, pending, withVerdict, selfTest };
