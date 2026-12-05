/* zhipuAuth 纯逻辑测试：智谱 JWT 签名 / 窄适配 / 缓存刷新 / 永不误伤其它厂商。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JWT_TTL_MS, REFRESH_SKEW_MS, isZhipuKey, isZhipuUrl,
  signZhipuJwt, jwtExpMs, bearerFor,
} from '../zhipuAuth.mjs';

const ZHIPU = 'https://open.bigmodel.cn/api/paas/v4/';
const FAKE_KEY = 'a'.repeat(16) + '.' + 'b'.repeat(32);
const NOW = 1_700_000_000_000; // 固定毫秒时间戳，保证断言稳定

function decoded(token, idx) {
  return JSON.parse(Buffer.from(token.split('.')[idx], 'base64url').toString('utf8'));
}

test('ZA-1 isZhipuKey：只认两段 id.secret', () => {
  assert.equal(isZhipuKey(FAKE_KEY), true);
  assert.equal(isZhipuKey('  ' + FAKE_KEY + '  '), true);
  assert.equal(isZhipuKey('abc'), false);                 // 单段
  assert.equal(isZhipuKey('a.b.c'), false);               // 三段（已签好的 JWT）
  assert.equal(isZhipuKey('a.'), false);
  assert.equal(isZhipuKey('.b'), false);
  assert.equal(isZhipuKey(''), false);
  assert.equal(isZhipuKey(null), false);
});

test('ZA-2 isZhipuUrl：只认智谱官方域名，不认仿冒域名/代理/其它厂商', () => {
  assert.equal(isZhipuUrl(ZHIPU), true);
  assert.equal(isZhipuUrl('https://bigmodel.cn/api/paas/v4'), true);
  assert.equal(isZhipuUrl('https://API.BIGMODEL.CN/v4'), true);   // 大小写不敏感
  /* 关键兼容边界：仿冒域名含 bigmodel.cn 子串但不是官方域，绝不能被误签。 */
  assert.equal(isZhipuUrl('https://bigmodel.cn.evil.com/v4'), false);
  assert.equal(isZhipuUrl('https://notbigmodel.cn/v4'), false);
  /* 走第三方中转时鉴权由中转处理，我们签 JWT 反而会坏，故不认。 */
  assert.equal(isZhipuUrl('https://proxy.example.com/bigmodel/v4'), false);
  assert.equal(isZhipuUrl('https://api.deepseek.com'), false);
  assert.equal(isZhipuUrl('https://api.openai.com/v1'), false);
  assert.equal(isZhipuUrl(null), false);
  assert.equal(isZhipuUrl('not a url'), false);
});

test('ZA-3 signZhipuJwt：header/payload 结构正确，时间戳是毫秒', () => {
  const token = signZhipuJwt(FAKE_KEY, NOW);
  assert.equal(token.split('.').length, 3);
  /* typ:JWT 必须与官方 PyJWT 2.x 一致（缺它可能被智谱网关判为非法 token 结构）。 */
  assert.deepEqual(decoded(token, 0), { alg: 'HS256', sign_type: 'SIGN', typ: 'JWT' });
  const payload = decoded(token, 1);
  assert.equal(payload.api_key, 'a'.repeat(16));
  assert.equal(payload.timestamp, NOW);
  assert.equal(payload.exp, NOW + JWT_TTL_MS);
  /* 关键回归点：时间戳必须是 13 位毫秒，不是 10 位秒（用秒会签出 1000 失败）。 */
  assert.ok(String(payload.exp).length === 13, 'exp 必须是毫秒时间戳');
  assert.ok(String(payload.timestamp).length === 13, 'timestamp 必须是毫秒时间戳');
});

test('ZA-4 signZhipuJwt：签名确实由 secret 派生，换 secret 换签名', () => {
  const id = 'a'.repeat(16);
  const t1 = signZhipuJwt(id + '.' + 'b'.repeat(32), NOW);
  const t2 = signZhipuJwt(id + '.' + 'c'.repeat(32), NOW);
  assert.notEqual(t1.split('.')[2], t2.split('.')[2]);
  /* header.payload 相同（同 id 同时刻），只有签名段不同。 */
  assert.equal(t1.split('.')[0], t2.split('.')[0]);
  assert.equal(t1.split('.')[1], t2.split('.')[1]);
});

test('ZA-5 signZhipuJwt：非法 key 返回空串，不抛', () => {
  for (const k of ['', 'abc', 'a.b.c', null, undefined]) {
    assert.equal(signZhipuJwt(k, NOW), '');
  }
});

test('ZA-6 jwtExpMs：正确解析过期时间，坏 token 返回 0', () => {
  const token = signZhipuJwt(FAKE_KEY, NOW);
  assert.equal(jwtExpMs(token), NOW + JWT_TTL_MS);
  assert.equal(jwtExpMs('bad'), 0);
  assert.equal(jwtExpMs(''), 0);
  assert.equal(jwtExpMs('a.b.c'), 0);
});

test('ZA-7 bearerFor：智谱端点 + 两段 key → 签 JWT', () => {
  const r = bearerFor(ZHIPU, FAKE_KEY, {}, NOW);
  assert.equal(r.signed, true);
  assert.equal(r.token.split('.').length, 3);
  assert.equal(decoded(r.token, 1).api_key, 'a'.repeat(16));
});

test('ZA-8 bearerFor：其它厂商原样透传，零误伤', () => {
  const r1 = bearerFor('https://api.deepseek.com', 'sk-xxxxxxxx', {}, NOW);
  assert.equal(r1.signed, false);
  assert.equal(r1.token, 'sk-xxxxxxxx');
  const r2 = bearerFor(ZHIPU, 'sk-single-segment-no-dot', {}, NOW);
  assert.equal(r2.signed, false);
  assert.equal(r2.token, 'sk-single-segment-no-dot');
});

test('ZA-9 bearerFor：已是三段 JWT 不重复签', () => {
  const jwt = signZhipuJwt(FAKE_KEY, NOW);
  const r = bearerFor(ZHIPU, jwt, {}, NOW);
  assert.equal(r.signed, false);
  assert.equal(r.token, jwt);
});

test('ZA-10 bearerFor：缓存命中复用，过期前刷新余量内重签', () => {
  const cache = {};
  const first = bearerFor(ZHIPU, FAKE_KEY, cache, NOW);
  const second = bearerFor(ZHIPU, FAKE_KEY, cache, NOW + 1000);
  assert.equal(second.token, first.token, '有效期内复用缓存');

  /* exp - SKEW 之前都算有效；到达这个点（含）就该重签。
     用 exp - SKEW + 1 明确越过阈值，避免边界相等时的歧义。 */
  const pastThreshold = NOW + JWT_TTL_MS - REFRESH_SKEW_MS + 1;
  const refreshed = bearerFor(ZHIPU, FAKE_KEY, cache, pastThreshold);
  assert.notEqual(refreshed.token, first.token, '进入刷新余量后重签');
  assert.equal(decoded(refreshed.token, 1).timestamp, pastThreshold);
});

test('ZA-11 bearerFor：空 key 返回空 token', () => {
  const r = bearerFor(ZHIPU, '', {}, NOW);
  assert.equal(r.token, '');
  assert.equal(r.signed, false);
});
