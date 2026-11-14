/* 会话内情绪 / 遗忘曲线 / 用户心情 / 疲劳 / 修复 / 收益分配 —— 回归锁
 *
 * 这批是 2026-11-13 用户明确要求补的六块，全部是确定性纯逻辑：
 * 零模型、零外发、不存原话。测试要点是「边界与不变量」，不是数值好看。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { createAffectState, DIMS } from "../affectState.mjs";
import { createAffectSessions, normalizeSessionId } from "../affectSessions.mjs";
import {
  TIERS, tierFor, stabilityOf, retention, powerRetention, retentionOf, evictable, score, trimRanked,
} from "../memoryDecay.mjs";
import { analyze as analyzeMood, eventsFrom, feedbackHint } from "../userMood.mjs";
import { assess as assessFatigue, energyDrag, isRestPeriod } from "../fatigue.mjs";
import { createRepairLoop, classify, plan, INCIDENT, ACTION } from "../repairLoop.mjs";
import { createCreditLedger, CHANNEL, OUTCOME } from "../creditLedger.mjs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");

/* ---------------- 会话内情绪 ---------------- */

test("AS-1 会话快照只带数值与事件 id，不带原文；恢复后按时间衰减", () => {
  let t = 1_000_000;
  const a = createAffectState({ clock: () => t });
  a.apply({ event: "user.praise", at: t });
  const snap = a.exportState();
  assert.equal(snap.v, 1);
  assert.equal(snap.storedText, false);
  for (const d of DIMS) assert.equal(typeof snap.dims[d], "number");
  assert.ok(snap.journal.length >= 1);
  assert.match(snap.journal[0].event, /^user\./);
  assert.ok(!JSON.stringify(snap).includes("开心"), "快照里不能出现任何原话");

  const b = createAffectState({ clock: () => t + 12 * 3600 * 1000 });
  const r = b.importState(snap);
  assert.equal(r.ok, true);
  assert.equal(r.idleMs, 12 * 3600 * 1000);
  /* 12 小时无人搭理：warmth 该往基线回落，但不能掉到基线以下。 */
  const warm = b.current().warmth;
  assert.ok(warm > 0.4 && warm < 0.6, "久离后应回落到基线附近，实际 " + warm);
  assert.equal(b.verify().ok, true, "尾部链在恢复后仍需自洽");
});

test("AS-2 坏快照 fail-closed，不清空现有状态", () => {
  const a = createAffectState({ clock: () => 1 });
  a.apply({ event: "user.praise", at: 1 });
  const before = JSON.stringify(a.current());
  assert.equal(a.importState({ v: 2, dims: {} }).ok, false);
  assert.equal(a.importState(null).ok, false);
  assert.equal(JSON.stringify(a.current()), before);
});

test("AS-3 按会话存取：切会话互不串味，删除即不再有", () => {
  let box = null;
  const store = createAffectSessions({
    now: () => 5_000_000,
    read: () => box,
    write: (o) => { box = JSON.parse(JSON.stringify(o)); return true; },
  });
  const st = createAffectState({ clock: () => 5_000_000 });
  st.apply({ event: "user.praise" });
  const s1 = st.exportState();
  assert.equal(store.save("conv-a", s1).ok, true);
  st.apply({ event: "submit" });           // 未知事件：状态不变
  assert.equal(store.load("conv-a").found, true);
  assert.equal(store.load("conv-b").found, false);

  const st2 = createAffectState({ clock: () => 5_000_000 });
  assert.equal(store.restore("conv-b", st2).restored, false);
  assert.equal(store.restore("conv-a", st2).restored, true);

  assert.equal(store.drop("conv-a").removed, true);
  assert.equal(store.load("conv-a").found, false);
});

test("AS-4 会话 id 白名单；超上限按最久未用淘汰", () => {
  assert.equal(normalizeSessionId("ok-1"), "ok-1");
  assert.equal(normalizeSessionId("../etc/passwd"), "");
  assert.equal(normalizeSessionId(""), "");
  assert.equal(normalizeSessionId("x".repeat(80)), "");

  let box = null, clock = 1;
  const store = createAffectSessions({
    now: () => clock, maxSessions: 2,
    read: () => box, write: (o) => { box = JSON.parse(JSON.stringify(o)); return true; },
  });
  const st = createAffectState({ clock: () => clock });
  for (const id of ["a", "b", "c"]) {
    clock += 10;
    st.apply({ event: "user.praise" });
    store.save(id, st.exportState());
  }
  const ids = store.list().map((x) => x.sessionId);
  assert.deepEqual(ids.sort(), ["b", "c"], "a 最久未用，应被淘汰");
});

/* ---------------- 艾宾浩斯遗忘曲线 ---------------- */

test("MD-1 保持率随年龄衰减；召回强化把稳定度推长", () => {
  const h = 3600 * 1000;
  assert.ok(retention({ ageMs: 0, stabilityMs: 10 * h }) > 0.99);
  assert.ok(retention({ ageMs: 10 * h, stabilityMs: 10 * h }) < 0.37);
  assert.ok(retention({ ageMs: h, stabilityMs: 0 }) === 0);
  assert.equal(retention({ ageMs: h, stabilityMs: Infinity }), 1);

  const s0 = 10 * h;
  const s3 = stabilityOf(s0, 3);
  assert.ok(s3 > s0, "被召回过的条目稳定度必须上升");
  assert.ok(stabilityOf(s0, 10) > s3, "召回越多越牢（单调）");
  const r3 = retentionOf({ at: 0, now: 10 * h, hits: 3, kind: "episodic" });
  const r0 = retentionOf({ at: 0, now: 10 * h, hits: 0, kind: "episodic" });
  assert.ok(r3.r > r0.r, "同样年龄，被用过的那条记得更牢");
});

test("MD-2 分档：身份类不衰减，短期类掉得快；幂律用于长跨度", () => {
  assert.equal(tierFor("soul").name, "immutable");
  assert.equal(retentionOf({ at: 0, now: 365 * 24 * 3600 * 1000, kind: "fact" }).r, 1);
  const work = retentionOf({ at: 0, now: 24 * 3600 * 1000, kind: "working" });
  const epis = retentionOf({ at: 0, now: 24 * 3600 * 1000, kind: "episodic" });
  assert.ok(work.r < epis.r, "working 比 episodic 掉得快");
  assert.ok(powerRetention({ ageMs: 100, halfLifeMs: 100, beta: 1 }) > 0.49
    && powerRetention({ ageMs: 100, halfLifeMs: 100, beta: 1 }) < 0.51);
  assert.equal(TIERS.immutable.evictAt, 0);
});

test("MD-3 淘汰与预算裁剪：只给数量与原因，内容不出模块", () => {
  assert.equal(evictable({ r: 0.9, hits: 0, kind: "episodic" }), false);
  assert.equal(evictable({ r: 0.05, hits: 0, kind: "episodic" }), true);
  assert.equal(evictable({ r: 0.05, hits: 2, kind: "episodic" }), false, "用过的不淘汰");
  assert.equal(evictable({ r: 0.001, hits: 0, kind: "pinned" }), false, "身份记忆永不淘汰");

  const rows = [
    { id: "a", score: 0.9, r: 0.9, hits: 1, kind: "episodic" },
    { id: "b", score: 0.8, r: 0.05, hits: 0, kind: "working" },
    { id: "c", score: 0.1, r: 0.9, hits: 1, kind: "episodic" },
  ];
  const t = trimRanked(rows, { budget: 2 });
  assert.equal(t.kept.length, 2);
  assert.equal(t.dropped, 1);
  assert.equal(t.reasons[0].reason, "budget");
  assert.equal(t.modelCalls, 0);
  /* 分数只做调制：相关度高的不该被「旧」翻盘。 */
  assert.ok(score({ similarity: 0.9, r: 0.1, kind: "episodic" })
    > score({ similarity: 0.3, r: 1, kind: "episodic" }));
});

test("MD-4 recallIndex 接上遗忘曲线：被召回过的条目保持率更高", () => {
  const src = read("recallIndex.mjs");
  assert.match(src, /retentionOf/, "召回排序必须用保持率");
  assert.match(src, /hits\.set\(r\.doc\.id/, "召回即强化");
  assert.match(src, /curve: 'ebbinghaus\+power'/);
});

/* ---------------- 用户心情 ---------------- */

test("UM-1 判得出难受 / 累 / 生气 / 开心，且不存原文", () => {
  const d = analyzeMood("今天真的撑不住了，好难受，想哭");
  assert.equal(d.label, "distress");
  assert.ok(d.intensity >= 0.6);
  assert.equal(d.needsSupport, true);
  assert.equal(d.storedText, false);
  assert.equal(d.modelCalls, 0);
  assert.ok(d.cues.length > 0);
  assert.ok(!JSON.stringify(d).includes("撑不住"), "cues 里不能回显原话");

  assert.equal(analyzeMood("累死了，昨天又熬夜到三点").label, "tired");
  assert.equal(analyzeMood("这也太离谱了吧，凭什么").label, "angry");
  assert.equal(analyzeMood("搞定了！太好了！").label, "bright");
  assert.equal(analyzeMood("今天天气还行").label, "neutral");
  assert.equal(analyzeMood("").label, "neutral");
});

test("UM-2 否定窗口：'不开心' 不算开心、'不累' 不算累", () => {
  assert.notEqual(analyzeMood("我不开心").label, "bright");
  assert.notEqual(analyzeMood("我不累").label, "tired");
});

test("UM-3 事件派发有门槛；提示只给方向不写台词", () => {
  assert.deepEqual(eventsFrom({ label: "distress", intensity: 0.2 }), []);
  assert.deepEqual(eventsFrom({ label: "distress", intensity: 0.8 }), ["user.distress"]);
  assert.deepEqual(eventsFrom({ label: "tired", intensity: 0.7 }), ["user.tired"]);
  assert.deepEqual(eventsFrom({ label: "bright", intensity: 0.7 }), ["user.bright"]);
  assert.equal(eventsFrom({ label: "neutral", intensity: 0.9 }).length, 0);

  const hint = feedbackHint({ label: "distress", intensity: 0.8 });
  assert.match(hint, /接住|别急着给方案/);
  assert.equal(feedbackHint({ label: "neutral" }), "");
});

/* ---------------- 疲劳 ---------------- */

test("FT-1 精力低 / 久坐 / 深夜都会推高疲劳，到档位才建议休息", () => {
  const fresh = assessFatigue({ energy: 0.9, continuousMs: 0, period: "morning", idleMs: 0 });
  assert.equal(fresh.stage, "fresh");
  assert.equal(fresh.suggestRest, false);

  const tired = assessFatigue({ energy: 0.25, continuousMs: 4 * 3600 * 1000, period: "evening", idleMs: 0 });
  assert.ok(["tired", "exhausted"].includes(tired.stage));
  assert.equal(tired.suggestRest, true);
  assert.ok(tired.hint.length > 0);
  assert.equal(tired.modelCalls, 0);

  /* 久离 = 休息过：昨天开着的「连续在场」不能一路累加。 */
  const rested = assessFatigue({ energy: 0.9, continuousMs: 10 * 3600 * 1000, period: "morning", idleMs: 60 * 60 * 1000 });
  assert.ok(rested.level < tired.level);
});

test("FT-2 深夜门槛更低；疲劳回写幅度很小且只在累的时候", () => {
  assert.equal(isRestPeriod("deep-night"), true);
  assert.equal(isRestPeriod("day"), false);
  const night = assessFatigue({ energy: 0.5, continuousMs: 100 * 60 * 1000, period: "deep-night", idleMs: 0 });
  const day = assessFatigue({ energy: 0.5, continuousMs: 100 * 60 * 1000, period: "day", idleMs: 0 });
  assert.ok(night.level > day.level);

  assert.deepEqual(energyDrag({ stage: "ok" }), {});
  const drag = energyDrag({ stage: "tired" });
  assert.ok(drag.energy < 0 && drag.energy > -0.1, "回写要小，不能把心境一把拽走");
});

/* ---------------- 冲突与修复 ---------------- */

test("RP-1 分类：工具性失败才道歉；象征性失败不道歉（道歉会反噬）", () => {
  assert.equal(classify({ kind: "task-failed" }).incident, INCIDENT.INSTRUMENTAL);
  assert.equal(classify({ kind: "misunderstood" }).incident, INCIDENT.SYMBOLIC);
  assert.equal(classify({ kind: "revoked" }).incident, INCIDENT.REVOCATION);
  assert.equal(classify({ kind: "silent" }).incident, INCIDENT.SILENCE);

  const inst = plan({ kind: "wrong-answer", whatFailed: "算错了", changed: "重算一遍", nextStep: "给你核对过程", verify: "你确认数字" });
  assert.equal(inst.apology, true);
  assert.equal(inst.action, ACTION.APOLOGIZE);
  assert.equal(inst.receipt.fabricated, false);

  const sym = plan({ kind: "misunderstood" });
  assert.equal(sym.apology, false);
  assert.equal(sym.action, ACTION.RECALIBRATE);
  assert.ok(sym.avoid.includes("连续道歉"));
  assert.equal(sym.mustRespond, true, "沉默是最差解，任何情况都要回应");
  assert.equal(sym.allowDisagree, true, "反谄媚：允许不同意");
});

test("RP-2 修复回执不许编：缺项写「还没确认」", () => {
  const p = plan({ kind: "task-failed" });
  assert.match(p.receipt.whatFailed, /还没确认/);
  assert.match(p.receipt.changed, /还没改/);
  assert.match(p.receipt.verify, /还没验证/);
});

test("RP-3 恢复门：连续干净轮次才解除降档，中途反复要重置", () => {
  let t = 1;
  const loop = createRepairLoop({ now: () => t });
  const r = loop.begin({ kind: "misunderstood", severity: 3 });
  assert.equal(r.downgraded, true);
  assert.equal(loop.view().proactivityScale, 0.5);
  assert.equal(loop.view().cleanTurnsNeeded || loop.view().needed, 3);

  t += 1; assert.equal(loop.cleanTurn().open, true);
  t += 1; loop.setback("又跑偏");           // 又出事：清零
  assert.equal(loop.view().clean, 0);
  t += 1; assert.equal(loop.cleanTurn().open, true);
  t += 1; assert.equal(loop.cleanTurn().open, true);
  t += 1;
  const done = loop.cleanTurn();
  assert.equal(done.open, false);
  assert.equal(done.restored, true);
  assert.equal(loop.view().proactivityScale, 1);
  assert.equal(loop.stats().resolved, 1);
});

/* ---------------- 收益分配 ---------------- */

test("CR-1 领受才给正收益；沉默是轻负收益，不是 0", () => {
  let t = 0;
  const led = createCreditLedger({ now: () => t, pendingMs: 1000 });
  led.offer({ turnId: "t1", channel: CHANNEL.PROACTIVE, items: [{ id: "m1", kind: "episodic" }] });
  t = 10_000;
  const s = led.settle({ turnId: "t1", outcome: OUTCOME.IGNORED });
  assert.ok(s.credit < 0, "主动开口没人理应当是负收益");
  const v = led.view();
  assert.ok(v.worst[0].credit < 0);

  led.offer({ turnId: "t2", channel: CHANNEL.PROACTIVE, items: [{ id: "m2", kind: "episodic" }] });
  t = 20_000;
  const a = led.settle({ turnId: "t2", outcome: OUTCOME.ADOPTED });
  assert.ok(a.credit > 1, "采纳要给明显正收益");
});

test("CR-2 边际贡献按条目等分：条目越多单条分得越少（不让最后一句独吞）", () => {
  const led = createCreditLedger({ now: () => 1, pendingMs: 1e9 });
  led.offer({ turnId: "solo", channel: CHANNEL.REPLY, items: [{ id: "x1", kind: "fact" }] });
  led.offer({ turnId: "many", channel: CHANNEL.REPLY, items: [
    { id: "y1", kind: "fact" }, { id: "y2", kind: "fact" }, { id: "y3", kind: "fact" }, { id: "y4", kind: "fact" },
  ] });
  const s1 = led.settle({ turnId: "solo", outcome: OUTCOME.ADOPTED, latencyMs: 5000 });
  const s2 = led.settle({ turnId: "many", outcome: OUTCOME.ADOPTED, latencyMs: 5000 });
  assert.equal(s1.shared, s2.credit, "总收益一致（同一延迟同一通道）");
  assert.ok(s2.shared < s1.shared / 3, "四条分摊后单条应显著变小");
  assert.equal(led.view().modelCalls, 0);
});

test("CR-3 没有要约就不能结算；超时自动按沉默结掉，账不悬着", () => {
  let t = 0;
  const led = createCreditLedger({ now: () => t, pendingMs: 1000 });
  assert.equal(led.settle({ turnId: "nope" }).ok, false);
  led.offer({ turnId: "t9", channel: CHANNEL.PROACTIVE, items: [{ id: "m9", kind: "episodic" }] });
  t = 5000;
  led.offer({ turnId: "t10", channel: CHANNEL.PROACTIVE, items: [] });   // 触发 sweep
  assert.equal(led.view().pending.length, 1);
  assert.ok(led.stats().ignored >= 1);
});

/* ---------------- 接线与口径 ---------------- */

test("WB-1 桥里真的接了：会话切换 / 心情事件 / 疲劳提示 / 修复 / 收益账 / 摄像头授权", () => {
  const b = read("bridge.mjs");
  assert.match(b, /useAffectSession\(b && b\.sessionId\)/, "聊天必须带会话 id 切情绪");
  assert.match(b, /analyzeUserMood\(chatText\)/);
  assert.match(b, /assessFatigue\(/);
  assert.match(b, /repairLoop\.begin\(/);
  assert.match(b, /creditLedger\.offer\(/);
  assert.match(b, /"sink:camera\.observe"/);
  assert.match(b, /url\.pathname === "\/api\/companion\/life\/session"/);
  assert.match(b, /url\.pathname === "\/api\/companion\/life\/fatigue"/);
  assert.match(b, /url\.pathname === "\/api\/companion\/life\/credit"/);
  assert.match(b, /url\.pathname === "\/api\/companion\/life\/repair"/);
  assert.match(b, /cameraSeen\.push/, "摄像头只收描述");
  assert.match(b, /storedPixels: false/);
  /* 口径：情绪按会话存，不跨会话全局持久化 */
  assert.match(b, /scope: "per-session", crossSession: false/);
});

test("WB-2 三者共同决定：用户心情并进同一个策略判定，不另开旁路", () => {
  const s = read("companionStrategy.mjs");
  assert.match(s, /const um = o\.userMood/);
  assert.match(s, /userMood: freeze\(/);
  assert.match(s, /会话背景（本会话积累的记忆资料/);
  const b = read("bridge.mjs");
  assert.ok(!/\[用户心情 · 内部\]/.test(b), "不允许出现独立的「用户心情」旁路段");
});

test("WB-3 打包闭包登记：六个新模块必须随包发布", () => {
  const p = read("pack.cjs");
  for (const f of ["affectSessions.mjs", "memoryDecay.mjs", "userMood.mjs",
    "fatigue.mjs", "repairLoop.mjs", "creditLedger.mjs"]) {
    assert.ok(p.includes("'" + f + "'"), f + " 必须进打包闭包");
  }
});

/* ---------------- 七层记忆本体接上遗忘曲线（2026-11-13 用户质疑后的正面答复） ----------------
 * 用户问「当前的 7 维记忆模块采用的不是艾宾浩斯遗忘曲线吗？」
 * 事实是：**原来没有**。只有 recallIndex 那条旁路有，记忆本体只要 active 就永久等权。
 * 这组锁钉住「现在真的有」，而且钉住三条边界：不删、身份不衰减、相关度不被新旧翻盘。 */

const MV_DECAY = import("../memoryView.mjs");
const SR_DECAY = import("../semanticRecall.mjs");

function fakeLib(rows, at) {
  return JSON.stringify({
    version: 2,
    rows,
    tombstones: [],
  });
}

test("MD-5 七层记忆每行都带保持率：身份层恒 1，话题层随时间掉", async () => {
  const { createMemoryView, LEVEL_TIER } = await MV_DECAY;
  const DAY = 24 * 3600 * 1000;
  const now = 100 * DAY;
  const lib = fakeLib({
    soul: [{ id: "s1", content: "我是谁", created_at: now - 400 * DAY, status: "active" }],
    rules: [{ id: "r1", content: "不擅自执行", created_at: now - 400 * DAY, status: "active" }],
    topic: [{ id: "t1", content: "聊过装修", created_at: now - 400 * DAY, status: "active" }],
    topic2: [],
  }, now);
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-mv-"));
  const file = path.join(dir, "memory.json");
  fs.writeFileSync(file, lib, "utf8");
  const mv = createMemoryView({ file, clock: () => now });
  const rows = mv.currentRows();
  const soul = rows.find((r) => r.id === "s1");
  const topic = rows.find((r) => r.id === "t1");
  assert.equal(soul.retention, 1, "身份层不衰减");
  assert.equal(soul.tier, "immutable");
  assert.ok(topic.retention < 0.9, "话题层 400 天后必须明显衰减，实际 " + topic.retention);
  assert.equal(topic.tier, "semantic");
  assert.equal(LEVEL_TIER.fact, "immutable", "已确认事实属于不衰减免死金牌");
});

test("MD-6 召回强化：被复习过的行保持率更高，且曲线不外泄正文", async () => {
  const { createMemoryView } = await MV_DECAY;
  const { createHitStore } = await import("../memoryDecay.mjs");
  const DAY = 24 * 3600 * 1000;
  const now = 100 * DAY;
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-mv2-"));
  const file = path.join(dir, "memory.json");
  fs.writeFileSync(file, JSON.stringify({
    version: 2,
    rows: { topic: [
      { id: "t-old", content: "旧事", created_at: now - 200 * DAY, status: "active" },
      { id: "t-new", content: "新事", created_at: now - 200 * DAY, status: "active" },
    ] },
    tombstones: [],
  }), "utf8");
  const hits = createHitStore({ read: () => null, write: () => true, now: () => now });
  const mv = createMemoryView({ file, clock: () => now, hits });
  const before = mv.currentRows();
  const oldBefore = before.find((r) => r.id === "t-old").retention;
  const newBefore = before.find((r) => r.id === "t-new").retention;
  assert.equal(oldBefore, newBefore, "没复习过之前两条一样老");

  for (let i = 0; i < 12; i += 1) mv.noteHit(["t-old"]);
  const after = mv.currentRows();
  const oldAfter = after.find((r) => r.id === "t-old").retention;
  const newAfter = after.find((r) => r.id === "t-new").retention;
  assert.ok(oldAfter > newAfter, "复习 12 次的那条必须比同年龄没复习的更牢");
  assert.equal(after.find((r) => r.id === "t-old").recalls, 12);
  const snap = mv.snapshot();
  assert.equal(snap.decay.applied, true);
  assert.equal(snap.decay.deletes, 0, "曲线只判不删");
  assert.equal(snap.decay.hitStore.storesText, false, "强化账不存正文");
  /* 账本里不能出现任何记忆原文 */
  assert.ok(!JSON.stringify(snap.decay).includes("旧事"));
});

test("MD-7 语义召回吃进保持率：同等相关度下新的排前面，但相关度不能被翻盘", async () => {
  const { createSemanticRecall } = await SR_DECAY;
  const r = createSemanticRecall();
  const docs = [
    { id: "a", level: "topic", text: "用户喜欢深色主题", title: "", retention: 0.05, tier: "semantic" },
    { id: "b", level: "topic", text: "用户喜欢深色主题", title: "", retention: 1, tier: "semantic" },
    /* c 文字完全命中但很旧；d 只命中一半但很新 —— c 仍该赢 */
    { id: "c", level: "topic", text: "部署密钥放在环境变量里，不要硬编码密钥", title: "", retention: 0.02, tier: "semantic" },
    { id: "d", level: "topic", text: "今天天气", title: "", retention: 1, tier: "semantic" },
  ];
  const out = r.recall("深色主题", docs, { k: 2 });
  const ids = out.injected.map((x) => x.id);
  assert.equal(ids[0], "b", "同文同龄下没衰减的排前面，实际 " + ids.join(","));
  assert.equal(out.decay.applied, true);
  assert.equal(out.decay.floor, 0.62, "下限必须写死：相关度不能被新旧翻盘");
  const out2 = r.recall("密钥", docs, { k: 3 });
  assert.equal(out2.injected[0].id, "c", "相关度高的旧记忆仍要压过无关的新记忆");
  /* retained 是调制系数本身（0.62 + 0.38·r），不是保持率：r=0.02 时应约 0.6276。 */
  assert.ok(out2.injected[0].retained >= 0.62 && out2.injected[0].retained < 0.64,
    "调制项确实落到了下限，实际 " + out2.injected[0].retained);
});

test("MD-8 桥里真的接了：强化账落独立文件、召回后记一次、快照带曲线", () => {
  const b = read("bridge.mjs");
  assert.match(b, /DECAY_HITS_FILE/);
  assert.match(b, /createHitStore\(/);
  assert.match(b, /createMemoryView\(\{ file: path\.join\(DATA_DIR, "memory", "memory\.json"\), hits: decayHits \}\)/);
  assert.match(b, /memoryView\.noteHit\(/, "召回后必须记一次复习");
  assert.match(b, /retention: r\.retention, tier: r\.tier, importance: r\.importance/);
  const mv = read("memoryView.mjs");
  assert.match(mv, /import \{ retentionOf, tierFor, evictable \} from '\.\/memoryDecay\.mjs'/);
  assert.match(mv, /export const LEVEL_TIER/);
});

/* ---------------- 内感受：身体状态作为判断语境（2026-11-13 用户「身体感受也要」） ----------------
 * 前沿口径（interoceptive AI / Nature MI 2026；Damasio 躯体标记）不是「多报几个数字」，
 * 而是让内部状态**改变判断**：绷着时耐心降、发沉时话变少、轻快时愿意多说一句。 */

const IC = import("../interoception.mjs");

test("IC-1 四条身体信号都由数值算出来：轻快与发沉互斥，紧与静互斥", async () => {
  const { feel } = await IC;
  const light = feel({
    dims: { energy: 0.9, arousal: 0.3, calm: 0.9, steadiness: 0.85 },
    fatigue: { level: 0.1 }, continuousMs: 10 * 60 * 1000, idleMs: 30 * 60 * 1000,
  });
  assert.equal(light.stage, 'light');
  assert.ok(light.signals.find((s) => s.id === 'lightness').level > 0.7);
  assert.ok(light.signals.find((s) => s.id === 'heaviness').level < 0.4);

  const worn = feel({
    dims: { energy: 0.12, arousal: 0.5, calm: 0.2, steadiness: 0.2 },
    fatigue: { level: 0.9 }, continuousMs: 6 * 3600 * 1000, idleMs: 0,
  });
  assert.ok(['heavy', 'worn'].includes(worn.stage), '熬夜久坐必须落到发沉或熬着，实际 ' + worn.stage);
  assert.ok(worn.signals.find((s) => s.id === 'eyeStrain').level > 0.6, '坐 6 小时眼睛必须涩');
  assert.ok(worn.biases.proactivity < light.biases.proactivity, '累的时候开口意愿必须低于轻快时');
  assert.equal(worn.mutatesAffect, false, '内感受不改情绪本体');
  assert.equal(worn.modelCalls, 0);
});

test("IC-2 久离算休息过：连续在场时长按离开时间折回去", async () => {
  const { feel } = await IC;
  const base = {
    dims: { energy: 0.55, arousal: 0.4, calm: 0.5, steadiness: 0.5 },
    fatigue: { level: 0.3 }, continuousMs: 5 * 3600 * 1000,
  };
  const noRest = feel({ ...base, idleMs: 0 });
  const rested = feel({ ...base, idleMs: 60 * 60 * 1000 });
  assert.ok(rested.basis.sitPart < noRest.basis.sitPart, '离开一小时必须比没离开「坐得少」');
  assert.ok(rested.signals.find((s) => s.id === 'eyeStrain').level
    < noRest.signals.find((s) => s.id === 'eyeStrain').level, '休息过眼睛不该一样涩');
});

test("IC-3 并进策略同一段：身体感不另开旁路，且不许报告数值", async () => {
  const { chooseStrategy } = await import("../companionStrategy.mjs");
  const { feel } = await IC;
  const body = feel({
    dims: { energy: 0.15, arousal: 0.6, calm: 0.2, steadiness: 0.2 },
    fatigue: { level: 0.9 }, continuousMs: 6 * 3600 * 1000, idleMs: 0,
  });
  const s = chooseStrategy({
    mood: '平稳', fast: { arousal: 0.5, impulse: 0.4 }, period: 'day',
    interoception: body,
  });
  assert.equal(s.interoception.applied, true);
  assert.match(s.block, /我此刻的身体：/);
  assert.match(s.block, /不要在回复里报告身体状况或数值/);
  /* 仍然只有一段策略正文，不能多出一个 [身体感受] 段 */
  assert.ok(!/\[身体感受\]/.test(s.block), '不允许另开「身体感受」独立段');
  /* 情绪平和 + 身体 settled 时不该硬加一句身体描述 */
  const calmBody = feel({ dims: { energy: 0.6, arousal: 0.3, calm: 0.6, steadiness: 0.6 }, fatigue: { level: 0.2 } });
  const s2 = chooseStrategy({ mood: '平稳', fast: {}, period: 'day', interoception: calmBody });
  assert.equal(s2.interoception.applied, false);
});

test("IC-4 桥里真的接了：算一次、进策略、调主动意愿、有只读端点", () => {
  const b = read("bridge.mjs");
  assert.match(b, /import \{ feel as feelBody, proactivityScale as bodyProactivityScale \}/);
  assert.match(b, /function computeBody\(at = Date\.now\(\)\)/);
  assert.match(b, /interoception: lastBody/);
  assert.match(b, /bodyProactivityScale\(lastBody \|\| computeBody\(Date\.now\(\)\)\)/);
  assert.match(b, /"\/api\/companion\/life\/body"/);
  const ic = read("interoception.mjs");
  assert.match(ic, /mutatesAffect: false, storesText: false/);
});
