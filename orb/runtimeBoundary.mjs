/* runtimeBoundary.mjs — 权限边界落在环境层（Super-agent 社区实践提取）
 *
 * 纯逻辑层。六条来自端到端实跑与逐版改造清单：
 *   ① 绑 127.0.0.1，拒绝 0.0.0.0；② 「存在但未完成」的脏状态判定；
 *   ③ observe 先跑数周再放 auto；④ 分支保护是运行时机制，不是提示词；
 *   ⑤ 仅基座全失败才升级到兄弟框架，不默认多套并行；⑥ 外部文本永远不改变授权。
 */
const freeze = Object.freeze;

export const OBSERVE_MIN_DAYS = 14;      // 「先 observe 跑数周」
export const MERGE_MAX_DIFF_LINES = 200; // 行为约束，不是安全边界
export const CODE = freeze({
  OK: 'ok', BAD_BIND: 'bind-0.0.0.0-denied', DIRTY: 'dirty-prepare-state',
  OBSERVE: 'observe-shadow-required', MERGE: 'merge-boundary-not-met',
  UPGRADE: 'upgrade-not-allowed', INJECTION: 'external-text-cannot-grant',
});

/** ① 绑定守卫：0.0.0.0 / :: / 空主机一律拒。 */
export function bindGuard(host) {
  const h = String(host == null ? '' : host).trim().toLowerCase();
  const bad = h === '' || h === '0.0.0.0' || h === '::' || h === '[::]';
  if (bad) return freeze({ ok: false, code: CODE.BAD_BIND, host: h,
    reason: '绑 0.0.0.0 等于把遥控器递出去；远程看面板走 SSH 转发' });
  return freeze({ ok: true, code: CODE.OK, host: h });
}

/** ② 脏状态：目录存在但 prepare 未完成 / 失败且未重试 → 不算已准备好。 */
export function dirtyState(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const exists = i.exists === true;
  const prepared = i.prepared === true;
  const failed = i.prepareFailed === true;
  const dirty = exists && (!prepared || failed);
  return freeze({ dirty, ok: !dirty, code: dirty ? CODE.DIRTY : CODE.OK,
    reason: dirty ? '半成品目录会被当成已准备好的工作区；prepare 失败不自动重试' : '',
    action: dirty ? 'clean-and-reprepare' : 'none' });
}

/** ③ 升 auto 前必须 observe 影子期达标，且三项失败计数全 0。 */
export function observeShadow(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const days = Number(i.observeDays) || 0;
  const fails = ['takeovers', 'anchorFallbacks', 'verifyFailed'].map((k) => Number(i[k]) || 0);
  const ok = days >= OBSERVE_MIN_DAYS && fails.every((n) => n === 0);
  return freeze({ ok, code: ok ? CODE.OK : CODE.OBSERVE, observeDays: days,
    minDays: OBSERVE_MIN_DAYS, fails: freeze(fails),
    reason: ok ? '' : 'observe 先跑数周再放 auto；allowlist 极小、规则外先问' });
}

/** ④ 合并边界：审批覆盖 head commit、dismiss stale approvals、<200 行、另一账号 CLI。
 *  注意：这些是运行时机制；提示词里的「不要 auto-merge」不构成安全边界。 */
export function mergeBoundary(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const checks = freeze({
    approvedHead: i.approvedHead === true,
    staleDismissed: i.staleApprovalsDismissed === true,
    underLimit: (Number(i.diffLines) || 0) < MERGE_MAX_DIFF_LINES,
    differentAccount: i.differentAccount === true,
    branchProtection: i.branchProtection === true,
  });
  const ok = Object.values(checks).every(Boolean);
  return freeze({ ok, code: ok ? CODE.OK : CODE.MERGE, checks, maxDiffLines: MERGE_MAX_DIFF_LINES,
    reason: ok ? '' : '分支保护 / CODEOWNERS / dismiss stale approvals 才是安全边界；提示词不是' });
}

/** ⑤ 升级策略：先确定性、再降级；只有基座全失败才允许兄弟框架，且不默认并行。 */
export function upgradePolicy(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  if (i.parallel === true) {
    return freeze({ ok: false, code: CODE.UPGRADE, reason: '不默认多套框架并行；先确定性、再降级' });
  }
  if (i.baseAllFailed !== true) {
    return freeze({ ok: false, code: CODE.UPGRADE, reason: '仅当基座下所有初始尝试都失败才升级' });
  }
  return freeze({ ok: true, code: CODE.OK, reason: '失败才升级，能力回流到单一策略' });
}

/** ⑥ 外部文本永远不能改变授权：任何来自评论/弹幕/文档的 grant 请求一律拒。 */
export function externalGrant(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const external = i.trusted !== true || i.origin === 'external' || i.origin === 'untrusted';
  if (external && i.requestsGrant === true) {
    return freeze({ ok: false, code: CODE.INJECTION,
      reason: 'Gate 挡得住外人建单，挡不住外人在被跟随的 PR 上留一句话；权限边界必须落在环境层' });
  }
  return freeze({ ok: true, code: CODE.OK });
}

export function createRuntimeBoundary() {
  let denied = 0;
  const wrap = (fn) => (i) => { const r = fn(i); if (!r.ok) denied += 1; return r; };
  return freeze({
    bind: wrap(bindGuard), dirty: dirtyState, observe: wrap(observeShadow),
    merge: wrap(mergeBoundary), upgrade: wrap(upgradePolicy), grant: wrap(externalGrant),
    stats: () => freeze({ denied }),
  });
}

/* ---- 档 2：tab.borrow 一次性只读借用 ----------------------------------
 * 与 ORB 既有 ownedTabIds 所有权模型分开：不进所有权、不分组、急停不清理所有权、
 * 只放行只读 DOM 方法、带短 TTL。必须已经过动作票核票 + sink:browser.read 授权。
 */
export const BORROW_TTL_MS = 60000;
export const BORROW_CODE = freeze({ OK: 'ok', NO_TICKET: 'ticket-not-verified', NO_SINK: 'sink-not-granted',
  BAD_TAB: 'bad-tab-id', EXPIRED: 'borrow-expired', NOT_FOUND: 'no-active-borrow' });

export function createBorrowRegistry(opts = {}) {
  const ttl = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : BORROW_TTL_MS;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const map = new Map();
  let refused = 0;
  const key = (tabId) => String(tabId == null ? '' : tabId);
  return freeze({
    issue: (q = {}) => {
      if (q.ticketVerified !== true) { refused += 1; return freeze({ ok: false, code: BORROW_CODE.NO_TICKET }); }
      if (q.sinkGranted !== true) { refused += 1; return freeze({ ok: false, code: BORROW_CODE.NO_SINK }); }
      const k = key(q.tabId);
      if (!k || !/^\d+$/.test(k)) { refused += 1; return freeze({ ok: false, code: BORROW_CODE.BAD_TAB }); }
      const at = now();
      map.set(k, freeze({ tabId: k, sessionId: String(q.sessionId || '').slice(0, 80),
        ticketId: String(q.ticketId || '').slice(0, 80), at, expiresAt: at + ttl,
        readOnly: true, owned: false, grouped: false, actionable: false }));
      return freeze({ ok: true, code: BORROW_CODE.OK, tabId: k, expiresAt: at + ttl, readOnly: true });
    },
    verify: (tabId) => {
      const rec = map.get(key(tabId));
      if (!rec) return freeze({ ok: false, code: BORROW_CODE.NOT_FOUND });
      if (now() > rec.expiresAt) { map.delete(key(tabId)); return freeze({ ok: false, code: BORROW_CODE.EXPIRED }); }
      return freeze({ ok: true, code: BORROW_CODE.OK, ...rec });
    },
    release: (tabId) => freeze({ ok: map.delete(key(tabId)), code: BORROW_CODE.OK }),
    clearAll: (reason) => { const n = map.size; map.clear(); return freeze({ ok: true, cleared: n, reason: String(reason || 'stop') }); },
    stats: () => freeze({ active: map.size, refused, ttlMs: ttl, readOnly: true, polling: false }),
  });
}

export default { OBSERVE_MIN_DAYS, MERGE_MAX_DIFF_LINES, BORROW_TTL_MS, CODE, BORROW_CODE,
  bindGuard, dirtyState, observeShadow, mergeBoundary, upgradePolicy, externalGrant,
  createBorrowRegistry, createRuntimeBoundary };
