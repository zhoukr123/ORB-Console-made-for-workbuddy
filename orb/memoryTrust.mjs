/* 外部记忆库信任门（2026-11-15，DSH 元仓库解析后的记忆层优化）
 *
 * 迁移来的记忆、外部项目目录里捡到的 .md / .json、别人给的资料包，来源可查但
 * 内容不一定可信。以前一律当本机记录直接注入 system，等于把「谁都能往提示词里
 * 塞一句话」的口子敞着。
 *
 * 规则：
 *   · 本机创建的条目（无外部来源标记）默认放行，现有功能零变化；
 *   · 带外部来源标记的条目**默认隔离**，不进接地段；
 *   · 只有显式 trust(origin) 之后才放行，可 revoke；
 *   · 隔离是可观测的（count / list），不是静默丢。
 *
 * 纯逻辑 + 内存状态，不落盘、不读文件；持久化由宿主按需接。
 */
const LOCAL_SOURCES = Object.freeze(['local', 'self', 'orb', 'user', 'console', 'host', '']);
const EXTERNAL_KEYS = Object.freeze(['origin', 'originHash', 'sourceHash', 'source']);

/** 取出条目的来源标识。取不到（或明确是本机来源）= 本机。
 *  顶层字段与 provenance 都认：memoryView 透传的是 r.source，外部导入包常用 originHash。 */
export function originOf(row) {
  const r = row && typeof row === 'object' && !Array.isArray(row) ? row : {};
  const prov = r.provenance && typeof r.provenance === 'object' ? r.provenance : {};
  const pick = (v) => {
    if (typeof v !== 'string' || !v.trim()) return null;
    const s = v.trim().toLowerCase();
    return LOCAL_SOURCES.includes(s) ? null : v.trim().slice(0, 160);
  };
  for (const k of EXTERNAL_KEYS) {
    const hit = pick(r[k]);
    if (hit) return hit;
  }
  for (const k of ['sourceHash', 'source', 'origin']) {
    const hit = pick(prov[k]);
    if (hit) return hit;
  }
  return 'local';
}

/** 是否带「外部来源」标记。本机条目一律 false。 */
export function isExternalOrigin(row) {
  const r = row && typeof row === 'object' && !Array.isArray(row) ? row : {};
  const prov = r.provenance && typeof r.provenance === 'object' ? r.provenance : {};
  const src = String(prov.source || r.source || '').trim().toLowerCase();
  if (src && !LOCAL_SOURCES.includes(src)) return true;
  if (r.untrusted === true || prov.untrusted === true) return true;
  return originOf(row) !== 'local';
}

export function createMemoryTrust(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const trusted = new Set(
    (Array.isArray(o.trustedOrigins) ? o.trustedOrigins : [])
      .filter((x) => typeof x === 'string' && x.trim())
      .map((x) => x.trim().slice(0, 160)),
  );
  let quarantinedTotal = 0;

  const key = (v) => String(v == null ? '' : v).trim().slice(0, 160);

  return Object.freeze({
    /** 单条判定：是否允许进接地段。 */
    isTrusted(row) {
      if (!isExternalOrigin(row)) return true;
      return trusted.has(originOf(row));
    },
    /** 批量过滤，返回放行与隔离两侧，供可观测性使用。 */
    gate(rows) {
      const list = Array.isArray(rows) ? rows : [];
      const allowed = [];
      const quarantined = [];
      for (const r of list) {
        if (this.isTrusted(r)) allowed.push(r);
        else quarantined.push({ origin: originOf(r), level: String((r && r.level) || 'memory') });
      }
      quarantinedTotal += quarantined.length;
      return Object.freeze({ rows: Object.freeze(allowed), quarantined: Object.freeze(quarantined), count: quarantined.length });
    },
    trust(origin) {
      const k = key(origin);
      if (!k || k === 'local') return { ok: false, reason: '来源标识为空，或本机来源无需信任' };
      trusted.add(k);
      return { ok: true, origin: k };
    },
    revoke(origin) {
      const k = key(origin);
      const had = trusted.delete(k);
      return { ok: true, origin: k, changed: had };
    },
    list() { return Object.freeze([...trusted].sort()); },
    stats() {
      return Object.freeze({ trusted: trusted.size, quarantinedTotal, localDefault: 'allow', externalDefault: 'quarantine' });
    },
  });
}

export default { originOf, isExternalOrigin, createMemoryTrust };
