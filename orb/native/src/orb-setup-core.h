/* orb-setup-core.h —— ORB 安装器核心（解压 / 快捷方式 / 卸载），与 UI 解耦。
 * 纯 Win32，无第三方依赖。被 orb-setup.c 与 orb-setup-uninst.c 共用。 */
#ifndef ORB_SETUP_CORE_H
#define ORB_SETUP_CORE_H

#include <windows.h>

#define ORB_SETUP_MAGIC       "ORBSFX1"   /* 与便携版共用同一 trailer 格式 */
#define ORB_SETUP_MAGIC_LEN   7
#define ORB_SETUP_TRAILER     32
#define ORB_SETUP_PAYLOAD_MAX (1024ULL * 1024ULL * 1024ULL)
#define ORB_APP_EXE           L"ORB 控制台.exe"
#define ORB_APP_DIRNAME       L"ORBConsole"        /* %LOCALAPPDATA% 下的默认目录名 */
#define ORB_UNINST_KEY        L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ORBConsole"

/* 安装选项（向导最后一页收集） */
typedef struct {
    int desktop_shortcut;     /* 桌面快捷方式 */
    int startmenu_shortcut;   /* 开始菜单快捷方式 */
    int launch_after;         /* 装完立即打开 */
} OrbSetupOpts;

/* 从自身尾部倒扫 trailer，反推 payload 偏移/长度/CRC。
 * 返回 1 找到并校验通过；0 没有魔数；-1 有魔数但字段非法。 */
int orb_locate_trailer(HANDLE h, long long total,
                       long long *payload_off,
                       unsigned long long *payload_len,
                       unsigned long *want_crc);

/* 把自身 [off,off+len) 写到 zip 路径。成功返回 1。 */
int orb_dump_payload(const WCHAR *self, long long off, unsigned long long len, const WCHAR *zip);

/* 校验 zip 的 CRC32（want_crc 为 0 则跳过）。成功返回 1。 */
int orb_verify_zip(const WCHAR *zip, unsigned long want_crc);

/* 解压 zip 到 dest（优先 tar.exe，退 PowerShell）。成功返回 1。 */
int orb_extract(const WCHAR *zip, const WCHAR *dest);

/* 在 dir 下找唯一子目录（zip 的顶层目录）。找到返回 1。 */
int orb_first_subdir(const WCHAR *dir, WCHAR *out, size_t cap);

/* 安装：把 payload 解压到 dest，平移顶层子目录内容到 dest 根。
 * self = 安装器自身路径。返回 0 成功；非 0 为失败码。 */
int orb_install(const WCHAR *self, const WCHAR *dest, const OrbSetupOpts *opts,
                void (*progress)(int pct, const WCHAR *label));

/* 创建快捷方式。target_dir 是应用安装根目录。成功返回 1。 */
int orb_create_shortcut(const WCHAR *lnk_path, const WCHAR *target_dir, const WCHAR *desc);

/* 写卸载注册表项。成功返回 1。 */
int orb_write_uninstall(const WCHAR *install_dir, const WCHAR *version);

/* 卸载：删快捷方式 + 注册表 + 安装目录；保留自身 exe（在临时目录运行）。
 * 返回 0 成功。 */
int orb_uninstall(void);

/* 卸载选项（向导收集）：用户数据默认保留，快捷方式默认清除。 */
typedef struct {
    int keep_user_data;      /* 保留 %APPDATA%/ORB 控制台（记忆/配置/录制） */
    int remove_desktop;      /* 删桌面快捷方式 */
    int remove_startmenu;    /* 删开始菜单快捷方式 */
} OrbUninstallOpts;

/* 带选项的卸载：复用 orb_uninstall 的注册表/目录清理，按 opts 决定
 * 是否连用户数据一起删、是否清快捷方式。progress 可为 NULL。返回 0 成功。 */
int orb_uninstall_ex(const OrbUninstallOpts *opts,
                     void (*progress)(int pct, const WCHAR *label));

/* 测试专用：删指定安装目录 + 指定数据目录，不读注册表、不碰快捷方式。
   keep_data!=0 时忽略 data_dir。返回 0 成功。 */
int orb_uninstall_dir(const WCHAR *install_dir, const WCHAR *data_dir, int keep_data);

/* 启动已安装应用。成功返回 1。 */
int orb_launch(const WCHAR *install_dir);

#endif
