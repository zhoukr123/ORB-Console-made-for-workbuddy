/* 生活痕迹层（life traces）——「人设能写，生活痕迹写不出来」的 ORB 收敛版。
 *
 * 灵感来自 BV17Vxm6FEqy 的热评：照片背景会跟着当时在哪儿走，比图灵测试更有活人感。
 * 但**生成式照片恰好是最容易伪造的痕迹**，长期反而摧毁真实性。所以 ORB 做更诚实的一版：
 * 不给好看的假照片、不写日记体叙述、不推测地点，只留**由真实事件累积、可逐条对账**的账本。
 *
 * 硬边界：
 *   1) 痕迹只能由宿主报告的真实事件生成，**任何自由文本都不入库**（text 字段直接忽略并计数）；
 *   2) 每条只有 {seq, at, kind, source, ref, digest, prev}，append-only + sha256 链；
 *   3) ref 必须匹配受限标识字符集，禁止塞用户原话 / 路径 / 密钥；
 *   4) 伙伴形态默认受限 → **纯内存、不落盘**，persistent:false / sessionBound:true，
 *      桥退出后账本即消失。绝不为了「能留下来」偷偷写文件；
 *   5) 零模型调用、零外发、零权限字段；不生成叙述、不生成照片、不推断位置。
 */
import { createHash } from 'node:crypto';
import { evidenceId } from './memoryLayering.mjs';

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const REF_RE = /^[A-Za-z0-9._:-]{0,64}$/;

export const KIND = Object.freeze({
  MODE: 'session.mode',
  CHAT: 'session.chat',
  GUARD: 'guard.rewrite',
  IDLE: 'idle.consolidate',
  METRICS: 'metrics.tick',
  LTRR: 'ltrr.probe',
  MARK: 'session.mark',
  /* 观察层开关开合（2026-11-11 晚）。只记 scope 与开合，不记任何看到的内容。 */
  OBSERVE: 'observe.toggle',
});

export const SOURCE = Object.freeze({ HOST: 'host', TIMER: 'timer', USER: 'user' });
export const KIND_IDS = Object.freeze(Object.values(KIND));
export const MAX_ENTRIES = 2000;
export const GENESIS = '0'.repeat(64);

export const DENY = Object.freeze({
  BAD_KIND: 'trace-bad-kind',
  BAD_SOURCE: 'trace-bad-source',
  BAD_REF: 'trace-bad-ref',
  FULL: 'trace-full',
});

export function createLifeTraces(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const entries = [];
  const kinds = Object.create(null);
  let seq = 0;
  let head = GENESIS;
  let ignoredFields = 0;
  let rejected = 0;

  /** 追加一条痕迹。opts 里除 at/source/ref 之外的字段（尤其 text）一律忽略并计数。 */
  function append(kind, opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (!KIND_IDS.includes(kind)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_KIND }); }
    const source = String(o.source || SOURCE.HOST);
    if (!Object.values(SOURCE).includes(source)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_SOURCE }); }
    const ref = String(o.ref == null ? '' : o.ref);
    if (!REF_RE.test(ref)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_REF }); }
    ignoredFields += Object.keys(o).filter((k) => !['at', 'source', 'ref'].includes(k)).length;
    if (entries.length >= MAX_ENTRIES) { rejected += 1; return freeze({ ok: false, code: DENY.FULL }); }

    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    seq += 1;
    const digest = sha([head, String(seq), String(at), kind, source, ref].join('|'));
    const row = freeze({ seq, at, kind, source, ref, digest, prev: head });
    entries.push(row);
    kinds[kind] = (kinds[kind] || 0) + 1;
    head = digest;
    return freeze({ ok: true, seq, digest, kind, at });
  }

  /** 重算整条链。任何一条被改 / 被删都会在这里暴露。 */
  function verify() {
    let h = GENESIS;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (e.prev !== h || e.seq !== i + 1) return freeze({ ok: false, at: i + 1 });
      const d = sha([h, String(e.seq), String(e.at), e.kind, e.source, e.ref].join('|'));
      if (d !== e.digest) return freeze({ ok: false, at: i + 1 });
      h = e.digest;
    }
    return freeze({ ok: true, checked: entries.length, head: h });
  }

  function recent(n = 5) {
    const k = Math.max(0, Math.min(20, Number(n) || 5));
    return freeze(entries.slice(-k));
  }

  /* 取 seq 之后的条目（增量同步用）。上限 200 条，避免一次拉爆。 */
  function since(afterSeq = 0, limit = 100) {
    const from = Math.max(0, Number(afterSeq) || 0);
    const cap = Math.max(1, Math.min(200, Number(limit) || 100));
    const out = [];
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].seq > from) { out.push(entries[i]); if (out.length >= cap) break; }
    }
    return freeze(out);
  }

  /* ---------- 痕迹 → 七层记忆条目 ----------
   *
   * 用户要求「可以把生活痕迹放到记忆」，这条通道就是为此开的。三条硬约束：
   *   ① **只拼模板，不写叙述**：content 里只出现 kind / source / ref / 时间这四个
   *      已经过白名单校验的字段，绝不生成「今天陪你看了一下午代码」这种编造经历。
   *   ② **fact 层而不是 soul 层**：痕迹是「有件事发生过」的可核对事实，
   *      不是关于「我是谁」的自传（soul 层是 append-only 成长日志，另有一套）。
   *   ③ **fact_key 幂等**：同一 seq 永远映射到同一个键，重复同步不会产生重复条目，
   *      也不会把旧条目误封口。
   *
   * 返回的记忆条目形状对齐 desktop/memory.js 的 insert()：
   *   { level, title, content, fact_key, keywords, importance }
   */
  function toMemoryRow(e) {
    if (!e || !KIND_IDS.includes(e.kind)) return null;
    const iso = new Date(e.at).toISOString().replace('.000Z', 'Z');
    const refPart = e.ref ? `，引用 ${e.ref}` : '';
    return freeze({
      level: 'fact',
      title: `生活痕迹 #${e.seq} · ${e.kind}`,
      content: `${iso} 发生 ${e.kind}（来源 ${e.source}${refPart}）。这是结构化事件记录，不是回忆叙述，也不含任何内容原文。`,
      fact_key: `life-trace:${e.seq}`,
      /* L0 证据指针（2026-11-16 分层）：锚点层每条都能回溯到痕迹账本里的那一条。
         source_ref 用账本 seq 作稳定 id，digest 只放在快照里供对账，不进记忆正文。 */
      source_ref: evidenceId('trace', `seq-${e.seq}`),
      provenance: 'deterministic',
      keywords: freeze(['生活痕迹', e.kind, e.source]),
      importance: 1,
    });
  }

  /** 把 seq 之后的痕迹批量转成记忆条目（跳过转不出来的）。 */
  function memoryRows(afterSeq = 0, limit = 100) {
    const rows = [];
    for (const e of since(afterSeq, limit)) {
      const r = toMemoryRow(e);
      if (r) rows.push(r);
    }
    return freeze(rows);
  }

  function snapshot() {
    const v = verify();
    return freeze({
      ok: true, count: entries.length, head, chainOk: v.ok,
      kinds: freeze({ ...kinds }),
      recent: recent(5),
      rejected, ignoredFields,
      /* 诚实边界：不落盘、不跨重启、无照片无叙述无位置。 */
      persistent: false, sessionBound: true, writes: 0,
      generatedText: false, narrative: false,
      photos: false, location: false,
      modelCalls: 0, outbound: 0,
      maxEntries: MAX_ENTRIES,
      /* 记忆同步的落点在渲染进程（desktop/memory.js 的七层库），桥碰不到它，
         所以这里只承诺「能导出成 fact 条目」，不假装已经写进去了。 */
      memoryExported: false,   /* 桥不写记忆库 */
      memoryChannel: 'renderer-ipc',
      toMemoryLevel: 'fact',
      /* 分层：痕迹是 L0 证据，导出的行是 L1 锚点，靠 source_ref 指回本账本。 */
      memoryTier: 'anchor',
      evidenceSource: 'trace',
    });
  }

  return freeze({ append, verify, recent, since, memoryRows, toMemoryRow, snapshot, KIND, SOURCE, DENY });
}

export default { createLifeTraces, KIND, SOURCE, KIND_IDS, DENY, MAX_ENTRIES };
