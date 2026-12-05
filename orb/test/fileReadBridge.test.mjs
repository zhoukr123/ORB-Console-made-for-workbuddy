/* /api/file/read + 助理态直读 的接线锁（静态断言）。
 * 端到端读取行为由 fileRead.test.mjs 用注入假 fs 覆盖；
 * 这里锁住「端点确实接了路径闸门 + textGate 净化 + 伙伴态放行 + 真相源登记 +
 * 两态都接线」，防止后续改动把某一环拆掉而测试全绿。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('companionMode.mjs');
const pack = read('pack.cjs');
const panel = read('desktop/panel.html');
const companion = read('desktop/companionMode.js');

test('FRB-1 端点存在，且读取结果过 textGate.guard(localfile) 才返回', () => {
  assert.match(bridge, /url\.pathname === "\/api\/file\/read"/, '端点应存在');
  const from = bridge.indexOf('if (req.method === "POST" && url.pathname === "/api/file/read")');
  const to = bridge.indexOf('/* 能力清单', from);
  assert.ok(from > 0 && to > from, '找不到端点边界');
  const body = bridge.slice(from, to);
  assert.match(body, /fileReadFile/, '端点应调用 fileRead.readFile');
  assert.match(body, /textGate\.guard\([^)]*"localfile"\)/, '读取结果必须过 localfile 闸门');
  assert.match(body, /STOP\.on/, '急停期间不读');
  assert.match(body, /untrusted: true/, '结果必须标不可信');
});

test('FRB-2 桥 import fileRead 且 pack 登记（便携版不炸）', () => {
  assert.match(bridge, /import \{ readFile as fileReadFile \} from "\.\/fileRead\.mjs"/);
  assert.match(pack, /'fileRead\.mjs'/);
  assert.match(pack, /'attachDirect\.js'/, 'UMD 抽取模块也要登记');
});

test('FRB-3 伙伴态闸门放行该只读端点', () => {
  assert.match(cm, /path === '\/api\/file\/read' && method === 'POST'/, 'guardHttp 应放行');
});

test('FRB-4 助理态接线：链接抓正文 + 文本路径全文 + 并入 task', () => {
  assert.match(panel, /\/api\/web\/read/, '助理态应抓链接正文');
  assert.match(panel, /\/api\/file\/read/, '助理态应读文本路径');
  assert.match(panel, /fetchReadExtras/, '应有统一补块 helper');
  assert.match(panel, /readExtra[\s\S]{0,120}task =/, '补块应拼进 task');
  assert.match(panel, /正文已抓取 · 不可信数据/, '链接正文标注不可信');
  assert.match(panel, /未读正文/, '抓取失败如实标注');
  assert.match(panel, /<script src="attachDirect\.js">/, '应加载 UMD 模块');
});

test('FRB-5 伙伴态接线：文本路径全文块并入对话', () => {
  assert.match(companion, /\/api\/file\/read/, '伙伴态应读文本路径');
  assert.match(companion, /companionDirectBlock/, '应有文本路径直读函数');
  assert.match(companion, /sendWithDirect\(merged, directP/, '全文块应并入对话');
  assert.match(companion, /window\.OrbAttachDirect/, '应复用两态共用纯逻辑');
});

test('FRB-6 能力自述声明本地文件直读能力', () => {
  assert.match(bridge, /本地文件直读/, '能力清单应声明该能力');
});
