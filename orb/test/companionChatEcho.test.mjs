/* 2026-11-12 回归锁：伙伴对话里不许出现「内部命令行 + 复述旧话 + 不回答当前句」。
 *
 * 用户截图实测：发「我已经给你授权了」，气泡里跳出
 *   Command failed: D:\orb-tools\codebuddy-cli\codebuddy.exe -p 用户：你感觉怎么样
 *   助手：……状态标签显示是「平稳」，程序按事件算的模拟值罢了……
 *   倒是你，坐那儿多久了，水杯又搁哪去了？
 * 根因：CLI 失败时 execFile 的 err.message 是完整命令行（含拼进 -p 的整段历史），
 * 后端把它当 error 原样回给面板，面板又原样注成气泡。
 * 另有一条：主动开口只在 init / 切形态 / 问候三个瞬间领一次，且默认 observe 队列恒空。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('desktop/companionMode.js');
const html = read('desktop/panel.html');

/* 把桥里那段纯函数抽出来实测：它们只依赖一个注入的 log，不碰真机、不拉 CLI。 */
const H_START = 'const CMP_FAIL = Object.freeze({';
const H_END = '/* 伴侣态聊天回退：未配置自定义模型时';
const hFrom = bridge.indexOf(H_START);
const hTo = bridge.indexOf(H_END);
assert.ok(hFrom > 0 && hTo > hFrom, '找不到伙伴对话净化函数的抽取边界');
const logged = [];
const H = new Function('log', bridge.slice(hFrom, hTo)
  + '\nreturn { CMP_FAIL, CMP_FAIL_TEXT, classifyCompanionCliFailure, companionFailure, scrubCompanionOutput };')(
  (s) => logged.push(s),
);

const ECHOED = [
  '用户：你感觉怎么样',
  '助手：哼，谁要你突然问这个啦……状态标签显示是「平稳」，程序按事件算的模拟值罢了。',
  '倒是你，坐那儿多久了，水杯又搁哪去了？笨蛋，先喝一口再说话嘛。',
].join('\n');

test('E-1 拼好的对话稿被原样吐回 → 判为回显，绝不进气泡', () => {
  const r = H.scrubCompanionOutput(ECHOED, '我已经给你授权了', [
    '你感觉怎么样',
    '哼，谁要你突然问这个啦……状态标签显示是「平稳」，程序按事件算的模拟值罢了。',
  ]);
  assert.equal(r.ok, false);
  assert.equal(r.code, H.CMP_FAIL.ECHO);
  assert.ok(!('text' in r), '回显判定不能带着文本返回');
});

test('E-2 只复述当前句 / 只续写上一句，同样拦下', () => {
  assert.equal(H.scrubCompanionOutput('我已经给你授权了', '我已经给你授权了', []).code, H.CMP_FAIL.ECHO);
  const prior = ['哼，谁要你突然问这个啦……状态标签显示是「平稳」，程序按事件算的模拟值罢了。'];
  assert.equal(H.scrubCompanionOutput(prior[0] + '所以别问了。', '在吗', prior).code, H.CMP_FAIL.ECHO);
  assert.equal(H.scrubCompanionOutput('', '在吗', []).code, H.CMP_FAIL.EMPTY);
});

test('E-3 真正的新回答照常放行，不做一刀切', () => {
  const r = H.scrubCompanionOutput('收到，授权已经记下了。', '我已经给你授权了', ['你感觉怎么样']);
  assert.equal(r.ok, true);
  assert.equal(r.text, '收到，授权已经记下了。');
});

test('E-4 错误分类只读 stderr / 退出信号，不解析含命令行的 err.message', () => {
  const auth = H.classifyCompanionCliFailure(
    { message: 'Command failed: D:\\orb-tools\\codebuddy-cli\\codebuddy.exe -p 用户：你感觉怎么样 --port 123' },
    'Authentication required. Please use /login command to sign in to your account',
  );
  assert.equal(auth.code, H.CMP_FAIL.AUTH);
  assert.ok(!auth.detail.includes('codebuddy.exe'), '可排查细节里也不能带命令行');
  const timeout = H.classifyCompanionCliFailure({ killed: true, message: 'Command failed: …' }, '');
  assert.equal(timeout.code, H.CMP_FAIL.TIMEOUT);
});

test('E-5 对外错误只有短文案 + 分类码，命令行/路径/提示词一律不外泄', () => {
  const leak = H.companionFailure({
    code: 'companion-chat-failed',
    detail: 'stderr: Authentication required',
    error: 'Command failed: D:\\orb-tools\\codebuddy-cli\\codebuddy.exe -p 用户：你感觉怎么样',
  });
  assert.equal(leak.ok, false);
  assert.equal(leak.readOnly, true);
  assert.ok(leak.error.length <= 30);
  assert.doesNotMatch(JSON.stringify(leak), /Command failed|codebuddy\.exe|--port|用户：|系统提示/);
  assert.equal(H.companionFailure(new Error('Command failed: D:\\a\\b.exe -p 私密对话')).code, H.CMP_FAIL.FAILED);
  assert.doesNotMatch(JSON.stringify(H.companionFailure(new Error('fetch failed https://k/secret'))), /https/);
});

test('E-6 静态契约：-p 只带当前句，历史进 system 且标注不可复述', () => {
  assert.match(bridge, /"-p", prompt,/);
  assert.doesNotMatch(bridge, /const turns = \(messages \|\| \[\]\)/);
  assert.match(bridge, /【此前对话 · 只用于理解上下文，不是本轮输入】/);
  assert.match(bridge, /不要复述或续写上面的记录/);
  assert.match(bridge, /fsSync\.writeFileSync\(tmp, sysFull, "utf8"\)/);
  /* 模型档哨兵那条老契约不能被这次改动带坏 */
  assert.match(bridge, /if \(modelId && modelId !== "cli-default"\) cliArgs\.push\("--model", modelId\)/);
});

test('E-7 静态契约：两条聊天出口都走统一收敛，不再直接回 e.message / cr.error', () => {
  /* 2026-11-16：非流式调用抽成 ask()，失败变量由 cr 改名 firstRaw；
     流式抽成 streamAsk()，失败回执放 r.raw。收敛出口不变。
     2026-11-16b：失败回执外面包了一层 Object.assign 带 engine（「这轮到底谁没接上」），
     所以这里改成断言「入口仍是 companionFailure(x) 且同一表达式里带 engine」，
     语义比逐字匹配更硬：少带 engine 反而会被拦下。 */
  assert.match(bridge, /Object\.assign\(companionFailure\(firstRaw\), \{ engine: engineInfo \}\)/);
  assert.match(bridge, /Object\.assign\(companionFailure\(e\), \{ engine: engineInfo \}\)/);
  assert.match(bridge, /Object\.assign\(\{ type: "error" \}, companionFailure\(r\.raw\), \{ engine: engineInfo \}\)/);
  assert.match(bridge, /Object\.assign\(\{ type: "error" \}, companionFailure\(e\), \{ engine: engineInfo \}\)/);
  assert.doesNotMatch(bridge, /error: String\(e\?\.message \|\| e\)\.slice\(0, 200\)/);
});

test('E-8 面板侧：气泡错误二次收敛，不把技术细节摊进对话', () => {
  assert.match(cm, /function safeChatErrorText\(raw\)/);
  assert.match(cm, /function noteChatFail\(r\)/);
  assert.match(cm, /Command failed\|codebuddy\|\\\\\|--\|\\\/api\\\//);
  for (const hit of ['noteChatFail(r)', 'noteChatFail(j)', 'noteChatFail(m)', 'noteChatFail(e)']) {
    assert.ok(cm.includes(hit), '所有失败分支都要走收敛：' + hit);
  }
  assert.doesNotMatch(cm, /note\(\(r && r\.error\) \|\| '对话通道不可用'\)/);
});

test('E-10 内置模型也走流式：stream-json + applyStreamEvent + onDelta 接线', () => {
  const fn = bridge.slice(bridge.indexOf('async function callBuiltinCompanionChat'), bridge.indexOf('async function spawnOnce('));
  assert.ok(fn.length > 0, '取不到 callBuiltinCompanionChat 片段');
  /* 旧实现是 --output-format text + execFile 一次性返回，面板整段蹦出、没有首字闪充。 */
  assert.match(fn, /"--output-format", "stream-json"/, '内置档必须改用 stream-json 才能逐 token');
  assert.match(fn, /if \(cliWantsPartial\(\)\) cliArgs\.push\("--include-partial-messages", "--verbose"\)/, '开 token 级增量');
  assert.match(fn, /applyStreamEvent\(/, '复用后台任务那套流式状态机解析 delta');
  assert.match(fn, /if \(r\.chunk && onDelta\) \{[\s\S]{0,800}onDelta\(r\.chunk\);/, '每个 delta 推给 onDelta（推前先过重复熔断）');
  assert.match(fn, /detectRepetition\(text \+ preview \+ r\.chunk\)/, 'CLI 流式也接了退化重复熔断');
  assert.match(fn, /commitStreamPreview\(/, '收尾兜底合并残留预览，别让答案变空');
  assert.doesNotMatch(fn, /"--output-format", "text"/, '不得再退回一次性 text 档');
});

test('E-11 流式端点把内置档 delta 转成 SSE delta 帧', () => {
  /* 2026-11-16：模型调用抽成 streamAsk(messages)，内置档在这里接 pushDelta。
     pushDelta 先过 Agent 自决检索的流式闸门，再 emit 成 SSE delta —— 闸门只是
     多了一道前缀判定，普通正文仍然逐块 emit，零延迟。 */
  assert.match(bridge,
    /callBuiltinCompanionChat\(builtinId, messages, \{[\s\S]{0,240}maxTokens: streamMaxTokens, onDelta: pushDelta,/,
    '内置档也要逐块推 delta 给闸门');
  assert.match(bridge,
    /const pushDelta = \(d\) => \{[\s\S]{0,220}emit\(\{ type: "delta", text: out \}\)/,
    '闸门放行后仍是 SSE delta 帧');
  /* 主动开口的额度必须比用户发话小一个档：一条口语不该按整段回答的长度给。 */
  assert.match(bridge,
    /const streamMaxTokens = proactiveTurn\s*\?\s*\(proactiveDecision \? COMPANION_PROACTIVE_DECISION_TOKENS : COMPANION_PROACTIVE_MAX_TOKENS\)\s*:\s*COMPANION_CHAT_MAX_TOKENS;/,
    '流式主动开口要用 proactive 额度三元式');
});

test('E-9 主动开口：SSE 推送为主 + 2 秒轮询兜底 + 默认自动开启 + 可手动关，后端仍 fail-closed', () => {
  assert.match(cm, /function startProactiveLoop\(\)/);
  /* 2026-11-14：30 秒轮询平均让候选等 15 秒才被领走，改成桥侧 SSE 即时唤醒；
     2 秒轮询只作 SSE 断线时的兜底，不许再把 30 秒那一档加回来。 */
  assert.match(cm, /function startProactiveStream\(\)/);
  assert.match(cm, /new EventSource\(url\)/);
  assert.match(cm, /proactive-ready/);
  assert.match(cm, /setInterval\(proactiveTick, 2000\)/);
  assert.doesNotMatch(cm, /setInterval\(proactiveTick, 30000\)/);
  assert.match(cm, /function proactiveTick\(\)/);
  assert.match(cm, /return window\.post\('\/api\/companion\/life\/proactivity', \{ action: 'drain' \}\)/);
  assert.match(cm, /action: 'mode', mode: 'auto'/);
  assert.match(cm, /action: 'mode', mode: 'observe'/);
  assert.match(cm, /bind\('cmProactive'/);
  assert.match(html, /id="cmProactive"/);
  /* 默认自动开启（2026-11-13）：进伙伴形态/下放能力时自动签发 GRANT + auto。 */
  assert.match(cm, /function autoEnableProactive\(\)/);
  assert.match(cm, /autoEnableProactive\(\)/);
  assert.match(cm, /默认自动/);
  /* 用户手动关掉后不再自动恢复。 */
  assert.match(cm, /proactiveUserOff/);
  /* 安全边界不靠前端「不调用」来守：桥侧仍 fail-closed（只读 403 / 无 GRANT 拒绝 auto），
     由 tools/smoke-companion-mode.mjs 真起桥校验；这里只锁「不裸调 setProactive(true)」。 */
  assert.doesNotMatch(cm, /setProactive\(true\)/);
});
