/* 话题素材池契约（2026-11-15）
 *
 * 两条用户要求同时锁在这个文件里，而且是有张力的：
 *   ① 「素材池要涵盖一个正常人的日常生活」 —— 覆盖度不能只有娱乐；
 *   ② 「素材池要求不脱离控制台的实际能力范畴」 —— 不许假装有传感器。
 *
 * ② 是硬约束，实现方式是给每条卡声明 `basis`（凭什么说这句话）。测试做四件事：
 *   · 覆盖度：一天里主要时段都拿得到卡，且分类够多；
 *   · 依据合法：basis 必须在白名单里；越界内容（天气/快递/堵车…）只准两种形态出现
 *     —— 「纯提问」或 「承认不知道 + 带可执行动作」；
 *   · 裁判：过期 / 重复 / 被拒绝的话题必须被压下去；
 *   · 动作：必须写清要什么授权、会发生什么，且永不自动执行。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDailyCandidates, createTopicPool, listTemplates, CATEGORY, BASIS, SITE,
} from "../lifeTopics.mjs";

const at = (iso) => new Date(iso);

/* ── 越界内容：控制台真不知道的事 ──
 * 这些词只能出现在「提问」或「我能帮你查」里，不能出现在断言里。 */
const OUT_OF_SCOPE = /快递|堵车|堵不堵|下雨|坐太久|坐太久了|眼睛酸|酸不酸|衣服堆|桌面乱|穿够|空调|附近有没有|多久没给家里打电话/;
/* 问句标记：有它才说明这张卡是在问，不是在报事实 */
const ASKING = /问|要不要|想不想|是不是|有没有|多久|哪|什么|吗/;

test("T1 早晨 / 下午 / 深夜都有卡，且分类不止一类", () => {
  const morning = buildDailyCandidates(at("2026-11-16T07:30:00"));
  const afternoon = buildDailyCandidates(at("2026-11-16T15:00:00"));
  const night = buildDailyCandidates(at("2026-11-16T23:40:00"));
  for (const [name, list] of [["早", morning], ["下午", afternoon], ["夜", night]]) {
    assert.ok(list.length >= 3, name + " 段只出了 " + list.length + " 张卡，太少");
  }
  const cats = new Set([...morning, ...afternoon, ...night].map((c) => c.cat));
  assert.ok(cats.size >= 5, "分类太窄，只有 " + [...cats].join(","));
});

test("T2 覆盖日常：除记忆类外，每一类都能在一天内出现", () => {
  const all = new Set();
  for (let h = 0; h < 24; h++) {
    for (const c of buildDailyCandidates(new Date(Date.UTC(2026, 11, 16, h)))) all.add(c.cat);
  }
  for (const cat of Object.values(CATEGORY)) {
    if (cat === CATEGORY.MEMORY) continue;   // 记忆类靠外部注入，模板里本来就没有
    assert.ok(all.has(cat), "一整天都没出过 " + cat + " 类的卡");
  }
});

test("T3 周末专属卡只在周末出现", () => {
  const sun = at("2026-11-15T10:00:00");
  const mon = at("2026-11-16T10:00:00");
  assert.equal(sun.getDay(), 0);
  assert.equal(mon.getDay(), 1);
  assert.ok(buildDailyCandidates(sun).some((c) => c.id === "rhythm-weekend"));
  assert.ok(!buildDailyCandidates(mon).some((c) => c.id === "rhythm-weekend"));
});

/* ══════ 以下三条是「不脱离能力范畴」的机器校验 ══════ */

test("T12 每条卡都必须声明合法的感知依据", () => {
  const ok = new Set(Object.values(BASIS));
  for (const t of listTemplates()) {
    assert.ok(ok.has(t.basis), t.id + " 的 basis 不在白名单里：" + t.basis);
  }
});

test("T13 不知道的事只准以「提问」或「我能帮你查」出现，不准当成事实断言", () => {
  for (const t of listTemplates()) {
    if (!OUT_OF_SCOPE.test(t.text)) continue;
    const asAsk = t.basis === BASIS.NONE && ASKING.test(t.text);
    const asLookup = t.basis === BASIS.CAPABILITY && !!t.act;
    assert.ok(
      asAsk || asLookup,
      t.id + " 假装知道控制台拿不到的事，既不是提问也不是可查动作：" + t.text,
    );
    /* 更狠一条：凡是提到越界内容的卡，绝不能声称依据是时钟/任务/记忆/自身状态 */
    assert.ok(
      [BASIS.NONE, BASIS.CAPABILITY].includes(t.basis),
      t.id + " 用 " + t.basis + " 当依据去谈它看不到的事",
    );
  }
});

test("T14 声称「我能做」的卡必须真带动作；带动作的卡必须声称 capability", () => {
  for (const t of listTemplates()) {
    if (t.basis === BASIS.CAPABILITY) {
      assert.ok(t.act, t.id + " 说依据是自身能力，却没给出任何可执行动作");
    }
    if (t.act) {
      assert.equal(t.basis, BASIS.CAPABILITY, t.id + " 带动作却不是 capability 依据");
    }
  }
});

test("T15 纯提问的卡必须真的在问（不能是伪装成问句的断言）", () => {
  for (const t of listTemplates()) {
    if (t.basis !== BASIS.NONE) continue;
    assert.ok(ASKING.test(t.text), t.id + " 声明无依据，但正文不像在问：" + t.text);
  }
});

test("T16 依赖真实状态的卡，信号不成立时不许出现（字幕没开就别提字幕）", () => {
  const when = at("2026-11-16T10:00:00");
  const off = buildDailyCandidates(when, { signals: {} });
  const on = buildDailyCandidates(when, { signals: { subtitleOn: true } });
  assert.ok(!off.some((c) => c.id === "self-subtitle-on"), "字幕没开却出了一张『字幕开着』的卡");
  assert.ok(on.some((c) => c.id === "self-subtitle-on"), "字幕开着却没出这张卡");
});

test("T4 动作卡必须写清「要什么授权」和「会发生什么」，URL 可点", () => {
  const list = buildDailyCandidates(at("2026-11-16T20:30:00"));
  const act = list.filter((c) => c.action);
  assert.ok(act.length >= 1, "晚上连一张带动作的卡都没有");
  for (const c of act) {
    assert.equal(c.action.kind, "browser.open");
    assert.equal(c.action.needs, "browser.write", "动作必须点名需要哪一项授权");
    assert.ok(c.action.preview && c.action.preview.length > 8, "没有预演说明，用户不知道点下去会发生什么");
    assert.match(c.action.url, /^https:\/\//);
    assert.ok(c.action.label, "动作要有按钮文案");
  }
});

test("T5 池子：说过的卡分数下降，说过两次后 3 天内直接为 0", () => {
  const t = at("2026-11-16T20:30:00").getTime();
  const pool = createTopicPool({ now: () => t });
  const card = buildDailyCandidates(new Date(t)).find((c) => c.id === "fun-video");
  assert.ok(card, "20:30 都出不来 fun-video，模板时间窗坏了");
  const s0 = pool.score(card, {});
  pool.markSpoken(card.id);
  const s1 = pool.score(card, {});
  assert.ok(s1 < s0, "说过之后分数应该降：" + s0 + " → " + s1);
  pool.markSpoken(card.id);
  assert.equal(pool.score(card, {}), 0, "同一话题说两次还让它说，就是骚扰");
});

test("T6 池子：用户拒绝过的话题，3 天内不再出现", () => {
  let t = at("2026-11-16T20:30:00").getTime();
  const pool = createTopicPool({ now: () => t });
  /* 每次都用「当下这一刻」重新出卡：拒绝记录是按 id 记的，跟卡实例无关。
     拿四天前的旧卡对象去打分只会撞过期，测不到冷静期。 */
  const again = () => buildDailyCandidates(new Date(t)).find((c) => c.id === "chore-tidy");
  assert.ok(again(), "20:30 出不来 chore-tidy");
  pool.markSpoken("chore-tidy", { rejected: true });
  assert.equal(pool.score(again(), {}), 0, "明确被拒还提，是最招人烦的一种");
  t += 4 * 24 * 60 * 60 * 1000;         // 三天之后
  const later = again();
  assert.ok(later, "四天后同一个时段应该还能出这张卡");
  assert.ok(pool.score(later, {}) > 0, "过了冷静期应该还能再提一次");
});

test("T7 池子：过期的卡不打分（隔夜的作息别提）", () => {
  let t = at("2026-11-16T08:00:00").getTime();
  const pool = createTopicPool({ now: () => t });
  const card = buildDailyCandidates(new Date(t)).find((c) => c.cat === CATEGORY.RHYTHM);
  assert.ok(card);
  t = card.expiresAt + 1000;
  assert.equal(pool.score(card, {}), 0);
});

test("T8 pick：同类只留一张，且按分数排序", () => {
  const t = at("2026-11-16T20:30:00").getTime();
  const pool = createTopicPool({ now: () => t });
  const got = pool.pick({}, 5);
  assert.ok(got.length >= 2, "一张都挑不出来");
  const cats = got.map((c) => c.cat);
  assert.equal(new Set(cats).size, cats.length, "同一类出现了多张：" + cats.join(","));
  for (let i = 1; i < got.length; i++) assert.ok(got[i - 1].score >= got[i].score, "没按分数排序");
});

test("T9 用户刚说完话时，分数会被打扰成本压低", () => {
  const t = at("2026-11-16T20:30:00").getTime();
  const pool = createTopicPool({ now: () => t });
  const card = buildDailyCandidates(new Date(t)).find((c) => c.id === "fun-music");
  assert.ok(card);
  const fresh = pool.score(card, { msSinceUserSpoke: 10 * 60 * 1000 });
  const justNow = pool.score(card, { msSinceUserSpoke: 5000 });
  assert.ok(justNow < fresh, "刚被打断就抢话，分数必须更低");
});

test("T10 记忆标签命中会加分（PaRT 的个性化，这里用标签而不是向量）", () => {
  const t = at("2026-11-16T20:30:00").getTime();
  const pool = createTopicPool({ now: () => t });
  const card = buildDailyCandidates(new Date(t)).find((c) => c.tags.includes("看视频"));
  assert.ok(card);
  const none = pool.score(card, { tags: [] });
  const hit = pool.score(card, { tags: ["看视频"] });
  assert.ok(hit > none, "命中用户兴趣的话题应该更值得说");
});

test("T11 站点是拼出来的，不是写死的链接（避免素材池里塞过期 URL）", () => {
  for (const [k, s] of Object.entries(SITE)) {
    assert.match(s.url("测试 词"), /^https:\/\//, k + " 站点 URL 不是 https");
    assert.ok(s.url("测试 词").includes(encodeURIComponent("测试 词")), k + " 没把检索词带进 URL");
  }
});
