/* orb-setup 端到端联调：桩 + zip + trailer -> --install-to -> 文件/注册表/卸载
 *
 * 用合成小包验证，不依赖真实 229MB 构建产物。
 * 跑法：node native/test-setup.cjs
 */
"use strict";

const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const STUB = path.join(ROOT, "native", "dist", "orb-setup.exe");
const SFX_MAGIC = Buffer.from("ORBSFX1", "ascii");
const SFX_TRAILER = 32;

function crc32(buf) {
  let c, table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; ++k) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildSfx(stubPath, zipPath, outPath) {
  const stub = fs.readFileSync(stubPath);
  const zip = fs.readFileSync(zipPath);
  const t = Buffer.alloc(SFX_TRAILER, 0);
  SFX_MAGIC.copy(t, 0);
  t.writeBigUInt64LE(BigInt(zip.length), 8);
  t.writeUInt32LE(crc32(zip), 16);
  fs.writeFileSync(outPath, Buffer.concat([stub, zip, t]));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orb-setup-test-"));
const stage = path.join(tmp, "stage");
const payloadDir = path.join(stage, "ORB控制台-测试-1.5.0");
fs.mkdirSync(path.join(payloadDir, "resources", "app"), { recursive: true });
fs.writeFileSync(path.join(payloadDir, "resources", "app", "main.js"), "// main\n", "utf8");
/* 用一个假 exe 占位：安装器只检查存在，不执行（silent_opts.launch_after=0） */
fs.writeFileSync(path.join(payloadDir, "ORB 控制台.exe"), "MZ fake\n", "ascii");
fs.writeFileSync(path.join(payloadDir, "使用说明.md"), "hello\n", "utf8");

/* zip：Windows 自带 tar -a 打包整个 stage，包内只有 payloadDir 一个顶层目录 */
const zipPath = path.join(tmp, "payload.zip");
const tar = spawnSync("C:/Windows/System32/tar.exe",
  ["-a", "-c", "-f", zipPath, "-C", stage, path.basename(payloadDir)], { encoding: "utf8" });
if (tar.status !== 0) throw new Error("造 zip 失败: " + (tar.stderr || tar.stdout));

const pkg = path.join(tmp, "安装版.exe");
buildSfx(STUB, zipPath, pkg);

/* 1) --probe：合成包应被识别为合法包（exit 0） */
const probe = spawnSync(pkg, ["--probe"], { encoding: "utf8" });
if (probe.status !== 0) throw new Error("--probe 未识别合成包，exit=" + probe.status);
console.log("SETUP-1 --probe 识别合成包 OK");

/* 2) --install-to：静默安装到干净目录 */
const dest = path.join(tmp, "installed");
const inst = spawnSync(pkg, ["--install-to", dest], { encoding: "utf8" });
if (inst.status !== 0) throw new Error("安装失败，exit=" + inst.status + " stderr=" + inst.stderr);
console.log("SETUP-2 静默安装 OK");

/* 3) 文件已平移到目标根（不是嵌在一层子目录里） */
for (const rel of ["ORB 控制台.exe", "resources/app/main.js", "使用说明.md"]) {
  if (!fs.existsSync(path.join(dest, rel))) throw new Error("缺文件: " + rel);
}
console.log("SETUP-3 文件平移到目标根 OK");

/* 4) 注册表卸载项已写入（用安装器自身回读，避免依赖 reg.exe 黑名单） */
const reg = spawnSync(pkg, ["--check-uninstall"], { encoding: "utf8" });
if (reg.status !== 0) throw new Error("卸载项未写入或字段缺失，exit=" + reg.status);
console.log("SETUP-4 注册表卸载项 OK");

/* 5) --uninstall-test：自检专用卸载，只清注册表验证。
   绝不能用 --uninstall：那会删真实用户的桌面快捷方式/开始菜单项/用户数据。
   临时安装目录交给 fs.rmSync 清理，不经过安装器的真实卸载路径。 */
const un = spawnSync(pkg, ["--uninstall-test"], { encoding: "utf8" });
if (un.status !== 0) throw new Error("卸载失败，exit=" + un.status + " stderr=" + un.stderr);
const reg2 = spawnSync(pkg, ["--check-uninstall"], { encoding: "utf8" });
if (reg2.status === 0) throw new Error("卸载后注册表项仍在");
console.log("SETUP-5 卸载清注册表 OK");

console.log("\nALL SETUP TESTS PASSED");
