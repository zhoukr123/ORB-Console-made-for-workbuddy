#!/usr/bin/env node
/* ORB 伙伴形态「每句对话」延时的可复现实测基线（含 A/B 改造验收）。
 *
 * 目的：把「读代码推断的固定开销」变成能前后对比的数字，供低延迟改造验收。
 * 本文件是唯一被修改/新建的文件，不修改任何现有源码。
 *
 * 隔离方式照抄 tools/smoke-companion-mode.mjs：
 *   独立端口（动态空闲端口，绝不碰 19387）/ 临时 DATA_DIR / 临时 TOKEN_FILE /
 *   固定 TOKEN / 临时 CM_FILE，并关掉 ASR 自启、看门狗、CLI 预热。
 *   脚本只 spawn 自己的桥子进程、结束时只 kill 自己 spawn 的那个进程，
 *   绝不杀现存进程；跑完 rmSync 临时目录。
 *
 * 上游是脚本内置的可控假模型（本机随机端口）。注入延迟分两组：
 *   inject : 流式首字 60ms / 段间隔 120ms×3（整段约 420ms）/ 非流式 420ms
 *            —— 与 smoke-companion-mode.mjs:44 的「60ms 首字 / 420ms 整段」同款
 *   zero   : 全 0ms —— 直接量出桥侧本地真实开销
 * 两组各自 10 轮、每轮一个全新桥实例：
 *   ① 规避 lifeProactivity.mjs:69 的 EVENT_MIN_GAP_MS=90s 投放冷却
 *      （单实例里主动开口无法连测 10 轮）；
 *   ② 每轮初始状态一致，样本互相独立；
 *   ③ 「本地真实开销」由 zero 组直接实测，不靠减法推算。
 *
 * ⚠️ 本工具全部毫秒数含注入上游延迟（inject 组）或注入 0ms（zero 组），
 *    既不是用户感知延迟，也不是真机端到端延时。上游 60/420ms 是脚本注入的
 *    设定值，不是真实模型生成；渲染层 warmEvidence 320/620ms 等也不在测量范围。
 *    绝不可拿本工具的毫秒数冒充真机表现，也不可把 A/B diff 里的「提前量」
 *    当成实测收益（见 BASELINE_LEAD）。
 *
 * ---------- 主动开口流式测量项（graceful skip） ----------
 * 从 drain 拿到 utteranceId 后，先尝试 POST /api/companion/chat/stream 带
 * {proactive:true, utteranceId, persona, model, sessionId}，逐帧读 SSE，
 * 测首 delta TTFT / done 总时长 / delta 帧数。
 *
 * 当前桥侧还不支持这个用法（bridge.mjs 的 /api/companion/chat/stream 出口注释明写
 * 「只服务用户发话（主动开口走非流式的 /api/companion/chat）」、未接 proactiveTurn；
 * test/proactiveTiming.test.mjs:109-126 也锁着流式出口作用域没有 proactiveTurn 变量）：
 * 端点返回非 2xx、非 SSE、或 SSE 里没有主动开口标识时，一律记为
 * proactiveStream.supported=false + reason，跳过该测量项，不报错、不影响其余
 * 四项的统计，failures 仍为空。
 *
 * 【支持的判定约定 · 后续 worker 请遵守】
 * 改造完成后，流式主动开口需要在 meta 或 done 帧里带 `proactive: true`
 * （与非流式出口响应里的 `proactive: proactiveTurn` 同款）。工具检测到该标识
 * 即自动判定 supported=true 并开始出数，无需再改本工具。
 * 之所以不只看 HTTP 200+SSE：当前不认 proactiveTurn 的流式出口会把缺省的
 * text("") 当普通对话跑、照样返回 200/SSE，若只按状态码判定会把「空文本普通对话」
 * 误记成「主动开口流式」。
 *
 * 【utteranceId 一次性】sayQueue 领取即 delete（bridge.mjs 的 proactiveTurn 分支
 * sayQueue.get(uid) 后立即 sayQueue.delete(uid)）。流式探针放在
 * 非流式 say 之前：当前 unsupported 时不领用 uid，非流式 say 照常成功、四项不变；
 * 改造后 supported 会领用 uid，随后的非流式 say 返回 409 no-such-utterance，
 * 工具把它记为 streamConsumedUtteranceId（预期内、不算 failure、不进有效样本），
 * 此时 proactive.streamTtftMs / streamTotalMs 自动出数。
 *
 * 【行号口径】本工具注释与 JSON 里对 bridge.mjs 的引用一律用函数/路由名定位
 *   （如 /api/companion/chat/stream、groundingForChat、sayQueue、callBuiltinCompanionChat），
 *   不写死裸行号：#16 会话隔离改动已让 bridge.mjs 行号分段漂移（≥7786 区间 +37），
 *   后续主动开口流式改造还会再漂，请以符号名为准重新 grep。
 *   desktop/companionMode.js:1723-1726（warmEvidence）与 lifeProactivity.mjs:69
 *   （EVENT_MIN_GAP_MS）经核对未漂移，保留行号。
 *
 * ⚠️ 渲染层 warmEvidence 的 320/620ms cap（desktop/companionMode.js:1723-1726）
 *    在浏览器里、桥测不到，本工具不测它，只在报告里作为一行静态标注列出。
 *    桥侧 groundingForChat / guardChat / readBody / confabulationGuard /
 *    SSE 帧序列化等固定开销会被 zero 组实测覆盖。
 *
 * ⚠️ 内置模型档（callBuiltinCompanionChat）需要 resolveWbCli() 找到真实 CLI
 *    且完成登录鉴权，还要探测 --include-partial-messages；本脚本只经 ORB_CM_FILE
 *    注入自定义模型配置，只测 callCustomChat / callCustomChatStream 这条假上游路径。
 *    内置档跳过，原因见 JSON 的 builtinSkipped 字段。
 *
 * 用法：
 *   node orb/tools/measure-chat-latency.mjs --rounds 10 --out tools/measure-chat-latency.result.json
 *   # 改造验收：拿改造前的 result.json 做 A/B diff（同一条命令直接出结果）
 *   node orb/tools/measure-chat-latency.mjs --rounds 10 \
 *        --out tools/measure-chat-latency.result.json \
 *        --compare <改造前基线.json>
 *   node orb/tools/measure-chat-latency.mjs --help
 *
 * 输出：人类可读表格 + A/B diff 表 + ===BEGIN_JSON=== / ===END_JSON=== 之间的
 *       完整机器可读 JSON（含每轮原始样本与 comparison）；--out 额外写一份到指定文件。
 */
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const ROOT = path.resolve(import.meta.dirname, "..");

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("用法: node orb/tools/measure-chat-latency.mjs [--rounds N] [--out FILE] [--compare FILE]");
  console.log("  --rounds N    每组的测量轮数（默认 10，inject / zero 各 N 轮）");
  console.log("  --out FILE    额外把机器可读 JSON 写到 FILE");
  console.log("  --compare F   读一份改造前的 result.json，输出人类可读 diff 表 + JSON diff");
  console.log("               对比 zero 组本地开销是否变坏、inject 组首字提前量是否兑现（同轮配对差）");
  console.log("");
  console.log("参考量级常量 359.0ms / 366.6ms = 改造前基线逐轮配对推算的 p50 / p95，");
  console.log("属于「基线推算，非实测收益」，不是真机延时、也不是改造后实测收益。");
  console.log("改造后流式主动开口需在 meta 或 done 帧带 proactive:true，工具即自动出数。");
  process.exit(0);
}
const ROUNDS = Math.max(1, Math.min(100, Number(arg("--rounds", "10")) || 10));
const OUT = arg("--out", "");
const COMPARE = arg("--compare", "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 改造前基线的「首字提前量」参考量级（逐轮配对推算，非实测收益）。
   来自 2026-11-14 首轮 20 轮测量：inject 组同轮配对 chat.totalMs − stream.ttftMs。
   只作为 --compare 的参考量级常量，绝不可当用户感知延迟或改造后实测收益。 */
const BASELINE_LEAD = Object.freeze({
  p50Ms: 359.0, p95Ms: 366.6,
  basis: "inject 组同轮配对 chat.totalMs − stream.ttftMs（2026-11-14 首轮 20 轮测量）",
  note: "基线推算，非实测收益；不是用户感知延迟，也不是真机端到端或改造后实测收益",
});

/* ---------------- 可控假上游 ---------------- */
/* 注入值集中在这里，报告与 JSON 都从这两份常量取，避免口头数字与代码不一致。 */
const INJECT = Object.freeze({ firstMs: 60, gapMs: 120, nonstreamMs: 420 });
const ZERO = Object.freeze({ firstMs: 0, gapMs: 0, nonstreamMs: 0 });
const STREAM_CHUNKS = 3;                       // 与 smoke 一致：3 段 delta
const INJECT_STREAM_TOTAL_MS = INJECT.firstMs + STREAM_CHUNKS * INJECT.gapMs; // 420
let delay = { ...INJECT };
let modelCalls = 0;

const later = (fn, ms) => setTimeout(fn, Math.max(0, Number(ms) || 0));

const fakeModel = http.createServer((rq, rs) => {
  let raw = "";
  rq.on("data", (c) => { raw += c; });
  rq.on("end", () => {
    /* 控制端点：切换注入档位，不经过桥，也不改任何桥配置。 */
    if (String(rq.url || "").startsWith("/__control")) {
      let b = {};
      try { b = JSON.parse(raw || "{}"); } catch {}
      if (b.preset === "zero") delay = { ...ZERO };
      else if (b.preset === "inject") delay = { ...INJECT };
      else delay = {
        firstMs: Number(b.firstMs ?? delay.firstMs),
        gapMs: Number(b.gapMs ?? delay.gapMs),
        nonstreamMs: Number(b.nonstreamMs ?? delay.nonstreamMs),
      };
      rs.writeHead(200, { "Content-Type": "application/json" });
      rs.end(JSON.stringify({ ok: true, delay }));
      return;
    }
    let body = {};
    try { body = JSON.parse(raw || "{}"); } catch {}
    modelCalls += 1;
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const last = msgs.length ? msgs[msgs.length - 1] : null;
    const reply = "假上游回复：" + String((last && last.content) || "").slice(0, 16);

    if (body.stream === true) {
      rs.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no",
      });
      const parts = ["第一段", "第二段", "第三段"].map((x) => reply + "·" + x);
      let i = 0;
      const tick = () => {
        if (i < STREAM_CHUNKS) {
          rs.write("data: " + JSON.stringify({ choices: [{ delta: { content: parts[i] } }] }) + "\n\n");
          i += 1;
          later(tick, delay.gapMs);
        } else {
          rs.write("data: " + JSON.stringify({ usage: { prompt_tokens: 3, completion_tokens: 9 } }) + "\n\n");
          rs.write("data: [DONE]\n\n");
          rs.end();
        }
      };
      later(tick, delay.firstMs);
      return;
    }
    later(() => {
      rs.writeHead(200, { "Content-Type": "application/json" });
      rs.end(JSON.stringify({
        choices: [{ message: { content: reply } }],
        usage: { prompt_tokens: 3, completion_tokens: 5 },
      }));
    }, delay.nonstreamMs);
  });
});
const modelPort = await new Promise((resolve) =>
  fakeModel.listen(0, "127.0.0.1", () => resolve(fakeModel.address().port)));
const MODEL_BASE = "http://127.0.0.1:" + modelPort;

async function setDelay(preset) {
  const r = await fetch(MODEL_BASE + "/__control", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preset }),
  });
  if (!r.ok) throw new Error("切换假上游档位失败: HTTP " + r.status);
}

/* ---------------- 独立桥实例 ---------------- */
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function startInstance(round, group) {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), `orb-latency-${group}-${round}-`));
  const PORT = await freePort();
  const TOKEN = `orb-latency-${group}-${round}-${Date.now()}`;
  const cmFile = path.join(DIR, "cm.json");
  fs.writeFileSync(cmFile, JSON.stringify({
    baseUrl: MODEL_BASE + "/v1", key: "latency-key", model: "latency-model", supportsToolCall: true,
  }), "utf8");

  const env = {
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
  };
  const child = spawn(process.execPath, ["bridge.mjs"], {
    cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d.toString(); });
  child.stderr.on("data", (d) => { logs += d.toString(); });

  const base = "http://127.0.0.1:" + PORT;
  const H = { "X-Orb-Token": TOKEN, "Content-Type": "application/json" };
  async function req(method, p, body) {
    const t = Date.now();
    const r = await fetch(base + p, {
      method, headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j = null;
    try { j = await r.json(); } catch {}
    return { status: r.status, body: j || {}, ms: Date.now() - t };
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

  try {
    let ready = false;
    for (let k = 0; k < 80; k++) {
      try { if ((await fetch(base + "/api/health")).ok) { ready = true; break; } } catch {}
      await sleep(150);
    }
    if (!ready) throw new Error("桥未就绪");

    /* 授权序列照抄 smoke: 切伙伴态 → 下放任意一项能力（解除只读）→
       签发 proactivity GRANT → 切 auto → 把心境设成正向档。
       最后一步是为了让 companionStrategy.mjs:188 的 allowProactive 为 true
       （PLAIN/no-signal 默认会挡住主动开口，见 bridge.mjs 的 st.allowProactive / affect-gate 判定）。 */
    const steps = [
      ["POST", "/api/companion/mode", { mode: "companion" }],
      ["POST", "/api/companion/grant", { action: "grant", perm: "sink:screen.observe" }],
      ["POST", "/api/companion/life/proactivity", { action: "grant" }],
      ["POST", "/api/companion/life/proactivity", { action: "mode", mode: "auto" }],
      ["POST", "/api/companion/life/affect-mood", { mood: "明亮", strength: 0.9 }],
    ];
    const prep = [];
    for (const [m, p, b] of steps) {
      const r = await req(m, p, b);
      prep.push({ path: p, status: r.status, body: r.body });
      if (r.status !== 200 || r.body.ok === false) {
        throw new Error(`准备步骤失败 ${p}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      }
    }
    return { base, H, req, prep, port: PORT, dir: DIR, stop, logs: () => logs };
  } catch (e) {
    try { child.kill(); } catch {}
    fs.rmSync(DIR, { recursive: true, force: true });
    throw new Error(`实例启动失败 (${group}/第${round}轮, port=${PORT}): ${e.message}\n--- bridge 日志尾部 ---\n${logs.slice(-2500)}`);
  }
}

/* ---------------- HTTP 链路的计时 ---------------- */
const chatBody = (text) => ({ text, history: [], persona: "gentle", model: "latency-model" });

/* POST /api/companion/chat/stream：逐帧读 SSE，记首 delta / done / 帧数 / done.ttftMs。 */
async function measureStream(inst, text) {
  const t0 = Date.now();
  const r = await fetch(inst.base + "/api/companion/chat/stream", {
    method: "POST", headers: inst.H, body: JSON.stringify(chatBody(text)),
  });
  const ct = String(r.headers.get("content-type") || "");
  if (!r.ok || ct.indexOf("text/event-stream") < 0 || !r.body) {
    let j = null; try { j = await r.json(); } catch {}
    return { ok: false, status: r.status, ct, body: j || {}, totalMs: Date.now() - t0 };
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "", firstDeltaAt = 0, frames = 0, deltas = 0;
  let doneTtftMs = null, doneTextLen = 0;
  const frameTimes = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      let m; try { m = JSON.parse(raw); } catch { continue; }
      frames += 1;
      frameTimes.push(Date.now() - t0);
      if (m.type === "delta") {
        deltas += 1;
        if (!firstDeltaAt) firstDeltaAt = Date.now() - t0;
      } else if (m.type === "done") {
        doneTtftMs = (typeof m.ttftMs === "number") ? m.ttftMs : null;
        doneTextLen = String(m.text || "").length;
      }
    }
  }
  return {
    ok: true, status: r.status,
    ttftMs: firstDeltaAt, totalMs: Date.now() - t0,
    frames, deltas, frameTimes, doneTtftMs, doneTextLen,
  };
}

/* POST /api/companion/chat（非流式）：整段返回耗时。 */
async function measureChat(inst, text) {
  const t0 = Date.now();
  const r = await fetch(inst.base + "/api/companion/chat", {
    method: "POST", headers: inst.H, body: JSON.stringify(chatBody(text)),
  });
  let j = null; try { j = await r.json(); } catch {}
  return {
    totalMs: Date.now() - t0, status: r.status,
    ok: !!(j && j.ok === true), code: (j && j.code) || null,
    textLen: String((j && j.text) || "").length,
  };
}

/* 主动开口流式探针：graceful skip。当前桥不支持时只记 supported=false + reason，
   不抛错、不影响其余统计。支持判定 = HTTP 2xx + SSE + meta/done 帧带 proactive:true。 */
async function measureProactiveStream(inst, utteranceId) {
  const t0 = Date.now();
  const r = await fetch(inst.base + "/api/companion/chat/stream", {
    method: "POST", headers: inst.H,
    body: JSON.stringify({
      proactive: true, utteranceId, persona: "gentle", model: "latency-model",
      sessionId: "latency-session",
    }),
  });
  const ct = String(r.headers.get("content-type") || "");
  if (!r.ok) {
    let j = null; try { j = await r.json(); } catch {}
    return {
      supported: false, status: r.status, ct, totalMs: Date.now() - t0,
      body: j || {}, frameTypes: [],
      reason: `流式主动开口探针 HTTP ${r.status}${j ? " " + JSON.stringify(j).slice(0, 180) : ""}；`
        + "当前 bridge.mjs 的 /api/companion/chat/stream 出口注释明写「只服务用户发话」、未接 proactiveTurn。"
        + "已 graceful skip，不影响其余四项统计。",
    };
  }
  if (ct.indexOf("text/event-stream") < 0 || !r.body) {
    let j = null; try { j = await r.json(); } catch {}
    return {
      supported: false, status: r.status, ct, totalMs: Date.now() - t0,
      body: j || {}, frameTypes: [],
      reason: `流式主动开口探针返回 HTTP ${r.status} 但 content-type=${ct || "(空)"}（非 text/event-stream）；`
        + "当前桥未把主动开口接进流式出口。已 graceful skip，不影响其余四项统计。",
    };
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "", firstDeltaAt = 0, frames = 0, deltas = 0;
  let sawProactiveFlag = false, doneTtftMs = null, doneTextLen = 0;
  const frameTypes = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      let m; try { m = JSON.parse(raw); } catch { continue; }
      frames += 1;
      if (frameTypes.length < 8) frameTypes.push(String(m.type || "?"));
      if (m.proactive === true) sawProactiveFlag = true;
      if (m.type === "delta") {
        deltas += 1;
        if (!firstDeltaAt) firstDeltaAt = Date.now() - t0;
      } else if (m.type === "done") {
        doneTtftMs = (typeof m.ttftMs === "number") ? m.ttftMs : null;
        doneTextLen = String(m.text || "").length;
      }
    }
  }
  const totalMs = Date.now() - t0;
  if (!sawProactiveFlag) {
    return {
      supported: false, status: r.status, ct, totalMs, frames, deltas, frameTypes,
      reason: `流式出口返回 200/SSE（帧类型 ${frameTypes.join(",") || "无"}），但 meta/done 帧均未携带 proactive:true 标识；`
        + "当前 bridge.mjs 的 /api/companion/chat/stream 出口不认 proactiveTurn，此响应实为 text 缺省(\"\")的空文本普通对话，"
        + "不能计入主动开口流式测量。改造后请在 meta 或 done 帧带 proactive:true，工具即自动出数。"
        + "已 graceful skip，不影响其余四项统计。",
    };
  }
  return {
    supported: true, status: r.status, ct, totalMs, frames, deltas, frameTypes,
    ttftMs: firstDeltaAt, doneTtftMs, doneTextLen,
  };
}

/* 主动开口：life/event 产生候选（准备）→ drain → [流式探针] → 非流式 say。
   计时（proactive.totalMs）从 drain 发出到非流式 say 整段读完；准备步骤不计入。
   流式探针放在非流式 say 之前（见文件头「utteranceId 一次性」说明）。 */
async function measureProactive(inst) {
  const prep = await inst.req("POST", "/api/companion/life/event",
    { event: "task.done", decisionRequired: true });
  const t0 = Date.now();
  const drain = await inst.req("POST", "/api/companion/life/proactivity", { action: "drain" });
  const items = Array.isArray(drain.body && drain.body.items) ? drain.body.items : [];
  const item = items[0] || null;

  let proactiveStream = null;
  if (item && item.id) proactiveStream = await measureProactiveStream(inst, item.id);

  let say = null;
  if (item && item.id) {
    say = await inst.req("POST", "/api/companion/chat", {
      proactive: true, utteranceId: item.id, persona: "gentle", model: "latency-model",
    });
  }
  const wallMs = Date.now() - t0;
  /* 改造后流式探针会领用 uid，随后的非流式 say 返回 409 no-such-utterance：
     这是预期内结果，不算 failure、不进有效样本。 */
  const streamConsumedUtteranceId = !!(proactiveStream && proactiveStream.supported
    && say && say.body && say.body.code === "no-such-utterance");
  const sayOk = !!(say && say.body && say.body.ok === true);
  return {
    proactive: {
      prepStatus: prep.status,
      prepEmitted: !!(prep.body && prep.body.admitted),
      drainStatus: drain.status, drainMs: drain.ms, itemCount: items.length,
      itemId: item ? item.id : null,
      sayStatus: say ? say.status : null,
      sayMs: (!streamConsumedUtteranceId && sayOk) ? say.ms : null,
      sayOk, sayCode: say ? (say.body.code || null) : "no-item",
      sayTextLen: say ? String((say.body && say.body.text) || "").length : 0,
      totalMs: streamConsumedUtteranceId ? null : wallMs,
      gateBlocked: !!(say && say.body && say.body.code === "affect-gate"),
      streamConsumedUtteranceId,
    },
    proactiveStream: proactiveStream || {
      supported: false, reason: "本轮 drain 未拿到 utteranceId，无法发起流式探针；已 graceful skip。",
      status: null, frameTypes: [],
    },
  };
}

/* ---------------- 统计 ---------------- */
function pct(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = (s.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo);
}
function stat(arr) {
  const v = arr.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!v.length) return { n: 0, p50: null, p95: null, min: null, max: null };
  return {
    n: v.length, p50: Math.round(pct(v, 0.5) * 100) / 100,
    p95: Math.round(pct(v, 0.95) * 100) / 100,
    min: Math.round(Math.min(...v) * 100) / 100,
    max: Math.round(Math.max(...v) * 100) / 100,
  };
}
const METRICS = Object.freeze([
  ["stream.ttftMs", "chat/stream 首 delta (TTFT)", (r) => r.stream.ok ? r.stream.ttftMs : null],
  ["stream.totalMs", "chat/stream 到 done (总时长)", (r) => r.stream.ok ? r.stream.totalMs : null],
  ["stream.doneTtftMs", "chat/stream done.ttftMs 回读", (r) => r.stream.doneTtftMs],
  ["stream.deltas", "chat/stream delta 帧数", (r) => r.stream.ok ? r.stream.deltas : null],
  ["stream.frames", "chat/stream SSE 总帧数", (r) => r.stream.ok ? r.stream.frames : null],
  ["chat.totalMs", "chat 非流式 整段返回", (r) => r.chat.ok ? r.chat.totalMs : null],
  ["proactive.drainMs", "主动开口 drain (第1跳)", (r) => r.proactive ? r.proactive.drainMs : null],
  ["proactive.sayMs", "主动开口 say 整段 (第2跳)", (r) => r.proactive && r.proactive.sayOk ? r.proactive.sayMs : null],
  ["proactive.totalMs", "主动开口 二次串行总计", (r) => r.proactive ? r.proactive.totalMs : null],
  ["proactive.streamTtftMs", "主动开口流式 首 delta (TTFT)", (r) => r.proactiveStream && r.proactiveStream.supported ? r.proactiveStream.ttftMs : null],
  ["proactive.streamTotalMs", "主动开口流式 到 done (总时长)", (r) => r.proactiveStream && r.proactiveStream.supported ? r.proactiveStream.totalMs : null],
]);

/* 同轮配对差：优先用主动开口改造后口径，否则用通用基线口径。
   绝不拿两个 p50 相减（分位数来自不同轮次，不可减）。 */
function leadStat(rounds) {
  const withProactive = rounds.filter((r) =>
    r.proactiveStream && r.proactiveStream.supported
    && r.proactive && typeof r.proactive.totalMs === "number"
    && typeof r.proactiveStream.ttftMs === "number");
  if (withProactive.length) {
    return {
      basis: "proactive.totalMs − proactive.streamTtftMs（同轮配对，主动开口改造后口径）",
      ...stat(withProactive.map((r) => r.proactive.totalMs - r.proactiveStream.ttftMs)),
    };
  }
  const generic = rounds.filter((r) => r.stream && r.stream.ok && r.chat && r.chat.ok);
  return {
    basis: "chat.totalMs − stream.ttftMs（同轮配对，通用基线口径；非实测收益）",
    ...stat(generic.map((r) => r.chat.totalMs - r.stream.ttftMs)),
  };
}

/* ---------------- 主流程 ---------------- */
const rawRounds = [];
const failures = [];
let fatal = null;
try {
  for (const group of ["inject", "zero"]) {
    await setDelay(group);
    for (let i = 1; i <= ROUNDS; i++) {
      process.stdout.write(`\r测量中: ${group} 组 第 ${i}/${ROUNDS} 轮 ...`);
      let inst = null;
      try {
        inst = await startInstance(i, group);
        const round = {
          round: i, group, port: inst.port, at: new Date().toISOString(),
          stream: null, chat: null, proactive: null, proactiveStream: null,
        };
        /* 主动开口放最后：其中的流式探针可能触发桥内状态写入，避免污染前面两项；
           event-driven 候选（task.done）不看 awayMs，顺序不影响投放。 */
        round.stream = await measureStream(inst, `延时测量 ${group} 第 ${i} 轮`);
        round.chat = await measureChat(inst, `延时测量 ${group} 第 ${i} 轮`);
        const p = await measureProactive(inst);
        round.proactive = p.proactive;
        round.proactiveStream = p.proactiveStream;
        rawRounds.push(round);
        const issues = [];
        if (!round.stream.ok) issues.push(`stream HTTP ${round.stream.status}`);
        if (!round.chat.ok) issues.push(`chat code=${round.chat.code}`);
        /* streamConsumedUtteranceId 是改造后的预期结果，不算失败。 */
        if (!round.proactive.sayOk && !round.proactive.streamConsumedUtteranceId) {
          issues.push(`proactive code=${round.proactive.sayCode}`);
        }
        if (issues.length) failures.push({ group, round: i, issues });
      } catch (e) {
        failures.push({ group, round: i, issues: [String(e.message).slice(0, 600)] });
      } finally {
        if (inst) await inst.stop();
      }
    }
  }
} catch (e) {
  fatal = String(e && e.stack || e);
} finally {
  process.stdout.write("\r" + " ".repeat(60) + "\r");
  try { fakeModel.close(); } catch {}
}

/* ---------------- 汇总 ---------------- */
const groups = {};
for (const group of ["inject", "zero"]) {
  const rounds = rawRounds.filter((r) => r.group === group);
  const metrics = {};
  for (const [key, label, pick] of METRICS) {
    metrics[key] = { label, ...stat(rounds.map(pick)) };
  }
  groups[group] = { rounds: rounds.length, metrics };
}

const streamProbes = rawRounds.map((r) => r.proactiveStream).filter(Boolean);
const anySupported = streamProbes.some((x) => x.supported);
const firstUnsupported = streamProbes.find((x) => !x.supported);
const proactiveStreamSummary = {
  supported: anySupported,
  reason: anySupported ? null : (firstUnsupported ? firstUnsupported.reason : "无样本"),
  skippedRounds: streamProbes.filter((x) => !x.supported).length,
  supportedRounds: streamProbes.filter((x) => x.supported).length,
  flagContract: "改造后流式主动开口需在 meta 或 done 帧带 proactive:true；工具据此判定 supported 并自动出数，无需再改工具。",
  note: "graceful skip：不支持时只记录 supported=false + reason，不报错、不影响其余四项统计。",
};

const result = {
  tool: "orb/tools/measure-chat-latency.mjs",
  generatedAt: new Date().toISOString(),
  node: process.version, platform: process.platform,
  roundsPerGroup: ROUNDS,
  disclaimer: "本工具全部毫秒数含注入上游延迟（inject 组）或注入 0ms（zero 组），不是用户感知延迟，也不是真机端到端延时。上游 60/420ms 是脚本注入的设定值，不是真实模型生成；渲染层 warmEvidence 320/620ms 等不在测量范围。禁止拿本工具的毫秒数冒充真机表现，也禁止把 A/B diff 里的提前量当成实测收益。",
  baselineLead: BASELINE_LEAD,
  upstream: {
    note: "假上游是脚本内 http server，仅经 ORB_CM_FILE 注入桥；不触发任何真实模型/CLI/登录。",
    streamChunks: STREAM_CHUNKS,
    inject: { ...INJECT, streamTotalMs: INJECT_STREAM_TOTAL_MS },
    zero: { ...ZERO, streamTotalMs: 0 },
    modelCalls,
  },
  proactiveStream: proactiveStreamSummary,
  staticAnnotations: [
    {
      name: "warmEvidence cap（渲染层）",
      valueMs: { normal: 320, screenQuestion: 620 },
      file: "desktop/companionMode.js:1723-1726",
      note: "浏览器渲染层 Promise.race 的固定上限，桥测不到；未计入本报告任何实测数字，也不在 zero 组样本里。",
    },
    {
      name: "桥侧固定开销（groundingForChat / guardChat / readBody / confabulationGuard / SSE 序列化）",
      file: "bridge.mjs（按符号名定位：groundingForChat / guardChat / confabulationGuard.check / readCustomModel；不写死行号，见文件头【行号口径】）",
      note: "无注入组（zero）直接实测覆盖，无需减法推算。",
    },
  ],
  builtinSkipped: {
    skipped: true,
    reason: "内置模型档 callBuiltinCompanionChat 需要 resolveWbCli() 找到真实 CodeBuddy CLI、完成登录鉴权，并探测 --include-partial-messages（bridge.mjs 按函数名 callBuiltinCompanionChat / resolveWbCli 定位，不写死行号）。本脚本只经 ORB_CM_FILE 注入自定义模型配置，桥走 callCustomChat / callCustomChatStream，因此只测自定义模型假上游路径。",
  },
  isolation: {
    port: "每轮动态空闲端口，非 19387",
    dataDir: "os.tmpdir() 下 mkdtemp，跑完 rmSync",
    tokenFile: "临时目录内 bridge.json",
    spawnedProcesses: "只 spawn 自己的 bridge.mjs，结束时只 kill 自己 spawn 的那个进程；未杀任何现存进程",
  },
  groups,
  failures,
  fatal,
  rawRounds,
  comparison: null,
};

/* ---------------- A/B 对比（--compare） ---------------- */
let comparison = null;
let compareWarning = null;
if (COMPARE) {
  try {
    const old = JSON.parse(fs.readFileSync(COMPARE, "utf8"));
    const oldRounds = Array.isArray(old.rawRounds) ? old.rawRounds : [];
    const oldZero = (old.groups && old.groups.zero && old.groups.zero.metrics) || {};
    const newZero = groups.zero.metrics;

    /* ① zero 组：本地真实开销有没有变坏。|Δp50| ≤ 5ms 视为噪声（本地开销本就 8~24ms）。 */
    const zeroRows = [];
    for (const key of ["stream.ttftMs", "proactive.totalMs", "proactive.streamTotalMs"]) {
      const o = oldZero[key], n = newZero[key];
      if (!o || !n || o.p50 == null || n.p50 == null) {
        zeroRows.push({ key, note: "缺少可比样本（旧基线或本次无该指标），跳过",
          oldP50: o ? o.p50 : null, newP50: n ? n.p50 : null, verdict: "无样本" });
        continue;
      }
      const dP50 = Math.round((n.p50 - o.p50) * 100) / 100;
      const dP95 = (o.p95 != null && n.p95 != null)
        ? Math.round((n.p95 - o.p95) * 100) / 100 : null;
      const verdict = dP50 > 5 ? "变坏" : dP50 < -5 ? "变好" : "持平（|Δp50|≤5ms 视为噪声）";
      zeroRows.push({
        key, oldP50: o.p50, newP50: n.p50, dP50,
        oldP95: o.p95, newP95: n.p95, dP95, verdict,
      });
    }

    /* ② inject 组：首字提前量是否兑现，用同轮配对差（不拿两个 p50 相减）。 */
    const oldLead = leadStat(oldRounds.filter((r) => r.group === "inject"));
    const nowLead = leadStat(rawRounds.filter((r) => r.group === "inject"));
    const dLeadP50 = (oldLead.p50 != null && nowLead.p50 != null)
      ? Math.round((nowLead.p50 - oldLead.p50) * 100) / 100 : null;
    const dLeadP95 = (oldLead.p95 != null && nowLead.p95 != null)
      ? Math.round((nowLead.p95 - oldLead.p95) * 100) / 100 : null;
    let leadVerdict;
    if (!anySupported) {
      leadVerdict = "本次无主动开口流式样本（proactiveStream.supported=false），首字提前量无法评估；"
        + `参考量级常量 ${BASELINE_LEAD.p50Ms}ms / ${BASELINE_LEAD.p95Ms}ms 属于「基线推算，非实测收益」，`
        + "不是用户感知延迟，也不是改造后实测收益。等后续 worker 接好流式出口后重跑同一命令即可评估。";
    } else {
      leadVerdict = `本次同轮配对提前量 p50=${nowLead.p50}ms / p95=${nowLead.p95}ms，`
        + `对比参考量级 ${BASELINE_LEAD.p50Ms}ms / ${BASELINE_LEAD.p95Ms}ms（基线推算，非实测收益）：`
        + (nowLead.p50 >= BASELINE_LEAD.p50Ms * 0.9 ? "兑现量级" : "低于参考量级，需复核改造是否生效");
    }

    comparison = {
      baselinePath: COMPARE,
      baselineGeneratedAt: old.generatedAt || null,
      currentGeneratedAt: result.generatedAt,
      zeroLocal: {
        criterion: "zero 组本地真实开销是否变坏；|Δp50|≤5ms 视为噪声",
        caveat: "单次采样口径兜底：|Δp50|≤5ms 仅是同条件噪声阈值，不是回归结论。zero 组含 groundingForChat 读 memory.json / noteHit 写 decay-hits.json / readCustomModel 读配置 / useAffectSession 全量读写等同步 IO，本机磁盘/AV 抖动会让绝对值漂十几 ms（实测跨负载 8→26ms）。判『变坏』时先原样重跑一次确认，连续两次同向才判回归；并核对 baselineGeneratedAt / currentGeneratedAt 间隔，确保基线是同一次工具、同一 --rounds、相近负载刚生成的 result.json。",
        rows: zeroRows,
        overallVerdict: zeroRows.some((x) => x.verdict === "变坏") ? "有指标变坏" : "无变坏",
      },
      injectLead: {
        criterion: "用同轮配对差（不拿两个 p50 相减）对比首字提前量是否兑现",
        baseline: oldLead, current: nowLead, dP50: dLeadP50, dP95: dLeadP95,
        baselineLeadReference: BASELINE_LEAD,
        verdict: leadVerdict,
      },
    };
    result.comparison = comparison;
  } catch (e) {
    compareWarning = `无法读取/解析 --compare 文件 ${COMPARE}: ${String(e && e.message || e)}`;
    result.comparison = { error: compareWarning, baselinePath: COMPARE };
  }
}

/* ---------------- 人类可读表格 ---------------- */
const pad = (s, n) => String(s).padEnd(n, " ");
const num = (v) => v == null ? "-" : (typeof v === "number" ? String(Math.round(v * 100) / 100) : String(v));
console.log("");
console.log("ORB 伙伴形态对话延时 · 可复现实测基线");
console.log("=".repeat(96));
console.log("⚠ 本工具全部毫秒数含注入上游延迟，不是用户感知延迟，也不是真机端到端延时。");
console.log("⚠ 上游 60/420ms 为脚本注入设定值（非真实模型生成）；禁止拿这些数字冒充真机表现。");
console.log("");
console.log(`注入值: 流式首字 ${INJECT.firstMs}ms / 段间隔 ${INJECT.gapMs}ms×${STREAM_CHUNKS} (整段 ${INJECT_STREAM_TOTAL_MS}ms) / 非流式 ${INJECT.nonstreamMs}ms`);
console.log(`轮数: 每组 ${ROUNDS} 轮（共 ${rawRounds.length} 个独立桥实例）；模型调用 ${modelCalls} 次`);
console.log(`主动开口流式: ${anySupported ? "supported=true（已出数）" : "supported=false（graceful skip）"}`
  + ` · 跳过 ${proactiveStreamSummary.skippedRounds} / 支持 ${proactiveStreamSummary.supportedRounds} 轮`);
console.log("");
console.log(pad("指标", 40) + pad("组", 9) + pad("p50", 11) + pad("p95", 11) + pad("min", 11) + pad("max", 11) + "n");
console.log("-".repeat(96));
for (const [, label] of METRICS) {
  for (const group of ["inject", "zero"]) {
    const m = Object.values(groups[group].metrics).find((x) => x.label === label);
    console.log(pad(label, 40) + pad(group, 9) + pad(num(m.p50), 11) + pad(num(m.p95), 11)
      + pad(num(m.min), 11) + pad(num(m.max), 11) + m.n);
  }
  console.log("-".repeat(96));
}
console.log("");
console.log("静态标注（渲染层，桥测不到，未计入任何实测数字）:");
console.log("  warmEvidence cap 320ms（常规）/ 620ms（屏幕相关问句）  desktop/companionMode.js:1723-1726");
console.log("桥侧固定开销（groundingForChat / guardChat / 终检 / SSE 序列化）已由 zero 组直接实测覆盖。");
console.log("内置 CLI 档已跳过：需真实 CLI + 登录鉴权 + partial 探测，本工具只测自定义模型假上游路径。");
console.log(`参考量级常量 ${BASELINE_LEAD.p50Ms}ms / ${BASELINE_LEAD.p95Ms}ms：${BASELINE_LEAD.note}`);
console.log("");
if (!anySupported && proactiveStreamSummary.reason) {
  console.log("主动开口流式 · unsupported 说明（原文）:");
  console.log("  " + proactiveStreamSummary.reason);
  console.log("");
}
/* 注入生效校验：端到端减本地开销，应约等于注入值。 */
for (const [key, label, expect] of [
  ["stream.ttftMs", "流式首字", INJECT.firstMs],
  ["stream.totalMs", "流式整段", INJECT_STREAM_TOTAL_MS],
  ["chat.totalMs", "非流式整段", INJECT.nonstreamMs],
  ["proactive.totalMs", "主动开口二次串行", INJECT.nonstreamMs],
]) {
  const a = groups.inject.metrics[key].p50, b = groups.zero.metrics[key].p50;
  console.log(`注入校验 ${label}: inject p50 ${num(a)}ms − zero p50 ${num(b)}ms = ${num(a != null && b != null ? a - b : null)}ms（设定 ${expect}ms）`);
}
console.log("");
if (failures.length) {
  console.log(`⚠ 有 ${failures.length} 轮出现非成功响应，详见 JSON 的 failures 字段（原始样本仍保留）:`);
  for (const f of failures.slice(0, 8)) console.log(`  ${f.group} 第${f.round}轮: ${f.issues.join("; ")}`);
  if (failures.length > 8) console.log(`  ... 其余 ${failures.length - 8} 条见 JSON`);
  console.log("");
}
if (compareWarning) console.log("⚠ --compare 警告: " + compareWarning + "\n");
if (fatal) console.log("致命错误:\n" + fatal + "\n");

/* ---------------- A/B diff 表 ---------------- */
if (comparison) {
  console.log("=== A/B 对比 (--compare) ===");
  console.log("基线: " + comparison.baselinePath + "  生成于 " + num(comparison.baselineGeneratedAt));
  console.log("本次: " + comparison.currentGeneratedAt);
  console.log("");
  console.log("[zero 组 · 本地真实开销是否变坏]  " + comparison.zeroLocal.criterion);
  console.log(pad("指标", 34) + pad("基线p50", 11) + pad("本次p50", 11) + pad("Δp50", 10)
    + pad("基线p95", 11) + pad("本次p95", 11) + pad("Δp95", 10) + "判定");
  console.log("-".repeat(96));
  for (const r of comparison.zeroLocal.rows) {
    console.log(pad(r.key, 34) + pad(num(r.oldP50), 11) + pad(num(r.newP50), 11) + pad(num(r.dP50), 10)
      + pad(num(r.oldP95), 11) + pad(num(r.newP95), 11) + pad(num(r.dP95), 10)
      + (r.note ? r.note : r.verdict));
  }
  console.log("总判定: " + comparison.zeroLocal.overallVerdict);
  console.log("兜底口径: " + comparison.zeroLocal.caveat);
  console.log("");
  console.log("[inject 组 · 首字提前量是否兑现]  " + comparison.injectLead.criterion);
  console.log("  基线口径: " + comparison.injectLead.baseline.basis);
  console.log("  本次口径: " + comparison.injectLead.current.basis);
  console.log(`  基线 p50/p95: ${num(comparison.injectLead.baseline.p50)} / ${num(comparison.injectLead.baseline.p95)} ms`
    + `   本次 p50/p95: ${num(comparison.injectLead.current.p50)} / ${num(comparison.injectLead.current.p95)} ms`
    + `   Δ: ${num(comparison.injectLead.dP50)} / ${num(comparison.injectLead.dP95)} ms`);
  console.log(`  参考量级常量: ${BASELINE_LEAD.p50Ms}ms / ${BASELINE_LEAD.p95Ms}ms（${BASELINE_LEAD.note}）`);
  console.log("  判定: " + comparison.injectLead.verdict);
  console.log("");
  console.log("===BEGIN_DIFF_JSON===");
  console.log(JSON.stringify(comparison, null, 2));
  console.log("===END_DIFF_JSON===");
}

const json = JSON.stringify(result, null, 2);
console.log("===BEGIN_JSON===");
console.log(json);
console.log("===END_JSON===");
if (OUT) {
  fs.writeFileSync(OUT, json + "\n", "utf8");
  console.log("机器可读 JSON 已写入: " + OUT);
}
process.exit(fatal || (rawRounds.length < ROUNDS * 2) ? 1 : 0);
