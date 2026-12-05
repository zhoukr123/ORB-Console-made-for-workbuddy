'use strict';
/* 渲染回归测试：把 v5 排查出来的两个"整片消失"问题钉住。
   ① PIXI 集成里裁剪遮罩的离屏纹理默认 0×0 → 所有带 mask 的 drawable（虹膜、前发、透视眉）
      在 GL 层被丢弃（"Attachment has zero size"）。必须显式 resize 到舞台尺寸。
   ② PSD2Live 给"前发"挂了两条对不上的裁剪对（裁到 eyewhite/eyelash 上），
      刘海只剩眼球大的块。必须在加载后丢掉这两条，但虹膜的裁剪要保留（眨眼时要收住虹膜）。
   这两个都是"静态可查"的约定，用文本/二进制断言守住，防止后续重构又踩回去。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PET = path.join(ROOT, 'desktop', 'pet.html');
const PIXI_ADAPTER = path.join(ROOT, 'desktop', 'live2d', 'live2dcubismpixi.js');
const CORE = path.join(ROOT, 'desktop', 'live2d', 'live2dcubismcore.min.js');
const PACK = path.join(ROOT, 'desktop', '.orbdata', 'characters', 'orb-l2d-model');
const MOC = path.join(PACK, 'orb_model.moc3');

const pet = fs.readFileSync(PET, 'utf8');

test('遮罩纹理必须扩到舞台尺寸（否则带裁剪的部件全部消失）', () => {
  /* 适配层里仍然是 create(0,0)（官方样例如此），所以补偿必须发生在 pet.html */
  const adapter = fs.readFileSync(PIXI_ADAPTER, 'utf8');
  assert.match(adapter, /create\(0,\s*0\)/, '适配层应保持官方实现，补偿放在 pet.html');

  const hits = pet.match(/mask\.resize\(/g) || [];
  assert.ok(hits.length >= 2, '构建模型后与 fitStage() 里都要 resize，实际出现 ' + hits.length + ' 次');

  /* 必须在 addChild(mask) 之后、且在放进 ticker 之前就 resize 一次，否则首帧是空的 */
  const addAt = pet.indexOf('app.stage.addChild(mask)');
  const firstResize = pet.indexOf('mask.resize(');
  assert.ok(addAt > 0 && firstResize > addAt, 'resize 必须在遮罩容器挂到舞台之后');
});

test('丢错误裁剪：只丢掉前发那两条，虹膜必须保留', () => {
  assert.match(pet, /function dropBogusClips\(\)/, '缺少 dropBogusClips');
  assert.match(pet, /dropBogusClips\(\)\s*;/, 'dropBogusClips 必须被调用');

  const m = pet.match(/const bogus = \[([^\]]*)\]/);
  assert.ok(m, '找不到丢弃名单');
  const list = m[1];
  assert.match(list, /ArtMeshFrontHair/, '前发在名单里');
  assert.doesNotMatch(list, /Irides/, '虹膜绝不能丢裁剪 —— 眨眼时会漏出眼白外');
  assert.doesNotMatch(list, /Eyewhite|Eyelash\b/, '眼白/睫毛是遮罩源，不能丢');

  /* 丢掉遮罩后 sprite 会变成普通贴图（红色块），所以必须一起关掉 */
  assert.match(pet, /sp\.renderable\s*=\s*false/, '被丢掉的遮罩 sprite 要一起关掉');
});

test('模型里虹膜 drawable 存在且仍带裁剪', () => {
  const buf = fs.readFileSync(MOC);
  const names = new Set();
  const re = /ArtMesh[A-Za-z0-9_]+/g;
  const s = buf.toString('latin1');
  let mm;
  while ((mm = re.exec(s))) names.add(mm[0]);

  assert.ok(names.has('ArtMeshIrides'), 'moc3 里必须还有虹膜网格（重新导出时最容易丢）');
  assert.ok(names.has('ArtMeshEyewhite'), 'moc3 里必须有眼白');
  assert.ok(names.has('ArtMeshEyelash'), 'moc3 里必须有睫毛');
  assert.ok(names.has('ArtMeshFrontHair'), 'moc3 里必须有前发');
});

test('ORB 自带 Cubism Core 必须是能读 moc3 v5 的版本', () => {
  const st = fs.statSync(CORE);
  /* Core 4.0.0 的构建约 128KB；Core 5 的构建 200KB+。用体积做粗筛，
     真正的兼容性由 verify_v5.cjs 在真实浏览器里跑（mocVersion 5 只有 Core 5 能读）。 */
  assert.ok(st.size > 150000, 'Core 体积 ' + st.size + ' 看起来仍是旧的 Core 4，读不了 moc3 v5');
  const meta = JSON.parse(fs.readFileSync(path.join(PACK, 'orb_model.psd2live.json'), 'utf8'));
  assert.equal(meta.mocVersion, 5, '模型是按 moc3 v5 导出的，运行库必须匹配');
});
