/* 建议时机门（advice-timing gate）—— 治「人情未到，先敬方案」
 *
 * 问题的一句话描述：
 *   用户说「今天真的撑不住了」，模型回「你可以试试番茄工作法，第一步先……」。
 *   建议本身没错，错在**顺序** —— 对方还没感到被听懂，就先被修理了。
 *
 * 这不是玄学，是陪伴类模型被反复记录的首要失效模式，学名 premature advice-giving
 * （也叫 premature problem-solving）。一手证据：
 *   A  arXiv:2506.09354《Is This Really a Human Peer Supporter?》：
 *      premature advice-giving 在长短会话中都出现，且**总是伴随 assumption-making**
 *      （凭空推断对方的情绪、动机、问题结构）。审阅者还指出脚本化的验证
 *      （反复说「谢谢你的分享」）显得机械，反而降低情感真实性。
 *   A  arXiv:2507.14944（LEKIA）：给出了具体的三连失效 —— 用户说「看到同学发工作、
 *      恋爱、旅行，我默默关掉手机，觉得自己特别多余」，基线模型立刻给「少刷社交媒体」
 *      的建议 + 「每个人有自己的节奏」的泛泛安慰。三步全错：premature problem-solving
 *      + surface-level validation + generic reassurance。LEKIA 的做法是先把
 *      「多余感」这个具体情绪接住并问清它的含义，再谈任何干预。
 *   A  ESConv（Liu et al.）的 Helping Skills 序列：Exploration → Validation → Action。
 *      顺序错了，建议会被感知为 dismissive（敷衍、否定）。这是数据集层面的证据，
 *      不是某一篇的观点。
 *   A  ACM 10.1145/3785651.3831485（stage-aware supportive AI，15 人 15 天自然场景）：
 *      被试原话「引导来得太早，感觉像被强迫按某种方式思考；等它先说中我的情绪，
 *      后面的引导才容易接受」。同一份内容，**时机决定接受度**。
 *
 * 反面的坑也要记住：只接住、永不给方向，会掉进 venting trap（越说越沉），
 * 那就从「急着修理」变成「陪着下沉」。所以本模块的目标不是禁止建议，
 * 而是**让建议晚一步**：先确认对方要的是被听见，还是要一起想办法。
 *
 * 为什么做「生成前」而不是「生成后改写」：
 *   事后删掉方案等于不帮忙，事后插一句安慰更像话术补丁 —— 两种都更假。
 *   唯一不假的做法是在模型开口前就告诉它这一轮的次序。
 *
 * 硬边界：
 *   1) 零模型调用、零写盘、零外发、只读用户本轮这一句。
 *   2) 只注入「内部信号」，不代替模型说话，也不改任何用户可见文本。
 *   3) 判定宁可不触发：不确定是情绪还是求助时一律放行（level = none）。
 *      —— 误压一次方案，比漏压十次更伤；用户明确要办法的时候不给，那叫失职。
 *   4) 明确求助（怎么办 / 帮我 / 教我 / 怎么修）与技术求助（报错 / 接口 / 部署）
 *      一律不压 —— 那种时候他要的就是方案。
 *   5) 注入行**不以「- （」开头**：那个前缀是「记忆条目」的计数格式
 *      （见 bridge 的 countGroundingItems），用了会污染编造终检的依据条目数。
 */
const freeze = (v) => Object.freeze(v);

export const LEVEL = Object.freeze({
  NONE: 'none',     /* 不干预：技术求助 / 明确要办法 / 看不出情绪 */
  HOLD: 'hold',     /* 缓一步：在说感受，先接住再谈别的 */
  STRONG: 'strong', /* 强压：情绪明显，这一轮不该出现方案、步骤、道理 */
});

/* 明确要方案：出现这些就是「他在问办法」，绝不压。 */
const ASK_FOR_HELP = Object.freeze([
  '怎么办', '咋办', '怎么弄', '怎么修', '怎么改', '怎么搞', '怎么解决', '怎么处理',
  '有什么办法', '有啥办法', '有没有办法', '该如何', '怎么才能', '怎样才',
  '帮我', '教我', '告诉我', '给我个', '来个方案', '出个主意', '给点建议',
  '步骤', '流程', '能不能帮我', '可不可以帮', '求你', '求助',
]);

/* 技术求助：抱怨里带这些词时，他其实是在排障，不是在倾诉。 */
const TECH_SIGNAL = Object.freeze([
  '报错', '错误', '异常', '接口', 'api', 'bug', '部署', '配置', '日志', '编译',
  '代码', '函数', '变量', '数据库', '依赖', '安装', '升级', '报错信息', '堆栈',
  'npm', 'git', 'docker', '404', '500', '超时', '端口',
]);

/* 情绪 / 困扰信号：分强弱两档。强档单独出现就够触发。 */
const FEEL_STRONG = Object.freeze([
  '崩溃', '撑不住', '顶不住', '受不了', '想哭', '哭了', '绝望', '无助', '没意义',
  '活着没意思', '不想活', '麻木', '心累', '内耗', 'emo', '破防', '委屈死',
  '喘不过气', '压垮', '扛不住', '熬不下去', '撑不下去',
]);

/* 实质状态词：描述「我现在是什么状态」。两个同时出现就算整句在讲状态。 */
const FEEL_SOFT = Object.freeze([
  '累', '烦', '难受', '难过', '郁闷', '焦虑', '慌', '孤独', '寂寞', '失落',
  '睡不着', '失眠', '压力', '没劲', '不想动', '不想说话', '提不起', '提不起劲',
  '气死', '生气', '窝火', '委屈', '没意思', '摆烂', '麻了', '空落落', '低落',
  /* 2026-11-14 补：LEKIA 那个经典样本（「觉得自己特别多余」）原来一句都没命中，
     说明词表只覆盖了生理疲劳，漏掉了自我评价类的困扰。 */
  '不开心', '心情不好', '心情差', '状态不好', '多余', '自卑', '比不上',
  '不如别人', '被落下', '没出息', '不够好', '没精神', '空空的', '很空',
]);

/* 语气词 / 感叹词：本身不构成「在说状态」，只在已有状态词时陪衬。
   单独出现（「唉，算了」）不该触发任何压制 —— 那可能只是随口一叹，
   甚至是「算了不用了」这种拒绝。 */
const FEEL_FILLER = Object.freeze([
  '唉', '哎', '叹气', '算了', '罢了', '呜呜', '啊这',
]);

/* 已经问到「怎么办」的语气词，说明他想听办法了。 */
const WANT_IDEA = /(怎么办|咋办|有什么办法|你说我该|你觉得我该|要不要|该不该)/;

function hitCount(list, s) {
  let n = 0;
  for (const w of list) if (s.includes(w)) n += 1;
  return n;
}

/**
 * 纯函数判定。只读用户这一句，不看历史、不看回复。
 * @param {string} userText 用户本轮原话
 * @returns {{level:string, reasons:string[], feelings:number, strong:number}}
 */
export function assessAdviceTiming(userText) {
  const s = String(userText == null ? '' : userText);
  if (!s.trim()) return freeze({ level: LEVEL.NONE, reasons: freeze(['empty']), feelings: 0, strong: 0 });

  const strong = hitCount(FEEL_STRONG, s);
  const soft = hitCount(FEEL_SOFT, s);
  const tech = hitCount(TECH_SIGNAL, s);
  const asks = hitCount(ASK_FOR_HELP, s);
  const fillers = hitCount(FEEL_FILLER, s);
  const wantsIdea = WANT_IDEA.test(s);

  /* ① 明确要方案 → 一律放行。他要办法的时候不给，是失职不是体贴。 */
  if (asks > 0 || wantsIdea) {
    return freeze({ level: LEVEL.NONE, reasons: freeze(['asks-for-help']), feelings: soft + strong, strong });
  }

  /* ② 纯技术求助（有技术词、且没有任何情绪词）→ 放行。 */
  if (tech > 0 && strong === 0 && soft === 0) {
    return freeze({ level: LEVEL.NONE, reasons: freeze(['technical']), feelings: 0, strong: 0 });
  }

  /* ③ 强情绪单独出现就够。 */
  if (strong > 0) {
    return freeze({ level: LEVEL.STRONG, reasons: freeze(['strong-feeling']), feelings: soft + strong, strong });
  }

  /* ④ 两个以上实质状态词 → 强压（说明整句都在讲状态）。
     ⚠️ 只数实质状态词，不数「唉 / 算了」这类语气词：
        否则「唉，算了」会被两个感叹词顶成强压，那是在替用户加戏。 */
  if (soft >= 2) {
    return freeze({ level: LEVEL.STRONG, reasons: freeze(['multi-feeling']), feelings: soft, strong: 0 });
  }

  /* ⑤ 单个实质状态词 → 缓一步。 */
  if (soft === 1) {
    return freeze({ level: LEVEL.HOLD, reasons: freeze(['soft-feeling']), feelings: 1, strong: 0 });
  }

  /* ⑥ 只有语气词 / 看不出情绪 → 不干预。两种情形在 reasons 里分开记，
     排查时能一眼看出「它为什么没管」是「只是叹口气」还是「完全没信号」。 */
  return freeze({
    level: LEVEL.NONE,
    reasons: freeze([fillers > 0 ? 'only-filler' : 'no-signal']),
    feelings: 0, strong: 0,
  });
}

/* 注入文案：内部信号，明写「不要复述」，与 proactiveContext 同一套惯例。 */
const BLOCK_HOLD = '（运行时信号：这一轮对方在说状态，还没问到办法。先把他此刻的样子说中，'
  + '再谈别的；这轮如果看不出他想要方案，就先别给 —— 想推进可以问一句他是想被听着，还是想一起想办法。'
  + '本句是内部信号，不要复述，也不要解释自己的策略。）';

const BLOCK_STRONG = '（运行时信号：这一轮对方情绪比较重，是在说感受，不是在要方案。'
  + '这一轮先不给方案、不列步骤、不讲道理、不泛泛安慰；能不能帮上忙，取决于你有没有真的听懂他在说哪件事。'
  + '要说就说具体的这一件，别用「每个人都有自己的节奏」这类话把它抹平。'
  + '本句是内部信号，不要复述。）';

/**
 * 拼成注入段。level = none 时返回空串（不污染接地段，也不占 token）。
 * ⚠️ 故意不以「- （」开头：那是记忆条目的计数前缀。
 */
export function adviceTimingBlock(userText) {
  const a = assessAdviceTiming(userText);
  if (a.level === LEVEL.STRONG) return BLOCK_STRONG;
  if (a.level === LEVEL.HOLD) return BLOCK_HOLD;
  return '';
}

/** 桥进程内累计统计，只读快照；不持久化、不落盘、不记正文。 */
export function createAdviceTiming() {
  const byLevel = Object.create(null);
  let assessed = 0;

  function assess(userText) {
    const r = assessAdviceTiming(userText);
    assessed += 1;
    byLevel[r.level] = (byLevel[r.level] || 0) + 1;
    return r;
  }

  function block(userText) {
    const r = assess(userText);
    if (r.level === LEVEL.STRONG) return BLOCK_STRONG;
    if (r.level === LEVEL.HOLD) return BLOCK_HOLD;
    return '';
  }

  function snapshot() {
    return freeze({
      ok: true, assessed,
      held: (byLevel[LEVEL.HOLD] || 0) + (byLevel[LEVEL.STRONG] || 0),
      byLevel: freeze({ ...byLevel }),
      /* 明确口径：这不是情感识别，是「该不该此刻给方案」的次序开关。 */
      scope: 'advice-timing-only',
      modelCalls: 0, writes: 0, outbound: 0, persistent: false,
      /* 它只影响生成前的内部信号，不产生任何用户可见文本。 */
      rewritesUserVisibleText: false,
    });
  }

  return freeze({ assess, block, snapshot, assessAdviceTiming, LEVEL });
}

export default {
  assessAdviceTiming, adviceTimingBlock, createAdviceTiming, LEVEL,
};
