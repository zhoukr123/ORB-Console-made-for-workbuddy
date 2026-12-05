/* 伙伴对话「立刻有反应」· 静态契约回归锁（2026-11-14）
 *
 * 真机上的三段空白，用户都读成「没反应」：
 *   ① 按下回车 → 第一个 delta：1~3 秒纯空白；
 *   ② 发送前等屏幕证据：证据旧了就最多等 300/600ms（常态，不是例外）；
 *   ③ 打字 → 回车：5~20 秒，正好能摊掉 CLI 冷启动，但只在进伙伴态时预热了一次。
 *
 * 这三条都不会编译报错、也不会让任何单元测试变红，只会让人以为软件卡住了。
 * 所以这里用源码文本断言钉死：不起 Electron、不起桥、不碰 DOM，
 * 纯 fs.readFileSync + assert.match / doesNotMatch（风格对齐 camPreview.test.mjs）。
 *
 * 用法：node --test test/companionInstantFeedback.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CM = read('desktop/companionMode.js');
const CSS = read('desktop/panel.css');

function slice(src, from, to) {
  const i = src.indexOf(from);
  assert.ok(i >= 0, '找不到起点：' + from);
  const j = to ? src.indexOf(to, i + from.length) : src.length;
  assert.ok(j > i, '找不到终点：' + to);
  return src.slice(i, j);
}

const SHOW = slice(CM, 'function showPendingBubble() {', 'function dropPendingBubble() {');
const DROP = slice(CM, 'function dropPendingBubble() {', '/* ---------- 流式消息装配');
const PUSH = slice(CM, 'function livePush(d) {', 'function liveReplace(d) {');
const FINISH = slice(CM, 'function liveFinish() {', 'function applyPersona(r) {');
const STREAM = slice(CM, 'function streamChat(payload, onFail) {', '/* ---------- 屏幕证据');
const SAY = slice(CM, 'function say(it) {', '/* 伙伴形态的主动表达');
const CHAT = slice(CM, 'function companionChat(text) {', '/* ---------- 实时听');
const BEGIN = slice(CM, 'function beginChat(text, history, persona, skipUser, display) {', 'function maybeLocationSlot(');
const CAD = slice(CM, 'function evidenceCadenceWanted() {', '/* send() 会同步调用');
const LOOPS = slice(CM, 'function applyWatchLoops() {', '/* ---------- 伙伴形态 · 情绪与状态');
const PRE = slice(CM, 'var PREWARM_GAP_MS = 30000;', 'function bind(id, fn)');

/* ── 1. 首字前的占位气泡 ─────────────────────────────────────────────── */

test('IF-1 占位气泡：createElement 建、无文本、不进历史、不碰忙碌计数', () => {
  assert.match(SHOW, /document\.createElement\('div'\)/, '必须直接建 DOM 节点');
  assert.match(SHOW, /className = 'msg orb stream-pending'/, 'class 必须是 msg orb stream-pending');
  assert.match(SHOW, /span\.className = 'typing'/, '复用已有 .typing 三点，不新增动画');
  assert.equal((SHOW.match(/createElement\('i'\)/g) || []).length, 3, '三个点，和 .typing i 一一对应');

  /* 非 silent 的 addMsg 会 push 进 cur.messages —— 占位绝不能进历史。 */
  assert.doesNotMatch(SHOW, /addMsg/, '占位不许走 addMsg（会写历史）');
  /* setRunning 是助理态忙碌计数，会改 syncBusy() 与发送键状态。 */
  assert.doesNotMatch(SHOW, /setRunning/, '占位不许调 setRunning');
  /* 不挂 __msg / dataset.silentResult：render() 重建历史时不该复活它。 */
  assert.doesNotMatch(SHOW, /__msg/, '占位不许挂 __msg');
  assert.doesNotMatch(SHOW, /dataset/, '占位不许写 dataset');
  assert.doesNotMatch(SHOW, /silentResult/);
});

test('IF-2 占位函数幂等：已在场就返回、不在场就什么都不做，且都包了 try/catch', () => {
  assert.match(SHOW, /if \(pendingNode && pendingNode\.parentNode\) return;/, 'show 必须「已存在就返回」');
  assert.match(SHOW, /try \{[\s\S]*\} catch \(e\) \{\}/, 'show 必须整段兜住，不能因为 DOM 异常打断发送');
  assert.match(DROP, /if \(!pendingNode\) return;/, 'drop 必须「不在场就返回」');
  assert.match(DROP, /removeChild/, 'drop 要真的摘掉节点');
  assert.match(DROP, /finally \{ pendingNode = null; \}/, '无论摘没摘掉，句柄都要清空');
});

test('IF-3 减动效兜底在 JS 侧：matchMedia / html.no-motion 走静态点', () => {
  assert.match(CM, /function pendingReduceMotion\(\)/);
  assert.match(CM, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/);
  assert.match(CM, /classList\.contains\('no-motion'\)/);
  assert.match(SHOW, /if \(pendingReduceMotion\(\)\) \{[\s\S]{0,80}textContent = '···'/, '减动效时换成静态三点');
  /* 约束：不允许为这个气泡新增 CSS / 关键帧。 */
  assert.doesNotMatch(CSS, /stream-pending/, 'panel.css 不许新增 stream-pending 规则');
});

/* ── 2. 占位的撤点：一个出口都不许漏 ────────────────────────────────── */

test('IF-4 livePush：建真气泡之前先撤占位（顺序不能反）', () => {
  /* 窗口从 120 放宽到 400：if(!live) 里现在还多了一道「纯空白分片不建气泡」的守卫
     （修「每句话前面多一行空行」），顺序契约本身没变 —— 仍是先撤占位、再 addMsg。 */
  assert.match(PUSH, /if \(!live\) \{[\s\S]{0,400}dropPendingBubble\(\);/, 'if (!live) 分支里先撤占位');
  assert.ok(PUSH.indexOf('dropPendingBubble();') < PUSH.indexOf("window.addMsg('Orb'"),
    '撤占位必须早于 addMsg，否则会短暂并存两条');
});

test('IF-5 liveFinish：开头就撤占位（所有失败 / 成功路径都汇到这里）', () => {
  assert.match(FINISH, /function liveFinish\(\) \{[\s\S]{0,400}dropPendingBubble\(\);/, 'liveFinish 必须撤占位');
  assert.ok(FINISH.indexOf('dropPendingBubble();') < FINISH.indexOf('var node = live'),
    '撤占位要在收尾逻辑最前面');
});

test('IF-6 全部出口都经过撤点：livePush / liveFinish / meta / fallback / handleJson / error / legacyChat', () => {
  /* meta 帧到达时若占位不在就补建（弱网兜底），已存在则幂等返回；主动开口不补。 */
  /* 2026-11-15 修订：meta 帧多行化，新增「服务端票号」下发（动作卡双通道授权）。
     占位补建的三条语义不变：applyPersona 先跑、幂等由 showPendingBubble 自己保证、
     主动开口不补。这里改成多行匹配，并另锁票号处理，防止有人借改动删掉撤点。 */
  assert.match(CM, /if \(m\.type === 'meta'\) \{[\s\S]{0,240}?applyPersona\(m\);[\s\S]{0,240}?if \(!custom\) showPendingBubble\(\);/);
  assert.match(CM, /if \(m\.ticket\) setActiveTicket\(m\.ticket\);/, 'meta 帧要把服务端票交给面板');
  /* legacyChat 的四个出口（失败 / 成功 / promise 异常 / 外层 try 异常）全部走 liveFinish。 */
  const LEGACY = slice(CM, 'function legacyChat(payload) {', '/* onFail：可选');
  assert.equal((LEGACY.match(/liveFinish\(\)/g) || []).length, 4, 'legacyChat 四个出口都要收尾');
  /* handleJson 失败分支也必须收尾（否则占位会一直转）。 */
  assert.match(STREAM, /if \(!j \|\| j\.ok !== true\) \{[\s\S]{0,160}liveFinish\(\);/, 'JSON 失败也要收尾');
  /* 流式 fallback 有 live 就保留已收到的内容并收尾，没有才回退。 */
  assert.match(STREAM, /if \(live\) \{ note\('连接中断，已保留已收到的内容'\); liveFinish\(\); return; \}/);
});

test('IF-7 companionChat：只在「确实要发请求」的分支建占位', () => {
  /* 2026-11-16：发送路径拆成 beginChat（城市槽位补答也要复用它），
     占位仍然只建在真正发请求的入口，早退分支一个都不许建。 */
  assert.match(BEGIN, /live = null;[\s\S]{0,220}showPendingBubble\(\);/, '发送路径上建占位');
  assert.ok(CHAT.indexOf('if (!st.bridge) {') < CHAT.indexOf('beginChat(t, history, persona);'),
    '桥未连接的早退分支必须早于真正发送');
  /* 2026-11-16：附件从「早退成一句提示」改成「只读解析后并入对话」。
     这里锁新契约：不再有 hasAttach 早退；附件异步解析完必须走 beginChat，
     解析失败也要带原话发出，绝不静默吞掉这一轮。 */
  assert.doesNotMatch(CHAT, /if \(hasAttach\) \{[\s\S]{0,160}return true; \}/,
    '附件不许再早退成一句提示');
  assert.match(CHAT, /companionAttachBlock\(attachList, probeFn, visionFn, webReadFn\)\.then\(function \(block\) \{/,
    '附件要走只读解析（含链接正文只读抓取）');
  assert.match(CHAT, /var merged = block \? \(t \? t \+ '\\n\\n' \+ block : block\) : t;/,
    '有正文时附件拼在正文后，纯附件也能独立成轮');
  /* 2026-11-20：附件解析完后并入文本路径全文块（sendWithDirect），两者都失败也带原话发出。
     约束强度不变：附件块 .then 必须把 merged 交给发送，外层 .catch 必须带原话兜底。 */
  /* 2026-11-22：display（气泡展示解耦）作为可选尾参加入，核心「merged 必发」契约不变。 */
  assert.match(CHAT, /sendWithDirect\(merged, directP, history, persona, true, null\)/,
    '气泡已在解析前上屏，解析后 skipUser=true 发送，不再建第二个气泡');
  assert.match(CHAT, /companionAttachBlock\([\s\S]{0,900}?\.catch\(function \(\) \{ clearPrepTip\(\); beginChat\(t, history, persona, true\); \}\)/,
    '附件解析失败也要把原话发出去，并撤销进度提示');
  assert.match(CM, /function sendWithDirect\(base, directP, history, persona, silent, display\)[\s\S]{0,340}?beginChat\(merged, history, persona, silent, display\)/,
    '全文块并入后必须真正发送，失败也要带已拼好的文本发出');
  assert.doesNotMatch(CHAT, /setRunning/, '对话通道不许动助理态忙碌计数');
});

/* ── 3. 发送侧的上限兜底不许被删 ─────────────────────────────────────── */

test('IF-8 发送前仍保留 cap 上限：Promise.race + setTimeout(r, cap) 一个都不能少', () => {
  assert.match(CM, /Promise\.race\(\[warmEvidence\((?:t|text), urgent\)/,
    'warmEvidence 的竞速形状不能变（screenEvidence.test.mjs 也锁着）');
  assert.match(CM, /new Promise\(function \(r\) \{ setTimeout\(r, cap\); \}\)/,
    '⚠️ 上限兜底必须保留：warmEvidence 的 .catch 兜不住「永不 settle」');
  assert.match(CM, /var cap = urgent === 'high' \? 620 : 320;/);
});

/* ── 4. 证据后台节律 ─────────────────────────────────────────────────── */

test('IF-9 startEvidenceCadence / stopEvidenceCadence 存在且先停再起', () => {
  assert.match(CM, /function startEvidenceCadence\(\)/);
  assert.match(CM, /function stopEvidenceCadence\(\)/);
  assert.match(CM, /function evidenceCadenceWanted\(\)/);
  assert.match(CAD, /function startEvidenceCadence\(\) \{\s*stopEvidenceCadence\(\);/, '先 stop 再 start，重复调用不叠定时器');
  assert.match(CAD, /clearInterval\(evCadenceTimer\)/);
  assert.match(CAD, /setInterval\(function \(\) \{/);
  assert.match(CAD, /warmEvidence\('', 'normal'\)/, '节律调的是同一个 warmEvidence（不绕过 inflight 保护）');
});

test('IF-10 节律条件：伙伴态 + 桥通 + 屏幕授权 + 未急停 + 页面可见', () => {
  const COND = slice(CM, 'function evidenceCadenceWanted() {', 'function stopEvidenceCadence() {');
  assert.match(COND, /st\.mode === COMPANION/);
  assert.match(COND, /st\.bridge === true/);
  assert.match(COND, /observeState\.screen === true/);
  assert.match(COND, /st\.frozen !== true/);
  assert.match(COND, /document\.visibilityState === 'visible'/, '页面隐藏时必须停');
  assert.match(CM, /addEventListener\('visibilitychange'/, '回来要能续上');
  assert.match(CAD, /if \(!evidenceCadenceWanted\(\)\) \{ stopEvidenceCadence\(\); return; \}/, '中途条件变了要自己收敛');
});

test('IF-11 applyWatchLoops 是唯一收敛点：观察 / 冻结 / 形态变化都跟着启停', () => {
  assert.match(LOOPS, /stopScreenWatch\(\); stopClipWatch\(\); stopEvidenceCadence\(\);/, '非伙伴态 / 急停一并停掉');
  assert.match(LOOPS, /if \(observeState\.screen\) startEvidenceCadence\(\); else stopEvidenceCadence\(\);/);
});

/* ── 5. 打字即预热 ───────────────────────────────────────────────────── */

test('IF-12 打字即预热：input 防抖 300ms / focus / compositionstart 都打 /api/wb-prewarm', () => {
  assert.match(PRE, /var PREWARM_GAP_MS = 30000;/, '前端 30 秒节流常量');
  assert.match(PRE, /now - lastPrewarmAt < PREWARM_GAP_MS/, '节流比较必须在');
  assert.match(PRE, /window\.post\('\/api\/wb-prewarm', \{ light: true \}\)/,
    '打字预热必须 light：不能偷偷走 -p ok 默认模型路线扣积分');
  assert.match(PRE, /if \(st\.mode !== COMPANION \|\| !st\.bridge\) return;/, '只在伙伴态 + 桥通时触发');
  assert.match(PRE, /addEventListener\('input', schedule\)/);
  assert.match(PRE, /setTimeout\(function \(\) \{ prewarmDebounce = null; prewarmCli\(\); \}, 300\)/, 'input 必须防抖 300ms');
  assert.match(PRE, /addEventListener\('compositionstart'/, '中文输入法起手就预热，不等拼音上屏');
  assert.match(PRE, /addEventListener\('focus'/);
  assert.match(PRE, /p\.catch\(function \(\) \{\}\)/, '失败必须静默');
});

/* ── 6. 主动开口走流式，但 fallback 绝不重发 ─────────────────────────── */

test('IF-13 say() 改走流式，仍带 model / persona / sessionId', () => {
  assert.match(SAY, /if \(live \|\| proactiveSaying\) return;/, '用户回复正在输出时不插嘴，且防重入');
  assert.match(SAY, /streamChat\(payload, function \(\) \{ proactiveSaying = false; fallback\(\); \}\)/);
  assert.match(SAY, /model: currentModelId\(\)/, '主动开口仍要带模型档，否则报 companion-no-model');
  assert.match(SAY, /utteranceId: it\.id/);
  assert.match(SAY, /proactive: true/);
});

test('IF-14 主动开口失败就静默：不重发、也不把话题卡的指令文本念出来', () => {
  const TAIL = SAY.slice(SAY.indexOf('proactiveSaying = true;'));
  assert.doesNotMatch(TAIL, /window\.post\('\/api\/companion\/chat'/,
    '流式失败分支绝对不许再 POST：utteranceId 已被桥侧消费');
  assert.doesNotMatch(TAIL, /legacyChat\(/, 'fallback 不许退回 legacyChat（它会重发）');
  /* 2026-11-16：it.text 是「问晚上吃什么，自嘲…」这类内部话题提示，
     以前失败时直接上屏，用户看到的就是这句指令。现在失败 = 不出声。 */
  assert.match(SAY, /var fallback = function \(\) \{ return; \};/);
  assert.doesNotMatch(SAY, /window\.addMsg\('Orb', escText\(text\), 'orb'\)/);
  /* 重入锁必须在所有出口复位：onFail 里 + liveFinish 里。 */
  assert.match(SAY, /proactiveSaying = false; fallback\(\);/);
  assert.match(FINISH, /proactiveSaying = false;/);
  /* 这个锁和「正在切换授权」的 proactiveBusy 不是一个东西，绝不许共用一个变量。 */
  assert.doesNotMatch(FINISH, /proactiveBusy = false/, 'liveFinish 不许去复位授权开关的 busy');
});

test('IF-15 streamChat 的第二个参数只在传了 onFail 时改变行为', () => {
  assert.match(CM, /function streamChat\(payload, onFail\)/);
  assert.match(STREAM, /var custom = typeof onFail === 'function';/);
  assert.match(STREAM, /if \(custom\) \{ onFail\(\); return; \}/, '有 onFail 就不走 legacyChat');
  assert.match(STREAM, /legacyChat\(payload\);/, '没传 onFail 时旧行为一字不变');
});
