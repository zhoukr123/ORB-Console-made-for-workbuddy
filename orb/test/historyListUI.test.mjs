/* 会话历史改造回归锁（2026-11-19）。
 *
 * 用户截图反馈：误触右键弹出「打开内部 / 打开历史目录 / 删除」菜单，
 * 盖住历史列表。改造为：
 *   · 右键菜单彻底删除，删除入口改成每条会话行末的内联按钮；
 *   · 超过 7 天的会话从可见列表软隐藏，磁盘文件保留（存储子菜单能找到）；
 *   · 右端滑条常驻、主题化，能滑动浏览更早的会话；
 *   · 会话 id 是 13 位时间戳，主进程删除白名单必须放行。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const panel = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "desktop", "panel.css"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "desktop", "main.js"), "utf8");
const companion = fs.readFileSync(path.join(ROOT, "desktop", "companionMode.js"), "utf8");

test("右键菜单已删除：DOM / CSS / 事件监听全链路消失", () => {
  assert.doesNotMatch(panel, /id="ctxHist"/);
  assert.doesNotMatch(panel, /ctx-item|showContextHist|hideContextHist|onContextHistAction/);
  assert.doesNotMatch(panel, /addEventListener\('contextmenu'/);
  assert.doesNotMatch(css, /\.ctx-menu|\.ctx-item|\.hist-item\.ctx/);
  assert.doesNotMatch(panel, /\bctxHistEl\b|\bctxHistTarget\b|\bctxFocusBound\b/);
});

test("每条会话行末有删除按钮，且点击不会误触切换会话", () => {
  assert.match(panel, /del\.className = 'hist-del'/);
  assert.match(panel, /e\.stopPropagation\(\)/);
  assert.match(panel, /deleteConversation\(c\.id\)/);
  assert.match(panel, /async function deleteConversation\(id\)/);
  assert.match(panel, /window\.orb\.historyDel\(id\)/);
  /* 键盘可达 */
  assert.match(panel, /del\.addEventListener\('keydown'/);
});

test("7 天软隐藏：当前会话豁免，磁盘不清，只从可见列表过滤", () => {
  assert.match(panel, /const HISTORY_VISIBLE_DAYS = 7/);
  assert.match(panel, /function historyVisible\(c\)/);
  assert.match(panel, /if \(cur && c\.id === cur\.id\) return true/);
  assert.match(panel, /convs\.filter\(historyVisible\)/);
  assert.doesNotMatch(panel, /convs\.slice\(-8\)/);
  /* 明确告知用户去存储子菜单找，不是静默丢数据 */
  assert.match(panel, /设置 → 存储 → 历史/);
  /* 删除是真删（调 historyDel），与软隐藏分开 */
  assert.match(panel, /更早的会话不再显示在这里，但仍保存在/);
});

test("右端滑条常驻且走主题令牌，不再写死颜色", () => {
  assert.match(css, /\.hist-box::-webkit-scrollbar \{ width: 10px; \}/);
  assert.match(css, /\.hist-box::-webkit-scrollbar-thumb[\s\S]{0,120}var\(--border-strong\)/);
  assert.match(css, /scrollbar-color: var\(--border-strong\)/);
  assert.doesNotMatch(css, /\.hist-box::-webkit-scrollbar-thumb \{ background: #dcd9d0/);
});

test("会话 id 通道修好：伙伴态读 cur.id，不再读已删的菜单变量", () => {
  assert.match(panel, /window\.orbCurrentSessionId = currentSessionId/);
  assert.match(panel, /function currentSessionId\(\) \{ return \(cur && cur\.id\)/);
  assert.match(companion, /window\.orbCurrentSessionId/);
  assert.doesNotMatch(companion, /typeof ctxHistId === 'string'/);
});

test("history-del 白名单放行 13 位时间戳 id", () => {
  assert.match(main, /\^\\d\{13,16\}\$/);
  assert.match(main, /Date\.now\(\) 的 13 位十进制时间戳/);
});

test("积分主数值不带约等于号（用户追加要求）", () => {
  /* 2026-11-20：主数值口径改为 token 账本（fmtTok），仍坚持「不加约等于号」。
     约束强度不变：主数值只能有一个口径，且不拼 ≈。 */
  assert.match(panel, /getElementById\('creditVal'\)\.textContent = fmtTok\(shown\)/);
  assert.doesNotMatch(panel, /'≈' \+ fmtCredit/);
  assert.doesNotMatch(panel, /'≈' \+ fmtTok/);
});

test("消耗显示只认 token：本体积分与本地用量库 credits 不再参与展示", () => {
  assert.match(panel, /function tokenShown\(d\)/);
  assert.doesNotMatch(panel, /function fmtCredit\(/);
  assert.doesNotMatch(panel, /d\.body/);
  assert.doesNotMatch(panel, /d\.credits/);
  assert.match(panel, /本次运行 token/);
  assert.match(panel, /输入 \+ 输出 \+ 台词/);
  assert.doesNotMatch(panel, /fmtCredit\(shown\)/);
});
