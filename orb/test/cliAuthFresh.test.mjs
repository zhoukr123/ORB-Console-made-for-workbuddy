/* 后台登录态契约：结论有保鲜期，不许拿旧结论当事实（2026-11-14）
 *
 * 用户反馈：「查一下为什么说我后台没有登录，我明明已经显示登录了。」
 *
 * 根因不在检测方式，而在**状态的寿命**：wbCliAuth 只有「下一次真实调用成功」
 * 才能从 not-logged-in 翻案。用户随后在终端登录了，但只要没再成功派发过后台任务
 * （或者失败原因是超时 / 模型未配这类别的错），面板就永远一口咬定"未登录"。
 *
 * 修法两条，这个文件都锁住：
 *   ① 保鲜期：not-logged-in 超过 WB_CLI_AUTH_TTL_MS 自动回落 unknown（老实说不知道）；
 *   ② 「重新检测」显式复位：用户点了就承认"我需要重新判"。
 *
 * 另外锁住一处口径：WorkBuddy / Copilot 客户端登录 ≠ CodeBuddy CLI 登录，
 * 提示文案必须把这点说出来，否则用户只会觉得"它瞎了"。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");

/* ---------- 静态契约 ---------- */

test("静态契约：对外只经 cliAuthNow() 读登录态，不直接读裸变量", () => {
  assert.match(bridge, /function cliAuthNow\(\)/, "保鲜期判断函数必须存在");
  assert.match(bridge, /auth: cliAuthNow\(\)/, "payload 必须走 cliAuthNow()");
  /* 裸变量的合法用途只有三种，都在状态机自己身上：
       ① cliAuthNow 里判保鲜期；② setCliAuth 里判「值变了才落盘」；
       ③ setCliAuthFatal 里判「已经 ok 就别倒退」。
     别的任何地方（面板 payload、任务调度、日志）都要走 cliAuthNow()。 */
  const rawReads = (bridge.match(/wbCliAuth\s*(===|!==|\?|:)/g) || []);
  assert.equal(rawReads.length <= 3, true,
    "除了这三个状态机函数，别处不该拿裸 wbCliAuth 做判断：命中 " + rawReads.length + " 处");
  assert.match(bridge, /function setCliAuth\(v\)/);
  assert.match(bridge, /function setCliAuthFatal\(raw\)/);
});

test("静态契约：所有写入都走 setCliAuth（带上判定时刻）", () => {
  const assigns = bridge.match(/wbCliAuth\s*=\s*"ok"|wbCliAuth\s*=\s*"not-logged-in"/g) || [];
  assert.equal(assigns.length, 0,
    "还有绕过 setCliAuth 的赋值：" + assigns.join(",") + " —— 那样判定时刻不会更新，保鲜期失效");
  assert.match(bridge, /function setCliAuth\(v\)/);
  assert.ok((bridge.match(/setCliAuth\("/g) || []).length >= 5, "写入点应全部改成 setCliAuth");
});

test("静态契约：「重新检测」会复位登录态结论", () => {
  const at = bridge.indexOf('url.pathname === "/api/wb-cli"');
  assert.ok(at > 0, "/api/wb-cli 路由找不到");
  const seg = bridge.slice(at, at + 900);
  assert.match(seg, /if \(refresh\) \{ wbCliAuth = "unknown"; wbCliAuthAt = 0; wbCliLastFail = ""; persistCliAuth\(\); \}/,
    "刷新分支必须把结论复位成 unknown（内存 + 落盘）—— 否则用户登录后仍然一直显示未登录");
  assert.match(seg, /authReset: !!refresh/);
});

/* ---------- 行为：保鲜期 ---------- */

const START = 'let wbCliAuth = "unknown";';
const END = "/** 未安装：面向用户的「现象 → 怎么做」两段式文案 */";
const from = bridge.indexOf(START);
const to = bridge.indexOf(END);
assert.ok(from > 0 && to > from, "抽不到登录态代码段");
const BODY = bridge.slice(from, to);

function makeAuth() {
  const clock = { t: 1_700_000_000_000 };
  const FakeDate = { now: () => clock.t };
  /* 这段代码现在还会读一次落盘文件（让结论跨重启有效）。单测里给它一个
     「文件不存在」的最小环境：读抛错 → 走 catch 保持 unknown；写是空操作。 */
  const stubFs = {
    readFileSync() { throw new Error("ENOENT"); },
    writeFileSync() {}, renameSync() {}, existsSync() { return false; },
    mkdirSync() {},
  };
  const writes = [];
  const factory = new Function(
    "Date", "path", "fsSync", "DATA_DIR", "writeJsonAtomic", "writes",
    BODY + "\nreturn { set: setCliAuth, now: cliAuthNow, ttl: WB_CLI_AUTH_TTL_MS,"
      + " fatal: setCliAuthFatal, lastFail: () => wbCliLastFail, writes };",
  );
  const api = factory(FakeDate, path, stubFs, "/nonexistent-data-dir",
    (file, obj) => { writes.push(obj); }, writes);
  return { api, clock };
}

test("行为：被判未登录在保鲜期内仍然算数", () => {
  const { api, clock } = makeAuth();
  api.set("not-logged-in");
  clock.t += api.ttl - 1000;          // 差 1 秒到期
  assert.equal(api.now(), "not-logged-in");
});

test("行为：超过保鲜期自动回落 unknown（不继续咬定未登录）", () => {
  const { api, clock } = makeAuth();
  api.set("not-logged-in");
  clock.t += api.ttl + 1000;
  assert.equal(api.now(), "unknown",
    "过期还坚持说未登录，就是用户反馈的「我明明已经登录了」");
});

test("行为：ok 是事实、不会被保鲜期抹掉", () => {
  const { api, clock } = makeAuth();
  api.set("ok");
  clock.t += api.ttl * 10;
  assert.equal(api.now(), "ok");
});

/* ---------- 行为：别再拿「额度不足」当「没登录」 ---------- */

test("行为：只有真·鉴权文本才被判未登录", () => {
  const { api } = makeAuth();
  assert.equal(api.fatal("Authentication required. Please use /login"), "auth");
  assert.equal(api.now(), "not-logged-in");
});

test("行为：额度不足 / 429 限流不再把登录态判成未登录，反而证明 token 是通的", () => {
  const q = makeAuth();
  /* 从 unknown 开始：能拿到 429 说明鉴权通过 → 应当记 ok，而不是 not-logged-in */
  assert.equal(q.api.fatal("429 Too Many Requests rate limit exceeded"), "quota");
  assert.equal(q.api.now(), "ok", "429 被当成未登录，用户就会去白重登一遍");
  assert.equal(q.api.lastFail(), "quota", "但要记住失败性质，面板才能说「是额度不是登录」");
  /* 已经是 ok 时遇到额度错误，不能倒退回未登录 */
  const a = makeAuth();
  a.api.set("ok");
  a.api.fatal("额度已用尽，请充值");
  assert.equal(a.api.now(), "ok");
});

test("行为：超时/空输出这类失败一律不动登录态", () => {
  const { api } = makeAuth();
  api.set("ok");
  assert.equal(api.fatal("Command timed out after 30000ms"), "");
  assert.equal(api.now(), "ok", "超时不是没登录");
});

test("行为：ok 会落盘（重启后不该再显示未登录）", () => {
  const { api } = makeAuth();
  api.set("ok");
  assert.equal(api.writes.length >= 1, true, "成功一次必须写盘，否则重启又回到未登录");
  assert.equal(api.writes[api.writes.length - 1].v, "ok");
});

/* ---------- 面板口径 ---------- */

test("面板提示必须点明：客户端登录 ≠ CLI 登录", () => {
  assert.match(html, /两套凭据/,
    "提示里必须说清客户端登录和 CLI 登录是两套凭据，否则用户只会觉得它瞎了");
  assert.match(html, /重新检测/, "必须给出可执行的下一步");
});
