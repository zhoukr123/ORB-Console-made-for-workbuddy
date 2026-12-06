/* orb-setup.c —— ORB 控制台安装向导（2026-11-30）
 *
 * 纯 Win32 原生安装程序，无第三方依赖。布局与便携版共用：
 *   [ 桩本体 ][ payload zip ][ 32 字节 trailer ]（见 orb-setup-core.c）
 *
 * 向导页（4 页）：欢迎(含简介+许可摘要) → 安装设置(位置+选项) → 进度 → 完成
 * 用户可选：安装位置、桌面快捷方式、开始菜单快捷方式、装完立即打开。
 * 卸载项始终写入（正规软件惯例，控制面板可卸载）。
 *
 * 命令行：
 *   orb-setup.exe                 正常安装向导
 *   orb-setup.exe --probe         静默自检：只回退出码（不弹窗）
 *   orb-setup.exe --uninstall     卸载（删快捷方式/注册表/目录）
 *   orb-setup.exe --uninstall-test   自检专用：只清注册表，不碰用户入口
 * 退出码：0 成功；1 非法包；2-7 安装各阶段失败。
 */
#define WIN32_LEAN_AND_MEAN
/* _CRT_SECURE_NO_WARNINGS 由 build-setup.ps1 命令行给出，勿重复定义 */
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <shlobj.h>
#include <objbase.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include "orb-setup-core.h"

#pragma comment(lib, "comctl32.lib")

#define APP_TITLE      L"ORB 控制台 安装向导"
#define WIZ_W          560
#define WIZ_H          440
#define HEADER_H       72
#define FOOTER_H       56
#define PAGE_X         24
#define PAGE_Y         (HEADER_H + 16)
#define PAGE_W         (WIZ_W - 48)
#define PAGE_H         (WIZ_H - HEADER_H - FOOTER_H - 32)

/* 4 页精简流程（2026-11-30）：欢迎(含简介+许可摘要) → 安装设置(位置+选项) → 进度 → 完成。
   原先 7 页翻页繁琐，现把「功能介绍/许可」并入欢迎、「位置/附加选项」并入安装设置，
   功能一项不丢，只是不再拆页。 */
typedef enum {
    PG_WELCOME = 0, PG_SETUP, PG_PROGRESS, PG_FINISH, PG_COUNT
} Page;

static HWND g_hwnd = NULL;
static HWND g_pages[PG_COUNT];
static HWND g_btnPrev, g_btnNext, g_btnCancel;
static HWND g_headerTitle, g_headerSub, g_logo;
#define IDI_APP 100
static Page g_page = PG_WELCOME;
static int g_installing = 0;
static int g_done = 0;
static int g_quiet = 0;

static WCHAR g_install_dir[MAX_PATH];
static OrbSetupOpts g_opts = { 1, 1, 1 };   /* 默认全勾 */

/* 子控件 id */
#define ID_PREV 1001
#define ID_NEXT 1002
#define ID_CANCEL 1003
#define ID_DEST_EDIT 1010
#define ID_DEST_BROWSE 1011
#define ID_OPT_DESKTOP 1020
#define ID_OPT_STARTMENU 1021
#define ID_OPT_LAUNCH 1022
#define ID_PROGRESS 1030
#define ID_PROGRESS_LABEL 1031

/* ---------- 工具 ---------- */
/* 前置声明：mk_static 也要调用 set_font 给正文统一字形，否则正文落回系统默认宋体。 */
static void set_font(HWND h, int size, int bold);

static HWND mk_static(HWND parent, const WCHAR *text, int x, int y, int w, int ht, int big) {
    HWND hw = CreateWindowExW(0, L"STATIC", text,
                              WS_CHILD | WS_VISIBLE | SS_LEFT | (big ? SS_CENTER : 0),
                              x, y, w, ht, parent, NULL, NULL, NULL);
    /* 正文与标题都显式设字体：此前只有 header/按钮设过，页面正文是宋体。
       big=1 用 20px 加粗（页内标题），否则 15px 常规（正文），与 header 的 24px 形成层级。 */
    set_font(hw, big ? 20 : 15, big);
    return hw;
}
static HWND mk_button(HWND parent, const WCHAR *text, int id, int x, int y, int w, int ht, DWORD style) {
    return CreateWindowExW(0, L"BUTTON", text,
                           WS_CHILD | WS_VISIBLE | style, x, y, w, ht,
                           parent, (HMENU)(INT_PTR)id, NULL, NULL);
}
static void set_font(HWND h, int size, int bold) {
    /* 负的 height 用「字符高」而不是像素高，字距更舒展；显式指定雅黑，
       ClearType 下比系统默认宋体清晰。CLEARTYPE_QUALITY 改善抗锯齿。 */
    HFONT f = CreateFontW(-size, 0, 0, 0, bold ? FW_BOLD : FW_NORMAL, 0, 0, 0,
                          DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                          CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Microsoft YaHei UI");
    SendMessageW(h, WM_SETFONT, (WPARAM)f, TRUE);
}
static void default_dir(WCHAR *out, size_t cap) {
    WCHAR local[MAX_PATH];
    if (GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH))
        _snwprintf(out, cap, L"%s\\%s", local, ORB_APP_DIRNAME);
    else
        wcsncpy(out, L"C:\\ORBConsole", cap - 1);
}

/* 环境识别（2026-12-06，精简版配套）：
   同一安装桩服务「完整版 / 精简版」两个包，无法在编译期区分；改为在向导里
   实时探测用户机器上的 Python（只查 PATH，不装不改），把识别结果明明白白
   显示出来，再针对性给出建议：
     - 探测到 → 精简版的前台通道有解释器可用，首次进面板点一次「修复前台通道」
       补装 windows-mcp 即可；完整版自带运行时，无需任何操作。
     - 没探测到 → 精简版前台通道不可用，建议改用完整版（自带 Python）。
   SearchPathW 查的是当前进程 PATH，与桥 runtime.mjs 的 where python 同源，
   所以这里看到的结果就是装完实际能识别到的结果，不会给出虚假承诺。 */
static int detect_system_python(WCHAR *out, DWORD cap) {
    WCHAR *filepart = NULL;
    DWORD n = SearchPathW(NULL, L"python.exe", NULL, cap, out, &filepart);
    if (n > 0 && n < cap && out[0]) return 1;
    out[0] = 0;
    return 0;
}

/* ---------- 构建各页 ---------- */
static HWND new_page(Page p) {
    HWND h = CreateWindowExW(0, L"STATIC", L"",
                             WS_CHILD | (p == PG_WELCOME ? WS_VISIBLE : 0),
                             PAGE_X, PAGE_Y, PAGE_W, PAGE_H, g_hwnd, NULL, NULL, NULL);
    g_pages[p] = h;
    return h;
}

static void build_welcome(void) {
    HWND p = new_page(PG_WELCOME);
    mk_static(p, L"欢迎使用 ORB 控制台", 20, 16, PAGE_W - 40, 36, 1);
    mk_static(p,
        L"ORB 控制台是一位住在你桌面上的 AI 伙伴：陪你聊天、长期记忆、\n"
        L"按你的节律主动开口，也能查资料、读附件、录屏与实时字幕。\n"
        L"数据默认留在本机，联网检索需你显式启用。\n\n"
        L"• 点「下一步」即表示你已阅读并同意使用条款（摘要）：\n"
        L"  软件按「现状」提供，仅供个人学习与日常辅助，禁止违法用途；\n"
        L"  第三方服务遵循其各自条款，密钥仅存本地。\n\n"
        L"约 1 分钟装好，随时可从「设置 → 应用」卸载。", 26, 62, PAGE_W - 52, 200, 0);
}

/* 安装设置页：位置 + 三个勾选项合并（原「选择位置」+「附加选项」两页）。 */
static void build_setup(void) {
    HWND p = new_page(PG_SETUP);
    mk_static(p, L"安装设置", 20, 12, PAGE_W - 40, 32, 1);
    /* 布局：PAGE_H 仅 280px，选项区紧凑排布，给底部环境识别留位置。
       改动前三个勾选项在 132/166/200，识别区放不下；现压到 106/134/162，
       识别区 194-248，权限说明 252-278，全部落在页内不裁切。 */
    mk_static(p, L"安装位置：", 28, 44, 120, 22, 0);
    HWND edit = CreateWindowExW(WS_EX_CLIENTEDGE, L"EDIT", g_install_dir,
        WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL,
        28, 68, PAGE_W - 120, 26, p, (HMENU)(INT_PTR)ID_DEST_EDIT, NULL, NULL);
    set_font(edit, 14, 0);
    HWND browse = mk_button(p, L"浏览…", ID_DEST_BROWSE, PAGE_W - 84, 68, 76, 26, BS_PUSHBUTTON);
    set_font(browse, 14, 0);
    HWND a = mk_button(p, L"创建桌面快捷方式", ID_OPT_DESKTOP, 34, 106, PAGE_W - 68, 24, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    HWND b = mk_button(p, L"创建开始菜单快捷方式", ID_OPT_STARTMENU, 34, 134, PAGE_W - 68, 24, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    HWND c = mk_button(p, L"安装完成后立即打开 ORB 控制台", ID_OPT_LAUNCH, 34, 162, PAGE_W - 68, 24, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    Button_SetCheck(a, BST_CHECKED);
    Button_SetCheck(b, BST_CHECKED);
    Button_SetCheck(c, BST_CHECKED);
    set_font(a, 14, 0); set_font(b, 14, 0); set_font(c, 14, 0);

    /* 环境识别区块：实时探测系统 Python，让用户在安装前就知道本机条件，
       两个版本给出不同的针对性提示（同一桩、运行时分流）。 */
    WCHAR pyPath[MAX_PATH];
    int hasPy = detect_system_python(pyPath, MAX_PATH);
    WCHAR envLine[1024];
    if (hasPy) {
        _snwprintf(envLine, 1024,
            L"✓ 已识别到本机 Python：%s\n"
            L"  精简版可直接用（前台通道首次点一次「修复前台通道」）；完整版自带运行时，免配置。",
            pyPath);
    } else {
        wcscpy(envLine,
            L"✗ 未检测到系统 Python：精简版的前台通道需先装 Python；\n"
            L"  若不便安装，请改用「完整版」（随包自带 Python，双击即用）。");
    }
    envLine[1023] = 0;   /* _snwprintf 不保证截断时补 0，显式兜底 */
    mk_static(p, envLine, 34, 194, PAGE_W - 68, 52, 0);
    mk_static(p,
        L"默认装在当前用户目录，无需管理员权限；选 C:\\Program Files\n"
        L"等受保护目录请以管理员身份运行。卸载信息始终写入。", 34, 252, PAGE_W - 68, 26, 0);
}

static void build_progress(void) {
    HWND p = new_page(PG_PROGRESS);
    mk_static(p, L"正在安装", 20, 24, PAGE_W - 40, 32, 1);
    HWND label = CreateWindowExW(0, L"STATIC", L"准备中…",
        WS_CHILD | WS_VISIBLE | SS_LEFT, 28, 92, PAGE_W - 56, 26,
        p, (HMENU)(INT_PTR)ID_PROGRESS_LABEL, NULL, NULL);
    g_pages[PG_PROGRESS] = p;
    (void)label;
}

static void build_finish(void) {
    HWND p = new_page(PG_FINISH);
    mk_static(p, L"安装完成", 20, 40, PAGE_W - 40, 44, 1);
    mk_static(p,
        L"ORB 控制台已安装到你的电脑。\n\n"
        L"可以从桌面快捷方式、开始菜单，或安装目录下的\n"
        L"「ORB 控制台.exe」启动。\n\n"
        L"祝你玩得开心！", 30, 110, PAGE_W - 60, 200, 0);
}

/* ---------- 进度回调 ---------- */
static void CALLBACK progress_cb(int pct, const WCHAR *label) {
    HWND bar = GetDlgItem(g_pages[PG_PROGRESS], ID_PROGRESS);
    HWND lab = GetDlgItem(g_pages[PG_PROGRESS], ID_PROGRESS_LABEL);
    if (bar) SendMessageW(bar, PBM_SETPOS, (WPARAM)pct, 0);
    if (lab && label) SetWindowTextW(lab, label);
    MSG msg;
    while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

/* ---------- 页面导航 ---------- */
static void show_page(Page p) {
    for (int i = 0; i < PG_COUNT; ++i)
        if (g_pages[i]) ShowWindow(g_pages[i], i == p ? SW_SHOW : SW_HIDE);
    g_page = p;
    const WCHAR *titles[] = {
        L"欢迎", L"安装设置", L"正在安装", L"完成",
    };
    const WCHAR *subs[] = {
        L"欢迎使用 ORB 控制台", L"选择位置与快捷方式",
        L"正在安装，请稍候…", L"安装已完成",
    };
    if (g_headerTitle) SetWindowTextW(g_headerTitle, titles[p]);
    if (g_headerSub) SetWindowTextW(g_headerSub, subs[p]);
    if (g_btnPrev) EnableWindow(g_btnPrev, p != PG_WELCOME && p != PG_PROGRESS && p != PG_FINISH);
    if (g_btnNext) {
        if (p == PG_FINISH) SetWindowTextW(g_btnNext, L"关闭");
        else if (p == PG_PROGRESS) SetWindowTextW(g_btnNext, L"安装中…");
        else SetWindowTextW(g_btnNext, L"下一步");
        EnableWindow(g_btnNext, p != PG_PROGRESS);
    }
    if (g_btnCancel) EnableWindow(g_btnCancel, p != PG_PROGRESS && p != PG_FINISH);
}

static int read_dest(void) {
    HWND edit = GetDlgItem(g_pages[PG_SETUP], ID_DEST_EDIT);
    if (!edit) return 0;
    GetWindowTextW(edit, g_install_dir, MAX_PATH);
    if (!g_install_dir[0]) return 0;
    /* 去掉尾随反斜杠（根目录除外） */
    size_t n = wcslen(g_install_dir);
    while (n > 3 && g_install_dir[n - 1] == L'\\') g_install_dir[--n] = L'\0';
    return 1;
}

static int browse_dest(void) {
    WCHAR sel[MAX_PATH];
    ZeroMemory(sel, sizeof(sel));
    BROWSEINFOW bi;
    ZeroMemory(&bi, sizeof(bi));
    bi.hwndOwner = g_hwnd;
    bi.lpszTitle = L"选择安装文件夹";
    bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_EDITBOX;
    bi.lpfn = NULL;
    LPITEMIDLIST pidl = SHBrowseForFolderW(&bi);
    if (!pidl) return 0;
    SHGetPathFromIDListW(pidl, sel);
    CoTaskMemFree(pidl);
    if (!sel[0]) return 0;
    HWND edit = GetDlgItem(g_pages[PG_SETUP], ID_DEST_EDIT);
    SetWindowTextW(edit, sel);
    return 1;
}

static void read_opts(void) {
    g_opts.desktop_shortcut = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_DESKTOP)) == BST_CHECKED;
    g_opts.startmenu_shortcut = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_STARTMENU)) == BST_CHECKED;
    g_opts.launch_after = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_LAUNCH)) == BST_CHECKED;
}

static void start_install(void) {
    if (!read_dest()) {
        MessageBoxW(g_hwnd, L"请先选择有效的安装位置。", APP_TITLE, MB_OK | MB_ICONWARNING);
        return;
    }
    show_page(PG_PROGRESS);
    HWND bar = CreateWindowExW(0, PROGRESS_CLASS, L"",
        WS_CHILD | WS_VISIBLE | PBS_SMOOTH, 28, 140, PAGE_W - 56, 26,
        g_pages[PG_PROGRESS], (HMENU)(INT_PTR)ID_PROGRESS, NULL, NULL);
    SendMessageW(bar, PBM_SETRANGE32, 0, 100);

    WCHAR self[MAX_PATH];
    GetModuleFileNameW(NULL, self, MAX_PATH);
    int rc = orb_install(self, g_install_dir, &g_opts, progress_cb);
    if (rc != 0) {
        WCHAR msg[512];
        _snwprintf(msg, 512,
            L"安装失败（错误码 %d）。\n\n可能原因：目录无写入权限、磁盘空间不足、安装包损坏。\n"
            L"可尝试以管理员身份重新运行本向导，或换一个安装位置。", rc);
        MessageBoxW(g_hwnd, msg, APP_TITLE, MB_OK | MB_ICONERROR);
        show_page(PG_SETUP);
        return;
    }
    g_done = 1;
    show_page(PG_FINISH);
}

static void on_next(void) {
    if (g_page == PG_SETUP) { read_dest(); read_opts(); }
    switch (g_page) {
        case PG_WELCOME: show_page(PG_SETUP); break;
        case PG_SETUP: start_install(); break;
        case PG_FINISH: PostQuitMessage(0); break;
        default: break;
    }
}
static void on_prev(void) {
    if (g_page > PG_WELCOME && g_page < PG_PROGRESS)
        show_page((Page)(g_page - 1));
}

/* ---------- 窗口过程 ---------- */
static LRESULT CALLBACK wnd_proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_COMMAND: {
            WORD id = LOWORD(wp);
            if (id == ID_NEXT) on_next();
            else if (id == ID_PREV) on_prev();
            else if (id == ID_CANCEL) {
                if (g_installing) return 0;
                PostQuitMessage(0);
            } else if (id == ID_DEST_BROWSE) browse_dest();
            return 0;
        }
        case WM_CLOSE:
            if (g_installing) return 0;
            PostQuitMessage(0);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        default:
            return DefWindowProcW(h, msg, wp, lp);
    }
}

/* 在头部左侧绘制 logo：用静态图标控件（STM_SETICON），随窗口自动重绘。 */
static void build_logo(HINSTANCE inst) {
    HICON ico = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON,
                                  48, 48, LR_DEFAULTCOLOR);
    if (!ico) ico = LoadIcon(NULL, IDI_APPLICATION);
    g_logo = CreateWindowExW(0, L"STATIC", L"",
                             WS_CHILD | WS_VISIBLE | SS_ICON | SS_CENTERIMAGE,
                             PAGE_X, 10, 56, 56, g_hwnd, NULL, NULL, NULL);
    SendMessageW(g_logo, STM_SETICON, (WPARAM)ico, 0);
    /* 标题整体右移，给 logo 让位 */
    if (g_headerTitle) SetWindowPos(g_headerTitle, NULL, PAGE_X + 66, 16,
                                    PAGE_W - 66, 28, SWP_NOZORDER | SWP_NOACTIVATE);
    if (g_headerSub) SetWindowPos(g_headerSub, NULL, PAGE_X + 66, 44,
                                  PAGE_W - 66, 22, SWP_NOZORDER | SWP_NOACTIVATE);
}

static int create_ui(HINSTANCE inst) {
    WNDCLASSEXW wc;
    ZeroMemory(&wc, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = inst;
    wc.hIcon = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON,
                                 32, 32, LR_DEFAULTCOLOR);
    wc.hIconSm = wc.hIcon;
    wc.hCursor = LoadCursor(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = L"OrbSetupWizard";
    if (!RegisterClassExW(&wc)) return 0;

    int sx = GetSystemMetrics(SM_CXSCREEN), sy = GetSystemMetrics(SM_CYSCREEN);
    /* 关键：WIZ_W/WIZ_H 是「客户区」尺寸，直接传给 CreateWindow 会被当成外框，
       标题栏+边框吃掉约 38px 高 → 底部按钮被截掉一半（截图实证）。
       用 AdjustWindowRectEx 反算外框，保证客户区正好 WIZ_W×WIZ_H。 */
    DWORD ws = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_VISIBLE;
    DWORD ex = WS_EX_DLGMODALFRAME;
    RECT rc = { 0, 0, WIZ_W, WIZ_H };
    AdjustWindowRectEx(&rc, ws, FALSE, ex);
    int winW = rc.right - rc.left, winH = rc.bottom - rc.top;
    HWND h = CreateWindowExW(ex, L"OrbSetupWizard", APP_TITLE,
        ws,
        (sx - winW) / 2, (sy - winH) / 2, winW, winH,
        NULL, NULL, inst, NULL);
    if (!h) return 0;
    g_hwnd = h;

    /* 头部 */
    g_headerTitle = mk_static(h, L"欢迎", PAGE_X, 16, PAGE_W, 28, 1);
    g_headerSub = mk_static(h, L"欢迎使用 ORB 控制台", PAGE_X, 44, PAGE_W, 22, 0);
    set_font(g_headerTitle, 24, 1);
    set_font(g_headerSub, 13, 0);
    build_logo(inst);
    /* 分隔线 */
    CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
                    PAGE_X, HEADER_H - 4, PAGE_W, 2, h, NULL, NULL, NULL);

    build_welcome();
    build_setup();
    build_progress();
    build_finish();

    /* 底部分隔线与按钮 */
    CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
                    PAGE_X, WIZ_H - FOOTER_H - 8, PAGE_W, 2, h, NULL, NULL, NULL);
    /* 三按钮从右往左等间距排布，避免「下一步」与「退出安装」边界重叠（截图实证）。
       右边界留 24px 与内容区对齐；每按钮 78px、间距 14px。 */
    g_btnCancel = mk_button(h, L"退出安装", ID_CANCEL, WIZ_W - 24 - 84, WIZ_H - FOOTER_H, 84, 30, BS_PUSHBUTTON);
    g_btnNext = mk_button(h, L"下一步", ID_NEXT, WIZ_W - 24 - 84 - 14 - 78, WIZ_H - FOOTER_H, 78, 30, BS_DEFPUSHBUTTON);
    g_btnPrev = mk_button(h, L"上一步", ID_PREV, WIZ_W - 24 - 84 - 14 - 78 - 14 - 78, WIZ_H - FOOTER_H, 78, 30, BS_PUSHBUTTON);
    set_font(g_btnPrev, 14, 0); set_font(g_btnNext, 14, 0); set_font(g_btnCancel, 14, 0);

    show_page(PG_WELCOME);
    return 1;
}

int wmain(int argc, wchar_t **argv) {
    default_dir(g_install_dir, MAX_PATH);

    /* --install-to <dir>：无 GUI 静默安装，仅供 CI 端到端验证。
       普通用户双击运行时不会带这个参数，一律走向导。 */
    const wchar_t *silent_dir = NULL;
    for (int i = 1; i < argc; ++i) {
        if (wcscmp(argv[i], L"--uninstall") == 0) {
            return orb_uninstall();
        }
        if (wcscmp(argv[i], L"--check-uninstall") == 0) {
            /* 自检：回读卸载项 DisplayName/InstallLocation，存在且非空返回 0。
               给端到端测试用（避免依赖 reg.exe 黑名单）。 */
            HKEY key = NULL;
            if (RegOpenKeyExW(HKEY_CURRENT_USER, ORB_UNINST_KEY, 0, KEY_READ, &key) != ERROR_SUCCESS)
                return 1;
            WCHAR name[256] = L"", loc[MAX_PATH] = L"";
            DWORD a = sizeof(name), b = sizeof(loc);
            RegQueryValueExW(key, L"DisplayName", NULL, NULL, (BYTE *)name, &a);
            RegQueryValueExW(key, L"InstallLocation", NULL, NULL, (BYTE *)loc, &b);
            RegCloseKey(key);
            return (name[0] && loc[0]) ? 0 : 2;
        }
        if (wcscmp(argv[i], L"--uninstall-test") == 0) {
            /* 测试专用：只清注册表卸载项，不碰快捷方式/用户数据/安装目录。
               端到端自检必须用它替代 --uninstall：后者会删真实用户的
               桌面「ORB 控制台.lnk」、开始菜单项与 %APPDATA% 数据，
               自检反复跑过几次已经误删过用户的桌面入口。 */
            RegDeleteTreeW(HKEY_CURRENT_USER, ORB_UNINST_KEY);
            return 0;
        }
        if (wcscmp(argv[i], L"--probe") == 0) g_quiet = 1;
        else if (wcscmp(argv[i], L"--install-to") == 0 && i + 1 < argc) {
            silent_dir = argv[++i];
        }
    }
    if (silent_dir && silent_dir[0]) {
        WCHAR self[MAX_PATH];
        if (!GetModuleFileNameW(NULL, self, MAX_PATH)) return 1;
        OrbSetupOpts silent_opts = { 0, 0, 0 };   /* 验证时不建快捷方式、不启动 */
        return orb_install(self, silent_dir, &silent_opts, NULL);
    }

    /* 自检模式：验证自身是合法包即可，不弹窗 */
    if (g_quiet) {
        WCHAR self[MAX_PATH];
        if (!GetModuleFileNameW(NULL, self, MAX_PATH)) return 1;
        HANDLE h = CreateFileW(self, GENERIC_READ, FILE_SHARE_READ, NULL,
                               OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
        if (h == INVALID_HANDLE_VALUE) return 1;
        LARGE_INTEGER total;
        if (!GetFileSizeEx(h, &total)) { CloseHandle(h); return 1; }
        long long off = 0; unsigned long long len = 0; unsigned long crc = 0;
        int loc = orb_locate_trailer(h, total.QuadPart, &off, &len, &crc);
        CloseHandle(h);
        return loc == 1 ? 0 : 1;
    }

    INITCOMMONCONTROLSEX icc;
    icc.dwSize = sizeof(icc);
    icc.dwICC = ICC_PROGRESS_CLASS | ICC_BAR_CLASSES;
    InitCommonControlsEx(&icc);
    CoInitialize(NULL);

    HINSTANCE inst = GetModuleHandleW(NULL);
    if (!create_ui(inst)) { CoUninitialize(); return 1; }
    MSG msg;
    while (GetMessageW(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    CoUninitialize();
    return g_done ? 0 : 0;
}
