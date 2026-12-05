/* 手势识别器单测：7 类手势 + drag/stroke 区分 + 长按/双击不重复上报。 */
const assert = require('node:assert/strict');
const GD = require('../lib/gesture-detector.js');

let pass = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; }
}

t('模块导出 7 类手势', () => {
  assert.deepEqual([...GD.create().GESTURES],
    ['tap', 'doubletap', 'hold', 'stroke', 'drag', 'hover', 'flick']);
});

t('单击 tap：短按且几乎不动', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.up(102, 101, 1150), 'tap');
});

t('双击 doubletap：两记 tap 间隔短且落点近', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.up(100, 100, 1120), 'tap');
  g.down(104, 102, 1300, true);
  assert.equal(g.up(104, 102, 1420), 'doubletap');
});

t('双击窗口外退化为单击', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true); g.up(100, 100, 1120);
  g.down(200, 200, 2000, true);
  assert.equal(g.up(200, 200, 2120), 'tap');
});

t('长按 hold：按住不动超过门槛，tick 上报后 up 不重复', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.tick(100, 100, 1650, true), 'hold');
  assert.equal(g.up(100, 100, 1700), null);
});

t('长按 hold：无 tick 时 up 也能识别', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.up(100, 100, 1700), 'hold');
});

t('拖拽 drag：连续同向两步越过阈值即锁定', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.move(108, 100, 1020, true), null, '首步未确认方向');
  assert.equal(g.move(116, 100, 1040, true), 'drag');
  assert.equal(g.move(200, 100, 1100, true), null, 'drag 只报一次');
  assert.equal(g.up(200, 100, 1200), null, 'up 不再重复');
});

t('抚摸 stroke：往复累计路径与换向，不被 drag 抢先', () => {
  const g = GD.create({ strokePathPx: 40, strokeTurns: 2 });
  g.down(100, 100, 1000, true);
  let got = null;
  /* 以 100↔120 往复：每步都换向，sameDirSteps 始终为 1，不判 drag。 */
  for (let i = 0; i < 12; i++) {
    const x = i % 2 ? 100 : 120;
    const r = g.move(x, 100, 1010 + i * 30, true);
    if (r) got = r;
  }
  assert.equal(got, 'stroke');
});

t('单向持续移动判定为 drag 而非 stroke', () => {
  const g = GD.create({ strokePathPx: 40, strokeTurns: 2 });
  g.down(100, 100, 1000, true);
  let got = null;
  for (let i = 1; i <= 12; i++) {
    const r = g.move(100 + i * 8, 100, 1000 + i * 30, true);
    if (r) got = r;
  }
  assert.equal(got, 'drag');
});

t('快速掠过 flick：高速大位移先于 drag 判定', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  assert.equal(g.move(180, 100, 1020, true), 'flick');
});

t('悬停 hover：区域内静止超时，只报一次', () => {
  const g = GD.create({ hoverMs: 500 });
  assert.equal(g.move(100, 100, 1000, true), null);
  assert.equal(g.tick(100, 100, 1600, true), 'hover');
  assert.equal(g.tick(100, 100, 2000, true), null);
});

t('悬停被移动打断后重新计时', () => {
  const g = GD.create({ hoverMs: 500 });
  g.move(100, 100, 1000, true);
  g.move(300, 300, 1200, false);
  assert.equal(g.tick(300, 300, 1700, false), null);
  g.move(320, 320, 1800, true);
  assert.equal(g.tick(320, 320, 2100, true), null);
  assert.equal(g.tick(320, 320, 2400, true), 'hover');
});

t('cancel 重置状态', () => {
  const g = GD.create();
  g.down(100, 100, 1000, true);
  g.move(200, 100, 1020, true);
  g.cancel();
  assert.equal(g.state().down, false);
  assert.equal(g.up(200, 100, 1100), null);
});

console.log('\n' + pass + '/13 passed');
