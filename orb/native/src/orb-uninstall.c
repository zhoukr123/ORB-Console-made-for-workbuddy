/* orb-uninstall.c —— ORB 控制台卸载向导（2026-11-30）
 *
 * 仿照安装向导的 4 页风格与前沿卸载方案（保留用户数据、独立卸载入口）：
 *   欢迎 → 卸载设置(保留数据/清快捷方式) → 卸载进度 → 完成
 * 复用 orb-setup-core.c 的 orb_uninstall_ex，不重复造卸载轮子。
 *
 * 入口：系统「设置 → 应用 → 卸载」调 UninstallString（带 --uninstall 静默）；
 *       安装目录里的「卸载 ORB 控制台.exe」双击走本向导。
 * 命令行：
 *   orb-uninstall.exe                    正常卸载向导
 *   orb-uninstall.exe --probe            静默自检（不弹窗）
 *   orb-uninstall.exe --uninstall        静默卸载（保留数据默认开）
 *   orb-uninstall.exe --check-uninstall  回读注册表卸载项是否存在
 * 退出码：0 成功；1 失败。
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <objbase.h>
#include <stdio.h>
#include <wchar.h>
#include "orb-setup-core.h"

#pragma comment(lib, "comctl32.lib")

#define APP_TITLE      L"ORB 控制台 卸载向导"
#define WIZ_W          560
#define WIZ_H          420
#define HEADER_H       72
#define FOOTER_H       56
#define PAGE_X         24
#define PAGE_Y         (HEADER_H + 16)
#define PAGE_W         (WIZ_W - 48)
#define PAGE_H         (WIZ_H - HEADER_H - FOOTER_H - 32)

typedef enum {
    PG_WELCOME = 0, PG_SETUP, PG_PROGRESS, PG_FINISH, PG_COUNT
} Page;

static HWND g_hwnd = NULL;
static HWND g_pages[PG_COUNT];
static HWND g_btnPrev, g_btnNext, g_btnCancel;
static HWND g_headerTitle, g_headerSub, g_logo;
#define IDI_APP 100
static Page g_page = PG_WELCOME;
static int g_uninstalling = 0;
static int g_quiet = 0;

static OrbUninstallOpts g_opts = { 1, 1, 1 };  /* 默认：保留数据、清两类快捷方式 */

#define ID_PREV 1001
#define ID_NEXT 1002
#define ID_CANCEL 1003
#define ID_OPT_KEEP 1020
#define ID_OPT_DESKTOP 1021
#define ID_OPT_STARTMENU 1022
#define ID_PROGRESS 1030
#define ID_PROGRESS_LABEL 1031

static void set_font(HWND h, int size, int bold) {
    HFONT f = CreateFontW(-size, 0, 0, 0, bold ? FW_BOLD : FW_NORMAL, 0, 0, 0,
                          DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                          CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Microsoft YaHei UI");
    SendMessageW(h, WM_SETFONT, (WPARAM)f, TRUE);
}
static HWND mk_static(HWND parent, const WCHAR *text, int x, int y, int w, int ht, int big) {
    HWND hw = CreateWindowExW(0, L"STATIC", text,
                              WS_CHILD | WS_VISIBLE | SS_LEFT | (big ? SS_CENTER : 0),
                              x, y, w, ht, parent, NULL, NULL, NULL);
    set_font(hw, big ? 20 : 15, big);
    return hw;
}
static HWND mk_button(HWND parent, const WCHAR *text, int id, int x, int y, int w, int ht, DWORD style) {
    return CreateWindowExW(0, L"BUTTON", text, WS_CHILD | WS_VISIBLE | style,
                           x, y, w, ht, parent, (HMENU)(INT_PTR)id, NULL, NULL);
}

static HWND new_page(Page p) {
    HWND h = CreateWindowExW(0, L"STATIC", L"",
                             WS_CHILD | (p == PG_WELCOME ? WS_VISIBLE : 0),
                             PAGE_X, PAGE_Y, PAGE_W, PAGE_H, g_hwnd, NULL, NULL, NULL);
    g_pages[p] = h;
    return h;
}

static void build_welcome(void) {
    HWND p = new_page(PG_WELCOME);
    mk_static(p, L"卸载 ORB 控制台", 20, 16, PAGE_W - 40, 36, 1);
    mk_static(p,
        L"你即将从这台电脑卸载 ORB 控制台。\n\n"
        L"• 程序文件、快捷方式与安装登记会被清除。\n"
        L"• 记忆、配置与录制默认保留，是否删除由你在下一步决定。\n"
        L"• 勾选「删除个人数据」才会一并清除，操作不可撤销。\n\n"
        L"整个过程约需十几秒。点「下一步」继续。", 26, 62, PAGE_W - 52, 190, 0);
}

static void build_setup(void) {
    HWND p = new_page(PG_SETUP);
    mk_static(p, L"卸载选项", 20, 18, PAGE_W - 40, 32, 1);
    /* 数据保留是默认，删除是主动勾选的可选项（默认不勾）。 */
    g_opts.keep_user_data = 1;
    g_opts.remove_desktop = 1;
    g_opts.remove_startmenu = 1;
    HWND a = mk_button(p, L"删除我的个人数据（记忆 / 配置 / 录制）—— 勾选后不可撤销", ID_OPT_KEEP,
                       34, 78, PAGE_W - 68, 28, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    HWND b = mk_button(p, L"删除桌面快捷方式", ID_OPT_DESKTOP,
                       34, 118, PAGE_W - 68, 28, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    HWND c = mk_button(p, L"删除开始菜单快捷方式", ID_OPT_STARTMENU,
                       34, 158, PAGE_W - 68, 28, BS_CHECKBOX | BS_AUTOCHECKBOX | BS_LEFT);
    Button_SetCheck(a, BST_UNCHECKED);   /* 删除数据默认不勾 */
    Button_SetCheck(b, BST_CHECKED);
    Button_SetCheck(c, BST_CHECKED);
    set_font(a, 14, 0); set_font(b, 14, 0); set_font(c, 14, 0);
    mk_static(p,
        L"提示：个人数据默认保留，方便日后重装继续使用。\n"
        L"只有勾选第一项才会永久删除记忆与配置，此操作不可撤销。", 34, 208, PAGE_W - 68, 42, 0);
}

static void build_progress(void) {
    HWND p = new_page(PG_PROGRESS);
    mk_static(p, L"正在卸载", 20, 24, PAGE_W - 40, 32, 1);
    HWND label = CreateWindowExW(0, L"STATIC", L"准备中…", WS_CHILD | WS_VISIBLE | SS_LEFT,
                                 28, 92, PAGE_W - 56, 26, p, (HMENU)(INT_PTR)ID_PROGRESS_LABEL, NULL, NULL);
    (void)label;
}

static void build_finish(void) {
    HWND p = new_page(PG_FINISH);
    mk_static(p, L"卸载完成", 20, 40, PAGE_W - 40, 44, 1);
    mk_static(p,
        L"ORB 控制台已从这台电脑卸载。\n\n"
        L"若你选择了保留数据，记忆与配置仍在 %APPDATA%\\ORB 控制台，\n"
        L"日后重新安装即可继续使用。\n\n"
        L"感谢陪伴，期待再见。", 30, 110, PAGE_W - 60, 180, 0);
}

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

static void show_page(Page p) {
    for (int i = 0; i < PG_COUNT; ++i)
        if (g_pages[i]) ShowWindow(g_pages[i], i == p ? SW_SHOW : SW_HIDE);
    g_page = p;
    const WCHAR *titles[] = { L"欢迎", L"卸载选项", L"正在卸载", L"完成" };
    const WCHAR *subs[] = {
        L"卸载 ORB 控制台", L"选择数据保留与快捷方式",
        L"正在卸载，请稍候…", L"卸载已完成",
    };
    if (g_headerTitle) SetWindowTextW(g_headerTitle, titles[p]);
    if (g_headerSub) SetWindowTextW(g_headerSub, subs[p]);
    if (g_btnPrev) EnableWindow(g_btnPrev, p == PG_SETUP);
    if (g_btnNext) {
        if (p == PG_FINISH) SetWindowTextW(g_btnNext, L"关闭");
        else if (p == PG_PROGRESS) SetWindowTextW(g_btnNext, L"卸载中…");
        else SetWindowTextW(g_btnNext, L"下一步");
        EnableWindow(g_btnNext, p != PG_PROGRESS);
    }
    if (g_btnCancel) EnableWindow(g_btnCancel, !g_uninstalling && p != PG_PROGRESS && p != PG_FINISH);
}

static void read_opts(void) {
    /* 复选框是「删除数据」语义：勾上才删 → keep_user_data 取反。默认不勾即保留。 */
    g_opts.keep_user_data = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_KEEP)) != BST_CHECKED;
    g_opts.remove_desktop = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_DESKTOP)) == BST_CHECKED;
    g_opts.remove_startmenu = Button_GetCheck(GetDlgItem(g_pages[PG_SETUP], ID_OPT_STARTMENU)) == BST_CHECKED;
}

static void start_uninstall(void) {
    show_page(PG_PROGRESS);
    g_uninstalling = 1;
    HWND bar = CreateWindowExW(0, PROGRESS_CLASS, L"", WS_CHILD | WS_VISIBLE | PBS_SMOOTH,
                               28, 140, PAGE_W - 56, 26, g_pages[PG_PROGRESS],
                               (HMENU)(INT_PTR)ID_PROGRESS, NULL, NULL);
    SendMessageW(bar, PBM_SETRANGE32, 0, 100);
    int rc = orb_uninstall_ex(&g_opts, progress_cb);
    g_uninstalling = 0;
    if (rc != 0) {
        MessageBoxW(g_hwnd, L"卸载未能完成，请检查权限后重试。", APP_TITLE, MB_OK | MB_ICONERROR);
        show_page(PG_SETUP);
        return;
    }
    show_page(PG_FINISH);
}

static void on_next(void) {
    if (g_page == PG_SETUP) read_opts();
    switch (g_page) {
        case PG_WELCOME: show_page(PG_SETUP); break;
        case PG_SETUP: start_uninstall(); break;
        case PG_FINISH: PostQuitMessage(0); break;
        default: break;
    }
}

static LRESULT CALLBACK wnd_proc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
        case WM_COMMAND: {
            WORD id = LOWORD(wp);
            if (id == ID_NEXT) on_next();
            else if (id == ID_PREV && !g_uninstalling && g_page > PG_WELCOME && g_page < PG_PROGRESS)
                show_page((Page)(g_page - 1));
            else if (id == ID_CANCEL && !g_uninstalling)
                PostQuitMessage(0);
            return 0;
        }
        case WM_CLOSE:
            if (!g_uninstalling) PostQuitMessage(0);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        default:
            return DefWindowProcW(h, msg, wp, lp);
    }
}

static void build_logo(HINSTANCE inst) {
    HICON ico = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON, 48, 48, LR_DEFAULTCOLOR);
    if (!ico) ico = LoadIcon(NULL, IDI_APPLICATION);
    g_logo = CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ICON | SS_CENTERIMAGE,
                             PAGE_X, 10, 56, 56, g_hwnd, NULL, NULL, NULL);
    SendMessageW(g_logo, STM_SETICON, (WPARAM)ico, 0);
    if (g_headerTitle) SetWindowPos(g_headerTitle, NULL, PAGE_X + 66, 16, PAGE_W - 66, 28, SWP_NOZORDER | SWP_NOACTIVATE);
    if (g_headerSub) SetWindowPos(g_headerSub, NULL, PAGE_X + 66, 44, PAGE_W - 66, 22, SWP_NOZORDER | SWP_NOACTIVATE);
}

static int create_ui(HINSTANCE inst) {
    WNDCLASSEXW wc;
    ZeroMemory(&wc, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = inst;
    wc.hIcon = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON, 32, 32, LR_DEFAULTCOLOR);
    wc.hIconSm = wc.hIcon;
    wc.hCursor = LoadCursor(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = L"OrbUninstallWizard";
    if (!RegisterClassExW(&wc)) return 0;

    int sx = GetSystemMetrics(SM_CXSCREEN), sy = GetSystemMetrics(SM_CYSCREEN);
    DWORD ws = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_VISIBLE;
    DWORD ex = WS_EX_DLGMODALFRAME;
    RECT rc = { 0, 0, WIZ_W, WIZ_H };
    AdjustWindowRectEx(&rc, ws, FALSE, ex);
    int winW = rc.right - rc.left, winH = rc.bottom - rc.top;
    HWND h = CreateWindowExW(ex, L"OrbUninstallWizard", APP_TITLE, ws,
                             (sx - winW) / 2, (sy - winH) / 2, winW, winH,
                             NULL, NULL, inst, NULL);
    if (!h) return 0;
    g_hwnd = h;

    g_headerTitle = mk_static(h, L"欢迎", PAGE_X, 16, PAGE_W, 28, 1);
    g_headerSub = mk_static(h, L"卸载 ORB 控制台", PAGE_X, 44, PAGE_W, 22, 0);
    set_font(g_headerTitle, 24, 1);
    set_font(g_headerSub, 13, 0);
    build_logo(inst);
    CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
                    PAGE_X, HEADER_H - 4, PAGE_W, 2, h, NULL, NULL, NULL);

    build_welcome();
    build_setup();
    build_progress();
    build_finish();

    CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_ETCHEDHORZ,
                    PAGE_X, WIZ_H - FOOTER_H - 8, PAGE_W, 2, h, NULL, NULL, NULL);
    g_btnCancel = mk_button(h, L"退出", ID_CANCEL, WIZ_W - 24 - 78, WIZ_H - FOOTER_H, 78, 30, BS_PUSHBUTTON);
    g_btnNext = mk_button(h, L"下一步", ID_NEXT, WIZ_W - 24 - 78 - 14 - 78, WIZ_H - FOOTER_H, 78, 30, BS_DEFPUSHBUTTON);
    g_btnPrev = mk_button(h, L"上一步", ID_PREV, WIZ_W - 24 - 78 - 14 - 78 - 14 - 78, WIZ_H - FOOTER_H, 78, 30, BS_PUSHBUTTON);
    set_font(g_btnPrev, 14, 0); set_font(g_btnNext, 14, 0); set_font(g_btnCancel, 14, 0);

    show_page(PG_WELCOME);
    return 1;
}

int wmain(int argc, wchar_t **argv) {
    const wchar_t *test_dir = NULL, *test_data = NULL;
    int keep_data = -1;
    for (int i = 1; i < argc; ++i) {
        if (wcscmp(argv[i], L"--uninstall") == 0)
            return orb_uninstall_ex(&g_opts, NULL);
        /* 测试专用：--uninstall-to <dir> [--delete-data] 直接删指定目录，
           绝不读真实注册表、绝不碰真实用户数据，避免端到端测试误伤用户环境。 */
        if (wcscmp(argv[i], L"--uninstall-to") == 0 && i + 1 < argc)
            test_dir = argv[++i];
        else if (wcscmp(argv[i], L"--data-dir") == 0 && i + 1 < argc)
            test_data = argv[++i];
        else if (wcscmp(argv[i], L"--delete-data") == 0)
            keep_data = 0;
        if (wcscmp(argv[i], L"--check-uninstall") == 0) {
            HKEY key = NULL;
            if (RegOpenKeyExW(HKEY_CURRENT_USER, ORB_UNINST_KEY, 0, KEY_READ, &key) != ERROR_SUCCESS)
                return 1;
            WCHAR name[256] = L"";
            DWORD a = sizeof(name);
            RegQueryValueExW(key, L"DisplayName", NULL, NULL, (BYTE *)name, &a);
            RegCloseKey(key);
            return name[0] ? 0 : 2;
        }
        if (wcscmp(argv[i], L"--probe") == 0) g_quiet = 1;
    }
    if (test_dir && test_dir[0])
        return orb_uninstall_dir(test_dir, test_data, keep_data < 0 ? 1 : keep_data);
    if (g_quiet) return 0;   /* 独立 exe 无 payload，probe 仅表示「可运行」 */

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
    return 0;
}
