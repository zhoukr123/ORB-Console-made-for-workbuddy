import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import {
  VMC_PORT_DEFAULT, encodeOsc, oscS, oscI, oscF,
  blendPackets, okPacket, timePacket, eyePacket, rootPacket,
  EMOTION_BLENDS, lipBlends, createVmcSender,
} from '../vmcOsc.mjs';

/* ---------- OSC 编码解码（测试内自带最小解码器，避免自证） ---------- */

function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end += 1;
  return { value: buf.subarray(off, end).toString('utf8'), next: off + Math.ceil((end - off + 1) / 4) * 4 };
}
function decodeOsc(buf) {
  const a = readString(buf, 0);
  const t = readString(buf, a.next);
  const tags = t.value.slice(1);
  const args = [];
  let off = t.next;
  for (const tag of tags) {
    if (tag === 'i') { args.push({ type: 'i', value: buf.readInt32BE(off) }); off += 4; }
    else if (tag === 'f') { args.push({ type: 'f', value: buf.readFloatBE(off) }); off += 4; }
    else if (tag === 's') { const s = readString(buf, off); args.push({ type: 's', value: s.value }); off = s.next; }
    else throw new Error('bad tag ' + tag);
  }
  return { address: a.value, args };
}

test('OSC-01 默认端口', () => { assert.equal(VMC_PORT_DEFAULT, 39539); });

test('OSC-02 编码 4 字节对齐 + big-endian', () => {
  const buf = encodeOsc('/a', [oscI(1), oscF(0.5), oscS('hi')]);
  assert.equal(buf.length % 4, 0);
  const d = decodeOsc(buf);
  assert.equal(d.address, '/a');
  assert.deepEqual(d.args.map((x) => x.type), ['i', 'f', 's']);
  assert.equal(d.args[0].value, 1);
  assert.equal(d.args[1].value, 0.5);
  assert.equal(d.args[2].value, 'hi');
});

test('OSC-03 地址含非 ASCII 也正确对齐', () => {
  const buf = encodeOsc('/表情/开心', [oscF(1)]);
  assert.equal(buf.length % 4, 0);
  assert.equal(decodeOsc(buf).address, '/表情/开心');
});

test('OSC-04 blendPackets 产出 Val + Apply', () => {
  const ps = blendPackets({ Joy: 1, Aa: 0.5 });
  assert.equal(ps.length, 3);
  assert.equal(decodeOsc(ps[0]).address, '/VMC/Ext/Blend/Val');
  assert.deepEqual(decodeOsc(ps[0]).args.map((x) => x.value), ['Joy', 1]);
  assert.equal(decodeOsc(ps[1]).address, '/VMC/Ext/Blend/Val');
  assert.equal(decodeOsc(ps[2]).address, '/VMC/Ext/Blend/Apply');
  assert.deepEqual(decodeOsc(ps[2]).args, []);
});

test('OSC-05 blendPackets 空输入不产包', () => {
  assert.deepEqual(blendPackets({}), []);
  assert.deepEqual(blendPackets(null), []);
});

test('OSC-06 blend 值钳制到 0-1', () => {
  const ps = blendPackets({ Joy: 5, Aa: -3 });
  assert.equal(decodeOsc(ps[0]).args[1].value, 1);
  assert.equal(decodeOsc(ps[1]).args[1].value, 0);
});

test('OSC-07 ok / time / eye / root 报文格式正确', () => {
  assert.equal(decodeOsc(okPacket(true)).args[0].value, 1);
  assert.equal(decodeOsc(okPacket(false)).args[0].value, 0);
  assert.match(decodeOsc(timePacket(1.25)).address, /^\/VMC\/Ext\/T$/);
  const eye = decodeOsc(eyePacket(1, -2, 3));
  assert.equal(eye.address, '/VMC/Ext/Set/Eye');
  assert.deepEqual(eye.args.map((x) => x.value), [1, 1, -2, 3]);
  const root = decodeOsc(rootPacket('orb', { x: 1 }, {}));
  assert.equal(root.address, '/VMC/Ext/Root/Pos');
  assert.equal(root.args.length, 8);
  assert.equal(root.args[7].value, 1); // 默认 q.w = 1
});

test('OSC-08 情绪映射用 VRM0 名（大小写敏感）', () => {
  assert.deepEqual(EMOTION_BLENDS.joy, { Joy: 1 });
  assert.deepEqual(EMOTION_BLENDS.angry, { Angry: 1 });
  assert.deepEqual(EMOTION_BLENDS.sorrow, { Sorrow: 1 });
  assert.deepEqual(lipBlends(0.8), { Aa: 0.8 });
  assert.deepEqual(lipBlends(0), {});
  assert.deepEqual(lipBlends(-1), {});
});

test('OSC-09 sendState 把情绪 + 口型合并播报', () => {
  const sent = [];
  const fakeDgram = { createSocket: () => ({ on() {}, send(p, port, host, cb) { sent.push({ p, port, host }); cb && cb(); }, close() {} }) };
  const s = createVmcSender({ dgram: fakeDgram, port: 40000 });
  const r = s.sendState({ emotion: 'joy', lip: 0.6 });
  assert.equal(r.ok, true);
  assert.ok(sent.length >= 4);
  const addrs = sent.map((x) => decodeOsc(x.p).address);
  assert.ok(addrs.includes('/VMC/Ext/Blend/Val'));
  assert.ok(addrs.includes('/VMC/Ext/Blend/Apply'));
  const names = sent.filter((x) => decodeOsc(x.p).address === '/VMC/Ext/Blend/Val').map((x) => decodeOsc(x.p).args[0].value);
  assert.ok(names.includes('Joy'));
  assert.ok(names.includes('Aa'));
  assert.equal(sent[0].host, '127.0.0.1');
  assert.equal(sent[0].port, 40000);
  s.close();
});

test('OSC-10 未知情绪不发多余包', () => {
  const sent = [];
  const fakeDgram = { createSocket: () => ({ on() {}, send(p) { sent.push(p); }, close() {} }) };
  const s = createVmcSender({ dgram: fakeDgram });
  s.sendState({ emotion: 'totally-unknown', lip: null });
  assert.equal(sent.length, 0);
  s.close();
});

test('OSC-11 status 反映发送计数与回环地址', () => {
  const fakeDgram = { createSocket: () => ({ on() {}, send(p, port, host, cb) { cb && cb(); }, close() {} }) };
  const s = createVmcSender({ dgram: fakeDgram, port: 12345 });
  assert.equal(s.host, '127.0.0.1');
  assert.equal(s.port, 12345);
  s.send([encodeOsc('/x', [])]);
  const st = s.status();
  assert.equal(st.sent, 1);
  assert.equal(st.errors, 0);
  assert.ok(st.lastSentAt > 0);
  s.close();
});

test('OSC-12 真 UDP socket 端到端（本地回环）', async () => {
  const port = 39731;
  const receiver = dgram.createSocket('udp4');
  const got = [];
  receiver.on('message', (msg) => { got.push(decodeOsc(msg)); });
  await new Promise((res) => receiver.bind(port, '127.0.0.1', res));
  const s = createVmcSender({ port, log: () => {} });
  s.sendBlends({ Joy: 1 });
  await new Promise((r) => setTimeout(r, 120));
  s.close();
  receiver.close();
  assert.ok(got.length >= 3, '应收到 OK / Val / Apply / T，实际 ' + got.length);
  assert.ok(got.some((m) => m.address === '/VMC/Ext/Blend/Val' && m.args[0].value === 'Joy'));
  assert.ok(got.some((m) => m.address === '/VMC/Ext/Blend/Apply'));
});

test('OSC-13 反向锁：不引第三方 osc / native 依赖', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../vmcOsc.mjs', import.meta.url), 'utf8');
  assert.match(src, /from ['"]node:dgram['"]/);
  assert.doesNotMatch(src, /from ['"](?:osc|osc-js|@benzo\/)/);
  assert.doesNotMatch(src, /require\(['"](?:osc|node-gyp)['"]/);
});
