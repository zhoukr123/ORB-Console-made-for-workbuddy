/* 空壳审计（2026-11-13 第五轮）：找出「有模块、有导出，但生产代码里没人调」的东西。
 *
 * 判据分三层，避免一刀切误删：
 *   ORPHAN  —— 除自己外没有任何文件 import（真死代码）
 *   TEST-ONLY —— 只有 *.test.mjs 引用（自带测试的空壳：测试在证明一个不存在的功能）
 *   LIVE    —— 被 bridge / desktop / tools 等生产文件 import
 *
 * 输出只报路径与计数，不改任何东西。删除由人决定。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(ORB, '..');

function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'dist-electron'
      || e.name === '.git' || e.name === 'recordings' || e.name === 'screenshots') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(mjs|cjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const modules = fs.readdirSync(ORB).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4));
const files = walk(ORB);

/* 建「文件 → 它 import 了哪些 orb 模块」的图 */
const importsOf = new Map();   // abs path -> Set(module name)
for (const f of files) {
  let src = '';
  try { src = fs.readFileSync(f, 'utf8'); } catch { continue; }
  const set = new Set();
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(src))) {
    const spec = m[1];
    let base = null;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      base = path.basename(spec).replace(/\.(mjs|cjs|js)$/, '');
    } else if (!spec.includes('/') || spec.endsWith('.mjs')) {
      base = path.basename(spec).replace(/\.(mjs|cjs|js)$/, '');
    }
    if (base && modules.includes(base)) set.add(base);
  }
  importsOf.set(f, set);
}

const isTest = (f) => /\.test\.mjs$/.test(f) || /[\\/]test[\\/]/.test(f);
const isSelf = (f, mod) => path.resolve(f) === path.resolve(ORB, mod + '.mjs');

const report = new Map();  // mod -> { prod:[], test:[], self:bool }
for (const mod of modules) report.set(mod, { prod: [], test: [], self: false });

for (const [f, set] of importsOf) {
  for (const mod of set) {
    if (isSelf(f, mod)) { report.get(mod).self = true; continue; }
    (isTest(f) ? report.get(mod).test : report.get(mod).prod).push(path.relative(ROOT, f));
  }
}

const orphan = [];
const testOnly = [];
const live = [];
for (const mod of modules) {
  const r = report.get(mod);
  if (r.prod.length) live.push({ mod, prod: r.prod, tests: r.test.length });
  else if (r.test.length) testOnly.push({ mod, tests: r.test.length });
  else orphan.push({ mod, self: r.self });
}

const w = (s) => process.stdout.write(s + '\n');
w('模块总数 ' + modules.length);
w('生产引用 ' + live.length + ' / 仅测试引用 ' + testOnly.length + ' / 无人引用 ' + orphan.length);
w('');
if (orphan.length) {
  w('=== ORPHAN（除自己外零 import） ===');
  for (const o of orphan) w('  ' + o.mod + (o.self ? '' : '   [连自己都没 import 别人]'));
  w('');
}
if (testOnly.length) {
  w('=== TEST-ONLY（只有测试在证明它存在） ===');
  for (const o of testOnly) w('  ' + o.mod + '   测试引用 ' + o.tests);
  w('');
}
/* 只被入口文件引用一次、且没进 verify 链的，单独看 */
const prodCount = live.map((l) => ({ mod: l.mod, n: l.prod.length, prod: l.prod }))
  .sort((a, b) => a.n - b.n);
w('=== LIVE 中引用面最窄的 25 个（可能是「接了但只接了一半」） ===');
for (const l of prodCount.slice(0, 25)) {
  w('  ' + String(l.n).padStart(2) + '  ' + l.mod.padEnd(26) + l.prod.join(', '));
}
