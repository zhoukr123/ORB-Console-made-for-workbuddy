/* emotionRegulation.mjs — 情绪自主调节（2026-11-13）
 *
 * ── 前沿依据 ──────────────────────────────────────────────────────────────
 *  · Gross 情绪调节过程模型：四族策略（情境修正 / 注意分配 / 认知改变 / 反应调整），
 *    越靠前的越早生效、代价越小；「先改情境，再改注意，再改解释，最后才压反应」。
 *  · PAIR（arXiv 2610.07523）：策略选择由**强度**与**可控性**两条决定 ——
 *    强度高时优先「立刻缓解」，可控性高时优先「改情境」，可控性低时改解释。
 *  · EMAD：情绪必须有惯性（refractory period），不能字面镜像用户最新一句；
 *    调节是元层干预，改的是「注意到什么、怎么解释」，不是把情绪抹掉。
 *  · Frijda 时间动态：同一负面主题反复出现会变成反刍（rumination），
 *    同一正面主题反复出现应当「回味」（savoring）而不是压掉。
 *
 * ── 本模块做什么 ──────────────────────────────────────────────────────────
 * 只做**选一族 + 给一个具体动作**，纯查表、零模型、零随机。
 * 它不修改情绪本体（数值回写仍归 affectState），也不产出台词；
 * 输出是内部行动建议，宿主可以据此调整下一轮的语气、话量与是否转移话题。
 */
const freeze = (v) => Object.freeze(v);
const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

export const FAMILY = freeze({
  situation: 'situation',     // 情境修正：换个话题 / 换个地方 / 换个时间再谈
  attention: 'attention',     // 注意分配：把注意力从这件事上挪开（分心、落地练习）
  reappraisal: 'reappraisal', // 认知改变：换一个解释框架（去灾难化、拉远看）
  response: 'response',       // 反应调整：不改变感受，只调整表达与时机
  savor: 'savor',             // 回味：正面的事不要急着收，允许延长
});

export const LABEL = freeze({
  [FAMILY.situation]: '情境修正',
  [FAMILY.attention]: '注意分配',
  [FAMILY.reappraisal]: '认知改变',
  [FAMILY.response]: '反应调整',
  [FAMILY.savor]: '回味',
});

/* 每族的「一个具体动作」。刻意都写得能立刻做，不写「试着积极一点」这种空话。 */
const ACTION = freeze({
  [FAMILY.situation]:
    '别在这件事上继续加码：把话题挪到一件具体、当下能动手的事，或者干脆换个时间再谈。',
  [FAMILY.attention]:
    '把注意力从这件事上挪开一点点：说一件与它无关但具体的眼前事（不要用「别想了」这种否定式）。',
  [FAMILY.reappraisal]:
    '换一个解释框架：把「这件事说明我完了」拆成「这件事发生了 + 我怎么看它」，只回答后半句。',
  [FAMILY.response]:
    '感受不动，只调表达与时机：话收短，把最想说的那句留到下一轮；不解释、不辩护。',
  [FAMILY.savor]:
    '这件好事别急着收尾：多问一个具体细节，让这一刻多停一会儿（不夸、不总结、不立刻转下一步）。',
});

/* 反刍门槛：同一负面主题连续出现这么多轮，就该从「解释」切到「注意分配」。 */
export const RUMINATION_TURNS = 3;

/**
 * @param {object} input
 * @param {number} input.intensity       当前情绪强度 0..1（取心境里最突出的那一档）
 * @param {number} input.controllability 这件事的可控性 0..1（自己给的估计，不是模型判断）
 * @param {number} input.valence         情绪的价 -1..1
 * @param {number} input.repeatTurns     同一主题连续出现的轮数（反刍信号）
 * @param {number} input.attempts        本窗口内已经调节过几次（自我损耗）
 */
export function choose(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const intensity = clamp01(o.intensity == null ? 0.3 : o.intensity);
  const control = clamp01(o.controllability == null ? 0.5 : o.controllability);
  const valence = Math.max(-1, Math.min(1, Number(o.valence) || 0));
  const repeat = Math.max(0, Number(o.repeatTurns) || 0);
  const attempts = Math.max(0, Number(o.attempts) || 0);

  /* 自我损耗：同一窗口里调节太多次，就退回「什么都不做，只陪着」——
     硬撑着调节反而会把情绪压成表面平静（EMAD 提到的 affective volatility 反面）。 */
  if (attempts >= 3) {
    return freeze({
      ok: true, family: FAMILY.response, label: LABEL[FAMILY.response],
      action: '这一轮不再调节：情绪先放着，只做陪伴，不做任何解释或转移。',
      why: 'depleted', intensity, controllability: control, valence,
      regulates: false, modelCalls: 0, mutatesAffect: false,
    });
  }

  let family = FAMILY.response;
  let why = 'low-intensity';

  if (valence > 0.3 && intensity >= 0.5) { family = FAMILY.savor; why = 'positive+strong'; }
  /* 反刍优先于「继续解释」：说了三轮还在同一件事上，解释只会加深。 */
  else if (valence < 0 && repeat >= RUMINATION_TURNS) { family = FAMILY.attention; why = 'rumination'; }
  else if (intensity >= 0.7 && control >= 0.6) { family = FAMILY.situation; why = 'strong+controllable'; }
  else if (intensity >= 0.7 && control < 0.6) { family = FAMILY.attention; why = 'strong+uncontrollable'; }
  else if (intensity >= 0.4) { family = FAMILY.reappraisal; why = 'moderate'; }
  else if (valence < -0.2) { family = FAMILY.response; why = 'mild-negative'; }

  return freeze({
    ok: true,
    family,
    label: LABEL[family],
    action: ACTION[family],
    why,
    /* 期望的方向：调节不是「把负的变正的」，而是让它回到能思考的位置。 */
    target: family === FAMILY.savor ? 'keep-positive' : 'back-to-thinkable',
    intensity, controllability: control, valence, repeatTurns: repeat, attempts,
    regulates: true, modelCalls: 0, mutatesAffect: false, deterministic: true,
  });
}

export default { choose, FAMILY, LABEL, RUMINATION_TURNS };
