/**
 * hostCapture.mjs —— 外部渲染 host 窗口的屏幕捕获状态机（2026-11-21）
 *
 * 为什么需要：VTube Studio / VSeeFace 这类真渲染器都没有「把渲染帧交给外部程序」的 API
 * （VTS 的公开 API 里只有 NDIConfigRequest，没有任何 screenshot/capture 请求）。
 * 但它们都是普通桌面窗口 —— 截窗口就是拿渲染结果的通用办法，零新依赖，
 * ORB 本来就有 desktopCapturer 和 cap-sources。
 *
 * 这个文件只放**可单测的纯逻辑**：源匹配、帧去重、限流、状态机。
 * 真正的 desktopCapturer.getSources / toDataURL 调用留在 desktop/main.js —— 那是
 * Electron 专属 API，塞进模块里就测不了了。
 */

import { createHash } from 'node:crypto';

/** 从 cap-sources 的返回里挑出窗口类型（排除屏幕、排除 ORB 自己）。 */
export function listHostWindows(sources, selfNames = []) {
  const list = Array.isArray(sources) ? sources : [];
  const self = new Set((Array.isArray(selfNames) ? selfNames : []).map((s) => String(s).toLowerCase()));
  return list.filter((s) => {
    if (!s || typeof s !== 'object') return false;
    const id = String(s.id || '');
    if (!id.startsWith('window:')) return false;
    const name = String(s.name || '').toLowerCase();
    if (!name) return false;
    for (const n of self) if (n && name.includes(n)) return false;
    return true;
  }).map((s) => ({ id: String(s.id), name: String(s.name) }));
}

/** 按 id 精确匹配，其次按名字子串（大小写不敏感）。返回 null 表示没匹配上。 */
export function matchWindow(sources, selector) {
  const sel = selector && typeof selector === 'object' ? selector : {};
  const wantId = String(sel.id || '');
  const wantName = String(sel.name || '').toLowerCase();
  if (!wantId && !wantName) return null;
  const list = Array.isArray(sources) ? sources : [];
  if (wantId) {
    const hit = list.find((s) => s && String(s.id || '') === wantId);
    if (hit) return { id: String(hit.id), name: String(hit.name || '') };
    return null;   // 指定 id 却找不到 = 窗口关了，不降级到名字（避免抓错窗口）
  }
  const hit = list.find((s) => s && String(s.name || '').toLowerCase().includes(wantName));
  return hit ? { id: String(hit.id), name: String(hit.name || '') } : null;
}

/** 帧指纹：同一张画面不要反复推给球，省 IPC 与 base64 开销。 */
export function frameHash(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return '';
  return createHash('sha1').update(buffer).digest('hex').slice(0, 24);
}

/**
 * 抓帧状态机：控制频率、去重、断流判定。不碰 Electron API。
 * now 可注入，便于测试限流窗口。
 */
export function createCaptureGate(opts = {}) {
  const fps = Math.min(30, Math.max(1, Number(opts.fps) || 12));
  const intervalMs = Math.round(1000 / fps);
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  let lastTryAt = 0;
  let lastFrameAt = 0;
  let lastHash = '';
  let frames = 0;
  let errors = 0;

  return {
    fps,
    intervalMs,
    /** 该不该抓这一帧（限流） */
    due() {
      return now() - lastTryAt >= intervalMs;
    },
    /** 记一次尝试（无论成败）—— 避免失败时疯狂重试 */
    tried() {
      lastTryAt = now();
    },
    /**
     * 收到一帧：去重后决定是否下发。
     * @returns {{emit:boolean, hash:string, at:number}}
     */
    frame(buffer) {
      const hash = frameHash(buffer);
      if (!hash) { errors += 1; return { emit: false, hash: '', at: lastFrameAt }; }
      if (hash === lastHash) return { emit: false, hash, at: lastFrameAt };
      lastHash = hash;
      lastFrameAt = now();
      frames += 1;
      return { emit: true, hash, at: lastFrameAt };
    },
    failed() { errors += 1; },
    stats() {
      return { fps, lastFrameAt, frames, errors, stale: lastFrameAt > 0 && now() - lastFrameAt > 3000 };
    },
    reset() {
      lastTryAt = 0; lastFrameAt = 0; lastHash = ''; frames = 0; errors = 0;
    },
  };
}
