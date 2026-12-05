/* 桥侧只读记忆视图（memory view）—— 把七层记忆库接进伙伴态链路。
 *
 * 为什么单独一层：
 *   · orb/desktop/memory.js 是**渲染层 CommonJS**，桥是 ESM 进程；直接 require 会破坏
 *     「桥 → 模块、模块不 import 桥」的单向依赖，也会把渲染层的 ctx 状态拖进桥。
 *   · 伙伴态不写盘：这里只 fs.readFileSync 读 <DATA_DIR>/memory/memory.json，
 *     **绝不写盘、绝不 require 渲染层模块、绝不改记忆库**。零外部依赖。
 *   · v1 / v2 兼容：v1 老库没有时态字段与 tombstones，按 memory.js 的 normalizeRow 语义补齐。
 *
 * 一处刻意收编：开发态 DATA_DIR 默认就是仓库根，记忆库落在 <root>/memory/memory.json。
 * 那个 99B 的未跟踪文件不是垃圾，是**真实记忆库（当前空库）**；本模块读它，
 * 并在 .gitignore 里排除运行期数据，让它从「莫名未跟踪」变成「有明确用途且正确忽略」。
 *
 * 对外三条链：
 *   · currentRows()  → chatGrounding 的注入候选 / semanticRecall 的语料；
 *   · resolveCurrent(factKey, at) → LTRR 的当前版本命中判定；
 *   · matureProbes(at) → 从记忆库天然派生跨周探针，LTRR 不必等人工注册就能真测。
 *
 * ── 遗忘曲线（2026-11-13 补）──────────────────────────────────────────────
 * 七层记忆**本体**原来没有遗忘：只要 active + 在有效期内就永远等权参与召回。
 * 现在每一行都带 `retention`（艾宾浩斯保持率）+ `tier`（衰减档），由
 * memoryDecay.mjs 按层算，importance 调制稳定度，被召回过的行稳定度上升。
 * 纪律不变：
 *   · 只**算**不**删** —— 曲线不在这里动磁盘，删不删归存储层（tombstone 才是删）；
 *   · 身份 / 承诺 / 规则 / 事实四层是 immutable 档，r 恒 1，等于「核心记忆不衰减」；
 *   · 强化账（id → 次数）由桥注入的 hits 账负责持久化，本模块自己仍不写记忆库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { retentionOf, tierFor, evictable } from './memoryDecay.mjs';

const freeze = (v) => Object.freeze(v);
const LEVELS = Object.freeze(['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);

/* 层 → 曲线档的显式映射。比 TIER_ALIASES 的模糊匹配更严格：七层记忆是**我们的**层，
   每一层该不该衰减必须由这里写死，不能靠字符串碰巧命中。 */
export const LEVEL_TIER = Object.freeze({
  soul: 'immutable',      // 身份：我是谁，不衰减
  rules: 'immutable',     // 规则 / 边界：承诺不衰减
  fact: 'immutable',      // 已确认事实：不衰减（改了是 supersede，不是遗忘）
  user: 'long',           // 关于用户：慢衰减，靠 importance 顶住
  project: 'long',        // 项目：慢衰减
  lesson: 'long',         // 教训：慢衰减
  topic: 'semantic',      // 话题 / 语义摘要：中速衰减
});
export const WEEK_MS = 7 * 24 * 3600 * 1000;

/** 与 memory.js isCurrent 同语义：活跃 + 在有效期内 + 已写入日志。 */
export function isCurrent(r, at) {
  if (!r || r.tombstone === true || r.status !== 'active') return false;
  const from = Number(r.valid_from || r.created_at || 0);
  const to = (r.valid_to === null || r.valid_to === undefined) ? Infinity : Number(r.valid_to);
  const tx = Number(r.tx_time || r.updated_at || 0);
  return from <= at && to > at && tx <= at;
}

export function createMemoryView(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const file = typeof opts.file === 'string' && opts.file
    ? opts.file
    : path.join(process.env.ORB_DATA_DIR || path.resolve(process.cwd(), '..'), 'memory', 'memory.json');
  /* 强化账（id → 召回次数）。不注入就退化成「本次进程内计数」，语义仍然成立，
     只是重启后复习记录归零 —— 这是可接受的降级，不是错误。 */
  const hits = opts.hits && typeof opts.hits.get === 'function' && typeof opts.hits.bump === 'function'
    ? opts.hits : null;
  let lastReadOk = false;
  let lastError = null;

  function read() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) { lastReadOk = false; lastError = 'missing'; return { rows: [], tombstones: [], version: 0 }; }
    let j;
    try { j = JSON.parse(raw); }
    catch { lastReadOk = false; lastError = 'parse-error'; return { rows: [], tombstones: [], version: 0 }; }
    const rowsObj = j && typeof j.rows === 'object' && j.rows ? j.rows : {};
    const tombs = Array.isArray(j && j.tombstones) ? j.tombstones : [];
    lastReadOk = true; lastError = null;
    return { rows: rowsObj, tombstones: tombs, version: Number(j && j.version) || 1 };
  }

  /** 扁平化成统一结构，字段名对齐 chatGrounding.eligible / semanticRecall。 */
  function allRows(at = clock()) {
    const { rows, tombstones } = read();
    const tombSet = new Set(tombstones.map((t) => String(t && (t.id || t))).filter(Boolean));
    const out = [];
    for (const lv of LEVELS) {
      const arr = Array.isArray(rows[lv]) ? rows[lv] : [];
      for (const r of arr) {
        if (!r || typeof r !== 'object') continue;
        const id = String(r.id || '');
        const isTomb = r.tombstone === true || tombSet.has(id);
        const created = Number(r.created_at) || Number(r.valid_from) || 0;
        const importance = Math.max(1, Math.min(4, Number(r.importance) || 1));
        /* 保持率按「这一层该不该忘」算：年龄从创建算起，但**被 supersede 之后就不再复习**，
           所以用「最近一次被写」（txTime）当复习时点更贴近真实——改过一次 = 又见了一次。 */
        const seenAt = Math.max(created, Number(r.tx_time) || Number(r.updated_at) || created);
        const tierName = LEVEL_TIER[lv] || 'episodic';
        const ret = retentionOf({
          at: seenAt || created, now: at, importance,
          hits: hits && id ? hits.get(id) : 0, kind: tierName,
        });
        const o = freeze({
          id,
          level: lv,
          /* 来源标记要给信任门看得到：以前只拿它算 trusted/untrusted 两个布尔，
             原始来源被丢掉，上层无法区分「本机写的」和「迁移进来但清洗过的」。 */
          source: String(r.source || 'local').slice(0, 80),
          originHash: typeof r.origin_hash === 'string' ? r.origin_hash.slice(0, 160) : null,
          title: typeof r.title === 'string' ? r.title.slice(0, 200) : '',
          text: typeof r.content === 'string' ? r.content.slice(0, 2000) : '',
          /* 理解视图（2026-12-01）：角色解读与事实分开带出，召回按理解匹配。 */
          subjective: typeof r.subjective === 'string' ? r.subjective.slice(0, 600) : '',
          asOf: Number.isFinite(Number(r.asOf)) ? Number(r.asOf)
            : (Number(r.valid_from) || Number(r.created_at) || 0),
          disputed: Number(r.disputed) > 0 || r.disputedAt != null,
          disputedAt: Number.isFinite(Number(r.disputedAt)) ? Number(r.disputedAt) : null,
          status: String(r.status || 'active'),
          tombstone: isTomb,
          superseded: r.status === 'superseded' || !!r.superseded_by,
          supersededBy: r.superseded_by ? String(r.superseded_by) : null,
          factKey: r.fact_key ? String(r.fact_key) : null,
          validFrom: Number(r.valid_from) || created,
          validTo: (r.valid_to === null || r.valid_to === undefined) ? null : Number(r.valid_to),
          txTime: Number(r.tx_time) || Number(r.updated_at) || created,
          createdAt: created,
          importance,
          /* 遗忘曲线：r ∈ (0,1]，immutable 层恒 1；tier 供调用方按档取参数。 */
          retention: ret.r,
          tier: ret.tier,
          ageMs: ret.ageMs || 0,
          recalls: hits && id ? hits.get(id) : 0,
          /* 记忆库是用户本地主体记忆，默认 trusted；只有显式外部来源标不可信。 */
          trusted: !['external', 'remote', 'untrusted'].includes(String(r.source || '')),
          untrusted: ['external', 'remote', 'untrusted'].includes(String(r.source || '')),
          isCurrent: !isTomb && isCurrent(r, at),
        });
        out.push(o);
      }
    }
    return freeze(out);
  }

  /** 召回即复习：把这一轮真的被带出去的 id 记一次，稳定度上升。
   *  只记 id 不记内容；hits 账不注入时这里是空操作（不是错误）。 */
  function noteHit(ids) {
    if (!hits) return freeze({ ok: true, bumped: 0, reason: 'no-hit-store' });
    return hits.bump(Array.isArray(ids) ? ids : [ids]);
  }

  function currentRows(at = clock()) {
    return freeze(allRows(at).filter((r) => r.isCurrent));
  }

  /** LTRR 用：按业务键找当前正确版本。返回结构对齐 ltrr.check 的判据。 */
  function resolveCurrent(factKey, at = clock()) {
    const key = String(factKey || '');
    if (!key) return freeze({ found: false });
    const rows = allRows(at);
    const hit = rows.filter((r) => r.factKey === key || r.id === key);
    if (!hit.length) return freeze({ found: false });
    const cur = hit.find((r) => r.isCurrent);
    if (cur) {
      return freeze({ found: true, isCurrent: true, superseded: false, tombstone: false,
        text: (cur.title ? cur.title + ' ' : '') + cur.text, id: cur.id, at });
    }
    const old = hit[0];
    return freeze({ found: true, isCurrent: false,
      superseded: old.superseded || old.status === 'superseded',
      tombstone: old.tombstone, status: old.status,
      text: (old.title ? old.title + ' ' : '') + old.text, id: old.id, at });
  }

  /** 天然跨周探针：创建满 7 天且当前仍 active 的 fact / rules 行，直接当探针用。
      这样 LTRR 不需要人工注册也能真测；没有老数据时诚实返回空。 */
  function matureProbes(at = clock()) {
    const out = [];
    for (const r of currentRows(at)) {
      if (!['fact', 'rules', 'user'].includes(r.level)) continue;
      if (!r.createdAt || at - r.createdAt < WEEK_MS) continue;
      const key = r.factKey || r.id;
      if (!key) continue;
      out.push(freeze({
        id: 'probe-' + r.id,
        factKey: key,
        /* 期望摘要取正文前 24 字，与 ltrr 的 matches 判据对齐。 */
        expected: (r.title ? r.title + ' ' : '') + r.text.slice(0, 60),
        level: r.level,
        learnedAt: r.createdAt,
      }));
    }
    return freeze(out);
  }

  function snapshot(at = clock()) {
    const all = allRows(at);
    const cur = all.filter((r) => r.isCurrent);
    const byLevel = {};
    for (const lv of LEVELS) byLevel[lv] = cur.filter((r) => r.level === lv).length;
    /* 「该忘的」= 保持率已掉到档位阈值下、且从来没被复习过。**只是统计，不删**：
       tombstone 才是删，遗忘只影响它还能不能抢到注入预算。 */
    const forgotten = cur.filter((r) => evictable({ r: r.retention, hits: r.recalls, kind: r.tier }));
    const reinforced = cur.filter((r) => r.recalls > 0);
    return freeze({
      ok: true, file, readOk: lastReadOk, error: lastError,
      total: all.length, current: cur.length,
      byLevel: freeze(byLevel),
      superseded: all.filter((r) => r.superseded).length,
      tombstones: all.filter((r) => r.tombstone).length,
      matureProbes: matureProbes(at).length,
      /* 遗忘曲线是否真的作用在七层记忆本体上 —— 这四项就是「有没有接上」的判据。 */
      decay: freeze({
        curve: 'ebbinghaus+power',
        applied: true,
        levels: LEVEL_TIER,
        reinforced: reinforced.length,
        forgotten: forgotten.length,
        hitStore: hits ? hits.snapshot() : null,
        deletes: 0,
      }),
      readOnly: true, writes: 0, outbound: 0, modelCalls: 0,
      /* 明确：桥侧只读，正文只在服务端内部流转，前端拿不到原始记忆库。 */
      plaintextToFrontend: false,
    });
  }

  return freeze({ allRows, currentRows, resolveCurrent, matureProbes, snapshot, noteHit,
    tierOf: (level) => LEVEL_TIER[level] || 'episodic',
    file: () => file });
}

export default { createMemoryView, isCurrent, WEEK_MS, LEVEL_TIER };
