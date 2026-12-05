/* fileRead 纯逻辑测试：路径闸门 / 软链复查 / 二进制检测 / 有界读取 / 永不抛。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPath, checkResolved, looksBinary, readFile, MAX_BYTES } from '../fileRead.mjs';

/* 假 fs：可读文件表 + 目录表 + realpath 映射（用于软链逃逸测试）。 */
function fakeFs(files, opts = {}) {
  return {
    async stat(p) {
      if (opts.dirs && opts.dirs.has(p)) return { isDirectory: () => true, size: 0 };
      const b = files[p];
      if (b === undefined) throw new Error('ENOENT');
      return { isDirectory: () => false, size: Buffer.byteLength(b) };
    },
    async realpath(p) { return (opts.links && opts.links[p]) || p; },
    async readPrefix(p, n) {
      const b = Buffer.from(files[p] ?? '');
      return b.subarray(0, Math.min(n, b.length));
    },
    async read(p, n) {
      const b = Buffer.from(files[p] ?? '');
      return b.subarray(0, Math.min(n, b.length));
    },
  };
}

test('FR-1 路径闸门：合法绝对路径放行', () => {
  for (const p of ['D:\\work\\a.md', 'C:/Users/me/report.txt', '/home/me/a.md', '/tmp/log 2026.log']) {
    assert.equal(checkPath(p).ok, true, p + ' 应放行');
  }
});

test('FR-2 路径闸门：URL / 设备 / UNC / 相对路径拒绝', () => {
  assert.match(checkPath('https://x.com/a').reason, /网址/);
  assert.match(checkPath('file:///C:/a').reason, /网址|网址/);
  assert.match(checkPath('\\\\.\\PhysicalDrive0').reason, /设备路径/);
  assert.match(checkPath('\\\\server\\share\\a').reason, /UNC|网络共享/);
  assert.match(checkPath('a.md').reason, /绝对路径/);
});

test('FR-3 路径闸门：系统目录 / 凭据目录 / 敏感文件名拒绝', () => {
  assert.match(checkPath('C:\\Windows\\System32\\config\\SAM').reason, /系统|凭据/);
  assert.match(checkPath('C:\\Users\\me\\.ssh\\id_rsa').reason, /系统|凭据/);
  assert.match(checkPath('/etc/passwd').reason, /系统|凭据/);
  assert.match(checkPath('/home/me/.aws/credentials').reason, /系统|凭据/);
  assert.match(checkPath('D:\\data\\.env').reason, /凭据/);
  assert.match(checkPath('D:\\data\\shadow').reason, /凭据/);
});

test('FR-4 路径闸门：二进制 / 压缩包扩展名拒绝', () => {
  for (const p of ['D:\\a.exe', 'D:\\a.zip', '/home/a.db', 'C:\\x\\photo.png']) {
    assert.match(checkPath(p).reason, /二进制|压缩包/, p);
  }
});

test('FR-4b 路径闸门：合法用户路径里含 "credentials" 之类普通词不误伤（分段精确匹配）', () => {
  assert.equal(checkPath('D:\\work\\credentials-report.md').ok, true);
  assert.equal(checkPath('C:\\Users\\me\\Downloads\\note.txt').ok, true);
});

test('FR-5 二进制检测：NUL 直接判二进制，控制字符占比超阈值判二进制', () => {
  assert.equal(looksBinary(Buffer.from([0x41, 0x42, 0x00, 0x43])), true);
  const ctrl = Buffer.from(Array.from({ length: 100 }, (_, i) => (i % 3 === 0 ? 1 : 0x41)));
  assert.equal(looksBinary(ctrl), true);
  assert.equal(looksBinary(Buffer.from('这是一段正常的中文文本\n第二行')), false);
});

test('FR-6 readFile：正常读取全文，返回 path/name/chars/bytes', async () => {
  const text = '报告正文\n第二行内容\n' + '数据'.repeat(50);
  const fs = fakeFs({ 'D:\\work\\a.md': text });
  const r = await readFile('D:\\work\\a.md', { fsImpl: fs });
  assert.equal(r.ok, true);
  assert.equal(r.text, text);
  assert.equal(r.chars, text.length);
  assert.equal(r.name, 'a.md');
  assert.equal(r.truncated, false);
});

test('FR-7 readFile：文件读不到 / 目录 / 二进制都给可解释 reason，永不抛', async () => {
  const missing = await readFile('D:\\nope.txt', { fsImpl: fakeFs({}), realpath: false });
  assert.match(missing.reason, /读不到|删除|权限/);
  const dir = await readFile('D:\\adir', { fsImpl: fakeFs({}, { dirs: new Set(['D:\\adir']) }), realpath: false });
  assert.match(dir.reason, /目录/);
  const bin = await readFile('D:\\a.md', { fsImpl: fakeFs({ 'D:\\a.md': 'A\u0000B' }), realpath: false });
  assert.match(bin.reason, /二进制/);
});

test('FR-8 readFile：软链指向敏感目录被 realpath 复查拦下', async () => {
  const fs = fakeFs(
    { 'D:\\work\\link.md': '看似无害的文本' },
    { links: { 'D:\\work\\link.md': 'C:\\Windows\\System32\\secret.ini' } }
  );
  const r = await readFile('D:\\work\\link.md', { fsImpl: fs });
  assert.equal(r.ok, false);
  assert.match(r.reason, /软链|指向禁区/);
});

test('FR-9 readFile：超大文件有界读取并标 truncated', async () => {
  const big = 'x'.repeat(MAX_BYTES + 5000);
  const fs = fakeFs({ 'D:\\big.txt': big });
  const r = await readFile('D:\\big.txt', { fsImpl: fs, realpath: false });
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true);
  assert.ok(r.bytes <= MAX_BYTES);
  assert.ok(r.chars <= 40000);
});

test('FR-10 readFile：注入 fs 抛错时不冒泡，返回 ok:false', async () => {
  const fs = {
    async stat() { throw new Error('boom'); },
    async realpath() { throw new Error('boom'); },
    async readPrefix() { throw new Error('boom'); },
    async read() { throw new Error('boom'); },
  };
  const r = await readFile('D:\\x.md', { fsImpl: fs });
  assert.equal(r.ok, false);
  assert.match(r.reason, /读不到|失败/);
});

test('FR-11 checkResolved：无 realpath 能力时退回原路径，不阻断', async () => {
  const r = await checkResolved({ ok: true, path: 'D:\\a.md' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.real, 'D:\\a.md');
});
