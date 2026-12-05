#!/usr/bin/env node
/* 面板运行时冒烟：真起一个隐藏的 Electron 窗口加载 panel.html。
 *
 * 为什么需要它：check-panel.mjs 只编译内联脚本、查重复 id / 悬空 id，
 * 查不出「函数被删了但还有调用点」这类 ReferenceError；node --test 也跑不到渲染层。
 * 本工具专抓这一类：启动期未定义引用、preload 失败、TDZ，并顺手断言新 UI 真的
 * 渲染、绑定、生成了三档按钮、没有旧的 team 设置页。
 *
 * 用法：node tools/panel-runtime-smoke.cjs
 * 退出码 0 = 通过。脚本自己会去掉 ELECTRON_RUN_AS_NODE 再拉起 electron.exe ——
 * 带着那个环境变量，electron.exe 会退化成普通 Node，报 "Cannot find module 'electron'"。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const DESK = path.resolve(__dirname, "..", "desktop");
const PANEL = path.join(DESK, "panel.html");
const IN_ELECTRON = !!process.versions.electron;

if (!IN_ELECTRON) {
  /* 父进程：找 electron.exe，去掉 ELECTRON_RUN_AS_NODE，拉起自己。 */
  const candidates = [
    path.join(DESK, "node_modules", "electron", "dist", "electron.exe"),
    path.join(DESK, "node_modules", "electron", "dist", "electron"),
  ];
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) {
    console.log("PANEL_RUNTIME_FAIL: 找不到 electron 可执行文件");
    process.exit(1);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, [__filename, "--electron-child"], {
    env, cwd: DESK, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { out += String(d); });
  child.on("exit", (code) => {
    const lines = out.trim().split("\n").filter(Boolean);
    for (const l of lines) {
      if (/DOM_PROBE=|ELECTRON_FATAL=|STUB_HITS=|STUB_DRAIN_HITS=|STUB_ANIM_SET=|PANEL_RUNTIME_(FAIL|TIMEOUT)/.test(l)) console.log(l);
    }
    const pass = /PANEL_RUNTIME_OK/.test(out) && code === 0;
    console.log(pass ? "PANEL_RUNTIME_OK" : "PANEL_RUNTIME_FAIL");
    process.exit(pass ? 0 : 1);
  });
  return;
}

/* ---- 以下只在 Electron 主进程里跑 ---- */
const { app, BrowserWindow, ipcMain } = require("electron");
const http = require("http");
app.disableHardwareAcceleration();

const pre = fs.readFileSync(path.join(DESK, "preload.js"), "utf8");
const chans = new Set([...pre.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map((x) => x[1]));

/* preload 里所有 invoke 通道都给一个无害的返回值：本测不接桥，
   目的是让渲染层完整跑完启动路径，而不是测 IPC 业务。
 *
 * 但 `bridge-token` 必须单独给：它的返回值会被直接塞进 X-Orb-Token 请求头。
 * 统一返回对象的话（历史写法），fetch 会在设置请求头时就抛
 * "Failed to execute 'fetch'" —— 请求根本发不出去，表现为"桩一次都没被命中"，
 * 而面板只是安静地走了降级分支，看起来像是桥没起来。真实桥返回的是字符串。 */
const CHAN_OVERRIDE = {
  "bridge-token": () => "",
  /* 动画组要回真实形状；通用桩没有 group 字段会让面板把按钮画回 Q 版，
     测不出"点了精灵表却没选中"这类反馈失效。 */
  "anim-group": () => ({ ok: true, group: "q", active: "orb-builtin" }),
  "anim-group-set": () => ({ ok: true, group: "sprite", active: "" }),
};
let animSetCalls = 0;
for (const c of chans) {
  const fn = CHAN_OVERRIDE[c];
  ipcMain.handle(c, async (...args) => {
    if (c === "anim-group-set") animSetCalls++;
    return fn ? fn(...args) : { ok: true, enabled: false, rows: [], data: {}, path: "" };
  });
}

/* ---------------- 桩桥 ----------------
 * 2026-11-08 修的一处环境耦合：本测原来让面板直接打默认端口 19387。
 * 那个端口上如果真有一台控制台在跑，面板的**首次 API 请求会 401 并重试**
 * （ensureToken 拿不到令牌 → 再打一次），叠加 Windows 首次连接的延迟，
 * 很容易超过本测 3.5s 的等待窗口 —— 于是 speakTierInit() 还卡在
 * teamOps('affect.status') 上没返回，三档按钮压根没画出来，报 tiers=0。
 * 实测插桩确认：同样环境下手动调 speakTierPaint() 立刻出 3 个 chip，
 * 也就是说渲染没问题，卡的是网络。
 *
 * 修法是消除变量而不是放宽断言：起一个本地桩，把面板指过来。断言一个字都不改。
 * 另外统计命中次数：如果路由没生效，hits=0 → 直接判失败，
 * 不会出现"其实在测别的桥"这种假绿。
 */
let hits = 0;
/* 伙伴形态控制面要回真实形状（面板会读 snapshot），其余路径仍保持
   ok:false + error 的保守形状，面板不用为这个桩多写一条分支。 */
let cmp = { mode: "assistant", state: "assistant-active" };
/* 桩用的最小合法 PNG（16×16 纯色，由 pngDraw 自己生成后固定下来）。
   用真 PNG 而不是假 base64：前端的 <img> 要真的能解码，才测得出「图被挂出来了」。 */
const STUB_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mPwW/ifJMQwqmFUw/DVAADuTe4QWkmjlQAAAABJRU5ErkJggg==";
/* 记录伙伴对话请求体：验证前端只发 persona 枚举 id，不夹带提示词文本。 */
const chatBodies = [];
/* 主动开口领取次数：裁掉「数字生命状态」总览后，refreshLife() 只剩这一件事，
   必须真发到桩上，否则就是「界面瘦了、主动开口也一起死了」的假绿。 */
let drainHits = 0;
const STUB_PERSONA_NAMES = {
  gentle: "温柔守护者", genki: "元气开心果", comrade: "上进小战友",
  guide: "智慧小向导", tsundere: "正能量傲娇", off: "纯工具（无人格）",
};
const cmpSnap = () => ({
  ok: true, mode: cmp.mode, state: cmp.state,
  readOnly: cmp.mode === "companion", readOnlyLocked: cmp.mode === "companion", stats: {},
});
const stub = http.createServer((req, res) => {
  /* 必须回 CORS 头：面板从 file:// 加载，源是 null，
     fetch 打 http://127.0.0.1 属于跨源；X-Orb-Token 不是简单头，还会先发 OPTIONS。
     真实桥就是这么做才通的，桩不能省这一步。 */
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Max-Age": "600",
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  hits++;
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const p = String(req.url || "");
    let body = {};
    try { body = JSON.parse(raw || "{}"); } catch { /* 无 body 的 GET */ }
    let reply = { ok: false, error: "smoke-stub" };
    if (p.startsWith("/api/health")) reply = { ok: true };
    else if (p.startsWith("/api/companion/status")) reply = cmpSnap();
    else if (p.startsWith("/api/companion/mode")) {
      if (body.mode === "assistant" || body.mode === "companion") {
        cmp = { mode: body.mode, state: body.mode === "companion" ? "companion-active" : "assistant-active" };
        reply = { ok: true, mode: cmp.mode, state: cmp.state,
          readOnly: cmp.mode === "companion", snapshot: cmpSnap() };
      }
    } else if (p.startsWith("/api/companion/state")) reply = { ok: true, snapshot: cmpSnap() };
    else if (p.startsWith("/api/companion/chat/stream")) {
      /* 流式桩：分 3 段 SSE 推送，验证前端把 delta 原地拼成一条消息（不是三条、也不是走回退）。 */
      chatBodies.push(body);
      const sid = Object.prototype.hasOwnProperty.call(STUB_PERSONA_NAMES, body.persona) ? body.persona : "gentle";
      res.writeHead(200, { ...cors, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
      res.write("data: " + JSON.stringify({ type: "meta", persona: sid,
        personaName: STUB_PERSONA_NAMES[sid], personaRejected: sid !== body.persona }) + "\n\n");
      const chunks = String(body.text || "").includes("ZZ_DRAW_PROBE")
        ? ["看这张：", "```orb-draw\n{\"w\":240,\"h\":140,\"bg\":\"#0e1116\",\"ops\":[{\"t\":\"rect\",\"x\":0,\"y\":0,\"w\":240,\"h\":140,\"fill\":\"#4ea1ff\"}]}\n```"]
        : ["伙伴形态", "只读回复", "·流式增量"];
      let si = 0;
      const tick = () => {
        if (si < chunks.length) {
          res.write("data: " + JSON.stringify({ type: "delta", text: chunks[si] }) + "\n\n");
          si += 1; setTimeout(tick, 20);
        } else {
          res.write("data: " + JSON.stringify({ type: "done", ok: true, text: chunks.join(""), usage: null }) + "\n\n");
          res.end();
        }
      };
      setTimeout(tick, 10);
      return;
    }
    else if (p.startsWith("/api/companion/chat")) {
      chatBodies.push(body);
      /* 模拟服务端枚举校验与回显：非法 id 一律回退，方便前端验证「以服务端为准」。 */
      const ok = Object.prototype.hasOwnProperty.call(STUB_PERSONA_NAMES, body.persona);
      const id = ok ? body.persona : "gentle";
      reply = { ok: true, text: "伙伴形态只读回复", readOnly: true,
        persona: id, personaName: STUB_PERSONA_NAMES[id], personaRejected: !ok };
    }
    /* 观察层（2026-11-11 晚）：GET 读快照 + 偏好；POST 改开关。
       桩里把「屏幕开、剪贴板关」这个混合态造出来，前端必须各画各的，不能一律当同一档。 */
    else if (p.indexOf("/api/companion/life/observe") === 0) {
      if (req.method === "POST") {
        const b = body || {};
        const scope = String(b.scope || "");
        const mode = String(b.mode || "");
        if (scope !== "screen.observe" && scope !== "clipboard.observe") {
          reply = { ok: false, error: "scope 只能是 screen.observe / clipboard.observe" };
        } else if (mode !== "off" && mode !== "auto") {
          reply = { ok: false, error: "mode 只能是 off / auto" };
        } else {
          cmp.observePrefs = cmp.observePrefs || { screen: "auto", clipboard: "off" };
          if (scope === "screen.observe") cmp.observePrefs.screen = mode;
          else cmp.observePrefs.clipboard = mode;
          reply = { ok: true, changed: 1, prefsWrite: true,
            prefs: { "screen.observe": cmp.observePrefs.screen, "clipboard.observe": cmp.observePrefs.clipboard },
            readOnly: cmp.mode === "companion" };
        }
      } else {
        const pr = cmp.observePrefs || { screen: "auto", clipboard: "off" };
        reply = { ok: true, readOnly: cmp.mode === "companion",
          prefs: { "screen.observe": pr.screen, "clipboard.observe": pr.clipboard },
          screenGranted: pr.screen === "auto", clipboardGranted: pr.clipboard === "auto",
          framesFed: 18, framesKept: 4, framesSkipped: 14, clipFed: 0, clipChanged: 0,
          byReason: { first: 1, sudden: 2, motion: 1, still: 0 },
          imagesStored: 0, textsStored: 0, persistent: false, visionChannel: false,
          feedModel: "passive-push", modelCalls: 0, outbound: 0, writes: 0,
          recentKept: [], recentClip: [], clipEntries: 0 };
      }
    }
    else if (p.startsWith("/api/companion/life/affect-state")) {
      reply = { ok: true, readOnly: cmp.mode === "companion",
        dims: { closeness: 0.62, trust: 0.58, energy: 0.51, calm: 0.47, curiosity: 0.55,
          warmth: 0.64, playfulness: -0.12, guard: 0.04, steadiness: 0.6 },
        fast: { arousal: 0.3, impulse: -0.2 },
        mood: { id: "warm", label: "温暖" },
        journal: { ok: true, entries: 7, checked: 7 },
        simulated: true, isFeeling: false, notConscious: true,
        claimsRealEmotion: false, claimsConsciousness: false,
        storedText: false, storedPII: false, modelCalls: 0, writes: 0, outbound: 0 };
    }
    else if (p.indexOf("/api/companion/life/traces") === 0) {
      reply = { ok: true, count: 9, chainOk: true, sessionBound: true, persistent: false,
        memoryExported: false, memoryChannel: "renderer-ipc", toMemoryLevel: "fact",
        recent: [], kinds: { "session.mode": 2, "session.chat": 5, "observe.toggle": 2 },
        memoryRows: [
          { level: "fact", title: "生活痕迹 #1 · session.mode",
            content: "2026-11-11T12:00:00Z 发生 session.mode（来源 host，引用 to-companion）。这是结构化事件记录，不是回忆叙述，也不含任何内容原文。",
            fact_key: "life-trace:1", keywords: ["生活痕迹", "session.mode", "host"], importance: 1 },
        ], readOnly: cmp.mode === "companion" };
    }
    else if (p.indexOf("/api/companion/draw") === 0) {
      /* 桩里给一张 1×1 的合法 PNG（最小合法 PNG 67 字节），前端只要验证 img 被挂出来。 */
      reply = { ok: true, mime: "image/png", png: STUB_PNG_B64, w: 240, h: 140, bytes: 612,
        ops: 4, drawnTexts: 13, caseFolded: 0, unsupportedGlyphs: 0, badColors: 0,
        deterministic: true, generativeModel: false, textAsciiOnly: true,
        modelCalls: 0, writes: 0, outbound: 0,
        fidelity: "deterministic-render", readOnly: cmp.mode === "companion" };
    }
    else if (p.startsWith("/api/companion/life/event")) {
      /* 主动表达链：M4 放行 → M5 白名单文本，零模型调用。 */
      reply = { ok: true, admitted: true, text: "我在。", modelCalls: 0,
        decision: { emit: true, reason: "value-pass", cost: 0 },
        expression: { ok: true, gesture: "greet", bubble: "我在。", degraded: false, downloadAttempts: 0 } };
    }
    else if (p.indexOf("/api/companion/life/proactivity") === 0 && req.method === "POST") {
      /* 常驻主动表达领取：默认 observe 队列恒空，绝不凭空弹话。
         桩里刻意保持空队列，验证前端不会因此多出气泡；但领取动作本身必须发生。 */
      drainHits++;
      reply = { ok: true, items: [], count: 0, modelCalls: 0, readOnly: cmp.mode === "companion" };
    }
    else if (p.startsWith("/api/companion/life")) {
      const readOnly = cmp.mode === "companion";
      reply = { ok: true, readOnly, builtinSeeded: true, affectPersistence: "in-memory-only",
        modules: { M2: "temporalStore.mjs", M3: "capabilityFlow.mjs", M4: "timingGate.mjs", M5: "expressionMap.mjs", M6: "recallIndex.mjs" },
        memory: { records: 3, entities: 3, byKind: { soul: 1, principle: 1, fact: 1 }, currentSoulSeq: 1, currentSoulBuiltin: true },
        timing: { emitCount: 0, suppressed: 0, modelCalls: 0, hidden: false, budget: { max: 3, used: 0, left: 3, windowMs: 600000 } },
        expression: { mapped: 0, degraded: 0, downloadAttempts: 0, failedAssets: [], eventIds: [],
          visualIds: ['still-warm', 'still-soft', 'still-bright', 'still-calm', 'still-rest', 'still-shy'],
          noSound: true },
        recall: { indexed: 0, withheld: 0, expired: 0, modelCalls: 0 },
        capability: { allowed: 0, denied: 0, taintedBlocked: 0 },
        affect: { count: 0, receipts: 0, erased: false, keyIncluded: false, plaintextInLogs: false },
        /* 进阶层桩数据：影子介入 / 生命度量 / 成长模型三行必须真的渲染出来。 */
        advance: {
          ok: true, shadow: "observe", autoEmit: false, policyContextSource: "host-only",
          metrics: {
            pis: { available: false, score: null, reason: "no-annotations" },
            ltrr: { available: false, score: null, reason: "memory-layer-not-wired" },
            agency: { interruptions: 0, revocations: 0 },
          },
          policy: { blocked: 0, generations: 0, modelCalls: 0, failClosed: true },
          external: { candidates: 0, writes: 0, outbound: 0 },
          modelCalls: 0, writes: 0, outbound: 0,
        },
        models: {
          ok: true,
          journal: { ok: true, entries: 0, appendOnly: true },
          skills: { total: 0, pending: 0, approved: 0, rejected: 0, registered: 0, executed: 0 },
          self: { projection: true, writable: false },
        },
        idle: { ok: true, runs: 1, idleMs: 600000, idleThresholdMs: 600000, tickMs: 300000,
          willRun: false, deferred: true, autoEmit: false,
          last: { ok: true, counts: { journalEntries: 0, memoryRecords: 3, indexed: 0 } },
          modelCalls: 0, writes: 0, outbound: 0 },
        /* 生命感收口桩数据：16 行总览全部要能真实渲染，且模拟量 / 非意识必须显示。 */
        proactivity: { ok: true, resident: true, mode: "observe", autoEmit: false,
          timerAdded: false, candidates: 2, emitted: 0, pending: 0,
          modelCalls: 0, writes: 0, outbound: 0 },
        affectState: { ok: true, simulated: true, isFeeling: false, notConscious: true,
          claimsConsciousness: false, mood: { label: "平稳" },
          journal: { ok: true, entries: 1, appendOnly: true }, modelCalls: 0 },
        ltrr: { ok: true, total: 0, layerWired: true,
          result: { available: false, score: null, reason: "no-probes" },
          modelCalls: 0 },
        semantic: { ok: true, defaultMethod: "concept-lexical",
          embeddingWired: false, semanticEmbeddingByDefault: false, modelCalls: 0 },
        memoryView: { ok: true, readOk: true, total: 3, current: 3,
          superseded: 0, tombstones: 0, matureProbes: 0, readOnly: true },
        grounding: { enabled: true, injected: 1, withheld: 0, chars: 120,
          simulated: true, affect: { disclosed: 0, plaintextInjected: false },
          ignoredFields: 0, modelCalls: 0 },
        /* 真实感收口桩数据：五行新增必须真的渲染出来。 */
        confabulation: { ok: true, inspected: 7, rewritten: 2, totalHits: 3,
          scope: 'deterministic-subset', coversAllSevenTypes: false,
          modelCalls: 0, writes: 0, outbound: 0, persistent: false },
        relational: { ok: true, turns: 7, challengeMiss: 1, challengeOpportunities: 3,
          ambiguityViolations: 0, flatResonance: 1, llmJudge: false,
          method: 'deterministic-lexical-proxy', benchmarkScore: null },
        traces: { ok: true, count: 9, chainOk: true, sessionBound: true,
          persistent: false, photos: false, narrative: false, writes: 0 },
        cost: { maxTokens: 1600, historyMax: 8, historyChars: 800, chatTurns: 7,
          guardRewrites: 2, outboundChatOnly: true, modelCalls: 0 },
        personaDraft: { ok: true, total: 1, approved: 1, fidelity: 'descriptor',
          executable: false, registered: 0, runtimeInjection: false,
          buildTimeOnly: true, persistent: false } };
    }
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify(reply));
  });
});

/* ---------------- 测试期面板副本 ----------------
 * panel.html 的 CSP 把 connect-src 锁死在 http://127.0.0.1:19387，这是**刻意的安全边界**
 * （CONTRIBUTING.md 记着：外部请求必须走主进程代理）。所以 ?bridge=<随机端口> 在生产里
 * 其实是被 CSP 挡掉的死路 —— 想验证它就必须绕开 CSP，而不能去放宽生产策略。
 *
 * 做法：在 desktop/ 下写一份同名相对路径都能解析的临时副本，只把 connect-src 的端口
 * 换成通配，加载它；退出时删掉。这样 panel.css / automation.js / voicepack 的相对引用
 * 全部原样生效，测的仍是同一份界面代码，只是网络目标可指向本地桩。
 * 替换没命中就直接判失败 —— 否则 CSP 文案一变，这里会静默退回打真实端口，又变成假绿。
 */
const TMP_PANEL = path.join(DESK, ".panel-smoke.html");
function makeTempPanel() {
  const src = fs.readFileSync(PANEL, "utf8");
  const patched = src.replace(
    /connect-src http:\/\/127\.0\.0\.1:19387\b/,
    "connect-src http://127.0.0.1:*",
  );
  if (patched === src) {
    throw new Error("CSP 文案变了，没能把 connect-src 改到通配；请同步本测的替换规则");
  }
  fs.writeFileSync(TMP_PANEL, patched, "utf8");
  return TMP_PANEL;
}
function dropTempPanel() { try { fs.unlinkSync(TMP_PANEL); } catch { /* 已删 */ } }
try { dropTempPanel(); } catch { /* 清理上次残留 */ }

const fatal = [];
const record = (m) => {
  const s = String(m || "");
  if (/ReferenceError|is not defined|Cannot access '.*' before initialization|SyntaxError|Cannot read properties of (undefined|null)/i.test(s)) {
    fatal.push(s.slice(0, 260));
  }
};

app.whenReady().then(async () => {
  const port = await new Promise((resolve, reject) => {
    stub.once("error", reject);
    stub.listen(0, "127.0.0.1", () => resolve(stub.address().port));
  });
  const win = new BrowserWindow({
    show: false, width: 1200, height: 800,
    webPreferences: {
      preload: path.join(DESK, "preload.js"),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  win.webContents.on("console-message", (e, level, msg) => {
    record(typeof e === "object" && e && e.message ? e.message : msg);
  });
  win.webContents.on("preload-error", (_e, _p, err) => record("preload: " + ((err && err.message) || err)));
  /* 用测试期副本加载：既能绕开 CSP 的端口锁，又保持所有相对资源引用不变。
     用 loadURL + ?bridge= 而不是 loadFile({query})：后者在部分 Electron 版本上
     会被静默忽略，结果面板仍在打默认端口，测试看着"跑过了"其实测的是别的桥。 */
  const { pathToFileURL } = require("url");
  let panelForRun = PANEL;
  try { panelForRun = makeTempPanel(); } catch (e) { record(String(e && e.message || e)); }
  try {
    await win.loadURL(pathToFileURL(panelForRun).href + "?bridge=" + port);
  } catch (e) { record("loadFile: " + e.message); }
  await new Promise((r) => setTimeout(r, 3500));

  let probe = {};
  try {
    probe = await win.webContents.executeJavaScript(`(async () => {
      /* 2026-12-05：审美旋钮真机可见性结果，声明在函数作用域（内层 try 之外），
         这样末尾 return 无论 try 成败都能读到。 */
      let tasteCheck = null;
      /* 工单只读折叠卡片：用一组假 rows 真正走一遍 tkPaint，验证卡片渲染、
         只读约束（无 input / 无纠正-换思路-停止按钮）、展开后出详情、
         以及旧的 run 子菜单 / runInit 确实被删干净。 */
      const host = [...document.querySelectorAll('#msgs .msg')].reverse()
        .find(n => n.querySelector('.body')) || document.createElement('div');
      let cards = 0, detail = 0, inputs = 0, ctlBtns = 0, tkErr = '';
      let painted = false, expanded = false;
      try {
        tkPaint(host, [
          { workerId: 'w1', name: '检索者', brief: '查资料', ticketId: 'job-1-abc', status: 'running', route: 'expert-team', ruleId: 'researcher' },
          { workerId: 'w2', name: '写作者', brief: '写结论', ticketId: 'job-2-abc', status: 'done', route: 'expert-team', ruleId: 'writer' },
        ]);
        const strip = host.querySelector('.tk-strip');
        painted = !!strip;
        cards = strip ? strip.querySelectorAll('.art-card').length : 0;
        inputs = strip ? strip.querySelectorAll('input, textarea, select').length : 0;
        ctlBtns = strip ? [...strip.querySelectorAll('button')]
          .filter(b => !b.classList.contains('art-card-top')).length : 0;
        const head = strip && strip.querySelector('.art-card-top');
        if (head) { head.click(); expanded = true; }
        detail = strip ? strip.querySelectorAll('.art-detail').length : 0;
      } catch (e) { tkErr = String(e && e.message || e); }
      const rt = document.getElementById('safReviewToggle');
      let toggle = false;
      if (rt) { const before = rt.getAttribute('aria-pressed'); rt.click(); toggle = rt.getAttribute('aria-pressed') !== before; rt.click(); }
      /* 伙伴形态（2026-11-10）：真点一次主开关，验证「对话即主体、没有气泡」。
         用对照法：助理态台词会出一条 persona 气泡，伙伴态同一句不再出气泡。
         同时检查子菜单是否真的把原有 slotbox 按功能收了进去、独立 CSS 是否加载。 */
      let cmpNoBubble = {}, cmpSwitch = {}, cmpLayout = {}, cmpPersona = {}, cmpLife = {}, cmpTts = {}, cmpPartition = {}, cmpNew = {};
      try {
        if (typeof charCfg !== 'undefined' && charCfg.persona === 'off') charCfg.persona = 'gentle';
        const reset = document.getElementById('cmAssistant');
        if (reset) { reset.click(); await new Promise((r) => setTimeout(r, 300)); }
        const base = document.querySelectorAll('#msgs .msg.persona').length;
        personaNote('伙伴形态冒烟·助理态对照');
        const withAssistant = document.querySelectorAll('#msgs .msg.persona').length;
        const go = document.getElementById('cmCompanion');
        if (go) go.click();
        await new Promise((r) => setTimeout(r, 450));
        personaNote('伙伴形态冒烟·伙伴态抑制');
        const withCompanion = document.querySelectorAll('#msgs .msg.persona').length;
        cmpNoBubble = {
          assistantAdded: withAssistant - base,
          companionAdded: withCompanion - withAssistant,
        };
        /* 伙伴形态点发送：走只读纯对话通道，出现「我」的一条主体消息 + 一条 Orb 回复，
           回复文本来自桩桥 /api/companion/chat，而不是任务派发结果。 */
        const meBefore = document.querySelectorAll('#msgs .msg.me').length;
        const orbBefore = document.querySelectorAll('#msgs .msg.orb').length;
        const inp = document.getElementById('input');
        /* 前端从 orb.character 读人格，只发 id；桩桥会回显确认的人格名。 */
        try { localStorage.setItem('orb.character', JSON.stringify({ persona: 'tsundere' })); } catch (e) {}
        if (inp) inp.value = '只读自检';
        try { await send(); } catch (e) { /* 分流应立即 return */ }
        if (inp) inp.value = '';
        await new Promise((r) => setTimeout(r, 450));
        const orbText = [...document.querySelectorAll('#msgs .msg.orb .body')]
          .map((n) => n.textContent || '').join('|');
        const chatRouted = document.querySelectorAll('#msgs .msg.me').length === meBefore + 1
          && document.querySelectorAll('#msgs .msg.orb').length === orbBefore + 1
          && orbText.includes('伙伴形态只读回复');
        const comp = document.getElementById('cmCompanion');
        const lock = document.getElementById('cmLockLine');
        cmpSwitch = {
          active: !!(window.__orbCompanion && window.__orbCompanion.isActive()),
          hook: !!(window.__orbCompanion && window.__orbCompanion.suppressBubble()),
          attr: document.documentElement.getAttribute('data-companion'),
          pressed: comp ? String(comp.getAttribute('aria-pressed')) : '',
          lockVisible: !!(lock && !lock.hidden),
          chatRouted: chatRouted,
          streamed: orbText.includes('·流式增量')
            && document.querySelectorAll('#msgs .msg.orb').length === orbBefore + 1,
        };
        const pline = document.getElementById('cmPersonaLine');
        const pval = document.getElementById('cmPersonaValue');
        const ptext = pval ? String(pval.textContent || '') : '';
        cmpPersona = {
          visible: !!(pline && !pline.hidden),
          text: ptext,
          ok: !!(pline && !pline.hidden && ptext.includes('正能量傲娇')
            && ptext.includes('服务端已确认')),
          statusPersona: (window.__orbCompanion && window.__orbCompanion.getStatus)
            ? window.__orbCompanion.getStatus().persona : '',
        };
        /* 数字生命状态总览已下架（2026-11-12）：21 行内部计数不向用户摊开。
           主动开口领取改由 Node 侧 drainHits 单独验，不能随展示层一起被砍断。 */
        const lifeBody = document.getElementById('cmLifeBody');
        const greetText = [...document.querySelectorAll('#msgs .msg.orb .body')]
          .map((n) => n.textContent || '').join('|');
        /* 真正的 TTS 出口是主脚本的全局 ttsSpeak()（speakText / speakSituation 最终都调它）。
           hook 不到它就不算验过 TTS 静默，避免「只验了气泡没响」的半假绿。 */
        let ttsHookable = false, ttsCalls = 0;
        try {
          if (typeof ttsSpeak === 'function') {
            const orig = ttsSpeak;
            ttsSpeak = function () { ttsCalls++; return orig.apply(this, arguments); };
            ttsHookable = true;
            speakText('TTS_SILENT_MARKER_7788');
            speakSituation('done');
            ttsSpeak = orig;
          } else { speakText('TTS_SILENT_MARKER_7788'); }
        } catch (e) { /* hook 失败会由 hookable=false 暴露，不静默当通过 */ }
        /* 2026-11-14 订正：伙伴态静默是发声链上的不变量，必须真的存在。
           光验「marker 没出现在气泡里」是假绿 —— 那是 personaNote 干的活，与声音无关。
           这里直接戳总闸：伙伴态下连 force:true 的试听都必须返回 false。 */
        let forceMuted = null, modeGate = false;
        try {
          modeGate = typeof ttsCompanionMuted === 'function' && ttsCompanionMuted() === true;
          if (typeof ttsSpeak === 'function') {
            forceMuted = ttsSpeak('TTS_FORCE_MARKER_9911', { force: true, prio: 0 }) === false;
          }
        } catch (e) { forceMuted = null; }
        const ttsTextLeaked = [...document.querySelectorAll('#msgs .msg .body')]
          .some((n) => (n.textContent || '').includes('TTS_SILENT_MARKER_7788'));
        cmpLife = {
          /* 总览 DOM 必须真的不存在，不是 display:none 的假删。 */
          lifeBoxGone: !document.getElementById('cmLifeBox') && !lifeBody,
          ok: !document.getElementById('cmLifeBox') && !lifeBody,
          greeted: greetText.includes('我在。'),
        };
        cmpTts = {
          hookable: ttsHookable, calls: ttsCalls,
          modeGate: modeGate, forceMuted: forceMuted,
          markerLeaked: ttsTextLeaked,
        };

        const pane = document.querySelector('.setpane[data-pane="persona"]');
        const sw = document.querySelector('.cm-switch');
        const groups = [...document.querySelectorAll('.cm-submenu')]
          .map((d) => d.querySelectorAll('.slotbox').length);
        const moved = groups.reduce((s, n) => s + n, 0);
        const leftover = pane
          ? [...pane.children].filter((n) => n.classList.contains('slotbox') && !n.classList.contains('cm-master') && !n.hasAttribute('data-cm-stay')).length
          : -1;
        const stayAtBottom = pane
          ? (() => { const s = pane.querySelector('.slotbox[data-cm-stay]'); return !!s && s.parentElement === pane && s === pane.lastElementChild; })()
          : false;
        /* 个性页原有五块设置必须全部被收进子菜单，一个都不许留在 pane 根下；
           没分到内容的空子菜单必须隐藏，不留点不开的空壳。 */
        const emptyHidden = [...document.querySelectorAll('.cm-submenu')].every((d) => {
          const slot = d.querySelector('.cm-slot');
          const has = slot && (slot.querySelector('.slotbox') || slot.querySelector('.field') || slot.querySelector('.note'));
          return has ? !d.hidden : d.hidden;
        });
        cmpLayout = {
          /* 组数会随子菜单增删而变（现为 6 组，原 companion 专属组已并入 grant/affect）：
             钉死「所有原有块都被搬走、没有空壳」比钉一个固定数字更抗演进。 */
          /* 2026-11-24：Q 版图标动图并入"形象·角色包"块，独立 slotbox 从 5 减到 4
             （6 个子菜单里本就有不装 slotbox 的分组，所以 moved 不能按组数比）。
             真正要保证的是"块都搬进子菜单、没遗落在 pane 根下、没空壳"，
             故把下限调到合并后的 4，再靠 leftover/emptyHidden/stayAtBottom 兜底。 */
          ok: groups.length >= 6 && leftover === 0 && moved >= 4 && emptyHidden && stayAtBottom,
          groups: groups.length, moved: moved, leftover: leftover, emptyHidden: emptyHidden,
          stayAtBottom: stayAtBottom,
          css: !!sw && getComputedStyle(sw).display === 'inline-flex',
        };

        /* 形态分区（2026-11-11 晚，2026-11-12 修订）：伙伴态只留伙伴专属的
           grant（含归并后的观察授权）/ affect / companion，助理态只留 other；
           voice 与 expression 是双模式共用设置，两种形态都必须在。
           这里在两种形态下各读一次，确认「不是只靠 CSS 藏一半、另一边还露着」。 */
        const byGroup = (g) => document.querySelector('.cm-submenu[data-group="' + g + '"]');
        const vis = (g) => { const el = byGroup(g); return !!el && !el.classList.contains('cm-mode-off'); };
        const readPartition = () => ({
          grant: vis('grant'), affect: vis('affect'), companion: vis('companion'),
          voice: vis('voice'), other: vis('other'), expression: vis('expression'),
        });
        const inCompanionMode = readPartition();
        const backBtn = document.getElementById('cmAssistant');
        /* 注意：这里**先不切回助理** —— 下面 cmpNew（观察开关点击 / 绘图流式）必须在伙伴态跑，
           切回的动作放到 cmpNew 之后。 */
        const voiceBox = byGroup('voice') ? byGroup('voice').querySelector('.slotbox') : null;
        /* 声音 / 字幕是双模式共用的设置项：伙伴态不隐藏，静默由 TTS 总闸负责。 */
        const voiceSharedInCompanion = (() => {
          const g = byGroup('voice');
          if (!g) return false;
          const hit = [...g.querySelectorAll('.slotbox')].find((b) =>
            String((b.querySelector('.slothead') || {}).textContent || '').indexOf('声音') === 0);
          return !!hit && hit.getAttribute('data-cm-mode') === 'both';
        })();
        /* 「AI 台词」这块在伙伴态必须被藏起来：伙伴态不生成 persona_bundle，摆着就是假开关。 */
        const aiLinesHiddenInCompanion = (() => {
          const boxes = [...document.querySelectorAll('.cm-slot[data-group="expression"] .slotbox')];
          const hit = boxes.find((b) => String((b.querySelector('.slothead') || {}).textContent || '').indexOf('AI 台词') === 0);
          if (!hit) return null;
          return hit.getAttribute('data-cm-mode') === 'assistant';
        })();

        /* ── 个性页裁剪后的接线契约（2026-11-12）─────────────────────────
             · 观察授权：两个开关必须真的搬进 grant 组（不是复制一份假的），
               独立 observe 子菜单与统计行都必须真删；点击仍能 POST 并回读；
             · 心境：完整展示（label + 日志条数 + 模拟量）+ 11 根数值条恒显示，
               「状态显示」开关与那段说明都不得再存在；
             · 绘图：流式回复里的 orb-draw 代码块被摘出正文、挂成 img。 */
        const bs = document.getElementById('cmWatchScreen');
        const bc = document.getElementById('cmWatchClip');
        const grantSlot = document.querySelector('.cm-slot[data-group="grant"]');
        const observeInsideGrant = !!grantSlot && !!bs && !!bc
          && grantSlot.contains(bs) && grantSlot.contains(bc);
        const observeGroupGone = !document.querySelector('.cm-submenu[data-group="observe"]');
        const observeStatsGone = !document.getElementById('cmObserveBody');
        /* 观察授权必须和上方逐项能力用同一款浅色卡片，且开启时整行同步强调色。 */
        const screenRow = document.getElementById('cmWatchScreenRow');
        const clipRow = document.getElementById('cmWatchClipRow');
        const observeRowsStyled = !!screenRow && !!clipRow
          && screenRow.classList.contains('cm-grant-row') && clipRow.classList.contains('cm-grant-row')
          && screenRow.contains(bs) && clipRow.contains(bc);
        const screenRowOn = !!screenRow && screenRow.classList.contains('on');
        const affectShowGone = !document.getElementById('cmAffectShow');
        const affectNoteGone = !document.getElementById('cmAffectNote');
        const screenLabel = bs ? String(bs.textContent || '') : '';
        const clipLabelBefore = bc ? String(bc.textContent || '') : '';
        if (bc) bc.click();
        await new Promise((r) => setTimeout(r, 320));
        const clipLabelAfter = bc ? String(bc.textContent || '') : '';
        const clipRowOnAfter = !!clipRow && clipRow.classList.contains('on');
        const bars = document.querySelectorAll('#cmAffectBars .cm-affect-bar').length;
        const moodText = String((document.getElementById('cmAffectMood') || {}).textContent || '');

        const orbNodesBefore = document.querySelectorAll('#msgs .msg.orb').length;
        if (window.__orbCompanion) window.__orbCompanion.companionChat('ZZ_DRAW_PROBE');
        await new Promise((r) => setTimeout(r, 700));
        const drawBox = document.querySelector('#msgs .cm-draw');
        const drawImg = drawBox ? drawBox.querySelector('img') : null;
        const drawBody = document.querySelectorAll('#msgs .msg.orb')[orbNodesBefore]
          ? String(document.querySelectorAll('#msgs .msg.orb')[orbNodesBefore].textContent || '')
          : '';

        /* 点「主动开口」必须当场有可见变化（2026-11-14 用户第二次反馈「点了没反应」）。
           桩里没有 grant 路由 → 授权列表为空 → 走只读分支：按钮应闪出
           「先下放一项能力」并带 blocked 样式，而不是原地不动。 */
        let proBefore = '', proAfter = '', proBlocked = false, proTitle = '';
        const proBtn = document.getElementById('cmProactive');
        const proMsgEl = document.getElementById('cmModeMsg');
        let proMsgBefore = '', proMsgAfter = '';
        if (proBtn) {
          proBefore = String(proBtn.textContent || '');
          proTitle = String(proBtn.title || '');
          proMsgBefore = proMsgEl ? String(proMsgEl.textContent || '') : '';
          proBtn.click();
          await new Promise((r) => setTimeout(r, 120));
          proAfter = String(proBtn.textContent || '');
          proBlocked = proBtn.classList.contains('blocked');
          proMsgAfter = proMsgEl ? String(proMsgEl.textContent || '') : '';
        }
        /* 顶栏三档在伙伴态只是本机偏好，不再被强行压成 read（2026-11-14 后续修正）：
           真正决定能不能动手的是逐项授权。这里只要求当前选中态可见，且三档都可点；
           「未授权写操作被挡」由 companion-mode 冒烟在桥侧实证，不靠置灰按钮冒充安全。 */
        const accSelEl = document.querySelector('[data-access].sel');
        const accSelVal = accSelEl ? String(accSelEl.getAttribute('data-access') || '') : '';
        const accFullEl = document.querySelector('[data-access="full"]');
        const accFullBlocked = !!(accFullEl && accFullEl.classList.contains('blocked'));
        const accFullAllowed = !!(accFullEl && accFullEl.getAttribute('aria-disabled') === 'false');
        cmpNew = {
          /* 屏幕开 / 剪贴板关这个混合态必须各画各的 */
          screenOn: /开$/.test(screenLabel),
          clipOff: /关$/.test(clipLabelBefore),
          /* 点一下剪贴板开关：POST 出去、值变化、界面回读成「开」 */
          clipToggled: clipLabelBefore !== clipLabelAfter && /开$/.test(clipLabelAfter),
          observeInsideGrant: observeInsideGrant,
          observeGroupGone: observeGroupGone,
          observeStatsGone: observeStatsGone,
          observeRowsStyled: observeRowsStyled,
          screenRowOn: screenRowOn,
          clipRowOnAfter: clipRowOnAfter,
          bars: bars,
          affectShowGone: affectShowGone,
          affectNoteGone: affectNoteGone,
          mood: moodText,
          moodFull: moodText.indexOf('温暖') >= 0 && moodText.indexOf('日志 7 条') >= 0
            && moodText.indexOf('模拟量') >= 0,
          /* 代码块被摘出正文、图被挂出来、正文里不留 JSON */
          drawMounted: !!drawImg,
          drawSrcIsPng: !!(drawImg && String(drawImg.src || '').startsWith('data:image/png;base64,')),
          drawStripped: drawBody.indexOf('orb-draw') < 0 && drawBody.indexOf('"t":"rect"') < 0,
          drawBar: drawBox ? String(drawBox.querySelector('.cm-draw-bar').textContent || '') : '',
          /* 主动开口：点下去必须有可见反应（文案变化或 blocked），不能没声没息 */
          proBefore: proBefore, proAfter: proAfter, proBlocked: proBlocked, proTitle: proTitle,
          proFeedback: proMsgAfter !== '' && proMsgAfter !== proMsgBefore,
          accSel: accSelVal, accFullBlocked: accFullBlocked, accFullAllowed: accFullAllowed,
        };
        cmpNew.ok = cmpNew.screenOn && cmpNew.clipOff && cmpNew.clipToggled
          && cmpNew.observeInsideGrant && cmpNew.observeGroupGone && cmpNew.observeStatsGone
          && cmpNew.observeRowsStyled && cmpNew.screenRowOn && cmpNew.clipRowOnAfter
          && cmpNew.bars === 11 && cmpNew.affectShowGone && cmpNew.affectNoteGone
          && cmpNew.moodFull
          && cmpNew.drawMounted && cmpNew.drawSrcIsPng && cmpNew.drawStripped
          && cmpNew.drawBar.indexOf('确定性渲染非文生图') >= 0
          && cmpNew.proBefore !== '' && cmpNew.proFeedback === true
          && cmpNew.accSel !== '' && cmpNew.accFullAllowed === true;

        /* 到这里才切回助理态：上面那些点击与流式都必须在伙伴态发生。
           切回后重读一次分区，把「只有一边藏、另一边还露着」的假分区抓出来。 */
        if (backBtn) { backBtn.click(); await new Promise((r) => setTimeout(r, 400)); }
        const inAssistantMode = readPartition();
        cmpPartition = {
          companion: inCompanionMode,
          assistant: inAssistantMode,
          /* 版式已演进：原 companion 专属组并入 grant / affect，两个形态都不该再露出
             空的 companion 组；voice / expression 仍双模式共用，other 只归助理态。 */
          ok: inCompanionMode.grant === true && inCompanionMode.affect === true
            && inCompanionMode.companion === false && inCompanionMode.voice === true
            && inCompanionMode.other === false && inCompanionMode.expression === true
            && inAssistantMode.grant === false && inAssistantMode.affect === false
            && inAssistantMode.companion === false && inAssistantMode.voice === true
            && inAssistantMode.other === true && inAssistantMode.expression === true,
          aiLinesHiddenInCompanion: aiLinesHiddenInCompanion,
          voiceBoxMoved: !!voiceBox,
          voiceSharedInCompanion: voiceSharedInCompanion,
        };

        /* 2026-12-05 审美旋钮「肉眼可见」回归：此前 DOM 探针只查 subGroup=look /
           inLook=true，漏了 <details> 默认折叠 —— 用户进个性页根本看不到旋钮。
           这里真切页、真量滑块布局尺寸，助理/伙伴两态各验一次；
           顺带验 slothead 配色随主题令牌变化（写死色值时不会变）。 */
        try {
          /* 设置页在 #mask 里，默认 display:none；不打开遮罩量到的 rect 恒为 0，
             会把「正常可见」误判成「没看到」——必须和真人一样先掀开设置面板。 */
          const maskEl = document.getElementById('mask');
          if (maskEl) maskEl.classList.add('show');
          const navPersona = document.querySelector('#setnav .setnav-i[data-pane="persona"]');
          if (navPersona) navPersona.click();
          const lookBox = document.querySelector('.cm-submenu[data-group="look"]');
          const tasteEl = document.getElementById('tasteLayout');
          const visible = () => {
            if (!lookBox || !tasteEl) return false;
            const r = tasteEl.getBoundingClientRect();
            return lookBox.hasAttribute('open') && !lookBox.classList.contains('cm-mode-off')
              && !!tasteEl.offsetParent && r.width > 1 && r.height > 1;
          };
          const assistantVisible = visible();
          const headEl = lookBox ? lookBox.querySelector('.slothead') : null;
          document.documentElement.setAttribute('data-theme', 't1');
          const darkColor = headEl ? getComputedStyle(headEl).color : '';
          document.documentElement.setAttribute('data-theme', 't2');
          const lightColor = headEl ? getComputedStyle(headEl).color : '';
          const compBtn2 = document.getElementById('cmCompanion');
          if (compBtn2) compBtn2.click();
          await new Promise((r) => setTimeout(r, 300));
          const companionVisible = visible();
          const backBtn2 = document.getElementById('cmAssistant');
          if (backBtn2) backBtn2.click();
          await new Promise((r) => setTimeout(r, 300));
          tasteCheck = {
            assistant: assistantVisible, companion: companionVisible,
            themeFollows: !!darkColor && !!lightColor && darkColor !== lightColor,
          };
        } catch (e) { tasteCheck = { err: String(e && e.message || e) }; }
      } catch (e) { cmpNoBubble = { err: String(e && e.message || e) }; }

      return {
        cmpNoBubble: cmpNoBubble, cmpSwitch: cmpSwitch, cmpLayout: cmpLayout,
        cmpPersona: cmpPersona, cmpLife: cmpLife, cmpTts: cmpTts,
        cmpPartition: cmpPartition, cmpNew: cmpNew, tasteCheck: tasteCheck,
        btn: !!document.getElementById('teamModeBtn'),
        bound: typeof document.getElementById('teamModeBtn').onclick === 'function',
        tiers: document.querySelectorAll('#speakTiers .chip').length,
        tierNames: [...document.querySelectorAll('#speakTiers .chip')].map(b => b.textContent).join('/'),
        saf: (document.getElementById('safOvRows').textContent || '').trim().slice(0, 40),
        mode: typeof teamModeOn !== 'undefined' ? teamModeOn : 'undefined',
        panes: [...document.querySelectorAll('#setnav .setnav-i')].map(b => b.dataset.pane).join(','),
        tkPainted: painted, tkCards: cards, tkExpanded: expanded, tkDetail: detail,
        tkInputs: inputs, tkCtlBtns: ctlBtns, tkErr: tkErr,
        tkOldGone: typeof runInit === 'undefined' && typeof tkState === 'undefined',
        reviewToggle: !!rt, reviewToggleWorks: toggle,
        /* 外链资产是否真的加载：panel.css / automation.css / automation.js
           都是 2026-11-08 抽壳后新加的 file:// 相对引用。CSP 或打包清单漏一项，
           这里会先于用户在发布版里发现。 */
        autoPane: typeof window.autoPaneRefresh === 'function',
        autoDrawer: !!document.getElementById('autoRunsMask'),
        autoPaneDom: !!document.querySelector('.setpane[data-pane="auto"]'),
        /* 栏目重排（2026-11-08）：生成入口与运行历史从「已录好的自动化」里搬出去，
           刷新收成标题右侧图标。这里锁住"搬干净了"，否则下次改动很容易又塞回去。 */
        autoLayout: (() => {
          const secs = [...document.querySelectorAll('.setpane[data-pane="auto"] .setsec')];
          const tt = (n) => ((n.querySelector('.setsec-tt') || {}).textContent || '').trim();
          const pick = (t) => secs.find((n) => tt(n) === t);
          const list = pick('已录好的自动化'), make = pick('新建自动化'), runs = pick('运行历史');
          if (!list || !make || !runs) return false;
          if (!list.querySelector('.setsec-hd #autoRefresh')) return false;      // 刷新在标题栏
          if (!make.querySelector('#wfSetSample') || !make.querySelector('#wfSetAi')) return false;
          if (!runs.querySelector('#autoRunsOpen')) return false;
          if (list.querySelector('#wfSetSample') || list.querySelector('#wfSetAi')
            || list.querySelector('#autoRunsOpen')) return false;               // 旧位置不许留
          if (secs.some((n) => tt(n).includes('导出与交付'))) return false;        // 该栏目已撤
          return true;
        })(),
        autoCss: (() => { const n = document.querySelector('.auto-intro'); return !!n && getComputedStyle(n).display === 'flex'; })(),
        /* 新建自动化（2026-11-08 晚）：说明压成一行、去掉外层的嵌套 .slotbox（双份留白），
           两个键必须是圆角方框 + 有过渡，否则又退回"UA 默认直角按钮"的呆板样子。 */
        autoNewFlat: (() => {
          const secs = [...document.querySelectorAll('.setpane[data-pane="auto"] .setsec')];
          const make = secs.find((n) => ((n.querySelector('.setsec-tt') || {}).textContent || '').trim() === '新建自动化');
          if (!make) return false;
          if (make.querySelector('.slotbox')) return false;
          if (!make.querySelector('.wf-new-tx')) return false;
          const b = document.getElementById('wfSetSample');
          if (!b) return false;
          const cs = getComputedStyle(b);
          if (cs.borderRadius !== '8px') return false;
          return /transform/.test(cs.transitionProperty || '');
        })(),
        /* 存储 › 产物与日志（2026-11-08 晚）：摘要只留 6 项、路径只写相对子路径，
           两个下拉并排。用 computed style 判，元素隐藏时也能取到（不靠几何量）。 */
        artLogCompact: (() => {
          const sum = document.getElementById('artLogSum');
          if (!sum || sum.querySelectorAll('.artLog-sum-i').length !== 6) return false;
          if (document.getElementById('artLogSumDay')) return false;        // 与产物路径重复
          if (document.getElementById('artLogSumLogsRoot')) return false;   // 与日志路径重复
          return !!document.querySelector('.artLog-note');
        })(),
        artLogRow: (() => {
          const ctl = document.querySelector('.artLog-ctl');
          if (!ctl || getComputedStyle(ctl).flexDirection !== 'row') return false;
          const fs = [...ctl.querySelectorAll('.artLog-field')];
          return fs.length === 2 && fs.every((f) => getComputedStyle(f).display === 'flex');
        })(),
        /* 审计日志默认只摆 6 条，余下折在按钮后（速览，不是账本） */
        auditPreview: (typeof AUDIT_PREVIEW === 'number' && AUDIT_PREVIEW === 6),
        /* 插件页签必须跟着 tab 走：原来 HTML 把「已安装」写死 on，启动又从 localStorage
           恢复成 market —— 亮着「已安装」却列着市场条目。这里点一遍来回验证。 */
        plugTabs: (() => {
          const tabs = [...document.querySelectorAll('#plugTabs .plug-tab')];
          if (tabs.length !== 2) return false;
          const on = () => tabs.find((b) => b.classList.contains('on'));
          tabs[1].click();
          if (!on() || on().getAttribute('data-tab') !== 'market') return false;
          tabs[0].click();
          return !!on() && on().getAttribute('data-tab') === 'installed';
        })(),
        plugMoreBtn: (() => { const n = document.getElementById('plugMore'); return !!n && n.tagName === 'BUTTON'; })(),
        /* 回收站 / 运行历史（2026-11-08 晚）：两处都必须「默认只露 2 条 + 滑条」，
           不许再把整列铺开把自动化页拉长。 */
        autoLists: (() => {
          const t = document.getElementById('autoTrashList');
          const r = document.getElementById('autoRunsRecent');
          if (!t || !r) return false;
          if (!t.classList.contains('capped') || !r.classList.contains('capped')) return false;
          const cs = getComputedStyle(t);
          return cs.maxHeight === '78px' && cs.overflowY === 'auto';
        })(),
        /* 工单监督：标题去掉「叙述 vs 原始动作」，改用一句人话说明用途；
           两列容器仍在（左叙述 / 右账本），参数折叠交给渲染层。 */
        govPlain: (() => {
          const secs = [...document.querySelectorAll('.setpane[data-pane="safe"] .setsec')];
          const tt = (n) => ((n.querySelector('.setsec-tt') || {}).textContent || '').trim();
          const s = secs.find((n) => tt(n) === '工单监督');
          if (!s) return false;
          if (!s.querySelector('.gov-sub')) return false;
          return !!s.querySelector('#govNarrative') && !!s.querySelector('#govRaw');
        })(),
        /* 版幅收口（2026-11-09）：音频来源 / 摄像头形状 / 皮肤改一行并排的竖排小卡；
           存储页两条开关行不再让长解释把开关顶到下一行。 */
        recCompact: (() => {
          const row = document.getElementById('audioSrcPick');
          if (!row || !row.classList.contains('compact')) return false;
          if (getComputedStyle(row).flexDirection !== 'row') return false;
          const kids = [...row.querySelectorAll('.recskin')];
          if (kids.length !== 3) return false;
          return kids.every((b) => getComputedStyle(b).flexDirection === 'column');
        })(),
        /* 安全页不再重复展示插件启停：设置 › 插件 已有专门一栏。
           锁住「这块不许再塞回来」，否则下次改动很容易顺手加回一行状态。 */
        safNoPlugins: (() => {
          if (document.getElementById('safOvPlugins')) return false;
          const pane = document.querySelector('.setpane[data-pane="safe"]');
          if (!pane) return false;
          return !/插件启停清单/.test(pane.textContent || '');
        })(),
        artLogTogs: (() => {
          const togs = [...document.querySelectorAll('.artLog-tog')];
          if (togs.length !== 2) return false;
          return togs.every((n) => getComputedStyle(n).flexWrap === 'nowrap' && !!n.querySelector('.switch'));
        })(),
        /* 空提示条不占位：临时造一个 .slotmsg 验「空=不显示、有字=显示」 */
        slotmsgEmpty: (() => {
          const p = document.createElement('div');
          p.className = 'slotmsg';
          document.body.appendChild(p);
          const hidden = getComputedStyle(p).display === 'none';
          p.textContent = 'x';
          const shown = getComputedStyle(p).display !== 'none';
          p.remove();
          return hidden && shown;
        })(),
        baseCss: (() => { const n = document.querySelector('.setsec-hd'); return !!n && getComputedStyle(n).display === 'flex'; })(),
        /* 关于页「开机自启动」授权项（2026-11-13）：这是唯一会改系统设置的开关，
           UI 骗人的代价最高 —— 所以要验的不是"好看"，是三条硬事实：
           ① 它真的存在且是同一个拨杆组件；② **默认是关的**（没读完系统状态之前不许是开）；
           ③ 状态文字跟着主题令牌走，不是写死颜色。 */
        autoStart: (() => {
          const t = document.getElementById('autoStartTgl');
          if (!t) return null;
          const track = t.parentElement && t.parentElement.querySelector('.switch-track');
          const label = document.getElementById('autoStartState');
          return {
            exists: true,
            isSwitch: !!track,
            defaultOff: t.checked === false,
            hasStateText: !!(label && (label.textContent || '').trim()),
            themed: !!(label && getComputedStyle(label).color),
          };
        })(),
        govCards: ['stopReportBody', 'govNarrative', 'silentCardBody'].every((id) => !!document.getElementById(id)),
        /* 编排图编辑器（2026-11-08）：面板从"只能校验"变成"能编辑"。
           这里只验它真的挂上了、点开能画出骨架 —— 保存链路属于 API 冒烟的范围。
           桩桥对 get 一律返回 {ok:false}，所以内容区会显示"读不到"，
           但那恰好证明失败路径也不炸：按钮骨架仍应完整。 */
        graphEditor: (() => {
          if (typeof window.openWfGraph !== 'function') return false;
          window.openWfGraph('__smoke__');
          const box = document.getElementById('wfBox');
          if (!box) return false;
          const labels = [...box.querySelectorAll('button')].map((b) => b.textContent.trim());
          return labels.includes('+ 加节点') && labels.includes('校验')
            && labels.includes('保存编排图') && labels.includes('清空');
        })(),
        /* 预检（2026-11-08）：列表行里必须真的有这个入口，且点开不炸。
           桩桥对 preflight 返回 {ok:false}，所以内容区会显示"预检失败"，
           但那恰好证明失败路径也不炸：按钮骨架仍应完整、可点。 */
        preflight: await (async () => {
          if (typeof window.openWfPreflight !== 'function') return false;
          /* 这个弹层是异步的（先请求再画画），必须等它一轮 —— 同步取按钮只会取到空。 */
          await window.openWfPreflight('__smoke__');
          const box = document.getElementById('wfBox');
          if (!box) return false;
          const labels = [...box.querySelectorAll('button')].map((b) => b.textContent.trim());
          return labels.includes('关掉') || labels.includes('重试');
        })(),
        /* 桌面动画组三态切换（2026-11-30）：真点一次精灵表按钮，确认事件绑定、
           IPC 到达、且选中态真的高亮（用户反馈的「点了按钮高光不变」）。
           分组位置也要验 —— companionMode 的运行时重排若漏登记，按钮会被搬去
           「其他设置」并在伙伴态隐藏，用户照着「图标动图」往下找就找不到。 */
        animGroup: await (async () => {
          const q = document.getElementById('animQ');
          const sp = document.getElementById('animSprite');
          const pick = document.getElementById('animPack');
          const apiFn = !!(window.orb && typeof window.orb.animGroupSet === 'function');
          if (!sp || !apiFn) return { exists: !!sp, api: apiFn };
          const sub = sp.closest('.cm-submenu');
          const layout = {
            exists: true, api: apiFn,
            packSelect: !!pick,
            noStatusText: !document.getElementById('animGroupMsg')
              && !document.getElementById('charPet'),
            inExpression: !!sp.closest('.cm-slot[data-group="expression"]'),
            /* 「下面」= 同一个子菜单里紧邻其后，不是同一个 slotbox。 */
            nearGif: (() => {
              const gifBox = document.getElementById('gifToggle')?.closest('.slotbox');
              const spBox = sp.closest('.slotbox');
              const slot = sp.closest('.cm-slot');
              if (!gifBox || !spBox || !slot || gifBox.parentElement !== slot || spBox.parentElement !== slot) return false;
              const kids = [...slot.children];
              return kids.indexOf(spBox) === kids.indexOf(gifBox) + 1;
            })(),
            hidden: sp.classList.contains('cm-mode-off') || !!(sub && sub.hidden),
          };
          sp.click();
          await new Promise((r) => setTimeout(r, 250));
          /* 三态互斥：点了精灵表 → 只有它带 .sel，Q 版与下拉都必须去高亮。 */
          layout.selected = sp.classList.contains('sel');
          layout.exclusive = !q.classList.contains('sel') && !(pick && pick.classList.contains('sel'));
          return layout;
        })(),
        /* 桩路由是否真的生效：API 必须指向本地桩，href 里必须带 ?bridge=。
           没有这两项，"请求打到了别的桥"这种假绿就查不出来。 */
        api: String(API || ''),
        href: String(location.href || '').slice(-40),
      };
    })()`);
  } catch (e) { record("probe: " + e.message); }
  console.log("DOM_PROBE=" + JSON.stringify(probe));
  console.log("ELECTRON_FATAL=" + JSON.stringify(fatal));
  console.log("STUB_HITS=" + hits);
  console.log("STUB_DRAIN_HITS=" + drainHits);
  console.log("STUB_ANIM_SET=" + animSetCalls);
  const good = !fatal.length && probe.btn && probe.bound
    && probe.tiers === 3 && probe.tierNames === "安静/标准/及时"
    && probe.mode === false && !(probe.panes || "").split(",").includes("team")
    && !(probe.panes || "").split(",").includes("run")
    && probe.tkPainted === true && probe.tkCards === 2 && probe.tkExpanded === true
    && probe.tkDetail === 1 && probe.tkInputs === 0 && probe.tkCtlBtns === 0
    && probe.tkErr === "" && probe.tkOldGone === true
    && probe.reviewToggle === true && probe.reviewToggleWorks === true
    && probe.autoPane === true && probe.autoDrawer === true && probe.autoPaneDom === true
    && probe.autoLayout === true
    && probe.autoCss === true && probe.baseCss === true && probe.govCards === true
    && probe.autoNewFlat === true && probe.artLogCompact === true && probe.artLogRow === true
    && probe.auditPreview === true && probe.plugTabs === true && probe.plugMoreBtn === true
    && probe.autoLists === true && probe.govPlain === true
    && probe.recCompact === true && probe.artLogTogs === true && probe.slotmsgEmpty === true
    && probe.safNoPlugins === true
    && probe.autoStart && probe.autoStart.exists === true
    && probe.autoStart.isSwitch === true && probe.autoStart.defaultOff === true
    && probe.autoStart.hasStateText === true
    && probe.graphEditor === true && probe.preflight === true
    /* 桌面动画组：按钮可见、与图标动图同组、点击真的走到 IPC 且选中态可见。 */
    && probe.animGroup && probe.animGroup.exists === true && probe.animGroup.api === true
    && probe.animGroup.inExpression === true && probe.animGroup.nearGif === true
    && probe.animGroup.hidden === false && probe.animGroup.selected === true
    && probe.animGroup.exclusive === true && probe.animGroup.packSelect === true
    && probe.animGroup.noStatusText === true && animSetCalls >= 1
    && probe.cmpLayout && probe.cmpLayout.ok === true && probe.cmpLayout.css === true
    && probe.cmpSwitch && probe.cmpSwitch.active === true && probe.cmpSwitch.hook === true
    && probe.cmpSwitch.attr === 'on' && probe.cmpSwitch.pressed === 'true'
    && probe.cmpSwitch.lockVisible === true && probe.cmpSwitch.chatRouted === true
    && probe.cmpSwitch.streamed === true
    && probe.cmpNoBubble && probe.cmpNoBubble.assistantAdded === 1
    && probe.cmpNoBubble.companionAdded === 0
    && probe.cmpPersona && probe.cmpPersona.ok === true
    && probe.cmpPersona.statusPersona === 'tsundere'
    && probe.cmpLife && probe.cmpLife.ok === true && probe.cmpLife.greeted === true
    && probe.cmpTts && probe.cmpTts.hookable === true
    && probe.cmpTts.modeGate === true && probe.cmpTts.forceMuted === true
    && probe.cmpTts.markerLeaked === false
    && probe.cmpPartition && probe.cmpPartition.ok === true
    && probe.cmpPartition.aiLinesHiddenInCompanion === true
    && probe.cmpPartition.voiceBoxMoved === true
    && probe.cmpPartition.voiceSharedInCompanion === true
    && probe.tasteCheck && probe.tasteCheck.assistant === true
    && probe.tasteCheck.companion === true && probe.tasteCheck.themeFollows === true
    && probe.cmpNew && probe.cmpNew.ok === true
    && chatBodies.length >= 1 && chatBodies[chatBodies.length - 1].persona === 'tsundere'
    && !Object.prototype.hasOwnProperty.call(chatBodies[chatBodies.length - 1], 'spec')
    && !Object.prototype.hasOwnProperty.call(chatBodies[chatBodies.length - 1], 'system')
    /* hits 是"自证式绿灯"的解毒剂：至少要有几次请求落到桩上，才说明
       ?bridge= 真的生效、被测的就是本桩而不是恰好跑着的真实控制台。 */
    && hits >= 3
    /* 裁掉数字生命总览后，主动开口领取必须仍真的发生（不是只留个空函数）。 */
    && drainHits >= 2;
  console.log(good ? "PANEL_RUNTIME_OK" : "PANEL_RUNTIME_FAIL");
  try { stub.close(); } catch { /* 忽略 */ }
  dropTempPanel();
  app.exit(good ? 0 : 1);
});
setTimeout(() => { console.log("PANEL_RUNTIME_TIMEOUT"); dropTempPanel(); app.exit(2); }, 20000);
