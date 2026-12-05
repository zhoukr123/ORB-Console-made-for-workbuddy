/* 查询词外传审计（讲义 P0-1，2026-11-17） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KIND, FIELD_CLASS, hostOf, makeEvent, messageOf, createOutboundAudit,
} from '../outboundAudit.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');

test('OA-1 只取域名，不把 query 参数或路径当域名', () => {
  assert.equal(hostOf('https://api.example.com/v1/search?q=客户名'), 'api.example.com');
  assert.equal(hostOf('http://127.0.0.1:8080/x'), '127.0.0.1');
  assert.equal(hostOf(''), '(unknown)');
  assert.equal(hostOf('not a url'), '(unknown)');
});

test('OA-2 原文只折算成长度，事件里绝不出现查询词', () => {
  const ev = makeEvent({ query: '客户名 10.0.0.1 报错原文', queryLength: 21, allowed: true });
  const json = JSON.stringify(ev);
  assert.equal(ev.queryLength, 21);
  assert.equal(ev.rawOmitted, true);
  assert.ok(!json.includes('客户名'));
  assert.ok(!json.includes('10.0.0.1'));
});

test('OA-3 字段类别与允许状态都有枚举，未知类别不自由发挥', () => {
  const q = makeEvent({ allowed: true, fieldClass: 'query' });
  const u = makeEvent({ allowed: false, fieldClass: 'url', reasonCode: 'requires_user_authorization' });
  const x = makeEvent({ fieldClass: 'whatever' });
  assert.equal(q.kind, KIND);
  assert.equal(q.fieldClass, FIELD_CLASS.QUERY);
  assert.equal(q.reasonCode, 'allowed');
  assert.equal(u.fieldClass, FIELD_CLASS.URL);
  assert.equal(u.reasonCode, 'requires_user_authorization');
  assert.equal(x.fieldClass, FIELD_CLASS.QUERY, '未知类别不许落自由文本');
});

test('OA-4 messageOf 是固定字段 JSON，可直接喂 logBus', () => {
  const msg = messageOf(makeEvent({ targetHost: 'api.example.com', queryLength: 12, allowed: true }));
  const j = JSON.parse(msg);
  assert.deepEqual(Object.keys(j).sort(), [
    'allowed', 'fieldClass', 'kind', 'phase', 'queryLength', 'rawOmitted',
    'reasonCode', 'targetHost',
  ].sort());
});

test('OA-5 有界账只保留最近事件，计数不随裁剪回退', () => {
  const a = createOutboundAudit({ max: 2, now: () => 1 });
  a.record({ targetHost: 'a.example', allowed: true });
  a.record({ targetHost: 'b.example', allowed: false, reasonCode: 'stopped' });
  a.record({ targetHost: 'c.example', allowed: true });
  const s = a.snapshot();
  assert.equal(s.count, 2);
  assert.equal(s.events[0].targetHost, 'b.example');
  assert.equal(s.counts.allowed, 2);
  assert.equal(s.counts.blocked, 1);
  assert.equal(s.readOnly, true);
});

test('OA-6 桥接线：显式检索与 Agent 自决检索都记录，logBus 用 tool 类别', () => {
  assert.match(bridge, /import \* as outboundAudit from "\.\/outboundAudit\.mjs"/);
  const n = (bridge.match(/auditOutbound\(/g) || []).length;
  assert.ok(n >= 4, `至少覆盖 helper + lookup + agent lookup + api.search，实得 ${n}`);
  assert.match(bridge, /outboundLedger\.messageOf\(/);
  assert.match(bridge, /logBus\.write\(\{ category: "tool"/);
});
