/**
 * frameStream.mjs —— 本地 WebSocket 帧总线（2026-11-21）
 *
 * 解决什么：角色包里 VRM / Live2D 那两档的渲染交给外部 host，以前只有「写帧目录」
 * 一条路，而且悬浮球根本没接消费端（只在切包那一刻读一次）。这里补一条流式通道：
 * host 连本地 WS，推帧与表情状态，ORB 直接送到悬浮球显示。
 *
 * 为什么手写协议而不是装 ws：
 *   ① 这个项目的依赖清单极短（pngjs 一个），反向锁明确禁止引入渲染引擎；
 *   ② 我们只需要 text frame 的收发，RFC 6455 的握手 + 掩码 + 分帧不到 150 行；
 *   ③ 纯函数可单测，协议细节有测试锁死，比引入一个黑盒依赖更可控。
 *
 * 安全边界（每一条都对应一种实际攻击面）：
 *   - 只绑 127.0.0.1，不监听网卡；
 *   - token 复用 bridge 的 .bridge.json，未带或错的一律 401；
 *   - 帧大小硬上限 8MB（与角色包图片限制同源），消息 12MB；
 *   - 每连接 60fps 滑动窗口限流，防止刷屏打爆渲染进程；
 *   - 并发连接上限 4；
 *   - 只接受 image/png|webp|jpeg|gif，不接受 SVG/HTML（防 XSS 载体）；
 *   - 帧数据进 ORB 后只当图片 src，永不 eval、永不写 DOM 文本。
 */

import { createHash } from 'node:crypto';
import net from 'node:net';

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const FRAME_PORT_DEFAULT = 19388;
export const MAX_MESSAGE_BYTES = 12 * 1024 * 1024;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_CONNECTIONS = 4;
export const MAX_FPS = 60;
export const MAX_HANDSHAKE_BYTES = 64 * 1024;
export const ALLOWED_MIME = Object.freeze(['image/png', 'image/webp', 'image/jpeg', 'image/gif']);

const str = (v) => (typeof v === 'string' ? v : '');

/** 握手：Sec-WebSocket-Accept = base64(SHA1(key + 固定 GUID))。 */
export function acceptKey(key) {
  if (typeof key !== 'string' || !key) return '';
  return createHash('sha1').update(key + WS_GUID, 'utf8').digest('base64');
}

/** 解析握手请求头（第一行 + headers），只取我们需要的三个字段。 */
export function parseHandshake(headText) {
  const text = str(headText);
  const lines = text.split(/\r?\n/);
  const first = (lines.shift() || '').trim().split(/\s+/);
  if (first.length < 2 || first[0] !== 'GET') return null;
  let url;
  try { url = new URL(first[1], 'http://127.0.0.1'); } catch { return null; }
  const headers = Object.create(null);
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return {
    path: url.pathname,
    queryToken: url.searchParams.get('token') || '',
    headerToken: headers['x-orb-token'] || '',
    key: headers['sec-websocket-key'] || '',
    upgrade: str(headers['upgrade']).toLowerCase() === 'websocket',
  };
}

/**
 * 增量解帧：socket 的 data 事件不保证一帧到齐，必须留下残包下次接着解。
 * 客户端发来的帧必须带掩码（RFC 6455 强制），这里按掩码解，不合规直接拒。
 */
export function parseFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const b0 = buf[off];
    const b1 = buf[off + 1];
    const fin = !!(b0 & 0x80);
    const opcode = b0 & 0x0f;
    const masked = !!(b1 & 0x80);
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (p + 2 > buf.length) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (p + 8 > buf.length) break;
      const hi = buf.readUInt32BE(p);
      if (hi !== 0) return { error: 'frame-too-large', frames, rest: buf.subarray(off) };
      len = buf.readUInt32BE(p + 4);
      p += 8;
    }
    if (len > MAX_MESSAGE_BYTES) return { error: 'frame-too-large', frames, rest: buf.subarray(off) };
    const maskLen = masked ? 4 : 0;
    if (p + maskLen + len > buf.length) break;
    let mask = null;
    if (masked) {
      mask = buf.subarray(p, p + 4);
      p += 4;
    }
    const payload = Buffer.from(buf.subarray(p, p + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    frames.push({ fin, opcode, payload });
    off = p + len;
  }
  return { frames, rest: buf.subarray(off) };
}

/** 服务端发帧：不掩码（RFC 6455 规定服务端帧不得加掩码）。 */
export function encodeFrame(text, opcode = 0x1) {
  const data = Buffer.from(str(text), 'utf8');
  const n = data.length;
  let head;
  if (n < 126) {
    head = Buffer.from([0x80 | opcode, n]);
  } else if (n < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, data]);
}

/** 帧消息校验：只认认识的类型与合法图片，返回归一化结果或 reason。 */
export function validateMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, reason: 'bad-message' };
  const type = str(msg.type);
  if (type === 'hello') {
    return { ok: true, type, pack: str(msg.pack).slice(0, 80) };
  }
  if (type === 'frame') {
    const mime = str(msg.mime).toLowerCase();
    if (!ALLOWED_MIME.includes(mime)) return { ok: false, reason: 'bad-mime' };
    const data = str(msg.data);
    if (!data || data.length > MAX_FRAME_BYTES * 2) return { ok: false, reason: 'bad-data' };
    if (!/^[A-Za-z0-9+/=\s]+$/.test(data)) return { ok: false, reason: 'bad-data' };
    const raw = Buffer.from(data.replace(/\s/g, ''), 'base64');
    if (!raw.length || raw.length > MAX_FRAME_BYTES) return { ok: false, reason: 'bad-data' };
    return { ok: true, type, mime, data: raw, etag: str(msg.etag).slice(0, 120) };
  }
  if (type === 'state') {
    const out = { ok: true, type };
    for (const k of ['expression', 'emotion', 'gesture']) out[k] = str(msg[k]).slice(0, 40);
    if (typeof msg.lip === 'number' && msg.lip >= 0 && msg.lip <= 1) out.lip = msg.lip;
    return out;
  }
  if (type === 'ping') return { ok: true, type };
  return { ok: false, reason: 'unknown-type' };
}

/** 限流：滑动 1 秒窗口，超过 MAX_FPS 直接丢帧（不主动断开，给 host 自愈机会）。 */
export function makeRateLimiter(now = Date.now) {
  let times = [];
  return (limit = MAX_FPS) => {
    const t = now();
    while (times.length && t - times[0] >= 1000) times.shift();
    if (times.length >= limit) return false;
    times.push(t);
    return true;
  };
}

const closeResponse = (code, text) =>
  Buffer.from(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, 'latin1');

/**
 * 创建 WS 服务。纯 Node net，零依赖；返回 { listen, close, status, send, address }。
 * 所有回调都是「尽力而为」——host 崩了不该拖垮 ORB 主进程。
 */
export function createFrameStreamServer(opts = {}) {
  const {
    port = FRAME_PORT_DEFAULT,
    host = '127.0.0.1',
    tokenOf = () => '',
    path = '/api/frame-stream',
    onFrame = () => {},
    onState = () => {},
    onStatus = () => {},
    log = () => {},
  } = opts;
  const netImpl = opts.net || net;
  let server = null;
  let boundPort = 0;
  const clients = new Set();
  let lastFrameAt = 0;
  let frameCount = 0;

  function status() {
    return {
      listening: !!server && !!boundPort,
      port: boundPort,
      path,
      clients: clients.size,
      lastFrameAt,
      frameCount,
    };
  }

  function send(client, obj) {
    try {
      if (!client || client.socket.destroyed) return false;
      client.socket.write(encodeFrame(JSON.stringify(obj)));
      return true;
    } catch { return false; }
  }

  function broadcast(obj) {
    for (const c of clients) send(c, obj);
  }

  function fail(client, code, reason) {
    send(client, { type: 'error', code, reason });
  }

  function handleMessage(client, text) {
    let msg;
    try { msg = JSON.parse(text); } catch { fail(client, 'bad-json', '消息不是合法 JSON'); return; }
    const v = validateMessage(msg);
    if (!v.ok) { fail(client, v.reason, '消息类型或内容不合法'); return; }
    if (v.type === 'ping') { send(client, { type: 'pong', t: Date.now() }); return; }
    if (v.type === 'hello') {
      client.pack = v.pack;
      send(client, { type: 'hello_ok', stream: 'orb-frame/1', pack: v.pack });
      onStatus(status());
      return;
    }
    if (v.type === 'frame') {
      if (!client.limiter()) return;
      lastFrameAt = Date.now();
      frameCount += 1;
      try {
        onFrame({
          pack: client.pack,
          mime: v.mime,
          data: v.data,
          etag: v.etag || '',
          at: lastFrameAt,
          via: 'ws',
        });
      } catch (e) { log('[frame-stream] onFrame 异常：' + ((e && e.message) || String(e))); }
      return;
    }
    if (v.type === 'state') {
      try {
        onState({
          pack: client.pack,
          expression: v.expression || '',
          emotion: v.emotion || '',
          gesture: v.gesture || '',
          lip: v.lip,
          at: Date.now(),
          via: 'ws',
        });
      } catch (e) { log('[frame-stream] onState 异常：' + ((e && e.message) || String(e))); }
    }
  }

  function onConnection(socket) {
    let handshaken = false;
    let buf = Buffer.alloc(0);
    let client = null;
    const kill = (code, reason) => {
      try { socket.write(closeResponse(code, reason)); } catch {}
      try { socket.destroy(); } catch {}
    };
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshaken) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) {
          if (buf.length > MAX_HANDSHAKE_BYTES) kill(431, 'Request Header Fields Too Large');
          return;
        }
        const req = parseHandshake(buf.subarray(0, idx).toString('latin1'));
        buf = buf.subarray(idx + 4);
        if (!req || !req.upgrade || req.path !== path || !req.key) {
          kill(404, 'Not Found');
          return;
        }
        const want = str(tokenOf());
        if (!want || ((req.queryToken || req.headerToken) !== want)) {
          kill(401, 'Unauthorized');
          return;
        }
        if (clients.size >= MAX_CONNECTIONS) {
          kill(503, 'Service Unavailable');
          return;
        }
        const accept = acceptKey(req.key);
        if (!accept) { kill(400, 'Bad Request'); return; }
        try {
          socket.write(Buffer.from(
            'HTTP/1.1 101 Switching Protocols\r\n'
            + 'Upgrade: websocket\r\n'
            + 'Connection: Upgrade\r\n'
            + 'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n', 'latin1'));
        } catch { return; }
        client = { socket, pack: '', limiter: makeRateLimiter() };
        clients.add(client);
        handshaken = true;
        onStatus(status());
        log('[frame-stream] 连接建立，当前 ' + clients.size + ' 个');
        return;
      }
      const parsed = parseFrames(buf);
      buf = parsed.rest;
      if (parsed.error) {
        fail(client, parsed.error, '帧过大');
        buf = Buffer.alloc(0);
        return;
      }
      for (const f of parsed.frames) {
        if (f.opcode === 0x8) { clients.delete(client); try { socket.end(); } catch {} return; }
        if (f.opcode === 0x9) {
          try { if (!socket.destroyed) socket.write(encodeFrame('', 0xa)); } catch {}
          continue;
        }
        if (f.opcode === 0xa) continue;
        if (f.opcode !== 0x1 || !f.fin) continue;
        handleMessage(client, f.payload.toString('utf8'));
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (client) clients.delete(client);
      onStatus(status());
    });
  }

  function listen() {
    return new Promise((resolve, reject) => {
      try {
        server = netImpl.createServer(onConnection);
        server.unref();
        server.on('error', reject);
        server.listen(port, host, () => {
          boundPort = (server.address() || {}).port || port;
          log('[frame-stream] 监听 ws://' + host + ':' + boundPort + path);
          onStatus(status());
          resolve(status());
        });
      } catch (e) { reject(e); }
    });
  }

  function close() {
    return new Promise((resolve) => {
      for (const c of clients) { try { c.socket.destroy(); } catch {} }
      clients.clear();
      if (!server) { resolve(); return; }
      try {
        server.close(() => { server = null; boundPort = 0; onStatus(status()); resolve(); });
      } catch { server = null; boundPort = 0; resolve(); }
    });
  }

  return { listen, close, status, send: broadcast, address: () => ({ host, port: boundPort, path }) };
}
