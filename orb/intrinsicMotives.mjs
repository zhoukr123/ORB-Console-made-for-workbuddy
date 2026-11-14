/* 内在动机 / 自生成目标（intrinsic motives）—— G4 的收敛版。
 *
 * ── 差距是什么 ────────────────────────────────────────────────────────────
 * 现在的主动表达是「事件源驱动 + 白名单模板」：时间到、离开久、里程碑过 —— 就按表取一句。
 * 它没有「想要什么」。真正的陪伴体是有的：想弄清楚他在忙什么、想把上次那件事收干净、
 * 想确认自己没退步。Sophia 的自发任务 + hybrid reward、ELL 的经验探索、PSI 的需求驱动，
 * 说的都是这一层。
 *
 * ── 做法：三条需求 + 两条驱力，全部确定性 ────────────────────────────────
 *   · PSI 三需求：自主（autonomy）/ 胜任（competence）/ 关联（relatedness）；
 *   · 两条驱力：好奇（curiosity，有新东西没消化）/ 掌握（mastery，被纠正后要练回来）；
 *   · 需求**守恒漂移**：没被满足就慢慢涨，满足了才落回去（PSI 的 homeostatic 做法）。
 *     这一条是「它自己在过日子」的来源 —— 不是每次都要外部事件来推它。
 *
 * ── 硬边界（这一层最容易越界，逐条写死）────────────────────────────────
 *   ① 动机只影响「想不想说」的倾向（bias −1~+1，喂给 consequenceModel），
 *      **绝不新增任何权限**：不因为「好奇」就去读屏幕、不因为「想练」就去执行工具；
 *   ② 目标只是白名单 id，不生成话术、不生成任务、不派工单；
 *   ③ 不假装情绪：动机是数值状态，不是感受；snapshot 里 simulated:true 恒真；
 *   ④ 零模型调用、零 IO、零外发。
 */
const freeze = (v) => Object.freeze(v);
const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
const HOUR = 3600 * 1000;

export const NEED = freeze({
  AUTONOMY: 'autonomy',
  COMPETENCE: 'competence',
  RELATEDNESS: 'relatedness',
});
export const NEED_IDS = freeze(Object.values(NEED));

export const GOAL = freeze({
  CHECK_IN: 'check-in',              // 关联缺口：想知道他在不在、还好吗
  ASK_PROJECT: 'ask-about-project',  // 好奇缺口：有新素材没消化
  CONSOLIDATE: 'consolidate-lesson', // 胜任缺口：被纠正过，要把它记住
  EXPLORE: 'explore-new-fact',       // 好奇 + 自主：想弄明白一件新事
  REST: 'rest',                      // 全项满足：安静待着
});
export const GOAL_IDS = freeze(Object.values(GOAL));

/** 目标 → 固定中文理由（给面板看「它现在想干什么、为什么」）。不做句子生成。 */
export const GOAL_TEXT = freeze({
  'check-in': '好一阵没联系了，想确认一下他的状态',
  'ask-about-project': '手里有件没弄明白的事，想问清楚',
  'consolidate-lesson': '刚被纠正过，想先把这条记住',
  'explore-new-fact': '有新东西还没消化，想弄明白',
  rest: '眼下没什么想做的，安静待着就好',
});

/** 驱动需求变化的结构事件。名称是白名单，未知事件一律忽略（不猜）。 */
export const SIGNAL = freeze({
  INTERACTION: 'interaction',        // 一次真实对话轮次
  CORRECTED: 'corrected',            // 被纠正 / 写入教训
  RECALL_PASS: 'recall-pass',        // 跨周回忆答对
  RECALL_FAIL: 'recall-fail',        // 跨周回忆答错
  NEW_FACT: 'new-fact',              // 记忆里多了一条没消化的事实
  PROACTIVE_TAKEN: 'proactive-taken',
  PROACTIVE_MISSED: 'proactive-missed',
  OWN_CHOICE: 'own-choice',          // 宿主让它自己选（自主被满足）
});
export const SIGNAL_IDS = freeze(Object.values(SIGNAL));

export const DENY = freeze({ BAD_SIGNAL: 'motive-bad-signal' });

/* 每种信号对三条需求 + 两条驱力的增量（正 = 需求被抬高，负 = 被满足）。
   数值刻意小：单次事件不该让动机翻盘，累积才看得出来。 */
const DELTA = freeze({
  interaction: freeze({ relatedness: -0.18, autonomy: -0.04 }),
  corrected: freeze({ competence: 0.20, mastery: 0.18 }),
  'recall-pass': freeze({ competence: -0.16, mastery: -0.12 }),
  'recall-fail': freeze({ competence: 0.22, mastery: 0.20 }),
  'new-fact': freeze({ curiosity: 0.16 }),
  'proactive-taken': freeze({ relatedness: -0.12, competence: -0.06 }),
  'proactive-missed': freeze({ relatedness: 0.06, competence: 0.10 }),
  'own-choice': freeze({ autonomy: -0.20 }),
});

/* 漂移：每小时各维度向「缺口」方向漂一点点。这是「它自己在过日子」的全部来源，
   刻意很小 —— 一天不满也才涨 0.12，不会变成索取注意力。 */
const DRIFT_PER_HOUR = freeze({
  relatedness: 0.005, competence: 0.003, autonomy: 0.002, curiosity: 0.004, mastery: 0.002,
});

const BASELINE = 0.35;

export function createIntrinsicMotives(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const state = {
    autonomy: BASELINE, competence: BASELINE, relatedness: BASELINE,
    curiosity: BASELINE, mastery: BASELINE,
  };
  let lastAt = clock();
  let signals = 0;
  let ignored = 0;
  let goal = GOAL.REST;
  let goalSince = lastAt;

  /** 时间漂移：只按真实流逝的时长算，不按 tick 次数算（否则 tick 频率会变成动机放大器）。 */
  function drift(at = clock()) {
    const t = Number.isFinite(Number(at)) ? Number(at) : clock();
    const hours = Math.max(0, (t - lastAt) / HOUR);
    if (hours <= 0) return;
    /* 上限 12 小时，避免桥停了三天之后一启动就「渴望爆表」。 */
    const h = Math.min(12, hours);
    for (const k of Object.keys(DRIFT_PER_HOUR)) {
      state[k] = clamp01(state[k] + DRIFT_PER_HOUR[k] * h * (1 - state[k] * 0.5));
    }
    lastAt = t;
  }

  /** 喂一个结构信号。未知信号 fail-closed 返回 false 并计数，不改任何状态。 */
  function signal(name, at = clock()) {
    const key = String(name || '');
    if (!SIGNAL_IDS.includes(key)) { ignored += 1; return freeze({ ok: false, code: DENY.BAD_SIGNAL }); }
    drift(at);
    const d = DELTA[key] || {};
    for (const k of Object.keys(d)) state[k] = clamp01(state[k] + d[k]);
    signals += 1;
    return freeze({ ok: true, signal: key, state: freeze({ ...state }) });
  }

  /**
   * 当前动机快照 + 它想做什么。
   * bias 用来喂 consequenceModel 的「想不想说」，范围刻意小（±0.6），
   * 因为后果预测才是主判据 —— 动机能加工资，不能改判。
   */
  function drive(at = clock()) {
    drift(at);
    let top = NEED.RELATEDNESS;
    for (const k of NEED_IDS) if (state[k] > state[top]) top = k;
    const deficit = state[top];

    /* 目标白名单映射：只按「哪个缺口最大 + 最近发生过什么」选，不做叙事生成。 */
    let next = GOAL.REST;
    if (state.curiosity > 0.55) next = GOAL.EXPLORE;
    else if (state.mastery > 0.55 && state.competence > 0.5) next = GOAL.CONSOLIDATE;
    else if (state.relatedness > 0.55) next = GOAL.CHECK_IN;
    else if (state.competence > 0.6) next = GOAL.CONSOLIDATE;
    if (next !== goal) { goal = next; goalSince = Number.isFinite(Number(at)) ? Number(at) : clock(); }

    /* 想不想说：关联 / 好奇缺口抬，胜任缺口压（怕再说错），其余中性。 */
    let bias = 0;
    bias += 0.35 * (state.relatedness - BASELINE) / 0.65;
    bias += 0.20 * (state.curiosity - BASELINE) / 0.65;
    bias -= 0.30 * (state.competence - BASELINE) / 0.65;
    bias += 0.10 * (state.autonomy - BASELINE) / 0.65;
    bias = Math.max(-0.6, Math.min(0.6, bias));

    return freeze({
      ok: true, at, bias: Math.round(bias * 1000) / 1000,
      dominant: top, deficit: Math.round(deficit * 1000) / 1000,
      needs: freeze({ ...state }),
      goal, goalText: GOAL_TEXT[goal] || '', goalSince,
      /* 诚实边界：这是数值状态，不是感受；动机不携带任何权限。 */
      simulated: true, grantsCapability: false, generatedText: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  function snapshot(at = clock()) {
    const d = drive(at);
    return freeze({
      ok: true, signals, ignored,
      bias: d.bias, dominant: d.dominant, deficit: d.deficit,
      needs: d.needs, goal: d.goal, goalText: d.goalText, goalSince: d.goalSince,
      simulated: true, homeostatic: true, driftPerHour: DRIFT_PER_HOUR,
      grantsCapability: false, modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  return freeze({ signal, drive, snapshot, NEED, GOAL, GOAL_TEXT, SIGNAL, DENY });
}

export default {
  createIntrinsicMotives, NEED, NEED_IDS, GOAL, GOAL_IDS, GOAL_TEXT, SIGNAL, SIGNAL_IDS, DENY,
};
