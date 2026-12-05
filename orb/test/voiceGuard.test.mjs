/* VG-1 八股骨架终检（voiceGuard）—— 回归
 *
 * 这个模块最容易出的事故不是「漏删套话」，而是**误伤**：
 *   · 把颜文字 / emoji 当噪音清掉（用户明确要求允许颜文字）；
 *   · 因为「太长」去截断（用户明确要求减少强制数据限定）；
 *   · 把实质内容一起删掉（那就不是去味，是毁话）。
 * 所以下面的用例里，一半以上是「不该改的必须一字不改」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  inspectVoice, createVoiceGuard, CODES, SKIP_OVER_CHARS,
  density, quotaFor, FRAMES, BANDS,
} from '../voiceGuard.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('VG-1 客服套话整句删，实质内容一字不动', () => {
  const r = inspectVoice('那行报错在第 3 行，少了个逗号。希望对你有帮助。');
  assert.equal(r.text, '那行报错在第 3 行，少了个逗号。');
  assert.deepEqual([...r.codes], [CODES.SERVICE_CLOSER]);
  assert.equal(r.changed, true);
});

test('VG-2 客服套话：多种说法都拦，且不残留孤零零的标点', () => {
  const forms = [
    '好，我记下了。希望这些能帮到你。',
    '就这样。如果你还有其他问题，随时告诉我。',
    '可以的。还有什么可以帮你的吗？',
    '成了。很高兴为你解答。',
  ];
  for (const f of forms) {
    const r = inspectVoice(f);
    assert.ok(r.changed, '应命中: ' + f);
    assert.ok(!/希望|随时|很高兴|还有什么可以帮你/.test(r.text), '套话未删净: ' + r.text);
    assert.ok(!/^[。，、]/.test(r.text), '开头残留标点: ' + r.text);
    assert.ok(r.text.trim().length > 0, '把内容删空了: ' + f);
  }
});

test('VG-3 总结腔 / 空转前缀只删前缀，后面的话原样保留', () => {
  const a = inspectVoice('总的来说，这事没你想的那么糟。');
  assert.equal(a.text, '这事没你想的那么糟。');
  const b = inspectVoice('值得注意的是，这个接口其实是异步的。');
  assert.equal(b.text, '这个接口其实是异步的。');
  assert.deepEqual([...b.codes], [CODES.EMPTY_OPENER]);
});

test('VG-4 三连骨架只删连接词；不构成三连的「首先」不许动', () => {
  const triad = inspectVoice('首先，先看日志；其次，复现一遍；最后，再改。');
  assert.equal(triad.text, '先看日志；复现一遍；再改。');
  assert.deepEqual([...triad.codes], [CODES.TRIAD_SCAFFOLD]);

  /* 只有「首先」没有「其次/最后」= 正常的次序表达，不是八股。 */
  const single = '首先你得先让它跑起来，别急着优化。';
  assert.equal(inspectVoice(single).text, single);
  assert.equal(inspectVoice(single).changed, false);
});

test('VG-5 自我指称只删句首限定从句，保留「我」；如实回答「我是 AI」不动', () => {
  const a = inspectVoice('作为一个 AI，我觉得这个方案有风险。');
  assert.equal(a.text, '我觉得这个方案有风险。');
  assert.deepEqual([...a.codes], [CODES.SELF_LABEL]);

  /* 用户真问了，这是如实回答，不是出戏开场，绝不能删。 */
  const honest = '我是 AI，所以没有真实感受。';
  const r = inspectVoice(honest);
  assert.equal(r.text, honest);
  assert.equal(r.changed, false);
});

test('VG-6 宏大开头整句删，但只认句首', () => {
  const r = inspectVoice('在当今这个 AI 高速发展的时代，我们都在重新学习怎么说话。说实话我有点烦。');
  assert.equal(r.text, '说实话我有点烦。');
  assert.deepEqual([...r.codes], [CODES.GRAND_OPENER]);

  /* 句中引用（不是在铺陈开场）不动。 */
  const quoted = '他昨天说「在当今这个时代没人读书了」，我差点笑出来。';
  assert.equal(inspectVoice(quoted).text, quoted);
});

/* ---------- 以下全是「不该改」的守卫 ---------- */

test('VG-7 颜文字 / emoji / 波浪号 / 语气词：一个字都不许动', () => {
  const keep = [
    '我有点累了(´・ω・`)… 今天先到这儿吧～',
    '哈哈哈哈哈这也太好笑了吧😂😂 我笑死',
    '好耶！！(๑•̀ㅂ•́)و✧',
    '呜…你怎么这样嘛 QAQ',
    '我知道了啦～(｡•́︿•̀｡)',
    '好哦 (｀・ω・´)',
    '😭😭😭 别说了',
    '嗯嗯嗯，就是这样滴~',
  ];
  for (const s of keep) {
    const r = inspectVoice(s);
    assert.equal(r.text, s, '颜文字/emoji 被改动了: ' + s);
    assert.equal(r.changed, false, '不应命中: ' + s);
  }
});

test('VG-8 真人常用口语不许当八股拦：总之 / 简而言之 / 让我们一起 / 不得不说之外的', () => {
  const keep = [
    '总之你别去了，真没必要。',
    '简而言之，他在生气。',
    '让我们一起加油吧！',
    '说到底，还是沟通的问题。',
    '话说回来，你上次那个 bug 修好了吗？',
  ];
  for (const s of keep) {
    assert.equal(inspectVoice(s).text, s, '误伤口语: ' + s);
  }
});

test('VG-9 删空必须回退原文 —— 宁可留套话，也不能把消息弄没', () => {
  const only = '希望对你有帮助。';
  const r = inspectVoice(only);
  assert.equal(r.text, only, '整条都删光时应回退原文');
  assert.equal(r.changed, false);
  assert.equal(r.revertedEmpty, true);
});

test('VG-10 没有任何长度上限：长文本只要没命中就一字不改', () => {
  /* 刻意造一条比常见回复长得多、但没有任何套话的话。 */
  const long = ('我把那段逻辑拆成三块，先跑通最外面那层，再往里收。').repeat(60);
  const r = inspectVoice(long);
  assert.equal(r.text, long);
  assert.equal(r.changed, false);
  assert.equal(r.lengthCapped, false);
  assert.equal(r.truncated, false);
});

test('VG-11 超长只跳过检查，绝不截断', () => {
  const huge = '希'.repeat(SKIP_OVER_CHARS + 10);
  const r = inspectVoice(huge);
  assert.equal(r.status, 'skipped');
  assert.equal(r.text.length, huge.length, '超长时被截断了');
  assert.equal(r.truncated, false);
  assert.equal(r.changed, false);
});

test('VG-12 幂等：清洗过的文本再洗一次不变', () => {
  const once = inspectVoice('总的来说，先说结论：能跑。希望对你有帮助。');
  const twice = inspectVoice(once.text);
  assert.equal(twice.text, once.text, '二次清洗又改动了文本');
  assert.equal(twice.changed, false);
});

test('VG-13 统计只记类型与次数，不记正文，且不落盘', () => {
  const g = createVoiceGuard();
  g.check('总的来说，这事能办。希望对你有帮助。');
  g.check('我有点累了(´・ω・`)');
  const s = g.snapshot();
  assert.equal(s.inspected, 2);
  assert.equal(s.simplified, 1);
  assert.ok(s.byCode[CODES.SUMMARY_OPENER] >= 1);
  assert.ok(s.byCode[CODES.SERVICE_CLOSER] >= 1);
  assert.equal(s.persistent, false);
  assert.equal(s.writes, 0);
  assert.equal(s.outbound, 0);
  /* 快照里不能出现任何原文字段。 */
  assert.equal(JSON.stringify(s).includes('这事能办'), false, '统计里漏了正文');
});

test('VG-14 源码契约：不打分、不润色、不提供长度参数', () => {
  const src = fs.readFileSync(path.join(ORB, 'voiceGuard.mjs'), 'utf8');
  /* 断言只看代码 —— 注释里为了解释「不许有长度上限」必然会出现这些词，剥掉再查。 */
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  /* 没有 maxLength / maxChars / limitChars 之类的入口 —— 风格检查没资格决定说多少。 */
  assert.doesNotMatch(code, /maxLength|maxChars|maxLen\b|limitChars/i,
    '不许引入长度上限');
  /* 不许出现「评分 / 打分」这类无法确定性判定的东西。 */
  assert.doesNotMatch(code, /\bscore\b|评分|打分/i);

  /* 硬锁：入口函数只收一个参数，物理上无法传入任何长度/选项。 */
  assert.equal(inspectVoice.length, 1, 'inspectVoice 只能接受文本一个参数');
  assert.equal(createVoiceGuard.length, 0, 'createVoiceGuard 不接受配置');

  /* 必须显式声明保留表情、无长度上限。 */
  assert.match(code, /preservesEmoji:\s*true/);
  assert.match(code, /lengthCapped:\s*false/);
  /* 超长只跳过，不截断。 */
  assert.match(code, /status:\s*'skipped'/);
});

test('VG-15 颜文字在「命中了别的规则」时也必须完整保留', () => {
  /* 混合场景：删套话，但同一句里的颜文字不能受牵连。 */
  const r = inspectVoice('总的来说，我觉得可以(๑•̀ㅂ•́)و✧。希望对你有帮助。');
  assert.equal(r.text, '我觉得可以(๑•̀ㅂ•́)و✧。');
  assert.ok(r.text.includes('(๑•̀ㅂ•́)و✧'), '颜文字被连带删掉了');
});

/* ---------- 提示词层：说话方式段 ---------- */

test('VG-16 说话方式段：零数字限定，且明确放开颜文字', async () => {
  const { VOICE_RULES, buildChatSystemPrompt, CHAT_RULES } = await import('../companionPersona.mjs');

  /* ① 零数字限定 —— 用户明确要求「减少强制的数据限定」。
     「第 3 行」这种举例是具体性示范，不算限定，所以只查「N 字 / N 句」形态。 */
  const numericLimits = VOICE_RULES.filter((r) => /[0-9]+\s*(字|句|行以内|条)/.test(r));
  assert.deepEqual(numericLimits, [], '说话方式里出现了字数/句数限定');

  /* ② 必须明确允许颜文字 —— 不写这一条，模型会自己把它们吃掉。 */
  assert.ok(VOICE_RULES.some((r) => r.includes('颜文字') && r.includes('emoji')),
    '缺少「允许颜文字/emoji」这一条');

  /* ③ 必须是正向描述，不是又一批禁令：含「不要」的比例不能过半。 */
  const negCount = VOICE_RULES.filter((r) => /^不要|^不得|^绝不/.test(r)).length;
  assert.ok(negCount < VOICE_RULES.length / 2,
    '说话方式段又变成禁令清单了（' + negCount + '/' + VOICE_RULES.length + '）');

  /* ④ 拼进 system，且排在对话规则之后（recency：怎么说比不许什么更容易被听进去）。 */
  const sys = buildChatSystemPrompt('gentle', 'BASE').system;
  assert.ok(sys.includes('[说话方式'), '说话方式段没拼进 system');
  assert.ok(sys.indexOf('[说话方式') > sys.indexOf('[对话规则'), '说话方式应排在对话规则之后');
  /* ⑤ 安全约束一条都不能少 —— 说话方式只改表达，不削弱规则。 */
  assert.ok(CHAT_RULES.length >= 8, 'CHAT_RULES 被删条了');
  assert.ok(sys.includes('不编造记忆'), '事实约束在拼装中丢失');
});

test('VG-17 双门终检：先「别编造」再「别像机器」，两个对话出口都走', () => {
  const src = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  /* finalGuard 定义一处、被调用两处（非流式 + 流式）。 */
  assert.match(code, /function finalGuard\(/, '缺少 finalGuard');
  /* 2026-11-16：两处出口先把检索标记 strip 掉再终检，标记绝不进终检/用户正文。
     2026-11-22：新增第三参 integrityOpts，正则允许 gItems 后有可选参数。 */
  const calls = code.match(/const guarded = finalGuard\(stripFetchTags\(r\.text\), gItems,/g) || [];
  assert.equal(calls.length, 2, '两个对话出口都要过双门终检，实际 ' + calls.length + ' 处');

  /* 顺序：先事实、后风格。反过来会变成「删了壳再补降级语」，像给客服话术打补丁。 */
  const factAt = code.indexOf('confabulationGuard.check(raw');
  const voiceAt = code.indexOf('voiceGuard.check(');
  assert.ok(factAt > 0 && voiceAt > 0, '双门缺一道');
  assert.ok(voiceAt > factAt, '必须先 confabulationGuard 再 voiceGuard');

  /* 裸调用不许再出现在 finalGuard 之外（否则就绕过了另一道门）。 */
  const bareConfab = code.match(/confabulationGuard\.check\(/g) || [];
  assert.equal(bareConfab.length, 1, 'confabulationGuard.check 只允许在 finalGuard 内出现一次');

  /* 回滚开关必须存在 —— 风格门禁最容易误伤，没有退路不敢上。 */
  assert.match(code, /ORB_VOICE_GUARD/);
});

test('VG-18 finalGuard 必须合并两道门的 codes/count，不能只覆盖 status', () => {
  /* 真实踩过的坑（端到端才抓到）：只把 status 改成 rewritten，codes 却还是
     confabulationGuard 的空数组、count 还是 0 —— 于是「状态说改写了、归因里什么都没有」，
     下游按 codes 统计就永远查不到风格命中。 */
  const src = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');
  /* 2026-11-22：finalGuard 前置了回复完整性（replyIntegrity）一道门，函数体变长，
     1400 字符窗口截不到后面的 codes/count 合并；放宽到 3200 保持原断言语义。 */
  const fn = src.slice(src.indexOf('function finalGuard('), src.indexOf('function finalGuard(') + 3200);
  assert.ok(fn.length > 100, '找不到 finalGuard 函数体');

  /* 两条合并量必须真的算出来，并且在返回对象里被采用（不是让 ...fact 的旧值透出去）。 */
  /* 2026-12-05：台词形态终检要在两道门之后再追加 codes/count，故改为 let；
     合并语义不变，断言跟着关键字走（let 仍由两道门的命中拼成）。 */
  assert.match(fn, /let codes = Object\.freeze\(\[\.\.\.fact\.codes, \.\.\.\(voice/, 'codes 要由两道门的命中拼成');
  assert.match(fn, /let count = \(Number\(fact\.count\) \|\| 0\) \+ \(voice/, 'count 要累加两道门');
  assert.match(fn, /^\s*codes,\s*$/m, '返回对象要用合并后的 codes');
  assert.match(fn, /^\s*count,\s*$/m, '返回对象要用合并后的 count');
});

/* ---------- 密度驱动：真人爱说的句式不再「见一个删一个」 ---------- */

/* 一段 200 字以上的真人语气回复，里面确实带了一次「总的来说」。
   真人就这么说话 —— 所以它必须被放过。 */
const PAD = '这段逻辑我拆成三块，从最外面那层往里收，别一上来就钻细节。';
const LONG_HUMAN = '昨天那事儿我又想了一遍，其实你没必要跟自己较劲。他当时那么说确实难听，'
  + '但他急的是进度，不是冲你来的。你要是实在咽不下这口气，就等他缓过来再提，'
  + '别在气头上硬碰，那样只会把话说死。总的来说问题不在你身上，别一个人扛。'
  + '我上次也是被他当众说了一顿，当天晚上翻来覆去睡不着，结果第二天他压根不记得。'
  + '所以真的，很多让你难受一整天的事，在别人那儿只有三分钟。'
  + '你要是不想理他就先晾两天，等自己情绪过去了再看这事儿，大概率就没那么大了。';

test('VG-19 配额内必须放过：真人语气的长回复里一次「总的来说」不许删', () => {
  assert.ok(LONG_HUMAN.length >= 200, '样本得先够长，否则测的不是配额');
  const r = inspectVoice(LONG_HUMAN);
  assert.equal(r.quota['summary-opener'], 1, '200 字以上应给 1 次配额');
  assert.equal(r.changed, false, '配额内被删了 —— 这是误伤真人话');
  assert.equal(r.text, LONG_HUMAN);
});

test('VG-20 超额才删，且从尾部删 —— 开头那一次要保住', () => {
  const slop = '总的来说，这个方案能跑，但有三处要留意。' + PAD + PAD + PAD
    + '总的来说，先让主流程通起来，性能的事等有数据再说。' + PAD + PAD
    + '总的来说，剩下的下周一再看。';
  assert.ok(slop.length >= 200);
  const r = inspectVoice(slop);
  assert.equal(r.quota['summary-opener'], 1);
  assert.equal(r.count, 2, '三次里应删两次');
  assert.equal((r.text.match(/总的来说/g) || []).length, 1);
  assert.ok(r.text.startsWith('总的来说，这个方案能跑'), '留下的应该是开头那一次');
});

test('VG-21 三连骨架同样按配额：长文里一组可以留', () => {
  const triad = '首先，你得先让它跑起来，别急着优化。' + PAD + PAD
    + '其次，跑起来之后再量一下耗时。' + PAD + PAD
    + '最后，按数据决定改哪里，别凭感觉。' + PAD + PAD;
  assert.ok(triad.length >= 200, '样本长度 ' + triad.length);
  const r = inspectVoice(triad);
  assert.equal(r.changed, false, '一组三连骨架在配额内不该删');
  assert.equal(r.text, triad);

  /* 短文本仍然零容忍 —— 短回复里排「首先/其次/最后」就是八股。 */
  const short = '首先，先看日志；其次，复现一遍；最后，再改。';
  assert.equal(inspectVoice(short).changed, true, '短文本应保持零容忍');
});

test('VG-22 quotaFor：soft 档按真人密度 ×2 留余量，strict 档严格对表', () => {
  /* 短于门槛：一次都不给。 */
  assert.equal(quotaFor(100, 0.5), 0);
  assert.equal(quotaFor(199, 0.5), 0);
  /* 够长之后至少给 1 次（宁松勿严）。 */
  assert.equal(quotaFor(200, 0.5), 1);
  assert.equal(quotaFor(2000, 0.5), 2, '2000 字 × 0.5/千字 × 2 余量 = 2');
  assert.equal(quotaFor(10000, 0.5), 10);
  /* strict 只对表，不留余量 —— 给诊断用。 */
  assert.equal(quotaFor(2000, 0.5, 'strict'), 1);
  assert.equal(quotaFor(1000, 0.5, 'strict'), 0);
  /* 非法输入不许抛，也不许给负数。 */
  assert.equal(quotaFor(0, 0.5), 0);
  assert.equal(quotaFor(NaN, 0.5), 0);
  assert.equal(quotaFor(5000, 0), 0);
});

/* ---------- 诊断层：只报不改 ---------- */

test('VG-23 判据用「到没到 AI 的绝对密度」，不是「几倍于真人」', () => {
  /* 这是本轮最重要的一处校准：越…越 真人 0.16 / AI 0.22，只有 1.4 倍。
     给它和「最…的是」（37 倍）用同一个倍数阈值，等于拿一把尺子量两种东西。 */
  const yue = FRAMES.find((f) => f.id === 'yue');
  const most = FRAMES.find((f) => f.id === 'most-de');
  assert.ok(yue && most, '句式表缺项');
  assert.equal(yue.aiDensity, 0.22, 'yue 的阈值应取 AI 实测密度');
  assert.notEqual(yue.aiDensity, yue.per1k * 5, 'yue 不该退回固定倍数');
  assert.equal(most.aiDensity, 1.86, 'most-de 的阈值应取 AI 实测密度');

  /* 没有公开实测值的句式，才退回「真人 × 5」，并且 ai 字段必须是 null（不许编数据）。 */
  const really = FRAMES.find((f) => f.id === 'really');
  assert.equal(really.ai, null, '没有实测值就该标 null');
  assert.ok(Math.abs(really.aiDensity - really.per1k * 5) < 1e-9,
    '未知项应退回真人 × 5，实际 ' + really.aiDensity);
});

test('VG-24 扎堆检测：AI 腔判 template，真人话不许多判', () => {
  /* 同一段里轮换四种句式 —— 这是 AI 的指纹，真人只有 1.4% 会这样。 */
  const slop = '不是效率的问题，而是优先级的问题——真正要解决的是协作成本。'
    + '最扎人的是，越努力越焦虑。这不是态度问题，而是流程问题——真正卡住的是审批。'
    + '不仅浪费时间，更打击信心；不仅没解决问题，还把人也耗没了。';
  const d = density(slop);
  assert.ok(d.cluster.maxDistinct >= 3, '扎堆种数没算出来：' + d.cluster.maxDistinct);
  assert.equal(d.band, 'template', '判档应为模板腔，实际 ' + d.band);

  /* 真人语气的长篇：不该被判成 heavy / template。 */
  const human = density(LONG_HUMAN);
  assert.ok(['clean', 'slight'].includes(human.band),
    '真人话被判成 ' + human.band + '，扎堆种数 ' + human.cluster.maxDistinct);

  /* 完全没有句式的文本必须是 clean，且不许报任何超标。 */
  const plain = density('我有点累了(´・ω・`) 今天先到这儿吧～');
  assert.equal(plain.band, 'clean');
  assert.deepEqual([...plain.over], []);
});

test('VG-25 微标记：留白词与加强词欠用能被识别（这一条「删」补不回来）', () => {
  /* 句句下断言、全程同一个音量 —— 典型的 AI 语气。 */
  const flat = '这个方案可行。问题在第三步。改掉之后就能跑。整体风险可控。';
  const d = density(flat);
  assert.ok(d.marks.thin.includes('hedge'), '留白词欠用没识别出来');
  assert.ok(d.marks.thin.includes('intensify'), '加强词欠用没识别出来');

  /* 真人语气：有留白、有夸张、有把对方拉进来的「也」。 */
  const alive = '我觉得这方案应该能跑，就是第三步有点别扭。'
    + '我上次也踩过这个坑，改完简直顺得不行，可能是我运气好吧。';
  const d2 = density(alive);
  assert.ok(!d2.marks.thin.includes('hedge'), '正常用了留白词却被判欠用');
  assert.ok(d2.marks.thin.includes('intensify') === false, '正常用了加强词却被判欠用');
});

test('VG-26 判档文案与盲区声明必须存在（防止后来者把它当成全能检查器）', () => {
  assert.deepEqual(Object.keys(BANDS).sort(), ['clean', 'heavy', 'slight', 'template']);
  for (const k of Object.keys(BANDS)) {
    assert.ok(BANDS[k].label && BANDS[k].tone, '判档 ' + k + ' 缺文案');
  }
  const d = density('随便一句话。');
  assert.ok(typeof d.blind === 'string' && d.blind.includes('看不见'),
    '必须明确写出这层看不见什么');
  assert.equal(d.changingText, false, '诊断层不许改文本');
});

test('VG-27 density 一个字都不改，且不因病历开药', () => {
  /* 拿一段满是句式的文本，确认诊断前后原文完全一致（诊断是纯函数，不返回新文本）。 */
  const slop = '不是 A 而是 B——真正的问题在这里。最要命的是越拖越难。';
  const before = String(slop);
  const d = density(slop);
  assert.equal(slop, before, 'density 改动了入参（不可能，但锁死）');
  assert.ok(d.over.length + d.warm.length >= 0);
  assert.equal(d.scope, 'density-report-only');
  /* 诊断层不许有「建议怎么改」这类字段 —— 那需要语义判断，不是确定性规则能做的。 */
  const keys = Object.keys(d);
  assert.ok(!keys.includes('suggestion') && !keys.includes('rewrite'),
    '诊断层混进了改写建议');
});

test('VG-28 性能契约：这一层必须是纯同步正则，不许有任何 IO / 异步 / 随机', () => {
  const src = fs.readFileSync(path.join(ORB, 'voiceGuard.mjs'), 'utf8');
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  /* 它挂在对话主链的收尾处。任何一个 await / IO / 模型调用都会变成每次对话的固定成本。 */
  assert.doesNotMatch(code, /\bawait\b|\basync\b/, '不许有异步');
  assert.doesNotMatch(code, /\bfetch\s*\(|readFileSync|writeFileSync|node:fs|require\s*\(/,
    '不许有任何 IO');
  assert.doesNotMatch(code, /Math\.random|Date\.now|performance\.now/,
    '不许有随机或时钟依赖 —— 同样的输入必须给同样的输出');
  /* 与需求完全一致：句子数不变、只删不写新的。 */
  assert.equal(typeof inspectVoice('x'), 'object');
});
