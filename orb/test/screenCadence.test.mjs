/* 屏幕感知节奏 · 与前沿 Agent 桌宠对齐的回归锁（2026-11-13）
 *
 * 用户原话：「同步观察屏幕本应就和前沿 Agent 桌宠采用一样的技术方案。」
 * 前沿桌宠通行的三条：UIA→OCR→VLM 三层阶梯 / 事件驱动截屏 / per-app 感知哈希缓存。
 * 这里把三条都钉住，外加「人走开就不看」这条礼貌边界。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createScreenCadence, classifyApp, APP_PROFILES, CADENCE,
} from '../screenCadence.mjs';
import { createScreenAware } from '../screenAware.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

test('SC-1 应用分档：聊天快、IDE 慢、视频更慢，认不出落 other', () => {
  assert.equal(classifyApp('WeChat.exe').cls, 'chat');
  assert.equal(classifyApp('C:\\Program Files\\Tencent\\WeChat\\WeChat.exe').cls, 'chat');
  assert.equal(classifyApp('chrome.exe').cls, 'browser');
  assert.equal(classifyApp('Code.exe').cls, 'editor');
  assert.equal(classifyApp('WindowsTerminal.exe').cls, 'ide');
  assert.equal(classifyApp('PotPlayerMini64.exe').cls, 'media');
  assert.equal(classifyApp('weird-thing.exe').cls, 'other');
  /* 认不出 exe 时按标题兜底，兜不住才 other */
  assert.equal(classifyApp('', '微信').cls, 'chat');
  assert.equal(classifyApp('', '').cls, 'other');
  /* 档位关系：聊天重看间隔最短，视频最长 */
  assert.ok(APP_PROFILES.chat.seeTtlMs < APP_PROFILES.editor.seeTtlMs);
  assert.ok(APP_PROFILES.editor.seeTtlMs < APP_PROFILES.media.seeTtlMs);
});

test('SC-2 事件驱动：刚有输入就提频，久无输入降到最低，永不快过下限', () => {
  const c = createScreenCadence();
  const base = { exe: 'Code.exe', digest: 'h1', at: 10_000_000 };
  /* 刚有输入（idle=200ms）→ 用 ACTIVE_BEAT */
  const hot = c.plan({ ...base, idleMs: 200 });
  assert.equal(hot.justMoved, true);
  assert.equal(hot.reason, 'input-event');
  assert.equal(hot.delayMs, CADENCE.ACTIVE_BEAT_MS);
  /* 静止但没走开 → 用应用档位 */
  const mid = c.plan({ ...base, idleMs: 20_000, exe: 'chrome.exe', digest: 'h2' });
  assert.equal(mid.reason, 'app-beat');
  assert.equal(mid.delayMs, APP_PROFILES.browser.beatMs);
  /* 走开 5 分钟 → 降到最慢档 */
  const away = c.plan({ ...base, idleMs: 300_000, digest: 'h3' });
  assert.equal(away.reason, 'away');
  assert.equal(away.delayMs, CADENCE.AWAY_BEAT_MS);
  assert.equal(away.away, true);
  /* 任何档位都不允许快过下限，也不允许慢过上限 */
  for (const idleMs of [0, 500, 5_000, 60_000, 600_000]) {
    const p = c.plan({ ...base, idleMs, exe: 'weird.exe', digest: 'x' + idleMs });
    assert.ok(p.delayMs >= CADENCE.ACTIVE_BEAT_MS, '不得快过下限，idle=' + idleMs);
    assert.ok(p.delayMs <= CADENCE.SLOWEST_MS, '不得慢过上限，idle=' + idleMs);
  }
});

test('SC-3 per-app 感知哈希缓存：同应用同画面不重看，指纹变了立刻看', () => {
  const c = createScreenCadence();
  const t0 = 20_000_000;
  const first = c.plan({ exe: 'Code.exe', digest: 'aaa', changed: true, idleMs: 5000, at: t0 });
  assert.equal(first.describe, true);
  assert.equal(first.describeReason, 'first-see');
  /* 同一个应用、同一个指纹、还没到 TTL → 不看 */
  const dup = c.plan({ exe: 'Code.exe', digest: 'aaa', idleMs: 5000, at: t0 + 5_000 });
  assert.equal(dup.describe, false);
  assert.equal(dup.describeReason, 'cache-hit');
  /* 指纹变了 → 绕过 TTL 立刻看 */
  const changed = c.plan({ exe: 'Code.exe', digest: 'bbb', changed: true, idleMs: 5000, at: t0 + 6_000 });
  assert.equal(changed.describe, true);
  assert.equal(changed.describeReason, 'changed');
  /* 同一指纹但过了 TTL → 再看一次（画面可能自己变了，比如时钟 / 视频） */
  const ttl = c.plan({ exe: 'Code.exe', digest: 'bbb', idleMs: 5000, at: t0 + 6_000 + APP_PROFILES.editor.seeTtlMs + 1 });
  assert.equal(ttl.describe, true);
  assert.equal(ttl.describeReason, 'ttl-expired');
  const snap = c.snapshot();
  assert.equal(snap.perAppCache, true);
  assert.equal(snap.eventDriven, true);
  assert.deepEqual([...snap.ladder], ['uia', 'ocr', 'vlm']);
});

test('SC-4 人走开就不看内容；不同应用各自一套缓存，互不串味', () => {
  const c = createScreenCadence();
  const t0 = 30_000_000;
  c.plan({ exe: 'Code.exe', digest: 'aaa', changed: true, idleMs: 1000, at: t0 });
  /* 走开 5 分钟：即使指纹没变也不看，理由必须写 away 而不是 cache-hit */
  const away = c.plan({ exe: 'Code.exe', digest: 'aaa', idleMs: 300_000, at: t0 + 300_000 });
  assert.equal(away.describe, false);
  assert.equal(away.describeReason, 'away');
  /* 换应用（切到微信）：独立缓存 → 该看 */
  const other = c.plan({ exe: 'WeChat.exe', digest: 'aaa', changed: true, idleMs: 1000, at: t0 + 301_000 });
  assert.equal(other.describe, true);
  assert.equal(other.appClass, 'chat');
  assert.equal(other.layer, 'uia');
  /* 视频类应用在「画面在变」时用 OCR 起手：画面一直在动，UIA 往往拿不到文字 */
  const media = c.plan({ exe: 'PotPlayerMini64.exe', digest: 'zzz', changed: true, idleMs: 1000, at: t0 + 302_000 });
  assert.equal(media.appClass, 'media');
  assert.equal(media.layer, 'ocr');
});

test('SC-5 帧判定带感知哈希：digest 稳定、随画面变，且不含像素', () => {
  const w = 32, h = 18;
  const frame = (fill) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      buf[i * 4] = fill; buf[i * 4 + 1] = fill; buf[i * 4 + 2] = fill; buf[i * 4 + 3] = 255;
    }
    return buf;
  };
  const sa = createScreenAware({ granted: () => true, clock: () => 1000 });
  const a = sa.observe({ bgra: frame(10), w, h, at: 1000 });
  assert.equal(typeof a.digest, 'string');
  assert.equal(a.digest.length, 16);
  /* 同一张图 → 同一个 digest（唯一性靠它，不考稳定性就白搭） */
  const sa2 = createScreenAware({ granted: () => true, clock: () => 2000 });
  const b = sa2.observe({ bgra: frame(10), w, h, at: 2000 });
  assert.equal(a.digest, b.digest);
  /* 换一张 → digest 必须变 */
  const sa3 = createScreenAware({ granted: () => true, clock: () => 3000 });
  const c1 = sa3.observe({ bgra: frame(200), w, h, at: 3000 });
  assert.notEqual(a.digest, c1.digest);
  /* digest 是摘要，不可能还原成像素：长度固定 16 且只含十六进制 */
  assert.match(a.digest, /^[0-9a-f]{16}$/);
});

test('SC-6 四条链路都真的接了：桥端点 / 主进程 IPC / preload / 渲染层', () => {
  const bridge = read('bridge.mjs');
  assert.match(bridge, /createScreenCadence\(\)/);
  assert.match(bridge, /"\/api\/companion\/life\/observe\/plan"/);
  assert.match(bridge, /cadence: screenCadence\.snapshot\(\)/);
  assert.match(bridge, /screenCadence\.noted\(/);

  const main = read('desktop/main.js');
  assert.match(main, /safeHandle\("input-idle-ms"/);
  assert.match(main, /powerMonitor\.getSystemIdleTime\(\)/);
  assert.match(main, /safeHandle\("screen-app-info"/);
  assert.match(main, /safeHandle\("screen-ocr-text"/);

  const preload = read('desktop/preload.js');
  assert.match(preload, /inputIdleMs: \(\) => ipcRenderer\.invoke\("input-idle-ms"\)/);
  assert.match(preload, /screenAppInfo: \(\) => ipcRenderer\.invoke\("screen-app-info"\)/);
  assert.match(preload, /screenOcrText: \(opts\) => ipcRenderer\.invoke\("screen-ocr-text"/);

  const cm = read('desktop/companionMode.js');
  assert.match(cm, /function probeIdle\(\)/);
  assert.match(cm, /function probeApp\(\)/);
  assert.match(cm, /function askPlan\(at, changed, boost\)/);
  assert.match(cm, /\/api\/companion\/life\/observe\/plan/);
  assert.match(cm, /function tryOcr\(t\)/);
  /* 旧实现是固定 4 秒一帧；现在节拍必须由桥裁定 */
  assert.ok(!/Date\.now\(\) < boostUntil \? SCREEN_BOOST_MS : SCREEN_IDLE_MS/.test(cm),
    '不允许退回固定间隔截屏');
  assert.match(cm, /var delay = plan \? Number\(plan\.delayMs\)/);
});

test('SC-7 打包闭包登记：screenCadence.mjs 必须随包发布', () => {
  const p = read('pack.cjs');
  assert.ok(p.includes("'screenCadence.mjs'"), 'screenCadence.mjs 必须进打包闭包');
});
