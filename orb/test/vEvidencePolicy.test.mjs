/* V 系列证据纪律契约测试：三路互校 / 裁切读字 / 声学门 / 时间真源 / 播放位置 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GRADE, NO_INFO, gradeEvidence, quoteText, arbitrate, gateOrder,
  buildEvidenceBlock, createEvidencePipeline,
} from '../evidencePipeline.mjs';
import { CODE, VERDICT, judgeSpeech, checkOrder, createAudioGate } from '../audioGate.mjs';
import { UNAVAILABLE, KIND, parseProbe, timeFromManifest, buildTimeline, authorityOf, createMeasureManifest } from '../measureManifest.mjs';
import { SOURCE_STATE, numOrNull, normalizeSample, isFresh, sourceState, asContext, createWatchPosition } from '../watchPosition.mjs';

/* ---------- evidencePipeline ---------- */
test('EP-1 图版文字一律不采信，即使字段齐全', () => {
  for (const s of ['grid.png', 'sheet_01.png', 'storyboard', 'thumbnail']) {
    const q = quoteText({ source: s, region: '0,0,10,10', guarded: true, digest: 'd', text: '假字' });
    assert.equal(q.quotable, false, s);
    assert.equal(q.code, 'visual-only');
    assert.equal(q.text, '');
  }
});

test('EP-2 可引用文字必须同时有 region / guarded / digest', () => {
  const base = { source: 'ocr.guarded', text: '真相', region: '0,980,1920,100', guarded: true, digest: 'abc' };
  assert.equal(quoteText(base).quotable, true);
  assert.equal(quoteText({ ...base, region: null }).code, 'missing-region');
  assert.equal(quoteText({ ...base, guarded: false }).code, 'not-guarded');
  assert.equal(quoteText({ ...base, digest: '' }).code, 'missing-digest');
});

test('EP-3 证据定级：可复现源码 A / 转述 C，且永不进指令位', () => {
  assert.equal(gradeEvidence({ source: 'measure.json', digest: 'd' }).grade, GRADE.A);
  assert.equal(gradeEvidence({ source: '视频字幕' }).grade, GRADE.C);
  const g = gradeEvidence({ source: 'ocr.guarded', digest: 'd' });
  assert.equal(g.asInstruction, false);
  assert.equal(g.priority, 'external-data');
  assert.equal(g.quotable, true);
});

test('EP-4 三路互校：时间信量测、文字信裁切、台词信过了声学门的音轨', () => {
  const r = arbitrate({
    measure: { frameTime: 3.2 },
    visual: { source: 'ocr.guarded', region: 'r', guarded: true, digest: 'd', text: '字幕原文' },
    audio: { speechLikely: true, text: '说了什么' },
  });
  assert.equal(r.time, 3.2);
  assert.equal(r.timeSource, 'manifest');
  assert.equal(r.text, '字幕原文');
  assert.equal(r.textSource, 'crop-read');
  assert.equal(r.speechSource, 'audio-gated');
});

test('EP-5 三路都无证写「我没有可读信息」，不推断时刻', () => {
  const r = arbitrate({});
  assert.equal(r.empty, true);
  assert.equal(r.note, NO_INFO);
  assert.equal(r.time, null);
  assert.equal(r.text, '');
});

test('EP-6 图版文字与未过声学门的台台词不进互校结果', () => {
  const r = arbitrate({ visual: { source: 'sheet', text: '编的' }, audio: { speechLikely: false, text: '模板句' } });
  assert.equal(r.text, '');
  assert.equal(r.speech, '');
  assert.equal(r.timeSource, 'none');
});

test('EP-7 确定性 Gate 必须在模型之前', () => {
  assert.equal(gateOrder([{ kind: 'gate' }, { kind: 'model' }]).ok, true);
  assert.equal(gateOrder([{ kind: 'model' }, { kind: 'gate' }]).code, 'gate-after-model');
  assert.equal(gateOrder([{ kind: 'model' }]).ok, false);
});

test('EP-8 证据块只收 A 档可引用条目，900 字符截断并标记', () => {
  const row = (i) => ({ source: 'ocr.guarded', region: 'r' + i, guarded: true, digest: 'd' + i, frameTime: i, grade: 'A' });
  const rows = Array.from({ length: 40 }, (_, i) => row(i));
  rows.push({ source: 'sheet', region: 'x', guarded: true, digest: 'd', grade: 'A' });
  rows.push({ source: '视频字幕', grade: 'C' });
  const b = buildEvidenceBlock(rows);
  assert.ok(b.chars <= 900);
  assert.equal(b.truncated, true);
  assert.ok(b.skipped >= 2);
  assert.ok(b.block.includes('[证据快照'));
});

test('EP-9 createEvidencePipeline 统计与 refused 计数', () => {
  const p = createEvidencePipeline();
  p.grade({ source: 'measure.json' });
  p.quote({ source: 'grid' });
  p.arbitrate({});
  const s = p.stats();
  assert.equal(s.graded, 1);
  assert.equal(s.refused, 1);
  assert.equal(s.arbitrated, 1);
});

/* ---------- audioGate ---------- */
test('AG-1 probe 不可用时判 unknown，不拿「文本非空」当有人声', () => {
  const r = judgeSpeech({ probeAvailable: false, vadSegments: [{ text: '编的' }] });
  assert.equal(r.verdict, VERDICT.UNKNOWN);
  assert.equal(r.speechLikely, false);
  assert.equal(r.code, CODE.DEGRADED);
});

test('AG-2 VAD 与强制模式都空 → 幻觉', () => {
  assert.equal(judgeSpeech({ vadSegments: [], forcedSegments: [] }).code, CODE.BOTH_EMPTY);
});

test('AG-3 VAD 无输出 + no_speech 均值高 → 幻觉', () => {
  const r = judgeSpeech({ vadSegments: [], forcedSegments: [{ text: 'a' }], noSpeechAvg: 0.6 });
  assert.equal(r.code, CODE.VAD_EMPTY);
  assert.equal(r.verdict, VERDICT.HALLUCINATION);
});

test('AG-4 时间窗不重叠但模板句重复 → 幻觉签名', () => {
  const r = judgeSpeech({ vadSegments: [{ text: 'x' }],
    forcedSegments: [{ text: '同一句' }, { text: '同一句' }, { text: '同一句' }], noSpeechAvg: 0.1 });
  assert.ok([CODE.TEMPLATE, CODE.NOSPEECH].includes(r.code));
  assert.equal(r.speechLikely, false);
  assert.ok(r.uniqueRatio < 0.5);
});

test('AG-5 VAD 有输出且文本多样 → 可信', () => {
  const r = judgeSpeech({ vadSegments: [{ text: 'x' }, { text: 'y' }],
    forcedSegments: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], noSpeechAvg: 0.08 });
  assert.equal(r.verdict, VERDICT.LIKELY);
  assert.equal(r.speechLikely, true);
});

test('AG-6 声学侦察判音乐/静音且 VAD 无输出 → 幻觉', () => {
  const r = judgeSpeech({ acousticKind: '音乐为主', vadSegments: [], forcedSegments: [{ text: 'a' }, { text: 'b' }] });
  assert.equal(r.verdict, VERDICT.HALLUCINATION);
});

test('AG-7 声学门必须排在台词复核之前', () => {
  assert.equal(checkOrder(['audio-probe', 'transcript-review']).ok, true);
  assert.equal(checkOrder(['transcript-review', 'audio-probe']).code, 'probe-after-review');
});

test('AG-8 createAudioGate 统计幻觉与未知', () => {
  const g = createAudioGate();
  g.judge({ vadSegments: [], forcedSegments: [] });
  g.judge({ probeAvailable: false });
  assert.deepEqual(g.stats(), { judged: 2, hallucinations: 1, unknowns: 1 });
});

/* ---------- measureManifest ---------- */
test('MM-1 量测不可用必须标 unavailable，不补假数据', () => {
  const r = parseProbe({ available: false });
  assert.equal(r.ok, false);
  assert.equal(r.note, UNAVAILABLE);
  assert.equal(r.events.length, 0);
});

test('MM-2 probe 事件按时间升序，缺字段不编', () => {
  const r = parseProbe({ events: [{ at: 10, kind: 'cut' }, { at: 1, kind: 'silence' }, { bad: 1 }], source: 'measure.json' });
  assert.equal(r.events.length, 2);
  assert.equal(r.events[0].at, 1);
  assert.equal(r.events[1].at, 10);
});

test('MM-3 时间只信 manifest，查不到就拒', () => {
  const m = { tiles: [{ at: 3.2, sheet: 's1' }] };
  assert.equal(timeFromManifest(m, 3.2).ok, true);
  assert.equal(timeFromManifest(m, 9.9).code, 'not-in-manifest');
  assert.equal(timeFromManifest(m, null).code, 'bad-frame-time');
});

test('MM-4 timeline 降级时绝不让模型猜时刻', () => {
  const t = buildTimeline({ probe: { available: false } });
  assert.equal(t.kind, KIND.UNAVAILABLE);
  assert.equal(t.fallback, true);
  assert.equal(t.modelGuessedTime, false);
  assert.ok(t.lines.some((l) => l.includes(UNAVAILABLE)));
});

test('MM-5 量测路只回答时间结构，不回答文字内容', () => {
  const a = authorityOf('measure');
  assert.equal(a.answers, 'time-and-structure');
  assert.equal(a.quotableText, false);
  assert.equal(authorityOf('visual').quotableText, true);
});

test('MM-6 createMeasureManifest 统计不可用与拒时', () => {
  const m = createMeasureManifest();
  m.parse({ available: false });
  m.time({}, 5);
  assert.equal(m.stats().unavailable, 1);
  assert.equal(m.stats().refusedTimes, 1);
});

/* ---------- watchPosition ---------- */
test('WP-1 numOrNull(null) 不能变成 0', () => {
  assert.equal(numOrNull(null), null);
  assert.equal(numOrNull(''), null);
  assert.equal(numOrNull('3.2'), 3.2);
});

test('WP-2 缺时长保持 null，at 用服务端时刻', () => {
  const s = normalizeSample({ pos: 3.2, dur: null, title: '片名' }, { now: 1000 });
  assert.equal(s.dur, null);
  assert.equal(s.at, 1000);
  assert.equal(s.channel, 'unknown');
  assert.equal(s.paused, false);
});

test('WP-3 负位置与非法样本直接拒', () => {
  assert.equal(normalizeSample({ pos: -1 }), null);
  assert.equal(normalizeSample({ pos: 'abc' }), null);
});

test('WP-4 5 秒新鲜度', () => {
  const s = normalizeSample({ pos: 1 }, { now: 1000 });
  assert.equal(isFresh(s, { now: 4000 }), true);
  assert.equal(isFresh(s, { now: 6001 }), false);
});

test('WP-5 hello 区分「没装」与「装了没播」', () => {
  assert.equal(sourceState({ hello: false }).state, SOURCE_STATE.NOT_INSTALLED);
  assert.equal(sourceState({ hello: true }).state, SOURCE_STATE.INSTALLED_NO_VIDEO);
});

test('WP-6 位置只作语境：actionable / quotable 恒 false', () => {
  const s = normalizeSample({ pos: 3, dur: 100, channel: 'orb-native' }, { now: 1000 });
  const c = asContext(s, { now: 1000, hello: true });
  assert.equal(c.actionable, false);
  assert.equal(c.quotable, false);
  assert.ok(c.block.includes('不触发动作'));
  assert.ok(c.block.includes('orb-native'));
});

test('WP-7 无有效样本时写「我没有可读信息」', () => {
  assert.ok(asContext(null, { hello: true }).block.includes('我没有可读信息'));
});

test('WP-8 按命令触发，无轮询；坏样本计入 refused', () => {
  const w = createWatchPosition({ now: () => 1000 });
  assert.equal(w.report({ pos: 1 }).ok, true);
  assert.equal(w.report({ pos: -5 }).ok, false);
  w.hello(true);
  assert.equal(w.state().state, SOURCE_STATE.LIVE);
  assert.equal(w.stats().polling, false);
  assert.equal(w.stats().refused, 1);
});
