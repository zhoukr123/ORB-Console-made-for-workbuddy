/* 位置槽位（2026-11-16）
 *
 * 锁死三件事：
 *   ① 只有用户主动问天气/附近/路线且「关于你」里没有城市时，才问一句；
 *   ② 回答只压成城市级草稿，详细地址/不想说/拒绝都不落；
 *   ③ 城市不进入用户模型的偏好/身份推断，只能作为记忆资料在被问到时召回。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CITY_FACT_KEY, CITY_TITLE, memoryDraft, normalizeCity, extractCity,
  isLocationQuery, cityFromRows, decide,
} from '../locationSlot.mjs';
import { createUserModelView } from '../userModelView.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const desktop = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

test('LS-1 只有位置依赖的问题才命中触发词', () => {
  assert.equal(isLocationQuery('今天天气怎么样'), true);
  assert.equal(isLocationQuery('附近有什么好逛的'), true);
  assert.equal(isLocationQuery('从这儿怎么走'), true);
  assert.equal(isLocationQuery('你在吗'), false);
  assert.equal(isLocationQuery('帮我写个函数'), false);
});

test('LS-2 城市解析：我在杭州 / 杭州市 / 浙江杭州 → 杭州；拒绝和天气句不误收', () => {
  assert.equal(normalizeCity('杭州市'), '杭州');
  assert.equal(normalizeCity('浙江杭州'), '杭州');
  assert.equal(extractCity('我在杭州').city, '杭州');
  assert.equal(extractCity('杭州').city, '杭州');
  assert.equal(extractCity('我住在杭州市西湖区').city, '杭州');
  assert.equal(extractCity('杭州天气怎么样'), null);
  assert.equal(extractCity('不想说'), null);
  assert.equal(extractCity('别记'), null);
});

test('LS-3 记忆草稿只到城市级，不带地址/坐标', () => {
  const m = memoryDraft('杭州市西湖区文三路');
  assert.equal(m.level, 'user');
  assert.equal(m.fact_key, CITY_FACT_KEY);
  assert.equal(m.title, CITY_TITLE);
  assert.equal(m.content, '杭州');
  assert.ok(!JSON.stringify(m).includes('文三路'));
  assert.ok(!JSON.stringify(m).includes('西湖区'));
});

test('LS-4 只从 user 层固定业务键读城市', () => {
  const rows = [
    { id: 'a', level: 'fact', title: CITY_TITLE, text: '杭州' },
    { id: 'b', level: 'user', title: '别的', text: '杭州' },
    { id: 'c', level: 'user', title: CITY_TITLE, text: '杭州市', factKey: CITY_FACT_KEY },
  ];
  assert.deepEqual({ ...cityFromRows(rows) }, { city: '杭州', rowId: 'c' });
});

test('LS-5 缺城市 → ask；已有城市 → use，不重复问', () => {
  const ask = decide({ text: '今天天气怎么样', rows: [], at: 1000 });
  assert.equal(ask.mode, 'ask');
  assert.match(ask.question, /城市|哪儿/);
  assert.equal(ask.pending.original, '今天天气怎么样');

  const use = decide({
    text: '今天天气怎么样',
    rows: [{ level: 'user', title: CITY_TITLE, text: '杭州', factKey: CITY_FACT_KEY }],
    at: 1000,
  });
  assert.equal(use.mode, 'use');
  assert.equal(use.city, '杭州');
});

test('LS-6 回答城市 → remember，只回草稿和原问题；下一句拒绝 → cancel', () => {
  const ask = decide({ text: '附近有什么好逛的', rows: [], at: 1000 });
  const remember = decide({
    text: '我在杭州', rows: [], pending: ask.pending, at: 2000,
  });
  assert.equal(remember.mode, 'remember');
  assert.equal(remember.city, '杭州');
  assert.equal(remember.original, '附近有什么好逛的');
  assert.equal(remember.memory.fact_key, CITY_FACT_KEY);

  const cancel = decide({ text: '不想说', rows: [], pending: ask.pending, at: 2000 });
  assert.equal(cancel.mode, 'cancel');
  assert.equal(cancel.memory, undefined);
});

test('LS-7 忘掉城市 → forget；没存过 → none；不产生写入', () => {
  const rows = [{ id: 'c', level: 'user', title: CITY_TITLE, text: '杭州', factKey: CITY_FACT_KEY }];
  const forget = decide({ text: '忘掉我的城市', rows, at: 1000 });
  assert.equal(forget.mode, 'forget');
  assert.equal(forget.rowId, 'c');
  assert.equal(forget.writes, 0);

  const none = decide({ text: '忘掉我的城市', rows: [], at: 1000 });
  assert.equal(none.mode, 'none');
  assert.equal(none.modelCalls, 0);
});

test('LS-8 城市行不进入用户模型的偏好/身份推断', () => {
  const view = createUserModelView();
  const p = view.project([
    { level: 'user', title: '常驻城市', text: '杭州', factKey: CITY_FACT_KEY, createdAt: 1 },
    { level: 'user', title: '喜欢短句', text: '别啰嗦', factKey: 'user:style', createdAt: 2 },
  ], 1000);
  assert.deepEqual([...p.preferences], ['喜欢短句']);
  assert.equal(p.storedPII, false);
  assert.ok(p.forbidden.includes('年龄 / 性别 / 职业 / 地域等身份属性'));
});

test('LS-9 桥提供只读槽位端点；前端走 memoryAdd 并补答原问题', () => {
  assert.match(bridge, /\/api\/companion\/location\/slot/);
  assert.match(bridge, /decideLocationSlot\(\{ text, rows: memoryView\.currentRows\(\), pending/);
  assert.match(bridge, /const docs = rows\.filter\(\(r\) => !isCityRow\(r\)\)/,
    '城市不能进通用召回，只能在位置问题里按需注入');
  assert.match(bridge, /\[位置 · 用户自述\]/);
  assert.match(desktop, /\/api\/companion\/location\/slot/);
  assert.match(desktop, /memoryAddApi\(s\.memory\)/);
  assert.match(desktop, /beginChat\(merged, base, persona, true\)/);
  assert.match(desktop, /（补充：我在/);
});

test('LS-10 at=0 是合法的槽位时间戳，不能被 falsy 判掉', () => {
  const first = decide({ text: '今天天气怎么样', rows: [], at: 0 });
  assert.equal(first.mode, 'ask');
  assert.equal(first.pending.at, 0);
  const answered = decide({ text: '我在杭州', rows: [], pending: first.pending, at: 5 });
  assert.equal(answered.mode, 'remember');
  assert.equal(answered.city, '杭州');
  /* 超过 TTL 之后 pending 作废，不能把旧问句接上 */
  const expired = decide({ text: '我在杭州', rows: [], pending: first.pending, at: 30 * 60 * 1000 });
  assert.equal(expired.mode, 'none');
});
