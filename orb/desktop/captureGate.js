'use strict';
/* 屏幕捕获串行闸门（2026-11-21）—— 解决「一开全程查看就卡」。
 *
 * 背景（glassbg.js 头注实测）：desktopCapturer.getSources 在这台机器上
 * 一次固定 ~370ms 的 CPU（软捕获路径，与尺寸无关）。原来有三条各自独立的
 * 调用者，彼此没有互锁：
 *   · cap-frame        —— 伙伴态观察帧，事件驱动档最快 1.5s 一次
 *   · screen-ocr-text  —— 证据预热，约 4s 一次
 *   · glassbg.refresh  —— 毛玻璃底图，15s 一次
 * 面板一旦进入伙伴态并打开「全程查看」，前两者立刻同时启动，和毛玻璃轮询
 * 叠在同一刻就是两三次全屏捕获并行 —— 那个瞬间界面明显顿一下。
 *
 * 本模块给所有调用者一把同一进程内的串行锁：任何时刻最多一次 getSources 在跑。
 * 再加一层「新鲜度缓存」：同一 key（用途 + 尺寸）在 ttl 内的重复请求直接复用
 * 上一帧，连锁都不进 —— 屏幕在几百毫秒内几乎不变，桥侧本来也有 500ms 去重。
 *
 * 只做调度，不碰像素、不碰授权、不改任何调用方的返回值形状。
 * 纯 CJS 单例：main.js 与 glassbg.js 由同一个 Node 进程 require，模块缓存
 * 保证它们拿到同一把锁（这是串行生效的前提）。
 */

let tail = Promise.resolve();
const frames = new Map();            // key -> { at, value }
const stat = {
  enqueued: 0, ran: 0, reused: 0,
  queuedWaitMs: 0, maxQueuedWaitMs: 0, lastQueuedWaitMs: 0,
};

/** 把任意异步捕获任务排进单例串行链；任何失败都不会卡住后续任务。 */
function serialize(fn) {
  stat.enqueued += 1;
  const enqueuedAt = Date.now();
  let startedAt = 0;
  const step = () => { startedAt = Date.now(); stat.ran += 1; return fn(); };
  const job = tail.then(step, step);
  tail = job.then(() => {}, () => {});   // 失败也解锁，绝不让链断在这里
  return job.finally(() => {
    if (!startedAt) return;
    const wait = startedAt - enqueuedAt;
    stat.queuedWaitMs += wait;
    stat.lastQueuedWaitMs = wait;
    if (wait > stat.maxQueuedWaitMs) stat.maxQueuedWaitMs = wait;
  });
}

/** 带新鲜度缓存的串行捕获：ttl 内同 key 直接复用，省掉整次 getSources。 */
function recentFrame(key, ttlMs, fn) {
  const now = Date.now();
  const hit = frames.get(key);
  if (hit && now - hit.at < Math.max(0, Number(ttlMs) || 0)) {
    stat.reused += 1;
    return Promise.resolve(hit.value);
  }
  return serialize(fn).then((value) => {
    if (value && value.ok === true) frames.set(key, { at: Date.now(), value });
    return value;
  });
}

/** 让某个 key（或某前缀）的缓存立即失效——切屏 / 关闭观察时调用。 */
function invalidate(keyOrPrefix) {
  const p = String(keyOrPrefix || '');
  if (!p) { frames.clear(); return; }
  if (frames.has(p)) { frames.delete(p); return; }
  for (const k of frames.keys()) if (k.indexOf(p) === 0) frames.delete(k);
}

function stats() {
  return {
    ...stat,
    cacheSize: frames.size,
    keys: [...frames.keys()],
  };
}

function reset() {
  tail = Promise.resolve();
  frames.clear();
  stat.enqueued = 0; stat.ran = 0; stat.reused = 0;
  stat.queuedWaitMs = 0; stat.maxQueuedWaitMs = 0; stat.lastQueuedWaitMs = 0;
}

module.exports = { serialize, recentFrame, invalidate, stats, reset };
