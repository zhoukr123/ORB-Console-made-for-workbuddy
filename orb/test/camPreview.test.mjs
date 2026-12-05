/* 摄像头常驻预览小窗 · 静态契约回归锁（2026-11-14）。
 *
 * 这条链跨 4 层：panel.html 的录制生命周期 → preload 白名单 → main.js 的
 * cam-stage-open/preview 与截图排除 → camstage.html 的 getUserMedia/stopCam。
 * 任何一层少一行都不会编译报错，只会「录屏时看不到预览」「预览被抓进成片重影」
 * 或「摄像头关不掉」。这里把不变量用源码文本断言钉死：不起 Electron、不起桥、
 * 不碰 DOM，纯 fs.readFileSync + assert.match / doesNotMatch。
 *
 * 用法：node --test test/camPreview.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const MAIN = read("desktop/main.js");
const CAM = read("desktop/camstage.html");
const PRELOAD = read("desktop/preload.js");
const PANEL = read("desktop/panel.html");

/* 精确切片：反向断言只能看 preview 正文，绝不能把 layout 分支算进来 ——
 * layout 本来就有 timer / hideForCamStage，混在一起会让 doesNotMatch 永远红。 */
const OPEN = MAIN.indexOf("safeHandle(\"cam-stage-open\"");
const OPEN_END = MAIN.indexOf("}, (_e, opts) => ({ ok: false, error: \"摆位通道不可用\" }));", OPEN);
assert.ok(OPEN > 0 && OPEN_END > OPEN, "找不到 cam-stage-open 的抽取边界");
const OPEN_BODY = MAIN.slice(OPEN, OPEN_END);

const LAYOUT_START = OPEN_BODY.indexOf("if (mode === \"layout\") {");
const PREVIEW_START = OPEN_BODY.indexOf("camStagePending = { mode: \"preview\", init };");
assert.ok(LAYOUT_START > 0 && PREVIEW_START > LAYOUT_START, "layout / preview 分支边界被改动");
const LAYOUT = OPEN_BODY.slice(LAYOUT_START, PREVIEW_START);
const PREVIEW = OPEN_BODY.slice(PREVIEW_START);

const SHIELD_I = MAIN.indexOf("function setShieldState(on) {");
const SHIELD = MAIN.slice(SHIELD_I, MAIN.indexOf("function setCaptureShield", SHIELD_I));
const FINISH_I = MAIN.indexOf("function finishCamStage(msg) {");
const FINISH = MAIN.slice(FINISH_I, MAIN.indexOf("safeHandle(\"cam-stage-init\"", FINISH_I));
const INIT_I = MAIN.indexOf("safeHandle(\"cam-stage-init\"");
const INIT_FN = MAIN.slice(INIT_I, MAIN.indexOf("ipcMain.on(\"cam-stage-done\"", INIT_I));
const CLOSE_I = MAIN.indexOf("function closeCamStageWindow() {");
const CLOSE_FN = MAIN.slice(CLOSE_I, MAIN.indexOf("function finishCamStage", CLOSE_I));
const CAM_FINISH_I = CAM.indexOf("function finish(kind) {");
const CAM_FINISH = CAM.slice(CAM_FINISH_I, CAM.indexOf("function stopCam()", CAM_FINISH_I));
const REC_I = PANEL.indexOf("recBarEvent(type) {");
const REC = PANEL.slice(REC_I, PANEL.indexOf("onRecCmd(cmd)", REC_I));

test("main.js · shield / cam-preview-close / mode 分支 / init.mode", () => {
  assert.match(SHIELD, /shieldWin\(camStageWin, "camStage", captureShieldOn\);/,
    "setShieldState 必须把预览窗一起排除截图");
  assert.match(MAIN, /safeHandle\("cam-preview-close"/, "必须有 cam-preview-close handler");
  assert.match(OPEN_BODY, /const mode = o\.mode === "preview" \? "preview" : "layout";/,
    "mode 必须白名单解析，非法值一律归 layout");
  assert.match(OPEN_BODY, /camStagePending = \{ mode: "preview", init \};/, "必须有 preview 分支");
  assert.match(INIT_FN, /return p \? p\.init :/, "cam-stage-init 正常流程返回 p.init");
  assert.equal((INIT_FN.match(/mode: "layout"/g) || []).length, 2,
    "cam-stage-init 两个兜底对象都带 mode");
  assert.match(OPEN_BODY, /const init = \{[\s\S]{0,220}?\bmode,/,
    "camStagePending.init 里的 init 对象必须带 mode 字段");
});

test("main.js · finishCamStage 对 preview 早退；预览窗走 close() 而非 destroy()", () => {
  assert.match(FINISH, /if \(pending\.mode === "preview"\) return;/, "preview 不得被 finishCamStage 关掉");
  assert.ok(FINISH.indexOf("if (pending.mode === \"preview\") return;") < FINISH.indexOf("camStagePending = null;"),
    "guard 必须在清 pending 之前");
  assert.match(CLOSE_FN, /win\.close\(\)/, "预览窗必须走正常卸载，stopCam 才会跑");
  assert.doesNotMatch(CLOSE_FN, /win\.destroy\(\)/, "destroy 不派发 unload，不能用于预览窗");
});

test("main.js · preview 分支反向断言：不超时 / 不隐藏 / 不走 finishCamStage / 不 resolve", () => {
  assert.doesNotMatch(PREVIEW, /setTimeout/, "preview 常驻，不得挂 180 秒超时");
  assert.doesNotMatch(PREVIEW, /hideForCamStage\(\)/, "preview 不得藏其它窗口");
  assert.doesNotMatch(PREVIEW, /finishCamStage\(/, "preview 不得走 finishCamStage");
  assert.doesNotMatch(PREVIEW, /\.resolve\s*\(/, "preview 不得 resolve 摆位结果");
  assert.match(PREVIEW, /return \{ ok: true \};/, "preview 立即返回 ok，不等待窗口生命周期");
});

test("main.js · layout 分支未回归：仍保留 180 秒 timer 与 hideForCamStage", () => {
  assert.match(LAYOUT, /timer: setTimeout\(/, "layout 仍挂 pending timer");
  assert.match(LAYOUT, /180000\)/, "layout 超时仍是 180 秒");
  assert.match(LAYOUT, /hideForCamStage\(\);/, "layout 仍隐藏其它窗口");
  assert.match(LAYOUT, /finishCamStage\(\{ kind: "loadfail" \}\)/, "layout 加载失败仍走 finishCamStage");
  assert.match(LAYOUT, /return result;/, "layout 仍 await 摆位结果");
});

test("main.js · 创建窗口后按 captureShieldOn 补 shieldWin", () => {
  assert.match(OPEN_BODY, /if \(captureShieldOn\) shieldWin\(win, "camStage", true\);/,
    "录屏 shield 早于窗口创建，创建后必须补一次排除");
});

test("camstage.html · video / 取流 / 预览三函数", () => {
  assert.match(CAM, /<video id="camLive" autoplay muted playsinline>/, "必须有预览 video");
  assert.match(CAM, /#camLive\s*\{[\s\S]{0,300}?display: none/, "video 默认隐藏");
  assert.match(CAM, /transform: scaleX\(-1\)/, "镜像只作用预览层");
  assert.match(CAM, /function stopCam\(\)/, "必须能停流");
  assert.match(CAM, /async function startCam\(/, "必须有取流入口");
  assert.match(CAM, /function enterPreviewMode\(/, "必须有 preview 模式入口");
  assert.match(CAM, /navigator\.mediaDevices\.getUserMedia/, "必须真取摄像头");
  assert.match(CAM, /video\.deviceId = \{ exact: id \}/, "设备用 exact 锁定");
});

test("camstage.html · 卸载清理 / 失败降级 / preview guard", () => {
  assert.match(CAM, /getTracks\(\)\.forEach/, "stopCam 停所有 track");
  assert.match(CAM, /srcObject = null/, "stopCam 断开 video");
  for (const ev of ["beforeunload", "pagehide", "unload"]) {
    assert.match(CAM, new RegExp("addEventListener\\(['\"]" + ev + "['\"],\\s*stopCam\\)"),
      ev + " 必须挂 stopCam");
  }
  assert.match(CAM, /function showFallback\(/, "必须有失败降级");
  assert.match(CAM, /catch \(e\) \{\s*showFallback\(/, "getUserMedia 失败必须走降级，不黑窗");
  assert.match(CAM_FINISH, /if \(previewMode\) return;/, "finish() 里 preview 不得回传 done");
});

test("preload.js · camPreviewClose 暴露且 camStageOpen 保持透传", () => {
  assert.match(PRELOAD, /camPreviewClose:\s*\(\)\s*=>\s*ipcRenderer\.invoke\("cam-preview-close"\)/);
  assert.match(PRELOAD, /camStageOpen:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\("cam-stage-open", opts \|\| \{\}\)/,
    "camStageOpen 原样透传（含 mode），不得改成固定参数");
});

test("panel.html · recBarEvent 的 start/stop 钩子与串行链", () => {
  assert.match(REC, /if \(t === ['"]start['"]\) this\.openCamPreview\(\);/);
  assert.match(REC, /else if \(t === ['"]stop['"]\) this\.closeCamPreview\(\);/);
  assert.match(PANEL, /_queueCamPreview\(job\) \{/, "必须有串行链方法");
  assert.match(PANEL, /this\.camPreviewChain = this\.camPreviewChain\.then\(job\)\.catch\(\(\) => \{\}\);/,
    "open/close 必须串到同一条链，避免刚 start 就 stop 的竞态");
  assert.match(PANEL, /this\.camPreviewChain = Promise\.resolve\(\);/, "constructor 必须初始化链");
});

test("摆位模式未回归：2 处原调用不带 mode，默认归 layout", () => {
  const calls = [...PANEL.matchAll(/camStageOpen\(\{([\s\S]*?)\}\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 3, "至少有 3 处 camStageOpen 调用：2 处摆位 + 1 处 preview");
  assert.equal(calls.filter((c) => /mode:\s*['"]preview['"]/.test(c)).length, 1,
    "恰有 1 处显式 mode: preview");
  assert.ok(calls.filter((c) => !/mode\s*:/.test(c)).length >= 2,
    "至少 2 处摆位调用不带 mode，走默认 layout");
});

/* ── 摄像头小框开关（2026-11-26）：enabled 从「只写不读」变成两道执行门 ──────
 * 根因：recCam.enabled 只有 set-reccam 写入 + renderCamSettings 显示，
 * 没有任何执行路径读它 → 用户关掉后开录屏，预览窗照弹、摄像头照采。
 * 修复要点：面板 openCamPreview 关时不发请求；主进程 cam-stage-open
 * preview 分支只认落盘的 state.recCam.enabled，不看面板传来的 o.cam.enabled。 */
const OCP_I = PANEL.indexOf("openCamPreview() {");
const OCP_END = PANEL.indexOf("closeCamPreview()", OCP_I);
const OCP = PANEL.slice(OCP_I, OCP_END > 0 ? OCP_END : OCP_I + 900);
const GATE_I = OPEN_BODY.indexOf('if (mode === "preview") {');
const GATE = OPEN_BODY.slice(GATE_I, LAYOUT_START > GATE_I ? LAYOUT_START : GATE_I + 400);

test("2026-11-26 · 面板 openCamPreview 关时不发开窗请求", () => {
  assert.match(OCP, /if \(!camPrefs\.enabled\) return;/,
    "开关关时必须在 camStageOpen 之前就返回，不能只靠主进程拦");
  /* guard 必须在 camStageOpen 调用之前，否则拦不住。 */
  assert.ok(OCP.indexOf("if (!camPrefs.enabled) return;") < OCP.indexOf("camStageOpen"),
    "enabled 门控必须排在 camStageOpen 之前");
});

test("2026-11-26 · 主进程 preview 门控只认落盘态，不信面板传值", () => {
  assert.match(GATE, /if \(mode === "preview"\) \{/);
  assert.match(GATE, /normalizeRecCam\(\);/, "门控前先归一，坏文件/缺字段按默认关");
  assert.match(GATE, /if \(!state\.recCam\.enabled\) return \{ ok: true, skipped: true, reason: "cam-disabled" \};/,
    "只认 state.recCam.enabled，且跳过是 ok:true（不是错误），幂等不影响录制");
  assert.doesNotMatch(GATE, /o\.cam\.enabled/,
    "绝不能信面板传来的 enabled —— 旧版面板 / 状态不同步会绕过开关");
  /* 门控必须在建窗之前。 */
  assert.ok(GATE_I < PREVIEW_START, "门控必须排在 preview 建窗分支之前");
});

test("2026-11-26 · 摆位（layout）链路不被开关门控误伤", () => {
  assert.doesNotMatch(PREVIEW, /cam-disabled/, "preview 正文保持原样，门控在它之前");
  assert.match(LAYOUT, /camStagePending = \{/, "layout 仍完整走摆位流程，不受 enabled 影响");
});

/* ---------- 2026-11-26 · 成片摄像头画中画合成 ----------
 * 此前"录屏时会叠加"是空头宣称：两条录制链路都没有摄像头帧。补能力后，
 * 这里钉死合成链路的关键不变量，防止哪天又退回"只开预览窗不写进成片"。 */
const PACK = read("pack.cjs");

test("2026-11-26 · 摄像头开启时跳过原生链路，改走可合成的 MediaRecorder", () => {
  assert.match(PANEL, /window\.OrbCamOverlay\.shouldComposite\(camPrefs/,
    "是否合成由 camPrefs.enabled + 浏览器能力共同判定");
  assert.match(PANEL, /if \(!this\.camCompositeOn && await this\.tryNativeStart\(\)\) return;/,
    "合成开着时绝不走原生（DXGI→MF 纹理直出无法插摄像头帧），否则成片又没有叠加");
});

test("2026-11-26 · 合成管线真的画屏幕+摄像头并替换录制流", () => {
  const fn = PANEL.indexOf("async attachCamOverlayPipeline() {");
  assert.ok(fn > 0, "必须有合成管线方法");
  const body = PANEL.slice(fn, fn + 4200);
  assert.match(body, /getUserMedia\(\{ video: OrbCamPick\.video\(\)/,
    "须自己拿摄像头流（预览窗是另一个渲染进程，流跨不过来）");
  assert.match(body, /ctx\.drawImage\(sv, 0, 0, W, H\)/, "屏幕画面打底");
  assert.match(body, /ctx\.drawImage\(v, crop\.sx/, "摄像头画中画叠加在屏幕上");
  assert.match(body, /ctx\.scale\(-1, 1\)/, "镜像与预览窗一致");
  assert.match(body, /canvas\.captureStream\(30\)/, "用合成后的 canvas 流作为录制源");
  assert.match(body, /keepAud\.forEach/, "音轨从原流搬过来，叠加后不能变静音");
  assert.match(body, /setInterval\(draw, 1000 \/ 30\)/, "逐帧用 setInterval，面板隐藏时 rAF 不可靠");
});

test("2026-11-26 · 摄像头开关关闭时零影响（原生链路照旧）", () => {
  assert.match(PANEL, /if \(this\.camCompositeOn\) \{\s*const composed = await this\.attachCamOverlayPipeline\(\)/,
    "只有合成开启才接管线");
  assert.match(PANEL, /if \(!composed\) \{\s*this\.camCompositeOn = false;/,
    "接线失败降级纯屏幕，绝不因叠加把录制弄挂");
  assert.match(PANEL, /if \(!this\.camCompositeOn && await this\.tryNativeStart\(\)\) return;/,
    "关着时原生链路原样优先");
});

test("2026-11-26 · 停录时拆合成管线并停摄像头流（指示灯不留）", () => {
  assert.match(PANEL, /this\.dropCamOverlayPipeline\(\);/, "stopTracks 必须先拆合成管线");
  const drop = PANEL.indexOf("dropCamOverlayPipeline() {");
  assert.ok(drop > 0);
  const body = PANEL.slice(drop, drop + 700);
  assert.match(body, /clearInterval\(this\.camDrawTimer\)/, "停逐帧定时器");
  assert.match(body, /this\.camStream\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/,
    "停摄像头轨，否则摄像头灯一直亮");
});

test("2026-11-26 · 提示文案按实际接线说真话", () => {
  assert.match(PANEL, /const camNote = this\.camCompositeOn \? '摄像头画面已叠加进成片/,
    "文案看 camCompositeOn 实际值，不再空头宣称");
  assert.match(PANEL, /画中画已叠加进成片 · 走合成录制/, "设置页文案同步更新");
});

test("2026-11-26 · camOverlay.js 与面板脚本均已登记进包", () => {
  assert.match(PACK, /'camOverlay\.js'/, "UMD 纯逻辑必须进包，否则便携版缺文件");
  assert.match(PANEL, /<script src="camOverlay\.js"><\/script>/, "面板须加载合成模块");
});
