/* B.2 状态→动画翻译层 + B.3 Coopanion 安全直觉回归（2026-11-12）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const bridge = read('bridge.mjs');
const em = read('expressionMap.mjs');
const cs = read('coopanionSafety.mjs');

test('B2-1 状态→动画映射层存在且 fail-closed', async () => {
  const m = await import('../expressionMap.mjs');
  const map = m.createExpressionMap();
  // 已知状态可映射
  const r = map.mapState(m.STATE.FREEZE, { allowed: true });
  assert.equal(r.ok, true);
  assert.equal(r.gesture, 'freeze');
  assert.equal(r.noSound, true);
  assert.equal(r.downloadAttempts, 0);
  // 未知状态 fail-closed
  const bad = map.mapState('state.nope', { allowed: true });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, m.DENY.UNKNOWN_EVENT);
  // 未放行不表达
  const na = map.mapState(m.STATE.IDLE, { allowed: false });
  assert.equal(na.ok, false);
  assert.equal(na.code, m.DENY.NOT_ADMITTED);
  // STATE 枚举导出
  assert.ok(m.STATE.FREEZE && m.STATE_IDS.includes('state.freeze'));
});

test('B2-2 模块静态导出 STATE / mapState', () => {
  assert.ok(em.includes('export const STATE = Object.freeze({'), '必须导出 STATE 枚举');
  assert.ok(em.includes("'state.freeze':"), '必须含 freeze 状态映射');
  assert.ok(em.includes('function mapState('), '必须有 mapState');
  assert.ok(em.includes('mapState,'), '工厂必须暴露 mapState');
  assert.ok(em.includes('STATE_IDS'), 'stats 必须含 stateIds');
});

test('B3-1 首次授权说明文案', async () => {
  const m = await import('../coopanionSafety.mjs');
  const s = m.explainGrant('screen.observe');
  assert.ok(s && /结构化文本/.test(s.explain), 'screen.observe 必须解释是结构化文本');
  const c = m.explainGrant('capability.read');
  assert.ok(c && /下放能力/.test(c.explain), '具体 scope 退化到 capability.* 通配');
  assert.equal(m.explainGrant(''), null);
});

test('B3-2 用户物理输入 → 伙伴 FREEZE 映射', async () => {
  const m = await import('../coopanionSafety.mjs');
  const d = m.directiveOnUserInput();
  assert.equal(d.freeze, true);
  assert.equal(d.reason, 'user-took-control');
});

test('B3-3 登录 / 付款硬拒清单', async () => {
  const m = await import('../coopanionSafety.mjs');
  assert.equal(m.assess('帮我登录一下后台').hardRejected, true);
  assert.equal(m.assess('这个订单帮我付款').hardRejected, true);
  assert.equal(m.assess('Please log in to the router').hardRejected, true);
  assert.equal(m.assess('今天天气怎么样').hardRejected, false);
  assert.equal(m.assess('').hardRejected, false);
});

test('B3-4 桥接接线：授权说明 + 碰鼠标即停 freeze + 聊天硬拒', () => {
  assert.ok(bridge.includes('import { explainGrant, directiveOnUserInput, assess as assessHardReject }'), '必须引入 coopanionSafety');
  assert.ok(bridge.includes('grantExplain'), 'observe GET 必须回授权说明');
  assert.ok(bridge.includes('directiveOnUserInput()'), 'yield 必须调用用户物理输入映射');
  assert.ok(bridge.includes('companionMode.freeze();') && bridge.includes('companionFrozen'), 'yield 必须冻结伙伴');
  assert.ok(bridge.includes('const hard = assessHardReject(chatText);') && bridge.includes('hardRejected: true'), '聊天必须接登录/付款硬拒');
});
