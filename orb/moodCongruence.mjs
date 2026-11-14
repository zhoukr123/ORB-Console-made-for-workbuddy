/* moodCongruence.mjs — 心境一致性检索 + 去偏（mood-congruent retrieval, 2026-11-13）
 *
 * ── 为什么需要 ────────────────────────────────────────────────────────────
 * 前沿把「情绪影响记忆」做成了双刃：
 *   · REMT 这类工作用 bounded Mood Index 调制检索偏置 —— 心情低落时更容易想起低落的事，
 *     这是**真实的**认知现象，也是让伙伴「有连贯内在状态」的关键；
 *   · 但同一条线也警告：偏置无界就会陷入反刍（rumination）——越低落越只想起低落的事。
 *     所以必须**去偏**：当情绪强度过高时，强制掺入一条不一致（反向）的记忆。
 *
 * ── 诚实边界 ──────────────────────────────────────────────────────────────
 * 这里没有情感分类模型。valence 是用 userMood 那套**已登记的词表**给记忆文本打的近似值：
 * 它只认明确的情绪词（难受 / 崩 / 撑不住 / 开心 / 顺 …），认不出就说 0（中性）。
 * 所以偏置量刻意很小（±14%），永远压不过相关度 —— 只决定「差不多相关的两条里先想起哪条」。
 */
import { analyze } from './userMood.mjs';

const freeze = (v) => Object.freeze(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

/* 五档心境 → ⊂[-1,1] 的价（valence）。表比公式更好审计。 */
export const MOOD_VALENCE = freeze({
  明亮: 0.8, 温暖: 0.5, 平稳: 0, 低落: -0.7, 紧绷: -0.5,
});

/** 文本的情绪价：走 userMood 词表，返回 {v, label, evidence}。 */
export function valenceOf(text) {
  const a = analyze(String(text == null ? '' : text).slice(0, 2000));
  const label = String(a && a.label || 'neutral');
  const k = Number(a && a.intensity) || 0;
  let v = 0;
  if (label === 'distress') v = -0.9 * Math.max(0.4, k);
  else if (label === 'angry') v = -0.7 * Math.max(0.4, k);
  else if (label === 'tired') v = -0.4 * Math.max(0.4, k);
  else if (label === 'bright') v = 0.85 * Math.max(0.4, k);
  return freeze({ v: Number(clamp(v, -1, 1).toFixed(3)), label, evidence: (a && a.cues) || [] });
}

/**
 * 一条记忆在「当前心境」下的分数系数。
 * @param {number} docValence 记忆自身的情绪价 [-1,1]
 * @param {{valence?:number, intensity?:number}} mood 当前心境（valence 由 MOOD_VALENCE 给）
 * @returns {number} 0.88..1.14 的乘性系数
 */
export function moodDelta(docValence, mood = {}) {
  const dv = clamp(docValence, -1, 1);
  const mv = clamp(mood && mood.valence, -1, 1);
  const inten = clamp(mood && mood.intensity, 0, 1);
  if (!dv || !mv || !inten) return 1;
  /* 同号 = 一致（会更牢），异号 = 不一致（会被压一点）。上限刻意留得很窄。 */
  const same = (dv > 0 && mv > 0) || (dv < 0 && mv < 0);
  const strength = Math.abs(dv) * Math.abs(mv) * inten;
  return Number((same ? 1 + 0.14 * strength : 1 - 0.12 * strength).toFixed(4));
}

/** 去偏门槛：强度到这条线以上就必须掺一条反向记忆。 */
export const DEBIAS_AT = 0.6;

/**
 * 去偏：替换掉最后一条「同向」入选项，换成本次候选里**最相关的反向**那条。
 * 只换一条、且只在真的存在反向候选时才换 —— 不为了凑数编一条不相关的进来。
 * @param {Array} picked    已入选（按分降序）
 * @param {Array} candidates 全部合格候选（含 picked），每项需带 id / moodValence / score
 * @param {{valence?:number, intensity?:number, k?:number}} mood
 */
export function debias(picked, candidates, mood = {}) {
  const list = Array.isArray(picked) ? picked.slice() : [];
  const pool = Array.isArray(candidates) ? candidates : [];
  const mv = clamp(mood && mood.valence, -1, 1);
  const inten = clamp(mood && mood.intensity, 0, 1);
  if (!list.length || !mv || inten < DEBIAS_AT) return freeze({ picked: freeze(list), swapped: null, applied: false });

  const pickedIds = new Set(list.map((x) => String(x && x.id)));
  const opposite = pool.filter((x) => {
    if (!x || pickedIds.has(String(x.id))) return false;
    const dv = Number(x.moodValence) || 0;
    return dv !== 0 && ((dv > 0) !== (mv > 0));
  }).sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));

  if (!opposite.length) return freeze({ picked: freeze(list), swapped: null, applied: false });

  /* 从尾部找第一条「同向」的换掉（尾部是最低分，换掉损失最小）。
     全是反向的话就没有可换的 —— 已经天然去偏了。 */
  let idx = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const dv = Number(list[i] && list[i].moodValence) || 0;
    if (dv !== 0 && ((dv > 0) === (mv > 0))) { idx = i; break; }
  }
  if (idx < 0) return freeze({ picked: freeze(list), swapped: null, applied: false });

  const add = opposite[0];
  const removed = list[idx];
  list[idx] = add;
  list.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  return freeze({
    picked: freeze(list),
    swapped: freeze({ in: String(add.id || ''), out: String(removed && removed.id || '') }),
    applied: true,
    reason: 'mood-' + (mv > 0 ? 'positive' : 'negative') + '-oversaturated',
  });
}

export default { valenceOf, moodDelta, debias, MOOD_VALENCE, DEBIAS_AT };
