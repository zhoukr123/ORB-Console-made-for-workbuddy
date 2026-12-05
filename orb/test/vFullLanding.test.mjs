/* 全量落地收尾契约：V-01/V-02/V-03 接进 vidx 文档链路、V-06 批量票与
 * 「未知不算成功」、V-07 只读 descriptor 登记、桥 ops 与打包闭包。
 *
 * 这里刻意直接调用 vidx._compose 的真函数，而不是只 grep 源码字符串 ——
 * 断言「生成出来的 timeline.md 里真的没有台词段」比断言「代码里有 if」强得多。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createActionTicket, batchTicketParams, paramsHash, RISK, CHANNEL, CODE } from '../actionTicket.mjs';
import { quoteText, replayDecision } from '../evidencePipeline.mjs';
import { registrationReport, noRuntimeInjection, DESCRIPTORS } from '../videoPluginDescriptors.mjs';
import { judgeSpeech, checkOrder, VERDICT } from '../audioGate.mjs';

const require = createRequire(import.meta.url);
const vidx = require('../desktop/vidx.js');
const { buildIndex, buildTimeline } = vidx._compose;
const ROOT = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const BRIDGE = read('bridge.mjs');
const PACK = read('pack.cjs');
const VIDX = read('desktop/vidx.js');

const META = { durationSec: 10, width: 640, height: 360, fps: 30, videoCodec: 'hevc', hasAudio: false };
const FRAMES = [{ t: 0, file: 'f00000.jpg', w: 640, h: 360 }, { t: 5, file: 'f00001.jpg', w: 640, h: 360 }];
const NO_TRANSCRIPT = { ok: false, segments: [] };
const MEASURE = {
  available: true, source: 'frames.json (PyAV frame.time)', eventCount: 2, kind: 'measured', fallback: false,
  lines: ['- 量测：frames.json (PyAV frame.time)，共 2 个事件（本地零 token）', '- 0s frame', '- 5s frame'],
};
const UNAVAILABLE = {
  available: false, source: null, eventCount: 0, kind: 'unavailable', fallback: true,
  lines: ['- 量测：measure: unavailable', '- 时间：我没有可读信息（固定间隔抽帧仅作导航，不作为可引用时刻）'],
};

/* ---------------- V-01：时间真源 ---------------- */
test('VW-1 buildTimeline 量测可用：写时间真源段，不出现模型推断时刻', () => {
  const out = buildTimeline({ meta: META, frames: FRAMES, transcript: NO_TRANSCRIPT, measure: MEASURE });
  assert.match(out, /## 量测（时间真源）/);
  assert.match(out, /frames\.json \(PyAV frame\.time\)/);
  assert.equal(out.includes('模型估'), false);
});

test('VW-2 量测不可用：明确 measure: unavailable 与「我没有可读信息」', () => {
  const out = buildTimeline({ meta: META, frames: FRAMES, transcript: NO_TRANSCRIPT, measure: UNAVAILABLE });
  assert.match(out, /measure: unavailable/);
  assert.match(out, /我没有可读信息/);
  assert.match(out, /仅作导航，不作为可引用时刻/);
});

test('VW-3 buildIndex 量测可用 / 不可用两种口径都如实写', () => {
  const job = { key: 'k1', title: '测试片', epoch: 0, reviewed: false };
  const ok = buildIndex({ job, meta: META, frames: FRAMES, interval: 5,
    transcript: NO_TRANSCRIPT, origin: 'https://example.com/v', measure: MEASURE });
  assert.match(ok, /- 量测：可用（frames\.json \(PyAV frame\.time\)/);
  assert.match(ok, /时间只信量测，固定间隔抽帧仅作导航/);
  const bad = buildIndex({ job, meta: META, frames: FRAMES, interval: 5,
    transcript: NO_TRANSCRIPT, origin: 'https://example.com/v', measure: UNAVAILABLE });
  assert.match(bad, /- 量测：measure: unavailable/);
  assert.match(bad, /我没有可读信息/);
});

test('VW-4 run() 把 frames.json 的 PyAV frame.time 写成 measure.json 时间真源', () => {
  assert.match(VIDX, /source: "frames\.json \(PyAV frame\.time\)"/);
  assert.match(VIDX, /events: \(fr\.frames \|\| \[\]\)\.map\(\(f\) => \(\{ at: f\.t, kind: "frame", value: null \}\)\)/);
  assert.match(VIDX, /writeJson\(path\.join\(dir, "measure\.json"\)/);
  assert.match(VIDX, /gate\.mm\.authorityOf\("measure"\)/);
});

test('VW-5 动态 import 相对路径在开发态与打包态一致，且模块已登记进 BRIDGE_LOCAL', () => {
  assert.match(VIDX, /import\("\.\.\/measureManifest\.mjs"\)/);
  assert.match(VIDX, /import\("\.\.\/audioGate\.mjs"\)/);
  const local = PACK.slice(PACK.indexOf('const BRIDGE_LOCAL'), PACK.indexOf('/* 随包释放'));
  for (const m of ['measureManifest.mjs', 'audioGate.mjs', 'videoPluginDescriptors.mjs']) {
    assert.ok(local.includes("'" + m + "'"), '漏登记: ' + m);
  }
});

/* ---------------- V-03：声学门 ---------------- */
test('VW-6 声学门排在台词回顾之前；顺序反了直接拒', () => {
  assert.equal(checkOrder(['audio-probe', 'transcript-review']).ok, true);
  const bad = checkOrder(['transcript-review', 'audio-probe']);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'probe-after-review');
  assert.match(VIDX, /gate\.ag\.checkOrder\(\["audio-probe", "transcript-review"\]\)/);
  assert.ok(VIDX.indexOf('gate.ag.checkOrder') < VIDX.indexOf('await reviewTranscript'),
    '声学门必须在 reviewTranscript 调用之前');
});

test('VW-7 没有声学 probe 时判 unknown，不误判幻觉、不改变原行为', () => {
  const v = judgeSpeech({ probeAvailable: false });
  assert.equal(v.verdict, VERDICT.UNKNOWN);
  assert.equal(v.code, 'probe-unavailable');
  assert.equal(v.speechLikely, false);
});

test('VW-8 幻觉签名（重复模板句 / no_speech 偏高）判 hallucination 并阻断台词段', () => {
  const v = judgeSpeech({ probeAvailable: true, vadSegments: [], forcedSegments: [
    { text: '请订阅我的频道' }, { text: '请订阅我的频道' }, { text: '请订阅我的频道' },
  ], noSpeechAvg: 0.62 });
  assert.equal(v.verdict, VERDICT.HALLUCINATION);
  const tr = { ok: true, unverified: true, segments: [{ start: 0, end: 2, text: '请订阅我的频道' }] };
  const out = buildTimeline({ meta: META, frames: FRAMES, transcript: tr, measure: MEASURE });
  assert.match(out, /不提供可引用台词/);
  assert.equal(out.includes('台词：请订阅我的频道'), false, '未证实的台词不得进 timeline');
});

test('VW-9 ASR 回包只透传可选 acousticProbe，不凭空造 VAD 数据', () => {
  assert.match(VIDX, /acousticProbe: \(j\.acousticProbe && typeof j\.acousticProbe === "object"\) \? j\.acousticProbe : null/);
  assert.match(VIDX, /probeAvailable: Boolean\(ap\)/);
  assert.match(VIDX, /transcript\.unverified = true/);
});

/* ---------------- V-02：图版文字拒引 ---------------- */
test('VW-10 图版文字一律不可引用；可引用文字必须带 region + guarded + digest', () => {
  const grid = quoteText({ source: 'grid', region: '0,0,10,10', guarded: true, digest: 'abc', text: '小字' });
  assert.equal(grid.quotable, false);
  assert.equal(grid.code, 'visual-only');
  assert.equal(grid.text, '');
  assert.equal(quoteText({ source: 'ocr.guarded', region: 'r', guarded: false, digest: 'd' }).quotable, false);
  assert.equal(quoteText({ source: 'ocr.guarded', region: 'r', guarded: true }).quotable, false);
  const ok = quoteText({ source: 'ocr.guarded', region: 'r', guarded: true, digest: 'd', text: '小字' });
  assert.equal(ok.quotable, true);
  assert.equal(ok.text, '小字');
});

/* ---------------- V-06：批量票 ---------------- */
const items = (over = {}) => [
  { kind: 'tab.open', params: { url: 'https://a.example/1' }, source: 'video', risk: RISK.ONCE, policyEpoch: 'e1' },
  { kind: 'tab.open', params: { url: 'https://a.example/2' }, source: 'video', risk: RISK.ONCE, policyEpoch: 'e1' },
  { kind: 'tab.open', params: { url: 'https://a.example/3' }, ...over, source: 'video', risk: RISK.ONCE, policyEpoch: 'e1' },
];

test('BT-1 同来源/同风险/同 epoch 合成一张票，三项参数各带独立哈希', () => {
  const b = batchTicketParams(items());
  assert.equal(b.ok, true);
  assert.equal(b.params.count, 3);
  assert.equal(b.hashes.length, 3);
  assert.equal(new Set(b.hashes).size, 3, '三项参数不同，哈希不得相同');
  assert.equal(b.hashes[0], paramsHash({ url: 'https://a.example/1' }));
  assert.match(b.scopeNote, /不扩大单次授权范围/);
});

test('BT-2 来源/风险/epoch 任一不同都拒，空数组也拒', () => {
  assert.equal(batchTicketParams([]).code, 'batch-empty');
  const diff = (k, v) => {
    const a = items();
    a[1][k] = v;
    return batchTicketParams(a).code;
  };
  assert.equal(diff('source', 'other'), 'batch-source-mismatch');
  assert.equal(diff('risk', RISK.NEVER), 'batch-risk-mismatch');
  assert.equal(diff('policyEpoch', 'e2'), 'batch-epoch-mismatch');
});

test('BT-3 issueBatch 走同一套核票语义：执行参数只从票存根取，逐项哈希可校验', () => {
  const t = createActionTicket({ now: () => 1000, random: () => 'fixed' });
  const r = t.issueBatch({ items: items(), sessionId: 's1', at: 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.batch.count, 3);
  assert.equal(r.ticket.paramsInTicket, false, '票里不许带执行参数');
  const v = t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1', at: 1000 });
  assert.equal(v.ok, true);
  const batch = v.action.params.batch;
  assert.equal(batch.length, 3);
  for (let i = 0; i < 3; i += 1) assert.equal(batch[i].hash, r.batch.hashes[i]);
});

test('BT-4 批量票同样拒绝改参数 / 重放 / 换会话', () => {
  const t = createActionTicket({ now: () => 1000, random: () => 'fixed' });
  const r = t.issueBatch({ items: items(), sessionId: 's1', at: 1000 });
  const wrong = t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1',
    params: { batch: [{ url: 'https://evil.example' }] }, at: 1000 });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, CODE.PARAMS);
  const ok = t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1', at: 1000 });
  assert.equal(ok.ok, true);
  assert.equal(t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1', at: 1000 }).code, CODE.USED);
});

test('RP-1 未知 / 超时 / 缺返回值一律不算成功，且 replay 恒 false', () => {
  for (const row of [
    { effectState: 'unknown', hasReturnValue: true },
    { effectState: 'succeeded', timedOut: true, hasReturnValue: true },
    { effectState: 'succeeded', hasReturnValue: false },
    { effectState: 'succeeded', hasReturnValue: true },
  ]) {
    const d = replayDecision(row);
    assert.equal(d.replay, false, '任何状态都不自动重放写动作');
  }
  assert.equal(replayDecision({ effectState: 'unknown', hasReturnValue: true }).succeeded, false);
  assert.equal(replayDecision({ effectState: 'succeeded', timedOut: true, hasReturnValue: true }).code, 'timeout');
  assert.equal(replayDecision({ effectState: 'succeeded', hasReturnValue: false }).code, 'missing-return');
  assert.equal(replayDecision({ effectState: 'succeeded', hasReturnValue: true }).succeeded, true);
});

/* ---------------- V-07：只读 descriptor ---------------- */
test('PD-1 三个 descriptor 全部只读：零执行句柄、四条不变量不松', () => {
  const r = registrationReport();
  assert.equal(r.count, 3);
  assert.equal(r.runtimeHandles, 0);
  assert.equal(r.allReadOnly, true);
  assert.deepEqual(r.invariant, {
    noRuntimeCodeInjection: true, noBundledCliOrRuntime: true,
    pluginPackLimitsUntouched: true, pauseDoStopUntouched: true,
  });
  for (const d of DESCRIPTORS) {
    assert.equal(d.executable, false);
    assert.equal(d.entry, null);
    assert.equal(d.runtimeBundled, false);
  }
});

test('PD-2 noRuntimeInjection 抓得住夹带运行时字段的 descriptor', () => {
  assert.equal(noRuntimeInjection(DESCRIPTORS[0]).ok, true);
  assert.equal(noRuntimeInjection({ ...DESCRIPTORS[0], src: 'plugin/index.js' }).ok, false);
  assert.equal(noRuntimeInjection({ ...DESCRIPTORS[0], entry: 'main.js' }).ok, false);
  assert.equal(noRuntimeInjection({ ...DESCRIPTORS[0], executable: true }).ok, false);
});

test('PD-3 许可证与依赖闭包如实登记，不把 NOASSERTION 写成「确定 MIT」', () => {
  const vwp = DESCRIPTORS.find((d) => d.id === 'video-watch-plus');
  assert.match(vwp.license, /NOASSERTION/);
  assert.equal(vwp.licenseGrade, 'B');
  const dwt = DESCRIPTORS.find((d) => d.id === 'dsh-watch-together');
  assert.ok(dwt.dependencies.length >= 3, '依赖闭包不得写成「一个工具」');
  assert.ok(dwt.dropped.some((x) => x.includes('心跳')), '常驻心跳上报必须列为不照搬');
});

/* ---------------- 桥 ops 与只读授权表 ---------------- */
test('BR-1 新增动作都接进 /api/ops，签票类动作刻意不进只读表', () => {
  for (const a of ['action.issueBatch', 'action.batchParams', 'evidence.replay',
    'plugin.descriptors', 'plugin.descriptorList']) {
    assert.match(BRIDGE, new RegExp('case "' + a.replace(/\./g, '\\.') + '"'));
  }
  assert.ok(BRIDGE.includes('const COMPANION_READ_OPS'));
  const ro = BRIDGE.slice(BRIDGE.indexOf('const COMPANION_READ_OPS'), BRIDGE.indexOf('const COMPANION_MEMORY_OPS'));
  for (const a of ['evidence.replay', 'action.batchParams', 'plugin.descriptors', 'plugin.descriptorList']) {
    assert.ok(ro.includes('"' + a + '"'), '只读动作漏登记: ' + a);
  }
  assert.equal(ro.includes('"action.issueBatch"'), false, '签票改内存，不能冒充只读');
});
