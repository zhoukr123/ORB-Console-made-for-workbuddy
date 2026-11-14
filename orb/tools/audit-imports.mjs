/* 导入利用审计（2026-11-13）：把一个文件里「import 了但正文里一次都没用」的符号揪出来。
 *
 * 这是「空壳功能」最硬的判据 —— 模块写完了、也 import 了、但代码路径里根本没人调它。
 * 光看「有没有 import」会漏掉这一类，因为 import 本身看起来就像接线完成。
 *
 * 用法：node orb/tools/audit-imports.mjs [文件...]
 *   默认扫 bridge.mjs 与 desktop 下几个大文件。
 *   --strict：零使用 > 0 时以退出码 1 结束（给 verify-all 当门禁用）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const strict = process.argv.includes('--strict');
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const targets = files.length
  ? files
  : ['bridge.mjs', 'desktop/main.js', 'desktop/companionMode.js'];

/* 从一条 import 语句里抽出本地绑定名。 */
function bindingsOf(clause) {
  const names = [];
  const c = clause.trim();
  /* 默认导入 */
  const def = c.match(/^([A-Za-z_$][\w$]*)\s*(?:,|$)/);
  if (def && !c.startsWith('{')) names.push({ name: def[1], kind: 'default' });
  /* 命名导入 { a, b as c } */
  const brace = c.match(/\{([\s\S]*?)\}/);
  if (brace) {
    for (const part of brace[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const as = t.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
      names.push({ name: as ? as[2] : t.replace(/^type\s+/, ''), kind: 'named' });
    }
  }
  /* 命名空间导入 */
  const ns = c.match(/\*\s+as\s+([\w$]+)/);
  if (ns) names.push({ name: ns[1], kind: 'ns' });
  return names;
}

function audit(file) {
  const abs = path.isAbsolute(file) ? file : path.join(ORB, file);
  let src = '';
  try { src = fs.readFileSync(abs, 'utf8'); } catch { return null; }

  /* 找出所有 import ... from "..." 语句的起止 */
  const stmts = [];
  const re = /\bimport\s+([\s\S]*?)\s+from\s*["']([^"']+)["']\s*;?/g;
  let m;
  while ((m = re.exec(src))) {
    stmts.push({ start: m.index, end: m.index + m[0].length, clause: m[1], spec: m[2] });
  }

  /* 正文 = 去掉所有 import 语句后的内容 */
  let body = '';
  let cursor = 0;
  for (const s of stmts.sort((a, b) => a.start - b.start)) {
    body += src.slice(cursor, s.start);
    cursor = Math.max(cursor, s.end);
  }
  body += src.slice(cursor);

  const unused = [];
  const used = [];
  for (const s of stmts) {
    for (const b of bindingsOf(s.clause)) {
      /* 整词出现次数（正文里） */
      const re2 = new RegExp('(?<![\\w$])' + b.name.replace(/\$/g, '\\$') + '(?![\\w$])', 'g');
      const n = (body.match(re2) || []).length;
      const rec = { name: b.name, spec: s.spec, kind: b.kind, uses: n };
      if (n === 0) unused.push(rec); else used.push(rec);
    }
  }
  return { file: path.relative(ORB, abs), stmts: stmts.length, unused, used };
}

let totalUnused = 0;
for (const t of targets) {
  const r = audit(t);
  if (!r) { process.stdout.write('跳过（读不到）：' + t + '\n'); continue; }
  process.stdout.write('\n===== ' + r.file + ' =====\n');
  process.stdout.write('import 语句 ' + r.stmts + ' 条，绑定符号 ' + (r.unused.length + r.used.length)
    + ' 个，其中 **零使用** ' + r.unused.length + ' 个\n');
  if (r.unused.length) {
    /* 按来源模块聚合，便于判断「整个模块都没用」还是「只漏了一个符号」 */
    const bySpec = new Map();
    for (const u of r.unused) {
      if (!bySpec.has(u.spec)) bySpec.set(u.spec, []);
      bySpec.get(u.spec).push(u.name);
    }
    for (const [spec, names] of [...bySpec.entries()].sort()) {
      process.stdout.write('  ' + spec + '  →  ' + names.join(', ') + '\n');
    }
  }
  totalUnused += r.unused.length;
}
process.stdout.write('\n合计零使用绑定 ' + totalUnused + ' 个\n');
if (totalUnused === 0) {
  process.stdout.write('IMPORTS_CLEAN\n');
  process.exit(0);
}
/* 门禁模式：import 了就必须用。留着不用的导入会让「接线了」变成假信号 ——
   审计空壳时最容易骗过检查的就是一行多余的 import。 */
process.exit(strict ? 1 : 0);
