/* locationSlot.mjs — 伙伴态的「位置槽位」纯逻辑。
 *
 * 目标只有一个：用户主动问天气 / 附近 / 路线 / 地图，而「关于你」里还没有城市时，
 * 只问一句「你在哪个城市」，把回答压成城市级记忆草稿，交给渲染层经 memory-add
 * 写进 user 层（面板里显示为「关于你」）。
 *
 * 边界（刻意写死）：
 *   · 不做 GPS / IP / WiFi / SSID / 精确地址；
 *   · 不从闲聊里被动推断城市，只在用户明确回答时接收；
 *   · 只接受城市级，详细门牌/小区/街道一律不落；
 *   · 不调模型、不写盘，纯函数可单测。
 */

const freeze = (v) => Object.freeze(v);

export const CITY_FACT_KEY = 'user:city';
export const CITY_TITLE = '常驻城市';
export const CITY_SOURCE = 'companion-location';
export const LOCATION_TTL_MS = 10 * 60 * 1000;

/* 依赖位置的说法。命中这些词，才允许进入「缺城市 → 问一句」的分支。 */
const LOCATION_WORDS = freeze([
  '天气', '气温', '几度', '下雨', '降温', '升温', '空气质量', '雾霾', '紫外线', '湿度', '风力',
  '附近', '周边', '旁边', '离我', '最近的', '最近有', '怎么走', '路线', '导航', '地图',
  '限行', '地铁', '公交', '打车', '哪儿', '哪里', '什么地方', '好吃的', '好玩的', '逛街',
  '超市', '医院', '药店', '加油站', '停车场', '公园', '餐厅', '咖啡',
]);

/* 常见城市：用来从「浙江杭州」「杭州市」这种回答里挑出城市，也用来判断原句是否已经带了城市。 */
const KNOWN_CITIES = freeze([
  '北京', '上海', '天津', '重庆', '石家庄', '太原', '呼和浩特', '沈阳', '长春', '哈尔滨',
  '南京', '杭州', '合肥', '福州', '南昌', '济南', '郑州', '武汉', '长沙', '广州',
  '南宁', '海口', '成都', '贵阳', '昆明', '拉萨', '西安', '兰州', '西宁', '银川',
  '乌鲁木齐', '深圳', '苏州', '无锡', '宁波', '温州', '嘉兴', '绍兴', '金华', '台州',
  '佛山', '东莞', '珠海', '中山', '惠州', '汕头', '青岛', '烟台', '潍坊', '临沂',
  '淄博', '威海', '大连', '鞍山', '吉林', '大庆', '常州', '南通', '扬州', '徐州',
  '盐城', '泰州', '镇江', '湖州', '衢州', '丽水', '舟山', '芜湖', '蚌埠', '安庆',
  '泉州', '厦门', '漳州', '莆田', '三明', '龙岩', '赣州', '九江', '上饶', '宜春',
  '洛阳', '开封', '新乡', '南阳', '许昌', '襄阳', '宜昌', '荆州', '岳阳', '株洲',
  '湘潭', '衡阳', '常德', '郴州', '桂林', '柳州', '北海', '三亚', '绵阳', '德阳',
  '宜宾', '泸州', '遵义', '曲靖', '大理', '丽江', '咸阳', '宝鸡', '渭南', '天水',
  '酒泉', '喀什', '伊宁', '包头', '鄂尔多斯', '赤峰', '唐山', '保定', '廊坊', '秦皇岛',
  '邯郸', '沧州', '邢台', '张家口', '承德', '衡水', '大同', '临汾', '运城', '晋中',
  '长治', '阳泉', '晋城', '朔州', '忻州', '吕梁',
]);

const CANCEL_RE = /(不想说|不告诉你|别记|不用记|不要记|算了|随便|不知道|保密|不存|先不说|懒得说)/;
const FORGET_RE = /(忘掉|忘记|删掉|删除|清除|清掉|抹掉).{0,8}(城市|位置|住哪|在哪)|(?:城市|位置).{0,8}(忘掉|忘记|删掉|删除|清除|清掉|抹掉)/;
const EXPLICIT_RE = /(?:我在|我住在|我住|家住|家在|人在|定位在|坐标在|位于)\s*([\u4e00-\u9fff]{2,12})/;
const BARE_RE = /^[\s]*(?:在)?([\u4e00-\u9fff]{2,10}?)(?:市|省|区|县)?[\s。.!！?？、]*$/;

const ASK_LINES = freeze([
  '你在哪个城市呀？我只记城市，不记地址，用来把天气和地图搜到你那边。',
  '先问一句：你在哪个城市？只到城市这一级，别的我不记。',
  '你在哪儿呀？我记个大概城市就行，查天气、附近的时候用。',
]);

function hash(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick(arr, seed) {
  return arr[hash(seed) % arr.length];
}

/** 把「杭州市 / 浙江杭州 / 我在杭州」压成「杭州」；压不出来返回空字符串。 */
export function normalizeCity(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  s = s.replace(/^.*?[：:]\s*/, '');
  s = s.replace(EXPLICIT_RE, '$1');
  s = s.replace(/[\s，,。.!！?？、；;：:]/g, '');
  s = s.replace(/(?:这边|那儿|那里|附近|一带|本地)$/g, '');
  s = s.replace(/(?:市|省|区|县)$/g, '');
  /* 已经带城市名的长串（浙江杭州 / 杭州市西湖区文三路）先取已知城市，
     避免被长度上限挡掉；详细地址到这里就被压成城市，后面的街道不保留。 */
  let best = '';
  for (const c of KNOWN_CITIES) {
    if (s.includes(c) && c.length >= best.length) best = c;
  }
  if (best) return best;
  if (s.length < 2 || s.length > 8) return '';
  if (LOCATION_WORDS.some((w) => s.includes(w))) return '';
  if (CANCEL_RE.test(s) || FORGET_RE.test(s)) return '';
  return s;
}

/** 这句话是不是依赖位置。 */
export function isLocationQuery(text) {
  const s = String(text == null ? '' : text);
  return LOCATION_WORDS.some((w) => s.includes(w));
}

/** 用户回答里抽城市。只有明确的短回答 / 「我在 X」才收，长句闲聊不算。 */
export function extractCity(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  if (CANCEL_RE.test(s) || FORGET_RE.test(s)) return null;
  if (LOCATION_WORDS.some((w) => s.includes(w))) return null;

  const m = EXPLICIT_RE.exec(s);
  if (m) {
    const city = normalizeCity(m[1]);
    return city ? freeze({ city, explicit: true, raw: s }) : null;
  }
  const b = BARE_RE.exec(s);
  if (!b) return null;
  const city = normalizeCity(b[1]);
  return city ? freeze({ city, explicit: false, raw: s }) : null;
}

/** 从「关于你」的当前记忆行里读城市。只认 user 层 + 固定业务键/标题。 */
export function cityFromRows(rows) {
  const arr = Array.isArray(rows) ? rows : [];
  for (const r of arr) {
    if (!r || typeof r !== 'object' || r.tombstone === true) continue;
    if (String(r.level || '') !== 'user') continue;
    const key = String(r.factKey || r.fact_key || '');
    const title = String(r.title || '');
    if (key !== CITY_FACT_KEY && title !== CITY_TITLE) continue;
    const city = normalizeCity(r.text || r.content || title);
    if (city) return freeze({ city, rowId: r.id ? String(r.id) : null });
  }
  return null;
}

/** 交给渲染层 memoryAdd 的草稿。内容只有城市，没有地址。 */
export function memoryDraft(city) {
  const c = normalizeCity(city);
  if (!c) return null;
  return freeze({
    level: 'user',
    title: CITY_TITLE,
    content: c,
    fact_key: CITY_FACT_KEY,
    keywords: freeze(['城市', '位置', '天气', '附近', '地图']),
    importance: 3,
    source: CITY_SOURCE,
  });
}

function askText(original, asked) {
  return pick(ASK_LINES, String(original || '') + '|' + String(asked || 0));
}

/**
 * 位置槽位判定。pending 由桥按 session 保存，这里只做纯函数。
 * 返回 mode：
 *   none / ask / clarify / remember / cancel / forget / use
 */
export function decide({ text, rows, pending, at = Date.now() } = {}) {
  const q = String(text == null ? '' : text).trim();
  const known = cityFromRows(rows);
  /* 注意别写成 `Number(pending.at) && ...`：at=0 是合法值，会被 falsy 判掉。 */
  const pAt = pending ? Number(pending.at) : NaN;
  const p = Number.isFinite(pAt) && (Number(at) - pAt <= LOCATION_TTL_MS) ? pending : null;

  if (FORGET_RE.test(q)) {
    return freeze({
      mode: known ? 'forget' : 'none',
      city: known ? known.city : null,
      rowId: known ? known.rowId : null,
      answer: known ? '好，城市这条我从「关于你」里删了。以后要用再问我。' : '好，我没存过城市。',
      modelCalls: 0, writes: 0,
    });
  }

  if (p) {
    if (CANCEL_RE.test(q)) {
      return freeze({ mode: 'cancel', answer: '行，不记。这次就不按位置回答。', modelCalls: 0, writes: 0 });
    }
    const c = extractCity(q);
    if (c) {
      return freeze({
        mode: 'remember', city: c.city, memory: memoryDraft(c.city),
        original: String(p.original || ''),
        answer: '记下了：' + c.city + '（只到城市，不记地址）。',
        modelCalls: 0, writes: 0,
      });
    }
    if (Number(p.asked) >= 1) {
      return freeze({ mode: 'cancel', answer: '没关系，这次先按不定位回答。', modelCalls: 0, writes: 0 });
    }
    return freeze({
      mode: 'clarify',
      question: askText(p.original, 1),
      pending: freeze({ original: String(p.original || ''), at: Number(at), asked: 1 }),
      modelCalls: 0, writes: 0,
    });
  }

  if (!isLocationQuery(q)) return freeze({ mode: 'none', modelCalls: 0, writes: 0 });
  if (known) return freeze({ mode: 'use', city: known.city, rowId: known.rowId, modelCalls: 0, writes: 0 });

  return freeze({
    mode: 'ask',
    question: askText(q, 0),
    pending: freeze({ original: q, at: Number(at), asked: 0 }),
    modelCalls: 0, writes: 0,
  });
}

export default {
  CITY_FACT_KEY, CITY_TITLE, CITY_SOURCE, LOCATION_TTL_MS,
  normalizeCity, isLocationQuery, extractCity, cityFromRows, memoryDraft, decide,
};
