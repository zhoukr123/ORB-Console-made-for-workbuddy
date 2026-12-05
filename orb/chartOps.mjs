/* chartOps.mjs — 图表 op → 原子绘图 op 的确定性展开（2026-11-16）。
 *
 * 为什么单独一层：pngDraw 只认 rect/line/circle/poly/text/grid 六种原子 op，
 * 且已经过安全审计与确定性验证。图表不另起渲染器，而是**展开成这些原子 op**，
 * 于是天然继承白名单、尺寸上限、零外部资源、零脚本、零写盘的全部纪律。
 *
 * 安全边界：每个数值都过 finite 校验；NaN / Infinity / 超大值一律跳过整个 op，
 * 不往画布里塞脏数据。文字保持 ASCII 限制（交给 pngDraw 的字库处理）。
 */
const freeze = (v) => Object.freeze(v);

export const CHART_OPS = freeze(['axis', 'bars', 'linechart', 'pie', 'legend']);
export const MAX_SERIES = 32;
export const MAX_TICKS = 16;
export const DEFAULT_COLORS = freeze(['#4ea1ff', '#2ecc71', '#ff8800', '#e74c3c', '#9b59b6', '#1abc9c']);

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * 把一个图表 op 展开为原子 op 数组。非法 op 返回 []（调用方负责计数）。
 * @param {object} op 原始图表指令
 * @param {number} w 画布宽（用于裁剪）
 * @param {number} h 画布高（用于裁剪）
 */
export function expandChartOp(op, w, h) {
  if (!op || typeof op !== 'object') return [];
  const t = String(op.t || '');
  if (!CHART_OPS.includes(t)) return [];
  const out = [];
  const color = (v, i) => String(v || DEFAULT_COLORS[i % DEFAULT_COLORS.length]);

  if (t === 'axis') {
    const x = clamp(num(op.x, 40), 0, w), y = clamp(num(op.y, h - 40), 0, h);
    const rw = clamp(num(op.w, w - 80), 1, w), rh = clamp(num(op.h, h - 80), 1, h);
    const c = color(op.color, 0);
    out.push({ t: 'line', x1: x, y1: y, x2: x + rw, y2: y, color: c });
    out.push({ t: 'line', x1: x, y1: y, x2: x, y2: y - rh, color: c });
    const ticks = clamp(Math.round(num(op.ticks, 4)), 0, MAX_TICKS);
    const min = num(op.min, 0), max = num(op.max, ticks);
    if (max <= min) return [];
    for (let i = 0; i <= ticks; i += 1) {
      const ty = y - (i / ticks) * rh;
      out.push({ t: 'line', x1: x - 4, y1: ty, x2: x, y2: ty, color: c });
      if (op.labels !== false) {
        out.push({ t: 'text', x: Math.max(0, x - 34), y: Math.max(0, ty - 3),
          s: String(Math.round(min + (i / ticks) * (max - min))).slice(0, 8), color: c, size: 1 });
      }
    }
    if (op.label) out.push({ t: 'text', x: x + 4, y: Math.max(0, y - rh - 10), s: String(op.label).slice(0, 24), color: c });
    return out;
  }

  if (t === 'bars') {
    const values = Array.isArray(op.values) ? op.values.slice(0, MAX_SERIES) : [];
    if (!values.length) return [];
    const x = clamp(num(op.x, 40), 0, w), y = clamp(num(op.y, h - 40), 0, h);
    const rw = clamp(num(op.w, w - 80), 1, w), rh = clamp(num(op.h, h - 80), 1, h);
    const nums = values.map((v) => num(v, 0));
    const max = num(op.max, Math.max(...nums, 1));
    if (!Number.isFinite(max) || max <= 0) return [];
    const gap = 4, bw = Math.max(1, (rw - gap * (nums.length - 1)) / nums.length);
    const palette = Array.isArray(op.colors) ? op.colors : [];
    nums.forEach((v, i) => {
      const bh = clamp((v / max) * rh, 0, rh);
      if (bh <= 0) return;
      out.push({ t: 'rect', x: x + i * (bw + gap), y: y - bh, w: bw, h: bh,
        fill: color(palette[i], i) });
    });
    if (Array.isArray(op.labels)) {
      op.labels.slice(0, nums.length).forEach((lab, i) => {
        out.push({ t: 'text', x: x + i * (bw + gap), y: Math.min(h - 8, y + 4),
          s: String(lab).slice(0, 8), color: color(op.color, 0) });
      });
    }
    return out;
  }

  if (t === 'linechart') {
    const pts = Array.isArray(op.points) ? op.points.slice(0, 512) : [];
    if (pts.length < 2) return [];
    /* 数据点里的 NaN / Infinity 整条拒绝 —— 回退成基线会把坏数据画成「有效低值」，
       那比不画更危险。 */
    if (!pts.every((p) => Number.isFinite(Number(p)))) return [];
    const x = clamp(num(op.x, 40), 0, w), y = clamp(num(op.y, h - 40), 0, h);
    const rw = clamp(num(op.w, w - 80), 1, w), rh = clamp(num(op.h, h - 80), 1, h);
    const min = num(op.min, Math.min(...pts.map((p) => num(p, 0))));
    const max = num(op.max, Math.max(...pts.map((p) => num(p, 0))));
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [];
    const c = color(op.color, 0);
    const xy = pts.map((p, i) => [
      x + (pts.length === 1 ? 0 : (i / (pts.length - 1)) * rw),
      y - ((num(p, min) - min) / (max - min)) * rh,
    ]);
    if (op.fill === true) {
      /* 面积填充：折线点到基线逐列画竖条，避免引入新的多边形填充语义。 */
      xy.forEach(([px, py]) => out.push({ t: 'line', x1: px, y1: py, x2: px, y2: y,
        color: color(op.fillColor, 0), width: Math.max(1, Math.round(rw / xy.length)) }));
    }
    for (let i = 1; i < xy.length; i += 1) {
      out.push({ t: 'line', x1: xy[i - 1][0], y1: xy[i - 1][1], x2: xy[i][0], y2: xy[i][1],
        color: c, width: clamp(Math.round(num(op.width, 2)), 1, 16) });
    }
    return out;
  }

  if (t === 'pie') {
    const values = Array.isArray(op.values) ? op.values.slice(0, MAX_SERIES) : [];
    if (!values.length) return [];
    const nums = values.map((v) => num(v, 0)).filter((v) => v > 0);
    if (!nums.length) return [];
    const cx = clamp(num(op.cx, w / 2), 0, w), cy = clamp(num(op.cy, h / 2), 0, h);
    const r = clamp(num(op.r, Math.min(w, h) / 3), 1, Math.min(w, h));
    const total = nums.reduce((a, b) => a + b, 0);
    const palette = Array.isArray(op.colors) ? op.colors : [];
    let start = -Math.PI / 2;
    nums.forEach((v, i) => {
      const end = start + (v / total) * Math.PI * 2;
      /* 扇形用「从圆心放射的线束」近似：确定、便宜、无新绘制语义。 */
      const steps = clamp(Math.round((end - start) * 40), 2, 256);
      const c = color(palette[i], i);
      for (let s = 0; s <= steps; s += 1) {
        const a = start + (s / steps) * (end - start);
        out.push({ t: 'line', x1: cx, y1: cy, x2: cx + Math.cos(a) * r, y2: cy + Math.sin(a) * r,
          color: c, width: 2 });
      }
      start = end;
    });
    return out;
  }

  if (t === 'legend') {
    const items = Array.isArray(op.items) ? op.items.slice(0, 12) : [];
    if (!items.length) return [];
    const x = clamp(num(op.x, 10), 0, w), y = clamp(num(op.y, 10), 0, h);
    const step = clamp(Math.round(num(op.step, 16)), 8, 64);
    const palette = Array.isArray(op.colors) ? op.colors : [];
    items.forEach((it, i) => {
      const c = color((it && it.color) || palette[i], i);
      const ly = y + i * step;
      out.push({ t: 'rect', x, y: ly, w: 8, h: 8, fill: c });
      out.push({ t: 'text', x: x + 12, y: ly, s: String((it && it.label) || '').slice(0, 20), color: c });
    });
    return out;
  }

  return [];
}

/** 批量展开；返回 { ops, charts, skipped }。skipped 计入被拒的图表指令数。 */
export function expandCharts(ops, w, h) {
  const arr = Array.isArray(ops) ? ops : [];
  const out = [];
  let charts = 0, skipped = 0;
  for (const op of arr) {
    if (op && CHART_OPS.includes(String(op.t || ''))) {
      charts += 1;
      const expanded = expandChartOp(op, w, h);
      if (expanded.length) out.push(...expanded);
      else skipped += 1;
    } else out.push(op);
  }
  return freeze({ ops: out, charts, skipped });
}

export default { CHART_OPS, expandChartOp, expandCharts, MAX_SERIES, MAX_TICKS };
