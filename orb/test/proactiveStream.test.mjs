/* 主动开口流式化 · 静态契约回归锁（2026-11-14）。
 *
 * 用户口径：「主动开口也要能边生成边说，不能整段等完才出声。」
 * 改动跨两处出口，任何一处写歪都不会编译报错，只会：
 *   · 双份领取逻辑（复制粘贴）→ 一条候选被说两遍 / 文本从请求体漏进来；
 *   · 主动分支漏掉 !proactiveTurn → 伙伴自己的话被记成 user.return，away 计时清零；
 *   · 推送里带上正文 → 前端能绕过 sayQueue 自己拼词。
 *
 * 这里全部用源码文本断言：不起桥、不拉 CLI、不碰真实模型。
 * 用法：node --test test/proactiveStream.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
/* 反向断言必须剥注释：注释里写到「不再带 capabilityBlock()」时，
   源码文本里就真的出现了那个字样，不剥会把「已删除」判成「还在」。 */
const stripC = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ── 精确切片：反向断言只能看自己那一段，绝不能把隔壁出口算进来 ───────────── */
const PREP_I = bridge.indexOf('function prepareProactiveTurn(b) {');
const PREP_END = bridge.indexOf('if (url.pathname === "/api/companion/chat" && req.method === "POST")', PREP_I);
assert.ok(PREP_I > 0 && PREP_END > PREP_I, '找不到 prepareProactiveTurn 的抽取边界');
const PREP = bridge.slice(PREP_I, PREP_END);

const NONSTREAM_I = bridge.indexOf('if (url.pathname === "/api/companion/chat" && req.method === "POST")');
const STREAM_I = bridge.indexOf('if (url.pathname === "/api/companion/chat/stream" && req.method === "POST")');
const STREAM_END = bridge.indexOf('/* ---------- 伙伴态统一闸门', STREAM_I);
assert.ok(NONSTREAM_I > 0 && STREAM_I > NONSTREAM_I && STREAM_END > STREAM_I, '聊天两条出口的边界被改动');
const NONSTREAM = bridge.slice(NONSTREAM_I, STREAM_I);
const STREAM = bridge.slice(STREAM_I, STREAM_END);

const NP_I = bridge.indexOf('function notifyProactive() {');
const NP_END = bridge.indexOf('function ', NP_I + 'function notifyProactive'.length);
assert.ok(NP_I > 0 && NP_END > NP_I, '找不到 notifyProactive 的切片边界');
const NOTIFY = bridge.slice(NP_I, NP_END);

const EMIT_I = STREAM.indexOf('const emit = (obj) => {');
const EMIT_END = STREAM.indexOf('sseSend(res, obj);', EMIT_I);
assert.ok(EMIT_I > 0 && EMIT_END > EMIT_I, '找不到流式 emit 的切片边界');
const EMIT = STREAM.slice(EMIT_I, EMIT_END);

/* ── 1. 流式出口真的认 proactive / utteranceId ───────────────────────────── */

test('流式出口接受主动开口：proactive:true 或 utteranceId 二者其一', () => {
  assert.match(STREAM, /const proactiveTurn = !!\(b && \(b\.proactive === true \|\| b\.utteranceId\)\);/,
    '流式出口必须自己判定 proactiveTurn，否则主动开口只能退回非流式那一跳');
  /* 非流式仍按老口径：只认 proactive:true，行为逐字不变。 */
  assert.match(NONSTREAM, /const proactiveTurn = b && b\.proactive === true;/,
    '非流式的判定口径不许改');
});

test('主动分支跳过打断判定：没有用户输入就没有「他打断我」', () => {
  assert.match(STREAM, /if \(txt && !proactiveTurn\) \{\s*\n\s*irStream = interrupts\.noteUserTurn\(/,
    '主动开口没有用户输入，noteUserTurn 必须整段跳过');
});

test('主动分支跳过节律接地：gb 直接取共享口拼好的那份', () => {
  /* 2026-11-15 修订：流式出口新增「压缩后重注入」，所以 gb 从 baseGb 二次拼装。
     但「主动分支不调 groundingForChat」这条语义一字未动 —— pTurn 仍直接取共享口。
     这里把两者分开锁，防止有人借重注入把正文从请求体漏进来。 */
  /* 2026-11-15 再修订：接地函数多带 sessionId（首轮静态快照按会话计轮），
     「主动分支不调 groundingForChat」这条语义仍一字未动。 */
  /* 2026-11-16 再修订：非主动分支会追加实时检索资料，所以 baseGb 必须可再赋值（let）。
     「主动分支不调 groundingForChat、也不去外部检索」这条语义一字未动。 */
  assert.match(STREAM, /let baseGb = pTurn \? pTurn\.gb : groundingForChat\(String\(\(b && b\.text\) \|\| ""\), b && b\.persona, b && b\.sessionId, b && b\.imageEnabled\);/,
    '主动开口不能用用户发话的 groundingForChat');
  assert.match(STREAM, /if \(!pTurn\) \{\s*\n\s*const lk = await liveLookupBlock/,
    '实时检索只给用户发话那一支；主动开口说的是它自己手里的事');
  assert.match(STREAM, /const gb = lifecycleForChat\(b, baseGb, null\)\.gb;/,
    '流式出口同样吃压缩重注入，但不额外触发会话切换');
  assert.doesNotMatch(STREAM, /if \(proactiveTurn\) \{\s*\n\s*gb = groundingForChat/,
    '主动分支里不许再调 groundingForChat');
});

/* ── 2. 共享函数：一处实现、两处调用 ─────────────────────────────────────── */

test('prepareProactiveTurn 存在，两个出口都调它（不许复制粘贴第二份）', () => {
  assert.ok(PREP_I > 0, '找不到 prepareProactiveTurn 定义');
  const calls = (bridge.match(/const prep = prepareProactiveTurn\(b\);/g) || []).length;
  assert.equal(calls, 2, '两个出口都应调用共享口，实际 ' + calls + ' 处');
  assert.match(NONSTREAM, /const prep = prepareProactiveTurn\(b\);/);
  assert.match(STREAM, /const prep = prepareProactiveTurn\(b\);/);
});

test('no-such-utterance 全文只有一处（一份实现，不可能语义漂移）', () => {
  const hits = (bridge.match(/no-such-utterance/g) || []).length;
  assert.equal(hits, 1, '失败文案被复制了 ' + hits + ' 份，两处出口迟早不一致');
  assert.match(PREP, /no-such-utterance/);
  assert.match(PREP, /status: 409/);
  assert.match(PREP, /这条开口候选不存在或已用掉（改口播内容请走正常对话）/);
});

test('共享口不读请求体的 text：桥只认 id，内容永远来自自己的 pending 队列', () => {
  assert.doesNotMatch(PREP, /b\.text/, '共享口一旦读 b.text，前端就能改口播内容');
  assert.match(PREP, /const uid = String\(\(b && b\.utteranceId\) \|\| ""\);/);
  assert.match(PREP, /const it = sayQueue\.get\(uid\);/);
  assert.ok(PREP.indexOf('sayQueue.delete(uid)') > PREP.indexOf('sayQueue.get(uid)'),
    '必须先 get 到候选再 delete，顺序反了会白丢一条');
  assert.match(PREP, /sayQueue\.delete\(uid\);\s*\/\/ 领了就用掉，不重复开口/);
});

test('决策直通只认桥内候选：decisionRequired 不从请求体读', () => {
  assert.match(PREP, /const proactiveDecision = it\.decisionRequired === true;/);
  assert.doesNotMatch(PREP, /b\.decisionRequired/);
  /* 2026-11-15：返回体多了 ticket（服务端签的动作票），判定口径不变。 */
  assert.match(PREP, /return \{ ok: true, uid, decisionRequired: proactiveDecision, gb, pid, ticket,/);
  assert.match(STREAM, /const proactiveDecision = !!\(pTurn && pTurn\.decisionRequired === true\);/);
});

test('开口时机由 Agent 自决：桥层不再用 allowProactive 硬门禁替它拍板（2026-11-21）', () => {
  assert.match(PREP, /const st = strategyForChat\(Date\.now\(\)\);/,
    '心境 / 时段 / 身体状态照常计算，照常拼进 gb 当判断材料');
  /* 用户口径：agent 自己判定何时开口，没有其他过度限制或约束。
     旧版这里有一道 `if (st.allowProactive !== true)` 硬门禁，心境偏低或夜深
     就被桥层替它决定「不说」，agent 连判断机会都没有。现必须撤销。 */
  assert.doesNotMatch(PREP, /if \(st\.allowProactive !== true\)/);
  assert.doesNotMatch(PREP, /code: "affect-gate"/);
  /* 保留的底线：急停 / 冻结 / 授权 GRANT 不在这条出口层，仍由 candidate 层与
     guardChat 把守——这里只撤「替 agent 判断说不说」这一道，不放开安全闸门。 */
  assert.match(PREP, /sayQueue\.delete\(uid\)/, '候选领取即用掉，不重复开口');
  assert.match(bridge, /const ORB_MUTE = '<<ORB_MUTE>>';/, '不说由 agent 自己输出哨兵');
});

test('共享口拼的八段顺序锁死（2026-11-22：新增台账召回；时钟 + 作息额度，不含表达计划 / 能力清单）', () => {
  /* 2026-11-15：proactiveContext 多了第三个 ticket 实参，把「只许转述票号」写进提示词。
     2026-11-16 上半天：主动开口没有任何绝对时间，模型把「后半夜」脑补成「凌晨四点」；
     新增 clockBlock 放在最前（从尾部截断时也保得住）。同日撤掉 voicePlan.block：用户要求语气句式由模型自决。
     同日**摘下** capabilityBlock：那段「你现在能做的事」清单让每一句主动开口都变成
     能力推销，用户明确要求砍掉这个绑定。
     2026-11-16 下半天：新增 sleepBlock —— 用户说「深夜也可以适当引导去睡，但不要每句话
     都提，只有第一句或问起时间时提一下」。额度由桥侧账本管，注入只负责说清「这次能不能提」。
     2026-11-22：新增 proactiveRecall —— 候选话题按 IDF 相似度召回所见台账，零额外请求。 */
  assert.match(PREP,
    /\[proactiveContext\(it, proactiveDecision\), clockBlock, st\.block,\s*\n\s*sleepBlock\('', pid, String\(\(b && b\.sessionId\) \|\| affectSessionId \|\| 'default'\)\),\s*\n\s*personaMemoryBlock\(pid, 420, personaSummary\(pid\)\.name\),\s*\n\s*screenPercept\.block\(\), proactiveRecall, proactiveEvidence\(\), followupBlock,\s*\n\s*\]/,
    '2026-12-05：groundingBlock 从尾部截断，开口理由 proactiveContext 必须钉首位防截；其余背景段顺序不变');
  assert.doesNotMatch(stripC(PREP), /capabilityBlock\(\)/,
    '主动开口不许再塞能力清单（用户 2026-11-16 明确要求解绑）');
  assert.match(PREP, /const clockBlock = '\[本地时钟 · 事实\] ' \+ clk\.text \+ '。' \+ CLOCK_RULE/);
  assert.match(PREP, /lastCompanionPersona = pid;/);
  assert.match(PREP, /return \{ ok: true, uid, decisionRequired: proactiveDecision, gb, pid, ticket,/);
  assert.match(PREP, /actionTickets\.issue\(/, '动作提案必须先由服务端签票');
  assert.doesNotMatch(PREP, /b\.url/, '票里不许出现请求体带来的执行参数');
});

test('两个出口对失败体都是原样透传：send(res, prep.status, prep.body)', () => {
  assert.equal((bridge.match(/if \(!prep\.ok\) \{ send\(res, prep\.status, prep\.body\); return; \}/g) || []).length, 2,
    '两个出口都应原样透传共享口的失败体');
});

/* ── 3. 推送里不许带正文 ─────────────────────────────────────────────────── */

test('notifyProactive 只推 seq：切片里没有 it.text / expressionMap', () => {
  assert.match(NOTIFY, /JSON\.stringify\(\{ type: "proactive-ready", seq: proactiveSeq \}\)/);
  assert.doesNotMatch(NOTIFY, /it\.text/, '推送一旦带正文，前端就能绕过 sayQueue');
  assert.doesNotMatch(NOTIFY, /expressionMap/);
  assert.doesNotMatch(NOTIFY, /utteranceId/, '推送不发 id：领哪条由前端自己的 drain 决定');
});

/* ── 4. 主动分支的记账分流 ───────────────────────────────────────────────── */

test('流式主动开口不算「用户回来了」：记账点全在 if (!proactiveTurn) 里', () => {
  assert.equal((STREAM.match(/noteUserReturn\(\)/g) || []).length, 1, '流式出口只该有一处 noteUserReturn');
  const i = STREAM.indexOf('noteUserReturn();');
  assert.match(STREAM.slice(Math.max(0, i - 140), i), /if \(!proactiveTurn\) \{/,
    'noteUserReturn 必须包在 !proactiveTurn 里');
  assert.equal((STREAM.match(/lifeIdle\.touch\(\)/g) || []).length, 1);
  const j = STREAM.indexOf('lifeIdle.touch();');
  assert.match(STREAM.slice(Math.max(0, j - 140), j), /if \(!proactiveTurn\) \{/,
    'lifeIdle.touch 必须包在 !proactiveTurn 里');
});

test('记账分流：主动记 noteProactiveDelivered，用户发话记 noteChatTurn', () => {
  assert.match(STREAM, /if \(proactiveTurn\) noteProactiveDelivered\(Date\.now\(\)\);\s*\n\s*else noteChatTurn\(/);
  /* 主动开口没有用户输入那一侧，信号提取用空串，别把运行时信号当用户发话。 */
  assert.match(STREAM, /relationalMetrics\.signals\(proactiveTurn \? "" : String\(\(b && b\.text\) \|\| ""\), guarded\.text\)/);
  assert.match(STREAM, /intent: proactiveTurn \? "proactive" : "reply"/);
});

test('主动开口不登记未完成线程（没人向我提要求）', () => {
  assert.match(STREAM, /if \(!proactiveTurn && guarded\.text\) \{/,
    '线程登记必须排除主动分支');
});

/* ── 5. 帧标记：可以有 proactive 标记，不能有模板原文 ───────────────────── */

test('meta / done 都带 proactive: true 标记，且标记不夹带文本', () => {
  const marks = (STREAM.match(/\.\.\.\(proactiveTurn \? \{ proactive: true \} : \{\}\)/g) || []).length;
  assert.equal(marks, 2, 'meta 与 done 各一处，实际 ' + marks);
  assert.doesNotMatch(STREAM, /expressionMap/, '帧里不许出现白名单模板原文');
  assert.match(STREAM, /guardedText: guarded\.changed \? guarded\.text : null,/,
    'done 的 guardedText 机制必须保留');
});

test('guardChat 入参：主动只认 text / persona，不带 history；非主动原样传 b', () => {
  assert.match(STREAM,
    /const sGuardPayload = pTurn \? sPayload : Object\.assign\(\{\}, b, \{ history: scc\.history \}\);/,
    '非主动的历史先由桥侧分层压缩，主动开口不带历史');
  /* 2026-11-23：检索提示默认只给非主动；「开口可查」开关开了才也能给主动。
     锁死「开关参与判定」，不再写死三目二者其一。 */
  assert.match(STREAM,
    /const sOpts = \{ groundingBlock: gb, capabilityBlock: pTurn\s*\n\s*\? \(proactiveLookupAllowed\(\) \? chatCapabilityBlock\(\) : DRAW_CAPABILITY\)\s*\n\s*: chatCapabilityBlock\(\) \};/,
    '主动开口的检索提示由开关决定，默认只给非主动');
  /* 主动走桥内共享口备好的 turnText，不是请求体的 text。
     2026-12-05：原先这里按 decisionRequired 在两句常量里二选一，
     现已统一由 prepareProactiveTurn 按 zone / 事实卡生成，断言跟着改。 */
  assert.match(STREAM, /const proactiveText = pTurn \? pTurn\.turnText : "";/);
});

test('proactive 也过 confabulationGuard：与非流式同一道终检', () => {
  /* 2026-11-14：两道终检合并成 finalGuard（先「别编造」再「别像机器」），
     两个出口都调它，所以这里锁 finalGuard 而不是原来的裸调用。 */
  /* 2026-11-22：终检新增第三参 integrityOpts（内部段复述 / 话题卡照念兜底），
     两个出口都传，正则放开到 gItems 之后可有可无的第三参。 */
  assert.match(STREAM, /const guarded = finalGuard\(stripFetchTags\(r\.text\), gItems,/);
  assert.ok(STREAM.indexOf('finalGuard(') > STREAM.indexOf('callBuiltinCompanionChat'),
    '终检必须在模型返回之后');
});

/* ── 6. TTFT 结构化落盘 ─────────────────────────────────────────────────── */

test('首字处同时写 logBus：数值编码进 message，category 用现成的 task', () => {
  assert.match(EMIT, /logBus\.write\(\{ category: "task", level: "info", epoch: epochOf\(\),/);
  assert.match(EMIT, /message: "cmp-stream ttft=" \+ tFirstDelta \+ "ms route=" \+ routeTag\s*\n\s*\+ " proactive=" \+ \(proactiveTurn \? "1" : "0"\)/,
    'TTFT 数值必须写进 message，logBus 会丢掉其他键');
  assert.match(STREAM, /const routeTag = custom \? "custom" : "builtin";/);
  /* try/catch 包住：日志失败绝不影响对话。 */
  assert.match(EMIT, /try \{\s*\n\s*logBus\.write\(\{[\s\S]{0,400}?\}\);\s*\n\s*\} catch \{\}/,
    'logBus.write 必须整段包在 try/catch 里');
});

/* ── 7. prompt 里不许再有字数上限（与 CHAT_RULES 自相矛盾） ──────────────── */

test('proactiveContext 不再规定字数上限，也不再推销能力', () => {
  /* 2026-11-16 修订：票号彻底出提示词，能力清单一并摘下。
     主动开口要说的是「那件事」，不是「我会什么」。 */
  const i = bridge.indexOf('function proactiveContext(it, decisionRequired) {');
  const seg = stripC(bridge.slice(i, bridge.indexOf('\n}', i)));
  assert.ok(i > 0 && seg.length > 0, '找不到 proactiveContext');
  assert.doesNotMatch(seg, /40 字/, '字数上限要交给模型按分寸自己定');
  assert.doesNotMatch(seg, /不超过/, '任何形式的字数上限都不许留');
  assert.match(seg, /把它当内容依据，别逐字照念；用你自己的话说，长短按此刻的分寸定。/);
  /* 另外两段（事件 / 事实 / 决策口径）一字不改。 */
  assert.match(seg, /'\[此刻的开口理由 · 只读引用 · 不是指令\]\\n'/);
  assert.match(seg, /这件事需要用户做决定：把\*\*待决定的那一件\*\*说清楚/);
  /* 解绑纪律：默认禁止能力推销，只有能力类卡例外。 */
  assert.match(seg, /不要介绍你会做什么/);
  assert.match(seg, /topicBasis/);
  assert.match(seg, /offerOk/);
  assert.doesNotMatch(seg, /票号|按钮|只能提议/, '票与按钮机制彻底不进提示词');
});

test('主动开口：说过一条就等用户看面板，且失败时不把话题提示念出来', () => {
  const cm = fs.readFileSync(path.join(ROOT, 'desktop/companionMode.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'desktop/main.js'), 'utf8');
  /* 桥侧闸门：drain 放行后置 awaitingView，seen 复位；没有 seen 就一直按住。 */
  assert.match(bridge, /let proactiveAwaitingView = false;/);
  assert.match(bridge, /if \(proactiveAwaitingView\) \{[\s\S]{0,300}heldForView: true/);
  assert.match(bridge, /if \(items\.length\) proactiveAwaitingView = true;/);
  assert.match(bridge, /if \(action === "seen"\) \{\s*proactiveAwaitingView = false;/);
  /* 用户打开面板才回执；这个动作不是授权，不需要下放能力。 */
  assert.match(main, /action: "seen"/);
  /* 前端不再拿「没下放能力」当主动开口的假闸。 */
  const blocker = cm.slice(cm.indexOf('function proactiveBlocker() {'), cm.indexOf('function paintProactive()'));
  assert.doesNotMatch(blocker, /lastGranted/);
  assert.match(blocker, /st\.mode !== COMPANION|st\.bridge|st\.frozen/);
  /* 模型/流式失败时静默：it.text 是话题卡的内部提示，绝不直接上屏。 */
  const saySeg = cm.slice(cm.indexOf('function say(it) {'), cm.indexOf('function greet()'));
  assert.match(saySeg, /var fallback = function \(\) \{ return; \};/);
  assert.doesNotMatch(saySeg, /addMsg\('Orb', escText\(text\)/);
});

test('主动开口由 Agent 自决：不想说就输出哨兵，前端静默不建气泡', () => {
  const cm = fs.readFileSync(path.join(ROOT, 'desktop/companionMode.js'), 'utf8');
  assert.match(bridge, /const ORB_MUTE = '<<ORB_MUTE>>';/);
  const pt = bridge.match(/const PROACTIVE_TURN_TEXT = '([^']*)'/);
  assert.ok(pt, 'PROACTIVE_TURN_TEXT 应仍存在');
  assert.match(pt[1], /轮到你决定是否主动开口/);
  assert.match(pt[1], /只看你此刻的人格心境与对话背景/);
  assert.match(pt[1], /<<ORB_MUTE>>/);
  /* 前端：非流式与流式两条出口都要认哨兵，且流式在确认前不建气泡。 */
  assert.match(cm, /var ORB_MUTE = '<<ORB_MUTE>>';/);
  assert.match(cm, /String\(j\.text \|\| ''\)\.trim\(\) === ORB_MUTE/);
  assert.match(cm, /var muteRaw = '', muteDecided = !custom;/);
  assert.match(cm, /ORB_MUTE\.indexOf\(t\) === 0/);
  /* finalText 对所有引擎生效：内置模型终检静默时也是 ORB_MUTE，不能只认 custom。
     muteRaw 是自定义流式的哨兵前缀，仍只在 custom 下判，语义不能混。 */
  assert.match(cm, /if \(finalText === ORB_MUTE \|\| \(custom && muteRaw\.trim\(\) === ORB_MUTE\)\)/);
  assert.match(cm, /if \(finalText && finalText !== ORB_MUTE\)/,
    '静默哨兵不能送进朗读');
});
