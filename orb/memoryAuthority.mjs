/* 跨存储单一权威体检（2026-11-15，记忆层优化）
 *
 * 同一个事实可能同时躺在 memory/memory.json（memoryView）、M2 temporalStore、
 * M6 recallIndex 里。以前没有任何交叉核对，于是「记忆说 A，台账说 B」只能等模型
 * 在回复里露馅才发现。ORB 的存储层比别人多，这个问题只会更常见。
 *
 * 这是**只读体检**：不改数据、不删条目、不自动裁决谁对，只把冲突列成清单。
 * 裁决要人来做 —— 自动挑一个「赢家」写回去，正是制造第二次不一致的最好办法。
 *
 * 纯函数、零 IO，宿主把三份当前版本取样丢进来即可。
 */
const normText = (v) => String(v == null ? '' : v)
  .replace(/\s+/g, '').replace(/[，。、；：,.;:!！?？]/g, '').toLowerCase();

/** 从任意一层的行里取出可比对的业务键。取不到返回 null（不参与体检）。 */
export function factKeyOf(row) {
  const r = row && typeof row === 'object' && !Array.isArray(row) ? row : {};
  const p = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? r.payload : {};
  for (const v of [r.factKey, r.fact_key, r.entity, p.factKey, r.id]) {
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 160);
  }
  return null;
}

export function textOf(row) {
  const r = row && typeof row === 'object' && !Array.isArray(row) ? row : {};
  const p = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? r.payload : {};
  for (const v of [r.text, r.content, p.text, p.content, p.summary]) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/**
 * @param {{memoryView?:Array, temporalStore?:Array, recallIndex?:Array}} sources
 * @returns {{ok, checkedKeys, conflicts, cleanKeys, sources, note}}
 */
export function checkAuthority(sources = {}) {
  const s = sources && typeof sources === 'object' ? sources : {};
  const names = ['memoryView', 'temporalStore', 'recallIndex'];
  const groups = new Map();
  const seen = Object.create(null);

  for (const name of names) {
    const rows = Array.isArray(s[name]) ? s[name] : [];
    seen[name] = rows.length;
    for (const row of rows) {
      const key = factKeyOf(row);
      if (!key) continue;
      const raw = textOf(row);
      if (!raw) continue;
      if (!groups.has(key)) groups.set(key, []);
      const level = String((row && row.level) || (row && row.kind) || 'memory').toLowerCase();
      groups.get(key).push({ source: name, text: raw, norm: normText(raw), level });
    }
  }

  const conflicts = [];
  const cleanKeys = [];
  for (const [key, variants] of groups) {
    const uniq = [...new Set(variants.map((v) => v.norm))];
    if (uniq.length <= 1) { cleanKeys.push(key); continue; }
    const high = variants.some((v) => /soul|rules|principle/.test(v.level));
    conflicts.push(Object.freeze({
      factKey: key,
      severity: high ? 'high' : 'medium',
      /* 只记录来源与归一化前的短摘要，不把正文整段倒进日志 */
      variants: Object.freeze(variants.map((v) => Object.freeze({
        source: v.source, level: v.level, digest: String(v.text).slice(0, 60),
      }))),
      note: high
        ? '规则 / 人格层出现多份不同版本，必须人工裁决，否则注入行为不确定。'
        : '同一事实在多份存储里不一致，回复可能自相矛盾。',
    }));
  }

  conflicts.sort((a, b) => a.factKey.localeCompare(b.factKey));
  cleanKeys.sort();
  return Object.freeze({
    ok: conflicts.length === 0,
    checkedKeys: groups.size,
    cleanKeys: Object.freeze(cleanKeys),
    conflicts: Object.freeze(conflicts),
    sources: Object.freeze(seen),
    note: '只读体检：只列冲突，不自动裁决、不写回。',
  });
}

export default { checkAuthority, factKeyOf, textOf };
