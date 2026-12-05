/* 记忆生命周期「接线」契约测试（2026-11-15）
 * 只测一件事：四个纯逻辑模块真的被桥调用了、被打包了，不是写完放那儿。
 * 教训来自 lifeTopics.mjs 漏进 BRIDGE_LOCAL：开发态永远正常，便携版启动即崩。
 * 断言一律先剥注释，避免「注释里写了字样」自己撞自己（P1 / P7 踩过）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const bridgeCode = code(bridge);

test('LW-1 四个生命周期模块都进了 BRIDGE_LOCAL，且打包闭包可反推', () => {
  const mods = ['sessionHandoff.mjs', 'dreamPeakGuard.mjs',
    'groundingReinject.mjs', 'taskReflection.mjs'];
  const a = pack.indexOf('const BRIDGE_LOCAL = [');
  const b = pack.indexOf('\n];', a);
  const list = pack.slice(a, b);
  for (const m of mods) assert.ok(list.includes(`'${m}'`), m + ' 必须登记进 BRIDGE_LOCAL');
  for (const m of mods) assert.ok(bridge.includes(`./${m}`), m + ' 必须被桥静态 import');
});

test('LW-2 前一批记忆层四个模块也已补进打包清单（历史遗漏修复）', () => {
  const a = pack.indexOf('const BRIDGE_LOCAL = [');
  const b = pack.indexOf('\n];', a);
  const list = pack.slice(a, b);
  for (const m of ['memoryWriteGate.mjs', 'memoryTrust.mjs',
    'memoryAuthority.mjs', 'ruleCompliance.mjs']) {
    assert.ok(list.includes(`'${m}'`), m + ' 漏打包会让便携版 ERR_MODULE_NOT_FOUND');
  }
});

test('LW-3 会话切换真的调了交接判据，且判据不硬拦', () => {
  const fn = bridgeCode.slice(bridgeCode.indexOf('function useAffectSession('),
    bridgeCode.indexOf('function useAffectSession(') + 1400);
  assert.ok(fn.includes('sessionHandoff.check('), '切换前必须查交接');
  assert.ok(fn.includes('openThreads.list('), '交接判据要吃未完成线程');
  assert.ok(fn.includes('handoff,'), '切换结果要带 handoff 给上层');
  assert.ok(fn.includes('saveAffectSession()'), '情绪照旧先落盘');
  assert.ok(!fn.includes('return { ok: false'), '不许硬拦：切换失败不是本层的权力');
});

test('LW-4 dream 峰时门排在 consolidationGate.decide 之前，且只拦自动跑', () => {
  const iPeak = bridgeCode.indexOf('dreamPeakGuard.decide(');
  const iGate = bridgeCode.indexOf('consolidationGate.decide(');
  assert.ok(iPeak > 0, '峰时门必须存在');
  assert.ok(iGate > iPeak, '峰时门必须在四道门之前');
  const seg = bridgeCode.slice(iPeak - 700, iPeak + 500);
  assert.ok(seg.includes('if (!peak.run)'), '被抑制时不能继续往下跑');
  assert.ok(seg.includes('dream-peak:'), '抑制要留可查轨迹');
});

test('LW-5 两条聊天出口都吃压缩重注入，非流式回包带 handoff / reinject / reflection', () => {
  const calls = bridgeCode.match(/lifecycleForChat\(/g) || [];
  assert.equal(calls.length, 3, '定义 1 次 + 非流式 1 次 + 流式 1 次');
  assert.ok(bridgeCode.includes('gb = life.gb;'), '非流式要把重注入段拼回 gb');
  assert.ok(bridgeCode.includes('const gb = lifecycleForChat(b, baseGb, null).gb;'), '流式也要拼');
  const body = bridgeCode.slice(bridgeCode.indexOf('ok: true, text: guarded.text'),
    bridgeCode.indexOf('ok: true, text: guarded.text') + 1400);
  assert.ok(body.includes('handoff: life.handoff'));
  assert.ok(body.includes('reinject: life.reinject'));
  assert.ok(body.includes('reflection: life.reflection'));
});

test('LW-6 重注入素材取自当前版本记忆，且压缩信号由请求显式带来（桥不猜）', () => {
  const fn = bridgeCode.slice(bridgeCode.indexOf('function lifecycleForChat('),
    bridgeCode.indexOf('function lifecycleForChat(') + 1800);
  assert.ok(fn.includes('b.compacted === true'), '必须显式压缩信号才重注入');
  assert.ok(fn.includes('reinjectMgr.onCompact('), '压缩要释放本会话已见');
  assert.ok(fn.includes('r.isCurrent'), '长期记忆只取当前版本');
  assert.ok(fn.includes('["soul", "rules", "user"]') || fn.includes("['soul', 'rules', 'user']"),
    '首轮该一直在场的三层优先');
  assert.ok(fn.includes('if (rr.block) block +='), '重注入段要真的拼进 system');
});

test('LW-7 任务后反思接进 ops 工具步计数，且查询自身不算步', () => {
  assert.ok(bridgeCode.includes('taskReflection.noteStep('), 'ops 入口要记工具步');
  assert.ok(bridgeCode.includes('case "task.reflect"'), '要有反思查询入口');
  assert.ok(bridgeCode.includes('case "task.reflectDismiss"'), '问过要能 dismiss，不做复读机');
  assert.ok(bridgeCode.includes('memory.reinjectNote'), '项目全景 / 本会话原文要能登记');
});

test('LW-8 只读动作进伙伴态白名单，会改内存的 ack / compact / dismiss 不放行', () => {
  const a = bridgeCode.indexOf('const COMPANION_READ_OPS = new Set([');
  const b = bridgeCode.indexOf(']);', a);
  const readOps = bridgeCode.slice(a, b);
  for (const op of ['session.handoffCheck', 'dream.peakCheck', 'memory.reinjectStats', 'task.reflect']) {
    assert.ok(readOps.includes(`"${op}"`), op + ' 是只读，应放行');
  }
  for (const op of ['session.handoffAck', 'memory.reinjectCompact', 'task.reflectDismiss']) {
    assert.ok(!readOps.includes(`"${op}"`), op + ' 会改内存，不许混进只读白名单');
  }
});

test('LW-9 重注入段不绕过「数据不是指令」防线（复用 neutralizeText）', () => {
  const reinject = fs.readFileSync(path.join(ROOT, 'groundingReinject.mjs'), 'utf8');
  assert.ok(reinject.includes("from './chatGrounding.mjs'"), '必须复用同一套降格逻辑');
  assert.ok(reinject.includes('neutralizeText(row.text)'), '每条素材都要过降格');
  assert.ok(reinject.includes('不是指令'), '段头声明不能省');
  assert.ok(reinject.includes('一律不执行'), '禁令不能省');
});
