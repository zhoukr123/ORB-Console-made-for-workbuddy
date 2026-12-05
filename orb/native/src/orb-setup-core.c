/* orb-setup-core.c —— ORB 安装器核心实现（解压/快捷方式/卸载）
 * 与 orb-sfx.c 共享三段式布局 [桩][payload zip][32B trailer]，但目标不同：
 *   便携版解到 %TEMP% 再启动；安装版解到用户选定目录并固化。
 * 本文件不含任何 GUI，纯逻辑便于审查。 */
#include "orb-setup-core.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <shlobj.h>
#include <objbase.h>
#include <shobjidl.h>

/* ---------- CRC32 ---------- */
static unsigned long crc32_tab[256];
static int crc32_ready = 0;
static unsigned long crc32_of(const unsigned char *p, size_t n) {
    if (!crc32_ready) {
        for (unsigned long i = 0; i < 256; ++i) {
            unsigned long c = i;
            for (int k = 0; k < 8; ++k) c = (c & 1) ? (0xEDB88320UL ^ (c >> 1)) : (c >> 1);
            crc32_tab[i] = c;
        }
        crc32_ready = 1;
    }
    unsigned long c = 0xFFFFFFFFUL;
    for (size_t i = 0; i < n; ++i) c = crc32_tab[(c ^ p[i]) & 0xFF] ^ (c >> 8);
    return c ^ 0xFFFFFFFFUL;
}
static unsigned long long le64(const unsigned char *p) {
    unsigned long long v = 0;
    for (int i = 7; i >= 0; --i) v = (v << 8) | (unsigned long long)p[i];
    return v;
}
static unsigned long le32(const unsigned char *p) {
    return (unsigned long)p[0] | ((unsigned long)p[1] << 8) |
           ((unsigned long)p[2] << 16) | ((unsigned long)p[3] << 24);
}

/* 让签名脚本认得这是签名感知的桩（倒扫 trailer，签名块在尾部也能找到）。
   保持字面量存在，否则 /O2 可能优化掉。 */
static const char k_setup_sign_marker[] = "ORBSFXSIGN1";

static int read_at(HANDLE h, long long off, void *buf, DWORD n) {
    LARGE_INTEGER p;
    p.QuadPart = off;
    DWORD got = 0;
    if (!SetFilePointerEx(h, p, NULL, FILE_BEGIN)) return 0;
    return ReadFile(h, buf, n, &got, NULL) && got == n;
}

#define SCAN_WINDOW (256 * 1024)
int orb_locate_trailer(HANDLE h, long long total, long long *payload_off,
                       unsigned long long *payload_len, unsigned long *want_crc) {
    static const unsigned char PK_LOCAL[4] = { 0x50, 0x4B, 0x03, 0x04 };
    long long win = total < SCAN_WINDOW ? total : SCAN_WINDOW;
    if (win < ORB_SETUP_TRAILER) return 0;
    long long base = total - win;
    unsigned char *buf = (unsigned char *)malloc((size_t)win);
    if (!buf) return 0;
    if (!read_at(h, base, buf, (DWORD)win)) { free(buf); return 0; }
    int magic_seen = 0, ok = 0;
    for (long long i = win - ORB_SETUP_TRAILER; i >= 0; --i) {
        if (buf[i] != (unsigned char)ORB_SETUP_MAGIC[0]) continue;
        if (memcmp(buf + i, ORB_SETUP_MAGIC, ORB_SETUP_MAGIC_LEN) != 0) continue;
        magic_seen = 1;
        unsigned long long len = le64(buf + i + 8);
        long long off = base + i - (long long)len;
        if (len == 0 || len > ORB_SETUP_PAYLOAD_MAX || off < 16 || off > total) continue;
        unsigned char sig[4];
        if (!read_at(h, off, sig, 4)) continue;
        if (memcmp(sig, PK_LOCAL, 4) != 0) continue;
        *payload_off = off;
        *payload_len = len;
        *want_crc = le32(buf + i + 16);
        ok = 1;
        break;
    }
    free(buf);
    return ok ? 1 : (magic_seen ? -1 : 0);
}

int orb_dump_payload(const WCHAR *self, long long off, unsigned long long len, const WCHAR *zip) {
    HANDLE in = CreateFileW(self, GENERIC_READ, FILE_SHARE_READ, NULL,
                            OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (in == INVALID_HANDLE_VALUE) return 0;
    HANDLE out = CreateFileW(zip, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS,
                             FILE_ATTRIBUTE_TEMPORARY, NULL);
    if (out == INVALID_HANDLE_VALUE) { CloseHandle(in); return 0; }
    LARGE_INTEGER mv; mv.QuadPart = off;
    if (!SetFilePointerEx(in, mv, NULL, FILE_BEGIN)) goto fail;
    unsigned char buf[256 * 1024];
    unsigned long long left = len;
    while (left > 0) {
        DWORD want = (DWORD)(left > sizeof(buf) ? sizeof(buf) : left);
        DWORD got = 0;
        if (!ReadFile(in, buf, want, &got, NULL) || got == 0) goto fail;
        DWORD put = 0;
        if (!WriteFile(out, buf, got, &put, NULL) || put != got) goto fail;
        left -= got;
    }
    FlushFileBuffers(out);
    CloseHandle(out); CloseHandle(in);
    return 1;
fail:
    CloseHandle(out); CloseHandle(in);
    return 0;
}

int orb_verify_zip(const WCHAR *zip, unsigned long want_crc) {
    if (want_crc == 0) return 1;
    HANDLE h = CreateFileW(zip, GENERIC_READ, FILE_SHARE_READ, NULL,
                           OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    unsigned char buf[256 * 1024];
    unsigned long c = 0xFFFFFFFFUL;
    DWORD got;
    while (ReadFile(h, buf, sizeof(buf), &got, NULL) && got > 0) {
        for (DWORD i = 0; i < got; ++i) {
            if (!crc32_ready) { /* 触发初始化 */
                unsigned long dummy = crc32_of(buf, 0); (void)dummy;
            }
            c = crc32_tab[(c ^ buf[i]) & 0xFF] ^ (c >> 8);
        }
    }
    CloseHandle(h);
    return (c ^ 0xFFFFFFFFUL) == want_crc;
}

static int run_wait(const WCHAR *cmdline, DWORD *exit_code) {
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si)); ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    WCHAR *buf = _wcsdup(cmdline);
    if (!buf) return 0;
    BOOL ok = CreateProcessW(NULL, buf, NULL, NULL, FALSE,
                             CREATE_NO_WINDOW, NULL, NULL, &si, &pi);
    free(buf);
    if (!ok) return 0;
    WaitForSingleObject(pi.hProcess, INFINITE);
    if (exit_code) GetExitCodeProcess(pi.hProcess, exit_code);
    CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
    return 1;
}

static int extract_tar(const WCHAR *zip, const WCHAR *dest) {
    const WCHAR *TAR = L"C:\\Windows\\System32\\tar.exe";
    if (GetFileAttributesW(TAR) == INVALID_FILE_ATTRIBUTES) return 0;
    WCHAR cmd[4096];
    _snwprintf(cmd, 4096, L"\"%s\" -x -f \"%s\" -C \"%s\"", TAR, zip, dest);
    DWORD code = 1;
    return run_wait(cmd, &code) && code == 0;
}
static int extract_ps(const WCHAR *zip, const WCHAR *dest) {
    WCHAR cmd[4096];
    _snwprintf(cmd, 4096,
               L"powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "
               L"\"Expand-Archive -LiteralPath '%s' -DestinationPath '%s' -Force\"",
               zip, dest);
    DWORD code = 1;
    return run_wait(cmd, &code) && code == 0;
}
int orb_extract(const WCHAR *zip, const WCHAR *dest) {
    return extract_tar(zip, dest) || extract_ps(zip, dest);
}

int orb_first_subdir(const WCHAR *dir, WCHAR *out, size_t cap) {
    WCHAR pat[1024];
    _snwprintf(pat, 1024, L"%s\\*", dir);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE) return 0;
    int found = 0;
    do {
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
            wcscmp(fd.cFileName, L".") != 0 && wcscmp(fd.cFileName, L"..") != 0) {
            wcsncpy(out, fd.cFileName, cap - 1);
            out[cap - 1] = L'\0';
            found = 1;
            break;
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return found;
}

/* ---------- 目录复制（递归）：把 src\* 复制到 dst\ ---------- */
static int copy_tree(const WCHAR *src, const WCHAR *dst) {
    if (!CreateDirectoryW(dst, NULL)) {
        DWORD e = GetLastError();
        if (e != ERROR_ALREADY_EXISTS) return 0;
    }
    WCHAR pat[2048];
    _snwprintf(pat, 2048, L"%s\\*", src);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE) return 0;
    int ok = 1;
    do {
        if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
        WCHAR s[2048], d[2048];
        _snwprintf(s, 2048, L"%s\\%s", src, fd.cFileName);
        _snwprintf(d, 2048, L"%s\\%s", dst, fd.cFileName);
        if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
            if (!copy_tree(s, d)) { ok = 0; break; }
        } else {
            /* 覆盖安装：目标若已存在且带只读/隐藏属性，先清掉再拷，
               否则 CopyFileW 会因 ERROR_ACCESS_DENIED 判失败。 */
            DWORD da = GetFileAttributesW(d);
            if (da != INVALID_FILE_ATTRIBUTES && (da & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_HIDDEN)))
                SetFileAttributesW(d, da & ~(FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_HIDDEN));
            if (!CopyFileW(s, d, FALSE)) { ok = 0; break; }
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return ok;
}

/* ---------- 快捷方式（IShellLink + IPersistFile） ---------- */
int orb_create_shortcut(const WCHAR *lnk_path, const WCHAR *target_dir, const WCHAR *desc) {
    IShellLinkW *link = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER,
                                  &IID_IShellLinkW, (void **)&link);
    if (FAILED(hr)) return 0;
    WCHAR exe[MAX_PATH];
    _snwprintf(exe, MAX_PATH, L"%s\\%s", target_dir, ORB_APP_EXE);
    WCHAR args[MAX_PATH];
    _snwprintf(args, MAX_PATH, L"\"%s\\resources\\app\"", target_dir);
    WCHAR workdir[MAX_PATH];
    wcsncpy(workdir, target_dir, MAX_PATH - 1); workdir[MAX_PATH - 1] = L'\0';
    link->lpVtbl->SetPath(link, exe);
    link->lpVtbl->SetArguments(link, args);
    link->lpVtbl->SetWorkingDirectory(link, workdir);
    link->lpVtbl->SetDescription(link, desc ? desc : L"ORB 控制台");
    /* 图标用主 exe 自带图标 */
    link->lpVtbl->SetIconLocation(link, exe, 0);
    IPersistFile *pf = NULL;
    hr = link->lpVtbl->QueryInterface(link, &IID_IPersistFile, (void **)&pf);
    if (SUCCEEDED(hr)) {
        hr = pf->lpVtbl->Save(pf, lnk_path, TRUE);
        pf->lpVtbl->Release(pf);
    }
    link->lpVtbl->Release(link);
    return SUCCEEDED(hr);
}

/* ---------- 注册表卸载项 ---------- */
int orb_write_uninstall(const WCHAR *install_dir, const WCHAR *version) {
    HKEY key = NULL;
    LONG r = RegCreateKeyExW(HKEY_CURRENT_USER, ORB_UNINST_KEY, 0, NULL, 0,
                             KEY_SET_VALUE, NULL, &key, NULL);
    if (r != ERROR_SUCCESS) return 0;
    WCHAR exe[MAX_PATH], icon[MAX_PATH], uninst[MAX_PATH];
    _snwprintf(exe, MAX_PATH, L"%s\\%s", install_dir, ORB_APP_EXE);
    _snwprintf(icon, MAX_PATH, L"%s,0", exe);
    GetModuleFileNameW(NULL, uninst, MAX_PATH);
    /* 卸载入口优先指向安装目录里的「卸载 ORB 控制台.exe」（独立向导）；
       旧包没有该文件时回退到安装器自身 --uninstall，保持兼容。 */
    WCHAR uninst_exe[MAX_PATH];
    _snwprintf(uninst_exe, MAX_PATH, L"%s\\卸载 ORB 控制台.exe", install_dir);
    if (GetFileAttributesW(uninst_exe) == INVALID_FILE_ATTRIBUTES)
        wcsncpy(uninst_exe, uninst, MAX_PATH - 1), uninst_exe[MAX_PATH - 1] = L'\0';
    WCHAR quoted[MAX_PATH + 4];
    _snwprintf(quoted, MAX_PATH + 4, L"\"%s\" --uninstall", uninst_exe);

    const WCHAR *display = L"ORB 控制台";
    RegSetValueExW(key, L"DisplayName", 0, REG_SZ, (const BYTE *)display,
                   (DWORD)((wcslen(display) + 1) * sizeof(WCHAR)));
    RegSetValueExW(key, L"DisplayIcon", 0, REG_SZ, (const BYTE *)icon,
                   (DWORD)((wcslen(icon) + 1) * sizeof(WCHAR)));
    RegSetValueExW(key, L"UninstallString", 0, REG_SZ, (const BYTE *)quoted,
                   (DWORD)((wcslen(quoted) + 1) * sizeof(WCHAR)));
    RegSetValueExW(key, L"InstallLocation", 0, REG_SZ, (const BYTE *)install_dir,
                   (DWORD)((wcslen(install_dir) + 1) * sizeof(WCHAR)));
    RegSetValueExW(key, L"Publisher", 0, REG_SZ, (const BYTE *)L"ORB",
                   (DWORD)((wcslen(L"ORB") + 1) * sizeof(WCHAR)));
    if (version) {
        RegSetValueExW(key, L"DisplayVersion", 0, REG_SZ, (const BYTE *)version,
                       (DWORD)((wcslen(version) + 1) * sizeof(WCHAR)));
    }
    DWORD one = 1;
    RegSetValueExW(key, L"NoModify", 0, REG_DWORD, (const BYTE *)&one, sizeof(one));
    RegSetValueExW(key, L"NoRepair", 0, REG_DWORD, (const BYTE *)&one, sizeof(one));
    RegCloseKey(key);
    return 1;
}

/* ---------- 启动应用 ---------- */
int orb_launch(const WCHAR *install_dir) {
    WCHAR exe[MAX_PATH], args[MAX_PATH], cmd[2048];
    _snwprintf(exe, MAX_PATH, L"%s\\%s", install_dir, ORB_APP_EXE);
    _snwprintf(args, MAX_PATH, L"\"%s\\resources\\app\"", install_dir);
    _snwprintf(cmd, 2048, L"\"%s\" %s", exe, args);
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si)); ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    WCHAR *buf = _wcsdup(cmd);
    if (!buf) return 0;
    BOOL ok = CreateProcessW(NULL, buf, NULL, NULL, FALSE, 0, NULL, install_dir, &si, &pi);
    free(buf);
    if (!ok) return 0;
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    return 1;
}

/* ---------- 安装主流程 ---------- */
static void get_special(int csidl, WCHAR *out, size_t cap) {
    out[0] = L'\0';
    if (SUCCEEDED(SHGetFolderPathW(NULL, csidl, NULL, 0, out))) return;
    if (csidl == CSIDL_DESKTOPDIRECTORY) {
        WCHAR user[MAX_PATH];
        if (GetEnvironmentVariableW(L"USERPROFILE", user, MAX_PATH))
            _snwprintf(out, cap, L"%s\\Desktop", user);
    } else if (csidl == CSIDL_PROGRAMS) {
        WCHAR local[MAX_PATH];
        if (GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH))
            _snwprintf(out, cap, L"%s\\Programs", local);
    }
}

int orb_install(const WCHAR *self, const WCHAR *dest, const OrbSetupOpts *opts,
                void (*progress)(int pct, const WCHAR *label)) {
    #define STEP(pct, label) do { if (progress) progress((pct), (label)); } while (0)
    WCHAR tmpdir[MAX_PATH], zip[MAX_PATH], raw[MAX_PATH];
    if (!GetTempPathW(MAX_PATH, tmpdir)) return 2;
    _snwprintf(zip, MAX_PATH, L"%sorb-setup-%lu.zip", tmpdir, GetCurrentProcessId());
    _snwprintf(raw, MAX_PATH, L"%sorb-setup-raw-%lu", tmpdir, GetCurrentProcessId());

    HANDLE h = CreateFileW(self, GENERIC_READ, FILE_SHARE_READ, NULL,
                           OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (h == INVALID_HANDLE_VALUE) return 1;
    LARGE_INTEGER total;
    if (!GetFileSizeEx(h, &total)) { CloseHandle(h); return 1; }
    long long off = 0; unsigned long long len = 0; unsigned long crc = 0;
    int loc = orb_locate_trailer(h, total.QuadPart, &off, &len, &crc);
    CloseHandle(h);
    if (loc != 1) return 1;
    if (k_setup_sign_marker[0] == '\0') return 1;   /* 保签名标记 */

    STEP(5, L"正在读取安装包…");
    if (!orb_dump_payload(self, off, len, zip)) return 2;
    STEP(20, L"正在校验安装包…");
    if (!orb_verify_zip(zip, crc)) { DeleteFileW(zip); return 3; }

    STEP(30, L"正在解压…");
    CreateDirectoryW(raw, NULL);
    if (!orb_extract(zip, raw)) { DeleteFileW(zip); return 4; }
    DeleteFileW(zip);

    WCHAR sub[MAX_PATH] = L"";
    if (!orb_first_subdir(raw, sub, MAX_PATH)) return 5;
    WCHAR src[MAX_PATH];
    _snwprintf(src, MAX_PATH, L"%s\\%s", raw, sub);
    WCHAR probe[MAX_PATH];
    _snwprintf(probe, MAX_PATH, L"%s\\%s", src, ORB_APP_EXE);
    if (GetFileAttributesW(probe) == INVALID_FILE_ATTRIBUTES) return 6;

    STEP(60, L"正在安装文件…");
    if (!CreateDirectoryW(dest, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) return 7;
    if (!copy_tree(src, dest)) return 7;
    STEP(80, L"正在创建快捷方式…");

    CoInitialize(NULL);
    if (opts && opts->desktop_shortcut) {
        WCHAR desk[MAX_PATH]; get_special(CSIDL_DESKTOPDIRECTORY, desk, MAX_PATH);
        WCHAR lnk[MAX_PATH];
        _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台.lnk", desk);
        orb_create_shortcut(lnk, dest, L"ORB 控制台");
    }
    if (opts && opts->startmenu_shortcut) {
        WCHAR progs[MAX_PATH]; get_special(CSIDL_PROGRAMS, progs, MAX_PATH);
        WCHAR folder[MAX_PATH], lnk[MAX_PATH];
        _snwprintf(folder, MAX_PATH, L"%s\\ORB 控制台", progs);
        CreateDirectoryW(folder, NULL);
        _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台.lnk", folder);
        orb_create_shortcut(lnk, dest, L"ORB 控制台");
    }
    STEP(90, L"正在注册卸载信息…");
    orb_write_uninstall(dest, L"1.5.0");
    CoUninitialize();

    /* 清理临时解压目录 */
    SHFILEOPSTRUCTW op;
    ZeroMemory(&op, sizeof(op));
    op.wFunc = FO_DELETE;
    WCHAR rawnull[MAX_PATH + 2];
    wcsncpy(rawnull, raw, MAX_PATH); rawnull[MAX_PATH] = L'\0'; rawnull[MAX_PATH + 1] = L'\0';
    op.pFrom = rawnull;
    op.fFlags = FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI;
    SHFileOperationW(&op);

    STEP(100, L"安装完成");
    if (opts && opts->launch_after) orb_launch(dest);
    #undef STEP
    return 0;
}

/* ---------- 卸载 ---------- */
/* 延迟删除目录：写一个临时 cmd，等当前进程退出后再 rmdir，避免删掉正在运行的自身。
   dir 可以是多个目录（用 | 分隔）—— 卸载向导要同时清安装目录与(可选)用户数据目录。 */
static int schedule_delete_dirs(const WCHAR *dirs_piped) {
    WCHAR tmp[MAX_PATH], cmd[MAX_PATH];
    GetTempPathW(MAX_PATH, tmp);
    _snwprintf(cmd, MAX_PATH, L"%sorb-uninst-%lu.cmd", tmp, GetCurrentProcessId());
    HANDLE f = CreateFileW(cmd, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS,
                           FILE_ATTRIBUTE_TEMPORARY, NULL);
    if (f == INVALID_HANDLE_VALUE) return 0;
    char ascii[8192];
    int n = WideCharToMultiByte(CP_UTF8, 0, dirs_piped, -1, ascii, sizeof(ascii) - 1, NULL, NULL);
    int ok = 0;
    if (n > 0) {
        ascii[n] = '\0';
        char body[16384];
        /* 把 | 分隔的多目录展开成多行 rmdir；chcp 65001 配合 UTF-8 路径。 */
        char line[8192];
        char *p = ascii, *q;
        body[0] = '\0';
        strcat_s(body, sizeof(body), "@echo off\r\nchcp 65001 >nul\r\nping -n 2 127.0.0.1 >nul\r\n");
        while ((q = strchr(p, '|')) != NULL) {
            *q = '\0';
            _snprintf(line, sizeof(line), "rmdir /s /q \"%s\"\r\n", p);
            strcat_s(body, sizeof(body), line);
            p = q + 1;
        }
        _snprintf(line, sizeof(line), "rmdir /s /q \"%s\"\r\n", p);
        strcat_s(body, sizeof(body), line);
        strcat_s(body, sizeof(body), "del \"%%~f0\"\r\n");
        DWORD written = 0;
        ok = (int)WriteFile(f, body, (DWORD)strlen(body), &written, NULL);
    }
    CloseHandle(f);
    if (!ok) return 0;
    WCHAR ccmd[2048];
    _snwprintf(ccmd, 2048, L"cmd.exe /c start \"\" \"%s\"", cmd);
    WCHAR *buf = _wcsdup(ccmd);
    if (!buf) return 0;
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si)); ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    BOOL started = CreateProcessW(NULL, buf, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                                  NULL, NULL, &si, &pi);
    if (started) { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
    free(buf);
    return started ? 1 : 0;
}

static int delete_tree(const WCHAR *dir) {
    WCHAR pat[2048];
    _snwprintf(pat, 2048, L"%s\\*", dir);
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE) return 0;
    int ok = 1;
    do {
        if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
        WCHAR p[2048];
        _snwprintf(p, 2048, L"%s\\%s", dir, fd.cFileName);
        if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
            if (!delete_tree(p)) { ok = 0; break; }
            RemoveDirectoryW(p);
        } else {
            if (!DeleteFileW(p)) { ok = 0; break; }
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return ok;
}

int orb_uninstall(void) {
    HKEY key = NULL;
    WCHAR dir[MAX_PATH] = L"";
    DWORD sz = sizeof(dir);
    if (RegOpenKeyExW(HKEY_CURRENT_USER, ORB_UNINST_KEY, 0, KEY_READ, &key) == ERROR_SUCCESS) {
        RegQueryValueExW(key, L"InstallLocation", NULL, NULL, (BYTE *)dir, &sz);
        RegCloseKey(key);
    }
    RegDeleteTreeW(HKEY_CURRENT_USER, ORB_UNINST_KEY);

    CoInitialize(NULL);
    WCHAR desk[MAX_PATH], progs[MAX_PATH], lnk[MAX_PATH];
    get_special(CSIDL_DESKTOPDIRECTORY, desk, MAX_PATH);
    get_special(CSIDL_PROGRAMS, progs, MAX_PATH);
    _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台.lnk", desk);
    DeleteFileW(lnk);
    _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台\\ORB 控制台.lnk", progs);
    DeleteFileW(lnk);
    _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台", progs);
    RemoveDirectoryW(lnk);
    CoUninitialize();

    if (dir[0] && GetFileAttributesW(dir) != INVALID_FILE_ATTRIBUTES)
        schedule_delete_dirs(dir);
    return 0;
}

/* 测试专用：只删给定目录，不读注册表、不碰快捷方式/真实用户数据。 */
int orb_uninstall_dir(const WCHAR *install_dir, const WCHAR *data_dir, int keep_data) {
    WCHAR dirs[MAX_PATH * 2] = L"";
    if (install_dir && install_dir[0] && GetFileAttributesW(install_dir) != INVALID_FILE_ATTRIBUTES)
        wcsncpy(dirs, install_dir, MAX_PATH - 1);
    if (!keep_data && data_dir && data_dir[0] && GetFileAttributesW(data_dir) != INVALID_FILE_ATTRIBUTES) {
        size_t n = wcslen(dirs);
        if (n) { dirs[n] = L'|'; dirs[n + 1] = L'\0'; }
        wcsncat(dirs, data_dir, MAX_PATH * 2 - wcslen(dirs) - 1);
    }
    if (dirs[0]) schedule_delete_dirs(dirs);
    return 0;
}

/* 带选项的卸载（向导调用）：注册表 + 安装目录必清；快捷方式/用户数据按选项。 */
int orb_uninstall_ex(const OrbUninstallOpts *opts,
                     void (*progress)(int pct, const WCHAR *label)) {
    #define STEP(pct, label) do { if (progress) progress((pct), (label)); } while (0)
    STEP(5, L"正在读取安装信息…");
    HKEY key = NULL;
    WCHAR dir[MAX_PATH] = L"";
    DWORD sz = sizeof(dir);
    if (RegOpenKeyExW(HKEY_CURRENT_USER, ORB_UNINST_KEY, 0, KEY_READ, &key) == ERROR_SUCCESS) {
        RegQueryValueExW(key, L"InstallLocation", NULL, NULL, (BYTE *)dir, &sz);
        RegCloseKey(key);
    }
    STEP(20, L"正在移除安装登记…");
    RegDeleteTreeW(HKEY_CURRENT_USER, ORB_UNINST_KEY);

    STEP(40, L"正在清理快捷方式…");
    if (!opts || opts->remove_desktop) {
        WCHAR desk[MAX_PATH]; get_special(CSIDL_DESKTOPDIRECTORY, desk, MAX_PATH);
        WCHAR lnk[MAX_PATH];
        _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台.lnk", desk);
        DeleteFileW(lnk);
    }
    if (!opts || opts->remove_startmenu) {
        WCHAR progs[MAX_PATH]; get_special(CSIDL_PROGRAMS, progs, MAX_PATH);
        WCHAR lnk[MAX_PATH], folder[MAX_PATH];
        _snwprintf(folder, MAX_PATH, L"%s\\ORB 控制台", progs);
        _snwprintf(lnk, MAX_PATH, L"%s\\ORB 控制台.lnk", folder);
        DeleteFileW(lnk);
        RemoveDirectoryW(folder);
    }

    /* 收集要延迟删除的目录（安装目录必删；用户数据默认保留）。 */
    WCHAR dirs[MAX_PATH * 2] = L"";
    if (dir[0] && GetFileAttributesW(dir) != INVALID_FILE_ATTRIBUTES)
        wcsncpy(dirs, dir, MAX_PATH - 1);
    if (opts && !opts->keep_user_data) {
        WCHAR appdata[MAX_PATH];
        if (GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH)) {
            WCHAR ud[MAX_PATH];
            _snwprintf(ud, MAX_PATH, L"%s\\ORB 控制台", appdata);
            if (ud[0] && GetFileAttributesW(ud) != INVALID_FILE_ATTRIBUTES) {
                size_t n = wcslen(dirs);
                if (n) { dirs[n] = L'|'; dirs[n + 1] = L'\0'; }
                wcsncat(dirs, ud, MAX_PATH * 2 - wcslen(dirs) - 1);
            }
        }
    }
    STEP(70, L"正在移除程序文件…");
    if (dirs[0]) schedule_delete_dirs(dirs);

    STEP(100, L"卸载完成");
    #undef STEP
    return 0;
}
