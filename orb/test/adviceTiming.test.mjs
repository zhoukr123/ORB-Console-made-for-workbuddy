/* AT-1 建议时机门（adviceTiming）—— 回归
 *
 * 这个模块的失效方向跟 voiceGuard 相反：
 *   voiceGuard 怕删错（误删内容），adviceTiming 怕**压错**（用户要方案时不给）。
 *   所以一半以上的用例是「必须放行」：技术求助、明确求助、正面情绪、随口一叹。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assessAdviceTiming, adviceTimingBlock, createAdviceTiming, LEVEL,
} from '../adviceTiming.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('AT-1 强情绪 → strong（这一轮不该出现方案）', () => {
  for (const s of [
    '今天真的撑不住了',
    '压力好大，扛不住了',
    '我快崩溃了',
    '心里堵得慌，想哭',
    '最近特别内耗，什么都不想干',
  ]) {
    assert.equal(assessAdviceTiming(s).level, LEVEL.STRONG, '应判为 strong: ' + s);
  }
});

test('AT-2 两个以上状态词 → strong；单个 → hold', () => {
  assert.equal(assessAdviceTiming('我最近特别焦虑，晚上睡不着').level, LEVEL.STRONG);
  assert.equal(assessAdviceTiming('有点烦').level, LEVEL.HOLD);
  assert.equal(assessAdviceTiming('今天不开心').level, LEVEL.HOLD);
});

test('AT-3 LEKIA 那个经典样本必须至少 hold（自我评价类困扰不能漏）', () => {
  /* 原文：看到同学发工作、恋爱、旅行，默默关掉手机，觉得自己特别多余。
     早先的词表全是生理疲劳词，这一句一个都没命中 —— 那正是最该接住的一类。 */
  const r = assessAdviceTiming('看到同学都在发工作和旅行，我默默关掉手机，觉得自己特别多余');
  assert.notEqual(r.level, LEVEL.NONE, '自我评价类困扰被漏判了: ' + JSON.stringify(r));
});

/* ---------- 以下全是「必须放行」的守卫 ---------- */

test('AT-4 明确要方案 → 一律放行（他要办法时不给，是失职不是体贴）', () => {
  for (const s of [
    '这个报错怎么办',
    '接口 500 了，帮我看看怎么修',
    '帮我把这个函数改一下',
    '你能不能给我个方案',
    '这事儿该如何处理',
    '教我一下怎么配置',
    '我很难受，但你先告诉我有啥办法',
  ]) {
    assert.equal(assessAdviceTiming(s).level, LEVEL.NONE, '误压了求助: ' + s);
  }
});

test('AT-5 技术求助（有技术词、无情绪词）→ 放行', () => {
  for (const s of [
    '这段代码怎么优化',
    '部署脚本报错了',
    '数据库连接超时',
    'npm install 卡住了',
  ]) {
    assert.equal(assessAdviceTiming(s).level, LEVEL.NONE, '把排障当倾诉了: ' + s);
  }
});

test('AT-6 随口一叹不算在说状态（只有语气词 → 放行）', () => {
  for (const s of ['唉，算了', '唉', '哎', '算了']) {
    const r = assessAdviceTiming(s);
    assert.equal(r.level, LEVEL.NONE, '替用户加戏了: ' + s);
    assert.deepEqual([...r.reasons], ['only-filler'], '应记为 only-filler: ' + s);
  }
});

test('AT-7 正面情绪 / 中性陈述 → 放行', () => {
  for (const s of ['今天挺开心的', '刚吃完饭', '这个方案我看过了', '周末去爬山']) {
    assert.equal(assessAdviceTiming(s).level, LEVEL.NONE, '误press: ' + s);
  }
});

test('AT-8 空输入 → 放行，且不抛错', () => {
  for (const s of ['', '   ', null, undefined]) {
    assert.equal(assessAdviceTiming(s).level, LEVEL.NONE);
  }
});

/* ---------- 注入段契约 ---------- */

test('AT-9 level=none 时不注入任何内容（不占 token、不污染接地段）', () => {
  assert.equal(adviceTimingBlock('这个报错怎么办'), '');
  assert.equal(adviceTimingBlock('今天挺开心的'), '');
  assert.ok(adviceTimingBlock('我快崩溃了').length > 0);
});

test('AT-10 注入段绝不能以「- （」开头（那是记忆条目计数前缀）', () => {
  /* bridge 的 countGroundingItems 只数 `- （` 开头的行。
     注入段用了这个前缀，就会把自己算成一条「记忆条目」，
     从而悄悄放开 confabulationGuard 对「我想你了」这类说法的拦截。 */
  for (const s of ['我快崩溃了', '有点烦']) {
    const b = adviceTimingBlock(s);
    assert.ok(b.length > 0);
    assert.equal(b.startsWith('- （'), false, '注入段不能冒充记忆条目');
    assert.equal(b.startsWith('-'), false);
  }
});

test('AT-11 注入段是内部信号：必须声明不要复述', () => {
  for (const s of ['我快崩溃了', '有点烦']) {
    const b = adviceTimingBlock(s);
    assert.ok(b.includes('内部信号'), '缺内部信号声明');
    assert.ok(b.includes('不要复述'), '缺「不要复述」约束');
  }
});

test('AT-12 强压段必须禁止「方案 / 步骤 / 道理 / 泛泛安慰」', () => {
  const b = adviceTimingBlock('我快崩溃了');
  for (const k of ['方案', '步骤', '道理']) {
    assert.ok(b.includes(k), '强压段没有明确约束「' + k + '」');
  }
  /* 点出 LEKIA 那种泛泛安慰的原话，避免模型用它把事抹平。 */
  assert.ok(b.includes('每个人都有自己的节奏'), '没有点名那句最典型的泛泛安慰');
});

test('AT-13 统计只记等级与次数，不记正文，且不落盘', () => {
  const a = createAdviceTiming();
  a.assess('我快崩溃了');
  a.assess('有点烦');
  a.assess('这个报错怎么办');
  const s = a.snapshot();
  assert.equal(s.assessed, 3);
  assert.equal(s.held, 2);
  assert.equal(s.byLevel[LEVEL.STRONG], 1);
  assert.equal(s.byLevel[LEVEL.HOLD], 1);
  assert.equal(s.byLevel[LEVEL.NONE], 1);
  assert.equal(s.persistent, false);
  assert.equal(s.writes, 0);
  assert.equal(JSON.stringify(s).includes('崩溃'), false, '统计里漏了正文');
  /* 关键口径：它只影响生成前的内部信号，不产生用户可见文本。 */
  assert.equal(s.rewritesUserVisibleText, false);
});

test('AT-14 源码契约：不调用模型、不写盘、不产生用户可见文本', () => {
  const src = fs.readFileSync(path.join(ORB, 'adviceTiming.mjs'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /fetch\(|https?:\/\//, '不许外发');
  assert.doesNotMatch(code, /writeFile|appendFile/, '不许写盘');
  assert.doesNotMatch(code, /maxLength|maxChars|limitChars/i, '不许引入长度上限');
  assert.equal(assessAdviceTiming.length, 1, '只接受用户原话一个参数');
});
