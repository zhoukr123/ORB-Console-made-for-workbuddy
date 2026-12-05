/* 助理模式反应速度（2026-11-16）
 *
 * 背景：伙伴模式此前做了六项提速（TTFT 埋点 / 轻预热 / 进态预热 / prefill 账 /
 * 授权态前置 / 接地段截断）。用户要求「照用到助理模式，但保证回答精确性」。
 *
 * 这里把「照搬了什么」和「刻意不照搬什么」都锁死：
 *   能搬的：预热、埋点、账目 —— 它们只改变「固定开销付在什么时候」，不改变喂给模型的内容；
 *   不能搬的：历史裁剪、上下文截断、模型降级 —— 那是拿精度换速度。
 * 本文件同时充当红线：# 若有人为了再快一点去裁 task 或截输出，AL-4 会直接挂。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const cmp = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');

const prewarmEp = (() => {
  const i = bridge.indexOf('url.pathname === "/api/wb-prewarm"');
  return bridge.slice(i, i + 1400);
})();
const runWb = bridge.slice(bridge.indexOf('async function runWorkbuddy'),
  bridge.indexOf('async function spawnOnceStream'));
/* 注意定义顺序：spawnOnceStream 在 3390 附近，spawnOnce 在 4410 附近。
   用「起点 + 固定长度」而不是「起点到另一个函数名」，否则会切出空串把断言误报成不存在。 */
const streamIdx = bridge.indexOf('function spawnOnceStream(');
const stream = bridge.slice(streamIdx, streamIdx + 14000);
const onceIdx = bridge.indexOf('async function spawnOnce(');
const once = bridge.slice(onceIdx, onceIdx + 12000);
assert.ok(streamIdx > 0 && onceIdx > streamIdx, '两个 CLI 出口的定义位置变了，切片需要更新');

test('AL-1 助理态预热走 light：提速不能靠偷偷调模型花积分', () => {
  assert.match(prewarmEp, /const wantLight = ro \|\| \(body && body\.light === true\);/,
    '只读或显式 light 才走轻预热');
  assert.match(prewarmEp, /if \(wantLight\) prewarmCliLight\(false\);/);
  assert.match(prewarmEp, /else prewarmCli\(false\);/, '默认行为不变，避免破坏既有调用方');
  /* 面板四个助理态触发点必须都带 light。 */
  assert.match(panel, /warm: \(\) => \{ try \{ post\('\/api\/wb-prewarm', \{ light: true \}\)/,
    'prefetch 的 warm 要 light');
  assert.match(panel, /post\('\/api\/wb-prewarm', \{ light: true \}\)\.catch\(\(\) => \{\}\);\s*\n\}\); \} catch \{\}/,
    '面板唤出要 light');
  assert.match(cmp, /window\.post\('\/api\/wb-prewarm', \{ light: true \}\)/,
    '切到助理态要有一次轻预热');
});

test('AL-6 自动预热零积分：启动 / 切形态 / 打字都不许触发 -p ok 计费', () => {
  /* 真机 2026-11-18：启动 8s 后完整预热扣 4.60，伙伴态下放能力后打字每 3 分钟
     各扣一笔（10:57 / 11:00，均 CLI / hy4 / "ok"）。三处自动触发一律改轻预热。 */
  const bootSlice = bridge.slice(bridge.indexOf('后台 CLI 预热：延迟 8s'),
    bridge.indexOf('后台 CLI 预热：延迟 8s') + 900);
  assert.doesNotMatch(bootSlice, /setTimeout\(prewarmCli,/,
    '启动兜底不许再用完整预热（会 -p ok 扣积分）');
  assert.match(bootSlice, /setTimeout\(\(\) => prewarmCliLight\(false\), 8000\)/,
    '启动兜底必须是轻预热');

  /* 面板侧所有 /api/wb-prewarm 自动请求都要显式 light:true，不许空 body。
     （端点本身保留空 body → 完整预热，供需要模型侧热连接的手动调用方使用。） */
  const allPrewarmCalls = (txt) => {
    const out = [];
    const re = /(?:window\.)?post\('\/api\/wb-prewarm',\s*([^)]*)\)/g;
    let m;
    while ((m = re.exec(txt))) out.push(m[1].trim());
    return out;
  };
  for (const [name, txt] of [['companionMode.js', cmp], ['panel.html', panel]]) {
    const calls = allPrewarmCalls(txt);
    assert.ok(calls.length > 0, name + ' 应有预热点');
    for (const arg of calls) {
      assert.match(arg, /light:\s*true/, name + ' 的自动预热必须是 light：实际=' + arg);
    }
  }
});

test('AL-2 派活前兜底轻预热：第一单不再吃满冷启动', () => {
  assert.ok(runWb.includes('prewarmCliLight(false);'), '派活入口要兜底预热');
  const i = runWb.indexOf('prewarmCliLight(false);');
  const j = runWb.indexOf('spawnOnce');
  assert.ok(i >= 0, '找不到兜底预热');
  /* 兜底必须在真正 spawn 之前 —— 顺序错了就白做。 */
  assert.ok(runWb.indexOf('prewarmCliLight(false);') < runWb.indexOf('await spawnOnceStream(curTask'),
    '预热必须在起子进程之前');
  void j;
});

test('AL-3 助理模式有 prefill 账：慢的时候能分清「题面大」还是「模型在想」', () => {
  assert.match(runWb, /\[wb\] task 字符=/, '要记 task 字符数');
  assert.match(runWb, /envHint=/, '要记是否加了 append-system-prompt');
  assert.match(runWb, /effort=/, '要记 effort 档');
  /* 记的是字符数而不是内容：日志里不该出现任务原文。 */
  assert.ok(!/log\("\[wb\] task 字符=" \+ String\(task \|\| ""\)\.slice/.test(runWb),
    '只记长度，不记内容');
});

test('AL-4 精度红线：不裁 task、不截输出、不降级模型', () => {
  /* ① 任务原文必须原样进 -p。裁了就是「问得少答得偏」，这是拿精度换速度。 */
  assert.match(once, /"-p", task,/, 'spawnOnce 必须原样传 task');
  assert.match(stream, /"-p", task,/, 'spawnOnceStream 必须原样传 task');
  for (const seg of [once, stream]) {
    assert.doesNotMatch(seg, /"-p",\s*task\s*\.slice\(/, '不许对 task 做 slice');
    assert.doesNotMatch(seg, /"-p",\s*String\(task\)\.slice/, '不许对 task 转字符串再截');
  }

  /* ② 输出缓冲不能为了省内存调小 —— 长回答会被半路砍掉，那是硬伤。 */
  assert.match(stream, /MAX_BYTES = 32 \* 1024 \* 1024/, '增量输出上限保持 32MB');
  assert.match(once, /maxBuffer: 8 \* 1024 \* 1024/, '整段输出上限保持 8MB');

  /* ③ 不许有「为了提速降模型 / 降 effort」的隐式分支。 */
  assert.doesNotMatch(runWb, /FAST_MODEL|LOW_EFFORT_MODEL/, '不许有「快模型」切换分支');
  assert.doesNotMatch(runWb, /--effort",\s*"low"/, '不许默认把 effort 压到 low');
  assert.match(once, /\.\.\.\(\(model \|\| WB_MODEL\)\.trim\(\) \? \["--model", \(model \|\| WB_MODEL\)\.trim\(\)\] : \[\]\)/,
    '模型只由调用方与默认值决定');

  /* ④ 助理模式没有「接地段截断」这类机制，也不许移植过来。 */
  assert.doesNotMatch(runWb, /GROUNDING_MAX|历史裁到最近 4 句/, '助理模式不做上下文截断');
});

test('AL-5 助理模式本来就有首字节埋点，别重复造一套', () => {
  assert.match(stream, /let firstByteMs = 0;/, '流式要有首字节计时');
  assert.match(stream, /\[wb\] 首字节/, '首字节要落日志');
  assert.match(stream, /\[wb\] 结束 .*首字节/, '结束时要报首字节与总耗时');
});
