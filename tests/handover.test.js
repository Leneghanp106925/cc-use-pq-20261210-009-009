import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildHandover, groupOf, projectAt, withCurrent } from '../fulfillment/handover.js';
import { handoverInput, handoverId, listQuery } from '../fulfillment/handover-guard.js';
import { counter, drive, firstJam, normal, operator, purchase } from './help.js';

function rowsOf(ledger, id) {
  return ledger.trace(id, 0, 1_000_000).rows;
}

// 每条现场记录独占一个时间戳，便于精确验证班结时点边界。
function tickingCounter(t) {
  let mark = Date.UTC(2028, 3, 3, 10);
  return counter(t, ':memory:', { clock: () => new Date(mark += 1000).toISOString() });
}

test('班结投影严格以 cutoff 为界，恰好该时点的记录归后续班', t => {
  const ledger = tickingCounter(t);
  const id = purchase(ledger);
  firstJam(ledger, id);
  const rows = rowsOf(ledger, id);
  const jam = rows.find(row => row.type === 'jam');
  // cutoff 等于 jam 时点：jam 不进入班结依据，订单仍是 working
  const atBoundary = projectAt(ledger.get(id), rows, jam.at);
  assert.equal(atBoundary.status, 'working');
  assert.equal(atBoundary.revision, jam.rev - 1);
  assert.deepEqual(atBoundary.units.map(unit => unit.state), ['tray', 'moving']);
  // cutoff 晚一毫秒：jam 进入，订单为 blocked
  const after = projectAt(ledger.get(id), rows, new Date(Date.parse(jam.at) + 1).toISOString());
  assert.equal(after.status, 'blocked');
  assert.equal(after.revision, jam.rev);
  assert.equal(after.reason, jam.memo);
  // cutoff 早于或等于首条记录：该单不属于本班
  assert.equal(projectAt(ledger.get(id), rows, rows[0].at), null);
});

test('缺货、已交出、暂停未确认去向三类在交接中分开计数', t => {
  const ledger = counter(t);
  const shortId = purchase(ledger, 'short', { lines: [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }] });
  firstJam(ledger, shortId);
  operator(ledger, shortId, 'take', { memo: '接管' });
  operator(ledger, shortId, 'manual', { kind: 'hand', unit: 'T01-1', memo: '交付' });
  operator(ledger, shortId, 'manual', { kind: 'short', unit: 'S01-1', memo: '缺货' });
  const doneId = purchase(ledger, 'done', { lines: [{ sku: 'T02', quantity: 1 }] });
  drive(ledger, doneId, 'arm', 'T02-1');
  drive(ledger, doneId, 'pick', 'T02-1');
  drive(ledger, doneId, 'collect', 'T02-1');
  const blockedId = purchase(ledger, 'blocked', { lines: [{ sku: 'T03', quantity: 1 }] });
  drive(ledger, blockedId, 'arm', 'T03-1');
  drive(ledger, blockedId, 'jam', 'T03-1');
  const cutoff = '2030-01-01T00:00:00.000Z';
  const handover = buildHandover({
    id: 'H-test', memo: '夜班', cutoff, from: null, to: null,
    statuses: ['waiting', 'working', 'blocked', 'manual', 'closed'],
    loadRows: key => rowsOf(ledger, key), tickets: ledger.station().tickets.map(row => ledger.get(row.id)),
  });
  assert.deepEqual(handover.groups, { short: 1, delivered: 1, blocked: 1, open: 0 });
  const byId = Object.fromEntries(handover.tickets.map(row => [row.id, row]));
  assert.equal(groupOf(byId[shortId]), 'short');
  assert.equal(groupOf(byId[doneId]), 'delivered');
  assert.equal(groupOf(byId[blockedId]), 'blocked');
  assert.equal(handover.counts.closed, 2);
  assert.equal(handover.counts.blocked, 1);
  assert.equal(handover.counts.settled, 650 + 580);
  assert.equal(handover.counts.excluded, 490);
});

test('重开交接时班后变化只生成更正，冻结依据与金额不变', t => {
  const ledger = tickingCounter(t);
  const id = purchase(ledger);
  firstJam(ledger, id);
  const rows = rowsOf(ledger, id);
  const jam = rows.find(row => row.type === 'jam');
  const cutoff = new Date(Date.parse(jam.at) + 1).toISOString();
  const handover = buildHandover({
    id: 'H-freeze', memo: '夜班', cutoff, from: null, to: null,
    statuses: ['waiting', 'working', 'blocked', 'manual', 'closed'],
    loadRows: key => rowsOf(ledger, key), tickets: [ledger.get(id)],
  });
  const frozen = handover.tickets[0];
  assert.equal(frozen.status, 'blocked');
  assert.equal(frozen.totals.settled, 0);
  // 接班人之后按实物结清
  operator(ledger, id, 'take', { memo: '接班人接管' });
  operator(ledger, id, 'manual', { kind: 'hand', unit: 'T01-1', memo: '接班人交付' });
  operator(ledger, id, 'manual', { kind: 'short', unit: 'S01-1', memo: '接班人缺货' });
  const later = rowsOf(ledger, id).filter(row => row.at >= cutoff);
  const merged = withCurrent(frozen, ledger.get(id), later);
  assert.equal(merged.changed, true);
  assert.equal(merged.status, 'blocked'); // 冻结状态不变
  assert.equal(merged.totals.settled, 0); // 冻结金额不变
  assert.equal(merged.current.status, 'partial');
  assert.equal(merged.current.delta, 650);
  assert.deepEqual(merged.current.later.map(row => row.type), ['take', 'hand', 'short']);
  // 无班后变化时不附 current
  const quiet = withCurrent(frozen, { ...ledger.get(id), revision: frozen.revision }, []);
  assert.equal(quiet.changed, false);
  assert.equal(quiet.current, undefined);
});

test('日期范围与状态筛选随交接冻结，且输入有校验', () => {
  assert.equal(handoverInput({ cutoff: '2030-01-01T00:00:00.000Z' }).memo, '班次交接');
  assert.throws(() => handoverInput({ cutoff: 'bad' }), { code: 'handover' });
  assert.throws(() => handoverInput({ cutoff: '2030-01-01T00:00:00.000Z', from: '2030-01-05', to: '2030-01-01' }),
    { code: 'handover' });
  assert.throws(() => handoverInput({ cutoff: '2030-01-01T00:00:00.000Z', statuses: ['nope'] }),
    { code: 'handover' });
  const ok = handoverInput({ cutoff: '2030-01-01T00:00:00.000Z', statuses: ['blocked', 'closed'] });
  assert.deepEqual(ok.statuses, ['blocked', 'closed']);
  assert.equal(handoverId('H-abc-123'), 'H-abc-123');
  assert.throws(() => handoverId('X-1'), { code: 'handover' });
  assert.throws(() => handoverId('H-坏'), { code: 'token' });
  assert.deepEqual(listQuery(new URLSearchParams('offset=12&limit=4')), { offset: 12, limit: 4 });
  assert.throws(() => listQuery(new URLSearchParams('limit=999')), { code: 'number' });
});

test('交接持久化后可重开，分页名单不随后续订单重复或消失', t => {
  const ledger = counter(t);
  const first = purchase(ledger, 'one', normal);
  const second = purchase(ledger, 'two', { lines: [{ sku: 'T03', quantity: 1 }] });
  const cutoff = '2030-01-01T00:00:00.000Z';
  const created = ledger.createHandover({ cutoff, memo: '持久化', statuses: ['waiting'] });
  assert.equal(created.total, 2);
  const page1 = ledger.handoverPage(created.id, 0, 1);
  assert.equal(page1.tickets.length, 1);
  assert.equal(page1.next, 1);
  const page2 = ledger.handoverPage(created.id, 1, 1);
  assert.deepEqual([...page1.tickets, ...page2.tickets].map(row => row.id).sort(), [first, second].sort());
  assert.equal(page2.next, null);
  // 班后再下单，不影响既有交接名单
  purchase(ledger, 'three', { lines: [{ sku: 'S02', quantity: 1 }] });
  const again = ledger.handoverPage(created.id, 0, 100);
  assert.equal(again.total, 2);
  const summaries = ledger.handoverSummaries();
  assert.equal(summaries[0].total, 2);
  assert.equal(summaries[0].memo, '持久化');
  const outsider = 'D-' + 'f'.repeat(36);
  assert.throws(() => ledger.handoverTicket(created.id, outsider), { code: 'missing' });
  const detail = ledger.handoverTicket(created.id, first);
  assert.equal(detail.frozen.id, first);
  assert.ok(detail.basis.length >= 1);
});
