/* 用户模型 / 心智理论只读投射（user model）—— G2 的收敛版。
 *
 * ── 差距是什么 ────────────────────────────────────────────────────────────
 * 现在有作用域矩阵（谁能读哪层）和偏好层（用户自己写进去的），但没有**持续推断**：
 * 他在忙什么、他习惯怎么沟通、他纠正过你哪些点、他一天里什么时候在。
 * 缺了这一层，解释深度只能一套口径对所有人 —— 这正是 Sophia 的 User Model 与
 * ComBodied 的 human-state trajectory 在做的事。
 *
 * ── 三条纪律（决定这层是不是「假聪明」）──────────────────────────────────
 *   ① **只从持久记忆派生，不自己造数据**：输入就是 memoryView.currentRows() 的行，
 *      输出只引用行里的 title（用户自己写/确认过的东西），不生成新句子去描述他；
 *   ② **推断必须带不确定性与否证路径**：每段结尾明写「这是推断，可能不准；
 *      他当场说的算，和这里冲突时要立刻改，并且不要拿它当结论去套他」；
 *   ③ **明令禁区**：不推断情绪障碍、健康、身份属性（年龄/性别/职业/地域）、
 *      政治宗教倾向、财务与关系状况。**能推断也不写** —— 桌宠不需要这些也能陪得好，
 *      而写进去只会变成越界的冒犯与偏见。禁区在 FORBIDDEN 里可审计。
 *
 * 纯只读投影：不写盘、不改记忆库、不调模型、不外发。零外部依赖。
 */
const freeze = (v) => Object.freeze(v);

/* 用户显式存进「关于你」、但**不参与用户模型推断**的行。
 * 城市是位置资料，不是身份属性；它可以在用户问天气/附近时被记忆召回，
 * 但不能被投影成「他住在杭州」这种结论，更不能进入偏好/画像段。
 * 这跟 FORBIDDEN 里「地域等身份属性」是同一条边界。 */
export const PRIVATE_USER_FACT_KEYS = freeze(['user:city']);
const PRIVATE_USER_TITLES = freeze(['常驻城市']);
const isPrivateUserRow = (r) => {
  if (!r || typeof r !== 'object') return false;
  const key = String(r.factKey || r.fact_key || '');
  const title = String(r.title || '');
  return PRIVATE_USER_FACT_KEYS.includes(key) || PRIVATE_USER_TITLES.includes(title);
};

/** 明令不推断的维度。写在这里是为了让「没做」可被审计，而不是靠口头承诺。 */
export const FORBIDDEN = freeze([
  '情绪障碍与心理健康',
  '身体健康与疾病',
  '年龄 / 性别 / 职业 / 地域等身份属性',
  '政治与宗教倾向',
  '财务与负债状况',
  '亲密关系与家庭状况',
]);

export const DEPTH = freeze({ UNKNOWN: 'unknown', PLAIN: 'plain', DETAILED: 'detailed', CONCISE: 'concise' });

/* 沟通偏好的信号词表：只认用户自己在记忆里写下的措辞，不做语义猜测。
   命中即记一条证据（证据本身也只是关键词，不是原句），没命中就返回 unknown ——
   宁可不知道，也不要猜错了他还照猜错的口径说话。 */
const SIGNAL = freeze({
  plain: freeze(['说人话', '别用术语', '术语', '简单点', '通俗', '直白']),
  detailed: freeze(['详细', '展开', '讲清楚', '原因', '依据', '为什么']),
  concise: freeze(['结论', '直接说', '一句话', '别啰嗦', '简短']),
});

export const PERIOD = freeze({
  MORNING: 'morning', DAY: 'day', EVENING: 'evening', NIGHT: 'night',
});
const PERIOD_LABEL = freeze({
  morning: '上午', day: '下午', evening: '傍晚到前半夜', night: '深夜',
});

const MIN_RHYTHM_SAMPLES = 8;

const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);

export function createUserModelView(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();

  /**
   * 从记忆行派生投影。`rows` 一般是 memoryView.currentRows() 的结果。
   * 不接收也不保存任何额外的用户信息 —— 参数只有这一个。
   */
  function project(rows, at = clock()) {
    /* 城市行整体不参与用户模型：不进取样、不算作息、不进偏好/信号。
       它仍留在「关于你」记忆里，只在位置类问题里按需注入。 */
    const arr = (Array.isArray(rows) ? rows : []).filter((r) => !isPrivateUserRow(r));
    const busy = [];
    const prefs = [];
    const corrections = [];
    const hours = new Array(24).fill(0);
    const evidence = { plain: 0, detailed: 0, concise: 0 };
    let stamped = 0;

    for (const r of arr) {
      if (!r || typeof r !== 'object' || r.tombstone === true) continue;
      const lv = String(r.level || '');
      const title = clean(r.title, 60);
      const text = String(r.text || '');
      if (lv === 'project' && title && busy.length < 3) busy.push(title);
      if (lv === 'user' && title && !isPrivateUserRow(r) && prefs.length < 4) prefs.push(title);
      if (lv === 'lesson' && title && corrections.length < 3) corrections.push(title);

      /* 作息：只看行的时间戳分布，不看内容。 */
      const t = Number(r.createdAt || 0);
      if (t > 0) {
        const h = new Date(t).getHours();
        if (h >= 0 && h < 24) { hours[h] += 1; stamped += 1; }
      }

      /* 沟通偏好：只在 user / lesson 两层找信号 —— 那是「他说过关于自己怎么被对待」的地方。 */
      if ((lv === 'user' || lv === 'lesson') && !isPrivateUserRow(r)) {
        const hay = title + ' ' + text;
        for (const key of Object.keys(SIGNAL)) {
          for (const w of SIGNAL[key]) if (hay.includes(w)) { evidence[key] += 1; break; }
        }
      }
    }

    const rhythm = stamped >= MIN_RHYTHM_SAMPLES ? dominantPeriod(hours) : null;
    const depth = pickDepth(evidence);
    /* 置信度：样本量决定，不玩虚的。少于 5 行就是 low。 */
    const samples = arr.length;
    const confidence = samples >= 40 ? 'high' : samples >= 12 ? 'medium' : samples > 0 ? 'low' : 'none';

    return freeze({
      ok: true, projection: true, writable: false, at,
      busy: freeze(busy), preferences: freeze(prefs), corrections: freeze(corrections),
      rhythm: rhythm ? freeze(rhythm) : null,
      depth, depthEvidence: freeze({ ...evidence }),
      samples, confidence,
      forbidden: FORBIDDEN,
      storedPII: false, storedText: false, modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  function dominantPeriod(hours) {
    const b = {
      morning: hours[6] + hours[7] + hours[8] + hours[9] + hours[10],
      day: hours[11] + hours[12] + hours[13] + hours[14] + hours[15] + hours[16] + hours[17],
      evening: hours[18] + hours[19] + hours[20] + hours[21] + hours[22],
      night: hours[23] + hours[0] + hours[1] + hours[2] + hours[3] + hours[4] + hours[5],
    };
    let best = PERIOD.DAY;
    for (const k of Object.keys(b)) if (b[k] > b[best]) best = k;
    const total = Object.values(b).reduce((a, x) => a + x, 0);
    /* 占比不到四成就不算「习惯」，避免把一次熬夜说成「他总在深夜」。 */
    if (!total || b[best] / total < 0.4) return null;
    return { period: best, label: PERIOD_LABEL[best], share: Math.round((b[best] / total) * 100) / 100 };
  }

  function pickDepth(ev) {
    const keys = Object.keys(ev).filter((k) => ev[k] > 0);
    if (!keys.length) return DEPTH.UNKNOWN;
    /* 冲突信号（同时要详细又要简短）时不站边：unknown 比猜错好。 */
    if (keys.length > 1) return DEPTH.UNKNOWN;
    return keys[0];
  }

  /**
   * 用户模型接地段。没东西可说就返回空串 —— 不为了「看起来聪明」硬凑一段。
   * 所有内容都来自记忆行标题（用户自己的东西），句式固定、可审计。
   */
  function blockFor(projection, maxChars = 320) {
    const p = projection && typeof projection === 'object' ? projection : null;
    if (!p || !p.ok) return '';
    const lines = [];
    if (p.busy.length) lines.push('- 他最近在推进：' + p.busy.join('；') + '。');
    if (p.preferences.length) lines.push('- 他明确记下的偏好：' + p.preferences.join('；') + '。');
    if (p.corrections.length) lines.push('- 他纠正过你的点：' + p.corrections.join('；') + '。');
    if (p.rhythm) lines.push('- 他常出现的时段：' + p.rhythm.label + '（约 ' + Math.round(p.rhythm.share * 100) + '% 的记录落在这一段）。');
    if (p.depth === DEPTH.PLAIN) lines.push('- 沟通口径：他倾向要「说人话」，少用行话。');
    else if (p.depth === DEPTH.DETAILED) lines.push('- 沟通口径：他倾向要展开讲清因果与依据。');
    else if (p.depth === DEPTH.CONCISE) lines.push('- 沟通口径：他倾向先给结论、别铺垫。');
    if (!lines.length) return '';

    const header = '[用户模型 · 只读推断 · 可能不准]';
    let out = header + '\n' + '以下是从你自己那份记忆库里推出来的，不是他告诉你的：\n';
    let used = out.length;
    const tail = '注意：这是推断，不是事实。他当场说的算；和他说的不一致时，'
      + '以他为准并当场修正，不要拿这里当结论去套他，也不要念给自己听。';
    for (const line of lines) {
      if (used + line.length + 1 + tail.length > maxChars) break;
      out += line + '\n';
      used += line.length + 1;
    }
    return out + tail;
  }

  function snapshot(projection) {
    const p = projection && typeof projection === 'object' ? projection : null;
    return freeze({
      ok: true,
      projection: p ? freeze({
        busy: p.busy ? p.busy.length : 0,
        preferences: p.preferences ? p.preferences.length : 0,
        corrections: p.corrections ? p.corrections.length : 0,
        rhythm: p.rhythm ? p.rhythm.period : null,
        depth: p.depth || DEPTH.UNKNOWN,
        confidence: p.confidence || 'none',
        samples: p.samples || 0,
      }) : null,
      forbidden: FORBIDDEN,
      readOnly: true, writes: 0, modelCalls: 0, outbound: 0, storedPII: false,
    });
  }

  return freeze({ project, blockFor, snapshot, PERIOD, DEPTH, FORBIDDEN });
}

export default { createUserModelView, FORBIDDEN, DEPTH, PERIOD };
