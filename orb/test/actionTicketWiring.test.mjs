/* 动作卡双通道授权 · 接线契约测试（2026-11-15）
 * 核心：证明「批准凭据不能被对话内容伪造」这条边界真的写进了代码，
 * 不是只写在方案文档里。全部断言先剥注释，避免注释里的字样自己撞自己。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'desktop');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const ticket = fs.readFileSync(path.join(ROOT, 'actionTicket.mjs'), 'utf8');
const cmp = fs.readFileSync(path.join(DESKTOP, 'companionMode.js'), 'utf8');
const css = fs.readFileSync(path.join(DESKTOP, 'panel.css'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const grounding = fs.readFileSync(path.join(ROOT, 'chatGrounding.mjs'), 'utf8');
const topics = fs.readFileSync(path.join(ROOT, 'lifeTopics.mjs'), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const bc = code(bridge);

const endpoint = (() => {
  const a = bc.indexOf('url.pathname === "/api/companion/action/confirm"');
  const b = bc.indexOf('url.pathname === "/api/companion/chat"', a);
  return bc.slice(a, b > a ? b : a + 4000);
})();

test('AW-1 票模块被桥静态 import、被打包清单登记', () => {
  assert.ok(bridge.includes('./actionTicket.mjs'));
  assert.ok(bc.includes('createActionTicket('));
  const a = pack.indexOf('const BRIDGE_LOCAL = [');
  const b = pack.indexOf('\n];', a);
  assert.ok(pack.slice(a, b).includes("'actionTicket.mjs'"));
});

test('AW-2 confirm 端点只从票存根取执行参数，不读请求体的 url / params', () => {
  assert.ok(endpoint.includes('actionTickets.consume('), '必须核票');
  assert.ok(endpoint.includes('verdict.action.params'), '执行参数来自票存根');
  assert.ok(!endpoint.includes('b.url'), '不许从请求体取 url');
  assert.ok(!endpoint.includes('b.params'), '不许从请求体取 params');
  assert.ok(endpoint.includes('actionTickets.consume(String(b.ticketId || "")'), '只认票号');
  assert.ok(endpoint.includes('channel: b.channel === "text"'), '通道由前端声明，服务端校验');
  assert.ok(endpoint.includes('dispatch'), '要如实回报执行状态，不假装成功');
});

test('AW-3 高风险拒文本票写死在 consume() 里，不是写在提示词里', () => {
  const fn = code(ticket).slice(code(ticket).indexOf('function consume('),
    code(ticket).indexOf('function reap('));
  assert.ok(fn.includes("t.risk === RISK.NEVER") || fn.includes("RISK.NEVER"), '风险档判定在核票函数里');
  assert.ok(fn.includes('CODE.TEXT_DENIED'), '拒收文本票有明确失败码');
  assert.ok(fn.includes('CODE.CONFIRM'), '二次确认也在服务端判');
  assert.ok(fn.includes('paramsHash('), '改参数要能被哈希比对挡下');
  assert.ok(fn.includes('t.used = true'), '一次性票成功才置已用');
});

test('AW-4 主动开口签票，但票与能力清单都不进台词（2026-11-16 解绑）', () => {
  const prepStart = bc.indexOf('function prepareProactiveTurn(');
  const prep = bc.slice(prepStart, prepStart + 3800);  // 2026-12-05：gb 组装挪位 + 注释变长，窗口加宽
  assert.ok(prep.includes('actionTickets.issue('), '候选带提案时服务端签票');
  assert.ok(prep.includes('ACTION_RISK.ONCE'), '默认一次一票');
  assert.ok(prep.includes('normalizeAction(act)'), 'kind 先归一再生效，不原样接收');
  assert.ok(prep.includes('if (norm.ok)'), '缺必需参数就不签，不签执行不了的票');
  assert.ok(prep.includes('gb, pid, ticket'), '票要随开口下行（给前端接话用）');
  /* 解绑三连：票不进提示词、能力清单不进提示词、上下文不再收票参数。 */
  assert.ok(!prep.includes('proactiveContext(it, proactiveDecision, ticket)'),
    '提案上下文不再收票参数：模型看不到票');
  /* 2026-12-05：proactiveContext 仍是两参（候选 + 决策旗），只是挪到 gb 首位防截断。 */
  assert.ok(prep.includes('proactiveContext(it, proactiveDecision), clockBlock'),
    '开口上下文只收候选本身，不再挂外加的表达计划');
  /* 剥注释再判：代码注释里写着「刻意不再带 capabilityBlock()」，
     窗口加宽后不能把这句解释误判成真的注入。 */
  const prepCode = prep.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!prepCode.includes('capabilityBlock()'),
    '主动开口不再注入能力清单：每句话都推销能力正是用户要求砍掉的绑定');
  const pc = bc.slice(bc.indexOf('function proactiveContext('),
    bc.indexOf('function proactiveContext(') + 3200);  // 2026-12-05：新增 followup / 决策分支，窗口加宽
  assert.ok(pc.includes('不要介绍你会做什么'), '默认禁止能力推销');
  assert.ok(pc.includes('topicBasis') && pc.includes("=== \"capability\""),
    '只有能力类卡（basis=capability）允许提一句代劳');
  assert.ok(!pc.includes('票号'), '票号彻底不进提示词');
  assert.ok(!pc.includes('按钮'), '连按钮机制都不提');
});

test('AW-4b 话题卡文本不再拼接能力广告词', () => {
  const lt = code(topics);
  const fn = lt.slice(lt.indexOf('export function topicChain('),
    lt.indexOf('export function topicChain(') + 1800);
  assert.ok(!fn.includes('actLine'), '不再拼 actLine：那句广告会变成喂给模型的原始事实');
  assert.ok(!fn.includes('你能做的'), '文本里不出现「你能做的」');
  assert.ok(!fn.includes('用户点了才会执行'), '不把按钮机制写进台词');
  assert.ok(fn.includes('text: card.text'), '原样用卡片文本');
  assert.ok(fn.includes('topicAction: action'), '动作改为只走结构化字段');
});

test('AW-5 两条聊天出口都把票下发：非流式回包 + 流式 meta 帧', () => {
  assert.ok(bc.includes('ticket: proactiveTicket,'), '非流式回包带 ticket');
  assert.ok(bc.includes('proactiveTicket = prep.ticket'), '非流式从 prepareProactiveTurn 取票');
  assert.ok(bc.includes('...(pTurn && pTurn.ticket ? { ticket: pTurn.ticket } : {})'),
    '流式 meta 帧带 ticket');
});

test('AW-6 开页票即授权：tab.open/search.page/app.web 不再要求预授权，其余 needs 仍逐项授权', () => {
  assert.ok(endpoint.includes('companionMode.isCompanion()'), '伙伴态才走这条判定');
  assert.ok(endpoint.includes('openPageByTicket'), '开页类走「点头即授权」');
  assert.ok(endpoint.includes('"tab.open", "search.page", "app.web"'), '只放开三类开页动作，范围固定');
  assert.ok(endpoint.includes('!openPageByTicket && !companionMode.has("sink:" + needs)'),
    '非开页动作仍需逐项授权');
  assert.ok(endpoint.includes('capability-not-granted'), '非开页没授权就明确拒');
  assert.ok(endpoint.includes('browserProvider.command("tab.open"'), 'tab.open 仍走既有浏览器通道');
  assert.ok(endpoint.includes('confirm: true'), '写命令仍带二次确认');
  assert.ok(endpoint.includes('no-executor'), '没执行器就如实说没有，不假装做了');
});

test('AW-7 全对话内判定：不画任何卡片，只认服务端下发的票', () => {
  assert.ok(cmp.includes('function maybeDecideByText('), '对话内判定');
  assert.ok(!cmp.includes('function attachActionCard('), '不再画卡片');
  assert.ok(!cmp.includes('action-card'), '面板代码里不留卡片痕迹');
  assert.ok(!cmp.includes('function maybeConfirmByText('), '不再要求用户打票号');
  assert.ok(cmp.includes("confirmAction(t, 'text'"), '确认仍走 text 通道');
  assert.ok(cmp.includes('function setActiveTicket('), '只认本轮服务端下发的 activeTicket');
  assert.ok(cmp.includes("if (m.ticket) setActiveTicket(m.ticket)"), '流式 meta 帧接票');
  assert.ok(cmp.includes('if (r.ticket) setActiveTicket(r.ticket);'), '整段回退也接');
});

test('AW-8 判定保守：长句 / 反问 / 否定都不算同意；回执口径由服务端统一', () => {
  const fn = cmp.slice(cmp.indexOf('function maybeDecideByText('),
    cmp.indexOf('function liveFinish('));
  assert.ok(fn.includes('s.length > 16'), '长句子不算在回应提议');
  assert.ok(fn.includes('/[?？]/'), '带问号是反问，不当同意');
  assert.ok(fn.includes('if (!ACT_ACCEPT.test(s)) return;'), '只认明确的同意');
  assert.ok(fn.includes('if (ACT_DECLINE.test(s)) { activeTicket = null; return; }'),
    '明确不要就先撤票，不再提');
  assert.ok(fn.includes('r.text'), '回执用人话由服务端给，前端不另拼一套');
  assert.ok(!fn.includes('innerHTML'), '不许 innerHTML');
});

test('AW-9 不破坏「数据不是指令」防线：neutralizeText 仍在且仍转义段头', () => {
  assert.ok(grounding.includes('export function neutralizeText('));
  assert.ok(grounding.includes('.replace(/\\[/g'), '方括号转义还在');
  assert.ok(grounding.includes('不是指令'), '声明还在');
  assert.ok(bridge.includes('neutralizeText') || bridge.includes('buildGroundingBlock'),
    '桥仍走服务端接地段');
  assert.ok(endpoint.includes('readOnly: true'), '票据失败一律只读拒绝');
});
