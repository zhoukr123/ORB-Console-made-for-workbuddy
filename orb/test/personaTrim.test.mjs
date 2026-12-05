/* 个性页裁剪 + 内容层「心境 × 人格 × 背景」交融口径的静态契约（2026-11-12）。
 *
 * 这类改动最危险的不是删漏，而是「删了 DOM、留了死代码」或者「展示瘦了、
 * 主动开口也一起断」。所以这里把 UI、脚本、内核提示词、冒烟断言四处一起钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const html = read('desktop/panel.html');
const js = read('desktop/companionMode.js');
const css = read('desktop/companionMode.css');
const strategy = read('companionStrategy.mjs');
const grounding = read('chatGrounding.mjs');
const bridge = read('bridge.mjs');
const persona = read('companionPersona.mjs');
const smoke = read('tools/panel-runtime-smoke.cjs');

test('PT-1 数字生命状态总览 / 观察统计 / 状态显示开关全部下架', () => {
  ['cmLifeBox', 'cmLifeBody', 'cmObserveBody', 'cmAffectShow', 'cmAffectNote', 'cmAffectMsg']
    .forEach((id) => assert.ok(!html.includes('id="' + id + '"'), id + ' 不应再存在'));
  assert.ok(!html.includes('data-group="observe"'), '独立「看与不看」子菜单应删掉');
  assert.ok(!css.includes('.cm-life-row'), '总览样式不应留死代码');
  assert.ok(!js.includes('lifeRow('), 'lifeRow 渲染函数不应留死代码');
  assert.ok(!js.includes('cmObserveBody'), '观察统计渲染应删掉');
  assert.ok(!js.includes('affectShow'), 'affectShow 状态不应留死代码');
  assert.ok(!js.includes('orb.affectShow'), '状态显示偏好不应再落 localStorage');
  assert.ok(!html.includes('只决定说话的松紧与句长'), '旧的错误说明文案不应残留');
});

test('PT-2 观察授权归并进授权管理，且心境与数值条完整保留', () => {
  const g = html.indexOf('<details class="cm-submenu" data-group="grant"');
  const gEnd = html.indexOf('</details>', g);
  assert.ok(g > 0 && gEnd > g, '授权管理子菜单应存在');
  const grant = html.slice(g, gEnd);
  assert.ok(grant.includes('id="cmWatchScreen"') && grant.includes('id="cmWatchClip"'),
    '两个观察开关必须真的搬进 grant 组');
  assert.ok(grant.includes('id="cmGrantScenes"') && grant.includes('id="cmGrantList"'),
    '原有能力授权不能被挤掉');
  /* 观察开关必须套上和逐项授权一样的浅色卡片，不能是裸 field。 */
  assert.ok(grant.includes('id="cmWatchScreenRow"') && grant.includes('id="cmWatchClipRow"'),
    '两个观察授权行应存在');
  assert.ok((grant.match(/class="cm-grant-row"/g) || []).length >= 2,
    '观察授权行必须复用 cm-grant-row 样式');
  assert.ok(js.includes("cmWatchScreenRow") && js.includes("cmWatchClipRow"),
    '开启态要同步到整行，不只是按钮');
  assert.ok(html.includes('id="cmAffectMood"') && html.includes('id="cmAffectBars"'),
    '心境与数值条必须保留');
  assert.ok(/data-group="affect"[^>]*\bopen\b/.test(html), '情绪区默认展开、恒显示');
  assert.ok(js.includes("Object.keys(dims).forEach") && js.includes("Object.keys(fast).forEach"),
    '九维 + 快变量仍需真的渲染');
  assert.ok(!js.includes('bars.hidden'), '数值条不再被开关隐藏');
});

test('PT-3 refreshLife 只裁展示层，主动开口领取不能断', () => {
  const m = js.match(/function refreshLife\(\)\s*\{([\s\S]*?)\n  \}/);
  assert.ok(m, 'refreshLife 应仍存在（greet / setMode / init / refreshPanels 都在调）');
  assert.ok(m[1].includes('drainProactive()'), '刷新节律必须继续领取主动开口');
  assert.ok(!m[1].includes('/api/companion/life'), '不应再为展示拉整份生命状态快照');
  assert.ok(js.includes("var grantBox = $('cmGrantBox')"), '授权面板打开时回读真实状态');
  assert.ok(smoke.includes('drainHits >= 2'), '冒烟必须硬验主动开口真的发到桥上');
});

test('PT-4 心境、人格、背景三者共同决定「说什么」', () => {
  assert.ok(strategy.includes('三者交融、共同决定内容'), '策略段要写明三者交融');
  assert.ok(strategy.includes('心境（本段策略）') && strategy.includes('人格的内容取向与内容禁区')
    && strategy.includes('会话背景（本会话积累的记忆资料'), '策略段要点名三者的分工');
  assert.ok(!strategy.includes('这只决定这句话做什么'), '不能把心境窄化成只管结构');
  assert.ok(grounding.includes('一起决定这一句关注什么、从哪个角度切入'),
    '状态标签段要写明心境参与内容');
  assert.ok(grounding.includes('不是我的真实感受') && grounding.includes('不代表我有意识'),
    '模拟量否认真实感受 / 意识的护栏不能丢');
  /* 授权态段紧跟在能力边界段之后前插：withGrounding 超长是从尾部截断，
     授权段若排在后面，长接地会把「已授权」整段切掉，模型就会谎称没授权。
     2026-11-14：建议时机门（advBlock）只许追加在最尾部 —— 它被截断无害，
     授权态被截断有害，两者不能换位置。 */
  assert.ok(bridge.includes('const parts = [st.block, sleepBlk, timeBlock, authBlock, capBlock, pm, selfBlock, umBlock, g.block, evBlock, intBlock, thBlock, seen, episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock]'),
    '前序段按此序固定；所见台账在建议时机之前，建议时机放最尾部（被截断只损失语气，不丢事实/授权）');
  assert.ok(bridge.includes('三者'), '桥侧口径同步');
  assert.ok(persona.includes('内容取向（说什么、省略什么）') && persona.includes('你会注意到'),
    '人格影响内容的落点仍在');
});

test('PT-5 冒烟断言已同步到裁剪后的契约', () => {
  assert.ok(!smoke.includes('lifeRows === 21'), '不再锁 21 行总览');
  assert.ok(!smoke.includes('obsRows >= 4'), '不再锁观察统计行');
  assert.ok(!smoke.includes('affectDeclared'), '不再锁已删除的说明');
  assert.ok(smoke.includes('observeInsideGrant') && smoke.includes('lifeBoxGone'),
    '改为验「归并到位 + 总览真删」');
  assert.ok(smoke.includes("grant: vis('grant')"), '形态分区改验授权组');
});
