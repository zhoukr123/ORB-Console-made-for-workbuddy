/* C-3 角色包契约与校验 —— characterPack 回归
 * （2026-11-13：用户问「插件系统能否让用户自行安装 Live2D 角色包」。
 *   查清 Live2D 的 Expandable Application 条款后改走零 SDK 路线，
 *   把 ball.html 已有的角色表情系统开放成包。）
 *
 * 全部纯逻辑：零 IO、零模型、零随机。测的是「什么样的包不能装」，
 * 因为这里每一条拒绝都对应一次真实的安全或体验事故。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCHEMA, RENDERER, EXPR_IDS, LIMITS, DENY,
  safeRel, checkEntry, checkPack, locateManifest, parseManifest,
  checkCompleteness, builtinManifest, summaryOf,
} from '../characterPack.mjs';

const MB = 1024 * 1024;

/* 一个能装的最小包：一张底图，什么都不多写。 */
const minPack = () => ({
  schema: SCHEMA,
  id: 'cute-cat',
  name: '小猫',
  base: 'face.png',
});

/* ---------------- 1. 路径是第一道门 ---------------- */

test('CP-1 路径安全：上跳、绝对路径、隐藏段、非法字符一律拒', () => {
  assert.equal(safeRel('face.png'), 'face.png');
  assert.equal(safeRel('expr\\idle.gif'), 'expr/idle.gif', '反斜杠归一化成斜杠');
  assert.equal(safeRel('./expr/idle.gif'), 'expr/idle.gif');

  assert.equal(safeRel('../evil.png'), '', '上跳必须拒');
  assert.equal(safeRel('a/../../evil.png'), '', '夹在中间的上跳也要拒');
  assert.equal(safeRel('/etc/passwd'), '', '绝对路径拒');
  assert.equal(safeRel('C:/windows/system32/a.png'), '', '盘符路径拒');
  assert.equal(safeRel('.git/config'), '', '隐藏段拒');
  assert.equal(safeRel('a/.env'), '', '隐藏文件拒');
  assert.equal(safeRel('a/b<c>.png'), '', '非法字符拒');
  assert.equal(safeRel(''), '');
  assert.equal(safeRel('a/b/c/d/e/f/g/h/i/j.png'), '', '超过 8 层不是角色包');
});

/* ---------------- 2. 只收图片 ---------------- */

test('CP-2 携带脚本或可执行文件 → 整包拒绝，不是跳过该文件', () => {
  for (const bad of ['x.js', 'x.exe', 'x.dll', 'x.bat', 'x.ps1', 'x.vbs', 'x.html', 'x.svg', 'x.wasm']) {
    const r = checkEntry(bad, 100);
    assert.equal(r.ok, false, bad + ' 应该被拒');
    assert.equal(r.code, DENY.SCRIPT, bad + ' 应该判成可执行内容');
  }
  /* 只跳过不报错会让用户以为装成功了却缺东西，所以整包直接失败 */
  const pack = checkPack([
    { path: 'face.png', size: 1024 },
    { path: 'run.js', size: 10 },
  ]);
  assert.equal(pack.ok, false);
  assert.equal(pack.code, DENY.SCRIPT);
});

test('CP-3 未知扩展名与图片白名单', () => {
  assert.equal(checkEntry('face.png', 100).ok, true);
  assert.equal(checkEntry('face.GIF', 100).ok, true, '扩展名大小写无所谓');
  assert.equal(checkEntry('face.webp', 100).ok, true);
  assert.equal(checkEntry('orb.character.json', 100).ok, true);
  assert.equal(checkEntry('readme.txt', 100).code, DENY.BAD_EXT, 'txt 不在白名单');
  assert.equal(checkEntry('face', 100).code, DENY.BAD_EXT, '无扩展名拒');
});

/* ---------------- 3. 清单校验 ---------------- */

test('CP-4 最小可用包能通过，缺省字段有合理默认', () => {
  const r = parseManifest(minPack());
  assert.equal(r.ok, true);
  assert.equal(r.manifest.id, 'cute-cat');
  assert.equal(r.manifest.renderer, RENDERER.STATIC, '没写 renderer 按静态处理');
  assert.equal(r.manifest.origin, 'user', '装进来的包标 user');
  assert.deepEqual(r.manifest.expressions, {});
});

test('CP-5 schema / id / name 三项硬校验', () => {
  assert.equal(parseManifest({ ...minPack(), schema: 'orb-character/2' }).code, DENY.BAD_SCHEMA);
  assert.equal(parseManifest({ ...minPack(), id: '坏ID' }).code, DENY.BAD_ID);
  assert.equal(parseManifest({ ...minPack(), id: '-abc' }).code, DENY.BAD_ID, '不能以连字符开头');
  assert.equal(parseManifest({ ...minPack(), id: 'a'.repeat(33) }).code, DENY.BAD_ID, '超长拒');
  assert.equal(parseManifest({ ...minPack(), name: '' }).code, DENY.BAD_FIELD);
  assert.equal(parseManifest('不是 json').code, DENY.BAD_INPUT);
  assert.equal(parseManifest(null).code, DENY.BAD_INPUT);
  assert.equal(parseManifest([]).code, DENY.BAD_INPUT);
});

test('CP-6 不认识的表情键直接拒，不静默忽略', () => {
  const r = parseManifest({
    ...minPack(),
    expressions: { idle: 'e/idle.gif', 眨眼: 'e/wink.gif' },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.BAD_FIELD);
  assert.match(r.reason, /眨眼/);

  /* 认识的那八个都放行 */
  const all = Object.fromEntries(EXPR_IDS.map((k) => [k, 'e/' + k + '.gif']));
  const ok = parseManifest({ ...minPack(), expressions: all });
  assert.equal(ok.ok, true);
  assert.equal(Object.keys(ok.manifest.expressions).length, EXPR_IDS.length);
});

test('CP-7 空包（既无底图也无表情）→ 装了也是空壳，拒绝', () => {
  const r = parseManifest({ schema: SCHEMA, id: 'empty', name: '空' });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_ENTRY);
});

test('CP-8 清单里写 .. 的路径 → 拒', () => {
  const r = parseManifest({ ...minPack(), base: '../outside.png' });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.BAD_PATH);
});

/* ---------------- 4. 对账与被降级的字段 ---------------- */

test('CP-9 清单提到的文件必须在包里真实存在', () => {
  const m = parseManifest({
    ...minPack(),
    expressions: { think: 'e/think.gif', shy: 'e/shy.gif' },
  }).manifest;
  const miss = checkCompleteness(m, ['face.png', 'e/think.gif']);
  assert.equal(miss.ok, false);
  assert.equal(miss.code, DENY.MISSING_FILE);
  assert.match(miss.reason, /e\/shy\.gif/);

  assert.equal(checkCompleteness(m, ['face.png', 'e/think.gif', 'e/shy.gif']).ok, true);
  /* 接受字符串数组，也接受 {path} 数组 */
  assert.equal(checkCompleteness(m, [{ path: 'face.png' }, { path: 'e/think.gif' }, { path: 'e/shy.gif' }]).ok, true);
});

test('CP-10 idlePool 与 affinity 只保留包内真实有的表情', () => {
  const r = parseManifest({
    ...minPack(),
    expressions: { greet: 'e/greet.gif', sleep: 'e/sleep.gif' },
    idlePool: ['greet', 'sleep', 'shy', 'loading'],
    affinity: { gentle: ['sleep', 'shy'], genki: ['nope'], guide: 'not-an-array' },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.manifest.idlePool, ['greet', 'sleep'], '没有的键要被滤掉，否则播放时静默失败');
  assert.deepEqual(r.manifest.affinity.gentle, ['sleep']);
  assert.equal(r.manifest.affinity.genki, undefined, '全被滤空的人格不该留下空数组');
  assert.equal(r.manifest.affinity.guide, undefined);
});

test('CP-11 loopMs 只认认识的键，且拒绝不合理的时长', () => {
  const r = parseManifest({
    ...minPack(),
    expressions: { greet: 'e/greet.gif' },
    loopMs: { greet: 1200, 未知: 999, sleep: 0, think: 120000 },
  });
  assert.deepEqual(r.manifest.loopMs, { greet: 1200 }, '超过 60s 的不是表情是视频，直接不认');
});

/* ---------------- 5. 外部渲染器：只存约定，不执行 ---------------- */

test('CP-12 external 模式只接受文件名通配，目录由 ORB 定死', () => {
  const r = parseManifest({
    schema: SCHEMA, id: 'live', name: '外部渲染', renderer: RENDERER.EXTERNAL,
    external: { pattern: 'frame.png', fps: 999, maxBytes: 99 * MB },
  });
  assert.equal(r.ok, true);
  assert.equal(r.manifest.external.fps, 60, 'fps 夹在 1..60');
  assert.ok(r.manifest.external.maxBytes <= LIMITS.maxEntryBytes, '单帧上限不能超过全局单文件上限');
  assert.equal(r.manifest.external.pattern, 'frame.png');

  /* 没写 pattern 时给一个默认，避免用户装完发现"什么都不显示" */
  const d = parseManifest({ schema: SCHEMA, id: 'live2', name: 'x', renderer: RENDERER.EXTERNAL });
  assert.equal(d.ok, true);
  assert.equal(d.manifest.external.pattern, 'frame.png');
});

/* ---------------- 6. 体积与文件数 ---------------- */

test('CP-13 单文件 / 整包 / 文件数三道体积闸门', () => {
  assert.equal(checkEntry('big.png', LIMITS.maxEntryBytes + 1).code, DENY.TOO_BIG);

  const many = Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => ({ path: 'f' + i + '.png', size: 1 }));
  assert.equal(checkPack(many).code, DENY.TOO_MANY);

  const heavy = Array.from({ length: 7 }, (_, i) => ({ path: 'f' + i + '.png', size: 4 * MB }));
  assert.equal(checkPack(heavy).code, DENY.TOO_BIG, '4MB × 7 = 28MB 超过整包上限');
});

/* ---------------- 7. 内置包与用户包同一条路 ---------------- */

test('CP-14 内置包也能通过同一套校验（播放逻辑只有一份）', () => {
  const b = builtinManifest();
  const r = parseManifest(b);
  assert.equal(r.ok, true, '内置包必须能被同一套规则接受，否则会出现两套路径');
  assert.equal(b.id, 'orb-builtin');
  assert.equal(b.origin, 'builtin');
  assert.equal(Object.keys(b.expressions).length, 7);
  assert.equal(b.idlePool.length, 4);
  assert.equal(Object.keys(b.affinity).length, 6);
});

test('CP-15 快照只报结构不报内容', () => {
  const m = parseManifest({
    ...minPack(),
    expressions: { greet: 'private/customer-name.gif' },
  }).manifest;
  const s = summaryOf(m);
  const json = JSON.stringify(s);
  assert.equal(json.includes('customer-name'), false, '快照不能带路径');
  assert.equal(s.expressions, 1);
  assert.equal(s.base, true);
  assert.equal(s.origin, 'user');
  assert.equal(summaryOf(null), null);
});

/* ---------------- 8. 清单定位 ---------------- */

test('CP-16 清单文件定位：优先约定名，其次任一 json', () => {
  assert.equal(locateManifest(['a.png', 'orb.character.json']), 'orb.character.json');
  assert.equal(locateManifest([{ path: 'character.json' }]), 'character.json');
  assert.equal(locateManifest(['a.png', 'weird.json']), 'weird.json', '退而求其次，总比装不上好');
  assert.equal(locateManifest(['a.png']), '');
  assert.equal(locateManifest([]), '');
});
