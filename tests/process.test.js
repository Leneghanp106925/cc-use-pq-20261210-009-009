import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startingCatalog, assertCatalog } from '../fulfillment/catalog.js';
import { shelfState, ticketTotals } from '../fulfillment/shelf.js';
import { counter, drive, firstJam, normal, operator, purchase, stock } from './help.js';

test('完整人工结清保留已在托盘物品，迟到设备与实际缺货不会重复计入', t => {
  const ledger = counter(t);
  const id = purchase(ledger);
  assert.equal(stock(ledger, 'T01').available, 7);
  assert.equal(stock(ledger, 'S01').reserved, 1);
  const paused = firstJam(ledger, id);
  assert.equal(paused.reply.revision, 5);
  assert.equal(paused.customer.totals.tray, 1);
  assert.equal(paused.customer.totals.settled, 0);
  assert.equal(stock(ledger, 'T01').tray, 1);
  assert.equal(stock(ledger, 'S01').onShelf, 8);
  assert.equal(stock(ledger, 'S01').reserved, 1);
  assert.equal(ledger.station().counts.blocked, 1);
  const manual = operator(ledger, id, 'take', { memo: '盘点托盘和货架' });
  assert.equal(manual.reply.status, 'manual');
  assert.equal(ledger.get(id).epoch, 2);
  assert.deepEqual(ledger.get(id).units.map(unit => unit.state), ['tray', 'moving']);
  assert.throws(() => drive(ledger, id, 'pick', 'S01-1', { epoch: 1 }), { code: 'authority' });
  const handed = operator(ledger, id, 'manual', { kind: 'hand', unit: 'T01-1' });
  assert.equal(handed.customer.totals.settled, 650);
  const finished = operator(ledger, id, 'manual', { kind: 'short', unit: 'S01-1' });
  assert.equal(finished.reply.status, 'partial');
  assert.deepEqual(finished.customer.totals, {
    ordered: 1140, settled: 650, unpaid: 490, open: 0, tray: 0, collected: 1,
  });
  assert.equal(stock(ledger, 'T01').delivered, 1);
  assert.equal(stock(ledger, 'S01').missing, 1);
  assert.equal(stock(ledger, 'S01').available, 7);
  assert.equal(ledger.station().counts.closed, 1);
  assert.equal(ledger.station().counts.excluded, 490);
  assert.equal(ledger.trace(id, 0, 10).rows.length, 8);
});

test('一次只可拣一件，错序回执不修改结算或货架事实', t => {
  const ledger = counter(t);
  const id = purchase(ledger);
  assert.throws(() => drive(ledger, id, 'arm', 'T01-1', { seq: 2 }), { code: 'sequence' });
  assert.throws(() => drive(ledger, id, 'pick', 'T01-1'), { code: 'unit_state' });
  const arm = drive(ledger, id, 'arm', 'T01-1');
  assert.equal(arm.customer.totals.open, 1140);
  assert.equal(arm.reply.revision, 2);
  assert.throws(() => drive(ledger, id, 'arm', 'S01-1'), { code: 'busy' });
  assert.throws(() => drive(ledger, id, 'collect', 'T01-1'), { code: 'unit_state' });
  assert.equal(ledger.get(id).lastSeq, 1);
  const pick = drive(ledger, id, 'pick', 'T01-1');
  assert.equal(pick.customer.totals.tray, 1);
  const receipt = drive(ledger, id, 'collect', 'T01-1');
  assert.equal(receipt.customer.totals.settled, 650);
  drive(ledger, id, 'arm', 'S01-1');
  drive(ledger, id, 'pick', 'S01-1');
  assert.equal(drive(ledger, id, 'collect', 'S01-1').reply.status, 'complete');
  assert.equal(ledger.customer(id).totals.settled, 1140);
  assert.equal(ledger.trace(id, 0, 20).rows.length, 7);
});

test('同商品若干件各自有状态，结算按实际交付的件数对账', t => {
  const ledger = counter(t);
  const id = purchase(ledger, 'multi', { lines: [{ sku: 'T01', quantity: 3 }] });
  assert.deepEqual(ledger.get(id).units.map(row => row.id), ['T01-1', 'T01-2', 'T01-3']);
  drive(ledger, id, 'arm', 'T01-1');
  drive(ledger, id, 'pick', 'T01-1');
  drive(ledger, id, 'collect', 'T01-1');
  drive(ledger, id, 'arm', 'T01-2');
  drive(ledger, id, 'jam', 'T01-2');
  operator(ledger, id, 'take');
  assert.throws(() => operator(ledger, id, 'manual', { kind: 'hand', unit: 'T01-2' }), { code: 'unit_state' });
  operator(ledger, id, 'manual', { kind: 'stage', unit: 'T01-2' });
  operator(ledger, id, 'manual', { kind: 'hand', unit: 'T01-2' });
  operator(ledger, id, 'manual', { kind: 'short', unit: 'T01-3' });
  assert.deepEqual(ledger.customer(id).lines[0].counts, { delivered: 2, short: 1 });
  assert.equal(ledger.customer(id).totals.settled, 1300);
  assert.equal(stock(ledger, 'T01').onShelf, 5);
  assert.equal(stock(ledger, 'T01').missing, 1);
  assert.equal(stock(ledger, 'T01').delivered, 2);
});

test('只可撤回未拣取订单，撤回量可重新订购', t => {
  const ledger = counter(t);
  const id = purchase(ledger);
  const cancelled = operator(ledger, id, 'cancel');
  assert.equal(cancelled.reply.status, 'cancelled');
  assert.equal(cancelled.customer.totals.unpaid, 1140);
  assert.equal(stock(ledger, 'T01').available, 8);
  const second = purchase(ledger, 'more');
  drive(ledger, second, 'arm', 'T01-1');
  assert.throws(() => operator(ledger, second, 'cancel', { revision: 1 }), { code: 'revision' });
  assert.throws(() => operator(ledger, second, 'cancel'), { code: 'started' });
  assert.equal(ledger.get(second).status, 'working');
  assert.equal(ledger.station().counts.closed, 1);
});

test('全部缺失的结清单不会产生收入或重复释放实际缺失件', t => {
  const ledger = counter(t);
  const id = purchase(ledger);
  firstJam(ledger, id);
  operator(ledger, id, 'take');
  assert.throws(() => operator(ledger, id, 'manual', { kind: 'short', unit: 'T01-1' }), { code: 'unit_state' });
  const newId = purchase(ledger, 'single', { lines: [{ sku: 'T03', quantity: 1 }] });
  drive(ledger, newId, 'arm', 'T03-1');
  drive(ledger, newId, 'jam', 'T03-1');
  operator(ledger, newId, 'take');
  const reply = operator(ledger, newId, 'manual', { kind: 'short', unit: 'T03-1' });
  assert.equal(reply.reply.status, 'empty');
  assert.equal(reply.customer.totals.settled, 0);
  assert.equal(reply.customer.totals.unpaid, 720);
  assert.equal(stock(ledger, 'T03').available, 5);
});

test('货架和购物篮校验失败时不存在部分占用', t => {
  const ledger = counter(t);
  for (const [input, expected] of [
    [{}, 'lines'],
    [{ lines: [null] }, 'line'],
    [{ lines: [{ sku: 'T01', quantity: 0 }] }, 'number'],
    [{ lines: [{ sku: 'T01', quantity: 1.5 }] }, 'number'],
    [{ lines: [{ sku: 'T01', quantity: 2 }, { sku: 'T01', quantity: 1 }] }, 'duplicate'],
    [{ lines: [{ sku: 'T01', quantity: 6 }, { sku: 'T02', quantity: 6 }, { sku: 'T03', quantity: 1 }] }, 'basket_limit'],
    [{ lines: [{ sku: 'T01', quantity: 1 }, { sku: 'C01', quantity: 6 }] }, 'stock'],
    [{ lines: [{ sku: 'no', quantity: 1 }] }, 'sku'],
  ]) assert.throws(() => purchase(ledger, 'same', input), { code: expected });
  assert.equal(stock(ledger, 'T01').available, 8);
  assert.equal(ledger.station().tickets.length, 0);
  assert.ok(purchase(ledger, 'same', normal));
  assert.equal(stock(ledger, 'T01').available, 7);
});

test('快照派生可以发现货架溢出，即使各单看起来独立有效', t => {
  const base = startingCatalog();
  assert.throws(() => assertCatalog([...base, base[0]]), /货架编号重复/);
  assert.throws(() => assertCatalog([{ ...base[0], cents: 0 }]), /商品定义无效/);
  const ledger = counter(t);
  const id = purchase(ledger);
  const ticket = ledger.get(id);
  assert.throws(() => shelfState(base, Array.from({ length: 9 }, () => ticket)), /占用超出/);
  assert.deepEqual(ticketTotals(ticket.units), ledger.customer(id).totals);
  assert.equal(ledger.station().counts.waiting, 1);
});
