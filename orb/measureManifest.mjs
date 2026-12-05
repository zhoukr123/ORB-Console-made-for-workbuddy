/* measureManifest.mjs — 时间真源与量测不可用的诚实降级（V-01）
 *
 * 纯逻辑层：不调用 ffmpeg、不下载视频。ffmpeg 是可选外部能力；
 * 量测不可用时必须标 measure: unavailable，绝不让模型「估」时刻。
 * 时间只信 manifest（图版第几行第几列 = 第几秒），视觉印象不得决定先后。
 */
const freeze = Object.freeze;
/* 空值必须还是 null：Number(null) === 0 会把「没给时刻」变成 0s，
   与 watchPosition 的 dur 陷阱同源。 */
const num = (v) => (v === null || v === undefined || v === ''
  ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

export const UNAVAILABLE = 'measure: unavailable';
export const NO_INFO = '我没有可读信息';
export const KIND = freeze({ MEASURED: 'measured', FALLBACK: 'fallback-interval', UNAVAILABLE: 'unavailable' });

/** 解析 ffmpeg probe 输出（切点 / 静音 / 冻结 / 运动量）。缺字段不补假数据。 */
export function parseProbe(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (r.available === false || r.ok === false || !Array.isArray(r.events)) {
    return freeze({ ok: false, unavailable: true, note: UNAVAILABLE, events: freeze([]), source: null });
  }
  const events = r.events
    .filter((e) => e && typeof e === 'object' && num(e.at) != null)
    .map((e) => freeze({
      at: num(e.at),
      kind: String(e.kind || 'cut').slice(0, 40),
      value: num(e.value),
      source: String(r.source || 'measure.json').slice(0, 80),
    }))
    .sort((a, b) => a.at - b.at);
  return freeze({ ok: true, unavailable: false, note: '', events: freeze(events),
    source: String(r.source || 'measure.json').slice(0, 80) });
}

/** 时间只从 manifest 取。传 frameTime 但 manifest 里查不到 → 拒绝，不推断。 */
export function timeFromManifest(manifest = {}, frameTime) {
  const m = manifest && typeof manifest === 'object' ? manifest : {};
  const t = num(frameTime);
  if (t == null) return freeze({ ok: false, time: null, code: 'bad-frame-time', note: NO_INFO });
  const tiles = Array.isArray(m.tiles) ? m.tiles : [];
  const hit = tiles.find((x) => x && num(x.at) === t);
  if (hit) return freeze({ ok: true, time: num(hit.at), code: 'manifest-hit', note: '', sheet: String(hit.sheet || '').slice(0, 80) });
  if (tiles.length === 0 && m.measured === true && num(m.frameTime) === t) {
    return freeze({ ok: true, time: t, code: 'manifest-direct', note: '' });
  }
  return freeze({ ok: false, time: null, code: 'not-in-manifest', note: '时间只信 manifest，不用视觉印象推断' });
}

/** 构造 timeline：有量测就只写量测事件；没有就明确降级，绝不用模型猜。 */
export function buildTimeline(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const parsed = parseProbe(i.probe || {});
  const lines = [];
  if (!parsed.ok) {
    lines.push('- 量测：' + UNAVAILABLE);
    lines.push('- 时间：' + NO_INFO + '（固定间隔抽帧仅作导航，不作为可引用时刻）');
    return freeze({ lines: freeze(lines), kind: KIND.UNAVAILABLE, measure: UNAVAILABLE,
      fallback: true, eventCount: 0, modelGuessedTime: false });
  }
  lines.push('- 量测：' + parsed.source + '，共 ' + parsed.events.length + ' 个事件（本地零 token）');
  for (const e of parsed.events.slice(0, Number(i.maxEvents) > 0 ? Number(i.maxEvents) : 40)) {
    lines.push('- ' + e.at + 's ' + e.kind + (e.value == null ? '' : ' value=' + e.value));
  }
  return freeze({ lines: freeze(lines), kind: KIND.MEASURED, measure: parsed.source,
    fallback: false, eventCount: parsed.events.length, modelGuessedTime: false });
}

/** 三路互校里「时间」这一路的权威范围：只回答时间，不回答内容。 */
export function authorityOf(route) {
  const r = String(route || '').toLowerCase();
  if (r === 'measure') return freeze({ route: 'measure', answers: 'time-and-structure', quotableText: false });
  if (r === 'visual') return freeze({ route: 'visual', answers: 'text-content', quotableText: true });
  if (r === 'audio') return freeze({ route: 'audio', answers: 'what-was-said', quotableText: true });
  return freeze({ route: 'unknown', answers: 'none', quotableText: false });
}

export function createMeasureManifest() {
  let parsed = 0, unavailable = 0, refusedTimes = 0;
  return freeze({
    parse: (p) => { parsed += 1; const r = parseProbe(p); if (!r.ok) unavailable += 1; return r; },
    time: (m, t) => { const r = timeFromManifest(m, t); if (!r.ok) refusedTimes += 1; return r; },
    timeline: buildTimeline,
    authorityOf,
    stats: () => freeze({ parsed, unavailable, refusedTimes }),
  });
}

export default { UNAVAILABLE, NO_INFO, KIND, parseProbe, timeFromManifest, buildTimeline, authorityOf, createMeasureManifest };
