/* 2026-11-19 回归锁：伙伴态附件块必须区分「本地文件」与「网页链接」。
 *
 * 用户截图实测：贴一个 B 站视频链接给伙伴，收到
 *   「BV1t7DFBzE6z?vd_source=…（文件读不到（可能已被删除或无权限））」
 * 根因：desktop/companionMode.js 的 companionAttachBlock() 不认 f.link，
 *       对 URL 也调 probe(path) 读盘 → fsp.stat("https://…") 必然失败。
 * 助理态 panel.html 的 attachBlockText() 早就正确分了 link/local，这里是漏的。
 *
 * 测试方式：静态源码断言（接线锁）。这两个函数是渲染层脚本内的闭包函数，
 * 依赖 attachRead / ATTACH_IMG 等一堆渲染上下文，不值得为一条分支搭 jsdom。
 * 真正的行为由 attach-probe.test.mjs 的 URL 防护测试覆盖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

/* 截取 companionAttachBlock 函数体到下一个函数声明，避免匹配到别处的 f.link。 */
const START = 'async function companionAttachBlock(files, probeFn, visionFn, webReadFn) {';
const from = src.indexOf(START);
assert.ok(from > 0, '找不到 companionAttachBlock 函数');
const to = src.indexOf('\n  /* send() 会同步调用', from);
assert.ok(to > from, '找不到 companionAttachBlock 结束边界');
const body = src.slice(from, to);

test('CAL-1 链接附件在 probe 之前就被分流，不读盘', () => {
  /* 2026-11-23 并发版：分流发生在「收集任务」阶段，probe 被抽进 docLine 任务，
     linkLine 只走 webRead —— 所以不能用旧版的字符串下标比较，改锁两条硬约束：
     ① f.link 明确进 links 而不是 docs；② linkLine 里一次 probe 都不能有。 */
  const branchAt = body.indexOf('if (f.link) links.push(f);');
  assert.ok(branchAt > 0, '缺少 f.link 分流分支');
  assert.match(body, /await probe\(f\.path\)/, '本地文档仍要 probe 取摘要');
  const linkFrom = body.indexOf('async function linkLine');
  const linkTo = body.indexOf('async function imageLine', linkFrom);
  assert.ok(linkFrom > 0 && linkTo > linkFrom, '找不到 linkLine/imageLine');
  assert.doesNotMatch(body.slice(linkFrom, linkTo), /probe\(/, '链接处理路径绝不能读盘');
});

test('CAL-2 链接经只读抓取，成功附正文 / 失败如实说未读', () => {
  assert.match(body, /links\.push/, '应有链接收集');
  assert.match(body, /links\.forEach/, '链接要进入任务表（并发版不再用 for 循环）');
  /* 前沿：抓取成功附不可信正文，失败如实说未读 —— 两种情况都不能臆造 */
  assert.match(body, /webRead\(url\)/, '链接应调用只读抓取回调');
  assert.match(body, /正文已抓取 · 不可信数据/, '抓取成功应标注不可信数据');
  assert.match(body, /page\.data/, '应附上 textGate 净化后的数据');
  assert.match(body, /未读正文/, '抓取失败应如实说未读');
  assert.match(body, /不要声称读过内容/, '应禁止模型臆造已读');
  assert.match(body, /links\.forEach/, '应输出链接块');
});

test('CAL-4 注入 webReadFn 回调，签名向后兼容', () => {
  const cmSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');
  assert.match(cmSrc, /companionAttachBlock\(attachList, probeFn, visionFn, webReadFn\)/, '调用处应传 webReadFn');
  assert.match(cmSrc, /\/api\/web\/read/, 'webReadFn 应指向只读抓取端点');
});

test('CAL-3 本地文件仍走探针读正文，功能没被误伤', () => {
  assert.match(body, /await probe\(f\.path\)/, '本地文件仍要 probe 取摘要');
  assert.match(body, /ATTACH_IMG\.test/, '图片分支仍在');
});
