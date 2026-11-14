/* 叙事自我 / 自传索引（narrative self）—— 回答「我是谁」不再只靠一张静态人格卡。
 *
 * ── 为什么需要这一层 ──────────────────────────────────────────────────────
 * 现状：人格靠枚举 id（gentle / genki / …），soul 层是**常量文本**。
 * 所以「我是谁」永远只有那三句，用户聊了两周之后，它不知道自己经历过什么，
 * 也不知道自己在这段关系里做过什么、做错过什么。这正是 G1 的差距：
 * 缺的是**自传式身份连续性**（Sophia / System 3 的 narrative identity + episodic memory）。
 *
 * ── 做法：只记「发生过什么」，不写「回忆」 ────────────────────────────────
 * 每一章只有 {seq, at, persona, kind, outcome, ref, prev, digest}：
 *   · kind 是固定白名单（下面 KIND）；ref 只允许受限标识字符，**任何自由文本入库即弃**；
 *   · append-only + sha256 链，verify() 能逐条抓出被改 / 被删；
 *   · 桥在伙伴态不写盘 —— 所以本层是**本会话内存账 + 从持久记忆库派生的基线**：
 *       · 内存账：本会话真实发生的事件（进伙伴态 / 对话轮次 / 开口被领受或被忽略 / 授权变化）；
 *       · 基线：从 memoryView 的持久行按层计数派生（跨重启仍在），只取计数不取正文。
 *     两者相加才是「它经历过的量级」，且 persistent:false 一定是诚实的。
 *
 * ── 硬边界 ────────────────────────────────────────────────────────────────
 *   · 不存聊天原文、不存姓名、不推断地点、不生成叙述句 —— 落地文本全部是
 *     「计数 + 固定句式」拼出来的，句式本身在这份文件里可审计；
 *   · 不因授权而破例写盘；不读像素、不外发、零模型调用；
 *   · 换人格即换自传（persona 字段过滤），不让 A 的经历长到 B 身上。
 */
import { createHash } from 'node:crypto';

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const GENESIS = '0'.repeat(64);
const REF_RE = /^[A-Za-z0-9._:-]{0,64}$/;

/** 自传只记这些「关于我发生过的事」。新增 kind 必须同时写进 KIND_IDS 白名单。 */
export const KIND = freeze({
  SESSION_OPEN: 'self.session-open',     // 进入伙伴形态
  CHAT_TURN: 'self.chat-turn',           // 一次对话轮次（只记轮次，不记内容）
  PROACTIVE_TAKEN: 'self.proactive-taken',   // 主动开口被用户领受（接话了）
  PROACTIVE_MISSED: 'self.proactive-missed', // 主动开口没得到回应
  GRANT_CHANGE: 'self.grant-change',     // 授权变化（开 / 关）
  CORRECTED: 'self.corrected',           // 被纠正 / 写入一条教训
  RECALL_PASS: 'self.recall-pass',       // 跨周长测答对
  RECALL_FAIL: 'self.recall-fail',       // 跨周长测答错
  OBSERVE_CHANGE: 'self.observe-change', // 观察层开关变化
});
export const KIND_IDS = freeze(Object.values(KIND));
export const OUTCOME = freeze({ OK: 'ok', SKIP: 'skip', DENY: 'deny', NONE: 'none' });
export const OUTCOME_IDS = freeze(Object.values(OUTCOME));
export const DENY = freeze({
  BAD_KIND: 'narrative-bad-kind',
  BAD_REF: 'narrative-bad-ref',
  BAD_PERSONA: 'narrative-bad-persona',
  FULL: 'narrative-full',
});
export const SHARED_PERSONA = 'shared';
export const MAX_ENTRIES = 5000;

/* 人格显示名。只有在这张表里的 id 才允许进自传 —— 未知 id fail-closed，
   否则前端传一个任意字符串就能把自传写成别人的。 */
export const PERSONA_NAME = freeze({
  gentle: '温柔', genki: '元气', comrade: '战友', guide: '向导', tsundere: '傲娇',
});
export const PERSONA_IDS = freeze(Object.keys(PERSONA_NAME));

const DAY_MS = 24 * 3600 * 1000;

export function createNarrativeSelf(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const entries = [];        // 本会话 append-only 内存账
  const baseline = { chatTurns: 0, lessons: 0, facts: 0, byPersona: {} };
  let seq = 0;
  let head = GENESIS;
  let rejected = 0;
  let ignoredFields = 0;
  let firstAt = 0;
  let lastAt = 0;

  function normPersona(p) {
    const id = String(p || '');
    if (id === SHARED_PERSONA) return SHARED_PERSONA;
    return PERSONA_IDS.includes(id) ? id : '';
  }

  /**
   * 追加一章。除 at / outcome / ref 之外的字段（尤其 text / content）一律忽略并计数。
   * 这是本层唯一写入口，且没有任何删除 / 改写接口。
   */
  function append(kind, persona, input = {}) {
    if (!KIND_IDS.includes(kind)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_KIND }); }
    const who = normPersona(persona);
    if (!who) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_PERSONA }); }
    const o = input && typeof input === 'object' ? input : {};
    const ref = String(o.ref == null ? '' : o.ref);
    if (!REF_RE.test(ref)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_REF }); }
    const outcome = OUTCOME_IDS.includes(o.outcome) ? o.outcome : OUTCOME.OK;
    ignoredFields += Object.keys(o).filter((k) => !['at', 'outcome', 'ref'].includes(k)).length;
    if (entries.length >= MAX_ENTRIES) { rejected += 1; return freeze({ ok: false, code: DENY.FULL }); }

    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    seq += 1;
    if (!firstAt) firstAt = at;
    lastAt = at;
    const digest = sha([head, String(seq), String(at), who, kind, outcome, ref].join('|'));
    const row = freeze({ seq, at, persona: who, kind, outcome, ref, digest, prev: head });
    entries.push(row);
    head = digest;
    return freeze({ ok: true, seq, digest, at, kind, persona: who });
  }

  /** 重算整条链：任何一条被改 / 被删都会在这里暴露。 */
  function verify() {
    let h = GENESIS;
    let last = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (e.prev !== h || e.seq !== i + 1) return freeze({ ok: false, at: i + 1, reason: 'chain-break' });
      const d = sha([h, String(e.seq), String(e.at), e.persona, e.kind, e.outcome, e.ref].join('|'));
      if (d !== e.digest) return freeze({ ok: false, at: i + 1, reason: 'digest-mismatch' });
      if (e.at < last) return freeze({ ok: false, at: i + 1, reason: 'time-reversed' });
      last = e.at;
      h = e.digest;
    }
    return freeze({ ok: true, checked: entries.length, head: h, appendOnly: true });
  }

  /**
   * 从持久记忆库派生基线：只读计数，不取正文。
   * 这一步是「跨重启仍有身份连续性」的唯一来源 —— 桥自己不写盘，
   * 记忆库是用户主体数据，本来就持久。
   */
  function seedFromMemory(rows) {
    const arr = Array.isArray(rows) ? rows : [];
    const by = {};
    let lessons = 0;
    let facts = 0;
    let chat = 0;
    for (const r of arr) {
      if (!r || typeof r !== 'object') continue;
      const lv = String(r.level || '');
      if (lv === 'lesson') lessons += 1;
      else if (lv === 'fact') facts += 1;
      /* 生活痕迹同步过来的 fact 行（life-trace:<n>）代表真实发生过的会话事件，
         单独计一遍，作为「陪了他多少次」的持久下限。 */
      if (String(r.factKey || '').startsWith('life-trace:')) chat += 1;
      const owner = String(r.owner || SHARED_PERSONA);
      if (PERSONA_IDS.includes(owner)) by[owner] = (by[owner] || 0) + 1;
    }
    baseline.chatTurns = chat;
    baseline.lessons = lessons;
    baseline.facts = facts;
    baseline.byPersona = by;
    return freeze({ ok: true, baseline: freeze({ ...baseline }) });
  }

  /** 按人格 + kind 统计（含基线）。 */
  function tally(persona) {
    const who = normPersona(persona);
    if (!who) return freeze({ ok: false, code: DENY.BAD_PERSONA });
    const c = Object.create(null);
    for (const k of KIND_IDS) c[k] = 0;
    for (const e of entries) {
      if (e.persona !== who && e.persona !== SHARED_PERSONA) continue;
      c[e.kind] += 1;
    }
    /* 基线只叠到共享口径上：记忆库的 lesson / fact 不带「谁陪的」语义，
       硬摊到某个人格头上就是编造。 */
    c[KIND.CHAT_TURN] += baseline.chatTurns;
    c[KIND.CORRECTED] += baseline.lessons;
    return freeze({ ok: true, persona: who, counts: freeze({ ...c }), days: spanDays() });
  }

  function spanDays() {
    if (!firstAt) return 1;
    return Math.max(1, Math.ceil((Math.max(lastAt, firstAt) - firstAt + 1) / DAY_MS));
  }

  /**
   * 自传接地段。全部由「计数 + 固定句式」拼出，没有任何一句是生成的。
   * 返回空串表示这个身份还没有任何可说的经历 —— 宁可不写，也不编。
   */
  function blockFor(persona, maxChars = 360) {
    const t = tally(persona);
    if (!t.ok) return '';
    const who = t.persona;
    const name = who === SHARED_PERSONA ? '这个身份' : (PERSONA_NAME[who] || who);
    const c = t.counts;
    const turns = c[KIND.CHAT_TURN];
    const days = t.days;
    if (turns <= 0 && c[KIND.SESSION_OPEN] <= 0) return '';

    const lines = [];
    lines.push('- 陪伴：' + (days > 1 ? '这些天' : '今天') + '一共 ' + turns + ' 轮对话'
      + (c[KIND.SESSION_OPEN] > 0 ? '，打开过 ' + c[KIND.SESSION_OPEN] + ' 次伙伴形态' : '') + '。');
    const taken = c[KIND.PROACTIVE_TAKEN];
    const missed = c[KIND.PROACTIVE_MISSED];
    if (taken + missed > 0) {
      lines.push('- 主动开口：放出去 ' + (taken + missed) + ' 次，他接话 ' + taken
        + ' 次，没回应 ' + missed + ' 次。');
    }
    if (c[KIND.CORRECTED] > 0) {
      lines.push('- 被纠正：他一共纠过你 ' + c[KIND.CORRECTED] + ' 次，记在教训层。');
    }
    if (c[KIND.RECALL_PASS] + c[KIND.RECALL_FAIL] > 0) {
      lines.push('- 长测：跨周回忆答对 ' + c[KIND.RECALL_PASS] + ' 次、答错 '
        + c[KIND.RECALL_FAIL] + ' 次。');
    }

    const header = '[自传索引 · 只读 · 不是回忆]';
    let out = header + '\n'
      + '你是「' + name + '」。下面是有据可查的相处量级（计数，不是叙述）：\n';
    let used = out.length;
    const tail = '这些是账，不是故事：不要把它们说成回忆，不要补细节，不要在对话里念出来；'
      + '它们只影响你怎么看待这个人和这段相处。';
    for (const line of lines) {
      if (used + line.length + 1 + tail.length > maxChars) break;
      out += line + '\n';
      used += line.length + 1;
    }
    return out + tail;
  }

  /** 主动开口的历史接受率（G3 后果预测的输入）。样本不足返回 null，不猜。 */
  function acceptanceRate(persona) {
    const t = tally(persona);
    if (!t.ok) return null;
    const taken = t.counts[KIND.PROACTIVE_TAKEN];
    const missed = t.counts[KIND.PROACTIVE_MISSED];
    const n = taken + missed;
    if (n < 3) return freeze({ rate: null, samples: n, enough: false });
    return freeze({ rate: Math.round((taken / n) * 100) / 100, samples: n, enough: true });
  }

  function recent(n = 5) {
    const k = Math.max(0, Math.min(20, Number(n) || 5));
    return freeze(entries.slice(-k));
  }

  function snapshot() {
    const v = verify();
    return freeze({
      ok: true,
      entries: entries.length, head, chainOk: v.ok,
      firstAt: firstAt || null, lastAt: lastAt || null, days: spanDays(),
      baseline: freeze({ ...baseline }),
      rejected, ignoredFields,
      /* 诚实边界：桥不写盘，本层只有内存账 + 持久记忆派生基线。 */
      persistent: false, sessionBound: true, writes: 0,
      storedText: false, narrative: false, generatedText: false,
      modelCalls: 0, outbound: 0,
      kinds: KIND_IDS, maxEntries: MAX_ENTRIES,
    });
  }

  return freeze({
    append, verify, tally, blockFor, acceptanceRate, seedFromMemory,
    recent, snapshot, entries: () => freeze(entries.slice()), KIND, DENY,
  });
}

export default {
  createNarrativeSelf, KIND, KIND_IDS, OUTCOME, OUTCOME_IDS, DENY,
  PERSONA_NAME, PERSONA_IDS, SHARED_PERSONA, MAX_ENTRIES,
};
