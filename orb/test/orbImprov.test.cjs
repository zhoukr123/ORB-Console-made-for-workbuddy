'use strict';
/* orbImprov 单测：即兴动作曲线合法性 + 自主行为调度规则 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const IMPROV = require(path.join(__dirname, '..', 'desktop', 'live2d', 'orbImprov.js'));

const PACK = path.join(__dirname, '..', 'desktop', '.orbdata', 'characters', 'orb-l2d-model');
const cfg = JSON.parse(fs.readFileSync(path.join(PACK, 'orb.interaction.json'), 'utf8')).improv;
const cdi = JSON.parse(fs.readFileSync(path.join(PACK, 'orb_model.cdi3.json'), 'utf8'));
const MODEL_PARAMS = new Set((cdi.Parameters || []).map((p) => p.Id));

function baseState(over) {
  return Object.assign({
    dims: { closeness: 0.6, trust: 0.6, energy: 0.6, calm: 0.6, curiosity: 0.5,
      warmth: 0.6, playfulness: 0.4, guard: 0.2, steadiness: 0.6 },
    fast: { arousal: 0.1, impulse: 0.05 },
    persona: 'gentle', tags: [], mood: '平稳', intensity: 1.0, energy: 0.6,
    now: 1_800_000_000_000, delayMs: 0,
  }, over || {});
}

test('即兴动作是合法的 motion3：段格式、计数、首尾闭合、参数存在', () => {
  const recipes = Object.keys(cfg.recipes);
  assert.ok(recipes.length >= 10, '配方数量应 >= 10');
  for (const recipe of recipes) {
    const out = IMPROV.synthesize({ recipe, config: cfg, persona: 'genki', seed: 7, serial: 1, energy: 0.7 });
    assert.ok(out, recipe + ' 应能合成');
    const m = out.motion3;
    assert.equal(m.Version, 3);
    assert.ok(m.Curves.length >= 3, recipe + ' 曲线过少');
    let segTotal = 0, ptTotal = 0;
    for (const c of m.Curves) {
      assert.equal(c.Target, 'Parameter');
      assert.ok(MODEL_PARAMS.has(c.Id), recipe + ' 出现模型不存在的参数 ' + c.Id);
      const s = c.Segments;
      assert.ok((s.length - 2) % 3 === 0, recipe + ' 段长不成组 ' + c.Id);
      assert.equal(s[0], 0, '首点时间必须为 0');
      segTotal += (s.length - 2) / 3;
      ptTotal += s.length;
      for (let i = 2; i < s.length; i += 3) {
        assert.equal(s[i], 0, '必须是线性段');
        assert.ok(s[i + 1] > 0 && s[i + 1] <= m.Meta.Duration + 1e-6, '时间越界');
      }
      assert.ok(Math.abs(s[1] - s[s.length - 1]) < 1e-3,
        recipe + ' 首尾不闭合 ' + c.Id + ': ' + s[1] + ' vs ' + s[s.length - 1]);
    }
    assert.equal(m.Meta.CurveCount, m.Curves.length);
    assert.equal(m.Meta.TotalSegmentCount, segTotal);
    assert.equal(m.Meta.TotalPointCount, ptTotal);
    assert.ok(out.duration >= 1 && out.duration <= 6, '时长应合理');
  }
});

test('同一 seed 完全可复现，不同人格产生不同曲线', () => {
  const a = IMPROV.synthesize({ recipe: 'shy_glance', config: cfg, persona: 'gentle', seed: 42 });
  const b = IMPROV.synthesize({ recipe: 'shy_glance', config: cfg, persona: 'gentle', seed: 42 });
  assert.deepEqual(a.motion3, b.motion3);
  const c = IMPROV.synthesize({ recipe: 'shy_glance', config: cfg, persona: 'genki', seed: 42 });
  assert.notDeepEqual(a.motion3.Curves, c.motion3.Curves);
  assert.ok(c.style.amp > a.style.amp, '元气人格幅度应更大');
});

test('驱力随心境与背景变化', () => {
  const tired = IMPROV.computeUrges(cfg, baseState({ dims: Object.assign({}, baseState().dims, { energy: 0.05, calm: 0.3 }), tags: ['late_night'] }));
  const fresh = IMPROV.computeUrges(cfg, baseState({ dims: Object.assign({}, baseState().dims, { energy: 0.95, calm: 0.8 }) }));
  assert.ok(tired.rest > fresh.rest + 0.3, '困倦时 rest 驱力应明显更高');
  assert.ok(tired.rest > tired.play, '困倦时 rest 应压过 play');

  const distress = IMPROV.computeUrges(cfg, baseState({ tags: ['user_distress'] }));
  const normal = IMPROV.computeUrges(cfg, baseState());
  assert.ok(distress.comfort > normal.comfort * 1.6, '用户难受时安慰驱力应放大');
  assert.ok(distress.play < normal.play, '用户难受时应压低玩耍驱力');
});

test('硬闸：quiet/busy 不主动做动作', () => {
  const auto = IMPROV.createAutonomy(cfg);
  const s = baseState({ tags: ['quiet'] });
  assert.equal(auto.evaluate(s), null);
  assert.equal(auto.evaluate(baseState({ tags: ['busy'] })), null);
  assert.ok(auto.evaluate(baseState({ tags: [] })), '无闸时应能选出行为');
});

test('冷却与去重：刚做过的动作不会立刻重复', () => {
  const auto = IMPROV.createAutonomy(Object.assign({}, cfg, { temperature: 0.01 }));
  const s = baseState({
    dims: Object.assign({}, baseState().dims, { energy: 0.08, calm: 0.3 }),
    tags: ['late_night'],
  });
  const first = auto.evaluate(s);
  assert.ok(first, '第一次应给出决策');
  auto.notePlayed(first.id, s.now);
  assert.equal(auto.evaluate(Object.assign({}, s, { now: s.now + 1000 })), null, '间隔内不应再触发');
  const later = auto.evaluate(Object.assign({}, s, { now: s.now + 30000 }));
  assert.ok(later, '过了间隔应再次触发');
  assert.notEqual(later.id, first.id, '不应立刻重复同一个行为');
});

test('每分钟上限生效', () => {
  const auto = IMPROV.createAutonomy(Object.assign({}, cfg, { maxPerMinute: 2 }));
  let now = baseState().now;
  auto.notePlayed('a', now);
  auto.notePlayed('b', now + 1000);
  assert.equal(auto.evaluate(baseState({ now: now + 2000 })), null, '2 次后本分钟不应再触发');
});

test('微动作层：有幅度、有限幅、随时间变化', () => {
  const s1 = IMPROV.microLayer(1.0, { style: { micro: 1 }, micro: 1, weight: 1, energy: 0.6, following: false });
  const s2 = IMPROV.microLayer(3.7, { style: { micro: 1 }, micro: 1, weight: 1, energy: 0.6, following: false });
  assert.notDeepEqual(s1, s2);
  assert.ok(Math.abs(s1.ParamAngleZ) < 1.2, '头部微动应 < 1.2 度');
  assert.ok(Math.abs(s1.ParamBodyAngleZ) < 1.6, '身体微动应 < 1.6 度');
  assert.ok(s1.ParamEyeBallX !== undefined, '光标不在时应给微扫视');
  const s3 = IMPROV.microLayer(1.0, { style: { micro: 1 }, micro: 1, weight: 1, energy: 0.6, following: true });
  assert.equal(s3.ParamEyeBallX, undefined, '光标跟随时不应叠加扫视，避免抢视线');
});

test('配置引用的动作/配方都真实存在', () => {
  const model = JSON.parse(fs.readFileSync(path.join(PACK, 'orb_model.model3.json'), 'utf8'));
  const names = new Set();
  for (const group of Object.values(model.FileReferences.Motions || {})) {
    for (const m of group) {
      names.add(m.Name || path.basename(m.File).replace(/\.motion3\.json$/, ''));
    }
  }
  const recipes = new Set(Object.keys(cfg.recipes));
  for (const b of cfg.behaviors) {
    if (b.kind === 'clip') assert.ok(names.has(b.motion), '行为引用了不存在的动作 ' + b.motion);
    if (b.kind === 'improv') assert.ok(recipes.has(b.recipe), '行为引用了不存在的配方 ' + b.recipe);
  }
  assert.ok(names.size >= 70, '动作总数应 >= 70');
});

test('长时间自主运行：行为多样且即兴动作真的会出现', () => {
  const auto = IMPROV.createAutonomy(cfg);
  let now = baseState().now;
  const picked = [];
  const kinds = { clip: 0, improv: 0 };
  for (let i = 0; i < 600; i++) {
    now += 8000;
    const d = auto.evaluate(baseState({ now, tags: i % 7 === 0 ? [] : ['silence'] }));
    if (!d) continue;
    picked.push(d.id);
    kinds[d.kind] = (kinds[d.kind] || 0) + 1;
    auto.notePlayed(d.id, now);
  }
  assert.ok(picked.length >= 10, '80 分钟内应自主发起 >= 10 次，实际 ' + picked.length);
  assert.ok(new Set(picked).size >= 8, '行为应足够多样，实际 ' + new Set(picked).size + ' 种');
  assert.ok((kinds.improv || 0) >= 1, '即兴合成动作应至少出现一次');
  assert.ok((kinds.clip || 0) >= 1, '预做动作应至少出现一次');
});
