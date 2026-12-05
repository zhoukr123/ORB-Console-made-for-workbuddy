/* ══════════ 每个人格有自己的心境基准点，而不是共用一套九维 ══════════
 *
 * 问题（2026-11-16 用户口径）：
 *   「每个人格的心境基准点应当都不同，平稳、温暖、低落、紧绷、明亮等特殊状态的
 *     值也应当不同，具体请参考网上关于这些人格的定义。」
 *
 * 此前 `affectState` 里只有一份 `BASE` 与一份 `MOOD_ANCHOR` —— 换人格只换腔调，
 * 心里的那杆秤没动。于是五个人格都从同一个点出发、朝同一个「明亮」靠拢，
 * 面板上显示的差异全靠形容词撑着。
 *
 * ── 依据（不是自己拍的） ───────────────────────────────────────────────
 *   A  Mehrabian 的 PAD 心境模型（pleasure / arousal / dominance 三维、
 *      近独立、取值 −1..1）：心境的八分区就是靠这三轴正负组合定义的。
 *   A  Gebhard, ALMA – A Layered Model of Affect（AAMAS 2005）：
 *      给出 Big Five → PAD 的默认心境映射，并明确「每个角色必须先定义自己的
 *      默认心境（default mood）作为起点」，否则中等时长的心境计算无从开始。
 *      原式（照抄，未改系数）：
 *        P := 0.21·E + 0.59·A + 0.19·N
 *        A := 0.15·O + 0.30·A − 0.57·N
 *        D := 0.25·O + 0.17·C + 0.60·E − 0.32·A
 *   A  同文的 PAD 八分区：Exuberant(+P+A+D) / Dependent(+P+A−D) /
 *      Relaxed(+P−A+D) / Docile(+P−A−D) / Hostile(−P+A+D) /
 *      Anxious(−P+A−D) / Disdainful(−P−A+D) / Bored(−P−A−D)。
 *      本模块的五档中文心境与它的对应关系写在 MOOD_PAD 里。
 *
 * ── 两处刻意的工程处理（必须说清，别当成论文结论） ─────────────────────
 *   ① **对比度增强**：ALMA 原式的输出集中在 0.2~0.7，五个人格挤在一起看不出差别。
 *      这里以五人格均值为中心、按 2.2 倍放大再夹到 [0.22, 0.88]。
 *      放大倍数是观感参数，不是心理学常数。
 *   ② **九维不直接由 PAD 反解**：PAD 只用来定义「基准点在哪个八分区、偏多少」，
 *      九维仍由 Big Five 逐维推导（下面 DIM_FORMULA 每一行都写清了取哪几个特质）。
 *      反解会有无穷多组解，而且会把「宜人 → 低支配」这条学术关系放大成
 *      「温柔的人格必然是低能量的」，那就演歪了。
 *
 * 纯函数、零 IO、零模型调用；同一人格永远同一组值。
 */

import { MOOD, MOOD_ANCHOR, DIMS, FAST, NEUTRAL_BASE } from './affectState.mjs';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
const freeze = (v) => Object.freeze(v);

/* ── 1. 五个人格的 Big Five ────────────────────────────────────────────────
 * 取值依据是 companionPersona.mjs 里那份人格定义（motive / notices / focus），
 * 不是先挑数字再编理由。逐个人格写清「哪条定义换算成了哪个维度」：
 *
 *   gentle 温柔守护者
 *     「以降低对方压力为第一目标，主动收掉自己的情绪表达，不索取回应」
 *     → A 极高（.92，宜人是它的核心）；E 中（.50，不主动占场）；C 高（.70，稳）；
 *       N 低（.30，「收掉自己的情绪」就是低神经质）；O 中高（.62）。
 *   genki 元气开心果
 *     「用高能量抵消疲惫」「受不了气氛沉下去」「注意到荒诞的反差」
 *     → E 极高（.94）；O 高（.78，靠联想与反差造梗）；N 低（.22）；
 *       A 中高（.70）；C 偏低（.46，不按流程走）。
 *   comrade 上进小战友
 *     「共同目标替代服务关系」「报进度、分工、数步子」「几乎不注意情绪」
 *     → C 极高（.92）；E 高（.74）；A 中高（.70，合作性高但表达粗糙）；
 *       N 低（.26）；O 中低（.52）。
 *   guide 智慧小向导
 *     「相信讲清楚比陪着有用」「不确定就直说不知道」「注意到隐含假设」
 *     → O 极高（.92）；C 高（.84）；E 偏低（.46）；A 中高（.74）；N 低（.30）。
 *   tsundere 正能量傲娇
 *     「先否认挡住关心，再让尾音漏出来」「攻击性只是外壳」
 *     → **刺在 A（.46 偏低），不在 N**。这一条是踩过坑才定下来的，见下面校准记录；
 *       E 高（.86，「正能量」写在名字里，它其实话多、爱逗）；N 中低（.34，
 *       嘴硬是策略不是焦虑）；O 中高（.62）；C 中（.50）。
 *       ⚠ 这里的大五**只用来算 PAD 与八分区（学术对照字段）**，
 *       九维基线走 4b 的手写值 —— 因为线性映射表达不了「外冷内热」这种反向组合。
 *   off 纯工具：全部 .50，等于「没有倾向」，不是「性格中庸」。
 *
 * ⚠ 校准记录一（2026-11-16）：初版把 comrade 的 A 设成 .56、guide 设成 .60，
 *   算出来分别落进 ALMA 的 Hostile（−P+A+D）与 Anxious（−P+A−D）区。两个善意
 *   角色被贴上「敌意」「焦虑」的标签，是把「不谈情绪 / 讲逻辑」误读成了低宜人。
 *   这一版把它们抬到 .70 / .74，且把 N 整体压低 —— 依照的是人设里
 *   「主动收掉情绪」「只报进度」这类描述，不是为了让结果好看。
 *
 * ⚠ 校准记录二（2026-11-16）：初版给 tsundere 的是 N .64（想表达「容易被牵动」），
 *   结果它的静止态被判成「低落」。原因不是文案，是公式：ALMA 的 arousal 是
 *   `.15O + .30A − .57N`，N 一大就被压到 spread() 的下限 .22，再经
 *   `energy = .55·arousal + .25E + .20C` 传染成「没精力」，最后 低落 的
 *   `(1−energy)·0.6` 一项直接吃满。也就是说：**把 N 调高就等于把这个角色调成丧**，
 *   而「正能量傲娇」的静止态显示「低落」，比数字不准更糟 —— 用户一进面板就看到
 *   伙伴心情很差。改法是把「刺」从 N 移到 A：傲娇的不亲和本来就是宜人性问题
 *   （嘴硬、先否认），不是神经质问题（焦虑、易崩）。改完 警觉 .44 仍是五个人格里
 *   最高的那个，与 genki 的 .27 拉开了距离。
 */
export const BIG5 = freeze({
  gentle:   freeze({ O: 0.58, C: 0.70, E: 0.50, A: 0.92, N: 0.38 }),
  genki:    freeze({ O: 0.78, C: 0.46, E: 0.94, A: 0.70, N: 0.22 }),
  comrade:  freeze({ O: 0.52, C: 0.92, E: 0.74, A: 0.78, N: 0.26 }),
  guide:    freeze({ O: 0.92, C: 0.84, E: 0.50, A: 0.74, N: 0.30 }),
  tsundere: freeze({ O: 0.62, C: 0.50, E: 0.86, A: 0.46, N: 0.34 }),
  off:      freeze({ O: 0.50, C: 0.50, E: 0.50, A: 0.50, N: 0.50 }),
});

export const DEFAULT_PERSONA_ID = 'gentle';

function big5Of(pid) {
  return BIG5[pid] || BIG5[DEFAULT_PERSONA_ID];
}

/* ── 2. Big Five → PAD（ALMA 原式，系数一字未改） ────────────────────────── */
export function padRaw(pid) {
  const t = big5Of(pid);
  return freeze({
    p: 0.21 * t.E + 0.59 * t.A + 0.19 * t.N,
    a: 0.15 * t.O + 0.30 * t.A - 0.57 * t.N,
    d: 0.25 * t.O + 0.17 * t.C + 0.60 * t.E - 0.32 * t.A,
  });
}

/* 对比度增强的中心用**固定的人格中性点**（Big Five 全 .5 算出来的 PAD），
 * 不用「当前这几条画像的均值」。
 * 为什么（2026-11-16 实测）：用均值当中心时，改动一个人格会挪动中心，剩下几个人
 * 的九维、PAD、静止态标签跟着一起漂——把 comrade 的 A 抬 .08，guide 的八分区就从
 * 「愉悦 偏高」跳到「愉悦 偏沉」，连带「掌控」由中变弱，一个善意角色被读成焦虑向。
 * 那种耦合让每次校准都变成全局重排，也解释不了「为什么我只改了 A」。
 * 中性点是常量，改一个人只影响他一个人。 */
const NEUTRAL_PAD = freeze({ p: 0.21 * 0.5 + 0.59 * 0.5 + 0.19 * 0.5,
  a: 0.15 * 0.5 + 0.30 * 0.5 - 0.57 * 0.5,
  d: 0.25 * 0.5 + 0.17 * 0.5 + 0.60 * 0.5 - 0.32 * 0.5 });

/** 对比度增强：以中性点为中心放大 1.4 倍，再夹到 [0.15, 0.85]。
 * 倍数从 2.2 降到 1.4 是实测结论：中心换成中性点（.495 / −.06 / .35）之后，
 * PAD 原值本身就离中心有距离，再乘 2.2 会把「温柔守护者」「上进小战友」一起
 * 顶到 clamp 上限 .88，六个人格全变成「愉悦 · 唤醒高 · 掌控强」，八分区等于没算。
 * 1.4 既拉开了差距（掌控从 .40 一路到 .81），又不撞天花板。 */
function spread(x, mean) {
  return clamp(0.5 + (x - mean) * 1.4, 0.15, 0.85);
}

/** 归一化到 0..1 的 PAD，供九维推导与面板展示。
 *  off（纯工具）特判成正中 —— 它没有画像，不该被算成「闷」或「冷淡」，
 *  那是把「没有倾向」当成了「性格中性偏阴」。 */
export function pad(pid) {
  if (pid === 'off' || !BIG5[pid]) {
    return freeze({ pleasure: 0.5, arousal: 0.5, dominance: 0.5 });
  }
  const r = padRaw(pid);
  return freeze({
    pleasure: spread(r.p, NEUTRAL_PAD.p),
    arousal: spread(r.a, NEUTRAL_PAD.a),
    dominance: spread(r.d, NEUTRAL_PAD.d),
  });
}

/* ── 中文刻度 ────────────────────────────────────────────────────────────
 * ALMA 的八分区名（Exuberant / Anxious / Hostile / Bored…）学术上没错，但直接
 * 搬进界面会出事：按那套公式，「上进小战友」算出来落在 Hostile 区、「智慧小向导」
 * 落在 Anxious 区。用户看到的是「你的向导是焦虑型人格」，而代码里的依据其实只是
 * 「高开放 + 低外向 + 中高尽责」。所以：
 *   · octant 保留为技术字段，只在文档与测试里做学术对照；
 *   · 界面上只说刻度（愉悦 / 唤醒 / 掌控各偏高偏低），不贴情绪名字。
 */
export function describePAD(n) {
  const x = n && typeof n === 'object' ? n : {};
  const band = (v, hiWord, midWord, loWord) => {
    const num = Number(v);
    if (!Number.isFinite(num)) return midWord;
    if (num >= 0.67) return hiWord;
    if (num > 0.52) return '偏' + hiWord;
    if (num >= 0.48) return midWord;
    if (num >= 0.34) return '偏' + loWord;
    return loWord;
  };
  /* 三轴统一用「高/中/低」量级词，不再给愉悦单独编一套（愉悦/平常/沉）。
     原因：axis 名已经是「愉悦」，取值再说「愉悦」会拼出「愉悦 愉悦 · 唤醒 高」
     这种读不通的句子 —— 之前面板上就是这个。 */
  const pleasure = band(x.pleasure, '高', '中', '低');
  const arousal = band(x.arousal, '高', '中', '低');
  const dominance = band(x.dominance, '强', '中', '弱');
  return freeze({
    pleasure, arousal, dominance,
    text: '愉悦 ' + pleasure + ' · 唤醒 ' + arousal + ' · 掌控 ' + dominance,
  });
}

/* ── 九维基线的中文读法（这才是「心境基准点」给人看的样子） ─────────────────
 * 为什么不用 PAD 的愉悦/唤醒/掌控当主文案：
 *   ALMA 的 arousal 主要由宜人性驱动，于是「温柔守护者」算出来的唤醒偏高、
 *   会被读成「活跃」——和它「几乎不用感叹号、不多话」的设定正好相反。
 *   数字没错，是这组词不适合描述人格。所以 PAD 退到 academic 字段做学术对照，
 *   界面上说九维：精力 / 平静 / 温暖 / 好奇 / 玩心 / 警觉 / 稳定。
 *   这七个词在 affectState 里本来就有确切定义，不会误读。
 */
const BASELINE_WORDS = Object.freeze([
  ['energy', '精力'], ['calm', '平静'], ['warmth', '温暖'],
  ['curiosity', '好奇'], ['playfulness', '玩心'], ['guard', '警觉'], ['steadiness', '稳定'],
]);

export function describeBaseline(base) {
  const b = base && typeof base === 'object' ? base : {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0.5);
  const level = (v) => (v >= 0.70 ? '高' : v >= 0.58 ? '偏高' : v > 0.42 ? '中' : v > 0.32 ? '偏低' : '低');
  const parts = BASELINE_WORDS.map(([k, w]) => w + level(n(b[k])));
  return freeze({
    levels: freeze(BASELINE_WORDS.reduce((a, [k, w]) => { a[k] = level(n(b[k])); return a; }, {})),
    text: parts.join(' · '),
  });
}

/* ── 3. PAD 八分区 → 五档中文心境（对照表，供面板/文档解释口径） ────────────
 * 中文五档是自己定的，这里只说明它落在 PAD 的哪个八分区附近，
 * 不宣称「平稳」就等于 Relaxed —— 那是近似，不是等式。
 */
export const MOOD_PAD = freeze({
  [MOOD.CALM]: freeze({ octant: 'Relaxed', sign: '+P−A+D', note: '愉悦、低唤醒、有掌控' }),
  [MOOD.WARM]: freeze({ octant: 'Docile/Relaxed', sign: '+P−A±D', note: '愉悦、低唤醒、不设防' }),
  [MOOD.LOW]: freeze({ octant: 'Bored', sign: '−P−A−D', note: '不悦、低唤醒、没掌控' }),
  [MOOD.TENSE]: freeze({ octant: 'Anxious', sign: '−P+A−D', note: '不悦、高唤醒、失控感' }),
  [MOOD.BRIGHT]: freeze({ octant: 'Exuberant', sign: '+P+A+D', note: '愉悦、高唤醒、有掌控' }),
});

/* ── 4. 九维基线：人际环坐标（IPC）为主，Big Five 补非人际维 ────────────────
 *
 * 2026-11-16 用户口径：「让另外四个人格也同样走人际环通道，使个性更细腻鲜明。」
 * 于是五个人格全部改走同一条通道 —— 不再有人手写特例，也不再有人只靠大五线性推导。
 *
 * 为什么是「IPC 为主 + Big Five 补」而不是二选一（McCrae & Costa, 1989）：
 *   人际环的两个轴（agency 支配 / communion 亲和）主要承载**外向与宜人**，
 *   而开放、尽责、神经质并不落在环上。所以：
 *     · 人际相关的六维（温暖 / 亲密 / 精力 / 警惕 / 玩心，以及平静的人际分量）
 *       由 IPC 坐标决定 —— 这是「他在关系里是什么样」；
 *     · 非人际的三维（好奇 ← O、平静与稳定 ← C/N、快变量 ← E/N）
 *       由大五补 —— 这是「他脑子转多快、心里晃不晃」。
 *   硬把开放塞进人际环，等于宣称「好奇也是一种关系姿态」，那不成立。
 *
 * 为什么这对「个性细腻」是必需的（上一版的教训）：
 *   ALMA 的 Big Five → PAD 是线性映射，默认人格是几条轴上的**一个点**。
 *   但「傲娇」是两个方向相反的特质同时在场（外显低亲和 + 内核高好感），
 *   硬塞进去只能二选一：N 调高 → 警觉够但被压成「没精神」；N 调低 → 有精神但警觉没了。
 *   而「上进小战友」的「几乎不注意情绪」和「元气开心果」的「受不了气氛沉下去」，
 *   在 Big Five 里都被压成「高外向 + 高宜人」同一个角落，读数几乎重合。
 *   IPC 把「高支配 + 高亲和」（NO 元气）、「高支配 + 中性亲和」（PA 战友）、
 *   「高支配 + 低亲和」（BC 傲娇）分成三个不同的角 —— 这才是细腻的来源。
 *
 * 依据（Wiggins IAS-R 八角，每个坐标写清落在哪一区、对应哪几个形容词）：
 *   gentle   LM「Warm-Agreeable」偏 JK：warmhearted / sympathetic / gentle / helpful
 *            ＋ unassuming / modest —— 低支配、极高亲和（以降低对方压力为第一目标）
 *   genki    NO「Gregarious-Extraverted」：outgoing / enthusiastic / friendly
 *            —— 高支配、高亲和（用高能量抵消疲惫）
 *   comrade  PA「Assured-Dominant」偏 NO：assertive / persistent / self-confident
 *            —— 中高支配、中高亲和（共同目标、报进度、数步子，合作但不黏）
 *   guide    PA「Assured-Dominant」偏 BC：assertive / persistent，亲和中性偏低
 *            —— 中支配、低亲和（相信讲清楚比陪着有用；不确定就直说不知道）
 *   tsundere BC「Arrogant-Calculating」：competitive / unyielding / stands their ground
 *            —— 高支配、明显低亲和（攻击性只是外壳；内核 dere 落在 LM 侧）
 *
 * 九维的读法逐条写在每行注释里。整体刻意偏正向（常数项不低）：
 * 用户 2026-11-16 明确要求「整体不要太多负面情绪」，基线不该把人往低沉推。
 */
export const IPC = freeze({
  gentle:   freeze({ agen: -0.45, comm:  0.88, octant: 'LM', basis: 'warmhearted / gentle / helpful（低支配 + 极高亲和）' }),
  genki:    freeze({ agen:  0.78, comm:  0.64, octant: 'NO', basis: 'outgoing / enthusiastic / friendly（高支配 + 高亲和）' }),
  comrade:  freeze({ agen:  0.52, comm:  0.72, octant: 'PA', basis: 'assertive / persistent（中高支配 + 中高亲和，合作但不黏）' }),
  guide:    freeze({ agen:  0.45, comm:  0.05, octant: 'PA', basis: 'assertive / self-confident（中支配 + 低亲和，讲清楚比陪着有用）' }),
  tsundere: freeze({ agen:  0.55, comm: -0.42, octant: 'BC', basis: 'competitive / unyielding / stands their ground（高支配 + 低亲和）' }),
});

export function ipcAxesOf(pid) {
  const t = IPC[pid];
  if (!t) return null;
  return freeze({
    ...t,
    /* 人际环上的角度（0° = 亲和 / 正东，逆时针为正）与半径（风格强度）。
       面板要能说清「它在环上的哪个位置」，光给两个小数看不出区别。 */
    angle: Math.round((Math.atan2(t.agen, t.comm) * 180 / Math.PI + 360) % 360),
    radius: Number(Math.sqrt(t.agen * t.agen + t.comm * t.comm).toFixed(3)),
  });
}

/** IPC 坐标 + 非人际大五 → 九维基线。
 *  每个系数旁边的注释就是它存在的理由，改之前先看那行。 */
function baselineFromIPC(pid) {
  const t = big5Of(pid);
  const ax = IPC[pid] || { agen: 0, comm: 0 };
  const pA = Math.max(0, ax.agen);            // 只在「主导」时才起作用的项
  const pC = Math.max(0, ax.comm);            // 只在「亲和」时才起作用的项
  const negC = Math.max(0, -ax.comm);         // 敌意支配：BC 的方括号
  return freeze({
    /* 亲密 = 亲和 + 主动靠近。低亲和的人不是不想靠近，是靠近的方式带着刺，
       所以对 negC 单独给一份补偿（傲娇黏人是因为在意，不是因为亲）。 */
    closeness: clamp(0.52 + 0.22 * ax.comm + 0.08 * pA + 0.06 * t.A + 0.10 * negC, 0.05, 0.95),
    /* 信任 = 亲和 + 情绪稳定 + 尽责。跟支配无关：强势的人也可以很信任对方。 */
    trust: clamp(0.42 + 0.18 * ax.comm + 0.12 * (1 - t.N) + 0.06 * t.C, 0.05, 0.95),
    /* 精力 = 支配 + 外向 + 尽责（IAS-R 的 persistent / assertive 就在这条上）。 */
    energy: clamp(0.46 + 0.17 * pA + 0.10 * t.E + 0.10 * t.C, 0.05, 0.95),
    /* 平静 = 尽责 + 情绪稳定，人际上「低支配的人更不慌」「敌意支配的人最容易炸」。
       刻意不用 PAD 的 arousal：那东西由宜人性驱动，会把温柔守护者算成最不平静的。 */
    calm: clamp(0.30 + 0.36 * t.C + 0.14 * (1 - t.N) - 0.06 * pA - 0.16 * negC, 0.05, 0.95),
    /* 好奇 = 开放（非人际），只在主动型身上再加一点（敢问才敢好奇）。 */
    curiosity: clamp(0.26 + 0.55 * t.O + 0.10 * pA, 0.05, 0.95),
    /* 外显温暖 = 亲和 - 支配 + 宜人。高支配会压低外显温度（BC/PA 都不软），
       这就是「傲娇 warmth 中、closeness 却不低」的来源：外冷内热。 */
    warmth: clamp(0.52 + 0.16 * ax.comm - 0.04 * pA + 0.08 * t.A, 0.05, 0.95),
    /* 玩心 = 支配 + 亲和（NO 最会玩）+ 外向；敌意支配也爱闹，但那是斗嘴式的玩。 */
    playfulness: clamp(0.24 + 0.28 * pA + 0.08 * pC + 0.32 * t.E + 0.20 * negC, 0.05, 0.95),
    /* 警惕 = 神经质 + 敌意支配（含交互项：又强又冷的人最防）。
       这是「傲娇唯一警觉偏高」的来源，也是它和「冷淡疏离」的区别 ——
       后者亲和低但不支配，警惕反而不高。 */
    guard: clamp(0.22 + 0.45 * t.N + 0.20 * negC + 0.55 * pA * negC, 0.10, 0.80),
    /* 稳定 = 尽责 + 主动（答应的事会盯完）+ 情绪稳。 */
    steadiness: clamp(0.34 + 0.26 * t.C + 0.10 * pA + 0.10 * (1 - t.N), 0.05, 0.95),
    /* 快变量：唤醒靠外向与支配，冲动靠支配与外向。傲娇两项都高 —— 它的价值在转折。 */
    arousal: clamp(0.26 + 0.30 * t.E + 0.12 * pA + 0.06 * negC, 0.05, 0.95),
    impulse: clamp(0.30 + 0.26 * pA + 0.24 * t.E + 0.10 * negC, 0.05, 0.95),
  });
}

export function baselineOf(pid) {
  /* 纯工具人格直接复用中性兜底基线，不走任何画像推导。
     为什么不能「全 .5 → 推导出全 .5」：全 .5 的九维在五档打分里会四档并列，
     浮点误差一偏就判成「紧绷」——「没有倾向」被显示成「心里发紧」，正好反了。
     中性基线的 guard 是 .20、calm 是 .60，判出来是「平稳」，这才对。 */
  if (pid === 'off' || !BIG5[pid]) return NEUTRAL_BASE;
  return baselineFromIPC(pid);
}

/* ── 5. 五档锚点：全局锚点朝该人格基线拉 35% ──────────────────────────────
 * 为什么是「混合」而不是「每个人格抄一份」：
 *   · 抄一份就要维护五份数值，改一处漏四处；
 *   · 混合能保证每一档都还带着「全局那一档的性格」（低落仍然低能量、
 *     明亮仍然高能量），只是用这个人的生理刻度去表达。
 * 0.35 的权重是观感选择：再高，低落就会被高能量人格拉到判不出低落；
 * 再低，五个人格又挤回同一个点。测试里对五个人格 × 五档各断言一次
 * 「锚点必定判成它自己」，改这个数值必须同时过那一关。
 */
export const ANCHOR_BLEND = 0.35;

export function anchorsFor(pid) {
  const base = baselineOf(pid);
  const out = {};
  for (const mood of Object.values(MOOD)) {
    const g = MOOD_ANCHOR[mood];
    const a = {};
    for (const d of DIMS) a[d] = clamp(g[d] * (1 - ANCHOR_BLEND) + base[d] * ANCHOR_BLEND, -1, 1);
    for (const f of FAST) a[f] = clamp(g[f] * (1 - ANCHOR_BLEND) + base[f] * ANCHOR_BLEND, 0, 1);
    out[mood] = freeze(a);
  }
  return freeze(out);
}

/** 一个人格的完整心境画像：Big Five → PAD → 八分区 → 九维基线 → 五档锚点。 */
/** 是否存在这个人格的画像。给 affectState.setPersona 做前置校验用 ——
 *  没有它，调用方只能靠「返回的 id 对不对」反推，容易漏。 */
export function hasProfile(pid) {
  return Object.prototype.hasOwnProperty.call(BIG5, String(pid || ''));
}

export function profileOf(pid) {
  const id = BIG5[pid] ? pid : DEFAULT_PERSONA_ID;
  const n = pad(id);
  /* 基准点落在哪个八分区：只看正负，和 ALMA 的判法一致。 */
  const plain = id === 'off';
  const signs = plain ? '0' : (n.pleasure >= 0.5 ? '+P' : '−P')
    + (n.arousal >= 0.5 ? '+A' : '−A')
    + (n.dominance >= 0.5 ? '+D' : '−D');
  const octant = plain ? 'Neutral' : {
    '+P+A+D': 'Exuberant', '+P+A−D': 'Dependent', '+P−A+D': 'Relaxed', '+P−A−D': 'Docile',
    '−P+A+D': 'Hostile', '−P+A−D': 'Anxious', '−P−A+D': 'Disdainful', '−P−A−D': 'Bored',
  }[signs];
  return freeze({
    id,
    big5: big5Of(id),
    pad: n,
    /* 学术字段：按 ALMA 八分区的近似命名。**不要直接拿去当人格标签**，理由见 describePAD。 */
    octant,
    signs,
    tone: describePAD(n),
    /* 人际环坐标：面板要能说清「它在环上的哪个位置、凭什么在那儿」。
       与大五的 PAD 分开给 —— 一个描述「关系里的姿态」，一个描述「情绪底色」。 */
    ipc: ipcAxesOf(id),
    baseline: baselineOf(id),
    baselineText: describeBaseline(baselineOf(id)).text,
    anchors: anchorsFor(id),
    modelCalls: 0, writes: 0, outbound: 0,
  });
}

/** 治理/面板用：五个人格各自的心境基准点，一眼看出差异。
 *  2026-11-16：默认给中文刻度（tone），八分区只作 academic 字段返回。 */
export function overview() {
  return freeze(Object.keys(BIG5).map((id) => {
    const p = profileOf(id);
    return freeze({
      id,
      baseline: p.baselineText,
      padText: p.tone.text,
      pad: freeze({
        pleasure: Number(p.pad.pleasure.toFixed(3)),
        arousal: Number(p.pad.arousal.toFixed(3)),
        dominance: Number(p.pad.dominance.toFixed(3)),
      }),
      academic: freeze({ octant: p.octant, signs: p.signs }),
    });
  }));
}

export default {
  BIG5, IPC, MOOD_PAD, ANCHOR_BLEND, DEFAULT_PERSONA_ID,
  padRaw, pad, describePAD, describeBaseline, baselineOf, anchorsFor, ipcAxesOf,
  hasProfile, profileOf, overview,
};
