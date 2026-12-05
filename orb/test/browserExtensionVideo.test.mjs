/* 档 1/档 2 接线契约：锁死「零权限增量、按命令触发、借用只读、票不替代闸门」 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const BG = read('browser-extension/background.js');
const MANIFEST = JSON.parse(read('browser-extension/manifest.json'));
const PROVIDER = read('browserProvider.mjs');
const BRIDGE = read('bridge.mjs');
const PACK = read('pack.cjs');

/* 只看 orbInjected 的注入函数体：隔离世界序列化执行，不许引用模块作用域变量。 */
const injected = BG.slice(BG.indexOf('function orbInjected('), BG.indexOf('async function inject('));

test('BX-1 零权限增量：manifest 权限与 host_permissions 一字未加', () => {
  assert.deepEqual(MANIFEST.permissions, ['tabs', 'tabGroups', 'scripting', 'nativeMessaging', 'alarms', 'storage']);
  assert.deepEqual(MANIFEST.host_permissions, ['http://*/*', 'https://*/*']);
  assert.equal(MANIFEST.content_scripts, undefined, '不得引入常驻 content_scripts');
  assert.equal(MANIFEST.manifest_version, 3);
});

test('BX-2 两条只读方法与一次性借用都进了扩展白名单', () => {
  assert.match(BG, /'dom\.get_video_state'/);
  assert.match(BG, /'dom\.extract_visible'/);
  assert.match(BG, /'tab\.borrow'/);
  assert.match(injected, /case 'get_video_state'/);
  assert.match(injected, /case 'extract_visible'/);
});

test('BX-3 BUILD 戳必须更新（改了脚本却没改戳 = 浏览器跑旧副本）', () => {
  const m = BG.match(/const BUILD = '([^']+)'/);
  assert.ok(m);
  assert.notEqual(m[1], '2026-11-09T0130');
  assert.match(m[1], /^2026-11-15/);
});

test('BX-4 注入函数不引用模块作用域变量、不 eval、不读 cookie', () => {
  for (const bad of ['freezeInPage', 'state.', 'MAX_NODES', 'NATIVE_HOST', 'BUILD', 'eval(', 'document.cookie']) {
    assert.equal(injected.includes(bad), false, '注入函数泄漏: ' + bad);
  }
});

test('BX-5 Number(null)===0 陷阱：dur 缺失必须保持 null', () => {
  assert.match(injected, /Number\.isFinite\(v\.duration\) \? v\.duration : null/);
});

test('BX-6 不新开本地端口、不做心跳常驻上报', () => {
  assert.equal(BG.includes('9377'), false, '不得引入陪看插件的本地端口');
  assert.equal(BG.includes('0.0.0.0'), false, '不得监听任意地址');
  /* 全文件唯一的 setInterval 是既有的 native messaging 通道租约续期（channel_renew），
     与视频能力无关。断言口径应为「新增能力不开第二个定时器、不在注入函数里自启上报」，
     而不是禁用既有保活定时器。 */
  const timers = BG.match(/setInterval\(/g) || [];
  assert.equal(timers.length, 1, '只允许既有的 channel_renew 租约续期');
  const renew = BG.slice(BG.indexOf('setInterval('), BG.indexOf('setInterval(') + 240);
  assert.match(renew, /type: 'channel_renew'/);
  assert.equal(renew.includes('currentTime'), false, '租约续期不得夹带播放位置上报');
  for (const bad of ['setInterval', 'fetch(', 'post(', 'WebSocket', 'sendBeacon']) {
    assert.equal(injected.includes(bad), false, '注入函数不得自开上报通道: ' + bad);
  }
});

test('BX-7 tab.borrow 只读借用：不进 ownedTabIds、不分组、要票与 confirm', () => {
  assert.match(BG, /function tabAllowed\(tabId, method\)/);
  assert.match(BG, /READ_ONLY_DOM\.has\(method\)/);
  assert.match(BG, /ticket-required/);
  assert.match(BG, /confirmation-required/);
  assert.match(BG, /owned: false, grouped: false/);
  assert.match(BG, /state\.borrowed\.clear\(\)/);
});

test('BX-8 桥侧白名单：新方法归 read、借用归 write（必须 confirm）', () => {
  assert.match(PROVIDER, /"dom\.get_video_state"/);
  assert.match(PROVIDER, /"dom\.extract_visible"/);
  assert.match(PROVIDER, /"tab\.borrow"/);
  const readBlock = PROVIDER.slice(PROVIDER.indexOf('read: Object.freeze'), PROVIDER.indexOf('write: Object.freeze'));
  assert.match(readBlock, /dom\.get_video_state/);
  assert.equal(readBlock.includes('tab.borrow'), false);
});

test('BX-9 借用只在核票成功 + sink 闸门通过后签发，参数只从票存根取', () => {
  const seg = BRIDGE.slice(BRIDGE.indexOf('kind === "tab.borrow"'), BRIDGE.indexOf('kind === "tab.borrow"') + 800);
  /* 2026-11-16：执行段统一用 `const P = verdict.action.params` 取票存根，
     所以这里断言 P.tabId，并额外确认 P 的来源就是票存根（防有人改成读请求体）。 */
  assert.match(seg, /P\.tabId/);
  assert.match(BRIDGE, /const P = verdict\.action\.params \|\| \{\};/);
  assert.match(seg, /confirm: true/);
  assert.match(seg, /ticketId: String\(verdict\.receipt\.ticketId/);
  assert.ok(BRIDGE.indexOf('capability-not-granted') < BRIDGE.indexOf('kind === "tab.borrow"'),
    '能力闸门必须在借用分支之前');
});

test('BX-10 七个新模块全部登记进 BRIDGE_LOCAL（便携版不崩）', () => {
  const list = PACK.slice(PACK.indexOf('const BRIDGE_LOCAL'), PACK.indexOf('/* 随包释放'));
  for (const m of ['evidencePipeline.mjs', 'audioGate.mjs', 'measureManifest.mjs',
    'watchPosition.mjs', 'budgetGuard.mjs', 'sourceContract.mjs', 'runtimeBoundary.mjs']) {
    assert.ok(list.includes("'" + m + "'"), '漏登记: ' + m);
  }
});

test('BX-11 新 ops 只读动作登记进 COMPANION_READ_OPS，改状态的动作刻意不在表中', () => {
  /* 桥里的表名是 COMPANION_READ_OPS（不是 READ_OPS）。先断言起点存在再切片，
     否则 indexOf 返回 -1 会切出空串，把「表没了」误报成「断言没匹配」。 */
  assert.ok(BRIDGE.includes('const COMPANION_READ_OPS'));
  const ro = BRIDGE.slice(BRIDGE.indexOf('const COMPANION_READ_OPS'), BRIDGE.indexOf('const COMPANION_MEMORY_OPS'));
  assert.ok(ro.length > 100, '只读动作表切片不得为空');
  assert.match(ro, /"evidence\.arbitrate"/);
  assert.match(ro, /"boundary\.observe"/);
  assert.equal(ro.includes('"watch.report"'), false, 'watch.report 改内存，不能冒充只读');
  assert.equal(ro.includes('"browser.borrow"'), false, 'browser.borrow 发临时凭据，不能冒充只读');
});
