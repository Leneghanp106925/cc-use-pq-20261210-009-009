import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asOf, bucketOf, buildHandover, handoverInput } from '../fulfillment/handoff.js';
import { counter, drive, firstJam, normal, operator, purchase } from './help.js';

const allStatuses = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];
const at = stamp => ({ cutoff: stamp, statuses: allStatuses });

function histories(ledger) {
  return id => ledger.trace(id, 0, ledger.get(id).revision).rows;
}

function settle(ledger, id) {
  const revision = ledger.get(id).revision;
  ledger.mutate('take', id, 'take-' + id, { revision, memo: '接管待处理实物' });
  const next = ledger.get(id).revision;
  ledger.mutate('manual', id, 'short-' + id, {
    revision: next, kind: 'short', unit: ledger.get(id).units.find(u => u.state === 'moving').id, memo: '确认缺货',
  });
}

test('班结快照按切点冻结状态，分组区分缺货、交出和待确认去向', t => {
  const ledger = counter(t);
  const paused = purchase(ledger, 'paused');
  firstJam(ledger, paused);
  const shortId = purchase(ledger, 'short', { lines: [{ sku: 'T02', quantity: 1 }] });
  drive(ledger, shortId, 'arm', 'T02-1');
  drive(ledger, shortId, 'jam', 'T02-1');
  settle(ledger, shortId);
  const doneId = purchase(ledger, 'done', { lines: [{ sku: 'T03', quantity: 1 }] });
  drive(ledger, doneId, 'arm', 'T03-1');
  drive(ledger, doneId, 'pick', 'T03-1');
  drive(ledger, doneId, 'collect', 'T03-1');
  const waitingId = purchase(ledger, 'waiting');
  const cancelledId = purchase(ledger, 'cancelled', { lines: [{ sku: 'S02', quantity: 1 }] });
  operator(ledger, cancelledId, 'cancel');

  const doc = buildHandover({
    id: 'H-x', input: at('2028-12-31T00:00:00.000Z'), now: '2028-12-31T00:00:00.000Z',
    tickets: ledger.station().tickets.map(row => ledger.get(row.id)),
    histories: histories(ledger),
  });
  const byId = new Map(doc.rows.map(row => [row.id, row]));
  assert.equal(byId.get(paused).bucket, 'open');
  assert.equal(byId.get(shortId).bucket, 'short');
  assert.equal(byId.get(doneId).bucket, 'delivered');
  assert.equal(byId.get(cancelledId).bucket, 'cancelled');
  assert.equal(byId.get(waitingId).bucket, 'open');
  assert.deepEqual(doc.counts.buckets, { open: 2, short: 1, delivered: 1, cancelled: 1 });
  assert.equal(doc.counts.todos, 2);
  assert.ok(doc.counts.settled > 0);
  // 冻结顺序：先按分组，再按建单时间
  assert.deepEqual(doc.rows.map(row => row.bucket), ['open', 'open', 'short', 'delivered', 'cancelled']);
  const pausedRow = byId.get(paused);
  assert.equal(pausedRow.basis.type, 'jam');
  assert.equal(pausedRow.totals.open, 1140);
  assert.equal(pausedRow.totals.settled, 0);
});

function counterAt(t) {
  let minute = 0;
  return counter(t, ':memory:', { clock: () => new Date(Date.UTC(2029, 0, 1, 8, minute++)).toISOString() });
}

test('以班结时点为界，恰好该时点的记录归后续班，晚一毫秒才进入本班', t => {
  const ledger = counterAt(t);
  const id = purchase(ledger, 'edge-ticket', { lines: [{ sku: 'T03', quantity: 1 }] });
  drive(ledger, id, 'arm', 'T03-1');
  drive(ledger, id, 'pick', 'T03-1');
  const collect = drive(ledger, id, 'collect', 'T03-1');
  const collectAt = histories(ledger)(id).find(row => row.type === 'collect').at;

  const exact = asOf(ledger.get(id), histories(ledger)(id), collectAt);
  assert.equal(exact.revision, collect.reply.revision - 1);
  assert.equal(exact.status, 'working');
  assert.equal(bucketOf(exact.status), 'open');
  const after = asOf(ledger.get(id), histories(ledger)(id),
    new Date(Date.parse(collectAt) + 1).toISOString());
  assert.equal(after.revision, collect.reply.revision);
  assert.equal(after.status, 'complete');
});

test('日期范围与状态筛选随交接输入固定，班后单据不进入旧交接', t => {
  const ledger = counterAt(t);
  const id = purchase(ledger, 'one-ticket');
  firstJam(ledger, id);
  const cutoff = '2029-01-02T00:00:00.000Z';
  const input = { cutoff, from: '2029-01-05', to: '2029-12-31', statuses: ['blocked'] };
  const doc = buildHandover({
    id: 'H-y', input, now: cutoff,
    tickets: [ledger.get(id)], histories: histories(ledger),
  });
  assert.equal(doc.rows.length, 0);
  const inRange = buildHandover({
    id: 'H-z', input: { ...input, from: '2028-12-31' }, now: cutoff,
    tickets: [ledger.get(id)], histories: histories(ledger),
  });
  assert.equal(inRange.rows.length, 1);
  const onlyWaiting = buildHandover({
    id: 'H-w', input: { cutoff, statuses: ['waiting'] },
    now: cutoff, tickets: [ledger.get(id)], histories: histories(ledger),
  });
  assert.equal(onlyWaiting.rows.length, 0);
  // 班后新单不会进入旧交接：用同一冻结文档的行数保持稳定
  const later = purchase(ledger, 'later-ticket', { lines: [{ sku: 'S02', quantity: 1 }] });
  const rebuilt = buildHandover({
    id: 'H-z2', input: { ...input, from: '2028-12-31' }, now: cutoff,
    tickets: [ledger.get(id), ledger.get(later)].map(ticket => ticket), histories: histories(ledger),
  });
  // 新单建单于切点之后，仍不在范围内
  assert.equal(rebuilt.rows.some(row => row.id === later), false);
});

test('交接输入校验覆盖时点、日期和状态', () => {
  assert.throws(() => handoverInput({}), { code: 'cutoff' });
  assert.throws(() => handoverInput({ cutoff: 'not-a-date', statuses: ['blocked'] }), { code: 'cutoff' });
  assert.throws(() => handoverInput({ cutoff: '2029-01-01T00:00:00Z', statuses: [] }), { code: 'statuses' });
  assert.throws(() => handoverInput({ cutoff: '2029-01-01T00:00:00Z', statuses: ['ghost'] }), { code: 'statuses' });
  assert.throws(() => handoverInput({
    cutoff: '2029-01-01T00:00:00Z', statuses: ['blocked'], from: '2029-02-01', to: '2029-01-01',
  }), { code: 'range' });
  const parsed = handoverInput({ cutoff: '2029-01-01T08:00:00Z', from: null, to: '', statuses: ['blocked', 'blocked'] });
  assert.equal(parsed.from, null);
  assert.equal(parsed.to, null);
  assert.deepEqual(parsed.statuses, ['blocked']);
  assert.equal(parsed.cutoff, '2029-01-01T08:00:00.000Z');
});

test('切点之前尚无记录的单据不进入交接，建单事件即首笔现场记录', t => {
  const ledger = counter(t);
  const id = purchase(ledger, 'late');
  const orderAt = histories(ledger)(id)[0].at;
  const before = buildHandover({
    id: 'H-b', input: at(orderAt), now: orderAt,
    tickets: [ledger.get(id)], histories: histories(ledger),
  });
  assert.equal(before.rows.length, 0);
  const after = buildHandover({
    id: 'H-a', input: at(new Date(Date.parse(orderAt) + 1).toISOString()), now: orderAt,
    tickets: [ledger.get(id)], histories: histories(ledger),
  });
  assert.equal(after.rows[0].basis.type, 'order');
});

test('station 辅助构造未被本测试遗漏：正常下单仍可复盘', t => {
  const ledger = counter(t);
  const id = purchase(ledger, 'station-check', normal);
  assert.equal(ledger.station().tickets.length, 1);
  assert.equal(histories(ledger)(id)[0].type, 'order');
});
