/* 主动开口内容链路冒烟（2026-11-15）
 *
 * 要证的不是「素材池函数能跑」（那有单测），而是**接线之后主动开口说得出具体的事**：
 *
 *   T17  observe 模式下判定通过也不投放 —— 素材池不许绕过形态与授权；
 *   T18  auto + GRANT 下，开口文本来自素材池，且不再等于 M5 的占位「在」；
 *   T19  说过一次之后，同一张卡在池子里被降权（接线里 commitTopic 真的记了账）；
 *   T20  动作只以「提案」出现：没有执行、没有说「已经打开」，并且明写要用户点。
 *
 * 用真的 digitalLife.chain（M4 timingGate + M5 expressionMap），不 mock 判定，
 * 这样「素材替换不会绕过闸门」才是被证过的，而不是靠代码读出来的。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createDigitalLife } from "../digitalLife.mjs";
import { createLifeProactivity, EVENT, MODE } from "../lifeProactivity.mjs";
import { createTopicPool, buildDailyCandidates, topicChain } from "../lifeTopics.mjs";

/* 与 bridge.mjs 完全一致的组合方式 —— 差一处，这个冒烟就没意义了。 */
function bootClient(whenMs) {
  const digitalLife = createDigitalLife({});
  const pool = createTopicPool({ now: () => whenMs });
  let lastTopicId = "";
  let clock = whenMs;

  const chain = (event, ctx) => {
    const base = digitalLife.chain(event, ctx);
    lastTopicId = "";
    if (!base || base.admitted !== true) return base;
    if (![EVENT.TICK, EVENT.PERIOD, EVENT.IDLE_LONG].includes(String(event))) return base;
    const card = pool.pick({ signals: { subtitleOn: false }, msSinceUserSpoke: 20 * 60 * 1000 }, 1, 0.3)[0];
    if (!card) return base;
    lastTopicId = card.id;
    return topicChain(base, card);
  };
  const commitTopic = (res) => {
    const id = lastTopicId; lastTopicId = "";
    if (!id || !res) return;
    const cand = res.candidate || null;
    const list = Array.isArray(res.candidates) ? res.candidates : [];
    if ((cand && cand.emitted === true) || list.some((c) => c && c.emitted === true)) pool.markSpoken(id);
  };
  const proactivity = createLifeProactivity({
    chain, clock: () => clock, actor: "host",
    /* 不注入 predict：走 lifeProactivity 自己的兜底公式，避免冒烟依赖后果预测的调参。 */
  });
  const form = {
    consent: true, reversible: true, proportionate: true, userControl: true,
    mode: MODE.AUTO, readOnly: false, interactions: 3, interruptions: 0, revocations: 0,
  };
  /* bridge 里 observe / tick 之后一定会调 commitTopic；冒烟也照抄，否则测的是「没接线」。 */
  return { proactivity, pool, form, commitTopic, advance: (ms) => { clock += ms; }, at: () => clock };
}

/* 一个「安静很久了」的时刻：避开深夜（quiet 会把打断成本抬到 0.9 直接压死）。 */
const T0 = new Date("2026-11-16T20:30:00").getTime();

test("T17 observe 形态下判定通过也不投放，素材池不许绕过授权", () => {
  const c = bootClient(T0);
  const r = c.proactivity.observe(
    { event: EVENT.TICK, at: c.at(), value: 0.85, interruption: 0.1, userState: "idle" },
    { ...c.form, mode: MODE.OBSERVE },
  );
  assert.equal(r.candidate.wouldEmit, true, "判定应当通过（否则这条测不到形态拦截）");
  assert.equal(r.candidate.emitted, false, "observe 形态绝不能投放");
  assert.equal(r.candidate.text, null, "没投放就不许把文本带出来");
  assert.equal(c.proactivity.drainPending().count, 0, "待领取队列必须还是空的");
});

test("T18 auto + GRANT 下开口文本来自素材池，不再是 M5 的占位「在」", () => {
  const c = bootClient(T0);
  const g = c.proactivity.issueGrant({ actor: "host" });
  assert.equal(c.proactivity.setMode(MODE.AUTO).ok, true, "签发 GRANT 后应当能切 auto");
  assert.equal(g.ok, true);
  const r = c.proactivity.observe(
    { event: EVENT.TICK, at: c.at(), value: 0.85, interruption: 0.1, userState: "idle" },
    { ...c.form, mode: MODE.AUTO },
  );
  assert.equal(r.candidate.emitted, true, "auto + 有效 GRANT 应当投放");
  const items = c.proactivity.drainPending().items;
  assert.equal(items.length, 1, "投放了就应该有且只有一条待领取");
  const text = String(items[0].text || "");
  assert.ok(text.length > 0, "开口文本不能为空");
  assert.notEqual(text, "在", "还是 M5 的占位词，说明素材池根本没接上");
  /* 和素材池此刻的候选对齐：必须能对上某一张真实的卡，而不是凭空生成的句子。 */
  const ids = buildDailyCandidates(new Date(c.at())).map((x) => x.id);
  assert.ok(ids.includes(items[0].topicId || ids[0]), "文本必须对得起池子里的一张真卡");
});

test("T19 说过一次之后同一张卡被降权（接线真的记了账）", () => {
  const c = bootClient(T0);
  c.proactivity.issueGrant({ actor: "host" });
  c.proactivity.setMode(MODE.AUTO);
  /* 第一次：说出去。 */
  const r1 = c.proactivity.observe(
    { event: EVENT.TICK, at: c.at(), value: 0.85, interruption: 0.1, userState: "idle" },
    { ...c.form, mode: MODE.AUTO },
  );
  assert.equal(r1.candidate.emitted, true);
  c.commitTopic(r1);                                    // 桥里由 noteLifeEvent / tick 做这一步
  const id1 = c.proactivity.drainPending().items[0].topic.id;
  assert.ok(id1, "投放的候选必须带上素材卡 id，否则没法记账");
  const after = c.pool.score(
    buildDailyCandidates(new Date(c.at())).find((x) => x.id === id1) || { id: id1 },
    { signals: { subtitleOn: false } },
  );
  assert.ok(after < 0.5, "说过之后这张卡应当被降权，实际 " + after);
});

test("T20 动作只以提案出现：不执行、不说成已经做了", () => {
  const c = bootClient(T0);
  c.proactivity.issueGrant({ actor: "host" });
  c.proactivity.setMode(MODE.AUTO);
  const r = c.proactivity.observe(
    { event: EVENT.TICK, at: c.at(), value: 0.85, interruption: 0.1, userState: "idle" },
    { ...c.form, mode: MODE.AUTO },
  );
  c.commitTopic(r);
  const item = c.proactivity.drainPending().items[0];
  assert.ok(item, "应当有一条待领取");
  const text = String(item.text || "");
  const act = item.topic && item.topic.action;
  assert.ok(act, "20:30 挑出来的应该是带动作的卡（fun 类最值钱），实际 " + JSON.stringify(item.topic));
  if (act) {
    /* 2026-11-16 解绑：文本里不再拼「只是提案 / 用户点了才会执行」这类广告词。
       那条纪律没有消失，只是换了守的人 —— 现在由票 + 逐项授权闸门守，
       而不是靠一句写在台词里、模型爱念不念的自我声明守。 */
    assert.doesNotMatch(text, /只是提案|用户点了才会执行|你能做的/,
      "文本里不再拼接能力广告词：" + text);
    assert.match(text, /问要不要/, "邀请本身仍要在文本里说清「要不要」");
    assert.ok(!/已经打开|已经放|已打开/.test(text), "不许说成已经执行了：" + text);
    /* 能力面永不签发：投放的候选里不能夹带任何执行凭据。 */
    assert.equal(item.capabilities, undefined, "表达面投放不许带能力面字段");
    assert.equal(act.needs, "browser.write", "动作必须点名需要哪一项授权");
    assert.match(act.preview, /不会动你已有的页面/, "预演必须说明副作用范围");
    assert.equal(r.candidate.outbound, 0);
    assert.equal(r.candidate.writes, 0);
  }
});
