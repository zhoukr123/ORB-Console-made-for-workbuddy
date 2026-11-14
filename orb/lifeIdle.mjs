/* 空闲巩固（sleep-time compute 的 ORB 收敛版）
 *
 * 前沿依据（2026）：
 *   · Letta / Sleep-time Compute：把昂贵的整理移出交互关键路径，用户回来时直接用整理好的结果；
 *   · Proactivity-Gym 3T（arXiv:2609.37267）：不合时宜的主动打断会摧毁信任，
 *     用户更偏好「不在时的异步协助」；ProAgentBench 显示「该不该主动开口」最好也只 64.4%；
 *   · ANI / authenticity boundary（Zenodo 19342189，B/C 级单人预印本）：自信的编造
 *     是重要的、会断崖式摧毁信任的失效模式，不是「全行业头号原因」的定论；
 *     A 级佐证是 Nature 2026 `10.1038/s41586-026-10410-0` 与
 *     CompanionBench `arXiv:2608.02046`。真实感来自不撒谎，不来自更会拟人。
 *
 * 因此本模块的边界很硬：
 *   · 空闲时只做**校验与统计**：成长日志 hash 链、记忆版本链、召回索引、影子政策；
 *   · 产出可核对的 digest（只含计数与校验布尔），**不生成任何叙述文本 / 拟人话术**；
 *   · deferred=true：不主动开口、不推送、不外发，等用户回来自己看；
 *   · 零模型调用、零写盘、零外发、零权限字段。纯内存。
 */
import { createHash } from 'node:crypto';

export const IDLE_MS = 10 * 60 * 1000;
export const TICK_MS = 5 * 60 * 1000;

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function createLifeIdle(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const probe = typeof opts.probe === 'function' ? opts.probe : () => ({});
  const idleMsNeed = Math.max(1, Number(opts.idleMs) || IDLE_MS);
  const tickMs = Math.max(1, Number(opts.tickMs) || TICK_MS);
  let lastActivityAt = clock();
  let lastRunAt = 0;
  let runs = 0;
  let last = null;

  function touch(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    lastActivityAt = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    return freeze({ ok: true, at: lastActivityAt });
  }

  function idleMs(at = clock()) { return Math.max(0, at - lastActivityAt); }

  function shouldRun(at = clock()) {
    return idleMs(at) >= idleMsNeed && (at - lastRunAt) >= tickMs;
  }

  /** 只做校验与计数。force 供验收 / 冒烟显式触发，不改变产出语义。 */
  function consolidate(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    let p = {};
    try { p = probe() || {}; } catch { p = {}; }
    const checks = freeze({
      journal: p.journalOk === true,
      memory: p.memoryOk === true,
      policy: p.failClosed === true,
      recall: Number.isFinite(Number(p.indexed)),
    });
    const counts = freeze({
      journalEntries: n(p.journalEntries),
      memoryRecords: n(p.memoryRecords),
      indexed: n(p.indexed),
      shadowCandidates: n(p.shadowCandidates),
      externalCandidates: n(p.externalCandidates),
    });
    const ok = Object.values(checks).every(Boolean);
    const report = freeze({
      ok, at, idleMs: idleMs(at), checks, counts,
      digest: sha(JSON.stringify({ checks, counts, minute: Math.floor(at / 60000) })),
      /* 不主动投放：等用户回来自己看。绝不编造「我一直在想你」之类的离线经历。 */
      deferred: true, autoEmit: false, generatedText: false, storedText: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
    lastRunAt = at;
    runs += 1;
    last = report;
    return report;
  }

  /** 低频后台 tick 调它：不到空闲阈值就什么都不做。 */
  function maybeRun(at = clock()) { return shouldRun(at) ? consolidate({ at }) : null; }

  function snapshot() {
    return freeze({
      ok: true, runs, last, lastRunAt,
      idleMs: idleMs(), idleThresholdMs: idleMsNeed, tickMs,
      willRun: shouldRun(),
      deferred: true, autoEmit: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  return freeze({ touch, idleMs, shouldRun, consolidate, maybeRun, snapshot });
}

export default { createLifeIdle, IDLE_MS, TICK_MS };
