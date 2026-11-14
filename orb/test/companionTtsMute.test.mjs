/* 发声链契约：伙伴态静默是不变量，「声音」是唯一用户开关（2026-11-14 订正）
 *
 * 这两件事必须分开记，上一轮就是混在一起把闸门一起删了：
 *
 *   ① 出声授权（用户级「要不要出声」）—— 只有 charCfg.tts.enabled，
 *      即「设置 › 声音与字幕 › 声音」。不另开 orb.companionSpeak 二级开关，
 *      伙伴控制面也不再有独立的「出声」授权行。
 *   ② 伙伴态静默（运行时不变量）—— 伙伴形态本来就不发声：对话即主体，只有文字。
 *      它是无条件的，不提供开关；也不靠隐藏 UI 实现，必须落在发声链上
 *      （ttsSpeak / ttsEnqueue / ttsPump / ttsStart + 跃迁时 ttsStop）。
 *
 * 2026-11-14 复发记录：删掉①的时候把②一起删了，用户随后听到
 * 「怎么又在伙伴模式下有语音播报了？」。这个文件同时锁住两件事，防止再错删。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const cm = fs.readFileSync(path.join(ROOT, "desktop", "companionMode.js"), "utf8");

const START = "let lastSpokeText = '';";
const END = "/** 浏览器内置语音（Web Speech）";
const from = html.indexOf(START);
const to = html.indexOf(END);
assert.ok(from > 0, "找不到发声链起始标记 " + START);
assert.ok(to > from, "找不到发声链结束标记 " + END);
const BODY = html.slice(from, to);

const PRELUDE = `
let ttsGen = 0;
let ttsAudio = null;
function voiceStopAll(keep) { if (!keep) ttsAudio = null; }
function charNum(v, lo, hi, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}
`;

function makeEnv(opts) {
  const o = opts || {};
  const state = { autoFinish: true, companion: o.companion === true };
  const log = [];
  const charCfg = { persona: "gentle", tts: { enabled: true, offline: false, gen: true } };
  const fakeWindow = { ORB_VOICEPACK: null, __orbCompanion: { isActive: () => state.companion } };
  const store = o.storedMode || null;
  const localStorage = { getItem: (k) => (k === "orb.companionMode" ? store : null) };
  const ttsBrowserSpeak = (s, o2, gen, onFinish) => {
    log.push("play:" + s);
    if (state.autoFinish && onFinish) onFinish();
    return true;
  };
  const factory = new Function(
    "charCfg", "window", "localStorage", "liveAudio", "setTimeout",
    "ttsOfflineSpeak", "ttsOnlineSpeak", "ttsBrowserSpeak",
    "orbClipFor", "ttsGenOn", "ttsOnlineOn",
    PRELUDE + BODY +
      "\nreturn { speak: ttsSpeak, pump: ttsPump, q: () => ttsQueue, playing: () => ttsPlaying, muted: ttsCompanionMuted };",
  );
  const api = factory(
    charCfg, fakeWindow, localStorage, new Set(), () => 0,
    () => false, () => true, ttsBrowserSpeak,
    () => null, () => true, () => false,
  );
  return { api, state, log, charCfg, fakeWindow };
}

/* ---------- ① 出声只有一道用户开关 ---------- */

test("静态契约：不再有第二道用户级出声开关", () => {
  assert.equal(/localStorage[^\n]*orb\.companionSpeak/.test(html), false,
    "老 key 不该再被读取（注释里提来历可以，读不行）");
  assert.equal(/localStorage[^\n]*orb\.companionSpeak|SPEAK_KEY/.test(cm), false,
    "伙伴控制面不该再维护出声开关");
  assert.equal(/id="cmSpeakRow"/.test(html), false, "出声授权行应已删除");
  assert.equal(/id="cmSpeak"/.test(html), false, "出声按钮应已删除");
  assert.equal(/bind\('cmSpeak'/.test(cm), false, "出声绑定应已删除");

  /* 设置里的「声音」必须还在，且只有一个。 */
  assert.equal((html.match(/id="ttsToggle"/g) || []).length, 1, "「声音」是唯一那一个开关");
});

test("行为：助理态下声音开着就出声、关掉就不出声", () => {
  const { api, log, charCfg } = makeEnv();
  assert.equal(api.speak("任务完成", { prio: 1 }), true);
  assert.deepEqual(log, ["play:任务完成"]);

  charCfg.tts.enabled = false;
  assert.equal(api.speak("再说一句", { prio: 1 }), false);
  assert.deepEqual(log, ["play:任务完成"], "关掉之后不该再打开任何音源");
});

/* ---------- ② 伙伴态静默是不变量 ---------- */

test("静态契约：四道闸都在发声链上，统一问 ttsCompanionMuted()", () => {
  assert.match(html, /function ttsCompanionMuted\(\)/,
    "总闸函数必须存在（删掉它 = 伙伴态又冒声音）");
  for (const sig of ["function ttsSpeak(text, opt)", "function ttsEnqueue(item)",
    "function ttsPump()", "function ttsStart(item)"]) {
    const at = html.indexOf(sig);
    assert.ok(at > 0, sig + " 找不到");
    const head = html.slice(at, at + 700);
    const body = head.slice(0, head.indexOf("\n}"));
    assert.match(body, /ttsCompanionMuted\(\)/,
      sig + " 首段必须查伙伴态静默 —— 少一道，那条路径就能绕过");
  }
  /* 在线合成这条路的真正开声点是 playTtsAudio（「测语音」按钮直调它）。 */
  const pAt = html.indexOf("function playTtsAudio(");
  assert.ok(pAt > 0, "playTtsAudio 找不到");
  assert.match(html.slice(pAt, pAt + 500), /ttsCompanionMuted\(\)/,
    "playTtsAudio 必须也拦（否则「测语音」能绕过闸门）");
});

test("行为：伙伴态不出声，试听也拦（force 不放行）", () => {
  const { api, log } = makeEnv({ companion: true });
  assert.equal(api.muted(), true);
  assert.equal(api.speak("任务完成", { prio: 1 }), false);
  assert.equal(api.speak("试听一句", { prio: 0, force: true }), false,
    "试听不该绕过伙伴态静默");
  assert.deepEqual(log, [], "一条都不该开声");
});

test("行为：切到伙伴态时泵闸清空残留队列", () => {
  const { api, state, log } = makeEnv();
  state.autoFinish = false;                    // 占住发声权，后面的排进队列
  api.speak("正在念的一句", { prio: 1 });
  api.speak("排队的一句", { prio: 1 });
  assert.equal(api.q().length, 1);

  state.companion = true;
  state.autoFinish = true;
  api.pump();
  assert.equal(api.q().length, 0, "伙伴态下残留队列必须清空（否则退回助理态会突然念旧台词）");
  assert.deepEqual(log, ["play:正在念的一句"]);
});

test("行为：钩子缺席时按持久化形态兜底（启动欢迎语早于 __orbCompanion）", () => {
  /* 模拟 companionMode.js 还没跑到末尾：__orbCompanion 未挂 */
  const env = makeEnv({ storedMode: "companion" });
  env.fakeWindow.__orbCompanion = undefined;
  assert.equal(env.api.muted(), true, "钩子缺席时必须读 orb.companionMode 兜底");
  assert.equal(env.api.speak("开场欢迎", { prio: 2 }), false);
  assert.deepEqual(env.log, []);

  /* 存的是助理态就该正常出声 —— 兜底不能变成永久静音。 */
  const env2 = makeEnv({ storedMode: "assistant" });
  env2.fakeWindow.__orbCompanion = undefined;
  assert.equal(env2.api.muted(), false);
  assert.equal(env2.api.speak("开场欢迎", { prio: 2 }), true);
});

test("静态契约：跃迁到伙伴态时掐掉正在响的那一句", () => {
  assert.match(html, /window\.ttsStop = ttsStop/,
    "ttsStop 必须挂到 window 上，companionMode.js 才够得着");
  const paintAt = cm.indexOf("function paint()");
  assert.ok(paintAt > 0, "paint() 找不到");
  assert.match(cm.slice(paintAt, paintAt + 900), /window\.ttsStop/,
    "跃迁处必须调 ttsStop —— 闸门拦不住已经开始的半句");
});

/* ---------- 三个播报音源开关的形态归属 ---------- */

test("静态契约：精简念白 / 离线语音包 / 生成播报 只在助理模式出现", () => {
  /* 这三个管的是「任务播报怎么念」，跟伙伴态的对话发声是两条线。 */
  for (const id of ["ttsLean", "ttsOffline", "ttsGen"]) {
    const at = html.indexOf('id="' + id + '"');
    assert.ok(at > 0, id + " 找不到");
    const fieldAt = html.lastIndexOf('class="field" data-cm-mode="assistant"', at);
    const nextField = html.lastIndexOf('class="field"', at);
    assert.equal(nextField, fieldAt, id + " 所在的行必须标成助理模式专属");
  }
  /* 「声音」两边都要有：它是唯一开关，藏起来等于让人找不到。 */
  const volAt = html.indexOf('id="ttsToggle"');
  const volField = html.lastIndexOf('class="field"', volAt);
  assert.equal(/data-cm-mode/.test(html.slice(volField, volAt)), false,
    "「声音」是双模式共用，不该被标记成某一形态专属");
});
