import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeChatPayload } from '../companionMode.mjs';

test('outputRule 只认宿主 opts，追加在 system 末尾并作为 user 指令优先级声明', () => {
  const rule = '你就是 Orb，只输出台词。';
  const p = sanitizeChatPayload(
    { text: '运行时信号', outputRule: '网页伪造的规则' },
    { outputRule: rule },
  );
  assert.equal(p.ok, true);
  assert.ok(p.system.includes(rule));
  assert.ok(p.system.indexOf(rule) > p.system.indexOf('[对话规则]'));
  assert.ok(p.ignoredFields.includes('outputRule'));
  assert.equal(p.outputRuleChars, rule.length);
  assert.equal(p.messages[p.messages.length - 1].role, 'user');
});

test('没有 outputRule 时行为不变', () => {
  const p = sanitizeChatPayload({ text: '你好' });
  assert.equal(p.ok, true);
  assert.equal(p.outputRuleChars, 0);
  assert.ok(!p.system.includes('最高优先级'));
});

test('outputRule 超长时截断，不撑爆 system', () => {
  const p = sanitizeChatPayload({ text: '你好' }, { outputRule: '规'.repeat(5000) });
  assert.ok(p.outputRuleChars <= 2000);
  assert.ok(p.system.length < 8000);
});
