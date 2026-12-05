'use strict';
/* 动作文件回归测试：用工程里真实的 Cubism 框架逐个解析 + 求值。
   目的：任何"段格式写错导致 NaN / 头身角度被跳过"的问题都在这里暴露。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FW_PATH = path.join(__dirname, '..', 'desktop', 'live2d', 'live2dcubismframework.js');
const PACK = path.join(__dirname, '..', 'desktop', '.orbdata', 'characters', 'orb-l2d-model');
const cdi = JSON.parse(fs.readFileSync(path.join(PACK, 'orb_model.cdi3.json'), 'utf8'));
const IDS = (cdi.Parameters || []).map((p) => p.Id);

const ctx = { console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(FW_PATH, 'utf8'), ctx);
const FW = ctx.LIVE2DCUBISMFRAMEWORK;

function makeTarget() {
  return {
    parameters: {
      ids: IDS, values: IDS.map(() => 0), defaultValues: IDS.map(() => 0), count: IDS.length,
    },
    parts: { ids: [], opacities: [], count: 0 },
  };
}
function evalMotion(file, pid) {
  const json = JSON.parse(fs.readFileSync(path.join(PACK, file), 'utf8'));
  const anim = FW.Animation.fromMotion3Json(json);
  assert.ok(anim, file + ' 解析失败');
  const t = makeTarget();
  const idx = IDS.indexOf(pid);
  let lo = Infinity, hi = -Infinity, bad = null;
  const steps = Math.max(2, Math.ceil(anim.duration * 30));
  for (let s = 0; s <= steps; s++) {
    t.parameters.values.fill(0);
    anim.evaluate(s / 30, 1, (a, b) => b, t, [[false], [false]]);
    for (let i = 0; i < t.parameters.values.length; i++) {
      const v = t.parameters.values[i];
      if (!Number.isFinite(v)) { bad = IDS[i]; break; }
    }
    if (bad) break;
    if (idx >= 0) { lo = Math.min(lo, t.parameters.values[idx]); hi = Math.max(hi, t.parameters.values[idx]); }
  }
  return { anim, lo, hi, bad };
}

const files = fs.readdirSync(PACK).filter((f) => f.endsWith('.motion3.json')).sort();

test('全部动作文件可解析、求值无 NaN', () => {
  assert.ok(files.length >= 70, '动作文件数量应 >= 70，实际 ' + files.length);
  const bad = [];
  for (const f of files) {
    const r = evalMotion(f);
    if (r.bad) bad.push(f + ' → ' + r.bad);
  }
  assert.deepEqual(bad, [], '存在 NaN 的动作：\n' + bad.join('\n'));
});

test('头/身体动作真的被求值（不是被框架跳过）', () => {
  const bow = evalMotion('orb_bow.motion3.json', 'ParamAngleX');
  assert.ok(bow.hi > 15, '鞠躬应把头低到 15 度以上，实际 ' + bow.hi.toFixed(2));
  const look = evalMotion('orb_look_around.motion3.json', 'ParamAngleY');
  assert.ok(look.hi > 10 && look.lo < -10, '张望应左右都超过 10 度');
  const tilt = evalMotion('orb_head_tilt_cute.motion3.json', 'ParamAngleZ');
  assert.ok(tilt.hi > 10, '歪头应超过 10 度，实际 ' + tilt.hi.toFixed(2));
  const hop = evalMotion('orb_hop.motion3.json', 'ParamProportion');
  assert.ok(hop.hi > 0.1, '小跳应有头身比弹起');
});

test('所有动作首尾都回到同一值（可安全交叉淡入）', () => {
  const bad = [];
  for (const f of files) {
    const json = JSON.parse(fs.readFileSync(path.join(PACK, f), 'utf8'));
    for (const c of json.Curves) {
      const s = c.Segments;
      if (Math.abs(s[1] - s[s.length - 1]) > 1e-3) bad.push(f + ':' + c.Id);
    }
  }
  assert.deepEqual(bad, [], '首尾不闭合：\n' + bad.slice(0, 10).join('\n'));
});

test('模型引用的每个动作文件都真实存在', () => {
  const model = JSON.parse(fs.readFileSync(path.join(PACK, 'orb_model.model3.json'), 'utf8'));
  const missing = [];
  for (const group of Object.values(model.FileReferences.Motions || {})) {
    for (const m of group) if (!fs.existsSync(path.join(PACK, m.File))) missing.push(m.File);
  }
  assert.deepEqual(missing, []);
});
