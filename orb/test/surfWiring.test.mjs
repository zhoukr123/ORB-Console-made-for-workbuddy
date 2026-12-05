import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseJudgeVerdict, KIND_SURF, JUDGE_SYSTEM } from '../lookupJudge.mjs';
import { createLookupFollowup } from '../lookupFollowup.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const bridge = readFileSync(join(here, '..', 'bridge.mjs'), 'utf8');
const pack = readFileSync(join(here, '..', 'pack.cjs'), 'utf8');
const judge = readFileSync(join(here, '..', 'lookupJudge.mjs'), 'utf8');

test('SW-1 判定器识别 surf 意图', () => {
  const v = parseJudgeVerdict(JSON.stringify({ need: true, kind: 'surf', query: '英伟达 财报 调研' }));
  assert.equal(v.need, true);
  assert.equal(v.kind, KIND_SURF);
  assert.equal(v.query, '英伟达 财报 调研');
  assert.match(JUDGE_SYSTEM, /kind=surf/);
  assert.match(JUDGE_SYSTEM, /不要动辄 surf/);
});

test('SW-2 surf 与单查/视频区分，非法 kind 仍 fail-closed', () => {
  assert.equal(parseJudgeVerdict(JSON.stringify({ need: true, kind: 'lookup', query: '天气' })).kind, 'lookup');
  assert.equal(parseJudgeVerdict(JSON.stringify({ need: true, kind: 'video', query: 'http://x/y' })).kind, 'video');
  assert.equal(parseJudgeVerdict(JSON.stringify({ need: true, kind: 'delete', query: 'x' })).kind, 'none');
  assert.equal(parseJudgeVerdict(JSON.stringify({ need: true, kind: 'surf', query: '' })).need, false, '空目标不 surf');
});

test('SW-3 bridge 顶层导入 surfLoop / surfStep 与 KIND_SURF', () => {
  assert.match(bridge, /import \{ createSurfLoop \} from "\.\/surfLoop\.mjs"/);
  assert.match(bridge, /import \{ STEP_SYSTEM, STEP_MAX_TOKENS, parseStep \} from "\.\/surfStep\.mjs"/);
  assert.match(bridge, /KIND_SURF/);
  assert.match(judge, /export const KIND_SURF = 'surf'/);
});

test('SW-4 后台编排 runSurf 复用既有闸门与回报通道', () => {
  assert.match(bridge, /async function runSurf\(custom, goal, sessionId\)/);
  const fn = bridge.slice(bridge.indexOf('async function runSurf('), bridge.indexOf('async function runSurf(') + 4200);
  assert.match(fn, /STOP\.on \|\| !lookupEnabled\(\)/, '急停 + 检索总闸');
  assert.match(fn, /webFetchPage/, '抓正文走 SSRF 防护');
  assert.match(fn, /textGate\.guard\([^)]*"webpage"\)/, '正文降格为不可信数据');
  assert.match(fn, /lookupResults\(step\.arg\)/, '检索复用 lookupResults 缓存/审计');
  assert.match(fn, /event: "surf\.followup"/, '完成走回灌队列');
  assert.match(fn, /notifyProactive\(\)/, '推帧触发主动开口');
  assert.match(fn, /surfLoop\.cancel/, '异常/急停撤会话');
});

test('SW-5 判定器 surf 分支：返回 kind 不取资料，两出口各启动一次后台', () => {
  const stage = bridge.slice(bridge.indexOf('async function judgeLookupStage('), bridge.indexOf('async function judgeLookupStage(') + 1400);
  assert.match(stage, /v\.kind === KIND_SURF/);
  assert.match(stage, /kind: "surf", block: ""/, 'surf 本轮不注入资料');
  const runs = bridge.match(/runSurf\(customEarly, jstage\.query, b && b\.sessionId\)/g) || [];
  assert.equal(runs.length, 2, '非流式 + 流式两出口各一处');
  /* 两出口都置 syncLookupDone，避免「我去查」再登记单查回灌造成重复外发。 */
  const surfBlocks = bridge.split('jstage.kind === "surf"').slice(1).map((x) => x.slice(0, 900));
  assert.equal(surfBlocks.length, 2);
  for (const blk of surfBlocks) {
    assert.match(blk, /syncLookupDone = true/);
    assert.match(blk, /judgeReceipt = \{ need: true, kind: "surf"/);
  }
});

test('SW-6 surf 回灌：lookupFollowup 支持事件区分，主动开口拼资料块', () => {
  const s = createLookupFollowup();
  const r = s.register({ query: '调研英伟达', sessionId: 's1' });
  assert.equal(r.ok, true);
  const c = s.complete(r.token, { block: '[调研所得] 来源A', event: 'surf.followup' });
  assert.equal(c.item.event, 'surf.followup');
  assert.equal(s.takeReady()[0].event, 'surf.followup');
  /* 默认事件仍是 lookup.followup，向后兼容。 */
  const r2 = s.register({ query: '天气', sessionId: 's1' });
  assert.equal(s.complete(r2.token, { block: '晴' }).item.event, 'lookup.followup');
  assert.match(bridge, /ev !== "lookup\.followup" && ev !== "surf\.followup"/, '两种回灌都拼进 gb');
  assert.match(bridge, /if \(ev === "surf\.followup"\)/, '独立话术分支');
});

test('SW-7 回执不泄正文：surf 只回目标与成败', () => {
  const hits = bridge.match(/surf: surfScheduled/g) || [];
  assert.equal(hits.length, 2, '非流式 + 流式两出口都在回执里带 surf');
  assert.match(bridge, /surfScheduled = \{ query: jstage\.query, ok: true \}/);
});

test('SW-8 打包闭包登记两个新模块', () => {
  assert.match(pack, /'surfLoop\.mjs'/);
  assert.match(pack, /'surfStep\.mjs'/);
});
