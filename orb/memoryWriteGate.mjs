/* 记忆写回判据闸门（2026-11-15，DSH 元仓库解析后的记忆层优化）
 *
 * 以前只有「读进来的预算」，没有「写出去的判据」：digitalLife.remember() 走
 * capabilityFlow 权限闸门，但不限制一次写多少、也不判断这条值不值得长期记。
 * 结果就是「越写越肥，最后没人读」，只能靠召回衰减事后缓解。
 *
 * 这里做两件事：
 *   ① 单次写回 ≤10 行 / ≤2 KB / ≤10 条；
 *   ② 命中「搜索结果 / 临时路径 / 报错原文 / 一次性约束」特征的内容**明确拒写**，
 *      并给出可读理由 —— 不是静默丢掉，是告诉调用方为什么没写。
 *
 * 纯函数、零 IO、零依赖，可被任意一侧直接调用。
 */
export const WRITE_LIMIT = Object.freeze({
  MAX_LINES: 10,
  MAX_BYTES: 2048,
  MAX_ITEMS: 10,
});

const REJECT = Object.freeze([
  {
    code: 'wb-search-result',
    re: /(搜索结果|检索结果|search\s+results|命中\s*\d+\s*条|共\s*\d+\s*条结果|第\s*\d+\s*条结果)/i,
    reason: '搜索结果摘要是一次性检索产物，不属于长期记忆；需要保留请提炼成结论再写。',
  },
  {
    code: 'wb-temp-path',
    re: /([A-Za-z]:[\\/][^\s"'<>]*[\\/](Temp|Tmp|AppData[\\/]Local[\\/]Temp)[\\/]|\/tmp\/|\/var\/tmp\/|\.tmp\b|~\/Library\/Caches\/)/i,
    reason: '临时目录路径会失效，写进长期记忆只会变成垃圾条目。',
  },
  {
    code: 'wb-error-dump',
    re: /(Traceback \(most recent call last\)|\bERR_[A-Z_]+:|^Error:\s|^\s*at\s+0x[0-9a-fA-F]+|stack trace:|Exception in thread)/im,
    reason: '报错原文 / 堆栈是排障现场信息，不是可复用的事实；请写成「结论 + 修法」。',
  },
  {
    code: 'wb-one-shot',
    re: /(仅此一次|本次会话有效|用完即弃|临时约束|一次性的|TODO\(临时\)|THIS_SESSION_ONLY)/,
    reason: '一次性约束不该固化进长期记忆，否则下次会话会被过期规则带偏。',
  },
]);

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

/** 从写回请求里取出「给人读的那段文本」。payload 里的结构化字段不参与特征匹配，
 *  否则 `{a:1}` 这种正常数据会被正则误伤。 */
export function readableText(input) {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const p = o.payload && typeof o.payload === 'object' && !Array.isArray(o.payload) ? o.payload : {};
  const candidates = [o.text, o.content, p.text, p.content, p.note, p.summary, p.body];
  for (const c of candidates) if (typeof c === 'string') return c;
  return '';
}

/** 统计一次写回的规模：行数取可读文本，字节取整个 payload 的 JSON。 */
export function measureWriteback(input) {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const text = readableText(input);
  const lines = text ? text.split(/\r?\n/).length : 0;
  let bytes = 0;
  try { bytes = Buffer.byteLength(JSON.stringify(o.payload == null ? {} : o.payload), 'utf8'); }
  catch { bytes = WRITE_LIMIT.MAX_BYTES + 1; }
  const p = o.payload && typeof o.payload === 'object' && !Array.isArray(o.payload) ? o.payload : {};
  const items = Array.isArray(input) ? input.length
    : Array.isArray(p.items) ? p.items.length
      : Array.isArray(o.items) ? o.items.length : 1;
  return { lines, bytes, items, text };
}

/**
 * 检查一次写回。
 * @returns {{ok, code, reason, lines, bytes, items, limit, feature}}
 */
export function checkWriteback(input, limits = {}) {
  const lim = Object.freeze({
    MAX_LINES: Math.max(1, Math.floor(num(limits.MAX_LINES, WRITE_LIMIT.MAX_LINES))),
    MAX_BYTES: Math.max(1, Math.floor(num(limits.MAX_BYTES, WRITE_LIMIT.MAX_BYTES))),
    MAX_ITEMS: Math.max(1, Math.floor(num(limits.MAX_ITEMS, WRITE_LIMIT.MAX_ITEMS))),
  });
  const m = measureWriteback(input);
  const base = { lines: m.lines, bytes: m.bytes, items: m.items, limit: lim };

  for (const r of REJECT) {
    if (m.text && r.re.test(m.text)) {
      return Object.freeze({ ok: false, code: r.code, reason: r.reason, feature: r.code, ...base });
    }
  }
  if (m.lines > lim.MAX_LINES) {
    return Object.freeze({
      ok: false, code: 'wb-too-many-lines', feature: null, ...base,
      reason: `单次写回 ${m.lines} 行，超过上限 ${lim.MAX_LINES} 行；请压缩成结论再写，不要整段倾倒。`,
    });
  }
  if (m.bytes > lim.MAX_BYTES) {
    return Object.freeze({
      ok: false, code: 'wb-too-many-bytes', feature: null, ...base,
      reason: `单次写回 ${m.bytes} 字节，超过上限 ${lim.MAX_BYTES} 字节；请拆成多条或提炼要点。`,
    });
  }
  if (m.items > lim.MAX_ITEMS) {
    return Object.freeze({
      ok: false, code: 'wb-too-many-items', feature: null, ...base,
      reason: `单次写回 ${m.items} 条，超过上限 ${lim.MAX_ITEMS} 条；请分批写入。`,
    });
  }
  return Object.freeze({ ok: true, code: 'wb-ok', reason: '', feature: null, ...base });
}

export default { checkWriteback, measureWriteback, readableText, WRITE_LIMIT };
