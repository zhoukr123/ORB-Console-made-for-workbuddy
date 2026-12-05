/* actionKinds.mjs — 「动作 kind」的单一真源。
 *
 * 以前同一件事被写在三个地方，任一处漏改就出接缝漏：
 *   ① lifeTopics 产卡时写 `kind: 'browser.open'`；
 *   ② 签票时原样把 kind 塞进票；
 *   ③ 确认端点只认 `tab.open` / `tab.borrow` 两个 case，其余一律 no-executor。
 * 结果就是 11 张话题卡点了没反应，而模型还在说「我给你放首歌」。这就是漏洞本身。
 *
 * 本模块只做四件事，纯逻辑零 IO：
 *   1. 别名归一（`browser.open` → `tab.open`），让历史数据与旧卡继续可用；
 *   2. 声明每种规范 kind 的执行形状（需要哪项授权、走哪条执行通道、必须带什么参数）；
 *   3. 由声明派生「当前真能做的事」自述，**未授权 / 无执行器的一律不说**；
 *   4. 把执行回包翻成一句人话回执 —— 未知不算成功。
 *
 * 纪律：能做的事只由这里派生，别在提示词里手抄第二份。手抄的那份一定会漂。
 */
import { redactText } from "./credentialGovernance.mjs";

const freeze = (v) => Object.freeze(v);

/** 历史 kind → 规范 kind。只放真出现过的别名，不预设未来的名字。 */
export const KIND_ALIAS = freeze({
  'browser.open': 'tab.open',
  'browser.goto': 'tab.open',
  'search.open': 'search.page',
  'app.open': 'app.web',
  'app.search': 'app.web',
});

/** 执行通道。确认端点按这个字段分派，不再写一串 if。 */
export const CHANNEL = freeze({
  BROWSER: 'browser',      // 交给浏览器扩展的命令队列
  DESKTOP: 'desktop',      // 本机客户端唤起
});

function hostOf(u) {
  try { return new URL(String(u)).host || String(u); } catch { return String(u || ''); }
}

/* 规范 kind 声明。
 *   needs    需要的逐项授权（sink:<needs>），票不替代它
 *   channel  走哪条执行通道
 *   params   必须带的执行参数（缺一个就不签，避免签出执行不了的票）
 *   line     自述里怎么说这件事（人话，不带技术词）
 *   preview  用户点之前看到的那句「会发生什么」
 */
export const KINDS = freeze({
  'tab.open': freeze({
    label: '打开网页新标签',
    line: '打开一个网页',
    needs: 'browser.write',
    channel: CHANNEL.BROWSER,
    params: freeze(['url']),
    preview: (p) => '会打开 ' + hostOf(p.url) + ' 的一个新标签，不会动你已有的页面',
    receipt: '已经开了新标签',
  }),
  'tab.borrow': freeze({
    label: '只读借用标签页',
    line: '读你正开着的页面',
    needs: 'browser.write',
    channel: CHANNEL.BROWSER,
    params: freeze(['tabId']),
    preview: () => '只读取你当前那个标签页的内容，不点击、不跳转、60 秒后自动放开',
    receipt: '已经连上你那个标签页',
  }),
  'search.page': freeze({
    label: '打开搜索结果页',
    line: '打开一个搜索结果页',
    needs: 'browser.write',
    channel: CHANNEL.BROWSER,
    params: freeze(['query']),
    preview: (p) => '会打开一个搜索页，关键词「' + String(p.query || '') + '」',
    receipt: '已经把搜索页开出来了',
  }),
  'app.web': freeze({
    label: '打开应用网页搜索页',
    line: '打开常用应用的网页搜索页',
    needs: 'browser.write',
    channel: CHANNEL.BROWSER,
    params: freeze(['url']),
    preview: (p) => '会打开 ' + (p.site || hostOf(p.url)) + ' 的搜索页，关键词「' + String(p.query || '') + '」',
    receipt: '已经把它的搜索页开出来了',
  }),
});

/** 别名归一。未知 kind 原样返回（由 canExecute 判死，绝不猜一个相近的）。 */
export function canonical(kind) {
  const k = String(kind == null ? '' : kind).trim();
  if (!k) return '';
  return Object.prototype.hasOwnProperty.call(KIND_ALIAS, k) ? KIND_ALIAS[k] : k;
}

/** 有没有执行器。这是「能不能做」的唯一判据。 */
export function canExecute(kind) {
  const k = canonical(kind);
  return Object.prototype.hasOwnProperty.call(KINDS, k);
}

/** 缺哪个必需参数（返回第一个缺失名，齐全返回空串）。 */
export function missingParam(kind, params) {
  const k = canonical(kind);
  const spec = KINDS[k];
  if (!spec) return 'kind';
  const p = params && typeof params === 'object' ? params : {};
  for (const name of spec.params) {
    const v = p[name];
    if (v == null || v === '') return name;
  }
  return '';
}

/**
 * 把动作卡上的 action 归一成可签票的形状。
 * 返回 { ok, kind, params, needs, label, preview, reason }
 * 不 ok 的理由一律明确，绝不返回一个「大概能执行」的票。
 */
export function normalizeAction(act, opts = {}) {
  const a = act && typeof act === 'object' ? act : {};
  const kind = canonical(a.kind);
  const spec = KINDS[kind];
  if (!kind) return freeze({ ok: false, reason: 'no-kind' });
  if (!spec) return freeze({ ok: false, reason: 'no-executor', kind });

  const p = {
    url: String(a.url || '').slice(0, 400),
    site: String(a.site || '').slice(0, 60),
    tabId: a.tabId != null ? a.tabId : null,
    query: String(a.query || '').slice(0, 200),
  };
  const miss = missingParam(kind, p);
  if (miss) return freeze({ ok: false, reason: 'missing-' + miss, kind });

  /* preview 由声明生成，不吃卡片里现成的文案 —— 否则卡片写什么用户就看到什么，
     和真实执行对不上也没人发现。 */
  let preview = '';
  try { preview = String(spec.preview(p) || '').slice(0, 200); } catch { preview = spec.label; }

  return freeze({
    ok: true,
    kind,
    params: freeze(p),
    needs: String(a.needs || spec.needs || '').slice(0, 60),
    label: String(a.label || spec.label).slice(0, 80),
    preview,
    /* 传进来的 needs 如果和声明不一致，以声明为准；记一条 note 供排查。 */
    note: a.needs && a.needs !== spec.needs ? 'needs-overridden-by-declaration' : '',
    spec,
  });
}

/**
 * 「现在真能做的事」自述。
 * @param {object} o
 * @param {(need:string)=>boolean} o.hasGrant  实时授权态查询（sink:<need>）
 * @param {boolean} o.browserOnline            浏览器扩展是否连着
 * @returns {string} 空字符串表示没什么可说的（不注入空块）
 */
export function capabilityStatement(o = {}) {
  const hasGrant = typeof o.hasGrant === 'function' ? o.hasGrant : () => false;
  const browserOnline = o.browserOnline === true;

  const lines = [];
  for (const [kind, spec] of Object.entries(KINDS)) {
    /* 浏览器通道断了就说不了「我能开网页」——那会立刻变成下一句道歉。 */
    if (spec.channel === CHANNEL.BROWSER && !browserOnline) continue;
    if (!hasGrant(spec.needs)) continue;
    lines.push('- ' + spec.line);
  }
  if (!lines.length) return '';

  return [
    '[你现在能做的事 · 由执行器清单派生，只有列出来的才算]',
    ...lines,
    '这些是「能提议」，不是「已经做完」：提了要等对方答应，不要自己说成已完成。',
    '没列出来的事就是现在做不到：别承诺，也别描述成已经在做。做不到就说做不到，然后给一个你能做的替代。',
  ].join('\n');
}

/** 执行回执：把 dispatch 回包翻成一句人话。未知一律不算成功。 */
export function receiptText(kind, dispatch) {
  const k = canonical(kind);
  const spec = KINDS[k];
  const d = dispatch && typeof dispatch === 'object' ? dispatch : {};
  if (d.dispatched === true) return spec ? spec.receipt : '已经执行';
  const code = String(d.code || '');
  if (code === 'no-executor') return '这个动作还没有执行器，没做成';
  if (code === 'capability-not-granted') return '还缺授权，没做成';
  if (code === 'command-enqueue-failed' || code === 'dispatch-error') return '没发出去，通道没有响应';
  if (code === 'ext-not-connected' || code === 'no-channel') return '浏览器扩展没连上，没做成';
  if (code === 'timeout') return '等太久了，没拿到结果';
  /* code 来自外部执行器，不是我们控制的枚举：回执正文一律过同一套脱敏口径。 */
  return redactText('没做成' + (code ? '：' + code : ''));
}

/** 供文档/测试断言的清单快照。 */
export function catalog() {
  return Object.entries(KINDS).map(([kind, s]) => freeze({
    kind, label: s.label, line: s.line, needs: s.needs, channel: s.channel,
    params: s.params,
  }));
}

export default {
  KIND_ALIAS, CHANNEL, KINDS, canonical, canExecute, missingParam,
  normalizeAction, capabilityStatement, receiptText, catalog,
};
