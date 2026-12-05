/* 方案 B 单测：保留七层分层，验证时态版本链 + 混合召回 + 墓碑。
 * 纪律：不依赖桥、不碰网络；每个用例独立临时 dataRoot，避免单例 store 串味。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mem = require('../desktop/memory.js');

function fresh(seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-mem-b-'));
  mem.init({ dataRoot: dir });
  if (seed) seed(path.join(dir, 'memory', 'memory.json'));
  mem.init({ dataRoot: dir, log: () => {} });
  return dir;
}

function done(dir) {
  mem.flush();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function flatten(o) { return Object.values(o || {}).flat(); }

test('B-1 七层结构不变；v1 老库自动迁移时态字段', { concurrency: false }, () => {
  assert.deepEqual(mem.LEVELS, ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);
  const t = 1_700_000_000_000;
  const dir = fresh((file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      rows: { fact: [{ id: 'legacy-1', level: 'fact', title: null, content: '老事实',
        importance: 1, keywords: ['老事实'], status: 'active', created_at: t, updated_at: t + 100 }] },
    }));
  });
  const r = mem.getAll().fact.find((x) => x.id === 'legacy-1');
  assert.ok(r, 'v1 数据要能读出来');
  assert.equal(r.valid_from, t);
  assert.equal(r.valid_to, null);
  assert.equal(r.tx_time, t + 100);
  assert.equal(r.fact_key, null);
  assert.equal(r.tombstone, false);
  assert.equal(mem.isCurrent(r, Date.now()), true);
  done(dir);
});

test('B-2 同 fact_key 新版本封口旧版本：退出活跃集合、召回、预算，历史可回溯', { concurrency: false }, () => {
  const dir = fresh();
  const v1 = mem.insert({ level: 'fact', content: '当前模型是 A', fact_key: 'model.current' });
  const v2 = mem.insert({ level: 'fact', content: '当前模型是 B', fact_key: 'model.current' });
  const old = mem.findById(v1.id).row;
  assert.equal(old.status, 'superseded');
  assert.equal(old.valid_to, v2.valid_from);
  assert.equal(old.superseded_by, v2.id);

  const active = flatten(mem.getAllActive()).map((r) => r.id);
  assert.ok(active.includes(v2.id));
  assert.ok(!active.includes(v1.id), '旧版本绝不能进活跃集合');

  const chain = mem.historyOf('model.current');
  assert.equal(chain.length, 2);
  assert.equal(mem.currentOf('model.current').id, v2.id);

  const text = mem.recall('当前模型是什么');
  assert.ok(text.includes('当前模型是 B'), '当前版本要被注入');
  assert.ok(!text.includes('当前模型是 A'), '过时设定不能被当成现在还成立');
  assert.equal(mem.stats().superseded, 1);
  done(dir);
});

test('B-3 asOf 双时态回溯：截至某时刻，只看到当时有效且当时已写入的版本', { concurrency: false }, () => {
  const dir = fresh();
  const t1 = Date.now() - 20_000;
  const t2 = Date.now() - 10_000;
  mem.insert({ level: 'fact', content: '版本一', fact_key: 'k',
    valid_from: t1, tx_time: t1, created_at: t1, updated_at: t1 });
  mem.insert({ level: 'fact', content: '版本二', fact_key: 'k',
    valid_from: t2, tx_time: t2, created_at: t2, updated_at: t2 });

  const past1 = mem.asOf(t1 + 1).fact.map((r) => r.content);
  assert.deepEqual(past1, ['版本一']);
  const past2 = mem.asOf(t2 + 1).fact.map((r) => r.content);
  assert.deepEqual(past2, ['版本二']);
  assert.deepEqual(mem.asOf(Date.now()).fact.map((r) => r.content), ['版本二']);
  /* 业务生效时间早于日志写入时刻时，不能「预知」还没写进来的事实。 */
  assert.deepEqual(mem.asOf(t1 - 1).fact, []);
  done(dir);
});

test('B-4 墓碑：旧备份恢复不会让已删除条目复活；remove 语义不变', { concurrency: false }, () => {
  const dir = fresh();
  const row = mem.insert({ level: 'fact', content: '要被删掉的隐私片段' });
  mem.flush();
  assert.equal(mem.remove(row.id), true);
  assert.equal(mem.findById(row.id), undefined, '删了就查不到（既有语义）');
  mem.flush(); // 写入是 300ms 防抖，显式落盘等价于正常退出

  const file = path.join(dir, 'memory', 'memory.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.version, 2);
  assert.ok(data.tombstones.some((t) => t.id === row.id), '墓碑要落盘');
  /* 模拟把旧备份里的那一行塞回来。 */
  data.rows.fact.push({ ...row, status: 'active' });
  fs.writeFileSync(file, JSON.stringify(data));

  mem.init({ dataRoot: dir, log: () => {} });
  assert.equal(mem.findById(row.id), undefined, '墓碑优先于行，不复活');
  assert.ok(mem.tombstones().some((t) => t.id === row.id));
  assert.ok(mem.stats().tombstones >= 1);
  done(dir);
});

test('B-5 混合召回：字面变体仍能命中，结果按分降序且全为当前有效版本', { concurrency: false }, () => {
  const dir = fresh();
  mem.insert({ level: 'fact', content: '部署脚本位于 scripts/deploy.sh，发布前先跑门禁', importance: 2 });
  mem.insert({ level: 'fact', content: '面板偏好使用简体中文回复', importance: 1 });
  mem.insert({ level: 'fact', content: '测试入口是 vitest，不是 jest', importance: 1 });
  const docs = flatten(mem.getAllActive());

  const hits = mem.hybridRecall('deploy.sh 目录下的发布脚本', docs, { k: 3 });
  assert.ok(hits.length > 0);
  assert.equal(hits[0].method, 'hybrid-rrf');
  assert.ok(hits[0].content.includes('deploy.sh'), '换个说法也要找到目标');
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i].score <= hits[i - 1].score);
  assert.ok(hits.every((h) => mem.isCurrent(docs.find((d) => d.id === h.id))));

  /* 空查询 fail-closed，legacy 回退仍可用。 */
  assert.deepEqual(mem.hybridRecall('', docs), []);
  const q = '发布脚本在哪';
  assert.equal(typeof mem.recall(q), 'string');
  assert.equal(typeof mem.recall(q, { legacy: true }), 'string');
  done(dir);
});

test('B-6 过时规则不进常驻注入块（rules 层同样受时态约束）', { concurrency: false }, () => {
  const dir = fresh();
  const old = mem.insert({ level: 'rules', content: '旧规则：默认写盘', fact_key: 'rule.write' });
  mem.supersede(old.id, { content: '新规则：默认只读' });
  const text = mem.recall('任意任务', { legacy: true });
  assert.ok(!text.includes('旧规则'), '封口版本不能常驻注入');
  assert.ok(text.includes('新规则'), '当前版本要常驻注入');
  assert.equal(mem.currentOf('rule.write').content, '新规则：默认只读');
  done(dir);
});

test('B-7 理解视图：事实保留、按理解召回；disputed 降权并给存疑提示', { concurrency: false }, () => {
  const dir = fresh();
  const a = mem.insert({
    level: 'fact', content: '他今天没来', subjective: '临时加班，不是故意失约',
    asOf: 1_700_000_000_000, importance: 2,
  });
  const b = mem.insert({ level: 'fact', content: '他今天没来', importance: 2 });
  let docs = flatten(mem.getAllActive());
  const before = mem.hybridRecall('加班 失约', docs, { k: 3 });
  const hitA = before.find((h) => h.id === a.id);
  const hitB = before.find((h) => h.id === b.id);
  assert.ok(hitA, '理解文本应参与召回');
  assert.ok(hitA.score > (hitB ? hitB.score : 0), '按理解匹配应压过只有原文重合的条目');
  assert.equal(hitA.subjective, '临时加班，不是故意失约');
  assert.equal(hitA.asOf, 1_700_000_000_000);

  assert.equal(mem.update(a.id, { disputed: 1 }), true);
  docs = flatten(mem.getAllActive());
  const after = mem.hybridRecall('加班 失约', docs, { k: 3 });
  const hitA2 = after.find((h) => h.id === a.id);
  assert.ok(hitA2.disputed, '纠错标记要能被召回侧看到');
  assert.ok(hitA2.score < hitA.score, 'disputed 必须降权而非删除');
  const text = mem.recall('加班 失约');
  assert.match(text, /存疑提示/);
  assert.match(text, /记不太清了/);
  done(dir);
});
