/* 附件批量有界并发（2026-11-23）
 *
 * 用户反馈：发多个附件要等很久，且期间没反馈。上一轮修了「即时反馈」，
 * 本轮修「真的等得久」—— 两态都在前端逐个 await 探针 / 视觉 / 抓取。
 *
 * 本测试分两组：
 *   AP-1..5  纯函数行为：并发峰值、顺序保证、部分失败、上限 clamp、空输入
 *   AP-6..9  接线锁：script 加载顺序、pack 登记、两态都用上且保留串行兜底、
 *            OCR 扫描件队列仍故意串行（防视觉账单同一秒翻三倍，不能顺手改掉）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');
const AP = require(path.join(ORB, 'desktop', 'attachParallel.js'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 纯函数行为 ---------------- */

test('AP-1 默认并发 3：峰值不超过 3，且确实并行而非逐个', async () => {
  const items = [0, 1, 2, 3, 4, 5, 6];
  let active = 0, peak = 0;
  const out = await AP.mapLimit(items, undefined, async (v) => {
    active++; peak = Math.max(peak, active);
    await delay(10);
    active--;
    return v * 2;
  });
  assert.equal(peak, AP.DEFAULT_LIMIT, '7 个任务应吃满默认 3 路并发，但不是无限并发');
  assert.deepEqual(out, [0, 2, 4, 6, 8, 10, 12]);
});

test('AP-2 完成先后打乱，输出仍与输入同序', async () => {
  /* 0 最慢、2 最快：若按完成顺序 push，结果会是 [2,1,0]。 */
  const out = await AP.mapLimit([0, 1, 2], 3, async (v) => {
    await delay((3 - v) * 15);
    return 'v' + v;
  });
  assert.deepEqual(out, ['v0', 'v1', 'v2'], '伙伴态 文档→链接→图片 分组顺序靠这个保证');
});

test('AP-3 单个任务抛错只落 null，不阻断其它附件', async () => {
  const out = await AP.mapLimit([0, 1, 2, 3], 2, async (v) => {
    if (v === 1) throw new Error('boom');
    return v;
  });
  assert.deepEqual(out, [0, null, 2, 3]);
});

test('AP-4 limit 覆盖生效并 clamp 到 [1, 6]', async () => {
  async function peakWith(limit) {
    let active = 0, peak = 0;
    await AP.mapLimit(Array.from({ length: 9 }, (_, i) => i), limit, async () => {
      active++; peak = Math.max(peak, active);
      await delay(8);
      active--;
    });
    return peak;
  }
  assert.equal(await peakWith(10), AP.MAX_LIMIT, '超过上限要 clamp，防止一次选一堆把 IO 打满');
  assert.equal(await peakWith(1), 1, '显式 1 = 串行仍支持');
  assert.equal(await peakWith(0), AP.DEFAULT_LIMIT, '无效值回落默认，不能变成无限并发');
});

test('AP-5 空输入/非数组直接返回空，不调 worker', async () => {
  let called = 0;
  const w = () => { called++; return 1; };
  assert.deepEqual(await AP.mapLimit([], 3, w), []);
  assert.deepEqual(await AP.mapLimit(null, 3, w), []);
  assert.equal(called, 0);
});

/* ---------------- 接线锁 ---------------- */

const html = read('desktop/panel.html');
const cm = read('desktop/companionMode.js');
const pack = read('pack.cjs');

test('AP-6 面板在 companionMode.js 之前加载并发 UMD', () => {
  const i = html.indexOf('<script src="attachParallel.js"></script>');
  assert.ok(i > 0, 'panel.html 没加载 attachParallel.js');
  assert.ok(i < html.indexOf('<script src="companionMode.js"></script>'),
    '两态都用它，必须在 companionMode.js 之前加载');
});

test('AP-7 便携版清单已登记（闭包算不到，漏登记 = 便携版退回串行）', () => {
  assert.match(pack, /'attachParallel\.js'/, 'pack.cjs 缺文件会让便携版丢掉并发能力');
});

test('AP-8 助理态 ensureProbed 走并发且保留串行兜底；OCR 仍故意串行', () => {
  const from = html.indexOf('async function ensureProbed');
  assert.ok(from > 0, '找不到 ensureProbed');
  const to = html.indexOf('/* ---------------- 扫描件兜底', from);
  const fn = html.slice(from, to);
  assert.match(fn, /window\.OrbAttachParallel/, '助理态要用共享并发工具');
  assert.match(fn, /P\.mapLimit\(todo, undefined, probeOne\)/, '探针任务交给 mapLimit');
  assert.match(fn, /for \(const f of todo\) await probeOne\(f\)/, 'UMD 缺席时退回原串行，不让附件发不出去');
  const ocr = html.slice(to, html.indexOf('function ocrScannedPdfsNow', to));
  assert.match(ocr, /ocrChain = ocrChain\.then\(run, run\)/,
    'OCR 扫描件转图是故意串行（防视觉账单同一秒翻三倍），不能顺手改成并发');
});

test('AP-9 伙伴态三类附件统一并发，分组次序与串行版一致，链接仍不读盘', () => {
  const from = cm.indexOf('async function companionAttachBlock');
  assert.ok(from > 0, '找不到 companionAttachBlock');
  const to = cm.indexOf('/* 2026-11-20：用户文本里直接贴的本地绝对路径', from);
  const fn = cm.slice(from, to);
  assert.match(fn, /window\.OrbAttachParallel/, '伙伴态要用共享并发工具');
  assert.match(fn, /P\.mapLimit\(tasks, undefined, function \(task\) \{ return task\(\); \}\)/,
    '三类任务统一走有界并发，总上限含视觉与网页抓取');
  assert.match(fn, /docs\.forEach[\s\S]*links\.forEach[\s\S]*imgs\.forEach/,
    '任务按 文档→链接→图片 收集，输出分组与旧串行版一致');
  assert.match(fn, /for \(var t = 0; t < tasks\.length; t\+\+\) lines\.push\(await tasks\[t\]\(\)\)/,
    'UMD 缺席时退回原串行');
  const linkFrom = fn.indexOf('async function linkLine');
  const linkTo = fn.indexOf('async function imageLine', linkFrom);
  assert.ok(linkFrom > 0 && linkTo > linkFrom, '找不到 linkLine/imageLine');
  assert.doesNotMatch(fn.slice(linkFrom, linkTo), /probe\(/, '链接是 URL，绝不能走 readFile 探针');
});
