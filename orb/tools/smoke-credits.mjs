#!/usr/bin/env node
/* 积分显示回归（2026-11-14 第二轮）：验证「只算控制台自己花的钱」。
 *
 * 起一份独立桥实例 + 临时 workbuddy.db：分别往「本体会话」和「控制台会话」
 * 追加 credit_json 条目，/api/credits 必须只把后者的增量算进主数值 credits，
 * 前者的增量只能出现在 body（对照值，面板标「已排除」）。
 * 库读不到时不能抛错、不能伪造 0、也不能把已经记到的数清零。
 * 脚本自己 spawn + kill，不留后台进程。
 *
 * 归属判据：会话 cwd 落在控制台目录下（ORB 派发 CLI 时 cwd 就是控制台根）。
 * 上一版把主数值改成「本机全部会话」，等于把用户在本体聊天花的钱记到控制台头上，
 * 本脚本第 2 条断言就是钉死这个回归点。
 *
 * 用法：node orb/tools/smoke-credits.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(import.meta.dirname, "..");
const ORB_HOME = path.resolve(ROOT, "..");       // 与 bridge.mjs 的 ORB_HOME 同源
const PORT = 19891;
const TOKEN = "smoke-credits-token-20261114";
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "orb-smoke-credits-"));
const DB = path.join(DIR, "workbuddy.db");
/* 跟踪所有打开的 DatabaseSync，收尾时统一 close：node:sqlite 的实例若留到
   进程强制退出阶段被动析构，libuv 会对已在 CLOSING 的 handle 再 uv_close 一次。 */
const openDbs = new Set();

function openDb() {
  const db = new DatabaseSync(DB);
  openDbs.add(db);
  db.exec(`create table if not exists session_usage (
    session_id text primary key, used integer, size integer,
    updated_at integer, credit_json text)`);
  db.exec(`create table if not exists sessions (id text primary key, cwd text)`);
  return db;
}
function addCredit(session, key, value) {
  const db = openDb();
  try {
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
  } finally {
    db.close();
    openDbs.delete(db);
  }
}
function addSession(id, cwd) {
  const db = openDb();
  try {
    db.prepare("insert or replace into sessions (id, cwd) values (?, ?)").run(id, cwd);
  } finally {
    db.close();
    openDbs.delete(db);
  }
}

/* 本体会话：cwd 是用户的 WorkBuddy 项目目录，不是控制台 —— 它的消耗不该进主数值。 */
addSession("sess-body", "D:/WorkBuddy 附属文件夹/项目记录/2026-09-28-00-45-13");
addCredit("sess-body", "m1", 12.5);
/* 控制台会话：反斜杠形式，验证 %\% 分支与大小写不敏感。 */
addSession("sess-orb", ORB_HOME.replace(/\//g, "\\").toLowerCase() + "\\orb");
/* 控制台会话：正斜杠形式，验证 %/% 分支。 */
addSession("sess-orb-fwd", ORB_HOME.replace(/\\/g, "/") + "/orb/tmp");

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
  /* Connection: close —— 不让 undici 留 keep-alive socket，收尾时事件循环能排空 */
  const r = await fetch("http://127.0.0.1:" + PORT + "/api/credits", {
    headers: { "X-Orb-Token": TOKEN, "Connection": "close" },
  });
  return { status: r.status, body: await r.json() };
}
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  PASS " + name + (detail ? " · " + detail : "")); }
  else { fail++; console.log("  FAIL " + name + (detail ? " · " + detail : "")); }
}

async function cleanup() {
  /* 1) 所有 DatabaseSync 显式 close，别留给进程退出时的被动析构 */
  for (const db of [...openDbs]) {
    try { db.close(); } catch {}
    openDbs.delete(db);
  }
  /* 2) 让桥进程正常收尾：kill 后等它真正 exit，再关 stdio、删临时目录。 */
  try { child.kill(); } catch {}
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      const guard = setTimeout(resolve, 4000);   // 兜底，别让清理把脚本挂死
      child.once("exit", () => { clearTimeout(guard); resolve(); });
    });
  }
  try { child.stdout.destroy(); } catch {}
  try { child.stderr.destroy(); } catch {}
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch {}
}

let ready = false;
for (let i = 0; i < 60; i++) {
  try {
    const h = await fetch("http://127.0.0.1:" + PORT + "/api/health",
      { headers: { "Connection": "close" } });
    if (h.ok) { ready = true; break; }
  } catch {}
  await sleep(200);
}
if (!ready) {
  console.log("CREDITS_SMOKE_FAIL 桥未启动：\n" + logs.slice(-3000));
  await cleanup();
  process.exitCode = 1;
} else {
  try {
    const a = await credits();
    check("首次读取：控制台口径 0、本体 0、库累计 12.5",
      a.status === 200 && a.body.ok === true && a.body.db === true
      && a.body.credits === 0 && a.body.body === 0 && a.body.libTotal === 12.5,
      "credits=" + a.body.credits + " body=" + a.body.body + " total=" + a.body.libTotal);

    /* ★ 核心回归点：本体又花了一笔 —— 主数值必须纹丝不动，只进对照值。 */
    addCredit("sess-body", "m2", 3.25);
    const b = await credits();
    check("本体新增 3.25 → 主数值仍为 0，只出现在「已排除」的 body",
      b.body.credits === 0 && b.body.body === 3.25 && b.body.libTotal === 15.75,
      "credits=" + b.body.credits + " body=" + b.body.body + " total=" + b.body.libTotal);

    /* 控制台会话（反斜杠 cwd）花钱了 → 主数值必须涨。 */
    addCredit("sess-orb", "c1", 6.75);
    const c = await credits();
    check("控制台会话新增 6.75 → 主数值涨到 6.75，body 不变",
      c.body.credits === 6.75 && c.body.body === 3.25 && c.body.libTotal === 22.5,
      "credits=" + c.body.credits + " body=" + c.body.body + " total=" + c.body.libTotal);

    /* 正斜杠 cwd 的控制台会话同样要认得（Windows 上两种写法都真实存在）。 */
    addCredit("sess-orb-fwd", "c1", 2);
    const c2 = await credits();
    check("正斜杠 cwd 的控制台会话也被归因 → 主数值 8.75",
      c2.body.credits === 8.75 && c2.body.body === 3.25,
      "credits=" + c2.body.credits + " body=" + c2.body.body);

    /* 库暂时读不到：不能抛错、不能把已记到的数清零、body 给 null 而不是 0。 */
    const hidden = DB + ".away";
    fs.renameSync(DB, hidden);
    const d = await credits();
    check("读库失败 fail-open：接口仍 200，主数值保持 8.75，body 为 null",
      d.status === 200 && d.body.ok === true && d.body.db === false
      && d.body.credits === 8.75 && d.body.body === null,
      "credits=" + d.body.credits + " body=" + d.body.body + " db=" + d.body.db);
    fs.renameSync(hidden, DB);
    const e = await credits();
    check("库恢复后数字不漂移：主数值 8.75，body 仍 3.25",
      e.body.db === true && e.body.credits === 8.75 && e.body.body === 3.25,
      "credits=" + e.body.credits + " body=" + e.body.body);
  } catch (err) {
    fail++;
    console.log("  FAIL 冒烟异常 · " + String((err && err.message) || err));
  } finally {
    console.log("CREDITS_SMOKE pass=" + pass + " fail=" + fail);
    await cleanup();
    /* 不再 process.exit()：让 libuv 正常关闭所有 handle，用 exitCode 表达成败。
       process.exit() 会跳过清理、把已在 CLOSING 的句柄再析构一次。 */
    process.exitCode = fail ? 1 : 0;
  }
}
