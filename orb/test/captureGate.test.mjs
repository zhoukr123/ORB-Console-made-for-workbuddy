/* 屏幕捕获串行闸门回归（2026-11-21）
 * 用户报「一开全程查看就卡」。根因是三路 getSources（观察帧 / OCR / 毛玻璃）
 * 各自独立、约 370ms 一次却彼此并发。这里锁两件事：
 *   ① serialize：任何时刻最多一个任务在跑，前一个失败也要解锁后续；
 *   ② recentFrame：ttl 内同 key 复用上一帧，连锁都不进。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const require = createRequire(import.meta.url);
const gate = require(path.join(ROOT, 'desktop/captureGate.js'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('CG-1 串行：并发 3 个任务，任一时刻只有一个在跑', async () => {
  gate.reset();
  let running = 0, maxRunning = 0;
  const task = (id) => gate.serialize(async () => {
    running += 1; maxRunning = Math.max(maxRunning, running);
    await wait(15);
    running -= 1;
    return id;
  });
  const out = await Promise.all([task('a'), task('b'), task('c')]);
  assert.deepEqual(out, ['a', 'b', 'c'], '按入队顺序完成');
  assert.equal(maxRunning, 1, '不能有两个捕获同时跑');
  assert.equal(gate.stats().enqueued, 3);
  assert.equal(gate.stats().ran, 3);
});

test('CG-2 失败也解锁：前一个抛错，后面的照样跑完', async () => {
  gate.reset();
  const bad = gate.serialize(async () => { throw new Error('boom'); });
  const good = gate.serialize(async () => 42);
  await assert.rejects(bad, /boom/);
  assert.equal(await good, 42, '失败不能卡住串行链');
});

test('CG-3 新鲜度缓存：ttl 内同 key 复用，不真正执行 fn', async () => {
  gate.reset();
  let calls = 0;
  const fn = async () => { calls += 1; return { ok: true, v: calls }; };
  const a = await gate.recentFrame('cap:320x180', 500, fn);
  const b = await gate.recentFrame('cap:320x180', 500, fn);
  assert.deepEqual(a, b, '同 key 拿到同一帧');
  assert.equal(calls, 1, '第二次没有真正抓屏');
  assert.equal(gate.stats().reused, 1);
});

test('CG-4 失败结果不进缓存：下次仍会重抓', async () => {
  gate.reset();
  let calls = 0;
  const fn = async () => { calls += 1; return { ok: false, error: 'no-source' }; };
  await gate.recentFrame('k', 500, fn);
  await gate.recentFrame('k', 500, fn);
  assert.equal(calls, 2, '失败帧不能被缓存复用');
});

test('CG-5 invalidate 让缓存立即失效，不同 key 互不干扰', async () => {
  gate.reset();
  let n = 0;
  const fn = async () => ({ ok: true, v: ++n });
  await gate.recentFrame('cap:320x180', 5000, fn);
  await gate.recentFrame('ocr:1280x720', 5000, fn);
  gate.invalidate('cap:');
  await gate.recentFrame('cap:320x180', 5000, fn);
  await gate.recentFrame('ocr:1280x720', 5000, fn);
  assert.equal(n, 3, '只有 cap: 被清，ocr: 仍复用');
});

test('CG-6 main.js 三路 getSources 全部接入闸门，打包清单已登记', () => {
  const main = read('desktop/main.js');
  const glass = read('desktop/glassbg.js');
  const pack = read('pack.cjs');
  assert.match(main, /require\("\.\/captureGate"\)/, 'main.js 引入闸门');
  assert.equal((main.match(/captureGate\.recentFrame\(/g) || []).length, 2,
    'cap-frame 与 screen-ocr-text 两路都走新鲜度缓存');
  assert.match(main, /capture: \(fn\) => captureGate\.serialize\(fn\)/, '毛玻璃也接同一闸门');
  assert.match(glass, /ctx\.capture\(doCapture\)/, 'glassbg 真正调用了注入的闸门');
  assert.match(pack, /'captureGate\.js'/, '发布版打包清单含闸门模块');
});
