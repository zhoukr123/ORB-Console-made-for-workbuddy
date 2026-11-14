#!/usr/bin/env node
/* 积分显示回归（2026-11-14）：验证「消耗积分后面板数字会涨」。
 *
 * 起一份独立桥实例 + 临时 workbuddy.db：往 session_usage 追加 credit_json 条目，
 * /api/credits 的 allDelta 必须同步增长；库读不到时不能抛错、也不能伪造 0。
 * 脚本自己 spawn + kill，不留后台进程。
 *
 * 用法：node orb/tools/smoke-credits.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(import.meta.dirname, "..");
const PORT = 19891;
const TOKEN = "smoke-credits-token-20261114";
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "orb-smoke-credits-"));
const DB = path.join(DIR, "workbuddy.db");

function openDb() {
  const db = new DatabaseSync(DB);
  db.exec(`create table if not exists session_usage (
    session_id text primary key, used integer, size integer,
    updated_at integer, credit_json text)`);
  return db;
}
function addCredit(session, key, value) {
  const db = openDb();
  const row = db.prepare("select credit_json from session_usage where session_id = ?").get(session);
  const o = JSON.parse((row && row.credit_json) || "{}") || {};
  o[key] = value;
  if (row) {
    db.prepare("update session_usage set credit_json = ?, updated_at = ? where session_id = ?")
      .run(JSON.stringify(o), Date.now(), session);
  } else {
    db.prepare("insert into session_usage values (?, ?, ?, ?, ?)")
      .run(session, 0, 0, Date.now(), JSON.stringify(o));
  }
  db.close();
}
addCredit("sess-existing", "m1", 12.5);   // 启动前就存在的会话（旧口径会把它整段排除）

const env = {
  ...process.env,
  ORB_PORT: String(PORT),
  ORB_DATA_DIR: DIR,
  ORB_TOKEN_FILE: path.join(DIR, "bridge.json"),
  ORB_TOKEN: TOKEN,
  ORB_WB_DB: DB,
  ORB_CREDITS_FILE: path.join(DIR, "credits.json"),
  ORB_ASR_AUTOSTART: "0",
  ORB_WATCHDOG: "0",
};
const child = spawn(process.execPath, ["bridge.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
child.stdout.on("data", (d) => { logs += d.toString(); });
child.stderr.on("data", (d) => { logs += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function credits() {
  const r = await fetch("http://127.0.0.1:" + PORT + "/api/credits", {
    headers: { "X-Orb-Token": TOKEN },
  });
  return { status: r.status, body: await r.json() };
}
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  PASS " + name + (detail ? " · " + detail : "")); }
  else { fail++; console.log("  FAIL " + name + (detail ? " · " + detail : "")); }
}
function cleanup() {
  try { child.kill(); } catch {}
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
}

let ready = false;
for (let i = 0; i < 60; i++) {
  try { if ((await fetch("http://127.0.0.1:" + PORT + "/api/health")).ok) { ready = true; break; } } catch {}
  await sleep(200);
}
if (!ready) {
  console.log("CREDITS_SMOKE_FAIL 桥未启动：\n" + logs.slice(-3000));
  cleanup();
  process.exit(1);
}

try {
  const a = await credits();
  check("首次读取建立基线：allDelta=0，全库累计 12.5，ORB 派发口径仍为 0",
    a.status === 200 && a.body.ok === true && a.body.db === true
    && a.body.allDelta === 0 && a.body.allTimeAll === 12.5
    && a.body.allBaseline === 12.5 && a.body.credits === 0,
    "allDelta=" + a.body.allDelta + " total=" + a.body.allTimeAll);

  /* 用户正在聊的会话又花了一笔：旧口径永远看不到，新口径必须涨。 */
  addCredit("sess-existing", "m2", 3.25);
  const b = await credits();
  check("已存在会话新增积分 → 主数值跟着涨（旧口径恒 0 的回归点）",
    b.body.allDelta === 3.25 && b.body.allTimeAll === 15.75 && b.body.credits === 0,
    "allDelta=" + b.body.allDelta + " total=" + b.body.allTimeAll);

  /* 另一个会话（模拟新开的对话）也花一笔：同样计入主数值。 */
  addCredit("sess-new", "m3", 6.75);
  const c = await credits();
  check("新会话的消耗同样计入，主数值累计到 10",
    c.body.allDelta === 10 && c.body.allTimeAll === 22.5,
    "allDelta=" + c.body.allDelta + " total=" + c.body.allTimeAll);

  /* 库暂时读不到：不能抛错、不能把主数值伪造成 0，恢复后基线不丢。 */
  const hidden = DB + ".away";
  fs.renameSync(DB, hidden);
  const d = await credits();
  check("读库失败 fail-open 到 null：接口仍 200，不伪造 0",
    d.status === 200 && d.body.ok === true && d.body.db === false && d.body.allDelta === null,
    "allDelta=" + d.body.allDelta + " db=" + d.body.db);
  fs.renameSync(hidden, DB);
  const e = await credits();
  check("库恢复后基线不漂移，增量仍是 10",
    e.body.db === true && e.body.allDelta === 10,
    "allDelta=" + e.body.allDelta + " baseline=" + e.body.allBaseline);
} catch (err) {
  fail++;
  console.log("  FAIL 冒烟异常 · " + String((err && err.message) || err));
} finally {
  console.log("CREDITS_SMOKE pass=" + pass + " fail=" + fail);
  cleanup();
  process.exit(fail ? 1 : 0);
}
