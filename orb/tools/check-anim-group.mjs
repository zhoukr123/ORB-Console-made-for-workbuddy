#!/usr/bin/env node
/* 桌面动画组切换链路静态校验：主进程状态/IPC/服务放行 + preload 暴露 + 面板按钮，
 * 三处必须闭环。配合 pet-sprite-smoke 的动态验证一起用。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DESK = path.resolve(DIR, '../desktop');
const read = (f) => fs.readFileSync(path.join(DESK, f), 'utf8');
const main = read('main.js'), preload = read('preload.js'), panel = read('panel.html'), pet = read('pet.html');
const companion = read('companionMode.js');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.error('FAIL  ' + msg); } };

/* 主进程 */
ok(/animGroup:\s*"q"/.test(main), '默认动画组 = Q 版');
ok(/\["q", "sprite", "pack"\]\.includes\(state\.animGroup\)/.test(main), '三态枚举收敛（q/sprite/pack）');
ok(/safeHandle\("anim-group"/.test(main), '读取 IPC 已注册');
ok(/safeHandle\("anim-group-set"/.test(main), '切换 IPC 已注册');
/* safeHandle 会把 IPC 的 event 作为第一个实参传给 handler（见 safeHandle 定义）。
   2026-12-01 回归：handler 写成 async (which, packId) 少了 _e 占位符，
   which 实际收到 event 对象 → 白名单失配 → 永远兜底成 q，点精灵表毫无反应。
   这条断言钉死参数签名，防止再次踩坑。 */
ok(/safeHandle\("anim-group-set",\s*async \(_e, which, packId\)/.test(main), '切换 handler 保留 _e 占位符（否则 which 收到 event，永远切不成）');
ok(/const group = \["q", "sprite", "pack"\]\.includes\(which\) \? which : "q"/.test(main), '切换白名单收窄为三态');
ok(/saveState\(\{ animGroup: group \}\)/.test(main), '切换落盘');
ok(/group === "pack" && packId[\s\S]{0,240}charStore\.activate\(want\)/.test(main), 'pack 组原子激活指定角色包');
ok(/closePetAsync\(\)/.test(main), '切换用 closePetAsync 等旧窗销毁（消除偶发不生效）');
ok(/const id = state\.animGroup === "q" \? builtinPackId : charStore\.activeId\(\)/.test(main), 'q 组强制内置包，与 activeId 解耦');
ok(/const group = \(want === builtinPackId\) \? null : "pack"/.test(main), '角色包激活不强行改组（内置→保留当前组，外部→pack）');
ok(/SPRITE_PACK_ID\s*=\s*"orb-sprite"/.test(main), '精灵表包 ID 已定义');
ok(/packDirOf[\s\S]{0,200}id === SPRITE_PACK_ID/.test(main), '同源服务放行精灵表资源');
ok(/if \(state\.animGroup === "sprite"\)[\s\S]{0,500}renderer: "sprite"/.test(main), 'petConfig 按组分流');
ok(/stageH: Math\.round\(wa\.width \/ 3\)/.test(main), '舞台高度 = 屏宽 1/3');
ok(/animGroup: \["q", "sprite", "pack"\]\.includes\(state\.animGroup\)/.test(main), 'get-state 下发三态');
/* 内置动画组（q/sprite）一律 pet.html，只有 pack 组才按角色包选页面。
   否则 VRM 包激活时点 Q 版仍加载 pet_vrm*.html，看起来就是切换没生效。 */
ok(/if \(state\.animGroup === "sprite" \|\| state\.animGroup === "q"\) \{\s*petPage = "pet\.html";\s*\}/.test(main), 'q/sprite 组强制加载 pet.html');
ok(/let petPage;[\s\S]{0,900}const petMode = petRendererMode\(\)/.test(main), 'q 组才按角色包选页面');
ok(/\[anim-group\] 桌宠页面路由/.test(main), '页面路由有日志可查');

/* preload */
ok(/animGroup:\s*\(.*ipcRenderer\.invoke\("anim-group"\)/.test(preload), 'preload 暴露 animGroup');
ok(/animGroupSet: \(which, packId\) => ipcRenderer\.invoke\("anim-group-set", String\(which \|\| ""\), packId/.test(preload), 'preload 暴露带包 id 的切换');

/* 面板 */
ok(/id="animQ"/.test(panel) && /id="animSprite"/.test(panel) && /id="animPack"/.test(panel), '三选一：三个按钮（角色包按钮在精灵表右侧）');
ok(!/id="animPackPick"/.test(panel), '角色包由下方模块预选，按钮形态无下拉');
ok(/桌面动画组/.test(panel), '分区标题存在');
ok(!/id="animGroupMsg"/.test(panel), '已删「当前：Q 版动画」状态文字');
ok(!/id="charPet"/.test(panel), '已删角色包区独立的「桌面显示」按钮');
ok(/window\.orb\.animGroup\(\)/.test(panel), '面板读取当前组');
ok(/window\.orb\.animGroupSet\(which\)/.test(panel), '面板调用切换（pack 用预选 activeId）');
ok(/setAnimGroup\('q'\)/.test(panel) && /setAnimGroup\('sprite'\)/.test(panel) && /setAnimGroup\('pack'\)/.test(panel), '三态都绑定了切换（pack 用预选的 activeId）');
ok(/animPackBtn\?\.classList\.toggle\('sel', g === 'pack'\)/.test(panel), '角色包按钮选中态也高亮（q/sprite/pack 互斥）');
ok(/applyAnimGroup\(r\.group\)/.test(panel), '切换后按主进程真源回写高光');
/* 面板运行时会按 slothead 重排设置块；不登记规则就会被丢进「其他设置」并随伙伴态隐藏。 */
ok(/'图标动图',\s*'桌面动画组'/.test(companion), '动画组运行时排在图标动图下方');
ok(/\['桌面动画组',\s*'both'\]/.test(companion), '动画组两种形态都可见');

/* 桌宠页 */
ok(/cfg\.renderer === 'sprite'/.test(pet), '桌宠按 renderer 分流到 sprite');
ok(/loadSpritePack\(cfg\)/.test(pet), '精灵表加载入口存在');
ok(/spritePixelHit/.test(pet), '并集掩膜轮廓命中存在');
/* 播放策略对齐 Q 版（2026-12-03）：精灵帧按帧表原速播、完整不截断，
   在动作时长内整周期循环，到点立即回静态（不用 Q 版更短的 durations 截帧）。 */
ok(/const frameMs = \(f\) => Math\.max\(16, f\.ms \|\| 67\)/.test(pet), '每帧用帧表原速 ms（不按 Q 版时长压缩）');
ok(/const totalMs = act\.frames\.reduce\(\(s, f\) => s \+ frameMs\(f\), 0\)/.test(pet), '动作总时长 = 帧表全帧累加（不截断）');
ok(/const hold = \(holdMs === 0\) \? 0 : \(holdMs > 0 \? holdMs : totalMs\)/.test(pet), '默认 hold 用精灵表自身时长，非 Q 版 durations');
ok(/const loops = hold > 0 \? Math\.max\(1, Math\.ceil\(hold \/ totalMs\)\) : 1/.test(pet), '循环按整周期计（不在半截帧收尾）');
ok(!/Math\.max\(120, holdMs \|\| 200\)/.test(pet), '已去掉播完固定 200ms 尾巴（对齐 Q 版到点回静态）');
ok(/setTimeout\(step, frameMs\(act\.frames\[spriteIdx\]\)\)/.test(pet), '按帧表 ms 逐帧推进（循环版）');
/* 重影 + 加载失败双修：cell 间加 4px 透明 gutter 吸收有损压缩的邻格渗色，
   避免改 lossless（图集从 21MB 涨到 85MB，加载经常失败）。两条都必须锁住。 */
ok(/spriteDrawCell\(sheet, f\.col \* stepW \+ g, f\.row \* stepH \+ g, cw, ch/.test(pet), '渲染按 gutter 跳过隔离带取帧（无重影）');
const genSrc = fs.readFileSync(path.join(DESK, '..', 'tools', 'webp-to-atlas.mjs'), 'utf8');
ok(/const GUTTER = 4/.test(genSrc) && /webp\(\{ quality: 90/.test(genSrc), '图集有损 + 4px gutter（体积可加载、无渗色）');
ok(!/lossless: true/.test(genSrc), '不用 lossless（避免 85MB 加载失败）');
/* 触发机制：精灵表与 Q 版共用 paramFeedback，语义别名 / 部位动作 / 空闲兜底要齐。 */
ok(pet.includes('const SPRITE_ALIAS = {'), '精灵表语义动作别名存在');
ok(pet.includes('spritePlay(o.name || kind)'), '部位与连戳配置的动作优先');
ok(pet.includes('animMode || spriteMode) return'), '自主即兴对精灵表关闭（同 Q 版）');
ok(pet.includes('spriteFeedback: (kind, opts) => paramFeedback'), '真实触发链路有探针');
/* 鼠标租约：主进程 1.5s 过期，页面命中态必须 500ms 续租，否则光标停在角色上不动
   也会被判成穿透，点击/拖动/右键全部落到桌面 —— 现场反馈的「交互没生效」。 */
ok(/PET_LEASE_KEEPALIVE_MS = 500/.test(pet), '命中态租约心跳周期短于主进程 1.5s 过期');
ok(/if \(hit === lastHit && \(!hit \|\| now - lastInteractiveAt < PET_LEASE_KEEPALIVE_MS\)\) return;/.test(pet), '只有命中态续租，离开态仍只报一次');
/* 开启首演 + 动效开关两档同源（2026-12-01 用户反馈）。 */
ok(/function playBootGreet\(\)/.test(pet), 'anim/sprite 共用开启首演实现');
ok((pet.match(/playBootGreet\(\);/g) || []).length === 2, '两档加载完成都触发首演');
ok(/thisWin\.webContents\.once\("did-finish-load"[\s\S]{0,200}send\("motion", motionOn\)/.test(main), '桌宠窗补推动效开关（关了动效再开桌宠仍生效）');
/* 交互三档通用（2026-11-30）：拖动走 pointerdown + pointHitsAvatar（sprite 已接入
   轮廓命中）；右键角色弹控制台图标同款菜单（petContext），左键单击开面板。 */
ok(/body\.addEventListener\('contextmenu'[\s\S]{0,300}petContext\(\{ x: e\.clientX, y: e\.clientY \}\)/.test(pet), '右键角色调出控制台同款菜单');
ok(/body\.addEventListener\('click'[\s\S]{0,1700}openPanel\(\)/.test(pet), '左键单击开面板（保留）');
ok(/if \(spriteMode\) return spritePixelHit/.test(pet), '拖动/右键的轮廓命中在 sprite 档生效');
/* 托盘左键 = 总是调出控制台主页面（不 toggle 关掉）。 */
ok(/tray\.on\("click", \(\) => openPanel\(\)\)/.test(main), '托盘左键调出主页面（非开合切换）');
ok(main.includes('idle: "atlas/idle.png"'), '主进程下发对齐后的基态图');

console.log(`ANIM_GROUP_CHECK ${fail === 0 ? 'OK' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
