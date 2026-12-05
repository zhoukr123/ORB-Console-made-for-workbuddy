/* P1 前提核查锁（2026-11-22，当日晚些时候更新）
 * 早先核查确认：诊断报告所谓「lifeProactivity + affectGate 两套冷却叠加」前提不成立——
 * affectGate.evaluate 只在 ops 调试端点跑，生产链路是 proactivity → digitalLife.chain → M4。
 * 当时据此拒绝盲改冷却参数，是对的。
 *
 * 后来用户反馈「点安静/及时没用」，实测发现另一处真问题：
 * ① 伙伴态 /api/ops 把 affect.status/setTier 判成需授权 → 面板按钮 403 回弹；
 * ② 即便写入成功，档位也只改 affectGate 自己的门控参数，生产链路读不到。
 * 于是补了「档位 → 生产节律」的接线：affectGate.proactivityParams() 提供
 * threshold / budgetMax / minGapMs / dedupeMs，由宿主透传给 M4 与 lifeProactivity。
 *
 * 本锁保留仍然成立的事实（不叠加第二套冷却、evaluate 不进生产链），
 * 并更新第 3 条：模块常量仍是标准档默认值，档位通过注入覆盖，而不是在模块内写第二份。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');
const digital = fs.readFileSync(path.join(ORB, 'digitalLife.mjs'), 'utf8');

function occurrences(s, re) {
  return (String(s).match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || []).length;
}

test('P1-1 生产链路经过 timingGate；digitalLife 仍是纯逻辑', () => {
  /* 2026-12-05：触摸走独立 touchTiming 预算，普通节律仍走 timing。
     两者汇到同一个 gate 变量再 decide —— 单一冷却真源的前提不变。 */
  assert.match(digital, /const gate = isTouch \? touchTiming : timing;/);
  assert.match(digital, /gate\.decide\(\{/);
  assert.match(digital, /createBudget/);
  /* 档位参数由宿主透传，digitalLife 自己仍不 import affectGate（注释里提到不算）。 */
  assert.doesNotMatch(digital, /^import[^\n]*affectGate/m);
  assert.doesNotMatch(digital, /cooldownMs:|presentWindowMs:/);
});

test('P1-2 affectGate.evaluate 仍只在 ops 调试端点，不进生产开口链', () => {
  const evals = occurrences(bridge, /affectGate\.evaluate\(/g);
  assert.equal(evals, 1, '只有 ops 端点这一处 evaluate——没有第二道门控叠加');
  assert.match(bridge, /affect\.evaluate/);
});

test('P1-3 单一冷却真源：模块常量是标准档，档位靠注入覆盖', () => {
  const lp = fs.readFileSync(path.join(ORB, 'lifeProactivity.mjs'), 'utf8');
  assert.match(lp, /EVENT_MIN_GAP_MS = 90 \* 1000/);
  assert.match(lp, /EVENT_DEDUPE_MS = 5 \* 60 \* 1000/);
  assert.match(lp, /const gapsFn = typeof opts\.gaps === 'function'/);
  const tg = fs.readFileSync(path.join(ORB, 'timingGate.mjs'), 'utf8');
  assert.match(tg, /windowMs.*10 \* 60 \* 1000/);
  assert.match(tg, /opts\.threshold\)\) \? Number\(opts\.threshold\) : 0\.35/);
});
