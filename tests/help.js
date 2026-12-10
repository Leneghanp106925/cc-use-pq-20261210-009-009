import assert from 'node:assert/strict';
import { createLedger } from '../fulfillment/ledger.js';

export const normal = { lines: [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }] };

export function counter(t, path = ':memory:', options = {}) {
  const ledger = createLedger(path, options);
  t.after(() => ledger.close());
  return ledger;
}

export function purchase(ledger, key = 'one', cart = normal) {
  return ledger.mutate('order', null, key, cart).reply.id;
}

export function drive(ledger, id, kind, unit, more = {}) {
  const ticket = ledger.get(id);
  const payload = { seq: ticket.lastSeq + 1, epoch: ticket.epoch, kind, unit, memo: '现场 ' + kind, ...more };
  return ledger.mutate('frame', id, 'device-' + id + '-' + payload.seq, payload);
}

export function firstJam(ledger, id) {
  drive(ledger, id, 'arm', 'T01-1');
  drive(ledger, id, 'pick', 'T01-1');
  drive(ledger, id, 'arm', 'S01-1');
  const jam = drive(ledger, id, 'jam', 'S01-1');
  assert.equal(jam.reply.status, 'blocked');
  return jam;
}

export function operator(ledger, id, type, input = {}) {
  const revision = ledger.get(id).revision;
  return ledger.mutate(type, id, 'staff-' + id + '-' + revision, {
    revision, memo: '核对实际交付', ...input,
  });
}

export function stock(ledger, sku) {
  return ledger.inventory().find(item => item.sku === sku);
}
