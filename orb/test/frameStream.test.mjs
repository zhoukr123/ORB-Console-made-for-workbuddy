/* frameStream 本地帧总线测试：协议纯函数 + 真 socket 端到端握手推帧 + 安全边界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  WS_GUID, acceptKey, parseHandshake, parseFrames, encodeFrame, validateMessage,
  makeRateLimiter, createFrameStreamServer, MAX_FRAME_BYTES, ALLOWED_MIME,
} from '../frameStream.mjs';

const TOKEN = 'test-token-abc';
const PATH = '/api/frame-stream';
const KEY = 'dGhlIHNhbXBsZSBub25jZQ==';

function clientFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  let head;
  if (payload.length < 126) head = Buffer.from([0x81, 0x80 | payload.length]);
  else { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 0x80 | 126; head.writeUInt16BE(payload.length, 2); }
  return Buffer.concat([head, mask, masked]);
}

function handshakeText(token, key = KEY) {
  return `GET ${PATH}?token=${token} HTTP/1.1\r\n`
    + 'Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`;
}

/* 累积式 reader：握手响应与首个 WS 帧可能合并进同一个 TCP 包，
   每次匹配都针对完整累积缓冲，避免"前一个等待者把数据吃掉了"的竞态。 */
function attachReader(socket) {
  const state = { buf: Buffer.alloc(0) };
  socket.on('data', (c) => { state.buf = Buffer.concat([state.buf, c]); });
  return {
    state,
    until(matcher, timeout = 2000) {
      return new Promise((resolve, reject) => {
        if (matcher(state.buf)) { resolve(state.buf); return; }
        const onData = () => {
          if (!matcher(state.buf)) return;
          clearTimeout(timer);
          socket.off('data', onData);
          resolve(state.buf);
        };
        const timer = setTimeout(() => {
          socket.off('data', onData);
          reject(new Error('timeout, got: ' + state.buf.toString('latin1').slice(0, 200)));
        }, timeout);
        socket.on('data', onData);
      });
    },
  };
}

async function connect(port, token, key = KEY) {
  const socket = net.createConnection(port, '127.0.0.1');
  await new Promise((res, rej) => { socket.once('connect', res); socket.once('error', rej); });
  const reader = attachReader(socket);
  socket.write(handshakeText(token, key));
  const head = await reader.until((b) => b.includes('\r\n\r\n'));
  return { socket, reader, response: head.toString('latin1').split('\r\n')[0] };
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

test('FS-1 acceptKey：与 RFC 6455 标准向量一致', () => {
  assert.equal(acceptKey(KEY), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  assert.equal(acceptKey(''), '');
  assert.equal(acceptKey(null), '');
  assert.equal(WS_GUID, '258EAFA5-E914-47DA-95CA-C5AB0DC85B11');
});

test('FS-2 parseHandshake：query/header token、路径、upgrade、key 全取到', () => {
  const r = parseHandshake(handshakeText('q', 'k1'));
  assert.equal(r.path, PATH);
  assert.equal(r.queryToken, 'q');
  assert.equal(r.upgrade, true);
  assert.equal(r.key, 'k1');
  const h = parseHandshake(`GET ${PATH} HTTP/1.1\r\nX-Orb-Token: hdr\r\n\r\n`);
  assert.equal(h.headerToken, 'hdr');
  assert.equal(h.queryToken, '');
  assert.equal(parseHandshake('POST / HTTP/1.1\r\n'), null);
  assert.equal(parseHandshake('not a request'), null);
});

test('FS-3 parseFrames：掩码解码、分片残包、大帧拒绝', () => {
  const f = clientFrame('{"type":"ping"}');
  const full = parseFrames(f);
  assert.equal(full.frames.length, 1);
  assert.equal(full.frames[0].payload.toString(), '{"type":"ping"}');
  assert.equal(full.rest.length, 0);
  const cut = f.subarray(0, 4);
  const partial = parseFrames(cut);
  assert.equal(partial.frames.length, 0);
  assert.equal(partial.rest.length, 4);
  const big = Buffer.alloc(10);
  big[0] = 0x82;
  big[1] = 0x7f;
  big.writeUInt32BE(2, 2);
  big.writeUInt32BE(0xffffffff, 6);
  assert.equal(parseFrames(big).error, 'frame-too-large');
});

test('FS-4 encodeFrame：服务端不掩码，长度分段正确', () => {
  const small = encodeFrame('a');
  assert.equal(small[0] & 0x80, 0x80);
  assert.equal(small[1] & 0x80, 0);
  const mid = encodeFrame('x'.repeat(200));
  assert.equal(mid[1], 126);
  const large = encodeFrame('y'.repeat(70000));
  assert.equal(large[1], 127);
  assert.equal(parseFrames(mid).frames[0].payload.length, 200);
});

test('FS-5 validateMessage：四类消息白名单，非法一律拒', () => {
  assert.deepEqual(validateMessage({ type: 'hello', pack: 'p' }), { ok: true, type: 'hello', pack: 'p' });
  assert.equal(validateMessage({ type: 'ping' }).ok, true);
  assert.equal(validateMessage({ type: 'state', expression: 'happy', lip: 0.5 }).lip, 0.5);
  assert.equal(validateMessage({ type: 'state', lip: 2 }).lip, undefined);
  const png = validateMessage({ type: 'frame', mime: 'image/png', data: Buffer.from('abc').toString('base64') });
  assert.equal(png.ok, true);
  assert.equal(png.data.toString(), 'abc');
  assert.equal(validateMessage({ type: 'frame', mime: 'image/svg+xml', data: 'AAA' }).reason, 'bad-mime');
  assert.equal(validateMessage({ type: 'frame', mime: 'image/png', data: '<script>' }).reason, 'bad-data');
  assert.equal(validateMessage({ type: 'bogus' }).reason, 'unknown-type');
  assert.equal(validateMessage(null).ok, false);
  assert.equal(validateMessage([]).ok, false);
  for (const m of ALLOWED_MIME) {
    assert.equal(validateMessage({ type: 'frame', mime: m, data: 'QQ==' }).ok, true);
  }
  assert.equal(validateMessage({ type: 'frame', mime: 'image/png', data: 'A'.repeat(MAX_FRAME_BYTES * 2 + 10) }).reason, 'bad-data');
});

test('FS-6 makeRateLimiter：60fps 窗口，超出丢弃', () => {
  let t = 1000;
  const limiter = makeRateLimiter(() => t);
  for (let i = 0; i < 60; i++) assert.equal(limiter(), true);
  assert.equal(limiter(), false);
  t = 1999;
  assert.equal(limiter(), false);
  t = 2001;
  assert.equal(limiter(), true);
});

test('FS-7 端到端：握手 101 → hello_ok → frame 回调 → state 回调', async () => {
  const port = await freePort();
  const frames = [];
  const states = [];
  const statuses = [];
  const srv = createFrameStreamServer({
    port, tokenOf: () => TOKEN, path: PATH,
    onFrame: (f) => frames.push(f),
    onState: (s) => states.push(s),
    onStatus: (s) => statuses.push(s),
    log: () => {},
  });
  const st = await srv.listen();
  assert.equal(st.listening, true);
  assert.equal(st.port, port);
  try {
    const { socket, reader, response } = await connect(port, TOKEN);
    assert.match(response, /101 Switching Protocols/);

    socket.write(clientFrame(JSON.stringify({ type: 'hello', pack: 'avatar-vrm' })));
    const helloOk = await reader.until((b) => b.includes('hello_ok'));
    assert.match(helloOk.toString(), /orb-frame\/1/);

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    socket.write(clientFrame(JSON.stringify({ type: 'frame', mime: 'image/png', data: png, etag: 'e1' })));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].etag, 'e1');
    assert.equal(frames[0].via, 'ws');
    assert.equal(frames[0].pack, 'avatar-vrm');
    assert.equal(frames[0].data[1], 0x50);

    socket.write(clientFrame(JSON.stringify({ type: 'state', expression: 'happy', lip: 0.3 })));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(states.length, 1);
    assert.equal(states[0].expression, 'happy');
    assert.equal(states[0].lip, 0.3);

    assert.equal(srv.status().clients, 1);
    assert.equal(srv.status().frameCount, 1);
    socket.destroy();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(srv.status().clients, 0);
  } finally {
    await srv.close();
  }
});

test('FS-8 鉴权与路径：错 token / 无 token / 错路径一律非 101', async () => {
  const port = await freePort();
  const srv = createFrameStreamServer({ port, tokenOf: () => TOKEN, path: PATH, log: () => {} });
  await srv.listen();
  try {
    for (const [token, path] of [['wrong', PATH], ['', PATH], [TOKEN, '/api/other']]) {
      const socket = net.createConnection(port, '127.0.0.1');
      await new Promise((res, rej) => { socket.once('connect', res); socket.once('error', rej); });
      const reader = attachReader(socket);
      const text = `GET ${path}?token=${token} HTTP/1.1\r\n`
        + `Host: 127.0.0.1\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${KEY}\r\n\r\n`;
      socket.write(text);
      const head = await reader.until((b) => b.includes('\r\n\r\n'));
      assert.doesNotMatch(head.toString(), /101/);
      socket.destroy();
    }
  } finally {
    await srv.close();
  }
});

test('FS-9 header token 也可通过，且服务端广播可达', async () => {
  const port = await freePort();
  const srv = createFrameStreamServer({ port, tokenOf: () => TOKEN, path: PATH, log: () => {} });
  await srv.listen();
  try {
    const socket = net.createConnection(port, '127.0.0.1');
    await new Promise((res, rej) => { socket.once('connect', res); socket.once('error', rej); });
    const reader = attachReader(socket);
    socket.write(`GET ${PATH} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n`
      + `Sec-WebSocket-Key: ${KEY}\r\nX-Orb-Token: ${TOKEN}\r\n\r\n`);
    const head = await reader.until((b) => b.includes('\r\n\r\n'));
    assert.match(head.toString(), /101/);
    srv.send({ type: 'expression', name: 'happy' });
    const pushed = await reader.until((b) => b.includes('expression'));
    assert.match(pushed.toString(), /happy/);
    socket.destroy();
  } finally {
    await srv.close();
  }
});

test('FS-10 反向锁：帧总线只依赖 node 内置，不引渲染引擎', () => {
  const src = fs.readFileSync(new URL('../frameStream.mjs', import.meta.url), 'utf8');
  const banned = [
    /\bfrom\s+['"](three|@pixiv\/three-vrm|pixi-live2d-display|cubism|ws)['"]/i,
    /require\(['"](three|ws|cubism)['"]\)/i,
    /WebGLRenderer|new\s+WebSocket\s*\(/i,
  ];
  for (const re of banned) assert.equal(re.test(src), false, '命中禁用模式：' + re);
  assert.match(src, /from 'node:net'/);
  assert.match(src, /from 'node:crypto'/);
});
