/* C-3 角色包存储与生命周期 —— characterStore 回归
 * （2026-11-13：Live2D 因 Expandable Application 条款不可用，改走零 SDK 的角色包路线。）
 *
 * 每个用例用独立的临时根目录，跑完即删。测的是「装上去之后会不会留残骸、
 * 删了之后球会不会变空白」这类真实事故，不是函数返回值好不好看。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCharacterStore, mimeOf, BUILTIN_ID, BUILTIN_ANIME25D_ID, STAGING_DIR } from '../characterStore.mjs';
import { SCHEMA, RENDERER, DENY } from '../characterPack.mjs';

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orb-char-'));

/* 一张假的 PNG：内容无所谓，校验只看扩展名与体积。 */
const png = (n = 32) => Buffer.alloc(n, 0x89);

function makeStore() {
  const root = tmpRoot();
  return { root, store: createCharacterStore({ root }) };
}

const manifest = (over = {}) => Buffer.from(JSON.stringify({
  schema: SCHEMA, id: 'cute-cat', name: '小猫', base: 'face.png', ...over,
}), 'utf8');

function minPack(over = {}) {
  return {
    files: [
      { path: 'orb.character.json', data: manifest(over) },
      { path: 'face.png', data: png(64) },
    ],
  };
}

test('CS-1 装机成功并在列表里带上内置包', () => {
  const { root, store } = makeStore();
  try {
    const r = store.install(minPack());
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.id, 'cute-cat');
    assert.equal(r.replaced, false);
    assert.equal(r.summary.expressions, 0);

    const list = store.list();
    assert.equal(list.length, 3, '两个内置 + 用户一条');
    assert.equal(list[0].id, BUILTIN_ID, '内置永远排第一，用户不该看到空列表');
    assert.equal(list[1].id, BUILTIN_ANIME25D_ID, '第二内置包紧跟其后');
    assert.equal(list[2].id, 'cute-cat');
    assert.equal(store.exists('cute-cat'), true);
    assert.ok(fs.existsSync(path.join(root, 'cute-cat', 'face.png')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-2 没有清单 → 拒，且不留下目录', () => {
  const { root, store } = makeStore();
  try {
    const r = store.install({ files: [{ path: 'face.png', data: png() }] });
    assert.equal(r.ok, false);
    assert.equal(r.code, DENY.NO_ENTRY);
    assert.equal(fs.existsSync(path.join(root, 'cute-cat')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-3 清单提到的图不在包里 → 拒（避免装上才发现缺图）', () => {
  const { root, store } = makeStore();
  try {
    const r = store.install({
      files: [{ path: 'orb.character.json', data: manifest({ expressions: { think: 'e/think.gif' } }) }],
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, DENY.MISSING_FILE);
    assert.equal(fs.existsSync(path.join(root, 'cute-cat')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-4 携带脚本 → 整包拒，磁盘上一个字节都不写', () => {
  const { root, store } = makeStore();
  try {
    const r = store.install({
      files: [
        { path: 'orb.character.json', data: manifest() },
        { path: 'face.png', data: png() },
        { path: 'run.js', data: Buffer.from('process.exit(1)') },
      ],
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, DENY.SCRIPT);
    assert.equal(fs.existsSync(path.join(root, 'cute-cat')), false);
    /* staging 里也不能留残骸 */
    const stage = path.join(root, STAGING_DIR);
    assert.equal(fs.existsSync(stage) && fs.readdirSync(stage).length > 0, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-5 同名重装是升级：旧文件不残留', () => {
  const { root, store } = makeStore();
  try {
    assert.equal(store.install(minPack()).ok, true);
    fs.writeFileSync(path.join(root, 'cute-cat', 'stale.png'), png(8));

    const r = store.install({
      files: [
        { path: 'orb.character.json', data: manifest({ name: '小猫 v2' }) },
        { path: 'face.png', data: png(128) },
      ],
    });
    assert.equal(r.ok, true);
    assert.equal(r.replaced, true);
    assert.equal(store.get('cute-cat').name, '小猫 v2');
    assert.equal(fs.existsSync(path.join(root, 'cute-cat', 'stale.png')), false, '升级要换整目录，不能只覆盖同名文件');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-6 激活与回落：删掉当前激活的包，自动回到内置，不留空白', () => {
  const { root, store } = makeStore();
  try {
    assert.equal(store.activeId(), BUILTIN_ID, '没设过就是内置');
    store.install(minPack());
    const a = store.activate('cute-cat');
    assert.equal(a.ok, true);
    assert.equal(store.activeId(), 'cute-cat');

    const rm = store.remove('cute-cat');
    assert.equal(rm.ok, true);
    assert.equal(rm.active, BUILTIN_ID, '激活的包被删必须回落，否则球会变空白');
    assert.equal(store.activeId(), BUILTIN_ID);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-7 取资源：正常读、带内容哈希、越界一律拒', () => {
  const { root, store } = makeStore();
  try {
    store.install(minPack());
    const a = store.asset('cute-cat', 'face.png');
    assert.equal(a.ok, true);
    assert.equal(a.mime, 'image/png');
    assert.equal(a.bytes, 64);
    assert.equal(typeof a.etag, 'string');
    assert.equal(a.etag.length, 16);

    assert.equal(store.asset('cute-cat', '../outside.png').code, DENY.BAD_PATH);
    assert.equal(store.asset('cute-cat', '/etc/passwd').code, DENY.BAD_PATH);
    assert.equal(store.asset('cute-cat', 'nope.png').code, DENY.MISSING_FILE);
    assert.equal(store.asset('未装', 'face.png').code, DENY.BAD_ID, 'id 不合法要拒');
    assert.equal(store.asset('nobody', 'face.png').code, DENY.MISSING_FILE);

    /* 同名文件内容换了，etag 必须变 —— 否则页面会一直显示旧图 */
    fs.writeFileSync(path.join(root, 'cute-cat', 'face.png'), png(999));
    assert.notEqual(store.asset('cute-cat', 'face.png').etag, a.etag);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-8 内置包受保护：不能删、不走 asset 通道、不能顶替', () => {
  const { root, store } = makeStore();
  try {
    const rm = store.remove(BUILTIN_ID);
    assert.equal(rm.ok, false);
    assert.equal(rm.code, 'builtin-protected');

    const a = store.asset(BUILTIN_ID, 'icon.png');
    assert.equal(a.ok, false);
    assert.equal(a.code, 'builtin-external', '内置资源由页面自己加载');

    const clash = store.install(minPack({ id: BUILTIN_ID }));
    assert.equal(clash.ok, false);
    assert.equal(clash.code, DENY.BAD_ID, '用户包不能占用内置 id');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-9 外部渲染器：目录由 ORB 建，只认约定文件名', () => {
  const { root, store } = makeStore();
  try {
    const r = store.install({
      files: [
        {
          path: 'orb.character.json',
          /* external 包不带底图：内容由外部渲染器现写，所以 base 必须显式清空，
             否则清单里写着 face.png 而包里没有，会被完整性校验拦下。 */
          data: manifest({ id: 'ext-char', base: '', renderer: RENDERER.EXTERNAL, external: { pattern: 'frame_*.png', fps: 24 } }),
        },
      ],
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    const dir = store.liveDir('ext-char');
    assert.ok(dir && fs.existsSync(dir), 'ORB 负责建目录');

    assert.equal(store.latestFrame('ext-char'), null, '还没写字就是没有帧，不给假数据');

    fs.writeFileSync(path.join(dir, 'frame_0001.png'), png(16));
    fs.writeFileSync(path.join(dir, 'frame_0002.png'), png(32));
    const f = store.latestFrame('ext-char');
    assert.equal(f.ok, true);
    assert.equal(f.bytes, 32, '取序号最大的那一帧');
    assert.equal(f.mime, 'image/png');

    /* 不是约定期望的扩展名不会被当成帧 */
    fs.writeFileSync(path.join(dir, 'frame_9999.js'), Buffer.from('x'));
    assert.equal(store.latestFrame('ext-char').bytes, 32);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-10 stats 只报计数与上限，不带任何包内容', () => {
  const { root, store } = makeStore();
  try {
    store.install(minPack({ name: '很私密的名字' }));
    const s = store.stats();
    const json = JSON.stringify(s);
    assert.equal(json.includes('私密'), false);
    assert.equal(s.userPacks, 1);
    assert.equal(s.installed, 1);
    assert.equal(s.active, BUILTIN_ID);
    assert.equal(typeof s.bytes, 'number');
    assert.ok(s.limits.maxTotalBytes > 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('CS-11 mime 映射与未知扩展名兜底', () => {
  assert.equal(mimeOf('a.PNG'), 'image/png');
  assert.equal(mimeOf('a.gif'), 'image/gif');
  assert.equal(mimeOf('a.webp'), 'image/webp');
  assert.equal(mimeOf('a.avif'), 'image/avif');
  assert.equal(mimeOf('a.xyz'), 'application/octet-stream');
  assert.equal(mimeOf(''), 'application/octet-stream');
});
