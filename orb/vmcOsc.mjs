/**
 * VMC / OSC 反向参数通道 —— 2026-11-21
 *
 * 解决什么：
 *   之前 ORB 只是「帧的消费者」—— host 渲染什么，球显示什么。
 *   VMC Protocol（MIT，OSC over UDP）让 ORB 反过来成为「参数发送者」：
 *   把情绪、口型、视线这些状态发给 VSeeFace / Warudo / EVMC4U 等宿主，
 *   宿主自己驱动模型做表情、口型、视差 —— 这才是「接口」的完整形态。
 *
 * 为什么手写：
 *   OSC 就是「地址字符串 + 类型标签 + big-endian 参数」的简单二进制格式，
 *   node:dgram 足够。不引 osc 包，不引任何 native addon，保住零依赖与打包闭包。
 *
 * 安全边界（重要）：
 *   - 只发 UDP 到 127.0.0.1（可配端口），绝不接受外部地址 —— 防止被当外发通道。
 *   - 只发参数，不收；ORB 不需要从 VMC 收数据（收帧仍走 frameStream）。
 *   - 端口默认 39539（VMC 协议 Marionette 监听端口）；39540 是 Performer 方向。
 *
 * 协议参考：https://github.com/sh-akira/VirtualMotionCaptureProtocol
 *   /VMC/Ext/Blend/Val (string){name} (float){value}
 *   /VMC/Ext/Blend/Apply
 *   /VMC/Ext/OK (int){loaded}
 *   /VMC/Ext/T (float){time}
 *   /VMC/Ext/Set/Eye (int){enable} (float){x} (float){y} (float){z}
 * VRM0 BlendShape 名兼容 VRM1（后者用 VRM0 名发送），大小写敏感。
 */

import dgram from 'node:dgram';

/** VMC 默认 Marionette 端口（宿主监听）。 */
export const VMC_PORT_DEFAULT = 39539;
/** 允许的端口范围。 */
export const VMCPORT_MIN = 1024, VMCPORT_MAX = 65535;

/* ---------- OSC 编码（纯函数，可单测） ---------- */

/** 4 字节对齐：补 \\0 到长度是 4 的倍数。 */
function pad4(buf) {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

/** OSC 字符串：UTF-8 + \\0 结尾 + 4 字节对齐。 */
function oscString(s) {
  return pad4(Buffer.concat([Buffer.from(String(s), 'utf8'), Buffer.from([0])]));
}

function oscInt(n) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(Math.trunc(Number(n)) || 0, 0);
  return b;
}

function oscFloat(n) {
  const b = Buffer.alloc(4);
  const v = Number(n);
  b.writeFloatBE(Number.isFinite(v) ? v : 0, 0);
  return b;
}

function clamp(n, lo, hi, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 编码一条 OSC 消息。
 * @param {string} address OSC 地址，如 '/VMC/Ext/Blend/Val'
 * @param {Array<{type:'s'|'i'|'f', value:*}>} args
 * @returns {Buffer} OSC packet（UTF-8，big-endian，4 字节对齐）
 */
export function encodeOsc(address, args = []) {
  const addr = oscString(address);
  /* 类型标签也是 OSC 字符串：必须以 \0 结尾再 4 字节对齐。
     漏掉 \0 会让下游把参数区的首字节当字符串结尾，整包错位。 */
  const tags = pad4(Buffer.concat([
    Buffer.from(',' + args.map((a) => a.type).join(''), 'ascii'),
    Buffer.from([0]),
  ]));
  const payload = args.map((a) => {
    if (a.type === 's') return oscString(a.value);
    if (a.type === 'i') return oscInt(a.value);
    if (a.type === 'f') return oscFloat(a.value);
    throw new Error('未知 OSC 类型：' + a.type);
  });
  return Buffer.concat([addr, tags, ...payload]);
}

/** 便捷构造器，避免上层写裸 type 字符。 */
export const oscS = (v) => ({ type: 's', value: v });
export const oscI = (v) => ({ type: 'i', value: v });
export const oscF = (v) => ({ type: 'f', value: v });

/* ---------- VMC 消息构造 ---------- */

/** /VMC/Ext/Blend/Val + /VMC/Ext/Blend/Apply —— 表情/口型主通道。 */
export function blendPackets(blends) {
  const out = [];
  if (blends && typeof blends === 'object') {
    for (const [name, raw] of Object.entries(blends)) {
      const key = String(name).slice(0, 80);
      if (!key) continue;
      out.push(encodeOsc('/VMC/Ext/Blend/Val', [oscS(key), oscF(clamp(raw, 0, 1, 0))]));
    }
  }
  if (out.length) out.push(encodeOsc('/VMC/Ext/Blend/Apply', []));
  return out;
}

/** /VMC/Ext/OK —— 告诉宿主「角色已加载、追踪正常」。 */
export function okPacket(loaded = true) {
  return encodeOsc('/VMC/Ext/OK', [oscI(loaded ? 1 : 0)]);
}

/** /VMC/Ext/T —— 时间戳，宿主据此做超时判定。 */
export function timePacket(seconds) {
  return encodeOsc('/VMC/Ext/T', [oscF(seconds)]);
}

/** /VMC/Ext/Set/Eye —— 视线目标（头相对坐标，VMC 2.8+）。 */
export function eyePacket(x, y, z) {
  return encodeOsc('/VMC/Ext/Set/Eye', [
    oscI(1), oscF(clamp(x, -10, 10, 0)), oscF(clamp(y, -10, 10, 0)), oscF(clamp(z, -10, 10, 0)),
  ]);
}

/** /VMC/Ext/Root/Pos —— 根变换，可选，一般 ORB 不发（避免和宿主动捕打架）。 */
export function rootPacket(name, p = {}, q = {}) {
  return encodeOsc('/VMC/Ext/Root/Pos', [
    oscS(String(name || 'orb').slice(0, 80)),
    oscF(p.x || 0), oscF(p.y || 0), oscF(p.z || 0),
    oscF(q.x || 0), oscF(q.y || 0), oscF(q.z || 0), oscF(q.w == null ? 1 : q.w),
  ]);
}

/**
 * ORB 情绪名 → VRM0 BlendShape 名（VRM1 也认这套，见协议文档）。
 * 只映射认识和安全的；未知情绪名直接丢弃，不把用户数据塞进模型参数。
 */
export const EMOTION_BLENDS = Object.freeze({
  joy: Object.freeze({ Joy: 1 }),
  happy: Object.freeze({ Joy: 1 }),
  angry: Object.freeze({ Angry: 1 }),
  sorrow: Object.freeze({ Sorrow: 1 }),
  sad: Object.freeze({ Sorrow: 1 }),
  fun: Object.freeze({ Fun: 1 }),
  relaxed: Object.freeze({ Relaxed: 1 }),
  surprise: Object.freeze({ Surprise: 1 }),
  neutral: Object.freeze({}),
});

/** lip 强度（0-1）→ VRM0 口型 BlendShape。 */
export function lipBlends(lip) {
  const v = clamp(lip, 0, 1, 0);
  if (v <= 0) return {};
  return { Aa: v };
}

/* ---------- UDP 发送器 ---------- */

/**
 * 创建 VMC 发送器。socket 懒创建，close() 必须被调用（main.js 退出路径）。
 * @param {object} opts
 *   - port  目标端口，默认 39539
 *   - host  目标地址，强制 127.0.0.1（传入其它值一律拒绝）
 *   - dgramMod 可注入用于测试
 *   - log 可注入日志函数
 */
export function createVmcSender(opts = {}) {
  const port = clamp(opts.port, VMCPORT_MIN, VMCPORT_MAX, VMC_PORT_DEFAULT);
  const host = '127.0.0.1';                       // 硬编码回环，不接受外部地址
  const dgramMod = opts.dgram || dgram;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  let socket = null;
  let sent = 0, errors = 0, lastSentAt = 0;

  function ensure() {
    if (socket) return socket;
    socket = dgramMod.createSocket('udp4');
    /* socket 出错不能拖垮主进程：记数 + 日志，下次发送重试。 */
    socket.on('error', (e) => { errors += 1; log('[vmc-osc] socket 错误：' + ((e && e.message) || String(e))); });
    return socket;
  }

  /** 发送一组 OSC packet（buffer 数组）。 */
  function send(packets) {
    if (!Array.isArray(packets) || packets.length === 0) return { ok: true, sent: 0 };
    try {
      const s = ensure();
      for (const p of packets) {
        if (!Buffer.isBuffer(p) || p.length === 0) continue;
        s.send(p, port, host, () => {});
        sent += 1;
      }
      lastSentAt = Date.now();
      return { ok: true, sent: packets.length };
    } catch (e) {
      errors += 1;
      log('[vmc-osc] 发送失败：' + ((e && e.message) || String(e)));
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /** 发一组 BlendShape（自动补 Apply）。 */
  function sendBlends(blends) {
    const packets = blendPackets(blends);
    if (!packets.length) return { ok: true, sent: 0 };
    return send([okPacket(true), ...packets, timePacket(Date.now() / 1000)]);
  }

  /** 从 ORB 的情绪/lip 状态发 VMC。 */
  function sendState(state) {
    if (!state || typeof state !== 'object') return { ok: true, sent: 0 };
    const blends = {};
    const emotion = String(state.emotion || state.expression || '').toLowerCase().slice(0, 40);
    const mapped = EMOTION_BLENDS[emotion];
    if (mapped) Object.assign(blends, mapped);
    if (state.lip != null) Object.assign(blends, lipBlends(state.lip));
    if (!Object.keys(blends).length) return { ok: true, sent: 0 };
    return sendBlends(blends);
  }

  function sendEye(x, y, z) { return send([eyePacket(x, y, z)]); }

  function status() {
    return { host, port, enabled: !!socket, sent, errors, lastSentAt };
  }

  function close() {
    if (!socket) return;
    try { socket.close(); } catch { /* 退出路径不抛 */ }
    socket = null;
  }

  return { send, sendBlends, sendState, sendEye, status, close, host, port };
}

export default {
  VMC_PORT_DEFAULT, VMCPORT_MIN, VMCPORT_MAX,
  encodeOsc, oscS, oscI, oscF,
  blendPackets, okPacket, timePacket, eyePacket, rootPacket,
  EMOTION_BLENDS, lipBlends, createVmcSender,
};
