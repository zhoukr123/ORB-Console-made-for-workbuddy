/* 卸载向导静态契约：源码 4 页结构、保留数据选项、注册表卸载入口、打包随附、隔离测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const C = read('native/src/orb-uninstall.c');
const CORE = read('native/src/orb-setup-core.c');
const H = read('native/src/orb-setup-core.h');
const RC = read('native/src/orb-uninstall.rc');
const PS = read('native/build-uninstall.ps1');
const PACK = read('pack.cjs');
const E2E = read('native/test-uninstall.cjs');

test("UNINST-1 卸载向导 4 页结构，与安装向导风格一致", () => {
  for (const p of ["PG_WELCOME", "PG_SETUP", "PG_PROGRESS", "PG_FINISH"]) {
    assert.match(C, new RegExp(p), "缺页面 " + p);
  }
  assert.match(C, /卸载 ORB 控制台/);
  assert.match(C, /卸载选项/);
  assert.match(C, /CLEARTYPE_QUALITY/, "字体修复同安装向导");
  assert.match(C, /AdjustWindowRectEx/, "客户区反算，按钮不被截");
});

test("UNINST-2 删除数据是可选删除项（默认不勾），保留是默认", () => {
  assert.match(C, /static OrbUninstallOpts g_opts = \{ 1, 1, 1 \}/, "默认保留数据");
  assert.match(C, /删除我的个人数据（记忆 \/ 配置 \/ 录制）—— 勾选后不可撤销/, "复选框是删除语义");
  assert.match(C, /Button_SetCheck\(a, BST_UNCHECKED\)/, "删除数据默认不勾");
  const keepLine = C.split('\n').find((l) => l.includes('g_opts.keep_user_data = Button_GetCheck'));
  assert.ok(keepLine && keepLine.includes('ID_OPT_KEEP') && keepLine.includes('!= BST_CHECKED'),
    "勾=删除→keep 取反；不勾=保留");
  assert.match(C, /个人数据默认保留/, "提示文案说明默认是保留");
  assert.match(C, /勾选后不可撤销/, "删除数据不可撤销需明示");
  assert.match(CORE, /opts->keep_user_data/, "核心按选项决定是否删数据目录");
});

test("UNINST-3 复用已有卸载核心，不重复造轮子", () => {
  assert.match(C, /#include "orb-setup-core.h"/);
  assert.match(C, /orb_uninstall_ex\(&g_opts/, "向导调用核心卸载函数");
  assert.match(H, /orb_uninstall_ex/);
  assert.match(CORE, /RegDeleteTreeW\(HKEY_CURRENT_USER, ORB_UNINST_KEY\)/, "清注册表卸载项");
});

test("UNINST-4 注册表卸载入口指向安装目录的卸载向导（带回退）", () => {
  assert.match(CORE, /卸载 ORB 控制台\.exe/, "UninstallString 指向独立向导");
  assert.match(CORE, /GetFileAttributesW\(uninst_exe\) == INVALID_FILE_ATTRIBUTES/, "旧包回退安装器自身");
  assert.match(CORE, /--uninstall/, "静默卸载参数");
});

test("UNINST-5 左上角 logo 用数值 ID，避免默认图标", () => {
  assert.match(RC, /#define IDI_APP 100/);
  assert.match(C, /MAKEINTRESOURCEW\(IDI_APP\)/);
  assert.match(C, /STM_SETICON/, "静态图标控件");
});

test("UNINST-6 端到端测试完全隔离，绝不碰真实注册表/快捷方式/用户数据", () => {
  assert.match(E2E, /--uninstall-to/, "只删临时目录");
  assert.match(E2E, /--data-dir/, "数据目录也是临时路径");
  assert.doesNotMatch(E2E, /reg\.exe/, "不用 reg.exe");
  assert.doesNotMatch(E2E, /RealPrograms|CSIDL/, "不引用真实系统路径");
});

test("UNINST-7 构建脚本链齐所需库 + 用数值 ID 编译资源", () => {
  for (const lib of ['shell32.lib', 'ole32.lib', 'advapi32.lib', 'uuid.lib', 'comctl32.lib', 'gdi32.lib']) {
    assert.ok(PS.includes(lib), "缺库 " + lib);
  }
  assert.match(PS, /rc\.exe/);
  assert.match(PS, /orb-uninstall\.c/);
});

test("UNINST-8 pack.cjs 把卸载向导随包装到安装目录根", () => {
  assert.match(PACK, /orb-uninstall\.exe/);
  assert.match(PACK, /卸载 ORB 控制台\.exe/);
});

test("UNINST-9 静默卸载参数 --uninstall 供系统设置入口调用", () => {
  assert.match(C, /wcscmp\(argv\[i\], L"--uninstall"\)/);
  assert.match(C, /--check-uninstall/, "自检钩子");
});
