/* /api/web/read 端点接线锁（静态断言）。
 * 端到端抓取行为已由 webFetch.test.mjs 用注入假 fetch 覆盖；
 * 这里锁住「端点确实接了 SSRF 抓取 + textGate 净化 + 伙伴态放行 + 真相源登记」，
 * 防止后续改动把某一环拆掉而测试全绿。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('companionMode.mjs');
const pack = read('pack.cjs');
const panelSrc = read('desktop/companionMode.js');

test('WFB-1 端点存在，且抓取结果过 textGate.guard 才返回', () => {
  assert.match(bridge, /url\.pathname === "\/api\/web\/read"/, '端点应存在');
  const from = bridge.indexOf('if (req.method === "POST" && url.pathname === "/api/web/read")');
  const to = bridge.indexOf('/* 能力清单', from);
  assert.ok(from > 0 && to > from, '找不到端点边界');
  const body = bridge.slice(from, to);
  assert.match(body, /webFetchableUrl/, '端点应先做 URL 安全校验');
  assert.match(body, /webFetchPage/, '端点应调用抓取');
  assert.match(body, /textGate\.guard\([^)]*"webpage"\)/, '抓取结果必须过 textGate 网页闸门');
  assert.match(body, /STOP\.on/, '急停期间不抓');
  assert.match(body, /auditOutbound/, '外发要审计');
});

test('WFB-1b 静态抓取失败时走浏览器扩展兜底，且兜底结果同样过闸门', () => {
  const from = bridge.indexOf('if (req.method === "POST" && url.pathname === "/api/web/read")');
  const to = bridge.indexOf('/* 能力清单', from);
  const body = bridge.slice(from, to);
  assert.match(body, /browserReadShouldFallback/, '只对「正文抓不到」类兜底');
  assert.match(body, /browserReadRendered\(\{ command: browserReadCommand \}\)/, '失败时调浏览器扩展读渲染正文');
  assert.match(body, /textGate\.guard\(page\.text, "webpage"\)/, '兜底正文同样过闸门');
  assert.ok(body.indexOf('browserReadRendered') < body.indexOf('textGate.guard(page.text'),
    '兜底发生在过闸门之前');
});

test('WFB-2 伙伴态放行该只读端点', () => {
  assert.match(cm, /path === '\/api\/web\/read' && method === 'POST'/, 'guardHttp 应放行');
});

test('WFB-3 便携版依赖清单已登记 webFetch.mjs', () => {
  assert.match(pack, /'webFetch\.mjs'/, 'pack.cjs 缺 webFetch.mjs 会让便携版 ERR_MODULE_NOT_FOUND');
});

test('WFB-4b 便携版依赖清单已登记 browserReadFallback.mjs', () => {
  assert.match(pack, /'browserReadFallback\.mjs'/, 'pack.cjs 缺模块会让便携版 ERR_MODULE_NOT_FOUND');
});

test('WFB-4c 读取失败登记待读，开页授权链成功后自动重读并 one-shot 注入', () => {
  const from = bridge.indexOf('if (req.method === "POST" && url.pathname === "/api/web/read")');
  const to = bridge.indexOf('/* 能力清单', from);
  assert.ok(bridge.slice(from, to).includes('webReadRetry.register'), '失败时登记待读意图');
  /* 开页链：同会话同 URL 命中待读 → 命令成功后重读 → 过闸门 → complete。 */
  const confirmFrom = bridge.indexOf('url.pathname === "/api/companion/action/confirm"');
  const confirmTo = bridge.indexOf('url.pathname === "/api/companion/chat"', confirmFrom);
  const confirmBody = bridge.slice(confirmFrom, confirmTo);
  assert.match(confirmBody, /webReadRetry\.findForUrl\(target, confirmSessionId\)/, '按会话 + URL 命中待读');
  assert.match(confirmBody, /slot\.promise\.then/, '开页回执成功后再重读');
  assert.match(confirmBody, /browserReadRendered\(\{ command: browserReadCommand \}\)/, '重读走同一只读兜底');
  assert.match(confirmBody, /textGate\.guard\(reread\.text, "webpage"\)/, '重读正文同样过闸门');
  assert.match(confirmBody, /webReadRetry\.complete/, '重读成功登记结果');
  /* 注入：grounding 里 one-shot 取用，取后即清。 */
  assert.match(bridge, /function autoReadBlock\(sessionIdRaw\)/, '应有自动补读注入块');
  assert.match(bridge, /webReadRetry\.consumeForSession\(sessionIdRaw\)/, '注入是 one-shot');
  assert.match(bridge, /episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock/, '自动补读块进入 grounding parts');
  /* 前端要把 hint 说给模型，否则模型不知道可以提议开页。 */
  assert.match(panelSrc, /hint\.kind === 'tab\.open'/, '伙伴态应把开页提示拼进附件块');
  assert.match(read('desktop/panel.html'), /hint\.kind === 'tab\.open'/, '助理态同样要提示');
});

test('WFB-4d 便携版依赖清单已登记 webReadRetry.mjs', () => {
  assert.match(pack, /'webReadRetry\.mjs'/, 'pack.cjs 缺模块会让便携版 ERR_MODULE_NOT_FOUND');
});

test('WFB-4 伙伴态附件块调用该端点抓取链接正文', () => {
  assert.match(panelSrc, /\/api\/web\/read/, 'webReadFn 应指向端点');
  assert.match(panelSrc, /页面正文|正文已抓取|page\.data/, '抓到的正文应拼进附件块');
});

test('WFB-5 网上冲浪要点：查找成功入账 → grounding 召回 → 草稿端点 → 落库登记', () => {
  assert.match(bridge, /webNoteStore\.note\(results\)/, '检索成功即萃取要点入账');
  assert.match(bridge, /webNoteStore\.block\(text\)/, 'grounding 按当前问句召回要点');
  assert.match(bridge, /autoReadBlk, webNoteBlk, crossTurnBlk, advBlock/, '要点块进入 grounding parts');
  assert.match(bridge, /url\.pathname === "\/api\/web\/notes"/, '有草稿端点供前端落库');
  assert.match(bridge, /webNoteStore\.takeDrafts\(\)/, '草稿 one-shot 取走');
  assert.match(cm, /path === '\/api\/web\/notes' && method === 'POST'/, '伙伴态放行草稿端点');
  assert.match(pack, /'webNoteHarvest\.mjs'/, 'pack 登记萃取模块');
  assert.match(pack, /'webNoteStore\.mjs'/, 'pack 登记台账模块');
  /* 纪律：桥只产草稿、不写盘；落库仍走既有授权通道。 */
  const from = bridge.indexOf('url.pathname === "/api/web/notes"');
  const to = bridge.indexOf('/* 只读本地文件全文读取', from);
  const body = bridge.slice(from, to > from ? to : from + 600);
  assert.doesNotMatch(body, /writeFile|memory\.add|store\.append/, '桥侧不落盘');
  assert.match(body, /takeDrafts/, '只取草稿');
});
