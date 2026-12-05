/* hostCapture 纯逻辑测试：窗口源匹配、帧去重、限流、断流判定。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { listHostWindows, matchWindow, frameHash, createCaptureGate } from '../hostCapture.mjs';

const SOURCES = [
  { id: 'screen:0', name: 'Entire screen', display_id: '1' },
  { id: 'window:11', name: 'VTube Studio', display_id: '1' },
  { id: 'window:12', name: 'VSeeFace - avatar', display_id: '1' },
  { id: 'window:13', name: 'ORB 控制台', display_id: '1' },
];

test('HC-1 listHostWindows：只留窗口，排除屏幕与 ORB 自己', () => {
  const list = listHostWindows(SOURCES, ['ORB 控制台']);
  assert.deepEqual(list.map((s) => s.name), ['VTube Studio', 'VSeeFace - avatar']);
  assert.equal(listHostWindows(null).length, 0);
});

test('HC-2 matchWindow：id 精确优先，名字子串兜底', () => {
  assert.equal(matchWindow(SOURCES, { id: 'window:12' }).name, 'VSeeFace - avatar');
  assert.equal(matchWindow(SOURCES, { name: 'vtube' }).id, 'window:11');
  /* 指定 id 却找不到时绝不按名字降级 —— 抓错窗口比抓不到更糟 */
  assert.equal(matchWindow(SOURCES, { id: 'window:999', name: 'VTube' }), null);
  assert.equal(matchWindow(SOURCES, {}), null);
});

test('HC-3 frameHash：相同内容同指纹，空内容无指纹', () => {
  const a = Buffer.from('frame-a');
  assert.equal(frameHash(a), frameHash(Buffer.from('frame-a')));
  assert.notEqual(frameHash(a), frameHash(Buffer.from('frame-b')));
  assert.equal(frameHash(Buffer.alloc(0)), '');
  assert.equal(frameHash(null), '');
});

test('HC-4 createCaptureGate：限流按 fps 生效', () => {
  let t = 1000;
  const g = createCaptureGate({ fps: 10, now: () => t });
  assert.equal(g.due(), true);
  g.tried();
  assert.equal(g.due(), false);
  t += 99;
  assert.equal(g.due(), false);
  t += 2;
  assert.equal(g.due(), true);
});

test('HC-5 createCaptureGate：同帧不重复下发，新帧下发', () => {
  const g = createCaptureGate({ fps: 12 });
  const a = g.frame(Buffer.from('same'));
  assert.equal(a.emit, true);
  const b = g.frame(Buffer.from('same'));
  assert.equal(b.emit, false);
  assert.equal(b.hash, a.hash);
  const c = g.frame(Buffer.from('changed'));
  assert.equal(c.emit, true);
  assert.equal(g.stats().frames, 2);
});

test('HC-6 createCaptureGate：空帧记错误，stale 断流判定', () => {
  let t = 5000;
  const g = createCaptureGate({ fps: 12, now: () => t });
  assert.equal(g.frame(Buffer.alloc(0)).emit, false);
  assert.equal(g.stats().errors, 1);
  g.frame(Buffer.from('x'));
  assert.equal(g.stats().stale, false);
  t += 4000;
  assert.equal(g.stats().stale, true);
  g.reset();
  assert.equal(g.stats().frames, 0);
});
