/* orb-uninstall 端到端联调（完全隔离，绝不碰真实注册表/快捷方式/用户数据）
 * 用 --uninstall-to <tmp> --data-dir <tmp> 让卸载器只删临时目录。
 * 跑法：node native/test-uninstall.cjs
 */
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const EXE = path.join(ROOT, "native", "dist", "orb-uninstall.exe");
if (!fs.existsSync(EXE)) throw new Error("先编译: native/build-uninstall.ps1");

function waitGone(dir, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!fs.existsSync(dir)) return true;
    const t = Date.now() + 100;
    while (Date.now() < t) {}
  }
  return !fs.existsSync(dir);
}

/* 1) --probe：独立 exe 应可运行（exit 0） */
const probe = spawnSync(EXE, ["--probe"], { encoding: "utf8" });
if (probe.status !== 0) throw new Error("--probe 失败 exit=" + probe.status);
console.log("UNINST-1 --probe 可运行 OK");

/* 2) 保留数据：安装目录被删，数据目录仍在 */
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orb-uninst-keep-"));
  const app = path.join(tmp, "app"), data = path.join(tmp, "data");
  fs.mkdirSync(path.join(app, "resources"), { recursive: true });
  fs.mkdirSync(path.join(data, "memory"), { recursive: true });
  fs.writeFileSync(path.join(app, "resources", "main.js"), "//x\n");
  fs.writeFileSync(path.join(data, "memory", "m.json"), "{}\n");
  const r = spawnSync(EXE, ["--uninstall-to", app, "--data-dir", data], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("卸载失败 exit=" + r.status + " " + r.stderr);
  if (!waitGone(app, 5000)) throw new Error("安装目录未被删除");
  if (!fs.existsSync(path.join(data, "memory", "m.json"))) throw new Error("保留数据选项失效：数据被删");
  console.log("UNINST-2 保留数据：安装目录删、数据目录留 OK");
}

/* 3) 删除数据：安装目录和数据目录都被删 */
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orb-uninst-del-"));
  const app = path.join(tmp, "app"), data = path.join(tmp, "data");
  fs.mkdirSync(path.join(app, "resources"), { recursive: true });
  fs.mkdirSync(path.join(data, "memory"), { recursive: true });
  fs.writeFileSync(path.join(app, "resources", "main.js"), "//x\n");
  fs.writeFileSync(path.join(data, "memory", "m.json"), "{}\n");
  const r = spawnSync(EXE, ["--uninstall-to", app, "--data-dir", data, "--delete-data"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("卸载失败 exit=" + r.status + " " + r.stderr);
  if (!waitGone(app, 5000)) throw new Error("安装目录未被删除");
  if (!waitGone(data, 5000)) throw new Error("删除数据选项失效：数据目录仍在");
  console.log("UNINST-3 删除数据：两个目录都删 OK");
}

console.log("\nALL UNINSTALL TESTS PASSED");
