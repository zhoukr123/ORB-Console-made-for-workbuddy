/* ecosystemReplay.mjs — 整包导出 / 导入重放（2026-11-13）
 *
 * 补上方案 §6.7 Phase 3 的「整包导出导入」后半。安全前提（不破既有不变量）：
 *  ① 包里只带**可重放的清单引用**（id / sourceHash / 已净化 manifest），
 *     绝不带脚本、函数、二进制；__orbNative 一律剔除，防伪装成随包原生插件。
 *  ② 导入不是「信任包」，而是把每条清单重新送进**同一条** dryRunManifest /
 *     installManifest 闸门；危险能力照样要 approvedBy，导入不继承旧审批。
 *  ③ 只读预演 → 一次性票 → 执行，票绑定计划摘要、30 秒过期、用完即废。
 *  ④ 授权（GRANT）绝不随包恢复：授权纯内存、重启清零，这是硬红线。
 *  ⑤ 伙伴态零写盘：import 只在助理态开放，由桥在路由层拒绝。
 *
 * 本模块纯内存、不读写盘、不联网；真实安装与台账由桥完成。
 */
import { createHash } from "node:crypto";

export const PACK_FORMAT = "orb-ecosystem-pack-v2";
export const MAX_ITEMS = 50;
export const MAX_STR = 4000;
export const MAX_PACK_CHARS = 200000;
export const TICKET_TTL_MS = 30_000;

const sha = (v) => createHash("sha256").update(String(v)).digest("hex");
const str = (v, max = 200) => typeof v === "string" ? v.slice(0, max) : "";
const freeze = (v) => Object.freeze(v);

/* 这几类键一律不带进包：函数面 / 原生标记 / 脚本面 / 原型污染面 / 密钥面。 */
const BANNED_KEY = /^(run|execute|handler|__orbNative|scripts|hasScripts|__proto__|constructor|prototype)$/i;
/* 精确一点：别把 keywords / monkey 这类普通键误删，否则重放时 MCP 分类会失真。 */
const SECRET_KEY = /(api[_-]?key|^key$|^keys$|token|secret|password|passwd|credential|cookie|authorization|private)/i;
const MAX_DEPTH = 6;

/** 递归净化清单：删危险键、截长串、限数组长度、限深度。返回新对象，不改入参。 */
export function sanitizeManifest(raw, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(raw)) {
    return raw.slice(0, MAX_ITEMS).map((x) => sanitizeManifest(x, depth + 1)).filter((x) => x !== null && x !== undefined);
  }
  if (!raw || typeof raw !== "object") {
    if (typeof raw === "string") return str(raw, MAX_STR);
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    if (typeof raw === "boolean") return raw;
    return null;
  }
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (BANNED_KEY.test(k) || SECRET_KEY.test(k)) continue;
    const clean = sanitizeManifest(v, depth + 1);
    if (clean !== null && clean !== undefined) out[str(k, 80)] = clean;
  }
  return out;
}

/** 键排序后序列化，保证导出端与导入端算出的摘要一致（与 JSON 键插入顺序无关）。 */
export function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
}

/** 只算「内容」的摘要，digest 字段本身不参与，避免自引用。 */
export function packDigest(pack) {
  const body = { format: pack && pack.format, sections: pack && pack.sections, replay: pack && pack.replay };
  return sha(stableStringify(body));
}

/** 组装导出包：桥只提供数据源，包的形状与摘要在这里统一，避免两处各写一份。 */
export function buildEcosystemPack(sections, replayItems, extra = {}) {
  const items = (Array.isArray(replayItems) ? replayItems : []).slice(0, MAX_ITEMS).map((it) => {
    const o = it && typeof it === "object" ? it : {};
    const row = {
      id: str(o.id, 80), name: str(o.name, 120), via: str(o.via, 40),
      sourceHash: str(o.sourceHash, 120),
      sourceMissing: o.sourceMissing === true,
      sourceError: str(o.sourceError, 120),
      hasScripts: false,
    };
    if (!row.sourceMissing && o.manifest && typeof o.manifest === "object") {
      row.manifest = sanitizeManifest(o.manifest);
      row.skillMd = str(o.skillMd, MAX_STR);
    }
    return row;
  });
  const pack = {
    format: PACK_FORMAT,
    sections: {
      plugins: Array.isArray(sections && sections.plugins) ? sections.plugins.slice(0, MAX_ITEMS) : [],
      ledger: (sections && sections.ledger) || { entries: [] },
      persona: (sections && sections.persona) || null,
      grants: Array.isArray(sections && sections.grants) ? sections.grants.slice(0, 64) : [],
      hooks: (sections && sections.hooks) || {},
    },
    replay: freeze({
      items,
      codeCarried: false,
      scriptsCarried: false,
      grantsRestored: false,
      personaApplied: false,
      approvalsCarried: false,
    }),
    policy: freeze({
      importable: true,
      requires: ["assistant-mode", "one-time-ticket", "same-install-gate"],
      grantsRestored: false,
      note: "导入只重放清单：逐项重过 dryRunManifest / installManifest，不继承旧审批、不恢复授权、不执行包内脚本",
    }),
    containsChatText: false,
    containsSecrets: false,
    ...extra,
  };
  pack.digest = packDigest(pack);
  return pack;
}

/** 导入前的完整性与形状校验：任何一项不过就整体拒，不做「尽量装」。 */
export function verifyPack(pack) {
  const p = pack && typeof pack === "object" ? pack : null;
  if (!p) return { ok: false, code: "pack-required" };
  if (p.format !== PACK_FORMAT) return { ok: false, code: "pack-format-unsupported", got: str(p.format, 40) };
  if (!p.replay || !Array.isArray(p.replay.items)) return { ok: false, code: "pack-replay-missing" };
  if (p.replay.items.length > MAX_ITEMS) return { ok: false, code: "pack-too-many-items" };
  try {
    if (JSON.stringify(p).length > MAX_PACK_CHARS) return { ok: false, code: "pack-too-large" };
  } catch { return { ok: false, code: "pack-unserializable" }; }
  /* 摘要是完整性校验，不是抗伪造签名：真正挡恶意包的是后面那条安装闸门。 */
  const digest = packDigest(p);
  if (String(p.digest || "") !== digest) {
    return { ok: false, code: "pack-digest-mismatch", expected: digest, got: str(p.digest, 80) };
  }
  const items = p.replay.items.map((raw) => {
    const o = raw && typeof raw === "object" ? raw : {};
    return {
      id: str(o.id, 80), name: str(o.name, 120), via: str(o.via, 40),
      sourceHash: str(o.sourceHash, 120),
      sourceMissing: o.sourceMissing === true,
      hasScripts: false,
      manifest: o.manifest && typeof o.manifest === "object" ? sanitizeManifest(o.manifest) : null,
      skillMd: str(o.skillMd, MAX_STR),
    };
  });
  return { ok: true, digest, items, grantsRestored: false };
}

/**
 * 预演 / 票 / 回执的状态机。dryRun 由宿主注入（桥里就是 dryRunManifest）。
 * 纯内存，重启清零；不写盘、不联网。
 */
export function createEcosystemReplay(opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const dryRun = typeof opts.dryRun === "function" ? opts.dryRun : () => ({ ok: false, code: "no-dryrun-wired" });
  const tickets = new Map();
  let seq = 0;
  let head = "0".repeat(64);

  /** 只读预演：逐条过闸门，产出计划摘要与一次性票。不装任何东西。 */
  function plan(pack, ctx = {}) {
    const v = verifyPack(pack);
    if (!v.ok) return { ok: false, code: v.code, detail: v };
    const rows = [];
    for (const it of v.items) {
      if (it.sourceMissing || !it.manifest) {
        rows.push({ id: it.id, sourceHash: it.sourceHash, wouldInstall: false, code: "source-missing", reasons: ["导出时源不可读"] });
        continue;
      }
      let r;
      try {
        r = dryRun(it.manifest, {
          sourceHash: it.sourceHash, approvedBy: String(ctx.approvedBy || ""), skillMd: it.skillMd,
        }) || {};
      } catch (e) {
        r = { ok: false, code: "dryrun-threw", reasons: [String((e && e.message) || e).slice(0, 120)] };
      }
      rows.push({
        id: it.id, sourceHash: it.sourceHash,
        wouldInstall: r.ok === true,
        code: str(r.code, 60) || (r.ok ? "" : "gate-rejected"),
        reasons: (Array.isArray(r.reasons) ? r.reasons : []).slice(0, 8).map((x) => str(x, 160)),
      });
    }
    const planDigest = sha(stableStringify({ pack: v.digest, rows }));
    const ticket = {
      id: "eco-" + (++seq) + "-" + planDigest.slice(0, 8),
      planDigest, packDigest: v.digest,
      issuedAt: now(), expiresAt: now() + TICKET_TTL_MS, used: false,
    };
    tickets.set(ticket.id, ticket);
    return {
      ok: true, format: "orb-import-plan-v1", ticket, planDigest, packDigest: v.digest,
      items: rows,
      counts: {
        total: rows.length,
        wouldInstall: rows.filter((r) => r.wouldInstall).length,
        skipped: rows.filter((r) => !r.wouldInstall).length,
      },
      grantsRestored: false, personaApplied: false, approvalsCarried: false,
      requires: ["assistant-mode", "explicit-approvedBy", "same-install-gate"],
    };
  }

  /** 票校验：绑定计划摘要、一次性、过期即废。 */
  function consume(ticketId, planDigest) {
    const t = tickets.get(str(ticketId, 80));
    if (!t) return { ok: false, code: "no-ticket" };
    if (t.used) return { ok: false, code: "ticket-used" };
    if (now() > t.expiresAt) return { ok: false, code: "ticket-expired" };
    if (str(planDigest, 80) !== t.planDigest) return { ok: false, code: "plan-mismatch" };
    t.used = true;
    /* 保留 used 标记，才能把「这张票用过」和「压根没这张票」区分开；
       顺手清掉更早的废票，避免 map 无限长（刚用掉的这张要留着）。 */
    if (tickets.size > 200) {
      for (const [k, v] of tickets) {
        if (k === t.id) continue;
        if (v.used || now() > v.expiresAt) tickets.delete(k);
      }
    }
    return { ok: true, ticket: freeze({ id: t.id, planDigest: t.planDigest, packDigest: t.packDigest }) };
  }

  /** 执行回执：sha256 链，只记结构结果，不记清单正文 / 聊天原文。 */
  function receipt(kind, detail = {}) {
    const row = freeze({
      seq: ++seq, at: now(), kind,
      packDigest: str(detail.packDigest, 80),
      planDigest: str(detail.planDigest, 80),
      installed: Number(detail.installed) || 0,
      skipped: Number(detail.skipped) || 0,
      rejected: Number(detail.rejected) || 0,
      grantsRestored: false,
      reason: str(detail.reason, 160),
      prev: head,
    });
    const digest = sha([head, row.seq, row.kind, row.packDigest, row.installed, row.skipped, row.rejected, row.at].join("|"));
    head = digest;
    return freeze({ ...row, digest });
  }

  return freeze({ plan, consume, receipt, stats: () => ({ tickets: tickets.size, head }) });
}

export default { buildEcosystemPack, verifyPack, createEcosystemReplay, sanitizeManifest, packDigest, PACK_FORMAT };
