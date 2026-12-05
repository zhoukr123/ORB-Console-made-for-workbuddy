/* 后台任务会话隔离回归（修「WorkBuddy 本体跑任务时，ORB 控制台派单被串成本体任务」）。
 *
 * 根因：ORB 的 -p 子进程与桌面端共用 ~/.workbuddy 全局活跃会话注册表，且不给每单
 * 独立会话 id。修法：runWorkbuddy 每单生成 randomUUID()，经两处 spawn 透传为
 * --session-id，并追加 --no-session-persistence 让后台会话不落盘。
 *
 * 两层锁：
 *   ① 静态契约（仿同目录风格）：锁死 argv 形态、变量透传、能力探测、回滚开关，
 *      以及「不许改走 WORKBUDDY_CONFIG_DIR 方案把登录态弄丢」「不许挪动/改名
 *      spawnOnce 系列函数」（其它测试用源码切片，位置或名字一变就切空）。
 *   ② 真行为：用临时 .mjs 假 CLI 起独立桥实例，并发派两单，把假 CLI 收到的
 *      process.argv 落盘后断言；再用 ORB_WB_SESSION_ISOLATE=0 跑一次验回滚。
 *      独立端口 + 临时 DATA_DIR/TOKEN_FILE，跑完 kill + 清目录，不占 19387。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const bridge = read("bridge.mjs");

function sliceBetween(src, start, end) {
  const i = src.indexOf(start);
  const j = src.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, `抽取边界找不到：${start} … ${end}`);
  return src.slice(i, j);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- ① 静态契约 ---------------- */

test("S1 两处 argv 都注入 --session-id/cliPersistArgs()，且跟的是 sessionId 变量", () => {
  const line = /\["--session-id", sessionId, \.\.\.cliPersistArgs\(\)\]/g;
  const hits = bridge.match(line) || [];
  assert.equal(hits.length, 2, "spawnOnceStream 与 spawnOnce 各一处");
  /* --session-id 的值必须是变量，不是拼好的字面量；--no-session-persistence
     必须是数组里的独立 flag，不能是 --session-id 的值的一部分。 */
  assert.doesNotMatch(bridge, /\["--session-id",\s*"/, "不要把会话 id 写成字面量");
  assert.match(bridge, /sessionId && cliWantsSessionIsolation\(\)/, "两处都受开关控制");
});

test("S2 两个 spawn 函数签名都带 sessionId 默认空串", () => {
  assert.match(bridge,
    /function spawnOnceStream\(task, timeoutMs, model, cliPath = "", sink = null, sessionId = ""\)/);
  assert.match(bridge,
    /async function spawnOnce\(task, timeoutMs, model, cliPath = "", sessionId = ""\)/);
});

test("S3 runWorkbuddy 每单生成 randomUUID()，两处调用透传同一个 jobSessionId", () => {
  const rw = sliceBetween(bridge, "async function runWorkbuddy(", "/** 流式版一次性执行");
  assert.match(rw, /const jobSessionId = randomUUID\(\);/);
  assert.match(rw, /spawnOnce\(curTask, timeoutMs, useModel, "", jobSessionId\)/);
  assert.match(rw, /spawnOnceStream\(curTask, timeoutMs, useModel, "", sink, jobSessionId\)/);
  /* 只允许一个 randomUUID 出现在 runWorkbuddy 里：多轮续跑复用同一个 id。 */
  assert.equal((rw.match(/randomUUID\(\)/g) || []).length, 1);
});

test("S4 续跑循环多轮复用同一 jobSessionId（不在循环体内重新生成）", () => {
  const rw = sliceBetween(bridge, "async function runWorkbuddy(", "/** 流式版一次性执行");
  const decl = rw.indexOf("const jobSessionId = randomUUID();");
  const loop = rw.indexOf("for (let turn");
  assert.ok(decl >= 0 && loop > decl, "会话 id 必须在续跑 for 之前生成");
  const body = rw.slice(loop);
  assert.equal((body.match(/randomUUID\(\)/g) || []).length, 0, "循环体内不得重新生成会话 id");
});

test("S5 probeCliFlags 探测两个 flag，且存在 ORB_WB_SESSION_ISOLATE 回滚开关", () => {
  const probe = sliceBetween(bridge, "function probeCliFlags()", "/* ---------- 常驻 daemon");
  assert.match(probe, /sessionIdSupport = \/--session-id\/\.test\(help\);/);
  assert.match(probe, /noPersistSupport = \/--no-session-persistence\/\.test\(help\);/);
  assert.match(bridge,
    /const ORB_WB_SESSION_ISOLATE = String\(process\.env\.ORB_WB_SESSION_ISOLATE \|\| ""\) !== "0";/);
  assert.match(bridge, /let sessionIdSupport = null;/);
  assert.match(bridge, /let noPersistSupport = null;/);
});

test("S6 cliWantsSessionIsolation 沿用「未知→尝试、明确不支持→不加」，两处 argv 都受它控制", () => {
  const fn = sliceBetween(bridge, "function cliWantsSessionIsolation()", "/* ---------- 后台 Agent 问用户问题");
  assert.match(fn, /if \(!ORB_WB_SESSION_ISOLATE \|\| sessionIdSupport === false\) return false;/);
  /* --no-session-persistence 只在默认落库关闭时才用；开了持久化就不该因为
     CLI 缺这个 flag 而把整套会话隔离关掉（那是两件不同的事）。 */
  assert.match(fn, /return WB_SESSION_PERSIST \|\| noPersistSupport !== false;/);
  const gated = /sessionId && cliWantsSessionIsolation\(\)/g;
  assert.equal((bridge.match(gated) || []).length, 2, "两处 argv 都由开关控制，回滚才生效");
});

test("S7 不给子进程设 WORKBUDDY_CONFIG_DIR / CODEBUDDY_CONFIG_DIR（防走 B 方案丢登录态）", () => {
  /* 全文件层面：不存在给这两个变量赋值的写法（3406 只是读 process.env 算 models.json 路径）。 */
  assert.doesNotMatch(bridge, /WORKBUDDY_CONFIG_DIR\s*[:=]/);
  assert.doesNotMatch(bridge, /CODEBUDDY_CONFIG_DIR\s*[:=]/);
  /* cleanCliEnv 内部更是一道没碰。 */
  const cleanEnv = sliceBetween(bridge, "function cleanCliEnv(", "const WB_MODEL = ");
  assert.doesNotMatch(cleanEnv, /CONFIG_DIR/);
});

test("S8 spawnOnce 仍在 callBuiltinCompanionChat 之后、函数名不变（切片依赖不能破）", () => {
  const iCmp = bridge.indexOf("async function callBuiltinCompanionChat");
  const iOnce = bridge.indexOf("async function spawnOnce(");
  assert.ok(iCmp > 0, "callBuiltinCompanionChat 必须存在且名字不变");
  assert.ok(iOnce > iCmp, "spawnOnce 必须在 callBuiltinCompanionChat 之后");
  assert.ok(bridge.slice(iCmp, iOnce).length > 0, "两个测试依赖的切片不能为空");
  assert.ok(bridge.indexOf("function spawnOnceStream(") > 0, "spawnOnceStream 名字不变");
});

test("S9 spawnOnceStream( 与 let child; 之间仍含 --output-format stream-json", () => {
  const streamSlice = sliceBetween(bridge, "function spawnOnceStream(", "let child;");
  assert.match(streamSlice, /--output-format", "stream-json"/);
  /* 顺带确认新增项就落在这个切片里，没被抽成 helper。 */
  assert.match(streamSlice, /\["--session-id", sessionId, \.\.\.cliPersistArgs\(\)\]/);
  /* 默认（不落库）时 cliPersistArgs() 必须真的给回 --no-session-persistence，
     否则「后台会话不污染本体」这条约束就静默失效了。 */
  assert.match(bridge, /function cliPersistArgs\(\) \{\n  return WB_SESSION_PERSIST \? \[\] : \["--no-session-persistence"\];/);
});

test("S10 daemonRun 附近留了「启用热启动前必须复测串单」的注释", () => {
  assert.match(bridge, /复测「串单」/);
  assert.match(bridge, /常驻 --serve 进程本身仍与桌面端共享/);
});

/* ---------------- ② 真行为验证 ---------------- */

/* 假 CLI：--help 时吐出能力探测要找的 flag 名；正常派发时把收到的 argv 落盘，
   再打印两行合法 stream-json（assistant 文本 + result）让桥能正常收尾。
   落盘目录由 ORB_FAKE_CLI_DUMP 环境变量传入（cleanCliEnv 会原样继承）。 */
const FAKE_CLI = `import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  process.stdout.write([
    "Options:",
    "--append-system-prompt <prompt>",
    "--include-partial-messages",
    "--session-id <uuid>",
    "--no-session-persistence",
    "--output-format <fmt>"
  ].join("\\n") + "\\n");
} else {
  const dump = process.env.ORB_FAKE_CLI_DUMP;
  if (dump) {
    const f = path.join(dump, "argv-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7) + ".json");
    fs.writeFileSync(f, JSON.stringify(argv));
  }
  process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", result: "OK", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }) + "\\n");
}
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** 起一个独立桥实例，并发派两单，回收假 CLI 落盘的 argv。跑完必清理。 */
async function runScenario(isolate) {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "orb-wb-session-"));
  const dumps = path.join(DIR, "dumps");
  fs.mkdirSync(dumps);
  const fakeCli = path.join(DIR, "fake-cli.mjs");
  fs.writeFileSync(fakeCli, FAKE_CLI, "utf8");
  const port = await freePort();
  const token = "wb-session-test-token";
  const env = {
    ...process.env,
    ORB_PORT: String(port),
    ORB_DATA_DIR: DIR,
    ORB_TOKEN_FILE: path.join(DIR, "bridge.json"),
    ORB_TOKEN: token,
    ORB_WB_CLI: fakeCli,
    ORB_FAKE_CLI_DUMP: dumps,
    ORB_WB_SESSION_ISOLATE: isolate ? "1" : "0",
    ORB_ASR_AUTOSTART: "0",
    ORB_WATCHDOG: "0",
  };
  const child = spawn(process.execPath, ["bridge.mjs"], {
    cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });
  const cleanup = () => {
    try { child.kill(); } catch {}
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
  };
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await sleep(150);
    }
    assert.ok(ready, "独立桥实例未就绪：\n" + logs.slice(-1500));

    const tag = isolate ? "ISO" : "OFF";
    const TASK_A = `TASK_ALPHA_${tag}_唯一标记A`;
    const TASK_B = `TASK_BETA_${tag}_唯一标记B`;
    const H = { "X-Orb-Token": token, "Content-Type": "application/json" };
    const post = (task) => fetch(`http://127.0.0.1:${port}/api/dispatch`, {
      method: "POST", headers: H,
      body: JSON.stringify({
        server: "workbuddy", tool: "workbuddy_execute",
        args: { task }, timeoutMs: 4000,
      }),
    }).then((r) => r.json().catch(() => ({})));
    const [dA, dB] = await Promise.all([post(TASK_A), post(TASK_B)]);
    assert.ok(dA.ok && dA.jobId, "A 单派发成功：" + JSON.stringify(dA));
    assert.ok(dB.ok && dB.jobId, "B 单派发成功：" + JSON.stringify(dB));

    let files = [];
    for (let i = 0; i < 80; i++) {
      files = fs.readdirSync(dumps).filter((f) => f.endsWith(".json"));
      if (files.length >= 2) break;
      await sleep(100);
    }
    assert.ok(files.length >= 2,
      `假 CLI 应被拉起两次（实得 ${files.length} 份 argv）：\n` + logs.slice(-1500));
    const argvList = files.slice(0, 2)
      .map((f) => JSON.parse(fs.readFileSync(path.join(dumps, f), "utf8")));
    return { argvList, TASK_A, TASK_B };
  } finally {
    cleanup();
  }
}

const flagValue = (argv, flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

test("B1 真行为：并发两单各自独立 session id、任务文本不串、ISOLATE=0 可回滚",
  { timeout: 120000 }, async () => {
    const on = await runScenario(true);
    const sid = on.argvList.map((a) => flagValue(a, "--session-id"));
    assert.ok(sid[0] && sid[1], "两单都带 --session-id");
    assert.notEqual(sid[0], sid[1], "两单 session id 必须不同（每单一个 randomUUID）");
    for (const a of on.argvList) {
      assert.ok(a.includes("--no-session-persistence"), "两单都带 --no-session-persistence");
    }
    const tasks = on.argvList.map((a) => a[a.indexOf("-p") + 1]);
    assert.notEqual(tasks[0], tasks[1], "两单任务文本不同");
    assert.ok(tasks.includes(on.TASK_A) && tasks.includes(on.TASK_B),
      "各自 -p 后面的任务文本没被互相覆盖");
    /* --no-session-persistence 必须是独立 flag（不是 --session-id 的值） */
    for (const a of on.argvList) {
      assert.notEqual(flagValue(a, "--session-id"), "--no-session-persistence");
    }

    const off = await runScenario(false);
    for (const a of off.argvList) {
      assert.ok(!a.includes("--session-id"), "回滚后不带 --session-id");
      assert.ok(!a.includes("--no-session-persistence"), "回滚后不带 --no-session-persistence");
    }
    const offTasks = off.argvList.map((a) => a[a.indexOf("-p") + 1]);
    assert.ok(offTasks.includes(off.TASK_A) && offTasks.includes(off.TASK_B),
      "回滚后任务文本仍各自正确");
  });
