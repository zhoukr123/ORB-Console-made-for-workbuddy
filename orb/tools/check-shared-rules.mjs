#!/usr/bin/env node
/* 共享规则文件基线守卫。
 *
 *   node orb/tools/check-shared-rules.mjs --init    # 首次/有意改源后重建基线
 *   node orb/tools/check-shared-rules.mjs           # 验收：只允许读，不许漂移
 *
 * 基线只存路径/大小/内容哈希，不存 mtime；mtime 由单测在进程内前后快照比较。
 * 这个工具本身从不写共用源，只写 governance/rule-file-baseline.json。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateManifest, snapshotFiles, stripVolatile, diffSnapshots, selfTest,
} from "../ruleFileGovernance.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const init = args.has("--init");

const raw = JSON.parse(await fs.readFile(path.join(ORB, "rule-file-manifest.json"), "utf8"));
const v = validateManifest(raw);
if (!v.ok) {
  console.error("SHARED_RULES_BAD_MANIFEST " + v.reasons.join(" | "));
  process.exit(1);
}
const cfg = v.manifest;
const st = selfTest();
if (!st.ok) {
  console.error("SHARED_RULES_SELFTEST_FAIL " + st.failed.join(","));
  process.exit(1);
}

const paths = cfg.sourcePaths.map((p) => path.join(ORB, p));
const current = stripVolatile(await snapshotFiles(paths, { readFile: fs.readFile, stat: fs.stat }));
const baselineFile = path.join(ORB, cfg.baseline);

if (init) {
  await fs.mkdir(path.dirname(baselineFile), { recursive: true });
  await fs.writeFile(baselineFile, JSON.stringify({
    version: cfg.version,
    generatedAt: new Date().toISOString(),
    sourcePaths: cfg.sourcePaths,
    files: current.files,
  }, null, 2) + "\n", "utf8");
  console.log(`SHARED_RULES_BASELINE_OK ${current.files.length} files -> ${cfg.baseline}`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(await fs.readFile(baselineFile, "utf8"));
} catch {
  console.error(`SHARED_RULES_BASELINE_MISSING ${cfg.baseline}（先跑 --init）`);
  process.exit(1);
}
const d = diffSnapshots(stripVolatile(baseline), current);
if (!d.ok) {
  console.error("SHARED_RULES_DRIFT " + d.code);
  for (const k of ["changed", "touched", "missing", "added"]) {
    if (d[k].length) console.error(`  ${k}: ${d[k].join(", ")}`);
  }
  console.error(d.note);
  process.exit(1);
}
console.log(`SHARED_RULES_OK ${current.files.length} files unchanged`);
