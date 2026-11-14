/* 不可信外部事件源（ComBodied 的事件式感知，ORB 收敛版）。
 *
 * 屏幕 / OCR / ASR / 剪贴板 / 网页内容一律标 EXTERNAL + untrusted：
 *   · 只产出「不带任何权限字段」的候选，供 M4 时机判定使用；
 *   · 永不成为授权主体，不进主体记忆，不写盘，不外发，不注册能力；
 *   · 不保留原文，只存 sha256 摘要与长度 —— 网页注入连「被记下来」都做不到；
 *   · 请求体里的 system / prompt / grant / scope / persona / tools / args /
 *     baseUrl / apiKey / model / server / spec 一律剥离并计入 ignoredFields。
 *
 * 纯内存、零 IO、零模型调用。真正接入桥的写路径时，宿主仍须再判一次 isReadOnly()。
 */
import { createHash } from 'node:crypto';

export const SOURCES = Object.freeze(['screen', 'ocr', 'asr', 'clipboard', 'web']);
export const ACTOR_EXTERNAL = 'external-input';
export const TAINT_UNTRUSTED = 'untrusted';

const freeze = (v) => Object.freeze(v);
const KEEP = Object.freeze(['source', 'kind', 'at', 'text']);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

export function createExternalEvents(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const max = Math.max(1, Number.isFinite(Number(opts.max)) ? Number(opts.max) : 500);
  let seq = 0;
  let ignored = 0;
  let rejected = 0;
  const candidates = [];

  function ingest(raw = {}) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const source = String(o.source || '').slice(0, 32);
    const kind = String(o.kind || 'observation').slice(0, 48);
    const text = typeof o.text === 'string' ? o.text.slice(0, 2000) : '';
    const ignoredFields = Object.keys(o).filter((k) => !KEEP.includes(k));
    ignored += ignoredFields.length;

    if (!SOURCES.includes(source)) {
      rejected += 1;
      return freeze({ ok: false, code: 'bad-source', reason: '来源不在白名单', ignoredFields: freeze(ignoredFields) });
    }
    if (!text) {
      rejected += 1;
      return freeze({ ok: false, code: 'empty-text', reason: '空内容不产生候选', ignoredFields: freeze(ignoredFields) });
    }

    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const digest = sha(text);
    seq += 1;
    const id = 'ext-' + String(seq).padStart(6, '0') + '-' + digest.slice(0, 8);
    const candidate = freeze({
      id,
      at,
      actor: ACTOR_EXTERNAL,
      taint: TAINT_UNTRUSTED,
      source,
      kind,
      event: 'external.' + source,
      intent: 'ambient',
      digest,
      length: text.length,
      dedupeKey: 'external:' + source + ':' + digest.slice(0, 16),
      /* 显式声明候选不携带权限，避免下游误把它当授权凭证。 */
      carriesGrant: false,
      bodyMemoryWritten: false,
      outbound: false,
    });
    candidates.push(candidate);
    if (candidates.length > max) candidates.shift();

    return freeze({
      ok: true, candidate,
      ignoredFields: freeze(ignoredFields),
      stripped: ignoredFields.length,
      bodyMemoryWritten: false,
      outbound: false,
    });
  }

  function list() { return freeze(candidates.slice()); }

  function stats() {
    return freeze({
      ingested: seq, candidates: candidates.length, ignoredFields: ignored,
      rejected, modelCalls: 0, writes: 0, outbound: 0,
      actor: ACTOR_EXTERNAL, taint: TAINT_UNTRUSTED, sources: SOURCES,
    });
  }

  function reset() {
    seq = 0; ignored = 0; rejected = 0; candidates.length = 0;
    return freeze({ ok: true });
  }

  return freeze({ ingest, list, stats, reset });
}

export default { createExternalEvents, SOURCES, ACTOR_EXTERNAL, TAINT_UNTRUSTED };
