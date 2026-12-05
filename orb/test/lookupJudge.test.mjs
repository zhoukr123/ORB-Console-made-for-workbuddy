import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  JUDGE_MAX_TOKENS, JUDGE_SYSTEM, parseJudgeVerdict,
  KIND_LOOKUP, KIND_VIDEO, KIND_NONE,
} from '../lookupJudge.mjs';

test('LJ-1 合法 need=true 判定被解析', () => {
  const v = parseJudgeVerdict('{"need":true,"query":"今天上海天气"}');
  assert.equal(v.need, true);
  assert.equal(v.query, '今天上海天气');
});

test('LJ-2 need=false 判定被解析，query 可空', () => {
  assert.equal(parseJudgeVerdict('{"need":false,"query":""}').need, false);
  assert.equal(parseJudgeVerdict('{"need":false,"query":"为什么你看不了记忆库"}').need, false);
});

test('LJ-3 代码围栏与前后文字容错', () => {
  const v = parseJudgeVerdict('```json\n{"need": true, "query": "英伟达股价"}\n```');
  assert.equal(v.need, true);
  assert.equal(v.query, '英伟达股价');
  const v2 = parseJudgeVerdict('结论：{"need":false,"query":"x"} 完毕');
  assert.equal(v2.need, false);
});

test('LJ-4 need 只认严格 true，防字符串 "false" 等误判', () => {
  assert.equal(parseJudgeVerdict('{"need":"false","query":"x"}').need, false);
  assert.equal(parseJudgeVerdict('{"need":1,"query":"x"}').need, false);
  assert.equal(parseJudgeVerdict('{"need":"true","query":"天气"}').need, true);
});

test('LJ-5 非法查询词（换行/尖括号/控制字符）降级不查', () => {
  assert.equal(parseJudgeVerdict('{"need":true,"query":"天气\\n inj"}').need, false);
  assert.equal(parseJudgeVerdict('{"need":true,"query":"<script>"}').need, false);
  assert.equal(parseJudgeVerdict('{"need":true,"query":"天\u0000气"}').need, false);
});

test('LJ-6 need=true 但 query 为空 → fail-closed 不查', () => {
  assert.equal(parseJudgeVerdict('{"need":true,"query":""}').need, false);
  assert.equal(parseJudgeVerdict('{"need":true}').need, false);
});

test('LJ-7 解析失败一律不查（乱码/空/无 JSON/坏 JSON）', () => {
  for (const s of ['', '   ', '不是 JSON', '{bad json}', 'null', '[]', undefined, null]) {
    assert.equal(parseJudgeVerdict(s).need, false, '输入=' + String(s));
  }
});

test('LJ-8 查询词超长被截到上限', () => {
  const q = 'x'.repeat(200);
  const v = parseJudgeVerdict(JSON.stringify({ need: true, query: q }));
  assert.equal(v.query.length, 96);
});

test('LJ-9 判定器 prompt 含关键边界与 fail-closed 纪律', () => {
  assert.match(JUDGE_SYSTEM, /当前\/实时\/最近的外部事实/);
  assert.match(JUDGE_SYSTEM, /need=false、kind=none.*关于你自身/);
  assert.match(JUDGE_SYSTEM, /拿不准也归这一类/);
  assert.match(JUDGE_SYSTEM, /只输出一个 JSON/);
});

test('LJ-10 token 预算是轻量值（远低于主回答）', () => {
  assert.equal(JUDGE_MAX_TOKENS, 80);
});

test('LJ-11 模块零副作用：不引用网络与文件模块、不调 fetch', async () => {
  const src = await fs.readFile(new URL('../lookupJudge.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /from ["']node:(http|https|net|fs)/);
  assert.doesNotMatch(src, /\bfetch\s*\(/);
});

/* ---- 2026-11-21 视频意图类（P0）：need 语义不变，kind 区分通道 ---- */
test('LJ-12 视频意图被识别为 kind=video，query 带链接', () => {
  const v = parseJudgeVerdict('{"need":true,"kind":"video","query":"https://www.bilibili.com/video/BV1xx411c7mD"}');
  assert.equal(v.need, true);
  assert.equal(v.kind, KIND_VIDEO);
  assert.match(v.query, /^https:\/\//);
});

test('LJ-13 视频 query 允许 URL 标点且上限放宽到 512', () => {
  const url = 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=30#reply';
  const v = parseJudgeVerdict(JSON.stringify({ need: true, kind: 'video', query: url }));
  assert.equal(v.kind, KIND_VIDEO);
  assert.equal(v.query, url);
});

test('LJ-14 视频 query 仍禁换行 / 尖括号 / 反引号 / 控制字符（防注入）', () => {
  for (const q of ['x\n<script>', '`cmd`', 'a\u0000b', 'a<tag>']) {
    assert.equal(parseJudgeVerdict(JSON.stringify({ need: true, kind: 'video', query: q })).need, false, '输入=' + JSON.stringify(q));
  }
});

test('LJ-15 纯 Web 搜索缺省 kind=lookup（旧模型兼容）', () => {
  const v = parseJudgeVerdict('{"need":true,"query":"今天上海天气"}');
  assert.equal(v.need, true);
  assert.equal(v.kind, KIND_LOOKUP);
});

test('LJ-16 非法 kind 归 none；need=false 一律 kind=none', () => {
  assert.equal(parseJudgeVerdict('{"need":true,"kind":"hack","query":"x"}').kind, KIND_NONE);
  assert.equal(parseJudgeVerdict('{"need":true,"kind":"video","query":"x"}').kind, KIND_VIDEO);
  assert.equal(parseJudgeVerdict('{"need":false,"kind":"video","query":"为什么"}').kind, KIND_NONE);
});

test('LJ-17 prompt 含视频意图边界与三态 kind 说明', () => {
  assert.match(JUDGE_SYSTEM, /kind=video/);
  assert.match(JUDGE_SYSTEM, /看 \/ 总结 \/ 解析/);
  assert.match(JUDGE_SYSTEM, /kind=lookup/);
  assert.match(JUDGE_SYSTEM, /need=false、kind=none/);
});
