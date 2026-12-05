#!/usr/bin/env node
/* 桌宠页面路由校验：动画组优先级必须高于角色包。
 *
 * 2026-11-27 踩过的坑：openPet 原来只看 charStore.activeId() 选页面，
 * VRM 包激活时加载 pet_vrm_hunyuan.html —— 里面没有精灵表渲染路径，
 * 所以用户在面板切到「精灵表动画」后，桌面仍显示 VRM 模型，
 * 看起来像切换完全没生效。修法是 sprite 组强制走实现了 Canvas 逐帧的 pet.html。
 *
 * 这里直接提取 main.js 的真实路由表达式做行为断言（不是复制一份逻辑），
 * 保证源码被改回旧优先级时会被这条测试抓住。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../desktop');
const src = fs.readFileSync(path.join(DESK, 'main.js'), 'utf8');

/* 从源码里抠出页面路由分支，用 new Function 求值，避免测试与实现各写一份。 */
const m = src.match(/let petPage;\s*([\s\S]*?)petWin\.loadURL/);
if (!m) { console.error('FAIL  找不到 openPet 的页面路由块'); process.exit(1); }
const body = m[1].replace(/log\([^;]*\);?/g, '');  // 去掉日志调用，只留纯赋值
let route;
try {
  route = new Function('state', 'petRendererMode', 'charStore', body + '\nreturn petPage;');
} catch (e) {
  console.error('FAIL  路由块语法错误: ' + e.message); process.exit(1);
}

const fakeStore = (activePackId) => ({ activeId: () => activePackId });
const mode = (id) => (id === 'orb-autolive2d' ? 'autolive2d'
  : id === 'orb-vrm' || id === 'orb-vrm-hunyuan' ? 'vrm' : 'cubism');

const cases = [
  // sprite 组：无论激活什么包，都必须走 pet.html（精灵表只在这里实现）
  ['sprite', 'orb-vrm-hunyuan', 'pet.html'],
  ['sprite', 'orb-vrm', 'pet.html'],
  ['sprite', 'orb-autolive2d', 'pet.html'],
  ['sprite', 'some-live2d-pack', 'pet.html'],
  // q 组：内置 Q 版动画，无论激活什么包都必须走 pet.html（<img> 轮播）
  ['q', 'orb-vrm-hunyuan', 'pet.html'],
  ['q', 'orb-vrm', 'pet.html'],
  ['q', 'orb-autolive2d', 'pet.html'],
  ['q', 'some-live2d-pack', 'pet.html'],
  // pack 组：才真正按角色包选页面
  ['pack', 'orb-vrm-hunyuan', 'pet_vrm_hunyuan.html'],
  ['pack', 'orb-vrm', 'pet_vrm.html'],
  ['pack', 'orb-autolive2d', 'pet_autolive2d.html'],
  ['pack', 'some-live2d-pack', 'pet.html'],
];

let pass = 0, fail = 0;
for (const [group, packId, expected] of cases) {
  const got = route({ animGroup: group }, () => mode(packId), fakeStore(packId));
  if (got === expected) { pass++; }
  else { fail++; console.error(`FAIL  group=${group} pack=${packId} -> ${got}，期望 ${expected}`); }
}
console.log(`PET_ROUTE_CHECK ${fail === 0 ? 'OK' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
