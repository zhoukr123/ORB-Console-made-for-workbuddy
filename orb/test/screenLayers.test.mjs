/* 屏幕三层断点诊断（2026-11-16）
 *
 * 用户原话：「他人说当前看到我的屏幕，读不出可用文字，这是为什么？」
 * 读屏是三层阶梯，每层的失败原因与可采取的行动完全不同：
 *   L0 UIA  —— 自绘界面根本没有文本结构（本机实测 no-text-pattern 是常态）
 *   L1 OCR  —— 8 秒最小间隔，常常是「这次没到点」而不是坏了
 *   L2 视觉 —— 唯一要配东西的一层（设置 › 视觉），没配就永远空
 * 三层同时空时，旧实现只留一句「没读出可用文字」，模型于是编「没有权限」。
 * 这里把「哪层断了、为什么、下一步」钉死：
 *   SL-1..4  单层归因（含未知原因不吞）
 *   SL-5..9  诊断判定：全失败 / 有层没试 / 该先动哪层 / 边界话术
 *   SL-10..  explain 只说事实；snapshot 声明零采帧零模型
 *   SL-15..  接线：前端上报、桥判定、注入文案带断点、打包清单
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LAYERS, LAYER_INFO, CODE, classifyAttempt, reasonOf, diagnose, explain, snapshot,
} from '../screenLayers.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

/* ---------------- 单层归因 ---------------- */

test('SL-1 三层顺序固定：UIA → OCR → 视觉（便宜到贵）', () => {
  assert.deepEqual([...LAYERS], ['uia', 'ocr', 'vlm']);
  assert.equal(LAYER_INFO.vlm.needsConfig, true);
  assert.equal(LAYER_INFO.uia.needsConfig, false);
});

test('SL-2 UIA 的 no-text-pattern 归到「没有结构」，不归到 error', () => {
  const r = reasonOf('no-text-pattern');
  assert.equal(r.code, CODE.NO_STRUCTURE);
  assert.match(r.text, /不提供可读的文本结构/);
});

test('SL-3 OCR 的 throttled 归到「没到间隔」，不许读成失败', () => {
  const r = reasonOf('throttled');
  assert.equal(r.code, CODE.THROTTLED);
  assert.match(r.text, /没到最小间隔/);
});

test('SL-4 未知原因不吞：按 error 处理并把原文带出来（可排查）', () => {
  const r = reasonOf('error: HTTP 429 too many requests');
  assert.equal(r.code, CODE.ERROR);
  assert.match(r.text, /HTTP 429/);
  assert.ok(r.text.length <= 100, '原文要截短，别把整段堆栈塞进上下文');
  assert.equal(reasonOf('').code, CODE.UNKNOWN);
});

/* ---------------- 诊断判定 ---------------- */

test('SL-5 三层全失败：逐层给原因，并指出最该先动的一层', () => {
  const d = diagnose({ layers: [
    { layer: 'uia', ok: false, reason: 'no-text-pattern' },
    { layer: 'ocr', ok: false, reason: 'no-text' },
    { layer: 'vlm', ok: false, reason: 'no-slot' },
  ] });
  assert.equal(d.verdict, 'all-failed');
  assert.equal(d.won, null);
  assert.deepEqual([...d.failedLayers], ['uia', 'ocr', 'vlm']);
  /* 没配视觉模型是唯一「配一下就能修好」的断点 → 必须排第一 */
  assert.equal(d.blocking, 'vlm');
  assert.match(d.hint, /设置 › 视觉/);
});

test('SL-6 OCR 只是没到窗口：优先让等 OCR，而不是让用户去配模型', () => {
  const d = diagnose({ layers: [
    { layer: 'uia', ok: false, reason: 'no-text-pattern' },
    { layer: 'ocr', ok: false, reason: 'throttled' },
    { layer: 'vlm', ok: false, reason: 'budget' },
  ] });
  assert.equal(d.blocking, 'ocr');
  assert.match(d.hint, /8 秒/);
});

test('SL-7 UIA 没结构且 OCR 根本没试：blocking 指向 OCR（该落的那层没落）', () => {
  const d = diagnose({ layers: [
    { layer: 'uia', ok: false, reason: 'no-text-pattern' },
    { layer: 'ocr', ok: false, reason: 'skipped' },
  ] });
  assert.equal(d.blocking, 'ocr');
  assert.equal(d.attempts.length, 2);
  assert.equal(d.attempts[1].code, CODE.SKIPPED);
});

test('SL-8 同一层报多次只留最后一次（OCR 重试不该被读成多个断点）', () => {
  const d = diagnose({ layers: [
    { layer: 'ocr', ok: false, reason: 'throttled' },
    { layer: 'ocr', ok: false, reason: 'no-text' },
  ] });
  assert.equal(d.attempts.length, 1);
  assert.equal(d.attempts[0].reason, 'no-text');
});

test('SL-9 有层成功：verdict=won，blocking 为空（不该再劝用户配东西）', () => {
  const d = diagnose({ layers: [
    { layer: 'uia', ok: false, reason: 'no-text-pattern' },
    { layer: 'ocr', ok: true, reason: '' },
  ] });
  assert.equal(d.verdict, 'won');
  assert.equal(d.won, 'ocr');
  assert.equal(d.blocking, null);
  assert.equal(d.hint, '让用户截个图或把文字贴过来，比自己反复试便宜。');
});

test('SL-10 一条都没报：verdict=nobody-tried，不许伪装成「全失败」', () => {
  const d = diagnose({ layers: [] });
  assert.equal(d.verdict, 'nobody-tried');
  assert.equal(d.attempts.length, 0);
  assert.match(explain(d), /没有任何一层真正去读过屏幕/);
});

/* ---------------- 话术 ---------------- */

test('SL-11 边界话术钉死：不许把「读不到文字」讲成「没有权限」', () => {
  const d = diagnose({ layers: [{ layer: 'vlm', ok: false, reason: 'no-slot' }] });
  assert.match(d.boundary, /不是「没有权限」/);
  assert.match(d.boundary, /授权是开着的/);
});

test('SL-12 explain 只说事实：逐层列出「层名：原因」', () => {
  const s = explain(diagnose({ layers: [
    { layer: 'uia', ok: false, reason: 'no-text-pattern' },
    { layer: 'ocr', ok: false, reason: 'throttled' },
    { layer: 'vlm', ok: false, reason: 'no-slot' },
  ] }));
  assert.match(s, /L0 UIA 无障碍文本/);
  assert.match(s, /不提供可读的文本结构/);
  assert.match(s, /L1 本地 OCR：没到最小间隔/);
  assert.match(s, /L2 视觉模型：没配置视觉模型/);
});

test('SL-13 snapshot 声明零采帧 / 零模型调用 / 零写盘', () => {
  const s = snapshot(diagnose({ layers: [{ layer: 'ocr', ok: false, reason: 'no-text' }] }));
  assert.equal(s.captures, 0);
  assert.equal(s.modelCalls, 0);
  assert.equal(s.writes, 0);
  assert.equal(s.empty, false);
  assert.equal(snapshot(null).empty, true);
});

/* ---------------- 接线 ---------------- */

test('SL-14 前端三层都回 { text, reason }，不再只回空串', () => {
  const cm = read('desktop/companionMode.js');
  assert.match(cm, /return \{ text: trimText\(stx\.text, 240\), reason: '' \}/, 'UIA 命中要带 text');
  assert.match(cm, /reason: String\(\(stx && stx\.reason\) \|\| 'uia-empty'\)/, 'UIA 失败要带该层自己的 reason');
  assert.match(cm, /return Promise\.resolve\(\{ text: '', reason: 'throttled' \}\)/, 'OCR 没到间隔要单独标');
  assert.match(cm, /reason: \/没有可用的视觉模型\/\.test\(msg\) \? 'no-slot'/, '视觉没配要单独标');
  assert.match(cm, /reportLayers\(attempts, won, ''\)/, 'describeFrame 跑完要上报诊断');
});

test('SL-15 桥有判定端点与内存态，且先查屏幕授权', () => {
  const b = read('bridge.mjs');
  assert.match(b, /let lastScreenDiagnosis = null;/);
  assert.match(b, /from "\.\/screenLayers\.mjs"/);
  assert.match(b, /"\/api\/companion\/life\/observe\/diagnose" && req\.method === "POST"/);
  assert.match(b, /"\/api\/companion\/life\/observe\/diagnose" && req\.method === "GET"/);
  /* POST 必须先过授权：未授权时连诊断都不收，与 evidence/plan 两个出口口径一致 */
  const post = b.slice(b.indexOf('"/api/companion/life/observe/diagnose" && req.method === "POST"'));
  const head = post.slice(0, 700);
  assert.match(head, /loadObservePrefs\(\)\[OBSERVE_SCOPE\.SCREEN\] !== OBSERVE_MODE\.AUTO/);
  assert.match(head, /code: "no-grant"/);
});

test('SL-16 空证据的注入文案带具体断点，且仍保留原来的诚实边界句', () => {
  const b = read('bridge.mjs');
  assert.match(b, /这一屏没读出可用文字/);
  assert.match(b, /三层逐条结果：' \+ explainScreenLayers\(diag\)/);
  assert.match(b, /diag\.boundary/);
  assert.match(b, /可以告诉他下一步：' \+ diag\.hint/);
});

test('SL-17 打包清单登记 screenLayers.mjs（漏登记 = 只炸便携版）', () => {
  assert.match(read('pack.cjs'), /'screenLayers\.mjs'/);
});
