/* 取词：必须真的能「划取范围」，而且能反复划（2026-11-15）
 *
 * 事故现场：用户 2026-11-12 提过「第一次划定范围后要能调整」，微调台 / 行点选 / 重框
 * 全都做了（见 pickRefine.test.mjs），但用起来仍然「取词只有一下，没有第二次划取范围」。
 *
 * 根因不在确认台，在**入口**：panel.html 的 runOcrInner() 一进来就先跑 UIA 点取词，
 * 命中就 return。而光标停在任何有字的地方（面板自己也算）UIA 都读得出一个词 ——
 * 于是框选覆盖层永远弹不出来，后面那三层收敛一次都用不上。
 * 另有一个竞态：pickRect() 先 show 再 awaitPick("rect")，中间那段窗口期里
 * `pick-done` 会因为 pickResolve 还是 null 被整条丢掉，表现为「第一框没反应，第二框才行」。
 *
 * 这个文件锁死四件事，防止任何一条被"简化"回去：
 *   P1 面板入口不再抢答：先弹覆盖层，uiaPick 只能出现在「单击」分支里
 *   P2 覆盖层把「按一下」和「拖一块」分成两个意图，单击不再当取消
 *   P3 主进程认得 point，并且把它原样交回上层（不继续走截图 OCR）
 *   P4 pickRect 先挂等待再显示，竞态窗口关掉
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const panel = fs.readFileSync(path.join(ROOT, "desktop", "panel.html"), "utf8");
const pick = fs.readFileSync(path.join(ROOT, "desktop", "pick.html"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "desktop", "main.js"), "utf8");

/** 取 runOcrInner 的函数体（到 "let via =" 为止，那一行之后的代码与入口无关）。 */
function runOcrBody() {
  const a = panel.indexOf("async function runOcrInner()");
  assert.ok(a > 0, "找不到 runOcrInner，测试要跟着改");
  const b = panel.indexOf("let via =", a);
  assert.ok(b > a, "找不到 runOcrInner 的结尾标记");
  return panel.slice(a, b);
}

test("P1 面板取词先弹覆盖层：uiaPick 不许再抢在 ocrPick 前面", () => {
  const body = runOcrBody();
  const iOcr = body.indexOf("window.orb.ocrPick()");
  const iUia = body.indexOf("window.orb.uiaPick");
  assert.ok(iOcr > 0, "面板取词必须调用 ocrPick（覆盖层 + 框选）");
  assert.ok(iUia > 0, "单击点词仍然要能走 UIA，不能整条删掉");
  assert.ok(
    iUia > iOcr,
    "uiaPick 出现在 ocrPick 之前 = 又变回抢答，框选永远弹不出来（本次事故原样复现）",
  );
  /* 抢答的典型形状：调完 uiaPick 立刻 return。留在 ocrPick 之前就是死路。
     ⚠️ 只找真调用（window.orb.uiaPick / await ...uiaPick()），不找注释里的字样 ——
     上面那段解释性注释本身就写着 uiaPick，按裸词匹配会自己撞自己。 */
  const before = body.slice(0, iOcr);
  assert.ok(
    !/window\.orb\.uiaPick\s*\??\.?\s*\(/.test(before.replace(/\/\*[\s\S]*?\*\//g, "")),
    "ocrPick 之前不允许出现任何 uiaPick 调用，否则光标下有字时永远进不了框选",
  );
});

test("P1b 面板取词仍然保留点词能力：point 分支调 uiaPick 并写剪贴板", () => {
  const body = runOcrBody();
  assert.match(body, /if \(p && p\.point\)/, "要认主进程回的 point");
  assert.match(body, /writeClipboard\(got\)/, "点词命中后要写剪贴板");
});

test("P2 覆盖层：单击（<8px）= 点词，不是取消；拖拽 = 框选", () => {
  assert.match(pick, /if \(w < 8 \|\| h < 8\) \{ finish\(\{ kind: 'point' \}\); return; \}/,
    "太小的框要当「单击取词」，不能当取消 —— 否则点词这条路被堵死");
  assert.match(pick, /pickDone\(\{ kind: 'rect', rect: lastRect \}\)/, "拖拽仍然走框选");
  /* Esc / 右键仍然是取消，三种语义不能互相吞掉 */
  assert.match(pick, /if \(e\.key === 'Escape'\)[\s\S]{0,200}finish\(\{ kind: 'cancel' \}\)/);
});

test("P3 主进程认得 point，并原样交回上层、不再走截图 OCR", () => {
  assert.match(main, /if \(kind === "point"\) \{/, "pick-done 要单独处理 point");
  assert.match(main, /r\(\{ point: true \}\)/, "point 要回给上层，由面板去走 UIA");
  assert.match(main, /if \(rect && rect\.point\) \{[^}]*return \{ ok: true, point: true \}; \}/,
    "ocr-pick 拿到 point 要立刻返回，不能继续抓图 OCR");
});

test("P4 pickRect 先挂等待、再显示窗口（关掉丢框的竞态）", () => {
  const a = main.indexOf("function pickRect(disp)");
  assert.ok(a > 0, "找不到 pickRect");
  const body = main.slice(a, main.indexOf("\n}", main.indexOf("return p;", a)));
  const iAwait = body.indexOf('awaitPick("rect")');
  const iShow = body.indexOf("win.show()");
  assert.ok(iAwait > 0 && iShow > 0, "pickRect 里应该有 awaitPick 与 show");
  assert.ok(
    iAwait < iShow,
    "必须先 awaitPick 再 show：反过来的窗口期里 pick-done 会因 pickResolve=null 被丢掉，"
    + "表现就是「第一框没反应、第二框才行」",
  );
});

/* 2026-11-15 字符级涂抹选择：下面两条锁死「不回退」这件事。
   原来确认台只有三态，confirm 里 mousedown 被 `phase !== 'rect'` 一口挡掉，
   用户想改范围只能点「重框」→ toRect() 把底图和选中全清空。 */
test("P6 select 态放行鼠标手势：拖框不再被 rect 单态守卫吞掉", () => {
  assert.match(pick, /phase = 'select'/, "要有独立的字符层挑选态");
  assert.match(pick, /if \(phase !== 'select'\) return;/, "select 态要有自己的手势分支");
  assert.match(pick, /appendDrag = \{ x0: e\.clientX/, "空白处拖框要走进追加分支");
  assert.match(pick, /window\.orb\.pickAppend\(r\)/, "追加要真的发 IPC，不是本地画个框就算");
  assert.match(pick, /function onAppendResult\(p\)/, "要接追加区域的 OCR 回包");
});

test("P7 「重框」不再清空：again 改成全选/全不选，不调 pickRedo / toRect", () => {
  const a = pick.indexOf("getElementById('again').addEventListener");
  assert.ok(a > 0, "找不到 again 按钮的处理器");
  const body = pick.slice(a, a + 900);
  /* ⚠️ 只查真代码：上面那段解释性注释本身就写着 pickRedo / toRect，
     按裸词匹配会自己撞自己（P1 已经踩过一次）。 */
  const code = body.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /pickRedo/, "again 再调 pickRedo 就是又退回框选态");
  assert.doesNotMatch(code, /toRect\(\)/, "again 再调 toRect 会把底图/范围/选中全清空");
  assert.match(code, /var target = !allOn/, "改成全选 / 全不选切换，状态留在原地");
});

test("P5 两段内联脚本仍能编译（改动没引入语法错误）", () => {
  for (const [name, html] of [["pick.html", pick]]) {
    const m = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
    assert.ok(m.length > 0, name + " 里没有内联脚本");
    for (const block of m) {
      const code = block.replace(/^<script>/, "").replace(/<\/script>$/, "");
      assert.doesNotThrow(() => new vm.Script(code), name + " 的内联脚本编译失败");
    }
  }
});
