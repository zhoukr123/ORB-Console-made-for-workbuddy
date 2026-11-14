/* 屏幕观察 L0 优先 · 视觉闸门回归（2026-11-12）。
 *
 * PART C 的另一条落地线：伴侣态「看屏幕」从「逢帧必截图 + 必调视觉模型」
 * 改为 L0 结构化文本（UIA DocumentRange）优先，只有拿不到才落视觉。
 * 这里把四条链路一起钉死：脚本 / IPC / preload / 伴侣态分流。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const ps1 = read('desktop/uia-screen-text.ps1');
const main = read('desktop/main.js');
const preload = read('desktop/preload.js');
const cm = read('desktop/companionMode.js');

test('L0-S1 屏幕文本脚本存在且走 UIA DocumentRange 而非 OCR', () => {
  assert.ok(fs.existsSync(path.join(ORB, 'desktop/uia-screen-text.ps1')), 'uia-screen-text.ps1 必须存在');
  assert.ok(ps1.includes('GetForegroundWindow'), '必须取前台窗口句柄');
  assert.ok(ps1.includes('FromHandle'), '必须 FromHandle 拿窗口根元素');
  assert.ok(ps1.includes('DocumentRange') && ps1.includes('GetText'), '必须读 TextPattern.DocumentRange 整篇文本');
  assert.ok(ps1.includes('{"ok":true,"text":'), '命中必须回 {ok,text}');
  assert.ok(ps1.includes('{"ok":false,"reason":'), '读不到必须回 {ok:false,reason} 而非抛');
  assert.ok(!ps1.includes('Tesseract') && !ps1.includes('ocrOnce') && !ps1.includes('ocrViaBridge'),
    'L0 脚本本身不调 OCR 引擎');
});

test('L0-S2 主进程注册 screen-ax-text 通道 + 共享函数', () => {
  assert.ok(main.includes('async function uiaScreenText()'), '必须有 uiaScreenText 共享函数');
  assert.ok(main.includes('safeHandle("screen-ax-text"'), '必须注册 screen-ax-text IPC');
  assert.ok(main.includes('uia-screen-text.ps1'), 'IPC 必须调用屏幕文本脚本');
});

test('L0-S3 preload 暴露 screenAxText 入口', () => {
  assert.ok(preload.includes('screenAxText: () => ipcRenderer.invoke("screen-ax-text")'),
    '必须暴露 screenAxText 调用');
});

test('L0-S4 伴侣态 describeFrame 结构化优先 + 视觉闸门计数', () => {
  // L0 先验：describeFrame 必须先试 screenAxText，命中记 structured
  assert.ok(cm.includes('orb.screenAxText().then'), 'describeFrame 必须优先调 screenAxText');
  assert.ok(cm.includes('visionGate.record(layer)'), '命中某一层必须记该层');
  assert.ok(/else this\.structured \+= 1;/.test(cm), '非 ocr / 非 vision 的层归到 structured');
  // 视觉兜底只在前面几层拿不到时走，且记 vision
  assert.ok(cm.includes('function visionFallback(v, t)'), '必须有 visionFallback 兜底');
  assert.ok(cm.includes("visionGate.record('vision')"), '视觉兜底必须记 vision');
  // 三层阶梯的顺序写死在代码里（2026-11-13 加 OCR 中间层）
  assert.ok(cm.includes("['uia', 'ocr', 'vlm']"), '三层阶梯顺序必须是 UIA → OCR → VLM');
  // 闸门统计暴露到自检接口
  assert.ok(cm.includes('visionGate: Object.freeze({ vision: visionGate.vision, structured: visionGate.structured, ocr: visionGate.ocr })'),
    'getObserve 必须暴露 visionGate 计数（含 ocr）');
});
