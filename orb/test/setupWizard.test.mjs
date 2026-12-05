/* 安装向导静态契约（2026-11-30）：确保安装器源码、构建脚本、pack 接线
 * 不被误删；纯 fs.readFileSync + assert，不编译不起 Electron。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const C = read("native/src/orb-setup.c");
const CORE = read("native/src/orb-setup-core.c");
const H = read("native/src/orb-setup-core.h");
const RC = read("native/src/orb-setup.rc");
const PS = read("native/build-setup.ps1");
const PACK = read("pack.cjs");
const E2E = read("native/test-setup.cjs");

test("SETUP-1 安装向导精简为 4 页：欢迎(含许可摘要)/安装设置/进度/完成", () => {
  for (const p of ["PG_WELCOME", "PG_SETUP", "PG_PROGRESS", "PG_FINISH"]) {
    assert.match(C, new RegExp(p), "缺页面 " + p);
  }
  /* 旧七页枚举必须彻底移除，防止「页面还在只是不显示」的假精简。 */
  for (const p of ["PG_FEATURES", "PG_LICENSE", "PG_DEST", "PG_OPTIONS"]) {
    assert.doesNotMatch(C, new RegExp(p), "旧页面 " + p + " 未清除");
  }
  assert.match(C, /欢迎使用 ORB 控制台/);
  assert.match(C, /使用条款（摘要）/, "许可摘要并入欢迎页");
  assert.match(C, /安装设置/, "位置+选项合并为安装设置页");
});

test("SETUP-1b 底部三按钮等间距排布，不与彼此重叠", () => {
  /* 截图实证：原来「下一步」右缘与「退出安装」左缘重叠 10px。
     现在从右往左等间距：退出(24) + 间距14 + 下一步 + 间距14 + 上一步。 */
  assert.match(C, /WIZ_W - 24 - 84, WIZ_H - FOOTER_H, 84/, "退出安装按钮");
  assert.match(C, /WIZ_W - 24 - 84 - 14 - 78/, "下一步按钮让出 14px 间距");
  assert.match(C, /WIZ_W - 24 - 84 - 14 - 78 - 14 - 78/, "上一步按钮再让 14px");
});

test("SETUP-1c 字体与 logo 修复：静态控件设字体、rc 用数值 ID、客户区反算外框", () => {
  assert.match(C, /set_font\(hw, big \? 20 : 15, big\)/, "页面正文也显式设字体，不再落回宋体");
  assert.match(C, /CLEARTYPE_QUALITY/, "字体抗锯齿");
  assert.match(RC, /#define IDI_APP 100/, "logo 资源用数值 ID，与 MAKEINTRESOURCEW(100) 对齐");
  assert.match(C, /AdjustWindowRectEx\(&rc, ws, FALSE, ex\)/, "按客户区反算外框，底部按钮不被截");
});

test("SETUP-2 附加选项：桌面/开始菜单快捷方式、装完打开，默认勾选", () => {
  assert.match(C, /创建桌面快捷方式/);
  assert.match(C, /创建开始菜单快捷方式/);
  assert.match(C, /安装完成后立即打开 ORB 控制台/);
  assert.match(C, /static OrbSetupOpts g_opts = \{ 1, 1, 1 \}/, "三项默认开");
  assert.match(C, /Button_SetCheck\([abc], BST_CHECKED\)/);
  assert.match(CORE, /opts->launch_after/);
  assert.match(CORE, /opts->desktop_shortcut/);
  assert.match(CORE, /opts->startmenu_shortcut/);
});

test("SETUP-3 退出安装语义，不是卸载；卸载只在系统入口", () => {
  assert.match(C, /退出安装/, "按钮文案是退出安装程序");
  assert.doesNotMatch(C, /mk_button\(h, L"取消"/, "不能是含糊的取消");
  assert.match(C, /--uninstall/, "保留系统卸载入口");
  assert.match(C, /PostQuitMessage\(0\)/, "退出即 Quit");
});

test("SETUP-4 左上角 logo 资源已接线", () => {
  assert.match(RC, /IDI_APP ICON "icon\.ico"/, "rc 里声明图标");
  assert.match(C, /LoadImageW\(inst, MAKEINTRESOURCEW\(IDI_APP\)/, "加载图标");
  assert.match(C, /SS_ICON/, "用静态图标控件绘制");
  assert.match(C, /SendMessageW\(g_logo, STM_SETICON/, "把图标设进控件");
  assert.match(PS, /rc\.exe/, "构建脚本编译资源");
});

test("SETUP-5 安装核心：解压/平移/快捷方式/卸载项/启动", () => {
  assert.match(CORE, /orb_locate_trailer/, "复用签名感知 trailer");
  assert.match(CORE, /orb_verify_zip/, "CRC 校验");
  assert.match(CORE, /copy_tree\(/, "顶层子目录内容平移到目标根");
  assert.match(CORE, /CLSID_ShellLink/, "IShellLink 建快捷方式");
  assert.match(CORE, /SetArguments\(link, args\)/, "快捷方式带 resources\\app 参数");
  assert.match(CORE, /ORB_UNINST_KEY/, "写卸载注册表");
  assert.match(CORE, /orb_uninstall\(/, "卸载逻辑");
  assert.match(CORE, /orb_launch\(/, "装完可启动");
});

test("SETUP-6 pack.cjs 双产物并存（便携版保留 + 安装版新增）", () => {
  assert.match(PACK, /const SETUP_STUB = .*orb-setup\.exe/, "安装桩路径");
  assert.match(PACK, /const SETUP_OUT = .*安装版\.exe/, "安装版产物名");
  assert.match(PACK, /fs\.writeFileSync\(SETUP_OUT, Buffer\.concat/, "拼装安装版 exe");
  assert.match(PACK, /if \(fs\.existsSync\(SETUP_OUT\)\) console\.log\('   安装向导版:'/, "完成提示");
  /* 便携版不能被替换掉 */
  assert.match(PACK, /const SFX_OUT = .*便携版\.exe/);
  assert.match(PACK, /fs\.writeFileSync\(SFX_OUT, Buffer\.concat/, "便携版仍产出");
});

test("SETUP-7 构建脚本链齐所需库", () => {
  for (const lib of ["shell32.lib", "ole32.lib", "advapi32.lib", "uuid.lib", "comctl32.lib", "gdi32.lib"]) {
    assert.ok(PS.includes(lib), "缺库 " + lib);
  }
  assert.match(PS, /\/SUBSYSTEM:WINDOWS/, "无控制台黑框");
  assert.match(PS, /--probe/, "构建后自检");
});

test("SETUP-8 端到端测试覆盖五步", () => {
  for (const s of ["--probe", "--install-to", "文件平移", "注册表卸载项", "卸载清注册表"]) {
    assert.ok(E2E.includes(s), "E2E 缺步骤 " + s);
  }
});
