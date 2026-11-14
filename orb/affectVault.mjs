/* 情感域隔离 vault（构建期内建，零外部依赖）。
 *
 * 情感内容是最高敏感级，四条隔离线一条都不能少：
 *   1) 独立目录：路径由调用方注入，不与主体记忆共用存储；
 *   2) 独立密钥：AES-256-GCM，密钥与主体记忆完全分离，可单独轮换 / 销毁；
 *   3) 独立导出：默认拒绝，必须显式 authorize；导出的仍是密文，且不含密钥；
 *   4) 一键抹除：撤授权 + 删密文 + 吊销 receipt 引用 + 留删除凭证。
 *
 * 另外：明文绝不进事件日志、绝不进普通导出、绝不进七层记忆主体。
 * 事件与 summary 只给数量 / id / 时间，不给任何内容。
 *
 * 模块自身不写盘：密钥与密文的持久化由调用方在助理态决定。伙伴态只读期间
 * 连这里都不产生写入（接线时 affect.put 归为写 sink，被统一闸门挡住）。
 */

import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';

export const DENY = Object.freeze({
  NOT_AUTHORIZED: 'affect-not-authorized',
  ERASED: 'affect-vault-erased',
  NOT_FOUND: 'affect-not-found',
  BAD_INPUT: 'affect-bad-input',
  NO_KEY: 'affect-no-key',
});

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
const freeze = (v) => Object.freeze(v);

export function createAffectVault(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const eventSink = typeof opts.eventSink === 'function' ? opts.eventSink : () => {};
  const dir = typeof opts.dir === 'string' && opts.dir ? opts.dir : null;  // 独立目录，调用方给
  let key = opts.key && Buffer.from(opts.key).length === 32 ? Buffer.from(opts.key) : randomBytes(32);
  let erased = false;
  let seq = 0;
  const records = new Map();      // id -> { iv, tag, data(base64), at, receipt }
  const receipts = new Map();     // receipt -> id（吊销时从这里删）
  let grants = 0;
  let activeGrants = new Set();

  const emit = (type, data) => { try { eventSink(freeze({ type, at: clock(), ...data })); } catch {} };

  function authorize(reason = '') {
    if (erased) return freeze({ ok: false, code: DENY.ERASED });
    grants += 1;
    const token = 'grant-' + grants + '-' + sha256(String(clock()) + ':' + grants).slice(0, 16);
    activeGrants.add(token);
    emit('affect.authorize', { grants });   // 不记 reason 内容
    return freeze({ ok: true, token, scope: 'read+export' });
  }
  function isAuthorized(token) { return !erased && activeGrants.has(String(token || '')); }
  function revokeAll() { activeGrants = new Set(); emit('affect.revoke'); }

  function put(input = {}) {
    if (erased) return freeze({ ok: false, code: DENY.ERASED, reason: '情感域已抹除，需重新初始化' });
    const o = input && typeof input === 'object' ? input : {};
    const text = typeof o.text === 'string' ? o.text.trim() : '';
    if (!text) return freeze({ ok: false, code: DENY.BAD_INPUT, reason: 'text 不能为空' });
    seq += 1;
    const id = 'aff-' + seq;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const receipt = sha256(id + ':' + enc.toString('base64') + ':' + tag.toString('base64'));
    records.set(id, freeze({
      iv: iv.toString('base64'), tag: tag.toString('base64'),
      data: enc.toString('base64'), at: clock(), receipt,
    }));
    receipts.set(receipt, id);
    /* 日志只记 id 和时间，明文一个字都不出去。 */
    emit('affect.put', { id, bytes: enc.length });
    return freeze({ ok: true, id, receipt, bytes: enc.length, dir });
  }

  function get(id, token) {
    if (erased) return freeze({ ok: false, code: DENY.ERASED });
    if (!isAuthorized(token)) return freeze({ ok: false, code: DENY.NOT_AUTHORIZED });
    const r = records.get(String(id));
    if (!r) return freeze({ ok: false, code: DENY.NOT_FOUND });
    try {
      const dec = createDecipheriv('aes-256-gcm', key, Buffer.from(r.iv, 'base64'));
      dec.setAuthTag(Buffer.from(r.tag, 'base64'));
      const plain = Buffer.concat([dec.update(Buffer.from(r.data, 'base64')), dec.final()]).toString('utf8');
      return freeze({ ok: true, id, text: plain, at: r.at, receipt: r.receipt });
    } catch {
      return freeze({ ok: false, code: DENY.NOT_FOUND, reason: '密文校验失败' });
    }
  }

  /* 独立导出：必须显式授权；导出的是密文包，不含密钥，也不含明文。 */
  function exportVault(token) {
    if (erased) return freeze({ ok: false, code: DENY.ERASED });
    if (!isAuthorized(token)) return freeze({ ok: false, code: DENY.NOT_AUTHORIZED });
    const items = [...records.entries()].map(([id, r]) => freeze({
      id, iv: r.iv, tag: r.tag, data: r.data, at: r.at, receipt: r.receipt,
    }));
    emit('affect.export', { count: items.length });
    return freeze({ ok: true, encrypted: true, keyIncluded: false, dir, count: items.length, items: freeze(items) });
  }

  /* 一键抹除：撤授权、删密文、吊销 receipt 引用、留删除凭证。
     删除凭证只含时间和条数，不含任何内容，也不含旧 receipt。 */
  function erase() {
    const count = records.size;
    revokeAll();
    records.clear();
    receipts.clear();
    key = randomBytes(32);        // 旧密钥一并作废，残留密文也解不开
    erased = true;
    const proof = freeze({
      ok: true, erased: true, at: clock(), removed: count,
      receiptsRevoked: true, keyRotated: true,
      proof: sha256('erase:' + clock() + ':' + count),
    });
    emit('affect.erase', { removed: count });
    return proof;
  }

  function reinit() {
    key = randomBytes(32);
    erased = false;
    emit('affect.reinit');
    return freeze({ ok: true, keyIncluded: false });
  }

  /* 密钥导出给调用方持久化用；调用方必须把它放在独立密钥文件里。 */
  function exportKey() { return freeze({ ok: true, algorithm: 'aes-256-gcm', key: key.toString('base64') }); }
  function importKey(b64) {
    try {
      const k = Buffer.from(String(b64), 'base64');
      if (k.length !== 32) return freeze({ ok: false, code: DENY.NO_KEY });
      key = k; erased = false;
      return freeze({ ok: true });
    } catch { return freeze({ ok: false, code: DENY.NO_KEY }); }
  }

  function summary() {
    return freeze({
      dir, count: records.size, receipts: receipts.size,
      grants, activeGrants: activeGrants.size, erased,
      keyIncluded: false, plaintextInLogs: false,
    });
  }

  return freeze({ authorize, revokeAll, put, get, exportVault, erase, reinit, exportKey, importKey, summary });
}

export default { createAffectVault, DENY };
