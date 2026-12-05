/* 后台任务模型通道判定（2026-11-17）
 *
 * 用户原话：「当我切换到其他模型后仍走默认 cli 且积分消耗不显示」。
 * 根因不是选择没传，而是两条事实链没被钉死：
 *   ① 热启动 daemon 是常驻 --serve 进程，逐 run 在 HTTP body 里带 model 不保证生效；
 *   ② models.json 里若已有同名 alien 条目，CLI 会先拿它，ORB 新填的地址/Key 成了摆设。
 *
 * 这个模块只做确定性判定，不碰 IO：显式选档一律绕过 daemon，走 -p 把 --model
 * 真真切切传给 CLI；自定义模型（__custom__）按自己的额度计 token，不进 CLI token 账。
 * 面板也只显示 token 用量，不拿本地积分账冒充消耗。
 */
export const ENGINE = Object.freeze({ CUSTOM: "custom", CLI: "cli" });
export const CUSTOM_SENTINEL = "__custom__";
export const ROUTE = Object.freeze({ DAEMON: "daemon", CLI_PRINT: "cli-print" });

const str = (v) => String(v == null ? "" : v).trim();

/** 算出这一单实际该走哪条路。输入全部来自桥，模块本身不读文件、不发请求。 */
export function decide(input = {}) {
  const selected = str(input.selectedModel);
  const resolved = str(input.resolvedModel);
  const explicit = !!selected;                       // 空值才是「跟随 CLI 默认」
  const custom = selected === CUSTOM_SENTINEL;
  const conflict = input.conflict && typeof input.conflict === "object" ? input.conflict : null;
  const conflictBlocking = conflict && conflict.blocking === true;
  const customConfigured = input.customConfigured === true;
  const toolCallOk = input.toolCallOk !== false;
  const canRun = custom
    ? (customConfigured && toolCallOk && !conflictBlocking)
    : true;
  const engine = custom ? ENGINE.CUSTOM : ENGINE.CLI;
  const model = custom
    ? (resolved || "(自定义模型未注册)")
    : (resolved || selected || "(跟随 CLI)");
  /* 关键修正：只要用户显式选了档，daemon 就不参与。
     daemon 启动时没有 --model，逐 run 传 model 不是可靠契约；宁可多付一次进程
     冷启动，也不能让面板显示 A、CLI 实际跑 B。 */
  const useDaemon = canRun && input.daemonEnabled === true && !explicit && !custom;
  const route = useDaemon ? ROUTE.DAEMON : ROUTE.CLI_PRINT;
  const routeLabel = useDaemon ? "daemon 热启动" : "-p 一次性子进程";
  const spendsCredits = engine === ENGINE.CLI;

  const notes = [];
  if (explicit) {
    notes.push("显式选档：绕过 daemon，--model 直接传给 CLI");
    if (!custom) notes.push("内置模型档走 CLI；要跑自建接口请选「自定义模型」那一档");
  } else if (input.daemonEnabled === true) {
    notes.push("未显式选档：daemon 可用时走热启动，模型跟随 CLI 默认");
  } else {
    notes.push("未显式选档：走 CLI 默认档");
  }
  if (custom) {
    notes.push(customConfigured
      ? "自建接口按自己的额度计 token，不进 CLI token 账"
      : "自定义模型未配置，不能接管后台任务");
    if (!toolCallOk) notes.push("这条自定义模型只生成台词，不支持工具调用");
  } else {
    notes.push("CLI 通道计入 token 账；流式 result 帧没报 usage 的任务不会出现在明细里");
  }
  if (conflictBlocking) {
    notes.push("同名模型冲突：" + String(conflict.message || "CLI 会优先用清单里的旧条目"));
  }

  return Object.freeze({
    ok: canRun,
    code: !canRun
      ? (conflictBlocking ? "MODEL_CONFLICT" : customConfigured ? "TOOL_CALL_UNSUPPORTED" : "CUSTOM_NOT_CONFIGURED")
      : "",
    message: canRun ? "" : notes.filter((x) => /冲突|未配置|不支持工具/.test(x)).join("；"),
    engine,
    model,
    selected,
    explicit,
    route,
    routeLabel,
    useDaemon,
    spendsCredits,
    conflict,
    note: notes.join("；"),
  });
}

/** 把判定贴到任务成功回执上，让面板能显示「这一单到底谁跑的」。 */
export function receipt(info, result) {
  return Object.assign({}, result || {}, {
    engine: info.engine,
    model: info.model,
    route: info.route,
    routeLabel: info.routeLabel,
    spendsWorkBuddyCredits: info.spendsCredits,
    note: info.note,
    ...(info.conflict ? { conflict: info.conflict } : {}),
  });
}

/** 失败也要带 engine/model：否则报错时恰恰最需要核对「是不是用错了模型」。 */
export function fail(err, info) {
  const e = err instanceof Error ? err : new Error(String(err || "后台任务失败"));
  Object.assign(e, receipt(info, {}));
  if (info.code) e.code = info.code;
  return e;
}

/** 只读快照，供面板在派单前告诉用户「现在切到这个模型会走哪条路」。 */
export function snapshot(input = {}) {
  const d = decide(input);
  return Object.freeze({
    readOnly: true,
    sentinel: CUSTOM_SENTINEL,
    decision: d,
    explain: d.note,
  });
}
