#!/usr/bin/env node
/* Cubism Web 整包 -> ORB 角色包转换器。
 *
 * 市面常见的 Live2D Web 包长这样：一个 .model3.json + 一堆 .moc3/.png/.motion3.json，
 * 外面裹着 live2dcubismcore.min.js / framework / pixi / jquery / waifu 等 SDK 与页面脚本。
 * ORB 角色包契约「只收模型与资源、不执行任何代码」，所以整包直接装会被拒（.js 是硬红线）。
 *
 * 本工具做的事只有三件：
 *   1. 按 .model3.json 找到每个模型目录，只保留它引用的数据文件（png/moc3/json）；
 *   2. 把模型目录平铺到包根（model3.json 里的相对引用因此保持不变），补一份 orb.character.json；
 *   3. 过一遍 characterStore 的真实校验（含 Resource 完整性 + MOC3 魔数）再落 zip。
 * 不做渲染、不碰 SDK —— 渲染仍然交给外部 host 写帧，ORB 只显示最新一帧。
 *
 * 用法：node orb/tools/live2d-web-to-pack.mjs <输入.zip> [输出目录]
 * 输出目录省略时与输入包同目录（用户要求「放回原目录」）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import AdmZip from 'adm-zip';
import { parseManifest, DENY } from '../characterPack.mjs';
import { createCharacterStore } from '../characterStore.mjs';

const [, , srcArg, outArg] = process.argv;
if (!srcArg) {
  console.error('用法: node live2d-web-to-pack.mjs <live2d-web.zip> [输出目录]');
  process.exit(1);
}
const src = path.resolve(srcArg);
const outDir = path.resolve(outArg || path.dirname(src));
if (!fs.existsSync(src)) { console.error('找不到输入包: ' + src); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });

const zip = new AdmZip(src);
const entries = zip.getEntries().filter((e) => !e.isDirectory);
const modelEntries = entries.filter((e) => /\.model3\.json$/i.test(e.entryName));
if (!modelEntries.length) {
  console.error('包里没有 .model3.json，不是 Cubism Web 模型包');
  process.exit(1);
}

/* 只留数据文件；SDK/页面脚本那套（.js/.html/.css/.map/文本）一律不带进包。
   模型目录之外的一切（core/framework/pixi/js/waifu…）也不碰。 */
const KEEP = /\.(png|moc3|json)$/i;
const safeId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

/* 用真实存储层做 dryRun：与面板「安装」走的是同一条校验，避免工具自己另写一套规则。 */
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-l2d-'));
const store = createCharacterStore({ root: tmpRoot });

const made = [];
for (const me of modelEntries) {
  const dir = path.posix.dirname(me.entryName).replace(/\\/g, '/');
  const baseName = path.posix.basename(me.entryName).replace(/\.model3\.json$/i, '');
  const files = [];
  for (const e of entries) {
    const name = e.entryName.replace(/\\/g, '/');
    if (dir !== '.' && !name.startsWith(dir + '/')) continue;  // 只要本模型目录
    if (!KEEP.test(name)) continue;
    const rel = dir === '.' ? name : name.slice(dir.length + 1);
    if (!rel || rel.split('/').length > 8) continue;
    files.push({ path: rel, data: e.getData() });
  }

  let doc;
  try { doc = JSON.parse(me.getData().toString('utf8')); }
  catch { console.error('跳过 ' + me.entryName + ': model3.json 不是合法 JSON'); continue; }
  const fr = doc.FileReferences || {};
  if (!fr.Moc) { console.error('跳过 ' + me.entryName + ': FileReferences 没有 Moc'); continue; }
  const modelRel = dir === '.' ? path.posix.basename(me.entryName) : path.posix.basename(me.entryName);
  const manifest = {
    schema: 'orb-character/1',
    id: (safeId(baseName) || 'live2d') + '-l2d',
    name: String(baseName).slice(0, 40),
    renderer: 'live2d',
    model: modelRel,
    moc: path.posix.basename(String(fr.Moc)),
    external: { pattern: 'frame.png', fps: 24 },
    note: '由 Cubism Web 整包转换；模型渲染交给外部 host，ORB 只显示最新帧。',
  };

  const payload = [...files, { path: 'orb.character.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }];
  const check = store.validate(payload);
  if (!check.ok) {
    console.error('跳过 ' + baseName + ': 校验未过 [' + check.code + '] ' + check.reason);
    continue;
  }

  const outZip = new AdmZip();
  for (const f of payload) outZip.addFile(f.path, f.data);
  const outPath = path.join(outDir, manifest.id + '.zip');
  outZip.writeZip(outPath);
  made.push({ file: outPath, id: manifest.id, name: manifest.name, files: payload.length, bytes: fs.statSync(outPath).size });
}

try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}

if (!made.length) {
  console.error('没有生成任何合规角色包');
  process.exit(1);
}
for (const m of made) {
  console.log('生成 ' + m.file + ' — ' + m.name + ' (' + m.id + '), ' + m.files + ' 文件, ' + (m.bytes / 1048576).toFixed(1) + 'MB');
}
