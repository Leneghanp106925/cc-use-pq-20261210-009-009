import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createLedger } from '../fulfillment/ledger.js';
import { serveCounter } from '../network/start.js';

const all = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];

async function session(t) {
  const server = serveCounter({ root: process.cwd(), clock: () => '2029-03-01T10:00:00.000Z' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    get: route => fetch(base + route).then(async r => ({ status: r.status, body: await r.json() })),
    post: (route, key, input) => fetch(base + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Counter-Request': key },
      body: JSON.stringify(input),
    }).then(async r => ({ status: r.status, body: await r.json() })),
  };
}

async function place(http, key, lines = [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }]) {
  const reply = await http.post('/api/tickets', key, { lines });
  assert.equal(reply.status, 201);
  return reply.body.id;
}

async function frame(http, id, key, kind, unit, seq, epoch = 1) {
  const reply = await http.post('/api/tickets/' + id + '/frame', key,
    { epoch, seq, kind, unit, memo: '设备 ' + kind + ' ' + unit });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body;
}

test('交接链接接口：创建、冻结分页、班后更正与差额归属', async t => {
  const http = await session(t);
  const paused = await place(http, 'order-paused');
  await frame(http, paused, 'p1', 'arm', 'T01-1', 1);
  await frame(http, paused, 'p2', 'pick', 'T01-1', 2);
  await frame(http, paused, 'p3', 'arm', 'S01-1', 3);
  await frame(http, paused, 'p4', 'jam', 'S01-1', 4);

  const done = await place(http, 'order-done', [{ sku: 'T03', quantity: 1 }]);
  await frame(http, done, 'd1', 'arm', 'T03-1', 1);
  await frame(http, done, 'd2', 'pick', 'T03-1', 2);
  await frame(http, done, 'd3', 'collect', 'T03-1', 3);

  const cutoff = '2029-03-01T11:00:00.000Z';
  const created = await http.post('/api/handovers', 'handover-1', {
    cutoff, from: '2029-03-01', to: '2029-03-01', statuses: all,
  });
  assert.equal(created.status, 201);
  const hid = created.body.id;
  assert.match(hid, /^H-[0-9a-f-]{36}$/);
  assert.equal(created.body.counts.buckets.open, 1);
  assert.equal(created.body.counts.buckets.delivered, 1);

  // 幂等：同一请求编号返回同一交接
  const again = await http.post('/api/handovers', 'handover-1', {
    cutoff, from: '2029-03-01', to: '2029-03-01', statuses: all,
  });
  assert.equal(again.body.id, hid);

  const page = await http.get('/api/handovers/' + hid + '?after=0&limit=8');
  assert.equal(page.status, 200);
  assert.equal(page.body.rows.length, 2);
  assert.equal(page.body.next, null);
  assert.equal(page.body.rows[0].id, paused);
  assert.equal(page.body.rows[0].changed, false);
  assert.equal(page.body.rows[0].basisRev, 5);
  assert.equal(page.body.meta.statuses.length, 8);

  const index = await http.get('/api/handovers');
  assert.equal(index.body.handovers[0].id, hid);
  assert.equal(index.body.handovers[0].total, 2);

  // 班后：接班人按实物结清暂停单
  const take = await http.post('/api/tickets/' + paused + '/take', 'take-1',
    { revision: 5, memo: '接班接管核对' });
  assert.equal(take.status, 200);
  const hand = await http.post('/api/tickets/' + paused + '/manual', 'hand-1',
    { revision: 6, kind: 'hand', unit: 'T01-1', memo: '接班交付苏打' });
  assert.equal(hand.status, 200);
  const short = await http.post('/api/tickets/' + paused + '/manual', 'short-1',
    { revision: 7, kind: 'short', unit: 'S01-1', memo: '接班确认米饼缺货' });
  assert.equal(short.status, 200);

  // 旧链接：冻结数字仍在，但出现更正提示
  const reopened = await http.get('/api/handovers/' + hid + '?after=0&limit=8');
  const pausedRow = reopened.body.rows.find(row => row.id === paused);
  assert.equal(pausedRow.changed, true);
  assert.equal(pausedRow.current, 'partial');
  assert.equal(pausedRow.revision, 5);
  assert.equal(reopened.body.rows.length, 2);

  const detail = await http.get('/api/handovers/' + hid + '/tickets/' + paused);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.snapshot.basis.memo, '设备 jam S01-1');
  assert.equal(detail.body.snapshot.totals.settled, 0);
  assert.equal(detail.body.live.status, 'partial');
  assert.equal(detail.body.delta.settled, 650);
  assert.equal(detail.body.delta.unpaid, 490);
  assert.deepEqual(detail.body.later.map(row => row.rev), [6, 7, 8]);
  assert.equal(detail.body.later[2].memo, '接班确认米饼缺货');

  // 班后新单不进入旧交接
  const late = await place(http, 'order-late', [{ sku: 'S02', quantity: 1 }]);
  const stillTwo = await http.get('/api/handovers/' + hid + '?after=0&limit=8');
  assert.equal(stillTwo.body.rows.length, 2);
  assert.ok(!stillTwo.body.rows.some(row => row.id === late));

  // 范围外单据 404
  const missing = await http.get('/api/handovers/' + hid + '/tickets/' + late);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'missing');

  // 分页参数校验
  const badLimit = await http.get('/api/handovers/' + hid + '?limit=99');
  assert.equal(badLimit.status, 400);
  const badId = await http.get('/api/handovers/H-nope');
  assert.equal(badId.status, 404);

  // 冻结分页：班后新增/变化不改变页内单据与顺序
  const half = await http.get('/api/handovers/' + hid + '?after=0&limit=1');
  assert.equal(half.body.rows.length, 1);
  assert.equal(half.body.rows[0].id, paused);
  assert.equal(half.body.next, 1);
  const second = await http.get('/api/handovers/' + hid + '?after=1&limit=1');
  assert.equal(second.body.rows[0].id, done);
  assert.equal(second.body.next, null);
  // 翻页期间班后再办一张单，分页结果不变
  const halfAgain = await http.get('/api/handovers/' + hid + '?after=0&limit=1');
  assert.deepEqual(halfAgain.body.rows.map(row => row.id), half.body.rows.map(row => row.id));
  assert.equal(halfAgain.body.meta.total, half.body.meta.total);

  // 错误输入
  const badCutoff = await http.post('/api/handovers', 'bad-1', { cutoff: 'nope', statuses: all });
  assert.equal(badCutoff.status, 400);
  assert.equal(badCutoff.body.code, 'cutoff');
});

test('交接文档持久化，重启后旧链接仍可打开且班后差额可解释', t => {
  const dir = mkdtempSync(join(tmpdir(), 'handover-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, 'counter.sqlite3');
  const first = createLedger(database, { clock: () => '2029-03-02T08:00:00.000Z' });
  const id = first.mutate('order', null, 'persist-order', {
    lines: [{ sku: 'T01', quantity: 1 }],
  }).reply.id;
  first.mutate('frame', id, 'pf1', { epoch: 1, seq: 1, kind: 'arm', unit: 'T01-1', memo: '拣取' });
  first.mutate('frame', id, 'pf2', { epoch: 1, seq: 2, kind: 'jam', unit: 'T01-1', memo: '暂停' });
  const created = first.handover('persist-handover', {
    cutoff: '2029-03-02T09:00:00.000Z', statuses: ['blocked'],
  });
  first.close();

  const restored = createLedger(database, { clock: () => '2029-03-02T12:00:00.000Z' });
  t.after(() => restored.close());
  const page = restored.handoverPage(created.reply.id, 0, 8);
  assert.equal(page.rows[0].id, id);
  assert.equal(page.rows[0].status, 'blocked');
  assert.equal(page.meta.counts.buckets.open, 1);

  restored.mutate('take', id, 'ptake', { revision: 3, memo: '接班接管' });
  restored.mutate('manual', id, 'pshort', { revision: 4, kind: 'short', unit: 'T01-1', memo: '接班缺货' });
  const detail = restored.handoverTicket(created.reply.id, id);
  assert.equal(detail.snapshot.basis.rev, 3);
  assert.equal(detail.live.status, 'empty');
  assert.equal(detail.delta.unpaid, 650);
  assert.deepEqual(detail.later.map(row => row.rev), [4, 5]);
});
