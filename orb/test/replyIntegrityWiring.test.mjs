/* replyIntegrityGuard 接线 + P0 等查看闸回归锁（2026-11-22） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');
const bridge = read('bridge.mjs');
const front = read('desktop/companionMode.js');
const pack = read('pack.cjs');

test('RIW-1 桥顶层 import + 一键回滚开关 + 实例', () => {
  assert.match(bridge, /import \{ createReplyIntegrityGuard \} from "\.\/replyIntegrityGuard\.mjs"/);
  assert.match(bridge, /const replyIntegrity = createReplyIntegrityGuard\(\)/);
  assert.match(bridge, /ORB_REPLY_INTEGRITY/);
});

test('RIW-2 finalGuard 里完整性终检先于编造终检，命中静默转 ORB_MUTE', () => {
  const fg = bridge.slice(bridge.indexOf('function finalGuard('), bridge.indexOf('const voice = VOICE_GUARD_ON'));
  assert.match(fg, /replyIntegrity\.check\(raw, integrityOpts/);
  assert.match(fg, /integ\.action === "mute"/);
  assert.match(fg, /text: ORB_MUTE/);
  assert.ok(fg.indexOf('replyIntegrity.check') < fg.indexOf('confabulationGuard.check'),
    '完整性必须最先判：泄露一旦命中就不该再被改写成像样的答复');
});

test('RIW-3 两个出口都传 proactive / 卡原文，卡原文不进 system', () => {
  assert.match(bridge, /cardFact: String\(\(it && it\.text\) \|\| ""\)\.slice\(0, 200\)/);
  assert.match(bridge, /proactive: proactiveTurn, cardFact: proactiveCardFact/);
  assert.match(bridge, /proactive: proactiveTurn, cardFact: pTurn \? \(pTurn\.cardFact \|\| ""\) : ""/);
  /* system（gb）里没有 cardFact：卡原文只进终检，不给模型看。 */
  const prep = bridge.slice(bridge.indexOf('function prepareProactiveTurn('),
    bridge.indexOf('/* 动作卡双通道授权（2026-11-15）'));
  assert.match(prep, /cardFact:/);
});

test('RIW-4 打包清单已登记新模块', () => {
  assert.match(pack, /'replyIntegrityGuard\.mjs'/);
});

/* ── P0：等查看闸与面板可见判定 ─────────────────────────────────────────── */
test('P0-1 面板收起复位 panelVisible（根因：原来只有 shown 没有 hidden）', () => {
  assert.match(front, /onPanelHidden\(function \(\) \{ panelVisible = false; \}\)/);
  assert.match(front, /onPanelShown\(function \(\) \{\s*panelVisible = true;/);
});

test('P0-2 onPanelShown 立即补 seen，不等 2 秒 tick', () => {
  const shown = front.slice(front.indexOf('onPanelShown(function () {'), front.indexOf('onPanelHidden(function ()'));
  assert.match(shown, /reportSeen\(\)/);
});

test('P0-3 heldForView 且面板可见 → 补 seen 重试一次（只重试一次，防死循环）', () => {
  const drain = front.slice(front.indexOf('function drainProactive('), front.indexOf('var proactiveTimer'));
  assert.match(drain, /r\.heldForView === true && panelVisible && retryOnHeld !== true/);
  assert.match(drain, /reportSeen\(\)/);
  assert.match(drain, /drainProactive\(true\)/);
});

test('P0-4 桥侧闸门仍在：领出一条置 awaitingView，seen 复位，不可见时按住', () => {
  assert.match(bridge, /let proactiveAwaitingView = false;/);
  assert.match(bridge, /if \(proactiveAwaitingView\) \{[\s\S]{0,200}heldForView: true/);
  assert.match(bridge, /if \(items\.length\) proactiveAwaitingView = true;/);
  assert.match(bridge, /if \(action === "seen"\) \{\s*proactiveAwaitingView = false;/);
});

test('P0-5 unified reportSeen 只有一个 seen 上报出口', () => {
  function count(hay, needle) {
    return hay.split(needle).length - 1;
  }
  assert.match(front, /function reportSeen\(\)/);
  assert.equal(count(front, "action: 'seen'"), 1, 'seen 只从 reportSeen 发，避免多处漂移');
});
