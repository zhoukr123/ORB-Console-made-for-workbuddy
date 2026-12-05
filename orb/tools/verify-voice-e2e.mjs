#!/usr/bin/env node
/* 端到端验证：八股终检（voiceGuard）真的在对话链里生效吗
 *
 * 为什么需要这个脚本（而不是只写单测）：
 *   voiceGuard 的单测只证明「规则本身对不对」。它证明不了**接线**：
 *   函数被调了没有、返回值被下游用上了没有、流式的 done 帧有没有把清洗后的文本带出去。
 *   这些错误静态断言抓不到，只有真跑一遍桥才知道。
 *
 * 做法：起一个假上游（OpenAI 兼容，流式分 3 段吐字），起一个真实桥实例，
 *       走两个对话出口，断言「套话被删、实质内容保留、颜文字一字不改」。
 *
 * 用法：node tools/verify-voice-e2e.mjs
 * 退出码 0 = 全部通过；1 = 有断言失败（会打印实际输出）。
 *
 * ⚠️ 这个脚本不测性能，只测行为。别拿它的耗时当延迟数据。
 */
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* ---------- 假上游 ---------- */

/* 三种样本，按请求体最后一条用户消息里的关键词选择。
   刻意避开 confabulationGuard 会拦的东西（不编记忆、不编离线经历），
   这样才能确定「文本变了 = voiceGuard 干的」。 */
const SAMPLES = {
  SLOP: {
    /* 三段拼起来：总的来说，那个空指针在 user.js 第 12 行，参数没判空。希望对你有帮助。 */
    parts: ["总的来说，", "那个空指针在 user.js 第 12 行，参数没判空。", "希望对你有帮助。"],
  },
  EMOJI: {
    /* 必须一字不改：颜文字 / emoji / 波浪号 / 语气词全在里面。 */
    parts: ["我有点累了(´・ω・`)… ", "今天先到这儿吧～ ", "明天再看😂"],
  },
};

let fakePort = 0;
/* 假上游把最近一次收到的 system prompt 记下来 —— 这是验证「生成前干预」唯一的硬证据：
   模型到底收到了什么，只有在这里能看到。 */
let lastSystem = "";
let lastUserText = "";

function startFakeUpstream() {
  return new Promise((resolve) => {
    const srv = http.createServer((rq, rs) => {
      let raw = "";
      rq.on("data", (c) => { raw += c; });
      rq.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch {}
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const joined = msgs.map((m) => String((m && m.content) || "")).join("\n");
        /* 记下这一轮模型真正看到的 system 与最后一句 user —— 生成前干预只能在这里验证。 */
        const sysMsg = msgs.find((m) => m && m.role === "system");
        lastSystem = sysMsg ? String(sysMsg.content || "") : "";
        const lastUser = [...msgs].reverse().find((m) => m && m.role === "user");
        lastUserText = lastUser ? String(lastUser.content || "") : "";
        const key = joined.includes("__EMOJI__") ? "EMOJI" : "SLOP";
        const parts = SAMPLES[key].parts;

        if (body.stream === true) {
          rs.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache", "X-Accel-Buffering": "no",
          });
          let i = 0;
          const tick = () => {
            if (i < parts.length) {
              rs.write("data: " + JSON.stringify({ choices: [{ delta: { content: parts[i] } }] }) + "\n\n");
              i += 1;
              setTimeout(tick, 12);
              return;
            }
            rs.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\n\n");
            rs.write("data: [DONE]\n\n");
            rs.end();
          };
          tick();
          return;
        }

        rs.writeHead(200, { "Content-Type": "application/json" });
        rs.end(JSON.stringify({
          choices: [{ message: { role: "assistant", content: parts.join("") } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      fakePort = srv.address().port;
      resolve(srv);
    });
  });
}

/* ---------- 桥实例 ---------- */

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function startBridge(extraEnv = {}) {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "orb-voice-e2e-"));
  const PORT = await freePort();
  const TOKEN = "orb-voice-e2e-" + Date.now();
  const cmFile = path.join(DIR, "cm.json");
  fs.writeFileSync(cmFile, JSON.stringify({
    baseUrl: "http://127.0.0.1:" + fakePort + "/v1",
    key: "voice-key", model: "voice-model", supportsToolCall: true,
  }), "utf8");

  const child = spawn(process.execPath, ["bridge.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      ORB_PORT: String(PORT),
      ORB_DATA_DIR: DIR,
      ORB_TOKEN_FILE: path.join(DIR, "bridge.json"),
      ORB_TOKEN: TOKEN,
      ORB_CM_FILE: cmFile,
      ORB_OBSERVE_FILE: path.join(DIR, "companion-observe.json"),
      ORB_ASR_AUTOSTART: "0",
      ORB_WATCHDOG: "0",
      ORB_DESKTOP_FORCE_UNREADY: "1",
      ORB_WB_PREWARM: "0",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });

  const base = "http://127.0.0.1:" + PORT;
  const H = { "X-Orb-Token": TOKEN, "Content-Type": "application/json" };

  /* 等健康检查通过（最多 20 秒）。 */
  const deadline = Date.now() + 20000;
  for (;;) {
    if (Date.now() > deadline) throw new Error("桥启动超时：\n" + logs.slice(-2000));
    try {
      const r = await fetch(base + "/api/health", { headers: H });
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }

  const stop = async () => {
    try { child.kill(); } catch {}
    await new Promise((r) => {
      if (child.exitCode !== null) return r();
      const t = setTimeout(r, 3000);
      child.once("exit", () => { clearTimeout(t); r(); });
    });
    fs.rmSync(DIR, { recursive: true, force: true });
  };

  return { base, H, stop, logs: () => logs };
}

/* ---------- 请求 ---------- */

async function enterCompanion(inst) {
  const r = await fetch(inst.base + "/api/companion/mode", {
    method: "POST", headers: inst.H, body: JSON.stringify({ mode: "companion" }),
  });
  const j = await r.json().catch(() => ({}));
  if (j && j.ok === false) throw new Error("切伙伴态失败: " + JSON.stringify(j));
}

/* 流式：逐帧读 SSE，返回 { deltas, done }。 */
async function chatStream(inst, text) {
  const r = await fetch(inst.base + "/api/companion/chat/stream", {
    method: "POST", headers: inst.H,
    body: JSON.stringify({ text, model: "voice-model", persona: "gentle" }),
  });
  if (!r.ok || !r.body) {
    const t = await r.text().catch(() => "");
    throw new Error("stream 请求失败 " + r.status + " " + t.slice(0, 300));
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "", all = "", done = null;
  for (;;) {
    const ev = await reader.read();
    if (ev.done) break;
    buf += dec.decode(ev.value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      let m = null;
      try { m = JSON.parse(raw); } catch { continue; }
      if (m.type === "delta") all += String(m.text || "");
      else if (m.type === "done") done = m;
      else if (m.type === "error") throw new Error("流内 error 帧: " + JSON.stringify(m));
    }
  }
  return { deltas: all, done };
}

async function chatNonStream(inst, text) {
  const r = await fetch(inst.base + "/api/companion/chat", {
    method: "POST", headers: inst.H,
    body: JSON.stringify({ text, model: "voice-model", persona: "gentle" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j || j.ok !== true) throw new Error("非流式失败: " + JSON.stringify(j).slice(0, 300));
  return j;
}

/* ---------- 断言 ---------- */

let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass += 1; console.log("  PASS " + name); return; }
  fail += 1;
  failures.push(name);
  console.log("  FAIL " + name);
  if (detail) console.log("       " + String(detail).replace(/\n/g, "\n       "));
}

const SLOP_MARKS = ["希望对你有帮助", "总的来说", "综上所述", "值得注意的是"];

async function main() {
  console.log("=== 八股终检 端到端验证 ===");
  const fake = await startFakeUpstream();
  console.log("假上游端口 " + fakePort);

  let inst = null;
  try {
    inst = await startBridge();
    console.log("桥实例就绪 " + inst.base + "\n");
    await enterCompanion(inst);

    /* ① 流式：套话必须被删，实质内容必须保留 */
    console.log("[1] 流式出口 · 带八股的回复");
    const s1 = await chatStream(inst, "这个空指针怎么修？");
    const d1 = s1.done || {};
    check("done 帧到达", !!s1.done, JSON.stringify(s1.done));
    check("done.guardedText 非空（说明终检确实改写了）", typeof d1.guardedText === "string" && d1.guardedText.length > 0,
      "guardedText=" + JSON.stringify(d1.guardedText));
    check("guardedText 里没有客服套话", !SLOP_MARKS.some((m) => String(d1.guardedText || "").includes(m)),
      "guardedText=" + JSON.stringify(d1.guardedText));
    check("实质内容保留（空指针 / user.js / 第 12 行）",
      /空指针/.test(String(d1.guardedText || "")) && /user\.js/.test(String(d1.guardedText || "")),
      "guardedText=" + JSON.stringify(d1.guardedText));
    check("done.text 与 guardedText 一致", d1.text === d1.guardedText,
      "text=" + JSON.stringify(d1.text));
    check("guard.codes 记录了命中类型", Array.isArray(d1.guard && d1.guard.codes) && d1.guard.codes.length > 0,
      JSON.stringify(d1.guard));

    /* ② 非流式：同一道门 */
    console.log("\n[2] 非流式出口 · 同一道门");
    const j2 = await chatNonStream(inst, "这个空指针怎么修？");
    check("非流式返回里没有客服套话", !SLOP_MARKS.some((m) => String(j2.text || "").includes(m)),
      "text=" + JSON.stringify(j2.text));
    check("非流式实质内容保留", /空指针/.test(String(j2.text || "")), "text=" + JSON.stringify(j2.text));

    /* ③ 颜文字：必须一字不改 */
    console.log("\n[3] 颜文字 / emoji 豁免（关键：用户明确要求允许）");
    const s3 = await chatStream(inst, "__EMOJI__ 我有点撑不住了");
    const d3 = s3.done || {};
    const expected = SAMPLES.EMOJI.parts.join("");
    check("颜文字样本没有被改写：done.guardedText 为 null",
      d3.guardedText === null || d3.guardedText === undefined,
      "guardedText=" + JSON.stringify(d3.guardedText));
    check("流式落地文本与模型原文完全一致", String(d3.text || "") === expected,
      "期望=" + JSON.stringify(expected) + "\n实际=" + JSON.stringify(d3.text));
    check("颜文字本体完整保留",
      String(d3.text || "").includes("(´・ω・`)") && String(d3.text || "").includes("😂"),
      JSON.stringify(d3.text));

    const j3 = await chatNonStream(inst, "__EMOJI__ 我有点撑不住了");
    check("非流式出口同样一字不改", String(j3.text || "") === expected,
      "期望=" + JSON.stringify(expected) + "\n实际=" + JSON.stringify(j3.text));

    /* ④ 统计端点：只回计数，不回正文 */
    console.log("\n[4] 统计只回计数，正文不出桥");
    const r4 = await fetch(inst.base + "/api/companion/life", { headers: inst.H });
    const j4 = await r4.json().catch(() => ({}));
    const v = j4 && j4.voice;
    check("life 快照里有 voice 段", !!(v && typeof v === "object"), JSON.stringify(v));
    check("voice.enabled 为 true", v && v.enabled === true, JSON.stringify(v));
    check("voice.lengthCapped 恒为 false", v && v.lengthCapped === false, JSON.stringify(v));
    check("voice.preservesEmoji 为 true", v && v.preservesEmoji === true, JSON.stringify(v));
    check("快照里不含任何正文片段",
      !JSON.stringify(j4).includes("空指针") && !JSON.stringify(j4).includes("先到这儿吧"),
      "统计里漏了正文");
    check("命中次数被记下来了", v && v.totalHits > 0, JSON.stringify(v));

    /* ⑤ 建议时机门：生成前干预，验证点在「模型实际收到的 system」里。
       这是唯一能证明它真的接进链路的地方 —— 用户可见文本不会有任何变化。 */
    console.log("\n[5] 建议时机门 · 生成前是否注入次序提醒");

    await chatStream(inst, "我快崩溃了，真的撑不住了");
    const sysStrong = lastSystem;
    check("情绪重时注入了次序提醒",
      sysStrong.includes('这一轮对方情绪比较重'), '未注入；user=' + JSON.stringify(lastUserText));
    check("提醒里禁止了方案 / 步骤 / 道理",
      sysStrong.includes('先不给方案') && sysStrong.includes('不列步骤'),
      '强压段约束不全');
    /* 关键：注入行不能冒充记忆条目（`- （` 前缀会被 countGroundingItems 计数）。 */
    check("注入行不以「- （」开头（不污染记忆条目计数）",
      /\n（运行时信号：这一轮对方情绪比较重/.test(sysStrong)
      && !/\n- （运行时信号/.test(sysStrong),
      '注入前缀用错了，会被算成一条可核对依据');

    await chatStream(inst, "这个报错怎么办");
    check("明确求助时不注入（他要办法就给他办法）",
      !lastSystem.includes('运行时信号：这一轮对方'), '误压了求助');

    await chatStream(inst, "今天挺开心的");
    check("正面情绪时不注入", !lastSystem.includes('运行时信号：这一轮对方'), '误press 了正面情绪');

    await chatStream(inst, "部署脚本报错了，日志里有个超时");
    check("纯技术求助时不注入", !lastSystem.includes('运行时信号：这一轮对方'), '把排障当倾诉了');

    const rA = await fetch(inst.base + "/api/companion/life", { headers: inst.H });
    const jA = await rA.json().catch(() => ({}));
    const av = jA && jA.adviceTiming;
    check("life 快照里有 adviceTiming 段", !!(av && typeof av === 'object'), JSON.stringify(av));
    check("adviceTiming.enabled 为 true", av && av.enabled === true, JSON.stringify(av));
    check("它声明不改用户可见文本（rewritesUserVisibleText=false）",
      av && av.rewritesUserVisibleText === false, JSON.stringify(av));
    check("压住方案动力的次数被记下来了", av && av.held > 0, JSON.stringify(av));
    check("快照里不含用户原话", !JSON.stringify(jA).includes('崩溃'), '统计里漏了正文');

    /* ⑥ 回滚开关：ORB_VOICE_GUARD=0 时必须原样放回套话。
       风格门禁最容易误伤，没有退路就不敢上；而「开关存在」和「开关真的管用」是两回事，
       只做静态断言等于没验。 */
    console.log("\n[6] 回滚开关 ORB_VOICE_GUARD=0 / ORB_ADVICE_TIMING=0");
    await inst.stop();
    inst = await startBridge({ ORB_VOICE_GUARD: "0", ORB_ADVICE_TIMING: "0" });
    await enterCompanion(inst);
    const s5 = await chatStream(inst, "这个空指针怎么修？");
    const d5 = s5.done || {};
    check("关掉后不再改写（guardedText 为 null）",
      d5.guardedText === null || d5.guardedText === undefined,
      "guardedText=" + JSON.stringify(d5.guardedText));
    check("关掉后客服套话原样保留", String(d5.text || "").includes("希望对你有帮助"),
      "text=" + JSON.stringify(d5.text));
    check("关掉后「总的来说」也原样保留", String(d5.text || "").includes("总的来说"),
      "text=" + JSON.stringify(d5.text));
    const r5 = await fetch(inst.base + "/api/companion/life", { headers: inst.H });
    const j5 = await r5.json().catch(() => ({}));
    check("快照如实回报 enabled=false", j5 && j5.voice && j5.voice.enabled === false,
      JSON.stringify(j5 && j5.voice));

    /* 建议时机门同样要能被关掉 —— 关掉之后同一句话不该再收到次序提醒。 */
    await chatStream(inst, "我快崩溃了，真的撑不住了");
    check("关掉建议时机后不再注入次序提醒",
      !lastSystem.includes('运行时信号：这一轮对方'),
      '开关关掉了但还在注入；user=' + JSON.stringify(lastUserText));
    check("关掉建议时机后快照回报 enabled=false",
      j5 && j5.adviceTiming && j5.adviceTiming.enabled === false,
      JSON.stringify(j5 && j5.adviceTiming));
  } finally {
    if (inst) {
      if (fail > 0) console.log("\n桥日志尾部：\n" + inst.logs().slice(-1500));
      await inst.stop();
    }
    fake.close();
  }

  console.log("\nVOICE_E2E pass=" + pass + " fail=" + fail);
  if (fail > 0) {
    console.log("失败项：" + failures.join(" / "));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("VOICE_E2E 崩溃: " + (e && e.stack || e));
  process.exitCode = 1;
});
