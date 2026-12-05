/* 人格化心境基线 · 契约测试（2026-11-16）
 *
 * 用户口径：「每个人格的心境基准点应当都不同，平稳、温暖、低落、紧绷、明亮等
 * 特殊状态的值也应当不同，具体请参考网上关于这些人格的定义。」
 *
 * 锁七件事：
 *   ① Big Five 取值与人设对得上（不是随便填的五个数）；
 *   ② PAD 公式照抄 ALMA / Mehrabian，用论文原例回归；
 *   ③ 五个人格的两两组之间，PAD 与九维基线都真的不同；
 *   ④ 五档锚点在**每个人格**下仍判成它自己（改数值必须过这关）；
 *   ⑤ 同一档在不同人格下的值不同（这是用户原话的核心）；
 *   ⑥ 纯工具人格是中性，且判成「平稳」而不是「紧绷」；
 *   ⑦ 接线：桥真的把画像注进去、人格切换真的位移。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BIG5, ANCHOR_BLEND, padRaw, pad, describePAD, describeBaseline,
  baselineOf, anchorsFor, hasProfile, profileOf, overview, ipcAxesOf,
} from '../personaAffect.mjs';
import { createAffectState, scoreOf, MOOD, MOOD_VALUES, MOOD_ANCHOR, DIMS, FAST } from '../affectState.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const personaSrc = fs.readFileSync(path.join(ROOT, 'personaAffect.mjs'), 'utf8');

const IDS = ['gentle', 'genki', 'comrade', 'guide', 'tsundere'];

test('PA-1 五个人格的 Big Five 都有值、都在 0..1，且不是同一套', () => {
  for (const id of [...IDS, 'off']) {
    const t = BIG5[id];
    assert.ok(t, '缺人格：' + id);
    for (const k of ['O', 'C', 'E', 'A', 'N']) {
      assert.ok(Number.isFinite(t[k]) && t[k] >= 0 && t[k] <= 1, id + '.' + k + ' 越界');
    }
  }
  const sigs = new Set(IDS.map((id) => JSON.stringify(BIG5[id])));
  assert.equal(sigs.size, IDS.length, '有几组 Big Five 完全一样，等于没区分人格');
  /* 人设对得上：温柔守护者宜人最高、元气外向最高、小战友尽责最高、向导开放最高。 */
  const maxBy = (k) => IDS.reduce((a, b) => (BIG5[b][k] > BIG5[a][k] ? b : a), IDS[0]);
  const minBy = (k) => IDS.reduce((a, b) => (BIG5[b][k] < BIG5[a][k] ? b : a), IDS[0]);
  assert.equal(maxBy('A'), 'gentle', '宜人性最高的应该是温柔守护者');
  assert.equal(maxBy('E'), 'genki', '外向最高的应该是元气开心果');
  assert.equal(maxBy('C'), 'comrade', '尽责最高的应该是上进小战友');
  assert.equal(maxBy('O'), 'guide', '开放最高的应该是智慧小向导');
  /* 傲娇的刺在**低宜人**，不在高神经质（2026-11-16 查资料后改口径）。
     依据：人际环 octant BC「Arrogant-Calculating」= 高支配 + 低亲和，条目是
     competitive / unyielding / stands their ground；而「容易被牵动」对应的
     高神经质在 ALMA 里会被系统性压成「没精神」，静止态直接判「低落」，
     与它自称的「正能量」自相矛盾。 */
  assert.equal(minBy('A'), 'tsundere', '宜人性最低的应该是傲娇（嘴硬、先否认）');
  assert.ok(BIG5.tsundere.N <= 0.45, '傲娇不该是全场神经质最高的，嘴硬是策略不是焦虑');
});

test('PA-2 PAD 公式照抄 ALMA：用论文里那个例子回归', () => {
  /* ALMA (AAMAS'05) 原文算例：O=.4 C=.8 E=.6 A=.3 N=.4
     → pleasure≈0.38, arousal≈−0.08, dominance≈0.50。
     这条是防「系数被谁顺手改了一下」的唯一办法 —— 公式没有单测就等于没有。 */
  const t = { O: 0.4, C: 0.8, E: 0.6, A: 0.3, N: 0.4 };
  const p = 0.21 * t.E + 0.59 * t.A + 0.19 * t.N;
  const a = 0.15 * t.O + 0.30 * t.A - 0.57 * t.N;
  const d = 0.25 * t.O + 0.17 * t.C + 0.60 * t.E - 0.32 * t.A;
  assert.ok(Math.abs(p - 0.38) < 0.01, 'pleasure 系数漂了：' + p);
  assert.ok(Math.abs(a + 0.08) < 0.02, 'arousal 系数漂了：' + a);
  assert.ok(Math.abs(d - 0.50) < 0.01, 'dominance 系数漂了：' + d);
  /* 真模块里的 raw 输出必须和手算一致（防止有人在 padRaw 里偷偷加项）。 */
  for (const id of IDS) {
    const r = padRaw(id);
    const b = BIG5[id];
    assert.ok(Math.abs(r.p - (0.21 * b.E + 0.59 * b.A + 0.19 * b.N)) < 1e-9, id + ' P 与公式不符');
  }
});

test('PA-3 五个人的 PAD 基准点两两不同', () => {
  const seen = new Set();
  for (const id of IDS) {
    const n = pad(id);
    for (const k of ['pleasure', 'arousal', 'dominance']) {
      assert.ok(n[k] > 0 && n[k] < 1, id + '.' + k + ' 必须在 (0,1)：' + n[k]);
    }
    seen.add([n.pleasure, n.arousal, n.dominance].map((x) => x.toFixed(3)).join('|'));
  }
  assert.equal(seen.size, IDS.length, '有两个人格的 PAD 完全一样');
  /* 每个维度都要有可见差距，不能只在某一个维度上分开。 */
  for (const k of ['pleasure', 'arousal', 'dominance']) {
    const vals = IDS.map((id) => pad(id)[k]);
    assert.ok(Math.max(...vals) - Math.min(...vals) > 0.15, k + ' 上五个人格几乎没差别');
  }
});

test('PA-4 九维基线两两不同，且关键维度符合人设', () => {
  const sigs = new Set();
  for (const id of IDS) sigs.add(JSON.stringify(baselineOf(id)));
  assert.equal(sigs.size, IDS.length, '有两个人格的九维基线一样');

  const b = Object.fromEntries(IDS.map((id) => [id, baselineOf(id)]));
  /* 用户点名的几个方向：温柔的高温暖低警觉、元气的高玩心、小战友的高稳定、
     向导的高好奇、傲娇的高警觉 + 低温暖。 */
  assert.ok(b.gentle.warmth > b.tsundere.warmth, '温柔守护者的温暖度要高于傲娇');
  assert.ok(b.gentle.guard < b.tsundere.guard, '温柔守护者的警觉要低于傲娇');
  assert.ok(b.genki.playfulness > b.comrade.playfulness, '元气的玩心要高于小战友');
  assert.ok(b.comrade.steadiness > b.tsundere.steadiness, '小战友的稳定性要高于傲娇');
  assert.ok(b.guide.curiosity > b.comrade.curiosity, '向导的好奇要高于小战友');
  /* 全维度都在 0..1，且没有一个分量被推到极端（0 或 1 会锁死后续演化）。 */
  for (const id of IDS) {
    for (const k of DIMS) assert.ok(b[id][k] > 0 && b[id][k] < 1, id + '.' + k + ' 贴边了');
    for (const k of FAST) assert.ok(b[id][k] >= 0 && b[id][k] <= 1, id + '.' + k);
  }
});

test('PA-5 五档锚点在每个人格下都判成它自己', () => {
  const bad = [];
  for (const id of IDS) {
    const a = anchorsFor(id);
    for (const m of MOOD_VALUES) {
      const s = scoreOf(a[m]);
      let best = null; let bv = -Infinity;
      for (const k of Object.keys(s)) if (s[k] > bv) { bv = s[k]; best = k; }
      if (best !== m) bad.push(id + ':' + m + '→' + best);
    }
  }
  assert.deepEqual(bad, [], '锚点判不回自己，说明混合权重破坏了档位语义');
  assert.ok(ANCHOR_BLEND > 0 && ANCHOR_BLEND < 0.6, '混合权重超出合理范围：' + ANCHOR_BLEND);
});

test('PA-6 同一档在不同人格下值不同（用户原话的核心）', () => {
  for (const m of MOOD_VALUES) {
    const sigs = new Set(IDS.map((id) => {
      const a = anchorsFor(id)[m];
      return DIMS.map((d) => Number(a[d]).toFixed(4)).join(',');
    }));
    assert.equal(sigs.size, IDS.length, m + ' 这一档在有人格之间完全一样');
  }
  /* 具体例子：元气人格的「明亮」应该比温柔守护者更亮（energy 更高），
     而温柔守护者的「温暖」应该比傲娇更暖（warmth 更高）。 */
  assert.ok(anchorsFor('genki')[MOOD.BRIGHT].energy > anchorsFor('gentle')[MOOD.BRIGHT].energy,
    '元气的明亮应当更亮');
  assert.ok(anchorsFor('gentle')[MOOD.WARM].warmth > anchorsFor('tsundere')[MOOD.WARM].warmth,
    '温柔守护者的温暖应当更暖');
  /* 而且都要保留全局锚点的原意：明亮一定比低落更有劲。 */
  for (const id of IDS) {
    const a = anchorsFor(id);
    assert.ok(a[MOOD.BRIGHT].energy > a[MOOD.LOW].energy, id + ' 的明亮比低落还没劲');
  }
});

test('PA-7 纯工具人格是中性，且判成「平稳」', () => {
  const n = pad('off');
  assert.deepEqual({ ...n }, { pleasure: 0.5, arousal: 0.5, dominance: 0.5 });
  assert.equal(profileOf('off').octant, 'Neutral', '中性人格不该被贴八分区标签');
  assert.equal(profileOf('off').signs, '0');
  /* 中性基线不能被判成「紧绷」：全 .5 会四档并列，浮点一偏就翻到这个最坏的答案。 */
  const a = createAffectState({ profileFor: (pid) => profileOf(pid), personaId: 'off' });
  assert.equal(a.label().label, MOOD.CALM, '纯工具应当显示平稳，而不是紧绷');
  /* 未知 id 有明确判定，不许静默回退成默认人格。 */
  assert.equal(hasProfile('nosuch'), false);
  assert.equal(hasProfile('gentle'), true);
  assert.equal(profileOf('nosuch').id, 'gentle', 'profileOf 自身仍要给出可用画像');
});

test('PA-8 affectState：换人格是位移不是换标签，且拒绝未知人格', () => {
  let now = Date.parse('2026-11-16T10:00:00+08:00');
  const mk = () => createAffectState({ clock: () => now, profileFor: (pid) => profileOf(pid), personaId: 'gentle' });
  const a = mk();
  const before = a.current().warmth;
  /* 未知人格：拒绝并保持原状，不许静默改成默认人格。 */
  const bad = a.setPersona('nosuch');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'affect-no-profile');
  assert.equal(a.persona(), 'gentle');
  /* 换到傲娇：warmth 应当明显下降（它是五个人格里最冷的底座）。 */
  const ok = a.setPersona('tsundere');
  assert.equal(ok.ok, true);
  assert.equal(ok.applied, true);
  assert.equal(a.persona(), 'tsundere');
  assert.ok(a.current().warmth < before, '换成人格更冷的那位，warmth 必须真的降');
  /* 幂等：同一个人格再切一次不产生第二次位移。 */
  const same = a.setPersona('tsundere');
  assert.equal(same.applied, false);
  /* 位移进账本，链仍然完整。 */
  assert.equal(a.verify().ok, true);
  assert.ok(a.verify().entries >= 1, '换人格必须在账本上留下这一笔');
  /* 关掉人格 = 回到中性，不是回到上一个人格。 */
  a.setPersona('off');
  assert.equal(a.label().label, MOOD.CALM);
  /* 快照带人格，恢复后人格跟着回来。 */
  now += 1000;
  const snap = a.exportState();
  const b = mk();
  b.importState(snap);
  assert.equal(b.persona(), 'off');
});

test('PA-9 接线：桥注入画像、切人格走统一入口、打包不炸便携版', () => {
  assert.match(bridge, /import \{ profileOf as personaAffectProfile \} from "\.\/personaAffect\.mjs"/);
  assert.match(bridge, /createAffectState\(\{ profileFor: \(pid\) => personaAffectProfile\(pid\) \}\)/);
  assert.match(bridge, /function syncPersonaAffect\(pid, strength\)/);
  assert.match(bridge, /affectState\.setPersona\(id, \{ strength: Number\(strength\) \}\)/);
  /* 面板切换人格是显式用户动作，状态直接落到该人格基线（面板只显示当前值）。 */
  assert.match(bridge, /syncPersonaAffect\(pid, 1\)/);
  assert.match(bridge, /\/api\/companion\/life\/affect\/persona/);
  /* 必须在算策略之前同步：否则这一轮还在用上一个人格的基线去选策略。
     按「到下一个顶层函数为止」切分，不靠固定字符数 —— 函数体长度会变。 */
  const gfcAt = bridge.indexOf('function groundingForChat(');
  assert.ok(gfcAt > 0, '找不到 groundingForChat');
  const nextFn = bridge.indexOf('\nfunction ', gfcAt + 1);
  assert.ok(nextFn > gfcAt, '找不到 groundingForChat 的结束边界');
  const gfc = bridge.slice(gfcAt, nextFn);
  const syncAt = gfc.indexOf('syncPersonaAffect(personaRaw)');
  const stAt = gfc.indexOf('const st = strategyForChat(');
  assert.ok(syncAt >= 0, 'groundingForChat 里没有同步人格');
  assert.ok(stAt > syncAt, '人格同步要排在策略计算之前');
  /* 「拉回基线」必须可核对：端点要现算**这个人格**的静止档位，而不是回一个常量。 */
  assert.match(bridge, /function baselineMoodOf\(rawPid\)/);
  assert.match(bridge, /baselineMood: baselineMoodOf\(s\.personaId\)/);
  assert.match(pack, /'personaAffect\.mjs'/);
});

test('PA-10 中文刻度：不把学术八分区名当人格标签', () => {
  const rows = overview();
  assert.equal(rows.length, 6, 'overview 应当覆盖五种人格 + 纯工具');
  for (const r of rows) {
    assert.ok(r.baseline && r.baseline.includes('精力'), '要给出九维读法：' + r.id);
    assert.ok(r.padText && r.padText.includes('愉悦'), '要给出 PAD 刻度：' + r.id);
    assert.ok(r.academic && r.academic.octant, '学术字段要保留，供文档对照');
    /* 界面文案里不许出现 Hostile / Anxious 这类带强烈情绪色彩的分区名。 */
    assert.doesNotMatch(r.baseline, /Hostile|Anxious|Bored|Disdainful/);
    assert.doesNotMatch(r.padText, /Hostile|Anxious|Bored|Disdainful/);
  }
  const d = describeBaseline(baselineOf('gentle'));
  assert.equal(d.levels.warmth, '高', '温柔守护者的温暖应当读作「高」');
  assert.ok(describePAD(pad('off')).text.includes('中'), '纯工具的三项刻度都应当是「中」');
});

test('PA-11 全局兜底锚点原样保留，供没有画像的调用方使用', () => {
  /* MOOD_ANCHOR 是「中性刻度」，personaAffect 只在它上面做混合。
     它一旦被改，所有没有画像的路径（老测试 / 命令行工具）都会跟着变。 */
  for (const m of MOOD_VALUES) {
    assert.ok(MOOD_ANCHOR[m], '缺兜底锚点：' + m);
    for (const k of DIMS) assert.ok(Number.isFinite(MOOD_ANCHOR[m][k]), m + '.' + k);
  }
  const plain = createAffectState();
  assert.equal(plain.persona(), '', '没传画像时不应谎称有人格');
  assert.ok(MOOD_VALUES.includes(plain.label().label));
});

/* ── PA-12：五个人格统一走人际环通道（2026-11-16 用户口径） ─────────────────
 * 「能否让另外四个人格也同样走人际环道设定通道，使其个性更加细腻鲜明？」
 *
 * 依据：Leary(1957) / Wiggins IAS-R 八角 —— 两轴 agency（支配 vs 服从）与
 * communion（亲和 vs 冷淡），八角各有形容词原型（LM warmhearted-gentle-helpful、
 * NO outgoing-enthusiastic-friendly、PA assertive-persistent、BC competitive-
 * unyielding）。McCrae & Costa(1989)：这两轴主要承载外向与宜人，开放/尽责/
 * 神经质不落在环上 —— 所以人际维一律由 IPC 坐标决定，大五只补非人际维（O/C/N）。
 *
 * 这组断言锁四件事：
 *   ① 五个人格的 IPC 坐标都真的存在、两两不同、半径够大（有风格可言）；
 *   ② 方位对得上形容词原型（LM 最低支配 / BC 最低亲和 / NO 最高支配）；
 *   ③ 九维只能从 IPC 通道出来 —— 不许再有人手塞特例表绕开它；
 *   ④ 差异真的落到看得见的维度上，且六人格静止档都不靠浮点误差取胜。
 */
test('PA-12 五人格统一走人际环通道：IPC 坐标驱动九维，静态档各自站得住', () => {
  /* ① 坐标存在、两两不同。半径太小的坐标等于没有风格，直接判死。 */
  const seen = new Map();
  for (const id of IDS) {
    const ax = ipcAxesOf(id);
    assert.ok(ax, '缺 IPC 坐标：' + id);
    assert.ok(Number.isFinite(ax.agen) && ax.agen >= -1 && ax.agen <= 1, id + '.agen 越界');
    assert.ok(Number.isFinite(ax.comm) && ax.comm >= -1 && ax.comm <= 1, id + '.comm 越界');
    assert.ok(ax.radius > 0.3, id + ' 的环上半径太小，等于没立场：' + ax.radius);
    assert.ok(ax.angle >= 0 && ax.angle < 360, id + '.angle 越界');
    assert.ok(typeof ax.basis === 'string' && ax.basis.length > 6, id + ' 缺形容词原型依据');
    const key = ax.agen.toFixed(2) + '/' + ax.comm.toFixed(2);
    assert.ok(!seen.has(key), id + ' 与 ' + seen.get(key) + ' 坐标重合，个性会撞脸：' + key);
    seen.set(key, id);
  }
  assert.equal(seen.size, IDS.length, '五个坐标必须互不相同');

  /* ② 方位对得上八角形容词原型。 */
  const minAgen = IDS.map((id) => [id, ipcAxesOf(id).agen]).reduce((a, b) => (b[1] < a[1] ? b : a))[0];
  const maxAgen = IDS.map((id) => [id, ipcAxesOf(id).agen]).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const maxComm = IDS.map((id) => [id, ipcAxesOf(id).comm]).reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const minComm = IDS.map((id) => [id, ipcAxesOf(id).comm]).reduce((a, b) => (b[1] < a[1] ? b : a))[0];
  assert.equal(minAgen, 'gentle', 'gentle 是 LM（warmhearted / gentle），支配必须最低');
  assert.equal(maxComm, 'gentle', 'gentle 的亲和必须最高');
  assert.equal(maxAgen, 'genki', 'genki 是 NO（outgoing / enthusiastic），支配必须最高');
  assert.equal(minComm, 'tsundere', 'tsundere 是 BC（competitive / unyielding），亲和必须最低');
  assert.ok(ipcAxesOf('tsundere').agen > 0.5, 'BC 是「有劲地顶着」，不是冷淡疏离：支配不能低');
  assert.ok(ipcAxesOf('guide').comm > ipcAxesOf('tsundere').comm,
    'guide 是就事论事（低亲和），不是敌意（负亲和），两者必须分开');

  /* ③ 唯一真源：九维只能从 baselineFromIPC 出来。
        2026-11-16 之前傲娇有一张 HAND_TUNED 手写表，加表就等于绕开 IPC，
        把「细腻」写死在一个人身上 —— 这里锁死源码结构，防止再长回来。 */
  assert.doesNotMatch(personaSrc, /HAND_TUNED/, '不许再引入手写特例基线表');
  assert.match(personaSrc, /function baselineOf\(pid\)[\s\S]{0,500}?return baselineFromIPC\(pid\)/,
    'baselineOf 必须直接走 IPC 通道');

  /* ④ 亲和轴要真的传染到「暖」上：comm 排序与 warmth / closeness 排序必须同序。
        这一条能抓住「坐标改了但公式没接上」这种假接线。 */
  const byComm = [...IDS].sort((a, b) => ipcAxesOf(b).comm - ipcAxesOf(a).comm);
  for (const dim of ['warmth', 'closeness']) {
    const seq = byComm.map((id) => baselineOf(id)[dim]);
    for (let i = 1; i < seq.length; i += 1) {
      assert.ok(seq[i - 1] > seq[i],
        dim + ' 没有跟着亲和轴走：' + byComm.map((id, k) => id + ':' + seq[k].toFixed(3)).join(' '));
    }
  }

  /* ⑤ 差异落到看得见的维度上。 */
  const b = Object.fromEntries(IDS.map((id) => [id, baselineOf(id)]));
  for (const id of IDS.filter((x) => x !== 'tsundere')) {
    assert.ok(b.tsundere.guard > b[id].guard, '傲娇的警觉应当高于 ' + id);
  }
  assert.ok(b.tsundere.closeness > b.tsundere.warmth, '内热：想靠近的强度要高于说出口的暖');
  assert.ok(b.tsundere.energy >= 0.55, '傲娇不该是没精神的样子：' + b.tsundere.energy);
  assert.ok(b.tsundere.playfulness >= 0.65, '傲娇爱逗：' + b.tsundere.playfulness);
  assert.ok(b.gentle.energy < b.genki.energy, 'gentle 的掌控偏弱，精力不该压过 genki');
  for (const id of IDS.filter((x) => x !== 'guide')) {
    assert.ok(b.guide.curiosity > b[id].curiosity, 'guide 的好奇应当全场最高，不高于 ' + id);
  }

  /* ⑥ 六人格静止档：判成自己那一档，且 margin 不靠浮点误差。 */
  for (const id of [...IDS, 'off']) {
    const s = createAffectState({ profileFor: profileOf, personaId: id });
    const snap = s.snapshot();
    const ranked = Object.entries(snap.mood.scores).sort((x, y) => y[1] - x[1]);
    assert.ok(ranked[0][1] - ranked[1][1] >= 0.05,
      id + ' 静止档靠误差赢：' + ranked.map(([k, v]) => k + ':' + v.toFixed(3)).join(' '));
    assert.equal(MOOD_VALUES.includes(ranked[0][0]), true, id + ' 判出未知档位：' + ranked[0][0]);
  }
  const tsu = createAffectState({ profileFor: profileOf, personaId: 'tsundere' }).snapshot();
  assert.equal(tsu.mood.label, MOOD.BRIGHT, '傲娇的静止态应当是明亮');
  assert.ok(tsu.mood.scores[MOOD.BRIGHT] > tsu.mood.scores[MOOD.LOW] + 0.1,
    '明亮要明显压过低落，不能靠误差赢');

  /* ⑦ 面板文案不许拼出「愉悦 愉悦」这种读不通的句子。 */
  for (const id of [...IDS, 'off']) {
    const txt = describePAD(pad(id)).text;
    assert.doesNotMatch(txt, /愉悦 愉悦|唤醒 唤醒|掌控 掌控/, '刻度文案重复：' + txt);
  }
});
