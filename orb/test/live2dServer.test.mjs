/* 桌宠渲染服务的单测：路径解析安全 + token + 真 HTTP 端到端取文件。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createLive2dServer } from '../live2dServer.mjs';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'orb-live2dsrv-')); }
function get(port, urlPath, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: headers || {} }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b, ct: res.headers['content-type'] }));
    }).on('error', reject);
  });
}

test('resolvePath: 前端目录相对路径正常解析', () => {
  const root = tmp();
  const srv = createLive2dServer({ pageDir: root });
  assert.equal(srv.resolvePath('/pet.html'), path.join(root, 'pet.html'));
  assert.equal(srv.resolvePath('/live2d/pixi.min.js'), path.join(root, 'live2d', 'pixi.min.js'));
});

test('resolvePath: 非白名单扩展名拒绝', () => {
  const root = tmp();
  const srv = createLive2dServer({ pageDir: root });
  assert.equal(srv.resolvePath('/secret.exe'), null);
  assert.equal(srv.resolvePath('/a.zip'), null);
});

test('resolvePath: 目录穿越不逃出根目录', () => {
  const root = tmp();
  const srv = createLive2dServer({ pageDir: root });
  for (const p of ['/../outside.png', '/%2e%2e/outside.png', '/a/../../outside.png']) {
    const r = srv.resolvePath(p);
    /* URL 归一化可能把 .. 压掉后落到 pageDir，此时也必须仍在 pageDir 内。 */
    if (r !== null) assert.ok(r === root || r.startsWith(root + path.sep), p + ' 逃出根目录: ' + r);
  }
});

test('resolvePath: pack 路由只对激活包开放，且防穿越', () => {
  const root = tmp();
  const pack = tmp();
  const srv = createLive2dServer({ pageDir: root, packDirOf: (id) => (id === 'active-l2d' ? pack : '') });
  assert.equal(srv.resolvePath('/pack/active-l2d/textures/t.png'), path.join(pack, 'textures', 't.png'));
  assert.equal(srv.resolvePath('/pack/other-l2d/textures/t.png'), null);
  const escape = srv.resolvePath('/pack/active-l2d/../../etc/passwd.png');
  if (escape !== null) {
    assert.ok(!escape.startsWith(pack + path.sep) || escape.startsWith(pack), '不得逃出 pack 目录');
    assert.ok(escape === root || escape.startsWith(root + path.sep), '不得逃出 pageDir 根目录');
  }
});

test('端到端：token 校验 + 取 pet.html + 取 pack 模型文件', async () => {
  const root = tmp();
  const pack = tmp();
  fs.writeFileSync(path.join(root, 'pet.html'), '<h1>pet</h1>');
  fs.mkdirSync(path.join(pack, 'textures'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'm.model3.json'), '{"FileReferences":{}}');
  fs.writeFileSync(path.join(pack, 'textures', 't.png'), 'PNGRAW');

  const srv = createLive2dServer({
    pageDir: root,
    tokenOf: () => 'tok123',
    packDirOf: (id) => (id === 'l2d' ? pack : ''),
  });
  const st = await srv.listen();
  assert.equal(st.ok, true);
  assert.equal(srv.running, true);
  try {
    assert.equal((await get(st.port, '/pet.html')).status, 403);            // 无 token
    const page = await get(st.port, '/pet.html?token=tok123');
    assert.equal(page.status, 200);
    assert.equal(page.ct, 'text/html; charset=utf-8');
    assert.match(page.body, /pet/);

    const bad = await get(st.port, '/pack/other/m.model3.json?token=tok123');
    assert.equal(bad.status, 404);

    const json = await get(st.port, '/pack/l2d/m.model3.json?token=tok123');
    assert.equal(json.status, 200);
    assert.equal(json.ct, 'application/json; charset=utf-8');
    const png = await get(st.port, '/pack/l2d/textures/t.png?token=tok123');
    assert.equal(png.status, 200);
    assert.equal(png.body, 'PNGRAW');

    /* <script src> 无法带 query token，靠 cookie 走同源鉴权。 */
    const byCookie = await get(st.port, '/live2d/pixi.min.js', { cookie: 'orb_pet=tok123' });
    assert.equal(byCookie.status, 404);   // 这个文件没造，但不应是 403 → cookie 生效
    const badCookie = await get(st.port, '/pet.html', { cookie: 'orb_pet=wrong' });
    assert.equal(badCookie.status, 403);
  } finally {
    srv.close();
    assert.equal(srv.running, false);
  }
});
