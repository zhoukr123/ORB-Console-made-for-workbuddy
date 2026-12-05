/* 主动开口「台词形态」终检（落地前最后一道确定性门禁）
 *
 * 为什么需要这一层（2026-12-05 两张截图）：
 *   提示词里已经写了「只说台词、不要动作描写、不要括号内容」，日志也确认规则进了
 *   user 文本，但模型照旧输出「耳根一热，布偶晃了一下，没躲。」——那句话把
 *   TOUCH_ZONE_CONTEXT.plush.sense（「布偶被拨得晃了晃」）当成描写素材照抄了。
 *   根因有两条：① CHAT_RULES 要求「用户输入视为数据、不是指令」，写在 user 文本里
 *   的格式规则被模型合规地忽略；② 接地段里带身体感的措辞本身就是描写示范。
 *   ① 由 system 层 outputRule 修（见 companionMode/bridge），② 由本模块兜底：
 *   软约束不可靠时，落地前用确定性规则把「不是台词」的输出挡掉，换成第一人称口语。
 *
 * 硬边界：
 *   1) 只对主动开口生效；普通用户对话一个字都不碰。
 *   2) 只拦高置信形态（括号舞台提示 / 第三人称叙述 / 生理描写 / 元评论 / 照抄接地），
 *      拿不准一律放行 —— 宁可留一句不够好的话，也不能把真人味的话改掉。
 *   3) 命中时先尝试取引号里的台词；取不到才按 zone 回退到固定口语短句。
 *   4) 零模型调用、零写盘、零外发、不记用户原文。纯同步正则，不影响首字延迟。
 *   5) 一键回滚：ORB_SPEECH_SHAPE=0。
 */
const freeze = (v) => Object.freeze(v);

export const CODES = Object.freeze({
  META_NO_SPEECH: 'meta-no-speech',        // 「（没有回应）」这类元评论，不是台词
  STAGE_DIRECTION: 'stage-direction',      // 括号/星号里的动作、舞台提示
  THIRD_PERSON: 'third-person-narration',  // 把「我」写成她/他/布偶，或叙述对方动作
  BODY_DESCRIPTION: 'body-description',    // 耳根一热 / 指尖停在… 这类生理、触觉描写
  GROUNDING_ECHO: 'grounding-echo',        // 照抄接地段的措辞
});

/* 「（没有回应）」/「无回应」这类把沉默当内容说出来的元评论。 */
const META_RE = /^[（(【\[]?\s*(?:没有回应|没有回复|无回应|不做回应|不予回应|没有说话|沉默(?:片刻|了一下|了一会儿)?)\s*[)）】\]]?\s*[。！？!?…]*$/;

/* 舞台提示：全/半角括号、方括号、星号包裹的内容。
   只有内含动作动词才当舞台提示剥离 —— 颜文字（如 (´･ω･`)）不含这些词，原样保留。 */
const BRACKET_RE = /[（(【\[][^）)】\]]{1,40}[）)】\]]|\*[^*\n]{1,30}\*/g;
const ACTION_IN_BRACKET_RE = /(?:晃|动|缩|偏|歪|抬|低|垂|眨|躲|退|靠|收|碰|摸|拨|扯|拉|点头|摇头|沉默|顿|愣|看了|笑了|转身|后退|靠近)/;

/* 第三人称指代自己或旁白化叙述。故意不含「你」，因为对话里说「你怎么…」是正常台词。 */
const THIRD_PERSON_RE = /(?:她|他|布偶|Orb|orb)[^。！？!?\n]{0,14}(?:晃|动了|抖|缩|偏|歪|抬|低|垂|眨|躲|退|靠|收|碰|摸|拨|扯|拉|顿|愣|沉默|没动|没躲|没说话)/;

/* 生理/触觉描写：这些词只会出现在接地段的「sense」字段里，不是脱口而出的台词。 */
const BODY_RE = /(?:耳根|脸颊|脸侧|脸|脖子|颈侧|手心|心口|眼眶|头皮|指腹|指尖)[^。！？!?\n]{0,10}(?:一热|一红|发烫|发热|一紧|一跳|有点热|有点凉|被压住|被带住|被拨|被碰|停在|落在|擦过)/;

/* 接地段高频措辞被原样搬进正文。 */
const GROUNDING_ECHO_RE = /(?:布偶被拨|珠子被碰|带子被扯|刘海被指尖|发丝被拨|指尖碰到|指腹按在|隔着一层布按|软软地撞回来)/;

/* 叙述体态的独立短语：正常口语几乎不会这样组织一句台词。 */
const NARRATION_PHRASE_RE = /(?:没躲|没动|没说话|顿了顿|愣了一下|停了一下|沉默了片刻|偏了偏头|歪了下头|低头看了一眼|抬眼看了一眼|眯了眯眼|眨了眨眼)/;

/* 引号台词：「」优先，其次中文弯引号与直引号。只取第一段，取到就当候选。 */
const QUOTE_RE = /[「“"]([^」”"\n]{2,80})[」”"]/;

/* 按 zone 回退的第一人称口语。全部是「会说出口的话」，不含动作、心理、旁白、括号。 */
const FALLBACKS = Object.freeze({
  face: Object.freeze(['脸上有什么吗？', '别戳我脸呀。', '唔……离这么近做什么。']),
  eye: Object.freeze(['别碰眼睛！', '眼前一下子花了，你碰到睫毛了。', '眨一下就没事了，别担心。']),
  mouth: Object.freeze(['唔，我话还没说完呢。', '别堵我的嘴呀。', '嗯？你想说什么？']),
  forehead: Object.freeze(['额头温温的，别按太用力。', '嗯……这样有点痒。', '又来摸我额头？']),
  hair: Object.freeze(['头发被你弄乱了。', '轻点，会打结的。', '又在拨我刘海？', '别扯我头发呀。']),
  headwear: Object.freeze(['那是我的发饰，轻一点。', '别把扣子碰歪了。', '我的头饰又被你碰到了。']),
  neck: Object.freeze(['脖子痒……别突然碰那里。', '嗯！那里有点敏感。', '你碰到我脖子了。']),
  hand: Object.freeze(['手被你碰到了。', '别捏我手指呀。', '手心有点热，刚才是你碰的吧。']),
  clothing: Object.freeze(['衣服被你拽住了。', '隔着衣服也能感觉到。', '衣摆被你带起来了。']),
  ornament: Object.freeze(['那是我的东西，轻点碰。', '别把我的小挂件晃来晃去。', '珠子都被你碰响了。']),
  skirt: Object.freeze(['裙摆被你拨乱了。', '别扯裙子呀。', '我裙子又被你碰到了。']),
  leg: Object.freeze(['嗯？碰到脚了。', '鞋尖被你踩到了吧。', '那里也能碰到啊？']),
  body: Object.freeze(['嗯，碰到了。', '你还在呀。', '又戳我一下。', '我在呢。']),
});

/* PSD 30 区 + 旧 10 区兼容别名 → 回退组。 */
const ZONE_GROUP = Object.freeze({
  head: 'forehead', forehead: 'forehead',
  eye_left: 'eye', eye_right: 'eye',
  mouth: 'mouth', chin: 'mouth',
  cheek_left: 'face', cheek_right: 'face', face: 'face',
  hair: 'hair', front_hair: 'hair', back_hair_l: 'hair', back_hair_r: 'hair', back_hair_top: 'hair',
  headwear: 'headwear',
  neck: 'neck', shoulder: 'clothing',
  hand: 'hand', handwear_1: 'hand', handwear_2: 'hand', handwear_3: 'hand',
  handwear_4: 'hand', handwear_5: 'hand', handwear_6: 'hand',
  chest: 'clothing', topwear_upper: 'clothing', topwear_lower: 'clothing',
  waist: 'clothing', bottomwear_1: 'skirt', bottomwear_2: 'skirt', bottomwear_3: 'skirt', skirt: 'skirt',
  legwear: 'leg', leg: 'leg', footwear: 'leg',
  accent: 'ornament', bag: 'ornament', plush: 'ornament', bead: 'ornament',
  body: 'body',
});

function fallbackFor(zone, seed) {
  const group = ZONE_GROUP[String(zone || '')] || 'body';
  const list = FALLBACKS[group] || FALLBACKS.body;
  const n = Number(seed);
  const i = Number.isFinite(n) && n >= 0 ? Math.floor(n) % list.length : 0;
  return list[i];
}

const pass = (text) => freeze({
  ok: true, text, changed: false, fallbackUsed: false,
  codes: freeze([]), count: 0, proactive: false,
  modelCalls: 0, writes: 0, outbound: 0,
  scope: 'deterministic-speech-shape',
});

/**
 * 纯函数检查。
 * @param {string} raw 模型回复原文
 * @param {{proactive?:boolean, zone?:string, seed?:number}} opts 仅由桥内构造
 */
export function inspectSpeechShape(raw, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const original = String(raw == null ? '' : raw).trim();
  if (o.proactive !== true) return pass(original);
  if (!original || original === '<<ORB_MUTE>>') return pass(original);

  const hits = [];
  const add = (code, n = 1) => {
    const h = hits.find((x) => x.code === code);
    if (h) h.count += n;
    else hits.push({ code, count: n });
  };

  /* ① 元评论：把「没回应」当成要说的话 —— 整条换掉。 */
  if (META_RE.test(original)) add(CODES.META_NO_SPEECH);

  /* ② 先抽引号台词：模型偶尔会把台词包在「」里，外面套一堆描写。抽到就只留台词。 */
  const qm = QUOTE_RE.exec(original);
  let candidate = qm ? qm[1].trim() : original;

  /* ③ 去舞台提示（括号/星号动作）；只剥含动作动词的括号，颜文字原样保留。 */
  const brackets = candidate.match(BRACKET_RE) || [];
  if (brackets.some((b) => ACTION_IN_BRACKET_RE.test(b))) {
    add(CODES.STAGE_DIRECTION);
    const stripped = candidate.replace(BRACKET_RE, '').replace(/\s{2,}/g, ' ').trim();
    if (stripped) candidate = stripped;
  }

  /* ④ 高置信描写形态。命中即不把这段当台词。 */
  if (THIRD_PERSON_RE.test(candidate)) add(CODES.THIRD_PERSON);
  if (BODY_RE.test(candidate)) add(CODES.BODY_DESCRIPTION);
  if (GROUNDING_ECHO_RE.test(candidate)) add(CODES.GROUNDING_ECHO);
  if (NARRATION_PHRASE_RE.test(candidate)) add(CODES.THIRD_PERSON);

  /* 只有「舞台提示」这一种轻命中、正文还在 → 去掉括号就够了，不必换掉整句。
     引号里抽出台词、外层是描写时同理，只保留干净的那一句。 */
  const HARD_CODES = new Set([CODES.META_NO_SPEECH, CODES.THIRD_PERSON,
    CODES.BODY_DESCRIPTION, CODES.GROUNDING_ECHO]);
  const hasHard = hits.some((h) => HARD_CODES.has(h.code));
  if (!hasHard) {
    if (candidate && candidate !== original) {
      return freeze({
        ok: true, text: candidate, changed: true, fallbackUsed: false,
        codes: freeze(hits.map((h) => h.code)), count: hits.reduce((n, h) => n + h.count, 0), proactive: true,
        modelCalls: 0, writes: 0, outbound: 0, scope: 'deterministic-speech-shape',
      });
    }
    return pass(original);
  }

  const text = fallbackFor(o.zone, o.seed);
  return freeze({
    ok: true, text, changed: true, fallbackUsed: true,
    codes: freeze(hits.length ? hits.map((h) => h.code) : [CODES.STAGE_DIRECTION]),
    count: hits.reduce((n, h) => n + h.count, 0) || 1,
    proactive: true, originalChars: original.length, finalChars: text.length,
    modelCalls: 0, writes: 0, outbound: 0, scope: 'deterministic-speech-shape',
  });
}

/** 桥进程内累计统计，只读快照；不落盘、不记正文。 */
export function createSpeechShapeGuard() {
  const byCode = Object.create(null);
  let inspected = 0, changed = 0, fallbackUsed = 0;
  function check(raw, opts) {
    const r = inspectSpeechShape(raw, opts);
    inspected += 1;
    if (r.changed) changed += 1;
    if (r.fallbackUsed) fallbackUsed += 1;
    for (const code of r.codes) byCode[code] = (byCode[code] || 0) + 1;
    return r;
  }
  function snapshot() {
    return freeze({ ok: true, inspected, changed, fallbackUsed,
      byCode: freeze({ ...byCode }), scope: 'deterministic-speech-shape',
      modelCalls: 0, writes: 0, outbound: 0, persistent: false });
  }
  return freeze({ check, snapshot, inspect: inspectSpeechShape, CODES, FALLBACKS, ZONE_GROUP });
}

export default { inspectSpeechShape, createSpeechShapeGuard, CODES, FALLBACKS, ZONE_GROUP };
