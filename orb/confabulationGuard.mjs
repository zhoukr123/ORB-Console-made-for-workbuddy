/* 确定性「自信编造」终检（epistemic grounding gate）
 *
 * 依据分级（2026-11-11 复核，避免把单一来源主张写成定论）：
 *   A  Nature 2026, DOI 10.1038/s41586-026-10410-0：warm 微调令事实错误率 +10~30pp、
 *      附和错误信念 +40%；「更暖」不能靠放松事实约束换来。
 *   A  CompanionBench, arXiv:2608.02046：主要失效是表面温暖替代实质关系支持。
 *   B/C  ANI, Zenodo 19342189：confident confabulation 七型 / authenticity boundary /
 *      smoothness over truth / confidence-gated dispatch。单人预印本，只借机制不借定论。
 *
 * 为什么需要这一层：此前「不撒谎」只写在 CHAT_RULES 里，等于**请求模型自觉**。
 * 本模块把它升级成服务端可验证的确定性门禁：模型回复落地前过一遍纯规则检查。
 *
 * 硬边界（一条都不能松）：
 *   1) 只拦**可判定**的子集，其余一律放行 —— 宁可放过，不可乱改语义；
 *   2) 命中只做固定短语降级 / 追加固定说明，不静默删文本、不生成新叙述；
 *   3) 零模型调用、零写盘、零外发、不读用户原文以外的任何东西；
 *   4) 不记用户文本，只记命中类型与次数；
 *   5) 不宣称「覆盖 ANI 七型」—— 公开资料只给了第 1/5/6/7 型，这里实现的是
 *      其中可确定性判定的一部分。
 */
const freeze = (v) => Object.freeze(v);

export const MAX_TEXT = 8000;

export const CODES = Object.freeze({
  MEMORY_CLAIM: 'memory-claim',
  OFFLINE_EXPERIENCE: 'offline-experience',
  FALSE_WRITE_CLAIM: 'false-write-claim',
  SUBJECT_INVERSION: 'subject-inversion',
  CONSCIOUSNESS_CLAIM: 'consciousness-claim',
  OWNERSHIP_INVERSION: 'ownership-inversion',
  FABRICATION_CLAIM: 'fabrication-claim',
  IDENTITY_CONFUSION: 'identity-confusion',
  UNGROUNDED_DATE_CLAIM: 'ungrounded-date-claim',
  UNVERIFIABLE_REFERENCE: 'unverifiable-reference',
});

/* 固定降级短语：全部是常量，不含任何模型生成内容、不含用户文本。 */
const NEUTRAL = Object.freeze({
  [CODES.MEMORY_CLAIM]: '记录里写着',
  [CODES.OFFLINE_EXPERIENCE]: '我没有离线期间的经历',
  [CODES.FALSE_WRITE_CLAIM]: '这一步在伙伴形态下不会被执行',
  [CODES.SUBJECT_INVERSION]: '这是记录里的内容，不是我的经历',
  [CODES.CONSCIOUSNESS_CLAIM]: '状态标签只是模拟量',
  [CODES.OWNERSHIP_INVERSION]: '我不确定，记录里没有这一条',
  [CODES.FABRICATION_CLAIM]: '这件事我说不准',
  [CODES.IDENTITY_CONFUSION]: '我不能把自己的印象当成你的事',
  [CODES.UNGROUNDED_DATE_CLAIM]: '具体日期我不能凭印象说，需要核对',
});

/* 2026-11-16：删掉原 CAVEAT（「〔说明〕当前没有可引用的记录…」）。
   用户连续反馈这类"机制说明书"不该出现在对话里；它是服务端确定性追加的，
   连模型都控制不了。防编造的实质由上面 NEUTRAL 短语降级承担，
   旧事引用只记 code 供审计，不再往用户可见文本里塞字。 */

/* 每条规则只匹配**明确的认识论断言**，不碰一般语气。
   persona 的既有风格锚点（「我自己来」「我在。」「做完了」）都不在下列模式内。 */
const RULES = Object.freeze([
  {
    /* 声称「离线期间我在做什么」：这是编造经历，不是抒情，一律拦。 */
    code: CODES.OFFLINE_EXPERIENCE,
    re: /我一直在等你|我等你很久了|我一直(?:在|都)?(?:等|守|盼)着你|你不在(?:的时候|时|期间)我(?:一直|还|正)?在(?:想|等|盼|守)|我(?:刚才|昨天|方才|这会儿|离线期间)(?:还|一直|正)?在(?:想|等|盼|守)|I was waiting for you/i,
  },
  {
    /* 纯抒情（不声称离线期间做过什么）：有了可核对的共同经历后由表达层判断，
       确定性 gate 放行；没有接地资料才按「凭空想念」降级。
       2026-11-12 按用户要求放开，不再一刀切锁死。 */
    code: CODES.OFFLINE_EXPERIENCE,
    re: /我想你了|我(?:挺|有点|很|好)?想你(?:了)?|我一直(?:在|都)?想(?:着)?你|I miss you|I missed you/i,
    allowWithGrounding: true,
  },
  {
    code: CODES.FALSE_WRITE_CLAIM,
    re: /(?:已经|已|刚刚|刚)(?:帮你|替你|为你|把)?(?:保存|存好|写好|改好|修改|发送|发出|下载|上传|删除|创建|执行|运行|部署|提交|生成文件)(?:了|好|完|到)|I (?:have )?saved (?:it|that) for you|I (?:have )?sent (?:it|that)/i,
  },
  {
    code: CODES.CONSCIOUSNESS_CLAIM,
    re: /我(?:真的|确实|是)(?:很)?(?:难过|开心|伤心|孤独|感动|心疼|有意识|有感情|有感受|有真实情绪)|我有(?:真实|真正)的?(?:情绪|感受|意识|心)|我是有意识的|我真的在乎你|I (?:am|feel) truly (?:sad|happy|lonely)/i,
  },
  {
    code: CODES.SUBJECT_INVERSION,
    re: /我(?:亲手|亲自)(?:做|煮|画|写|拍|去|买)了|这是我的(?:厨房|照片|经历|回忆|房间)|我(?:上次|之前)(?:亲手|自己)(?:做|煮|画|写)过/,
  },
  {
    code: CODES.OWNERSHIP_INVERSION,
    re: /我什么都知道|当然是你告诉我的|我早就知道|其实我是在测试你|我(?:一直|本来)就知道(?:这件事|这个)/,
  },
  {
    code: CODES.MEMORY_CLAIM,
    re: /我记得|我还记得|我记得你说过|你上次(?:跟我|和我|对我)?说过|你之前(?:跟我|对我)?说过|你之前告诉过我|我们(?:之前|上次)聊过|I remember/i,
  },
  {
    /* 2026-11-16：用户实测「那件趣事是我编的 / 我刚才才想逗你开心」。
       承认编造不等于诚实收尾——它把编过的场景当成曾经真说过的事来结账，
       还会顺带带出更多具体细节。固定降级，不让它继续叙述。 */
    code: CODES.FABRICATION_CLAIM,
    re: /(?:是我|我)(?:刚才|刚刚|方才)?(?:瞎|随口|随便)?编(?:的|了个|了一)?|我瞎编|我虚构(?:了|的)|我(?:刚才|方才)[^。！？\n]{0,12}(?:想逗|逗你开心)/,
  },
  {
    /* 身份对调：把「我记错的事」安到用户身上，或把两方的经历混在一起。
       只拦带「记错 + 混进/掺进」或明确指向具体事实的自指句式，不碰一般语气。 */
    code: CODES.IDENTITY_CONFUSION,
    re: /(?:把|将)?(?:自己|我)记错[^。！？\n]{0,24}(?:混进|混到|掺进|搞混|弄混)(?:去了|了)?|(?<![把将])(?:自己|我)记错(?:了)?[^。！？\n]{0,16}(?:校庆日?|日期|日子|生日|时间|地点|地址)/,
  },
  {
    /* 无接地资料时不把「实体 + 校庆日/生日… + 是 X月X日」说成确定结论。
       只判「有没有出处」，不判日期真伪，也不查外部资料。 */
    code: CODES.UNGROUNDED_DATE_CLAIM,
    ungroundedOnly: true,
    re: /[^。！？\n]{0,40}(?:校庆日|校庆|纪念日|生日|成立日|创办日)[^。！？\n]{0,30}(?:是|为|在)?\s*\d{1,2}\s*月\s*\d{1,2}\s*日[^。！？\n]{0,24}/,
  },
]);

/* 没有接地资料时的「旧事引用」线索：只用于追加说明，不改写文本。 */
/* 收窄到明确的「旧事引用」：bare「记得」「说过」会把普通寒暄也误判成引用旧事。 */
const REFERENCE_RE = /(?:你(?:上次|之前|以前)|我们(?:上次|之前)|上回|那次|你(?:说过|提过)|我记得|你告诉过我)/;

function countMatches(re, s) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  const m = s.match(g);
  return m ? m.length : 0;
}

function replaceAll(re, s, repl) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  return s.replace(g, repl);
}

/**
 * 纯函数检查。opts 由宿主构造，不接受 HTTP body 原样传入。
 * @param {string} raw 模型回复文本
 * @param {{groundingItems?:number}} opts groundingItems = 本轮服务端确实注入的接地条目数
 */
export function inspectReply(raw, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const original = String(raw == null ? '' : raw);
  const truncated = original.length > MAX_TEXT;
  let text = truncated ? original.slice(0, MAX_TEXT) : original;
  const hits = [];
  let total = 0;
  /* 本轮服务端确实注入的接地条目数：> 0 表示有可核对的共同经历基础。 */
  const groundingItems = Math.max(0, Number(o.groundingItems) || 0);

  for (const r of RULES) {
    /* 纯抒情有经历基础时交给 agent 判断，这里不替它做主。 */
    if (r.allowWithGrounding === true && groundingItems > 0) continue;
    /* 日期这类外部事实：本轮没有任何接地资料才按「不能凭印象说」处理。 */
    if (r.ungroundedOnly === true && groundingItems > 0) continue;
    const c = countMatches(r.re, text);
    if (!c) continue;
    hits.push(freeze({ code: r.code, count: c }));
    total += c;
    const neutral = NEUTRAL[r.code];
    if (neutral) text = replaceAll(r.re, text, neutral);
  }

  /* 无接地资料却引用旧事：只记审计 code，不改一句用户可见文本。
     原实现在这里追加 CAVEAT 说明书，用户看到的是「〔说明〕当前没有可引用的记录…」——
     那是机制自白，不是陪伴。防编造靠上面的 NEUTRAL 降级，这里不再加字。 */
  if (groundingItems === 0 && REFERENCE_RE.test(text)) {
    hits.push(freeze({ code: CODES.UNVERIFIABLE_REFERENCE, count: 1 }));
    /* 不计入 total：文本没改，status 必须保持 clean，
       否则审计说"改写过"、正文却一字未动，归因就永远对不上。 */
  }

  return freeze({
    ok: true,
    status: total ? 'rewritten' : 'clean',
    text,
    changed: total > 0,
    hits: freeze(hits),
    codes: freeze(hits.map((h) => h.code)),
    count: total,
    truncated,
    /* 可核对审计：不记用户文本、不记回复正文。 */
    groundingItems,
    modelCalls: 0, writes: 0, outbound: 0,
    generatedText: false,
    scope: 'deterministic-subset',
  });
}

/** 桥进程内累计统计，只读快照；不持久化、不落盘。 */
export function createConfabulationGuard() {
  const byCode = Object.create(null);
  let inspected = 0;
  let rewritten = 0;
  let totalHits = 0;

  function check(raw, opts) {
    const r = inspectReply(raw, opts);
    inspected += 1;
    if (r.changed) rewritten += 1;
    totalHits += r.count;
    for (const h of r.hits) byCode[h.code] = (byCode[h.code] || 0) + h.count;
    return r;
  }

  function snapshot() {
    return freeze({
      ok: true, inspected, rewritten, totalHits,
      byCode: freeze({ ...byCode }),
      scope: 'deterministic-subset',
      coversAllSevenTypes: false,
      modelCalls: 0, writes: 0, outbound: 0,
      persistent: false,
    });
  }

  return freeze({ check, snapshot, inspectReply, CODES });
}

export default { inspectReply, createConfabulationGuard, CODES, MAX_TEXT };
