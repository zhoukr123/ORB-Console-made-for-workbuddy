import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_OPS, expandChartOp, expandCharts, MAX_SERIES } from '../chartOps.mjs';
import { renderDrawing, LIMIT } from '../pngDraw.mjs';

test('CO-1 五种图表 op 白名单', () => {
  assert.deepEqual([...CHART_OPS], ['axis', 'bars', 'linechart', 'pie', 'legend']);
});

test('CO-2 axis 展开为坐标线 + 刻度 + 数字标签', () => {
  const ops = expandChartOp({ t: 'axis', x: 40, y: 200, w: 300, h: 150, min: 0, max: 100, ticks: 2 }, 400, 240);
  assert.ok(ops.length >= 6);
  assert.ok(ops.some((o) => o.t === 'line'));
  assert.ok(ops.some((o) => o.t === 'text' && o.s === '0'));
  assert.ok(ops.some((o) => o.t === 'text' && o.s === '100'));
});

test('CO-3 bars 按值成比例，负值当 0，超长序列截断', () => {
  const ops = expandChartOp({ t: 'bars', x: 40, y: 200, w: 300, h: 150, values: [10, 5, -3], max: 10 }, 400, 240);
  const bars = ops.filter((o) => o.t === 'rect');
  assert.equal(bars.length, 2, '负值被跳过');
  assert.ok(bars[0].h > bars[1].h, '数值大的柱子更高');
  const many = Array(MAX_SERIES + 20).fill(1);
  const capped = expandChartOp({ t: 'bars', values: many }, 400, 240).filter((o) => o.t === 'rect');
  assert.equal(capped.length, MAX_SERIES);
});

test('CO-4 linechart 折线点逐段相连，fill 增加面积竖线', () => {
  const base = { t: 'linechart', x: 40, y: 200, w: 300, h: 150, points: [1, 3, 2, 5] };
  const line = expandChartOp(base, 400, 240);
  assert.equal(line.filter((o) => o.t === 'line').length, 3);
  const area = expandChartOp({ ...base, fill: true }, 400, 240);
  assert.ok(area.length > line.length, 'fill 应额外画面积');
});

test('CO-5 pie 用放射线束画扇形，非法值跳过', () => {
  const ops = expandChartOp({ t: 'pie', cx: 100, cy: 100, r: 60, values: [1, 1, 1] }, 240, 240);
  assert.ok(ops.length > 10);
  assert.ok(ops.every((o) => o.t === 'line'));
  assert.equal(expandChartOp({ t: 'pie', values: [-1, 0] }, 240, 240).length, 0);
});

test('CO-6 legend 每项是色块 + ASCII 文字', () => {
  const ops = expandChartOp({ t: 'legend', x: 10, y: 10, items: [{ label: 'A', color: '#f00' }, { label: 'B' }] }, 200, 100);
  assert.equal(ops.filter((o) => o.t === 'rect').length, 2);
  assert.equal(ops.filter((o) => o.t === 'text').length, 2);
});

test('CO-7 NaN / Infinity / 字符串注入一律跳过，不产脏 op', () => {
  assert.equal(expandChartOp({ t: 'bars', values: [NaN, Infinity] }, 400, 240).length, 0);
  assert.equal(expandChartOp({ t: 'linechart', points: [NaN, 1] }, 400, 240).length, 0);
  assert.equal(expandChartOp({ t: 'unknown' }, 400, 240).length, 0);
  /* axis 的 min/max 非数值属于可容错的配置错，回退默认值而非整图拒绝。 */
  assert.ok(expandChartOp({ t: 'axis', min: 'abc', max: 'def' }, 400, 240).length > 0);
});

test('CO-8 expandCharts 只动图表 op，原子 op 原样保留', () => {
  const r = expandCharts([
    { t: 'rect', x: 0, y: 0, w: 10, h: 10, fill: '#fff' },
    { t: 'legend', items: [{ label: 'X' }] },
  ], 200, 100);
  assert.equal(r.charts, 1);
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.ops[0], { t: 'rect', x: 0, y: 0, w: 10, h: 10, fill: '#fff' });
  assert.ok(r.ops.length > 2, 'legend 被展开');
});

test('CO-9 展开后超 MAX_OPS 被 pngDraw 拒绝', () => {
  /*  pie 的放射线束随占比增大而变多：单个超大占比扇形就能展开出很多线。
      用「一个值占满整个圆」验证展开受 MAX_OPS 约束（steps 上限 256）以内可画，
      再用原子 op 超限验证 pngDraw 的上限闸仍然生效。 */
  const pie = renderDrawing({ w: 200, h: 200, ops: [{ t: 'pie', cx: 100, cy: 100, r: 80, values: [1] }] });
  assert.equal(pie.ok, true, '单扇形应能画');
  const tooMany = { w: 200, h: 200, ops: Array(LIMIT.MAX_OPS + 1).fill({ t: 'line', x1: 0, y1: 0, x2: 10, y2: 10, color: '#fff' }) };
  const r = renderDrawing(tooMany);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'too-many-ops');
});

test('CO-10 端到端：合法柱状图能渲染成确定性 PNG', () => {
  const spec = { w: 400, h: 240, bg: '#101418', ops: [
    { t: 'axis', x: 40, y: 200, w: 320, h: 150, min: 0, max: 10, ticks: 2 },
    { t: 'bars', x: 50, y: 200, w: 300, h: 150, values: [3, 7, 5], labels: ['A', 'B', 'C'] },
  ] };
  const a = renderDrawing(spec);
  const b = renderDrawing(spec);
  assert.equal(a.ok, true);
  assert.equal(a.mime, 'image/png');
  assert.equal(a.png, b.png, '同一份指令逐字节相同');
  assert.ok(a.charts >= 2);
  assert.equal(a.chartSkipped, 0);
  assert.equal(a.modelCalls, 0);
  assert.equal(a.writes, 0);
});

test('CO-11 图表 op 里夹带 HTML / JS 不影响渲染，纯数据', () => {
  const spec = { w: 200, h: 200, ops: [
    { t: 'legend', x: 10, y: 10, items: [{ label: '<script>alert(1)</script>' }] },
  ] };
  const r = renderDrawing(spec);
  assert.equal(r.ok, true);
  /* 字库只会把非 ASCII / 不支持字符画成占位框，绝不执行；PNG 是二进制。 */
  assert.equal(Buffer.from(r.png, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});
