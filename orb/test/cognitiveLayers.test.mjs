/* 认知层四件（2026-11-13）：G1 叙事自我 / G2 用户模型 / G3 后果预测 / G4 内在动机。
 *
 * 这四层是「像不像生命」里唯一还能靠工程补的部分（其余是范式边界）：
 *   G1 我经历过什么（自传索引）  G2 他是谁、他要什么（用户模型）
 *   G3 说了会怎样、不说会失去什么（后果预测）  G4 我自己想做什么（内在动机）
 *
 * 测试重点不是「功能有没有」，而是四条边界有没有破：
 *   ① 任何自由文本都不得入库；② 推断必须带否证路径；③ 预测必须可手算；
 *   ④ 动机与预测绝不携带权限。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createNarrativeSelf, KIND, DENY as NS_DENY, SHARED_PERSONA } from '../narrativeSelf.mjs';
import { createUserModelView, FORBIDDEN, DEPTH } from '../userModelView.mjs';
import { createConsequenceModel, VERDICT, REASON, PRIOR } from '../consequenceModel.mjs';
import { createIntrinsicMotives, SIGNAL, GOAL_IDS, GOAL } from '../intrinsicMotives.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const MIN = 60 * 1000;

/* ---------------- G1 叙事自我 ---------------- */

test('NS-1 未知 kind / 未知人格 / 非法 ref 一律 fail-closed', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  assert.equal(ns.append('self.hack', 'gentle').ok, false);
  assert.equal(ns.append(KIND.CHAT_TURN, 'nobody').ok, false, '未知人格不得入账');
  assert.equal(ns.append(KIND.CHAT_TURN, 'gentle', { ref: '带空格 和中文' }).ok, false, 'ref 只允许受限标识');
  assert.equal(ns.snapshot().entries, 0, '被拒的条目一条都不该落账');
});

test('NS-2 append-only + sha256 链：改一条 / 删一条都会被抓出来', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  ns.append(KIND.SESSION_OPEN, 'gentle');
  ns.append(KIND.CHAT_TURN, 'gentle');
  ns.append(KIND.PROACTIVE_TAKEN, SHARED_PERSONA);
  assert.equal(ns.verify().ok, true);
  assert.equal(ns.verify().checked, 3);
  /* 没有任何删除 / 改写接口：导出的对象里不许出现 remove / delete / update。 */
  const api = Object.keys(ns);
  for (const k of ['remove', 'delete', 'update', 'drop', 'edit', 'clear']) {
    assert.ok(!api.includes(k), '自传不得暴露 ' + k);
  }
});

test('NS-3 自由文本字段一律忽略并计数，台账里一个字都不存', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  ns.append(KIND.CHAT_TURN, 'gentle', { text: '他说他今天很累，还提了公司名字', content: 'x', at: 1000 });
  const snap = ns.snapshot();
  assert.equal(snap.storedText, false);
  assert.equal(snap.narrative, false);
  assert.equal(snap.ignoredFields, 2, 'text / content 两个多余字段要被计数');
  const row = ns.entries()[0];
  assert.deepEqual(Object.keys(row).sort(),
    ['at', 'digest', 'kind', 'outcome', 'persona', 'prev', 'ref', 'seq']);
  assert.ok(!JSON.stringify(row).includes('公司'));
});

test('NS-4 基线从持久记忆派生：跨重启的身份连续性靠它，不靠桥写盘', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  ns.seedFromMemory([
    { level: 'lesson', title: '别催他早睡', factKey: 'l1' },
    { level: 'fact', title: '在做 ORB', factKey: 'f1' },
    { level: 'fact', title: '生活痕迹 #1', factKey: 'life-trace:1' },
    { level: 'fact', title: '生活痕迹 #2', factKey: 'life-trace:2' },
    { level: 'user', title: '喜欢短句', factKey: 'u1' },
  ]);
  const t = ns.tally('gentle');
  assert.equal(t.counts[KIND.CORRECTED], 1, 'lesson 行 = 一次被纠正');
  assert.equal(t.counts[KIND.CHAT_TURN], 2, 'life-trace 行 = 两次真实会话事件');
  const snap = ns.snapshot();
  assert.equal(snap.persistent, false, '桥仍然不写盘');
  assert.equal(snap.baseline.lessons, 1);
  assert.equal(snap.baseline.chatTurns, 2);
});

test('NS-5 接地段：没经历返回空串；有经历只出计数，不出原文', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  assert.equal(ns.blockFor('gentle'), '', '什么都没发生过就不要硬写一段自传');
  ns.append(KIND.SESSION_OPEN, 'gentle');
  ns.append(KIND.CHAT_TURN, 'gentle');
  ns.append(KIND.PROACTIVE_TAKEN, SHARED_PERSONA);
  ns.append(KIND.PROACTIVE_MISSED, SHARED_PERSONA);
  const b = ns.blockFor('gentle', 800);
  assert.match(b, /自传索引/);
  assert.match(b, /一共 1 轮对话/);
  assert.match(b, /他接话 1 次，没回应 1 次/);
  assert.match(b, /不是回忆/, '必须明写这不是回忆');
  assert.match(b, /不要把它们说成回忆/, '必须给出禁止编造的落点');
  /* 换人格即换自传：元气身上不该长出温柔的相处账，但共享事实（他接不接话）要能看到。 */
  assert.equal(ns.blockFor('genki'), '', '另一个身份还没陪过，不该有自传可写');
  ns.append(KIND.CHAT_TURN, 'genki');
  const gb = ns.blockFor('genki', 800);
  assert.match(gb, /一共 1 轮对话/, '元气自己那一轮要算在元气身上');
  assert.match(gb, /他接话 1 次，没回应 1 次/, '主动开口被不被领受是关系级事实，要共享');
  assert.match(ns.blockFor('gentle', 800), /一共 1 轮对话/, '温柔仍然只看到自己那一轮');
  /* off / 未知人格 fail-closed。 */
  assert.equal(ns.blockFor('off'), '');
});

test('NS-6 接受率样本不足时返回 null，不猜', () => {
  const ns = createNarrativeSelf({ clock: () => 1000 });
  assert.equal(ns.acceptanceRate(SHARED_PERSONA).rate, null);
  ns.append(KIND.PROACTIVE_TAKEN, SHARED_PERSONA);
  ns.append(KIND.PROACTIVE_MISSED, SHARED_PERSONA);
  assert.equal(ns.acceptanceRate(SHARED_PERSONA).enough, false, '两次不足以形成接受率');
  ns.append(KIND.PROACTIVE_TAKEN, SHARED_PERSONA);
  const r = ns.acceptanceRate(SHARED_PERSONA);
  assert.equal(r.enough, true);
  assert.equal(r.rate, 0.67);
});

/* ---------------- G2 用户模型 ---------------- */

const rows = [
  { level: 'project', title: 'ORB 控制台', text: '在做桌宠', createdAt: 1, status: 'active' },
  { level: 'user', title: '希望说人话', text: '别用术语', createdAt: 2, status: 'active' },
  { level: 'lesson', title: '别催早睡', text: '他会反感', createdAt: 3, status: 'active' },
];

test('UM-1 只从记忆行派生；没有可说的内容就返回空段', () => {
  const um = createUserModelView();
  assert.equal(um.blockFor(um.project([])), '', '零记忆时不许编一个用户出来');
  const p = um.project(rows);
  assert.deepEqual([...p.busy], ['ORB 控制台']);
  assert.deepEqual([...p.preferences], ['希望说人话']);
  assert.deepEqual([...p.corrections], ['别催早睡']);
  const b = um.blockFor(p);
  assert.match(b, /用户模型/);
  assert.match(b, /ORB 控制台/);
  assert.match(b, /他纠正过你的点：别催早睡/);
});

test('UM-2 推断必须带不确定性与否证路径', () => {
  const um = createUserModelView();
  const b = um.blockFor(um.project(rows));
  assert.match(b, /可能不准/);
  assert.match(b, /这是推断，不是事实/);
  assert.match(b, /以他为准并当场修正/, '必须写清冲突时听谁的');
});

test('UM-3 禁区清单在册且可审计：不推断情绪障碍 / 健康 / 身份属性', () => {
  assert.ok(FORBIDDEN.length >= 5);
  for (const k of ['情绪障碍与心理健康', '身体健康与疾病', '政治与宗教倾向']) {
    assert.ok(FORBIDDEN.includes(k), '禁区里必须有：' + k);
  }
  const um = createUserModelView();
  const s = um.snapshot(um.project(rows));
  assert.equal(s.storedPII, false);
  assert.deepEqual([...s.forbidden], [...FORBIDDEN]);
});

test('UM-4 样本量决定置信度；沟通口径冲突时不站边', () => {
  const um = createUserModelView();
  assert.equal(um.project(rows).confidence, 'low', '3 条只能算 low');
  const many = Array.from({ length: 20 }, () => rows[0]);
  assert.equal(um.project(many).confidence, 'medium');
  const huge = Array.from({ length: 40 }, () => rows[0]);
  assert.equal(um.project(huge).confidence, 'high');
  /* 同时出现「说人话」与「详细展开」→ 不猜，返回 unknown。 */
  const conflict = [
    { level: 'user', title: '说人话', text: '别用术语', createdAt: 1 },
    { level: 'lesson', title: '要详细', text: '把原因展开讲清楚', createdAt: 2 },
  ];
  assert.equal(um.project(conflict).depth, DEPTH.UNKNOWN);
  assert.equal(um.project([]).depth, DEPTH.UNKNOWN);
});

test('UM-5 作息只在样本够且占比过四成时才断言', () => {
  const um = createUserModelView();
  const hour = (h) => { const d = new Date(2026, 0, 1, h); return d.getTime(); };
  /* 只有 3 条 → 样本不足，不给作息结论。 */
  const few = [0, 1, 2].map((i) => ({ level: 'fact', title: 'x' + i, createdAt: hour(10) }));
  assert.equal(um.project(few).rhythm, null);
  /* 10 条全在上午 → 可以断言。 */
  const many = Array.from({ length: 10 }, (_, i) => ({ level: 'fact', title: 'y' + i, createdAt: hour(9) }));
  const r = um.project(many).rhythm;
  assert.ok(r && r.period === 'morning', '上午时段应被识别');
  assert.ok(r.share >= 0.4);
});

/* ---------------- G3 后果预测 ---------------- */

const sense = (awayMin, quiet = false) => ({
  at: 1_000_000, lastActivityAt: 1_000_000 - awayMin * MIN,
  awayMs: awayMin * MIN, period: quiet ? 'night' : 'day', quiet,
});

test('CM-1 刚交互完不开口；久离日间会开口（M4 数值跟着预测走）', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const fresh = cm.forecast({ event: 'time.tick', sense: sense(0), at: 1_000_000 });
  assert.equal(fresh.verdict, VERDICT.HOLD);
  const idle = cm.forecast({ event: 'time.tick', sense: sense(20), at: 1_000_000 });
  assert.equal(idle.verdict, VERDICT.SPEAK);
  /* 折回 M4 的两个输入：score = value − 0.6×interruption 必须越过 0.35 阈值。 */
  assert.ok(idle.value - 0.6 * idle.interruption > 0.35, '久离时分数要过阈值');
  assert.ok(fresh.value - 0.6 * fresh.interruption < 0.35, '刚交互时分数要低于阈值');
});

test('CM-2 专注 / 免打扰 / 深夜一律 hold，且给出对应理由', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const dnd = cm.forecast({ event: 'time.tick', sense: sense(30), userState: 'dnd', at: 1_000_000 });
  assert.equal(dnd.verdict, VERDICT.HOLD);
  assert.equal(dnd.reason, REASON.DND);
  assert.equal(dnd.cost, 1);
  const night = cm.forecast({ event: 'time.tick', sense: sense(30, true), at: 1_000_000 });
  assert.equal(night.verdict, VERDICT.HOLD);
  assert.equal(night.reason, REASON.QUIET);
});

test('CM-3 刚说过话有叠加惩罚，避免连着刷屏', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const before = cm.forecast({ event: 'user.return', sense: sense(0), at: 1_000_000 });
  cm.noteSpoken(1_000_000);
  const after = cm.forecast({ event: 'user.return', sense: sense(0), at: 1_000_000 + 2 * MIN });
  assert.ok(after.cost > before.cost, '2 分钟前刚说过，代价必须更高');
  assert.equal(after.reason, REASON.JUST_SPOKE);
});

test('CM-4 decision-required 直通：不让紧急确认被闲聊额度挤掉', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const d = cm.forecast({ event: 'time.tick', sense: sense(30, true), userState: 'dnd',
    decisionRequired: true, at: 1_000_000 });
  assert.equal(d.verdict, VERDICT.SPEAK);
  assert.equal(d.reason, REASON.DECISION);
  assert.equal(d.lossSilent, 0.7, '不说的损失必须显著高于闲聊');
});

test('CM-5 期望值账可手算复现：regret = gain×accept − cost×(1−accept)', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const f = cm.forecast({ event: 'user.idle-long', sense: sense(12), at: 1_000_000 });
  const manual = f.expectedGain - f.cost * (1 - f.accept);
  assert.ok(Math.abs(manual - f.regretSpeak) < 0.002, '算出来的数必须和公式一致：' + manual + ' vs ' + f.regretSpeak);
  assert.ok(Math.abs(f.expectedGain - PRIOR['user.idle-long'].gain * f.accept) < 0.002);
  assert.equal(f.regretSilent, -f.lossSilent);
  assert.ok(Math.abs(f.regret - (f.regretSpeak - f.regretSilent)) < 0.002);
});

test('CM-6 历史接受率只在样本够时混入，且只占四成', () => {
  const cm = createConsequenceModel({ clock: () => 1_000_000 });
  const noHist = cm.forecast({ event: 'time.tick', sense: sense(20), at: 1_000_000 });
  assert.equal(noHist.confidence, 'prior-only');
  const withHist = cm.forecast({ event: 'time.tick', sense: sense(20), at: 1_000_000,
    history: { enough: true, rate: 1, samples: 9 } });
  assert.equal(withHist.confidence, 'prior+history');
  assert.ok(Math.abs(withHist.accept - (0.6 * 0.35 + 0.4 * 1)) < 0.002, '先验占六成、实测占四成');
  const notEnough = cm.forecast({ event: 'time.tick', sense: sense(20), at: 1_000_000,
    history: { enough: false, rate: 1, samples: 2 } });
  assert.equal(notEnough.confidence, 'prior-only', '样本不足时不许用实测率改先验');
});

test('CM-7 预测不宣称学过、不预测用户情绪', () => {
  const cm = createConsequenceModel();
  const s = cm.snapshot();
  assert.equal(s.learned, false);
  assert.equal(s.trained, false);
  const f = cm.forecast({ event: 'time.tick', sense: sense(20) });
  assert.equal(f.predictsUserEmotion, false);
  assert.equal(f.predictsOutcomeContent, false);
});

/* ---------------- G4 内在动机 ---------------- */

test('IM-1 未知信号 fail-closed，不改任何状态', () => {
  const im = createIntrinsicMotives({ clock: () => 1_000_000 });
  const before = im.drive().needs;
  assert.equal(im.signal('随便编一个').ok, false);
  assert.deepEqual({ ...im.drive().needs }, { ...before });
  assert.equal(im.snapshot().ignored, 1);
});

test('IM-2 交互满足关联需求，久不交互又慢慢涨回来（守恒漂移）', () => {
  let now = 1_000_000;
  const im = createIntrinsicMotives({ clock: () => now });
  const base = im.drive().needs.relatedness;
  im.signal(SIGNAL.INTERACTION);
  assert.ok(im.drive().needs.relatedness < base, '被陪伴之后关联缺口应该下降');
  const afterTalk = im.drive().needs.relatedness;
  /* 空转：需求自己会涨回来 —— 这是「它自己在过日子」的来源（不靠外部事件推）。
     单次漂移按真实流逝时长算、且上限 12 小时，所以要跨几次才看得出累积。 */
  now += 12 * 3600 * 1000;
  const d1 = im.drive().needs.relatedness;
  assert.ok(d1 > afterTalk, '12 小时没人理，关联缺口要开始涨');
  for (let i = 0; i < 3; i += 1) { now += 12 * 3600 * 1000; im.drive(); }
  assert.ok(im.drive().needs.relatedness > base, '空转两天后必须超过原点，否则它不会「想他」');
});

test('IM-3 被纠正抬高胜任缺口，长测通过再落回去', () => {
  const im = createIntrinsicMotives({ clock: () => 1_000_000 });
  const before = im.drive().needs.competence;
  im.signal(SIGNAL.CORRECTED);
  assert.ok(im.drive().needs.competence > before);
  const mid = im.drive().needs.competence;
  im.signal(SIGNAL.RECALL_PASS);
  assert.ok(im.drive().needs.competence < mid);
});

test('IM-4 动机只给倾向，不带权限，且 bias 有界', () => {
  const im = createIntrinsicMotives({ clock: () => 1_000_000 });
  for (let i = 0; i < 10; i += 1) im.signal(SIGNAL.INTERACTION);
  const d = im.drive();
  assert.ok(d.bias >= -0.6 && d.bias <= 0.6, 'bias 必须夹在 ±0.6：' + d.bias);
  assert.equal(d.grantsCapability, false);
  assert.equal(d.simulated, true);
  assert.equal(d.generatedText, false);
  const s = im.snapshot();
  assert.equal(s.grantsCapability, false);
  assert.equal(s.modelCalls, 0);
});

test('IM-5 目标只在白名单里，且每个都有固定理由', () => {
  const im = createIntrinsicMotives({ clock: () => 1_000_000 });
  const d = im.drive();
  assert.ok(GOAL_IDS.includes(d.goal), '目标必须是白名单 id：' + d.goal);
  assert.ok(d.goalText.length > 0, '每个目标都要有固定中文理由');
  assert.equal(im.drive().goal, GOAL.REST, '什么都没发生时应安静待着');
});

/* ---------------- 接线 ---------------- */

test('WR-1 桥侧真接线：四模块被 import、实例化、并在接地段里出现', () => {
  for (const m of ['narrativeSelf.mjs', 'userModelView.mjs', 'consequenceModel.mjs', 'intrinsicMotives.mjs']) {
    assert.match(bridge, new RegExp('from "\\./' + m.replace('.', '\\.') + '"'), '缺 import：' + m);
    assert.ok(pack.includes("'" + m + "'"), '打包清单缺登记：' + m);
  }
  assert.match(bridge, /const narrativeSelf = createNarrativeSelf\(\)/);
  assert.match(bridge, /const userModelView = createUserModelView\(\)/);
  assert.match(bridge, /const consequenceModel = createConsequenceModel\(\)/);
  assert.match(bridge, /const intrinsicMotives = createIntrinsicMotives\(\)/);
  /* G1 / G2 必须真的进接地段，而不是只实例化放着。 */
  assert.match(bridge, /const selfBlock = narrativeBlock\(personaId, rows\)/);
  assert.match(bridge, /const umBlock = userModelBlock\(rows\)/);
  assert.match(bridge, /pm, selfBlock, umBlock, g\.block, evBlock, intBlock, thBlock, seen/);
});

test('WR-2 G3 真的接管了 tick 的数值，且异常时退回兜底而不是不开口', () => {
  assert.match(bridge, /predict: proactivityPredict/);
  assert.match(bridge, /consequenceModel\.forecast\(\{/);
  assert.match(bridge, /catch \{ return null; \}/, '预测层出错要退回兜底公式');
  /* lifeProactivity 侧：没有 predict 时行为与旧版一致（既有单测不破）。 */
  const lp = fs.readFileSync(path.join(ROOT, 'lifeProactivity.mjs'), 'utf8');
  assert.match(lp, /typeof opts\.predict === "function"/);
  assert.match(lp, /fallbackValue/);
});

test('WR-3 认知层端点存在且都是只读 GET', () => {
  for (const p of ['life/self', 'life/user-model', 'life/motives', 'life/forecast']) {
    assert.match(bridge, new RegExp('url\\.pathname === "/api/companion/' + p + '"'), '缺端点：' + p);
  }
  assert.match(bridge, /self: narrativeSelf\.snapshot\(\)/);
  assert.match(bridge, /motives: intrinsicMotives\.snapshot\(\)/);
});

/* 回归（2026-11-13）：长测结果记账一度被插进 ltrr 的 action 链中间，
   把末尾的 else 兜底截走 —— 结果 register 的返回值被覆盖成「action 只能是…」，
   桥不报错、单测全绿，只有真起桥的冒烟才抓得到。这里锁住「else 兜底紧跟 action 链」。 */
test('WR-5 ltrr 的 action 兜底 else 必须紧跟自己那条 if/else 链', () => {
  const i = bridge.indexOf('else if (action === "check") r = ltrr.check();');
  const j = bridge.indexOf('else r = { ok: false, error: "action 只能是 register / drop / check" };');
  assert.ok(i > -1, 'action 链应仍存在');
  assert.ok(j > i, 'else 兜底必须紧跟 check 分支，不能被中间的记账代码截走');
  assert.ok(j - i < 200, '两者之间不该插进整段逻辑');
});

test('WR-4 快照不泄露用户文本：只出计数与结论码', () => {
  const ns = createNarrativeSelf();
  ns.append(KIND.CHAT_TURN, 'gentle');
  const s = ns.snapshot();
  for (const key of ['text', 'content', 'narrative', 'storedText']) {
    if (key in s) assert.ok(s[key] === false, '快照里的 ' + key + ' 必须是 false');
  }
  const um = createUserModelView();
  const p = um.project(rows);
  /* 投影里有回忆标题（服务端内部用），但 snapshot 只出条数 —— 这一点必须锁住。 */
  const us = um.snapshot(p);
  assert.equal(us.projection.busy, 1);
  assert.ok(!JSON.stringify(us).includes('ORB 控制台'), 'snapshot 不得带出记忆标题');
});
