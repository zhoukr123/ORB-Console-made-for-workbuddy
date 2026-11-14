/* screenAware 单测：把「看见变化，不是看见你」这句话钉成断言。
 *
 * 这些断言里有三条是这个模块存在的理由，改动时必须先改它们：
 *   ① 无授权一定 deny，且授权只来自宿主函数，请求体改不动；
 *   ② 剪贴板只出 digest 与分桶长度，原文在函数出口前就丢了；
 *   ③ 容量到顶拒绝而非裁剪 —— 裁剪会让「哪一帧被看到过」的账对不上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRID, THRESHOLD, SCOPE, MODE, DENY, KEEP_REASON,
  toGrid, score, createScreenAware,
} from '../screenAware.mjs';

/* 造一帧纯色 BGRA。 */
function frame(w, h, r, g, b) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = b; buf[i * 4 + 1] = g; buf[i * 4 + 2] = r; buf[i * 4 + 3] = 255;
  }
  return buf;
}
/* 造一帧「上白下黑」—— 用来构造半屏突变。 */
function half(w, h) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = y < h / 2 ? 255 : 0;
      const i = (y * w + x) * 4;
      buf[i] = v; buf[i + 1] = v; buf[i + 2] = v; buf[i + 3] = 255;
    }
  }
  return buf;
}

test('SA-1 无授权一定 deny，且请求体改不动授权', () => {
  const aw = createScreenAware({ granted: () => false });
  const r = aw.observe({ bgra: frame(8, 8, 255, 255, 255), w: 8, h: 8, at: 1000, grant: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_GRANT);
  assert.equal(r.kept, false);
  const s = aw.snapshot();
  assert.equal(s.screenGranted, false);
  assert.equal(s.framesFed, 0);
  assert.equal(s.denied[DENY.NO_GRANT], 1);
});

test('SA-2 三个 scope 必须分开授权：只给屏幕不代表能碰剪贴板', () => {
  const aw = createScreenAware({ granted: (sc) => sc === SCOPE.SCREEN });
  assert.equal(aw.observe({ bgra: frame(8, 8, 0, 0, 0), w: 8, h: 8, at: 1000 }).ok, true);
  const c = aw.observeClipboard({ text: 'secret', at: 1000 });
  assert.equal(c.ok, false);
  assert.equal(c.code, DENY.NO_GRANT);
  assert.equal(c.digest, undefined);
});

test('SA-3 toGrid 对异常输入 fail-closed', () => {
  assert.equal(toGrid(null, 8, 8), null);
  assert.equal(toGrid(Buffer.alloc(10), 8, 8), null);          // 长度不够
  assert.equal(toGrid(Buffer.alloc(8 * 8 * 4), 0, 8), null);   // 宽为 0
  assert.equal(toGrid(Buffer.alloc(8 * 8 * 4), 8, 0), null);   // 高为 0
  const g = toGrid(frame(8, 8, 255, 255, 255), 8, 8);
  assert.equal(g.length, GRID.CELLS);
  assert.equal(g[0], 255);
});

test('SA-4 score：整屏翻页必然高分，光标级别微动必然低分', () => {
  const a = toGrid(frame(64, 36, 0, 0, 0), 64, 36);
  const b = toGrid(frame(64, 36, 255, 255, 255), 64, 36);
  assert.ok(score(a, b) >= THRESHOLD.SUDDEN, '整屏黑白切换必须过突变阈值');

  /* 公式是「平均每格差 × 4」再截断：平均差 64 就算整屏换了一张。
     所以半屏差 255 → 127.5 × 4 = 510 → 封顶 255；八分之一屏差 255 → 31.9 × 4 ≈ 128。 */
  const c = toGrid(half(64, 36), 64, 36);
  assert.equal(score(a, c), 255, '半屏变化已超过「换了一张」的量级，封顶 255');

  const strip = Uint8Array.from(a);
  for (let y = 0; y < 5; y += 1) for (let x = 0; x < 64; x += 1) strip[y * 64 + x] = 255;
  const stripScore = score(a, strip);
  assert.ok(stripScore > THRESHOLD.SUDDEN, '一条内容条出现应能触发突变');
  assert.ok(stripScore < 255, '局部变化不该封顶');

  /* 只在左上角一格内变化 → 平均差极小 */
  const d = Uint8Array.from(a); d[0] = 255;
  assert.ok(score(a, d) < 4, '单格变化不该触发留帧');
  assert.equal(score(a, Uint8Array.from([1, 2, 3])), null);
});

test('SA-5 首帧留作基线，第二帧起才判突变', () => {
  const aw = createScreenAware({ granted: () => true });
  const r1 = aw.observe({ bgra: frame(64, 36, 0, 0, 0), w: 64, h: 36, at: 1000, ref: 'win-1' });
  assert.equal(r1.kept, true);
  assert.equal(r1.reason, KEEP_REASON.FIRST);
  assert.equal(r1.seq, 1);
  const r2 = aw.observe({ bgra: frame(64, 36, 255, 255, 255), w: 64, h: 36, at: 2000 });
  assert.equal(r2.kept, true);
  assert.equal(r2.reason, KEEP_REASON.SUDDEN);
  assert.ok(r2.score >= THRESHOLD.SUDDEN);
});

test('SA-6 MIN_INTERVAL_MS 之内的第二帧被拒（防止高频喂帧打满 CPU）', () => {
  const aw = createScreenAware({ granted: () => true });
  aw.observe({ bgra: frame(64, 36, 0, 0, 0), w: 64, h: 36, at: 1000 });
  const r = aw.observe({ bgra: frame(64, 36, 255, 255, 255), w: 64, h: 36, at: 1200 });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.TOO_SOON);
  /* 过了间隔就恢复 */
  assert.equal(aw.observe({ bgra: frame(64, 36, 255, 255, 255), w: 64, h: 36, at: 1600 }).ok, true);
});

test('SA-7 运动积分：逐步小变化攒够量才留帧', () => {
  const aw = createScreenAware({ granted: () => true });
  let at = 1000;
  /* 以 16 灰度为一档缓慢变亮：单帧分数远低于 SUDDEN，但要靠累积触发 */
  let v = 0;
  const first = aw.observe({ bgra: frame(64, 36, v, v, v), w: 64, h: 36, at });
  assert.equal(first.reason, KEEP_REASON.FIRST);
  let got = null;
  for (let i = 0; i < 40 && !got; i += 1) {
    at += THRESHOLD.MIN_INTERVAL_MS + 10;
    v = Math.min(255, v + 6);
    const r = aw.observe({ bgra: frame(64, 36, v, v, v), w: 64, h: 36, at });
    if (r.kept) got = r;
  }
  assert.ok(got, '持续小变化必须靠运动积分留到帧');
  assert.equal(got.reason, KEEP_REASON.MOTION);
});

test('SA-8 静止兜底：一直没变化，到点也要给一帧证明「确实没变」', () => {
  const aw = createScreenAware({ granted: () => true });
  const px = () => frame(64, 36, 20, 20, 20);
  aw.observe({ bgra: px(), w: 64, h: 36, at: 1000 });
  const t1 = 1000 + THRESHOLD.STILL_FALLBACK_MS - 1000;
  const r1 = aw.observe({ bgra: px(), w: 64, h: 36, at: t1 });
  assert.equal(r1.kept, false, '未到兜底间隔不该留帧');
  const r2 = aw.observe({ bgra: px(), w: 64, h: 36, at: 1000 + THRESHOLD.STILL_FALLBACK_MS + 1000 });
  assert.equal(r2.kept, true);
  assert.equal(r2.reason, KEEP_REASON.STILL);
  assert.equal(r2.score, 0);
});

test('SA-9 剪贴板只出 digest 与分桶长度，原文不外泄', () => {
  const aw = createScreenAware({ granted: (sc) => sc === SCOPE.CLIPBOARD });
  const r1 = aw.observeClipboard({ text: 'hunter2-password', at: 1000 });
  assert.equal(r1.ok, true);
  assert.equal(r1.changed, true);
  assert.match(r1.digest, /^[0-9a-f]{16}$/);
  assert.equal(r1.len, 16);                       // 分桶，不是精确长度
  const dump = JSON.stringify([r1, aw.clipboardLog(10), aw.snapshot()]);
  assert.equal(dump.includes('hunter2'), false, '原文绝不出现在任何返回值里');
  assert.equal(dump.includes('password'), false);

  const r2 = aw.observeClipboard({ text: 'hunter2-password', at: 2000 });
  assert.equal(r2.changed, false, '同样内容不该算变化');
  const r3 = aw.observeClipboard({ text: 'x', at: 3000 });
  assert.equal(r3.changed, true);
  assert.equal(r3.len, 16);
  /* 空文本：digest 为空串，但仍然是「变了」 */
  const r4 = aw.observeClipboard({ text: '', at: 4000 });
  assert.equal(r4.digest, '');
  assert.equal(r4.len, 0);
});

test('SA-10 快照必须自带三条诚实声明', () => {
  const aw = createScreenAware({ granted: () => true });
  const s = aw.snapshot();
  assert.equal(s.imagesStored, 0);
  assert.equal(s.textsStored, 0);
  assert.equal(s.persistent, false);
  assert.equal(s.visionChannel, false);
  assert.equal(s.feedModel, 'passive-push');
  assert.equal(s.modelCalls, 0);
  assert.equal(s.writes, 0);
  assert.equal(s.outbound, 0);
});

test('SA-11 容量到顶拒绝而非裁剪（裁剪会断账）', () => {
  const aw = createScreenAware({ granted: () => true });
  let at = 1000;
  let full = 0;
  /* 每帧黑白翻转 → 每帧都是突变，最快打满 240 条 */
  for (let i = 0; i < 300; i += 1) {
    const v = i % 2 ? 255 : 0;
    const r = aw.observe({ bgra: frame(64, 36, v, v, v), w: 64, h: 36, at });
    at += THRESHOLD.MIN_INTERVAL_MS + 10;
    if (r.code === DENY.FULL) full += 1;
  }
  const s = aw.snapshot();
  assert.equal(s.framesKept, 240, '留帧上限 240');
  assert.ok(full > 0, '到顶后必须明确拒绝而不是静默丢弃');
  assert.equal(s.denied[DENY.FULL], full);
});

test('SA-12 clear 抹得干净，且不需要额外授权', () => {
  const aw = createScreenAware({ granted: () => true });
  aw.observe({ bgra: frame(64, 36, 0, 0, 0), w: 64, h: 36, at: 1000 });
  aw.observeClipboard({ text: 'abc', at: 1000 });
  assert.ok(aw.snapshot().framesKept > 0);
  assert.equal(aw.clear().cleared, true);
  const s = aw.snapshot();
  assert.equal(s.framesKept, 0);
  assert.equal(s.clipFed, 0);
  assert.equal(s.clipEntries, 0);
  assert.deepEqual({ ...s.denied }, {});
});

test('SA-13 ref 只接受白名单字符，非法引用直接清空', () => {
  const aw = createScreenAware({ granted: () => true });
  aw.observe({ bgra: frame(8, 8, 0, 0, 0), w: 8, h: 8, at: 1000, ref: 'win-1:chrome' });
  aw.observe({ bgra: frame(8, 8, 255, 255, 255), w: 8, h: 8, at: 2000, ref: '<script>x</script>' });
  const rows = aw.recentKept(10);
  assert.equal(rows[0].ref, 'win-1:chrome');
  assert.equal(rows[1].ref, '', '非法 ref 必须被清成空串，不能原样存下来');
});

test('SA-14 MODE 默认 off 是常量层的事实，不靠调用方自律', () => {
  assert.equal(MODE.OFF, 'off');
  assert.deepEqual([...Object.keys(MODE)], ['OFF', 'OBSERVE', 'AUTO']);
  assert.deepEqual([...Object.keys(SCOPE)].length, 2);
});
