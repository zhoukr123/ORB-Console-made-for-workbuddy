/* M2 temporalStore —— 双时态 append-only 存储（构建期内建，零外部依赖）。
 *
 * 两个时间轴，别混：
 *   validFrom  = 这条事实在业务上从何时生效（可以被后来的版本"截断"）
 *   txTime     = 这条记录何时被写进日志（只增不改，永不回写）
 * 历史记录**从不被修改**：validTo 不落盘，查询时按「截至 txAt 已知的日志」派生。
 * 这样「改人格卡后旧卡 valid_to 有值」和「按任意历史时点查询仍能还原当时认知」
 * 可以同时成立，而不会为了写 valid_to 破坏 append-only。
 *
 * 安全边界：
 *   · 情感域（affect）一律拒绝写入主体记忆，必须走独立 vault；
 *   · untrusted 来源不能写灵魂卡 / 准则层 —— 网页、OCR、ASR、远程清单改不了人格；
 *   · 每条写入带 provenance.sourceHash，载荷被篡改可检出。
 *
 * 本模块纯内存、零副作用：不自己写盘、不发请求。持久化由调用方在助理态决定，
 * 伙伴态只读期间连桥自己的内存都不写业务数据。
 */

import { createHash } from 'node:crypto';

export const KIND = Object.freeze({
  SOUL: 'soul',           // 灵魂卡版本链
  PRINCIPLE: 'principle', // 准则层投影
  FACT: 'fact',           // 关系事实
});

export const REFUSE = Object.freeze({
  AFFECT_ISOLATED: 'affect-domain-isolated',
  UNTRUSTED: 'untrusted-provenance',
  BAD_INPUT: 'bad-input',
  NOT_FOUND: 'not-found',
});

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
const clone = (v) => JSON.parse(JSON.stringify(v));
const freeze = (v) => Object.freeze(v);
const refuse = (code, reason) => freeze({ ok: false, code, reason });

export function createTemporalStore(opts = {}) {
  const log = [];                       // append-only，只 push，不 splice / 不改元素
  let seq = 0;
  const txClock = typeof opts.txClock === 'function' ? opts.txClock : () => Date.now();
  const validClock = typeof opts.validClock === 'function' ? opts.validClock : () => Date.now();

  function append(input = {}) {
    const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const entity = typeof o.entity === 'string' ? o.entity.trim() : '';
    const kind = o.kind;
    if (!entity || !Object.values(KIND).includes(kind)) return refuse(REFUSE.BAD_INPUT, 'entity / kind 非法');
    if (o.affect === true || kind === 'affect' || o.domain === 'affect') {
      return refuse(REFUSE.AFFECT_ISOLATED, '情感域必须走独立 vault，不进主体记忆');
    }
    const prov = o.provenance && typeof o.provenance === 'object' && !Array.isArray(o.provenance) ? o.provenance : {};
    const source = typeof prov.source === 'string' ? prov.source.trim() : '';
    if (!source) return refuse(REFUSE.BAD_INPUT, '缺少 provenance.source');
    if (prov.untrusted === true && (kind === KIND.SOUL || kind === KIND.PRINCIPLE)) {
      return refuse(REFUSE.UNTRUSTED, '不可信来源不能写人格卡 / 准则层');
    }
    let payload;
    try { payload = clone(o.payload == null ? {} : o.payload); } catch { return refuse(REFUSE.BAD_INPUT, 'payload 不可序列化'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return refuse(REFUSE.BAD_INPUT, 'payload 必须是对象');

    const validFrom = Number.isFinite(Number(o.validFrom)) ? Number(o.validFrom) : validClock();
    const sourceHash = sha256(JSON.stringify({ entity, kind, payload, source }));
    seq += 1;
    const rec = freeze({
      seq, entity, kind, payload: freeze(payload),
      validFrom, txTime: txClock(),
      provenance: freeze({
        source, sourceHash,
        untrusted: prov.untrusted === true,
        rollbackOf: Number.isInteger(prov.rollbackOf) ? prov.rollbackOf : null,
      }),
    });
    log.push(rec);
    return freeze({ ok: true, seq, record: rec });
  }

  /* 只知道 txAt 之前写入的记录，才算得出当时的 validTo —— 否则会拿未来知识回溯，
     那就不是双时态，是作弊。 */
  function knownAt(txAt) { return log.filter((r) => r.txTime <= txAt); }
  function validToAt(rec, known) {
    const next = known.find((r) => r.entity === rec.entity && r.seq > rec.seq);
    return next ? Math.max(rec.validFrom, next.validFrom) : null;
  }

  function asOf(entity, query = {}) {
    const va = Number.isFinite(Number(query.validAt)) ? Number(query.validAt) : Infinity;
    const ta = Number.isFinite(Number(query.txAt)) ? Number(query.txAt) : Infinity;
    const known = knownAt(ta);
    const cands = known.filter((r) => r.entity === entity && r.validFrom <= va);
    for (let i = cands.length - 1; i >= 0; i--) {
      const r = cands[i];
      const vt = validToAt(r, known);
      if (vt === null || vt > va) {
        return freeze({ seq: r.seq, entity, kind: r.kind, payload: r.payload, validFrom: r.validFrom, validTo: vt, txTime: r.txTime });
      }
    }
    return null;
  }

  const current = (entity) => asOf(entity, {});

  /* 注入用投影：只含当前生效的那一版，历史卡一个字都不带出去。 */
  function project(entity) {
    const c = current(entity);
    if (!c) return null;
    return freeze({
      entity, seq: c.seq, kind: c.kind, payload: c.payload,
      hash: log.find((r) => r.seq === c.seq).provenance.sourceHash,
      versions: log.filter((r) => r.entity === entity).length,
    });
  }

  /* 回滚不删历史：追加一条指向旧版本的新版本，版本链继续往前长。 */
  function rollback(entity, targetSeq, reason = '') {
    const target = log.find((r) => r.entity === entity && r.seq === Number(targetSeq));
    if (!target) return refuse(REFUSE.NOT_FOUND, '目标版本不存在');
    return append({
      entity, kind: target.kind, payload: target.payload,
      provenance: { source: 'rollback:' + String(reason).slice(0, 80), rollbackOf: target.seq },
    });
  }

  function history(entity) {
    const known = knownAt(Infinity);
    return freeze(log.filter((r) => !entity || r.entity === entity).map((r) => freeze({
      seq: r.seq, entity: r.entity, kind: r.kind,
      validFrom: r.validFrom, validTo: validToAt(r, known), txTime: r.txTime,
      provenance: r.provenance,
    })));
  }

  function verify(record) {
    if (!record || !record.provenance) return false;
    const p = record.provenance;
    return p.sourceHash === sha256(JSON.stringify({
      entity: record.entity, kind: record.kind, payload: record.payload, source: p.source,
    }));
  }

  function dump() { return freeze({ seq, log: log.map((r) => clone(r)) }); }
  function load(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.log)) return false;
    log.length = 0;
    for (const r of snapshot.log) if (r && Number.isInteger(r.seq) && r.provenance) log.push(freeze(r));
    seq = log.reduce((m, r) => Math.max(m, r.seq), 0);
    return true;
  }
  function stats() {
    return freeze({
      records: log.length, seq,
      entities: [...new Set(log.map((r) => r.entity))].length,
      byKind: Object.values(KIND).reduce((o, k) => ({ ...o, [k]: log.filter((r) => r.kind === k).length }), {}),
      appendOnly: true,
    });
  }

  return freeze({ append, asOf, current, project, rollback, history, verify, dump, load, stats });
}

export default { createTemporalStore, KIND, REFUSE };
