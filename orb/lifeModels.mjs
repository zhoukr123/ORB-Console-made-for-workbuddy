/* 成长日志 / 只读自我模型 / 技能候选批准链。
 *
 * 三项都是「中期能力」的可验证骨架，诚实边界：
 *   · 自传成长日志 append-only + sha256 链，只记结构事件与结果，不记聊天原文；
 *   · 自我模型 / 用户模型是**只读投影**，不是可写的 Agent 状态，不存 PII；
 *   · 技能候选默认 candidate，必须用户显式批准才变 approved，且**永不注册、永不执行**
 *     （descriptor 诚实原则：没有同进程执行体就不能宣称「已装技能」）。
 *   · 本模块不碰桌面七层记忆、不写盘、不外发、零模型调用。
 */
import { createHash } from 'node:crypto';

export const CANDIDATE = Object.freeze({
  PENDING: 'candidate', APPROVED: 'approved', REJECTED: 'rejected',
});
export const DENY = Object.freeze({
  NOT_FOUND: 'model-not-found',
  BAD_APPROVAL: 'model-bad-approval',
  READ_ONLY: 'model-read-only',
  BAD_INPUT: 'model-bad-input',
});

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const GENESIS = '0'.repeat(64);

export function createLifeModels(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const journal = [];
  const skills = new Map();
  let seq = 0;
  let last = GENESIS;

  /** append-only：只给追加和校验，不导出任何删除 / 改写接口。 */
  function record(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const event = String(o.event || '').slice(0, 64);
    if (!event) return freeze({ ok: false, code: DENY.BAD_INPUT });
    const outcome = ['ok', 'skip', 'deny'].includes(o.outcome) ? o.outcome : 'ok';
    seq += 1;
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const digest = sha([last, seq, at, event, outcome].join(':'));
    const entry = freeze({ seq, at, event, outcome, prev: last, digest, storedText: false });
    journal.push(entry);
    last = digest;
    return freeze({ ok: true, entry });
  }

  function verify() {
    let prev = GENESIS;
    for (const e of journal) {
      if (e.prev !== prev) return freeze({ ok: false, at: e.seq, reason: 'chain-break' });
      if (sha([e.prev, e.seq, e.at, e.event, e.outcome].join(':')) !== e.digest) {
        return freeze({ ok: false, at: e.seq, reason: 'digest-mismatch' });
      }
      prev = e.digest;
    }
    return freeze({ ok: true, entries: journal.length, appendOnly: true });
  }

  function selfModel(form = {}) {
    const f = form && typeof form === 'object' ? form : {};
    return freeze({
      projection: true, writable: false,
      identity: 'ORB 控制台 · 伙伴形态',
      mode: String(f.mode || 'assistant'),
      readOnly: f.readOnly === true,
      capabilities: freeze(['只读文字陪伴', '白名单表达', '结构化事件判定', '影子介入判定']),
      boundaries: freeze(['不写盘', '不派任务', '不执行工具', '不外发', '不注册能力', '不改自身代码']),
      journal: freeze({ entries: journal.length, verified: verify().ok, appendOnly: true }),
      skills: freeze({ ...skillsSummary(), registered: 0, executed: 0 }),
      notImplemented: freeze(['真实情绪', '自主意愿', '跨会话自动开口', '自我改写代码', '意识']),
    });
  }

  /** 用户模型只读投影：只从宿主给的结构化计数派生，不接收也不保存姓名 / 聊天原文。 */
  function userModel(form = {}) {
    const f = form && typeof form === 'object' ? form : {};
    const interruptions = Math.max(0, Number(f.interruptions) || 0);
    const revocations = Math.max(0, Number(f.revocations) || 0);
    return freeze({
      projection: true, writable: false,
      interactions: Math.max(0, Number(f.interactions) || 0),
      interruptions, revocations,
      control: (revocations > 0 || interruptions === 0) ? 'user-in-control' : 'needs-attention',
      storedPII: false, storedText: false,
    });
  }

  function skillsSummary() {
    let pending = 0, approved = 0, rejected = 0;
    for (const s of skills.values()) {
      if (s.status === CANDIDATE.APPROVED) approved += 1;
      else if (s.status === CANDIDATE.REJECTED) rejected += 1;
      else pending += 1;
    }
    return { total: skills.size, pending, approved, rejected };
  }

  function proposeSkill(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const name = String(o.name || '').trim().slice(0, 64);
    if (!name) return freeze({ ok: false, code: DENY.BAD_INPUT });
    seq += 1;
    const id = 'skill-' + String(seq).padStart(6, '0');
    const s = freeze({
      id, name,
      summary: String(o.summary || '').slice(0, 200),
      fromLesson: String(o.fromLesson || '').slice(0, 80),
      status: CANDIDATE.PENDING,
      fidelity: 'descriptor',
      executable: false, registered: false, executed: false,
      proposedAt: clock(), approvedAt: null, approvedBy: null,
    });
    skills.set(id, s);
    return freeze({ ok: true, candidate: s });
  }

  /** 批准链：三字段显式全 true 且宿主非只读，才把 candidate 改成 approved。
      「批准」只改变状态，不注册到 pluginHost、不执行任何代码。 */
  function approveSkill(id, approval = {}, host = {}) {
    const s = skills.get(String(id || ''));
    if (!s) return freeze({ ok: false, code: DENY.NOT_FOUND });
    const a = approval && typeof approval === 'object' ? approval : {};
    if (a.actor !== 'user' || a.mode !== 'assistant' || a.explicit !== true) {
      return freeze({ ok: false, code: DENY.BAD_APPROVAL, reason: '需要用户在助理态显式批准' });
    }
    if (host && host.readOnly === true) {
      return freeze({ ok: false, code: DENY.READ_ONLY, reason: '伙伴形态默认受限，技能批准未开放授权' });
    }
    const next = freeze({ ...s, status: CANDIDATE.APPROVED, approvedAt: clock(), approvedBy: 'user' });
    skills.set(next.id, next);
    return freeze({ ok: true, candidate: next, registered: false, executed: false });
  }

  function rejectSkill(id, host = {}) {
    const s = skills.get(String(id || ''));
    if (!s) return freeze({ ok: false, code: DENY.NOT_FOUND });
    if (host && host.readOnly === true) return freeze({ ok: false, code: DENY.READ_ONLY });
    const next = freeze({ ...s, status: CANDIDATE.REJECTED });
    skills.set(next.id, next);
    return freeze({ ok: true, candidate: next });
  }

  function listSkills() { return freeze([...skills.values()]); }

  function snapshot(form = {}) {
    return freeze({
      ok: true,
      journal: verify(),
      skills: freeze({ ...skillsSummary(), registered: 0, executed: 0 }),
      self: selfModel(form),
      user: userModel(form),
      modelCalls: 0, writes: 0, outbound: 0, storedText: false,
    });
  }

  return freeze({
    record, verify, journal: () => freeze(journal.slice()),
    selfModel, userModel,
    proposeSkill, approveSkill, rejectSkill, listSkills, skillsSummary,
    snapshot,
  });
}

export default { createLifeModels, CANDIDATE, DENY };
