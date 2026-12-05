/* sourceContract.mjs — SourceKind 契约、health 独占、幂等键（Super-agent 社区实践提取）
 *
 * 纯逻辑层。三条来自社区全仓读码 / inbox 目录协议 / Cookbook：
 *   ① 扩展一个 Source 不改核心，字段声明即 descriptor；health 条目注册时独占、撞名即拒；
 *   ② Trigger id 由 conversation+id 派生做重放安全；out/ 文件名即消息 id 天然幂等；
 *   ③ Outbox 先提交本地记录再执行外部动作，回执只记本地状态（不冒充跨系统保证）。
 */
const freeze = Object.freeze;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const str = (v, n = 80) => String(v == null ? '' : v).slice(0, n);

export const CODE = freeze({
  OK: 'ok', BAD_KIND: 'bad-source-kind', BAD_FIELDS: 'bad-fields',
  DUPLICATE: 'duplicate-source-name', DUPLICATE_HEALTH: 'duplicate-health-id',
  NO_LOCAL_RECORD: 'no-local-record-first',
});

/** 幂等键：conversation + id 派生。同键重复只算一次。 */
export function triggerKey(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const conv = str(i.conversation, 120);
  const id = str(i.id, 120);
  if (!conv || !id) return '';
  return conv + '#' + id;
}

/** SourceKind 契约：name / configSchema.fields / health 条目 / 回复适配器。 */
export function validateSourceKind(kind = {}) {
  const k = kind && typeof kind === 'object' ? kind : {};
  const name = str(k.name, 64);
  if (!ID_RE.test(name)) return freeze({ ok: false, code: CODE.BAD_KIND, reason: '来源名不合法' });
  const fields = k.configSchema && Array.isArray(k.configSchema.fields) ? k.configSchema.fields : [];
  if (!fields.length) return freeze({ ok: false, code: CODE.BAD_FIELDS, reason: '缺 configSchema.fields，无法生成 descriptor' });
  const healthId = str(k.health && k.health.id ? k.health.id : name, 64);
  const descriptor = freeze({
    name,
    healthId,
    fields: freeze(fields.map((f) => freeze({ key: str(f && f.key, 40), type: str(f && f.type, 20) }))),
    hasAdmission: Boolean(k.admission),
    hasReplyAdapter: Boolean(k.replyAdapter),
    hasThreadReader: Boolean(k.threadReader),
  });
  return freeze({ ok: true, code: CODE.OK, descriptor, reason: '' });
}

/** 注册表：来源名与 health id 都独占，撞名一律拒绝（不覆盖、不静默改名）。 */
export function createSourceRegistry() {
  const byName = new Map();
  const health = new Set();
  let rejected = 0;
  return freeze({
    register: (kind) => {
      const v = validateSourceKind(kind);
      if (!v.ok) { rejected += 1; return v; }
      if (byName.has(v.descriptor.name)) {
        rejected += 1;
        return freeze({ ok: false, code: CODE.DUPLICATE, reason: '来源名已注册' });
      }
      if (health.has(v.descriptor.healthId)) {
        rejected += 1;
        return freeze({ ok: false, code: CODE.DUPLICATE_HEALTH, reason: 'health 条目撞名即拒' });
      }
      byName.set(v.descriptor.name, v.descriptor);
      health.add(v.descriptor.healthId);
      return freeze({ ok: true, code: CODE.OK, descriptor: v.descriptor });
    },
    has: (name) => byName.has(str(name, 64)),
    list: () => freeze([...byName.values()]),
    stats: () => freeze({ count: byName.size, health: health.size, rejected }),
  });
}

/** Outbox 纪律：先本地记录，回执只记本地状态。 */
export function outboxReceipt(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const localFirst = i.localRecord === true;
  return freeze({
    ok: localFirst,
    code: localFirst ? CODE.OK : CODE.NO_LOCAL_RECORD,
    localOnly: true,
    note: '本地回执不构成跨系统 exactly-once 保证；外部结果以对方回执为准',
    recordedAt: Number.isFinite(Number(i.at)) ? Number(i.at) : null,
  });
}

/** 幂等集合：同一 triggerKey 只接受一次（对应「同一 Trigger 被接受两次只创建一个 Ticket」）。 */
export function createIdempotency() {
  const seen = new Set();
  return freeze({
    accept: (i) => {
      const k = triggerKey(i);
      if (!k) return freeze({ ok: false, code: 'bad-key' });
      if (seen.has(k)) return freeze({ ok: false, code: 'duplicate', key: k });
      seen.add(k);
      return freeze({ ok: true, code: CODE.OK, key: k });
    },
    has: (i) => seen.has(triggerKey(i)),
    stats: () => freeze({ size: seen.size }),
  });
}

export default { CODE, triggerKey, validateSourceKind, createSourceRegistry, outboxReceipt, createIdempotency };
