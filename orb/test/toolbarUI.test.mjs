/* 划词工具条 UI 回归锁（2026-11-20）。
 * 用户要求：左侧加控制台 logo、按钮补图标与动效、参考前沿方案、可扩展其它功能。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "desktop", "toolbar.html"), "utf8");
const panel = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "desktop", "main.js"), "utf8");
const preload = fs.readFileSync(path.join(ROOT, "desktop", "preload.js"), "utf8");

test("左侧 logo 用真实控制台图标，可点开面板，且随包发布", () => {
  assert.match(html, /class="logo" id="logo"/);
  assert.match(html, /window\.orb\.openPanel\(\)/);
  assert.match(html, /<img[^>]+src="icon\.png"/, "必须用控制台真实 icon.png，不要手绘近似图");
  assert.match(html, /object-fit:\s*contain/, "logo 必须等比显示，不能拉伸变形");
  assert.doesNotMatch(html, /<rect[^>]*fill="currentColor"\/>/, "不得再画假 logo");
  const pack = fs.readFileSync(path.join(ROOT, "pack.cjs"), "utf8");
  assert.match(pack, /'icon\.png'/, "icon.png 必须在打包清单里");
});

test("[hidden] 显式覆盖 display，避免工具条与译文卡同时渲染挤压", () => {
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test("三主按钮各有图标 + 专属 hover 动效", () => {
  for (const act of ["search", "translate", "send", "more"]) {
    assert.match(html, new RegExp(`data-act="${act}"`), `缺 ${act}`);
  }
  for (const kf of ["lensPop", "twSwap", "planeFly", "moreSpin", "logoWave"]) {
    assert.match(html, new RegExp(`@keyframes ${kf}`), `缺动效 ${kf}`);
  }
  assert.match(html, /prefers-reduced-motion: reduce/);
});

test("更多抽屉：复制 / 朗读 / 解释，都接了真实通道", () => {
  assert.match(html, /id="drawer"/);
  for (const id of ["actCopy", "actSpeak", "actExplain"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /window\.orb\.writeClipboard/);
  assert.match(html, /speechSynthesis\.speak/);
  assert.match(html, /请解释这段话/);
  assert.match(preload, /writeClipboard:/);
});

test("翻译加载态用骨架高光，结果卡可复制可朗读，键盘 1-4", () => {
  assert.match(html, /btn\.classList\.add\('busy'\)/);
  assert.match(html, /\.act\.busy::after[\s\S]{0,200}shimmer/);
  assert.match(html, /id="cardSpeak"/);
  assert.match(html, /'1': 'search', '2': 'translate', '3': 'send', '4': 'more'/);
});

test("主题令牌齐全，深空主题单独覆盖", () => {
  assert.match(html, /\[data-theme="t1"\]/);
  assert.match(html, /var\(--accent-soft\)/);
  assert.match(html, /var\(--danger-soft\)/);
});

test("窗口尺寸在主进程钳制内，且与 CSS 状态高度逐项对齐", () => {
  assert.match(html, /const W = 360, H_BAR = 48, H_DRAWER = 91, H_CARD = 192/);
  assert.match(html, /\.act\[data-act="send"\]\s*\{\s*flex:\s*1\.25\s+1\s+0/, "发给 Agent 需要额外宽度");
  assert.match(html, /flex:\s*0\s+0\s+42px;?\s*height:\s*42px/, "主胶囊高度 42 + shell 上下 3px = 48");
  assert.match(html, /flex:\s*0\s+0\s+38px;?\s*height:\s*38px/, "抽屉高度 38 + 42 + 5 + 6 = 91");
  assert.match(main, /Math\.max\(180, Math\.min\(460, Math\.round\(Number\(w\)/);
  assert.match(main, /Math\.max\(44, Math\.min\(360, Math\.round\(Number\(h\)/);
});

test("开关从通道子菜单移到关于子菜单最后，id 保持兼容", () => {
  const about = panel.indexOf('data-pane="about"');
  const auto = panel.indexOf('id="autoSelectSwitch"');
  const kbd = panel.lastIndexOf('录制打点', auto);
  assert.ok(about > 0 && auto > about, "开关必须落在关于页内");
  assert.ok(kbd > about && kbd < auto, "开关必须在快捷键块之后（关于页最后一项）");
  assert.ok(panel.slice(0, about).indexOf('id="autoSelectSwitch"') < 0, "通道页不得残留开关");
  assert.match(panel, /function syncAutoSelectSwitch\(\)/);
});
