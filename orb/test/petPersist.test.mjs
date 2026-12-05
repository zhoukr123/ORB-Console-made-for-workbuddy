/* 桌宠常驻回归锁（2026-11-22）
 *
 * 用户要的是「确定开启桌宠后就常驻代替控制台图标，不用每次重开控制台再点一次」。
 * 本套件锁死五条不变量，防止后续改动把常驻语义弄丢：
 *   ① 标志落在 orb-state.json 真相源，默认关、加载时按布尔收敛；
 *   ② 只有真能建窗才写 true，服务起不来要把默认球还回去；
 *   ③ 用户主动关宠才清 false，退出清理必须保留（否则下次启动不会自动恢复）；
 *   ④ 启动时读标志自动开宠，且先收球，异常降级回默认形象；
 *   ⑤ 常驻状态有数据通路（主进程 persist + preload petStatus）；
 *      2026-12-05 起面板不再堆「重启自动恢复 / 关闭后取消」静态说明，
 *      文字按用户要求精简，语义由按钮选中态与数据承载。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const main = read('desktop/main.js');
const panel = read('desktop/panel.html');

const slice = (src, mark, len) => {
  const i = src.indexOf(mark);
  assert.ok(i >= 0, `找不到片段起点: ${mark}`);
  return src.slice(i, i + len);
};

test('PP-1 常驻标志落在 orb-state.json 真相源，且加载时按布尔收敛', () => {
  const defaults = slice(main, 'const state = {', 900);
  assert.match(defaults, /petPersist:\s*false/, '默认必须关闭，不能悄悄替用户开桌宠');
  const norm = slice(main, 'function normalizeScalars()', 1400);
  assert.match(norm, /state\.petPersist\s*=\s*bool\(state\.petPersist,\s*false\)/,
    '手改 orb-state.json 写坏类型也要回落默认，避免永久卡在异常态');
});

test('PP-2 openPet 真正建窗才写常驻，失败时把默认形象还回去', () => {
  const fn = slice(main, 'function openPet()', 2600);
  assert.match(fn, /saveState\(\{ petPersist: true \}\)/, '开宠必须落盘常驻标志');
  assert.match(fn, /服务未就绪[\s\S]{0,240}restoreBallAfterPet\(\)/,
    '本地渲染服务起不来要恢复蓝色球，不能让用户桌面空着');
  assert.match(fn, /already: true/, '重复开启要保持幂等');
});

test('PP-3 用户主动关宠清常驻，退出清理传 keepPersist 保留', () => {
  const fn = slice(main, 'function closePet(', 900);
  assert.match(fn, /keepPersist = false/, '关闭函数要区分用户关闭与退出清理');
  assert.match(fn, /if \(!keepPersist && state\.petPersist\) saveState\(\{ petPersist: false \}\)/,
    '只有用户主动关闭才取消常驻');
  const quit = slice(main, 'app.on("will-quit"', 400);
  assert.match(quit, /closePet\(true\)/, '退出清理绝不能擦掉常驻标志');
});

test('PP-4 启动时读取常驻标志，自动开宠并先收球', () => {
  /* 窗口放宽到 1600：2026-11-24 娘化版恢复逻辑插在前面，
     900 字符截不到 bootPet 里的 restoreBallAfterPet（断言本身仍有效）。 */
  const boot = slice(main, '桌宠常驻恢复（2026-11-22）', 1600);
  assert.match(boot, /if \(state\.petPersist\)/, '启动必须读真相源');
  assert.match(boot, /hideBallForPet\(\)/, '先收球，避免启动瞬间闪一下默认 logo');
  assert.match(boot, /openPet\(\)/, '自动恢复必须走与手动开启同一条链路');
  assert.match(boot, /restoreBallAfterPet\(\)/, '自动恢复异常要降级回默认形象');
});

test('PP-5 常驻状态有数据通路（面板静态说明已按用户要求精简）', () => {
  const status = slice(main, 'safeHandle("pet-status"', 400);
  assert.match(status, /persist:\s*!!state\.petPersist/, '面板要能区分「当前开着」和「已设为常驻」');
  /* 2026-12-05：个性页删掉「重启自动恢复 / 关闭后取消」那段非交互必需说明。
     这里不再断言文案回潮，改锁数据通路：主进程给 persist，preload 暴露通道。 */
  const preload = read('desktop/preload.js');
  assert.match(preload, /petStatus:[^\n]*invoke\(["']pet-status["']\)/, 'preload 必须暴露 petStatus');
  assert.match(panel, /id="animQ"/, '常驻设置入口（动画组按钮）仍须在面板上');
});
