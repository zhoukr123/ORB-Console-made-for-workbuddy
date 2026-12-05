/* 思考程度滑轨 + 积分用量显示的回归锁（2026-11-19）。
 *
 * 用户要求：删掉底部「接口 / 路由四枚」，默认固定自动；原位置放思考程度滑轨，
 * 新图标 / 动效 / 主题适配要做扎实，助理形态与伙伴形态共用同一档；
 * 同时修好"积分数字不随消耗变化"。
 *
 * 这里的断言只锁契约，不锁像素：
 *   · 路由 DOM 必须真的消失（不是 display:none 蒙混），route 变量恒 auto；
 *   · 思考四档必须贯通 UI → 主进程落盘 → 桥运行期生效 → CLI/自定义模型；
 *   · 图标走 currentColor、动效有 no-motion / reduced-motion 双兜底；
 *   · 积分主数值在没有可归因记录时透明回退到 token 用量，并带 ≈ 标记。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const panel = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "desktop", "panel.css"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "desktop", "main.js"), "utf8");
const preload = fs.readFileSync(path.join(ROOT, "desktop", "preload.js"), "utf8");
const companion = fs.readFileSync(path.join(ROOT, "desktop", "companionMode.js"), "utf8");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

test("路由四枚真的删掉：没有 data-route / routeSlider，route 恒 auto", () => {
  assert.doesNotMatch(panel, /data-route=/, "不能留任何手动接口按钮");
  assert.doesNotMatch(panel, /routeSlider/);
  assert.doesNotMatch(panel, /classList\.add\('sel'\)[\s\S]{0,80}data-route/);
  assert.match(panel, /let route = 'auto';/);
  /* 外部聚焦通道事件不再改 DOM，只维持自动 */
  assert.match(panel, /window\.orb\.onFocusRoute\(\(\) => \{ route = 'auto'; \}\);/);
});

test("思考程度滑轨四档齐备，助理 / 伙伴共用同一份 UI", () => {
  assert.match(panel, /id="thinkSlider"/);
  for (const lv of ["auto", "fast", "balanced", "deep"]) {
    assert.match(panel, new RegExp(`data-think="${lv}"`), `缺 ${lv} 档`);
  }
  assert.match(panel, /let thinkingLevel = 'auto';/);
  assert.match(panel, /const THINK_LEVELS = \['auto', 'fast', 'balanced', 'deep'\];/);
  /* 不因伙伴形态换一套档位：只挂一次全局点击，不读 data-companion 分流 */
  const click = panel.slice(panel.indexOf("document.querySelectorAll('[data-think]')"));
  assert.doesNotMatch(click.slice(0, 300), /data-companion/);
});

test("新图标用 currentColor，动效有 reduced-motion / no-motion 双兜底", () => {
  const slider = panel.slice(panel.indexOf('<span class="slider think"'), panel.indexOf("</span>", panel.indexOf('data-think="deep"')));
  const svgs = [...slider.matchAll(/<svg[^>]*>/g)].map((m) => m[0]);
  assert.equal(svgs.length, 4, "四档各一枚图标");
  for (const svg of svgs) assert.match(svg, /stroke="currentColor"/, "图标必须跟随主题文字色");
  for (const cls of ["st-auto", "st-fast", "st-balanced", "st-deep"]) {
    assert.match(panel, new RegExp(`class="[^"]*${cls}`));
  }
  for (const kf of ["thOrbit", "thSpark", "thBolt", "thBeam", "thRipple", "thSink"]) {
    assert.match(css, new RegExp(`@keyframes ${kf}`), `缺动效 ${kf}`);
  }
  assert.match(css, /\.slider\.think \{ --sw: 28px; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]{0,600}\.sitem\.st-auto/);
  assert.match(css, /html\.no-motion \.sitem\.st-auto:hover svg \.orbit/);
});

test("档位贯通：主进程落盘 / get-state 下发 / 启动注入 / 专用 IPC", () => {
  assert.match(main, /thinkingLevel: "auto"/);
  assert.match(main, /const THINK_EFFORT = \{ auto: "medium", fast: "low", balanced: "medium", deep: "high" \};/);
  assert.match(main, /ORB_THINKING_LEVEL: safeThinkLevel\(state\.thinkingLevel\)/);
  assert.match(main, /ORB_WB_EFFORT: THINK_EFFORT\[safeThinkLevel\(state\.thinkingLevel\)\]/);
  assert.match(main, /safeHandle\("set-thinking-level"/);
  assert.match(main, /thinkingLevel: safeThinkLevel\(state\.thinkingLevel\),/);
  assert.match(preload, /setThinkingLevel: \(level\) => ipcRenderer\.invoke\("set-thinking-level", level\)/);
  assert.match(panel, /await window\.orb\.setThinkingLevel\(v\)/);
});

test("桥运行期改档：GET/POST /api/thinking，effort 与自定义模型思考同步翻转", () => {
  assert.match(bridge, /const THINK_LEVELS = \["auto", "fast", "balanced", "deep"\]/);
  assert.match(bridge, /let thinkingLevel = \(\(\) => \{/);
  assert.match(bridge, /let WB_EFFORT = \(process\.env\.ORB_WB_EFFORT \|\| THINK_EFFORT\[thinkingLevel\]/);
  assert.match(bridge, /GET" && url\.pathname === "\/api\/thinking"/);
  assert.match(bridge, /POST" && url\.pathname === "\/api\/thinking"/);
  assert.match(bridge, /thinkingLevel = v;\s*WB_EFFORT = THINK_EFFORT\[v\]/);
  /* 快速档压过单条模型的开思考偏好 */
  assert.match(bridge, /const wantOff = forceNoThink \|\| thinkingLevel === "fast"/);
  /* CLI 助理线与伙伴线都读同一个 WB_EFFORT，不另设默认值 */
  const effortCalls = [...bridge.matchAll(/--effort", WB_EFFORT/g)];
  assert.ok(effortCalls.length >= 2, "CLI 两条出口都要吃当前档位");
});

test("积分显示：token 用量为唯一主数值，缺失透明标 —，任务结束即补刷", () => {
  /* 2026-11-20 语义已改：主数值只认 token 账本（WorkBuddy 本体积分不再拿来填坑），
     旧约等于/账单积分口径整体移除。约束强度不变：主数值口径唯一、缺失透明、事件联动、CLI usage 进账。 */
  assert.match(panel, /function tokenShown\(d\)/);
  assert.match(panel, /function tokenShown\(d\)[\s\S]{0,160}d\.tokCurrent && d\.tokCurrent\.total/);
  assert.match(panel, /document\.getElementById\('creditVal'\)\.textContent = fmtTok\(shown\)/);
  assert.doesNotMatch(panel, /fmtCredit\(shown\)/, "主数值不再走账单积分口径");
  assert.match(panel, /不显示 WorkBuddy 本体积分/);
  assert.match(panel, /window\.addEventListener\('orb-usage-changed'/);
  assert.match(companion, /window\.dispatchEvent\(new Event\('orb-usage-changed'\)\)/);
  assert.match(panel, /orb-usage-changed'\)\); \} catch \{\}/);
  /* 伙伴态 CLI 的 result.usage 也要进账本，否则回退值永远不动 */
  assert.match(bridge, /if \(r\.usage\) streamUsage = r\.usage/);
  assert.match(bridge, /if \(streamUsage\) tokAddRun\(streamUsage\)/);
});
