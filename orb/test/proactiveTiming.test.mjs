/* 主动开口的时点契约：由人格 / 背景 / 心情共同决定，且不能让人等太久（2026-11-14）
 *
 * 用户两条反馈：
 *   ① 「我等了七八分钟了，始终没有主动开口。」
 *   ② 「实际判定应当由各自的人格和背景和心情等决定，但不宜太长，
 *       即使控制面板打开也应当计入在内。」
 *
 * 查出来的实情：默认曲线下 time.tick 要**安静 16 分钟**才第一次过阈值 ——
 * 因为开口价值几乎全部来自「沉默压力」，而它 20 分钟才封顶。
 * 这不是"没接上"，是数值本来就不可能更早。
 *
 * 修正后锁三件事：
 *   · 首句机会点落在 5~8 分钟（人格不同有差异，但都在这个窗口）；
 *   · 人格真的改变时点（元气最早、向导最晚），而不是只换措辞；
 *   · 硬闸一个都不松：深夜 / 免打扰 / 深夜人格照旧不出声。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createConsequenceModel, PERSONA_PROFILE, personaProfile } from '../consequenceModel.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const MODEL = path.join(ROOT, 'consequenceModel.mjs');
const src = fs.readFileSync(MODEL, 'utf8');

const MIN = 60 * 1000;
const sense = (awayMin, quiet = false) => ({
  at: 0, lastActivityAt: -awayMin * MIN, awayMs: awayMin * MIN,
  period: quiet ? 'night' : 'day', quiet,
});

/** 首次越过 M4 阈值的离开时长（分钟）；永不过则返回 Infinity。 */
function firstSpeakMin(persona, opts = {}) {
  const cm = createConsequenceModel({ clock: () => 0 });
  for (let a = 0.5; a <= 30; a += 0.5) {
    const f = cm.forecast({ event: 'time.tick', sense: sense(a, opts.quiet), at: 0, persona, userState: opts.userState });
    if (f.value - 0.6 * f.interruption >= 0.35) return a;
  }
  return Infinity;
}

test('时点：每个人格的首句都在 5~8 分钟内，不再需要熬十几分钟', () => {
  for (const persona of Object.keys(PERSONA_PROFILE)) {
    const at = firstSpeakMin(persona);
    assert.ok(at >= 3, persona + ' 开口太快，刚安静就说会变成打扰：' + at);
    assert.ok(at <= 8, persona + ' 首句太晚（用户等了七八分钟就是这条）：' + at + ' 分钟');
  }
});

test('人格真的改变时点：元气最早、向导最晚，且差出可见距离', () => {
  const genki = firstSpeakMin('genki');
  const guide = firstSpeakMin('guide');
  assert.ok(genki < guide, '元气应当比向导更早开口：' + genki + ' vs ' + guide);
  assert.ok(guide - genki >= 1, '人格差异至少要有 1 分钟的可见差距：' + (guide - genki));
});

test('人格只影响倾向，不放松任何硬闸', () => {
  const cm = createConsequenceModel({ clock: () => 0 });
  for (const persona of Object.keys(PERSONA_PROFILE)) {
    const night = cm.forecast({ event: 'time.tick', sense: sense(30, true), at: 0, persona });
    assert.equal(night.verdict, 'hold', persona + ' 深夜不该开口');
    const dnd = cm.forecast({ event: 'time.tick', sense: sense(30), at: 0, persona, userState: 'dnd' });
    assert.equal(dnd.verdict, 'hold', persona + ' 免打扰不该开口');
  }
});

test('期望值账仍然可手算：人格乘子写在返回里，不藏在黑箱', () => {
  const cm = createConsequenceModel({ clock: () => 0 });
  const f = cm.forecast({ event: 'time.tick', sense: sense(8), at: 0, persona: 'genki' });
  const p = personaProfile('genki');
  assert.equal(f.persona, 'genki');
  assert.equal(f.personaGain, p.gain);
  assert.equal(f.personaCost, p.cost);
  assert.ok(Math.abs(f.cost - Math.min(1, f.baseCost * p.cost)) < 0.002, 'cost = baseCost × 人格乘子');
});

test('未知人格退回基准，不会因为拼错 id 就永远不开口', () => {
  const p = personaProfile('no-such-persona');
  assert.deepEqual([p.gain, p.cost], [1, 1]);
  assert.ok(firstSpeakMin('no-such-persona') <= 8);
});

test('静态契约：沉默压力封顶不能又被调回 20 分钟', () => {
  const m = src.match(/PRESSURE_FULL_MS\s*=\s*(\d+)\s*\*\s*60\s*\*\s*1000/);
  assert.ok(m, '找不到 PRESSURE_FULL_MS');
  const mins = Number(m[1]);
  assert.ok(mins <= 10, '封顶 ' + mins + ' 分钟太慢：开口价值几乎全靠它，用户会等到十几分钟');
});

/* ---------- 桥侧的节律与「谁算交互」 ---------- */

const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');

test('静态契约：检查节律 ≤3 分钟，否则机会点会被推迟一整拍', () => {
  const at = bridge.indexOf('const lifeIdleTimer = setInterval(');
  assert.ok(at > 0, '找不到 lifeIdleTimer');
  const seg = bridge.slice(at, at + 1600);
  const m = seg.match(/\},\s*(\d+)\s*\*\s*60\s*\*\s*1000\)/);
  assert.ok(m, '解析不出 tick 间隔');
  assert.ok(Number(m[1]) <= 3,
    'tick 间隔 ' + m[1] + ' 分钟：首句 5.5~7 分钟会被推迟到 10 分钟以后');
});

test('静态契约：主动开口不算「用户回来了」，绝不重置等待计时', () => {
  /* 用户口径：「即使控制面板打开也应当计入在内」—— 只有真的发话才算交互。
     伙伴自己开口却被记成 user.return，会同时污染 away 计时与心境。
     ⚠️ 2026-11-14 变更：流式出口现在也接受主动开口（桥内共享 prepareProactiveTurn），
        所以**两个出口都要**把记账点包进 if (!proactiveTurn) —— 谁少一处，
        主动开口就会把 away 计时清零，用户下一句又要从头等。 */
  /* 2026-11-16：除两个记账点外，非流式出口还多一处 `if (!proactiveTurn)` 用来包
     Agent 自决检索的两阶段重答（主动开口没有用户提问，不查）。所以这里是 ≥2。
     真正不能漂移的是下面的记账点断言：lifeIdle.touch / noteUserReturn 必须各在两处。 */
  const guarded = (bridge.match(/if \(!proactiveTurn\) \{/g) || []).length;
  assert.ok(guarded >= 2, '非流式与流式两个聊天出口都必须排除主动分支（实际 ' + guarded + ' 处）');

  const lines = bridge.split('\n');
  const sites = [];
  lines.forEach((l, i) => { if (/^\s*lifeIdle\.touch\(\);/.test(l)) sites.push(i); });
  assert.ok(sites.length >= 2, '聊天出口应有两条（非流式 / 流式），实际 ' + sites.length);

  /* 流式出口：记账点必须存在，且**同样**包在 proactiveTurn 判断里。 */
  const streamLine = lines.findIndex((l) => l.includes('"/api/companion/chat/stream"'));
  assert.ok(streamLine >= 0, '找不到流式路由');
  const after = sites.filter((i) => i > streamLine);
  assert.ok(after.length >= 1, '流式出口没有记账点');
  const streamSite = after[0];
  const ctx = lines.slice(streamSite - 6, streamSite).join('\n');
  assert.ok(ctx.includes('if (!proactiveTurn) {'),
    '流式出口的记账点也要包在 if (!proactiveTurn) 里：主动开口不是用户回来了');
  assert.equal((lines[streamSite - 1] || '').trim(), 'if (!proactiveTurn) {',
    'lifeIdle.touch 必须紧跟在 if (!proactiveTurn) { 之后，别让判断被挪远');
  assert.ok(/^\s*noteUserReturn\(\);/.test(lines[streamSite + 1] || ''),
    'noteUserReturn 也必须落在同一个判断里');
});
