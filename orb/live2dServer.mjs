/* 桌宠渲染用的本地静态服务（2026-11-21）。
 *
 * 为什么需要它：Cubism Web 版（PIXI）靠 XHR 读 model3.json / 动作 / 贴图，
 * 相对路径解析要求同源。角色包文件在 userData 里，与桌宠页不同源（file://），
 * 直接 XHR 会被 CORS 拦。与其开 webSecurity:false 把整个窗放宽，
 * 不如起一个只绑 127.0.0.1 的静态服务，把 SDK 与当前角色包挂到同一 origin。
 *
 * 零依赖：node:http + node:fs。只服务白名单目录与白名单扩展名，
 * path 穿越一律 403；token 走 query，与帧总线同一套本地密钥思路。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp',
  '.moc3': 'application/octet-stream',
  '.psd': 'application/octet-stream',  // 2.5D 桌宠分层模型（Anime2.5DRig 内置 PSD）
  '.vrma': 'application/octet-stream',  // VRM Animation（VRMA 动作库）
  '.vrm': 'application/octet-stream',  // three-vrm 桌宠模型（GLB 容器，贴图内嵌）
  '.glb': 'model/gltf-binary',
  '.css': 'text/css; charset=utf-8',
});

/** 只服务白名单扩展名，避免把包里的清单/无关文件也暴露出去。 */
const ALLOWED = new Set(Object.keys(MIME));

/**
 * @param {object} opts
 *   pageDir   桌宠前端目录（pet.html + SDK 运行库）
 *   packDirOf (id) => 角色包目录绝对路径；返回空表示不服务
 *   tokenOf   () => 访问令牌；返回空则不校验
 *   log       可选日志函数
 */
export function createLive2dServer(opts = {}) {
  const pageDir = String(opts.pageDir || '');
  const packDirOf = typeof opts.packDirOf === 'function' ? opts.packDirOf : () => '';
  const tokenOf = typeof opts.tokenOf === 'function' ? opts.tokenOf : () => '';
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  if (!pageDir) throw new Error('live2dServer: 需要 pageDir');

  let server = null;
  let port = 0;

  /** 解析 URL → 磁盘路径。返回 null 表示拒绝（穿越 / 非白名单 / 无来源）。 */
  function resolvePath(urlPath) {
    let u;
    try { u = new URL(urlPath, 'http://127.0.0.1'); } catch { return null; }
    const clean = decodeURIComponent(u.pathname || '/');
    const ext = path.extname(clean).toLowerCase();
    if (!ALLOWED.has(ext)) return null;

    /* /pack/<id>/<rel> → 角色包目录；其余 → 桌宠前端目录 */
    const m = /^\/pack\/([A-Za-z0-9-]+)\/(.+)$/.exec(clean);
    let base, rel;
    if (m) {
      base = packDirOf(m[1]);
      if (!base) return null;
      rel = m[2];
    } else {
      base = pageDir;
      rel = clean.replace(/^\/+/, '') || 'pet.html';
    }
    const full = path.resolve(base, rel);
    if (full !== base && !full.startsWith(base + path.sep)) return null;
    return full;
  }

  const handler = (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const want = tokenOf();
      if (want) {
        /* token 两条路都收：query（pet.html 的 fetch 可带）与 cookie（<script src>
           无法带 query，靠 BrowserWindow 预置的 cookie 自动随同源请求送出）。 */
        const cookie = String(req.headers.cookie || '');
        const fromCookie = /(?:^|;\s*)orb_pet=([^;]+)/.exec(cookie);
        const got = u.searchParams.get('token') || (fromCookie && fromCookie[1]) || '';
        if (got !== want) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('forbidden');
          return;
        }
      }
      const full = resolvePath(req.url || '/');
      if (!full) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      let data;
      try { data = fs.readFileSync(full); }
      catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      const headers = {
        'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
        'content-length': data.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      };
      /* 2.5D 桌宠页默认不调用系统摄像头（浏览器标准 Permissions-Policy：
         加载阶段即声明 camera=()，getUserMedia 根本不进权限弹窗）。
         只对该文档下发——自制模型用的编辑器页 index.html、其它桌宠页与 ORB
         其它摄像头路径一律不受影响。麦克风不在范围内，保持原样。 */
      try {
        if (/\/anime25d\/pet_anime25d\.html$/i.test(new URL(req.url || '/', 'http://127.0.0.1').pathname)) {
          headers['permissions-policy'] = 'camera=()';
        }
      } catch {}
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('error');
    }
  };

  return {
    /** 监听随机端口（0 = 系统分配），只绑 127.0.0.1。 */
    async listen() {
      if (server) return { ok: true, port };
      return await new Promise((resolve) => {
        const srv = http.createServer(handler);
        srv.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
        srv.listen(0, '127.0.0.1', () => {
          server = srv;
          port = srv.address().port;
          log('[live2d] 渲染服务就绪 127.0.0.1:' + port);
          resolve({ ok: true, port });
        });
      });
    },
    close() {
      if (!server) return;
      try { server.close(); } catch {}
      server = null;
      port = 0;
    },
    get port() { return port; },
    get running() { return !!server; },
    resolvePath,   // 导出给单测
  };
}
