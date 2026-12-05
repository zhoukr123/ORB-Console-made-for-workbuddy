/* attachParallel.js — 附件批量处理的「有界并发」工具（2026-11-23）
 *
 * ── 为什么要有这一层 ─────────────────────────────────────────────────────
 * 两态发送附件时都在前端逐个 `await probeAttachment(path)`：
 *   助理态 ensureProbed()    → for (const f of todo) await …
 *   伙伴态 companionAttachBlock() → 文档 for / 链接 for / 图片 for 三段串行
 * 每个 await 都是一次 IPC（或视觉接口 / 网页抓取）。选 3 份 PDF + 2 张图
 * 最坏要等 5 轮，实测几十秒，期间界面只能干等。
 *
 * 但也不能无脑全并发：desktop/attach-probe.js 的 probeMany 明确写着
 * 「并发 3，避免一次选 10 个视频把 IO 打满」，OCR 队列更是故意串行
 * （防视觉账单同一秒翻三倍）。所以这里给两态共用一个**有界**并发：
 *   默认 3，与 IPC 层 probeMany 同档；调用方可传 limit 覆盖（clamp 1..6）。
 *
 * 纪律：纯函数、零 IO、零 DOM、零模型、不下发任何命令。
 * 宿主只负责喂任务与消费结果；UMD 缺席时两态各自退回原串行循环，
 * 绝不因为新工具没加载就让附件发不出去。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else if (root) root.OrbAttachParallel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 与 desktop/attach-probe.js 的 probeMany 默认上限保持一致。 */
  var DEFAULT_LIMIT = 3;
  var MAX_LIMIT = 6;

  /**
   * 有界并发 map。
   *
   * @param {Array} items      任务输入
   * @param {number} limit     并发上限；缺省 DEFAULT_LIMIT，clamp 到 [1, MAX_LIMIT]
   * @param {Function} worker  (item, index) => value | Promise<value>
   * @returns {Promise<Array>} 与 items 同序的结果数组
   *
   * 单个 worker 抛错只让该位落 null，不影响其它任务 —— 与两态既有
   * 「单个附件失败不阻断其余附件、也不阻断发送」的口径一致。
   * 顺序保证：写回固定下标 out[idx]，不靠完成先后，所以输出分组与
   * 组内次序一字不变（伙伴态的 文档→链接→图片 分组就靠这个）。
   */
  function mapLimit(items, limit, worker) {
    var list = Array.isArray(items) ? items : [];
    if (!list.length) return Promise.resolve([]);
    var n = Math.max(1, Math.min(Math.floor(Number(limit) || DEFAULT_LIMIT), MAX_LIMIT));
    var out = new Array(list.length);
    var cursor = 0;

    function next() {
      var idx = cursor++;
      if (idx >= list.length) return Promise.resolve();
      return Promise.resolve()
        .then(function () { return worker(list[idx], idx); })
        .then(function (v) { out[idx] = v === undefined ? null : v; },
              function () { out[idx] = null; })
        .then(next);
    }

    var runners = [];
    for (var i = 0; i < Math.min(n, list.length); i++) runners.push(next());
    return Promise.all(runners).then(function () { return out; });
  }

  return Object.freeze({
    mapLimit: mapLimit,
    DEFAULT_LIMIT: DEFAULT_LIMIT,
    MAX_LIMIT: MAX_LIMIT,
  });
});
