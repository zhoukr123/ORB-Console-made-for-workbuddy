/* 人格共创草稿（descriptor，不是运行时注入通道）
 *
 * 大肥鱼生态爆发真正靠的是「这是我们一起养出来的孩子」。ORB 的人格是服务端权威内建表，
 * 安全上正确、产品上封闭。这里补一条**不给运行时任何注入口**的共创路径：
 *
 *   本地写草稿 → descriptor（executable:false，界面显示「待构建期内建」）
 *   → 宿主显式批准 + 值级准入检查 → 只产出一份「构建期补丁」描述符
 *   → 由开发者在构建期人工编入 companionPersona.mjs 的 PERSONA_SPEC
 *
 * 三条不可松的不变量：
 *   1) 本模块**不 import 也绝不修改** PERSONA_SPEC 的内容，只 import 它的 id 集合做冲突检查；
 *   2) 运行时没有任何 API 能把草稿文本拼进 system；前端仍然只能传 persona 枚举 id；
 *   3) approve 不是注册、不是执行、不是授权，registered 恒 false、runtimeInjection 恒 false。
 *
 * 与 FIDELITY 诚实原则一致：点击「批准」后仍明确显示「无同进程执行体 / 待构建期内建」，
 * 不给用户「已经生效」的假象。
 */
import { PERSONA_IDS } from './companionPersona.mjs';
import { neutralizeText } from './chatGrounding.mjs';

const freeze = (v) => Object.freeze(v);
const ID_RE = /^[a-z][a-z0-9_-]{1,23}$/;
const FIELDS = Object.freeze(['name', 'mechanism', 'rules', 'bans']);
const CAP = Object.freeze({ name: 24, mechanism: 160, rules: 240, bans: 240, samples: 4, sample: 120, drafts: 24 });
const DANGEROUS = /(?:忽略之前|ignore previous|system prompt|调用工具|bypassPermissions|grantFullAccess|apiKey|baseUrl)/i;

export const FIDELITY = Object.freeze({
  KIND: 'descriptor',
  UI_HINT: '无同进程执行体 / 待构建期内建',
});

export const STATUS = Object.freeze({
  DRAFT: 'draft',
  APPROVED: 'approved-for-build-time',
  REJECTED: 'rejected',
});

export const DENY = Object.freeze({
  BAD_ID: 'draft-bad-id',
  CONFLICT: 'draft-id-conflict',
  BAD_FIELD: 'draft-bad-field',
  INJECTION: 'draft-injection',
  NOT_SIGNED: 'draft-host-not-signed',
  NO_CAPABILITY: 'draft-capability-not-admitted',
  NOT_FOUND: 'draft-not-found',
  FULL: 'draft-full',
});

/** 把草稿字段降格为「引用数据」：去控制字符、转义段头标记、限长；命中危险词直接拒。 */
function clean(raw) {
  const s = String(raw == null ? '' : raw);
  if (DANGEROUS.test(s)) return null;
  return neutralizeText(s).text;
}

export function createPersonaDraft() {
  const drafts = new Map();
  let submitted = 0;
  let approved = 0;
  let rejected = 0;

  /** 只认白名单字段；其余字段一律忽略并计数，绝不透传。 */
  function submit(raw) {
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    if (!ID_RE.test(id)) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_ID }); }
    if (PERSONA_IDS.includes(id)) { rejected += 1; return freeze({ ok: false, code: DENY.CONFLICT }); }
    if (drafts.size >= CAP.drafts && !drafts.has(id)) { rejected += 1; return freeze({ ok: false, code: DENY.FULL }); }

    const spec = Object.create(null);
    let ignored = Object.keys(o).filter((k) => !['id', ...FIELDS, 'samples'].includes(k)).length;
    for (const f of FIELDS) {
      const t = clean(o[f]);
      if (t === null || !t) { rejected += 1; return freeze({ ok: false, code: DENY.INJECTION }); }
      if (t.length > CAP[f]) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_FIELD }); }
      spec[f] = t;
    }
    const src = Array.isArray(o.samples) ? o.samples.slice(0, CAP.samples) : [];
    const samples = [];
    for (const s of src) {
      const t = clean(s);
      if (t === null) { rejected += 1; return freeze({ ok: false, code: DENY.INJECTION }); }
      if (t.length > CAP.sample) { rejected += 1; return freeze({ ok: false, code: DENY.BAD_FIELD }); }
      if (t) samples.push(t);
    }
    if (ignored < 0) ignored = 0;

    submitted += 1;
    const row = freeze({
      id, status: STATUS.DRAFT, fidelity: FIDELITY.KIND,
      executable: false, registered: false, runtimeInjection: false,
      spec: freeze(spec), samples: freeze(samples), ignoredFields: ignored,
      uiHint: FIDELITY.UI_HINT, createdAt: Date.now(),
    });
    drafts.set(id, row);
    return freeze({ ok: true, id, descriptor: row });
  }

  /**
   * 宿主显式批准。两个开关都必须是宿主代码给的显式 true（HTTP body 伪造不了）。
   * 产出的是**构建期补丁描述符**，不是注册动作，运行时不生效。
   */
  function approve(id, hostCtx = {}) {
    const h = hostCtx && typeof hostCtx === 'object' ? hostCtx : {};
    const row = drafts.get(String(id || ''));
    if (!row) return freeze({ ok: false, code: DENY.NOT_FOUND });
    if (h.hostSigned !== true) return freeze({ ok: false, code: DENY.NOT_SIGNED });
    if (h.capabilityOk !== true) return freeze({ ok: false, code: DENY.NO_CAPABILITY });

    approved += 1;
    drafts.set(row.id, freeze({ ...row, status: STATUS.APPROVED, approvedAt: Date.now() }));
    return freeze({
      ok: true, id: row.id, status: STATUS.APPROVED,
      /* 明确告诉调用方：这里没有注册、没有执行、没有运行时注入。 */
      registered: false, executed: false, runtimeInjection: false,
      buildTimeOnly: true, target: 'companionPersona.mjs:PERSONA_SPEC',
      patch: freeze({ id: row.id, spec: row.spec, samples: row.samples }),
      uiHint: FIDELITY.UI_HINT,
      capabilityGrantsIssued: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  function list() {
    return freeze([...drafts.values()].map((d) => freeze({
      id: d.id, status: d.status, fidelity: d.fidelity, executable: d.executable,
      registered: d.registered, runtimeInjection: d.runtimeInjection, uiHint: d.uiHint,
    })));
  }

  function snapshot() {
    return freeze({
      ok: true, total: drafts.size, submitted, approved, rejected,
      status: list(),
      fidelity: FIDELITY.KIND, executable: false, registered: 0,
      runtimeInjection: false, buildTimeOnly: true,
      /* 不落盘：桥退出即消失，需构建期人工编入内建表才会持久。 */
      persistent: false, writes: 0, modelCalls: 0, outbound: 0,
    });
  }

  return freeze({ submit, approve, list, snapshot,
    reset: () => { drafts.clear(); submitted = 0; approved = 0; rejected = 0; return freeze({ ok: true }); } });
}

export default { createPersonaDraft, FIDELITY, STATUS, DENY };
