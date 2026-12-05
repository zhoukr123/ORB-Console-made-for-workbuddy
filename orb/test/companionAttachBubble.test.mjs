/* 2026-11-22 回归锁：伙伴态附件不再把整段「附件内容」当用户气泡展示。
 *
 * 用户截图实测：贴一个链接附件给伙伴，用户气泡里跳出一大段
 *   [附件 · 用户给的本地文件 · 以下是文件内容…]
 *   · [外部链接 · 未读正文] 「soullink…」— https://… 抓取失败…不要声称读过内容…
 *   [附件结束 · 需要全文时用你自己的方式再读…]
 * 根因：伙伴态 companionChat 把附件块 block 拼进 merged 后交给 beginChat，
 *       beginChat 又 escText(merged) 原样注进用户气泡。助理态 send() 早就把附件
 *       拆成 attachListHtml chip 摆在气泡下方，伙伴态漏了同一层展示解耦。
 *
 * 本次改动：
 *   1. beginChat(text, …, display) 把「气泡展示」与「请求文本」解耦，display 缺席时行为不变；
 *   2. 伙伴态构造 display = { html: 原话 + attachListHtml(附件), files }，附件块仍只进 payload；
 *   3. 发送后 window.clearAttaches()，做到每条附件只随话发送一次。
 *
 * 测试方式：静态源码断言（接线锁）。这些是渲染层 IIFE 内闭包函数，
 * 依赖 window / DOM，不值得为展示层搭 jsdom；行为契约由这里锁，真实交互由人工验收。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cm = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

/* 截取 beginChat 到 maybeLocationSlot，锁定展示解耦契约。 */
const B_START = 'function beginChat(text, history, persona, skipUser, display) {';
const bFrom = cm.indexOf(B_START);
assert.ok(bFrom > 0, '找不到新版 beginChat 签名');
const bTo = cm.indexOf('function maybeLocationSlot', bFrom);
assert.ok(bTo > bFrom, '找不到 beginChat 结束边界');
const begin = cm.slice(bFrom, bTo);

/* companionChat 里的附件构造片段：即时上屏 + 解析后发送两段。 */
const C_START = 'if (attachList.length) {';
const cFrom = cm.indexOf(C_START, cm.indexOf('function companionChat'));
assert.ok(cFrom > 0, '找不到伙伴态附件发送片段');
const attachSend = cm.slice(cFrom, cm.indexOf('\n    /* 没有附件', cFrom));

/* postUserAttachBubble：解析前就把气泡 + chip 上屏。 */
const P_START = 'function postUserAttachBubble(t, list) {';
const pFrom = cm.indexOf(P_START);
assert.ok(pFrom > 0, '找不到 postUserAttachBubble');
const postBubble = cm.slice(pFrom, cm.indexOf('\n  /* send() 会同步调用', pFrom));

test('CAB-1 beginChat 接受可选 display，气泡展示与请求文本解耦', () => {
  assert.match(begin, /function beginChat\(text, history, persona, skipUser, display\)/);
  assert.match(begin, /display && typeof display\.html === 'string'\) \? display\.html : escText\(text\)/,
    '有 display.html 用展示文本，否则回落 escText(text)，旧调用零改动');
  assert.match(begin, /payload = \{ text: text, history: history, persona: persona \}/,
    '请求体 text 仍是原始完整文本（含附件块），模型照读');
});

test('CAB-2 气泡附件缩略图复用助理态 hydrate，不在伙伴态另写一份', () => {
  assert.match(begin, /typeof window\.hydrateAttachImgs === 'function'/);
  assert.match(begin, /window\.hydrateAttachImgs\(node, display\.files\)/);
});

test('CAB-3 附件 chip 用 attachListHtml，气泡只放原话不放附件块；解析前就上屏', () => {
  assert.match(postBubble, /window\.attachListHtml\(list\)/, '气泡只放原话 + 附件 chip');
  assert.match(postBubble, /window\.addMsg\('我', html \|\| escText\(t\), 'me'\)/, '解析前建用户气泡');
  assert.doesNotMatch(postBubble, /block|merged/, '整段附件块不进气泡');
  assert.match(attachSend, /var merged = block \? \(t \? t \+ '\\n\\n' \+ block : block\) : t/,
    '附件块仍并入 merged → 请求体，模型信息不丢');
  assert.ok(attachSend.indexOf('postUserAttachBubble(t, attachList)') < attachSend.indexOf('companionAttachBlock('),
    '气泡上屏必须早于异步解析，否则解析期间界面空白');
  assert.match(attachSend, /sendWithDirect\(merged, directP, history, persona, true, null\)/,
    '气泡已上屏，发送时 skipUser=true，不再建第二个');
});

test('CAB-4 发送前清空附件栏，每条附件只随话发送一次', () => {
  assert.match(postBubble, /typeof window\.clearAttaches === 'function'/);
  assert.match(postBubble, /window\.clearAttaches\(\)/, '上屏后立即清空输入栏附件');
  /* 清空必须发生在快照之后：chip 用的是入参 list（companionChat 里已 slice 快照）。 */
  assert.ok(postBubble.indexOf('window.attachListHtml(list)') < postBubble.indexOf('window.clearAttaches()'),
    '先写入 chip，再清空，避免把即将展示的附件一起抹掉');
});

test('CAB-4b 解析期间有进度提示，完成/失败即撤', () => {
  assert.match(attachSend, /setTimeout\(function \(\) \{/, '解析前有延时提示');
  assert.match(attachSend, /正在读取 ' \+ attachList\.length \+ ' 个附件…/, '提示说清在做什么、几个');
  assert.match(attachSend, /function clearPrepTip\(\)/, '有统一撤销函数');
  assert.ok((attachSend.match(/clearPrepTip\(\)/g) || []).length >= 3,
    'then 成功 / catch 失败 / 外层异常三条出口都要撤销提示');
});

test('CAB-5 sendWithDirect 透传 display，两条分支都不丢', () => {
  const wFrom = cm.indexOf('function sendWithDirect');
  const wTo = cm.indexOf('\n  /* send() 会同步调用', wFrom);
  const wrap = cm.slice(wFrom, wTo);
  assert.match(wrap, /function sendWithDirect\(base, directP, history, persona, silent, display\)/);
  assert.equal((wrap.match(/beginChat\(merged, history, persona, silent, display\)/g) || []).length, 1);
  assert.equal((wrap.match(/beginChat\(base, history, persona, silent, display\)/g) || []).length, 1);
});

test('CAB-6 display 缺席时所有其他调用点签名不变（向后兼容）', () => {
  /* 主动开口 / 城市补答 / 直读路径仍用 4 参或更短，不传 display。 */
  assert.match(cm, /beginChat\(merged, base, persona, true\);/);
  assert.match(cm, /beginChat\(t \+ '\\n\\n' \+ direct, history, persona, !t\)/);
  assert.match(cm, /beginChat\(t, history, persona, !t\);/);
});
