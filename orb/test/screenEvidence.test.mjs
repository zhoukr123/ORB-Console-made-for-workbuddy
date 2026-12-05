/* 屏幕解析优先 · 选择性说话（2026-11-13 用户口径）
 *
 * 用户原话：「始终是优先完成屏幕解析，根据具体情境来进行回答，主动发声。」
 * 所以这里锁两条互不干扰的规则：
 *   ① **解析优先**：屏幕解析始终在跑、按内容哈希备好证据，提问那一刻直接可引用；
 *   ② **说话选择性**：要不要把证据用进回答 / 要不要主动开口，由情境决定，
 *      不是每轮都倒一遍屏幕内容（那既费 token，也制造监视感）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createScreenEvidence, wantsScreen, wantsVisual, gate, freshnessOf, FRESHNESS,
} from '../screenEvidence.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

test('SE-1 指屏幕的判据：明确指代命中，泛泛而谈不命中', () => {
  for (const q of ['你看到什么了', '我这个报错是什么意思', '帮我看一下屏幕上', '我在干嘛', '这个页面对不对']) {
    assert.equal(wantsScreen(q), true, q + ' 应该命中');
  }
  for (const q of ['今天几号', '帮我写个函数', '你好', '继续']) {
    assert.equal(wantsScreen(q), false, q + ' 不该命中');
  }
  /* 视觉性问题（图标 / 颜色 / 布局）单独一路：它决定要不要那张缩略图。 */
  assert.equal(wantsVisual('这个图标什么意思'), true);
  assert.equal(wantsVisual('我这个报错是什么意思'), false, '报错问的是文字，不是画面');
});

test('SE-2 闸门：用户指屏幕 / 策略要见证 / 主动开口有新鲜观察 —— 才用；没授权一律不用', () => {
  assert.equal(gate({ query: '你看到什么' }).use, true);
  assert.equal(gate({ query: '你看到什么' }).why, 'user-asked-screen');
  assert.equal(gate({ query: '这个图标什么意思' }).wantVision, true);
  assert.equal(gate({ query: '今天几号' }).use, false);
  assert.equal(gate({ strategyId: 'witness' }).use, true);
  /* 主动开口：手里有新鲜观察才用，没有就不为了开口去现看（那是监视）。 */
  assert.equal(gate({ proactive: true, hasFreshObservation: true }).use, true);
  assert.equal(gate({ proactive: true, hasFreshObservation: false }).use, false);
  /* 没授权：任何理由都不成立。 */
  assert.equal(gate({ query: '你看到什么', observeGranted: false }).use, false);
  assert.equal(gate({ query: '你看到什么', observeGranted: false }).why, 'no-grant');
});

test('SE-3 证据按内容哈希缓存：同一屏重复问命中，换屏就是另一份', () => {
  let t = 1_000_000;
  const ev = createScreenEvidence({ now: () => t });
  assert.equal(ev.latest({ digest: 'd1', at: t }).hit, false, '没记过就是没有，不假装');
  ev.ingest({ digest: 'd1', exe: 'code.exe', uiaText: 'main.js 里有 3 处未使用变量', at: t });
  const a = ev.latest({ digest: 'd1', at: t + 1000 });
  assert.equal(a.hit, true);
  assert.equal(a.exact, true, '同一指纹 = 就是这一屏');
  assert.equal(a.freshness, 'hot');
  /* 换屏：不同 digest，精确命中失败，但可以退到「同一应用」的那份（标 exact=false）。 */
  const b = ev.latest({ digest: 'd2', exe: 'code.exe', at: t + 1000 });
  assert.equal(b.hit, true);
  assert.equal(b.exact, false, '不是这一屏的证据必须标出来');
  /* 三路证据各记各的，互不覆盖。 */
  ev.ingest({ digest: 'd1', ocrText: '错误码 E1024', at: t });
  const c = ev.latest({ digest: 'd1', at: t });
  assert.match(c.uiaText, /未使用变量/);
  assert.match(c.ocrText, /E1024/);
});

test('SE-4 新鲜度与拼装：热的就是当前的，旧了必须写明几秒前', () => {
  let t = 5_000_000;
  const ev = createScreenEvidence({ now: () => t });
  ev.ingest({ digest: 'dx', exe: 'wechat.exe', uiaText: '和张三的对话：明天几点开会', at: t });

  const hot = ev.resolveForChat({ query: '你看到什么', digest: 'dx', exe: 'wechat.exe', at: t + 1000 });
  assert.equal(hot.ready, true);
  assert.equal(hot.layer, 'uia');
  assert.equal(hot.needUia, false, '热的就不用再补');
  assert.ok(!/秒前/.test(hot.text), '热的证据不该带「几秒前」的免责');
  assert.deepEqual([...hot.plan], [], '完全不用再取');

  const warm = ev.resolveForChat({ query: '你看到什么', digest: 'dx', at: t + 10_000 });
  assert.equal(warm.freshness, 'warm');
  assert.match(warm.text, /约 10 秒前/);

  const stale = ev.resolveForChat({ query: '你看到什么', digest: 'dx', at: t + 60_000 });
  assert.equal(stale.freshness, 'stale');
  assert.match(stale.text, /60 秒前的画面，可能已经变了/);
  assert.equal(stale.needUia, true, '旧了就该补一次 UIA');

  const gone = freshnessOf(FRESHNESS.stale + 1);
  assert.equal(gone, 'gone');
});

test('SE-5 需要视觉时才标 needVision；三路都有时 UIA 为主、OCR 只补差', () => {
  const t = 9_000_000;
  const ev = createScreenEvidence({ now: () => t });
  /* 只交了 UIA + OCR（本地就能拿到的那两路），没有视觉描述 —— 这才是常见状态。 */
  ev.ingest({
    digest: 'dv', exe: 'chrome.exe', at: t,
    uiaText: '设置页：语言 = 简体中文', ocrText: '设置页：语言 = 简体中文',
  });
  const textQ = ev.resolveForChat({ query: '你看到什么', digest: 'dv', at: t });
  assert.equal(textQ.needVision, false);
  /* OCR 与 UIA 完全相同 → 不重复塞一遍（省 token）。 */
  assert.ok(!/补充/.test(textQ.text));

  const visQ = ev.resolveForChat({ query: '这个图标长什么样', digest: 'dv', at: t });
  assert.equal(visQ.needVision, true, '问画面长什么样、又没有视觉描述时必须标 needVision');
  /* 已经有视觉描述的那一屏，就不再重复要图（同一屏不花第二次钱）。 */
  ev.ingest({ digest: 'dv3', exe: 'chrome.exe', uiaText: '设置页', vlmText: '一个设置面板', at: t });
  assert.equal(ev.resolveForChat({ query: '这个图标长什么样', digest: 'dv3', at: t }).needVision, false);

  /* 只有视觉描述时，退化成用它 —— 仍然是文字，不是像素。 */
  ev.ingest({ digest: 'dv2', exe: 'game.exe', vlmText: '一个全屏游戏画面', at: t });
  const onlyVlm = ev.resolveForChat({ query: '你看到什么', digest: 'dv2', at: t });
  assert.equal(onlyVlm.layer, 'vlm');
  assert.match(onlyVlm.text, /一个全屏游戏画面/);
});

test('SE-6 什么都没读懂时不入库；快照里恒为 0 像素 / 0 落盘 / 0 模型', () => {
  const t = 11_000_000;
  const ev = createScreenEvidence({ now: () => t });
  const empty = ev.ingest({ digest: 'de', exe: 'x.exe', at: t });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'empty');
  assert.equal(ev.latest({ digest: 'de', at: t }).hit, false);

  ev.ingest({ digest: 'de', exe: 'x.exe', uiaText: 'hello', at: t });
  const snap = ev.snapshot();
  assert.equal(snap.imagesStored, 0);
  assert.equal(snap.persistent, false);
  assert.equal(snap.modelCalls, 0);
  assert.equal(snap.writes, 0);
  assert.ok(snap.entries >= 1);
});

test('SE-7 四条链路都真的接了：解析优先 + 说话选择性', () => {
  const b = read('bridge.mjs');
  /* 解析优先：证据进缓存、按指纹判「是不是这一屏」 */
  assert.match(b, /createScreenEvidence\(\)/);
  assert.match(b, /"\/api\/companion\/life\/observe\/evidence"/);
  assert.match(b, /if \(r && r\.digest\) lastScreenDigest = String\(r\.digest\)/);
  /* 说话选择性：门在接地处，理由写进代码 */
  assert.match(b, /screenEvidence\.gate\(\{/);
  assert.match(b, /strategy-witness|strategyId: st\.id/);
  /* 2026-11-16 收紧：读不到时按事实说「没读出文字」，不再给模型编「没有权限」的空间 */
  assert.match(b, /这一屏没读出可用文字/);
  assert.match(b, /不要说「没有权限 \/ 被锁在代码里/);
  /* 主动开口：只带 hot / warm 的证据 */
  assert.match(b, /function proactiveEvidence\(\)/);
  assert.match(b, /ev\.freshness !== 'hot' && ev\.freshness !== 'warm'/);

  const cm = read('desktop/companionMode.js');
  /* 解析成功 → 同时落证据缓存（一次解析两处落地） */
  assert.match(cm, /窗口|window\.post\('\/api\/companion\/life\/observe\/evidence'/);
  assert.match(cm, /uiaText: layer === 'uia'/);
  /* 发送前只在「证据旧了」时才补，够新就 0 等待 */
  assert.match(cm, /function evidenceStale\(\)/);
  assert.match(cm, /if \(!evidenceStale\(\)\)/);
  assert.match(cm, /Promise\.race\(\[warmEvidence\((?:t|text), urgent\)/);
  /* 三层阶梯仍然在，且视频类从 OCR 起手（来自 screenCadence） */
  assert.match(cm, /function tryOcr\(t\)/);
});
