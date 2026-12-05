/* 字符级涂抹选择 · 纯逻辑层（无 DOM / 无 Node 依赖）
 *
 * 浏览器：pick.html 用 <script src="charLayer.js"> 加载 → window.OrbCharLayer
 * 主进程：main.js 用 require('./charLayer.js') → 同一份实现
 * 契约测试：node:test 直接 require → 不用 mock DOM 就能验切字与拼接
 *
 * 存在的唯一理由：把「OCR 词框 → 字框」「选中集合 → 交付文本」这两件容易写歪的事
 * 收敛到一个地方，覆盖层只管手势和 DOM。
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrbCharLayer = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* CJK 统一表意文字 + 中文标点 + 全角。等宽，按字数等分 bbox 误差 < 1px；
     拉丁字母不等宽，整词保留成一块，否则切出来的框会跟字错位。 */
  const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/;

  function isCJKOnly(s) {
    const a = Array.from(String(s || ""));
    return a.length > 0 && a.every((ch) => CJK.test(ch));
  }

  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };

  /** 把用户划的矩形各边外扩，留出「就地调整范围」的余量。
   *  不 clamp 到屏幕的话，截图裁剪会拿到负数 / 越界，OCR 直接失灵。 */
  function padRect(r, pad, bounds) {
    const p = Math.max(0, num(pad, 0));
    const bw = Math.max(1, num(bounds && bounds.width, 100000));
    const bh = Math.max(1, num(bounds && bounds.height, 100000));
    const x1 = Math.max(0, num(r.x, 0) - p);
    const y1 = Math.max(0, num(r.y, 0) - p);
    const x2 = Math.min(bw, num(r.x, 0) + num(r.width, 0) + p);
    const y2 = Math.min(bh, num(r.y, 0) + num(r.height, 0) + p);
    return { x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1) };
  }

  /** OCR 结果（图像像素）→ 覆盖层坐标（窗口 CSS px）。
   *  @param {{words?:Array, lines?:Array}} ocr  OCR 回包，坐标是送进去那张图的像素
   *  @param {{x,y,width,height}} rect          已经过 padRect 的窗口 CSS px 矩形
   *  @param {{kx:number,ky:number}} shot       图像像素 ÷ CSS 像素
   *  @returns {{boxes:Array, chars:Array}}     boxes 行级（旧确认台），chars 字级（新字层）
   */
  function toCharBoxes(ocr, rect, shot, opts) {
    const o = ocr && typeof ocr === "object" ? ocr : {};
    const q = opts && typeof opts === "object" ? opts : {};
    /* 全屏模式下 OCR 会给出「一」h=3 /「》」w=3 这类极扁 bbox，
       直接拿去当 span 高度就是 2~3 CSS px，看不清也点不到。
       撑高时保持中心不变，sameRow / groupRows 的几何判定不受影响。
       默认 0 = 旧行为不变，只有整屏模式显式传 10。 */
    const minHitH = Math.max(0, num(q.minHitH, 0));
    const kx = Math.max(0.0001, num(shot && shot.kx, 1));
    const ky = Math.max(0.0001, num(shot && shot.ky, 1));
    const words = Array.isArray(o.words) ? o.words : [];
    const lines = Array.isArray(o.lines) ? o.lines : [];

    const cvt = (b) => ({
      x: num(rect && rect.x, 0) + num(b.x, 0) / kx,
      y: num(rect && rect.y, 0) + num(b.y, 0) / ky,
      w: Math.max(1, num(b.w, 1) / kx),
      h: Math.max(1, num(b.h, 1) / ky),
    });

    const boxes = lines.map((l) => {
      const g = cvt(l);
      return { text: String(l.text == null ? "" : l.text), x: g.x, y: g.y, w: g.w, h: g.h, on: true };
    });

    const chars = [];
    /* words 的天然顺序就是 OCR 的阅读序（行 → 词 → 字），所以这里按顺序 push，
       数组下标即阅读序下标，涂抹区间可以直接用 [min,max]。 */
    words.forEach((w, wi) => {
      const t = String(w.text == null ? "" : w.text);
      if (!t.trim()) return;
      const g = cvt(w);
      const hh = Math.max(g.h, minHitH);
      const yy = g.y - (hh - g.h) / 2;
      const units = isCJKOnly(t) ? Array.from(t) : [t];
      units.forEach((u, ui) => {
        chars.push({
          t: u,
          x: g.x + (ui / units.length) * g.w,
          y: yy,
          w: g.w / units.length,
          h: hh,
          on: true,
          wi,
          line: -1,       // 由 mergeChars 统一按几何重编，追加区域后仍成立
        });
      });
    });

    return { boxes, chars: mergeChars(chars, []) };
  }

  /** 同一行判定：字框 y 中心差不超过半个字高。容差放宽到 0.55 倍是给
   *  上下标 / 中英混排留余地，太严会把一行拆成两行、交付文案多出换行。 */
  function sameRow(a, b) {
    const ca = a.y + a.h / 2;
    const cb = b.y + b.h / 2;
    return Math.abs(ca - cb) <= Math.max(3, (a.h + b.h) * 0.275);
  }

  /** 按几何把字块聚类成「行」：行内按 x 排，行间按 y 排。
   *
   *  ⚠️ 不能裸用 `sort((a,b)=>(a.y+a.h/2)-(b.y+b.h/2)||a.x-b.x)`：
   *  OCR 同一行各字的 bbox y 普遍有 1~3px 抖动（实测同一行 y=77/78/79/90 混排），
   *  y 中心当主键会把同行字按 y 分组，交付文本就成了「时一整条地别词…」这种
   *  长度不变、字序全乱的乱码 —— 看起来极像「OCR 识别正确率暴跌」，
   *  其实字一个都没认错，是拼错了。必须先分行，再在行内排 x。 */
  function groupRows(chars) {
    const byY = chars.slice().sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || a.x - b.x);
    const rows = [];
    let cur = null;
    for (const c of byY) {
      if (!cur || !sameRow(cur[0], c)) { cur = []; rows.push(cur); }
      cur.push(c);
    }
    rows.forEach((r) => r.sort((a, b) => a.x - b.x));
    rows.sort((a, b) => (a[0].y + a[0].h / 2) - (b[0].y + b[0].h / 2));
    return rows;
  }

  /** 合并（含追加区域）并重编阅读序。返回新数组，元素仍是原对象引用 ——
   *  覆盖层里每个 span 绑的是 char 对象，不能被换掉，否则状态全丢。 */
  function mergeChars(existing, incoming) {
    const all = (Array.isArray(existing) ? existing : [])
      .concat(Array.isArray(incoming) ? incoming : [])
      .filter((c) => c && typeof c === "object");
    const out = [];
    groupRows(all).forEach((r, i) => r.forEach((c) => { c.line = i; out.push(c); }));
    return out;
  }

  /** 选中集合 → 交付文本。按阅读序（先分行、行内按 x），不是点击序。
   *  几何法补空白：同行两字之间水平空隙 > 阈值 → 补空格；换一行 → 换行。
   *  不依赖 c.line，外部直接构造 / 追加区域没编行号时也成立。 */
  function selectedText(chars) {
    const picked = (Array.isArray(chars) ? chars : []).filter((c) => c && c.on);
    let out = "";
    groupRows(picked).forEach((row, ri) => {
      if (ri > 0) out += "\n";
      let prev = null;
      row.forEach((c) => {
        /* 只在涉及拉丁时补空格：中文删掉中间一个字不该凭空多出空格，
           英文两个词之间确实需要那个空格才读得通。
           阈值按「一个字的高」算，别按整个词的宽 —— 一个 50px 的英文词后面
           正常的空格只有 5~10px，用词宽的一半当阈值会把该补的空格全吞掉。 */
        if (prev && c.x - (prev.x + prev.w) > Math.max(2, Math.min(prev.w, prev.h) * 0.3)
                 && !(isCJKOnly(prev.t) && isCJKOnly(c.t))) out += " ";
        out += String(c.t == null ? "" : c.t);
        prev = c;
      });
    });
    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /** 单击选整词：返回与第 i 个字同属一个 OCR 词块的连续索引。
   *  同一词块切出的字必然在 mergeChars 之后仍然相邻（同行、x 连续）；
   *  只认「连续同 (wi,line)」，追加区域里不同批次的 wi 撞车也不会误并。
   *  中文 OcrWord 实测全是单字，这里多数返回 [i]，语义仍然正确。 */
  function wordIndices(chars, i) {
    const list = Array.isArray(chars) ? chars : [];
    const c = list[i];
    if (!c || c.wi == null) return [i];
    const same = (k) => list[k] && list[k].wi === c.wi && list[k].line === c.line;
    const out = [i];
    for (let k = i - 1; k >= 0 && same(k); k -= 1) out.unshift(k);
    for (let k = i + 1; k < list.length && same(k); k += 1) out.push(k);
    return out;
  }

  /** 涂抹区间：阅读序下标 [min,max] 的全部索引。 */
  function rangeIndices(a, b, len) {
    const length = Math.max(0, Math.floor(num(len, 0)));
    if (length <= 0) return [];
    const lo = Math.max(0, Math.min(num(a, 0), num(b, 0)));
    const hi = Math.min(length - 1, Math.max(num(a, 0), num(b, 0)));
    const out = [];
    for (let i = lo; i <= hi; i++) out.push(i);
    return out;
  }

  /** 用 UIA 精框替换 OCR 均分框的几何。按「同字 + 位置最近 + 一对一」匹配，
   *  匹配不上就跳过（OCR 认错字、UIA 拿的是别的行都会发生）—— 静默回退，不报错。
   *  只改 x/y/w/h，不动 on；几何变了所以最后重编一次阅读序。 */
  function refineWithUia(chars, uia) {
    const list = Array.isArray(chars) ? chars : [];
    if (!Array.isArray(uia) || !uia.length) return list;
    const used = new Set();
    uia.forEach((u) => {
      let best = -1;
      let bestD = Infinity;
      list.forEach((c, i) => {
        if (used.has(i) || String(c.t) !== String(u.t)) return;
        const d = Math.abs((c.y + c.h / 2) - (u.y + u.h / 2)) + Math.abs(c.x - u.x) * 0.15;
        if (d < bestD && d <= Math.max(12, (c.h + u.h) * 1.2)) { bestD = d; best = i; }
      });
      if (best < 0) return;
      used.add(best);
      const c = list[best];
      c.x = u.x; c.y = u.y; c.w = u.w; c.h = u.h;
    });
    return mergeChars(list, []);
  }

  return {
    isCJKOnly, padRect, toCharBoxes, mergeChars,
    selectedText, sameRow, rangeIndices, wordIndices, refineWithUia,
  };
});
