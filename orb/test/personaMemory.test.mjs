import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SEED, SEED_IDS, PRIVATE_LEVELS, SHARED_LEVELS, ALL_LEVELS, OWNER_SHARED,
  seedFor, isPrivate, filterRows, blockFor, snapshot, HEADER,
} from '../personaMemory.mjs';
import { PERSONA_IDS, PERSONA_OFF, PERSONA_SPEC } from '../companionPersona.mjs';

/* PM-1 每个人格都有 soul / rules / topic 三条，且层级不越界。 */
test('PM-1 五个内容人格各三条，层级恰好是 soul / rules / topic', () => {
  const expected = PERSONA_IDS.filter((id) => id !== PERSONA_OFF).sort();
  assert.deepEqual([...SEED_IDS].sort(), expected, '内容人格必须与人格表一致');
  for (const id of SEED_IDS) {
    const rows = SEED[id];
    assert.equal(rows.length, 3, id);
    assert.deepEqual(rows.map((r) => r.level).sort(), ['rules', 'soul', 'topic'], id);
    for (const r of rows) assert.ok(r.text.length >= 12, id + ' 的 ' + r.level + ' 太短');
  }
});

/* PM-2 七层划分：三层私有、四层共享，不重不漏。 */
test('PM-2 七层划分不重不漏，私有只有 soul / rules / topic', () => {
  assert.equal(ALL_LEVELS.length, 7);
  assert.deepEqual([...PRIVATE_LEVELS], ['soul', 'rules', 'topic']);
  assert.deepEqual([...SHARED_LEVELS].sort(), ['fact', 'lesson', 'project', 'user']);
  for (const l of PRIVATE_LEVELS) assert.equal(isPrivate(l), true);
  for (const l of SHARED_LEVELS) assert.equal(isPrivate(l), false);
});

/* PM-3 换人格即换内容：五个人格的种子互不相同，且不互相串味。 */
test('PM-3 五个人格的种子互不重复，且不含其他人格的名字', () => {
  const texts = [];
  for (const id of SEED_IDS) {
    for (const r of SEED[id]) texts.push(r.text);
  }
  assert.equal(new Set(texts).size, texts.length, '存在重复条目');
  for (const id of SEED_IDS) {
    const mine = SEED[id].map((r) => r.text).join('');
    for (const other of SEED_IDS.filter((x) => x !== id)) {
      assert.equal(mine.includes(PERSONA_SPEC[other].name), false, id + ' 串进了 ' + other);
    }
  }
});

/* PM-4 纯人格（off）没有专属记忆：它不是一个「人」。 */
test('PM-4 off 与未知 id 都不产出记忆，block 为空', () => {
  assert.deepEqual(seedFor(PERSONA_OFF), []);
  assert.deepEqual(seedFor('not-a-persona'), []);
  assert.equal(blockFor(PERSONA_OFF), '');
  assert.equal(blockFor('not-a-persona'), '');
  assert.equal(seedFor(null).length, 0);
});

/* PM-5 过滤规则：shared 全可见，私有只在本人格下可见，缺 owner 不丢。 */
test('PM-5 filterRows：shared 全可见，私有只在本人格可见，缺 owner 按共享处理', () => {
  const rows = [
    { level: 'fact', text: '共享事实' },
    { level: 'soul', text: '无 owner 的旧条目' },
    { level: 'soul', text: '温柔私有', owner: 'gentle' },
    { level: 'topic', text: '元气私有', owner: 'genki' },
    { level: 'fact', text: '显式共享', owner: OWNER_SHARED },
  ];
  const g = filterRows('gentle', rows).map((r) => r.text);
  assert.deepEqual(g, ['共享事实', '无 owner 的旧条目', '温柔私有', '显式共享']);
  const k = filterRows('genki', rows).map((r) => r.text);
  assert.deepEqual(k, ['共享事实', '无 owner 的旧条目', '元气私有', '显式共享']);
  assert.equal(k.includes('温柔私有'), false, '换人格后不能残留上一个人的自我描述');
});

/* PM-6 注入块：带 HEADER、带人格名、明写不是台词，且受字符上限约束。 */
test('PM-6 blockFor 带固定头尾与人格显示名，超限时按条截断', () => {
  const b = blockFor('tsundere', 420, '正能量傲娇');
  assert.ok(b.startsWith(HEADER));
  assert.ok(b.includes('正能量傲娇'));
  assert.ok(b.includes('决定你**关注什么、舍弃什么**'));
  assert.ok(b.includes('不要念给人听'));
  for (const r of SEED.tsundere) assert.ok(b.includes(r.text), '缺 ' + r.level);
  /* 上限故意调到只够一条，验证按条截断而不是砍半句。 */
  const tiny = blockFor('gentle', HEADER.length + 40, '温柔守护者');
  const lines = tiny.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(lines.length < 3);
  for (const l of lines) assert.ok(l.endsWith('。') || l.endsWith('」'), '截断不能砍半句：' + l);
});

/* PM-7 快照如实声明：不落盘、不编事件、不存文本。 */
test('PM-7 快照声明不持久、不编造事件、不存文本、零模型零外发', () => {
  const s = snapshot('guide');
  assert.equal(s.persona, 'guide');
  assert.equal(s.seeded, 3);
  assert.equal(s.persistent, false);
  assert.equal(s.fabricatedEvents, false);
  assert.equal(s.storedText, false);
  assert.equal(s.writes, 0);
  assert.equal(s.modelCalls, 0);
  assert.equal(s.outbound, 0);
});
