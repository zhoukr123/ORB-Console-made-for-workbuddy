/* 智谱 JWT 鉴权适配的接线锁（静态断言）。
 * 锁住三件容易回退的事：
 *   1) bridge 是否 import 了 zhipuAuth；
 *   2) /api/vlm 与 /api/vlm/models 两个端点的 Authorization 是否都走 bearerFor（不能只改一处）；
 *   3) 缓存单例是否模块级共享（避免每次请求重签 / 或干脆没接缓存）。
 * 单测已验签名算法本身；这里是防「模块写了但忘了接」这种最隐蔽的回归。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');

test('ZAB-1 bridge 导入并使用了 zhipuAuth', () => {
  assert.match(bridge, /import \{ bearerFor as zhipuBearerFor \} from "\.\/zhipuAuth\.mjs"/);
  assert.match(bridge, /const zhipuVlmTokenCache = \{\}/, '应有模块级缓存单例');
});

test('ZAB-2 /api/vlm 端点以 bearerFor 结果构造 Authorization', () => {
  const from = bridge.indexOf('url.pathname === "/api/vlm"');
  assert.ok(from > 0, '找不到 /api/vlm 处理器');
  const to = bridge.indexOf('url.pathname === "/api/vlm/models"', from);
  assert.ok(to > from, '找不到 /api/vlm 处理器边界');
  const body = bridge.slice(from, to);
  assert.match(body, /zhipuBearerFor\(baseUrl, apiKey, zhipuVlmTokenCache\)/,
    '/api/vlm 必须调用签名适配（JWT 仍作为兜底候选保留）');
  assert.match(body, /Authorization: `Bearer \$\{token\}`/,
    'Authorization 应使用候选 token');
  /* 2026-11-20 修正：raw 原始 key 必须排在 JWT 前面（智谱实测认 raw、拒自制 JWT）。 */
  assert.match(body, /candidates\.push\(\{ token: apiKey, via: "raw" \}\)[\s\S]{0,200}candidates\.push\(\{ token: auth\.token, via: "jwt" \}\)/,
    'raw 候选必须排在 JWT 之前（智谱认原始 key、拒自制 JWT）');
  assert.match(body, /if \(r\.ok \|\| r\.status === 429\) break;/, '成功或限流即停，不再多打一次浪费限流配额');
  assert.match(body, /s === 429 \? 3/, '429（限流=已过鉴权）优先级应高于 401，不能被 JWT 的 1000 覆盖');
});

test('ZAB-3 /api/vlm/models 端点同样接入签名（不能只改发图端点）', () => {
  const from = bridge.indexOf('url.pathname === "/api/vlm/models"');
  assert.ok(from > 0, '找不到 /api/vlm/models 处理器');
  const to = bridge.indexOf('url.pathname === "/api/dispatch"', from);
  assert.ok(to > from, '找不到处理器边界');
  const body = bridge.slice(from, to);
  assert.match(body, /zhipuBearerFor\(baseUrl, apiKey, zhipuVlmTokenCache\)/,
    '/api/vlm/models 必须调用签名适配（JWT 仍作为兜底候选保留）');
  assert.match(body, /Authorization: `Bearer \$\{token\}`/);
  assert.match(body, /candidates\.push\(\{ token: apiKey, via: "raw" \}\)[\s\S]{0,200}candidates\.push\(\{ token: auth\.token, via: "jwt" \}\)/,
    '/api/vlm/models 同样要 raw 优先');
});

test('ZAB-4 新模块已登记进打包清单', () => {
  assert.match(pack, /'zhipuAuth\.mjs'/, '漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND');
});
