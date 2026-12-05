import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const main = read('desktop/main.js');
const sub = read('desktop/subtitle.html');
const panel = read('desktop/panel.html');

/* ═══ 主进程：一处校验、一处落盘、一处下发 ═══ */

test('SWF-1 state 有字号默认值，且与旧版 14/16 一致', () => {
  assert.match(main, /subFontSize:\s*14\b/, '默认普通行 14px（高亮 +2 由浮窗 CSS 负责）');
});

test('SWF-2 subCfg 下发 fontSize，与 skin/color 同包', () => {
  const cfg = main.slice(main.indexOf('function subCfg()'), main.indexOf('function sendSubCfg()'));
  assert.match(cfg, /fontSize:\s*subFontSizeOf\(state\.subFontSize\)/);
});

test('SWF-3 字号校验函数口径 12–32，越界回落 14', () => {
  const fn = main.slice(main.indexOf('function subFontSizeOf('), main.indexOf('function subCfg()'));
  assert.match(fn, /Number\.isFinite\(n\) && n >= 12 && n <= 32 \? Math\.round\(n\) : 14/);
});

test('SWF-4 set-sub-theme 校验后落盘，缺省保留原值（patch 语义）', () => {
  const h = main.slice(main.indexOf('safeHandle("set-sub-theme"'), main.indexOf('safeHandle("set-recaudio"'));
  assert.match(h, /p\.fontSize === undefined \|\| p\.fontSize === null \? subFontSizeOf\(state\.subFontSize\) : subFontSizeOf\(p\.fontSize\)/);
  assert.match(h, /saveState\(\{[^}]*subFontSize: fontSize[^}]*\}\)/);
  assert.match(h, /sendSubCfg\(\)/, '改完当场推给活着的浮窗');
});

/* ═══ 浮窗：CSS 变量 + applyCfg 双端一致 ═══ */

test('SWF-5 浮窗 CSS 用 --fs 令牌，默认 14px，高亮行 +2px', () => {
  assert.match(sub, /--fs:\s*14px;/);
  assert.match(sub, /\.line \{ color: var\(--fg\); font: var\(--fs\)\/1\.45/);
  assert.match(sub, /\.line\.cur \{ color: var\(--line-cur\); font-size: calc\(var\(--fs\) \+ 2px\); \}/);
  assert.doesNotMatch(sub, /font:\s*14px\/1\.45/, '旧硬编码已移除');
  assert.doesNotMatch(sub, /font-size:\s*16px/, '旧硬编码已移除');
});

test('SWF-6 applyCfg 接收 fontSize 并做二次夹逼', () => {
  const fn = sub.slice(sub.indexOf('function applyCfg('), sub.indexOf('function render('));
  assert.match(fn, /Number\(p\.fontSize\)/);
  assert.match(fn, /fs >= 12 && fs <= 32/);
  assert.match(fn, /setProperty\('--fs', Math\.round\(fs\) \+ 'px'\)/);
});

test('SWF-7 浮窗就绪时订阅 sub:cfg（字号随皮肤一起推）', () => {
  assert.match(sub, /window\.orb\.onSubCfg\(applyCfg\)/);
});

/* ═══ 面板：档位按钮 + 回显 + 保存链路 ═══ */

test('SWF-8 外观页有字号档位容器，四档 12/14/18/24', () => {
  assert.match(panel, /id="subWinFontSizePick"/);
  assert.match(panel, /id="subWinFontSizeState"/);
  assert.match(panel, /const SUB_WIN_FONT_SIZES = \[\['小', 12\], \['标准', 14\], \['大', 18\], \['特大', 24\]\]/);
});

test('SWF-9 点击档位走 patchSub（不自己写 localStorage / 不直连浮窗）', () => {
  const fn = panel.slice(panel.indexOf('function buildSubWinFontPick()'), panel.indexOf('function renderSubSettings('));
  assert.match(fn, /b\.addEventListener\('click', \(\) => \{/);
  assert.match(fn, /patchSub\(\{ fontSize: px \}, 'subMsg'/);
  assert.doesNotMatch(fn, /localStorage|store\.setItem|setSubTheme/);
});

test('SWF-10 renderSubSettings 回显档位与 px，且默认值兜底 14', () => {
  const fn = panel.slice(panel.indexOf('function renderSubSettings('), panel.indexOf('function syncSubEnabledUI('));
  assert.match(fn, /buildSubWinFontPick\(\)/);
  assert.match(fn, /Number\(b\.dataset\.fs\) === subWinFontSize\(\)/);
  assert.match(fn, /fst\.textContent = subWinFontSize\(\) \+ 'px'/);
  assert.match(fn, /fontSize: 14/);
});

test('SWF-11 字号与烧录字幕 scale 分离：浮窗配置不读 orb.subfont', () => {
  const cfg = main.slice(main.indexOf('function subFontSizeOf('), main.indexOf('function sendSubCfg()'));
  assert.doesNotMatch(cfg, /subfont|fontScale/);
  const fn = panel.slice(panel.indexOf('function subWinFontSize()'), panel.indexOf('function renderSubSettings('));
  assert.doesNotMatch(fn, /subFontPref|orb\.subfont/);
});
