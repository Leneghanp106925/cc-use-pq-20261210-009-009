import { ensure } from './contract.js';
import { shiftFigures } from './reconcile.js';
import { ticketTotals } from './shelf.js';
import { terminal } from './process.js';

export const handoverStatuses = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];

const bucketRank = { open: 0, short: 1, delivered: 2, cancelled: 3 };

export function bucketOf(status) {
  if (status === 'complete') return 'delivered';
  if (status === 'partial' || status === 'empty') return 'short';
  if (status === 'cancelled') return 'cancelled';
  return 'open';
}

export function handoverInput(input) {
  ensure(input && typeof input === 'object' && !Array.isArray(input), 'json', '此处需要一个 JSON 对象');
  ensure(typeof input.cutoff === 'string' && input.cutoff.trim(), 'cutoff', '请选择班结时点');
  const cutoffStamp = Date.parse(input.cutoff);
  ensure(Number.isFinite(cutoffStamp), 'cutoff', '班结时点格式无效');
  const cutoff = new Date(cutoffStamp).toISOString();

  function dayBound(value, label, end) {
    if (value == null || value === '') return null;
    ensure(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'range', label + ' 需为 YYYY-MM-DD 日期');
    const stamp = Date.parse(value + (end ? 'T23:59:59.999Z' : 'T00:00:00.000Z'));
    ensure(Number.isFinite(stamp), 'range', label + ' 日期无效');
    return new Date(stamp).toISOString();
  }
  const from = dayBound(input.from, '起始日期', false);
  const to = dayBound(input.to, '结束日期', true);
  ensure(!from || !to || from <= to, 'range', '起始日期不能晚于结束日期');

  ensure(Array.isArray(input.statuses) && input.statuses.length >= 1 && input.statuses.length <= handoverStatuses.length,
    'statuses', '请至少选择一个班结状态');
  const statuses = [...new Set(input.statuses)];
  ensure(statuses.every(status => handoverStatuses.includes(status)), 'statuses', '包含无法识别的班结状态');
  return { cutoff, from, to, statuses };
}

// 严格以班结时点为界：at < cutoff 的现场记录才属于本班；
// 恰好在该时点办理的记录留给后续班，不进入快照。
export function asOf(ticket, history, cutoff) {
  const included = history.filter(row => row.at < cutoff);
  if (included.length === 0) return null;
  const units = ticket.units.map(unit => ({ ...unit, state: 'held' }));
  for (const row of included) {
    if (row.type === 'cancel') {
      for (const unit of units) unit.state = 'voided';
      continue;
    }
    if (!row.unit) continue;
    const unit = units.find(item => item.id === row.unit);
    if (unit) unit.state = row.after;
  }
  const basis = included.at(-1);
  return {
    id: ticket.id,
    orderAt: history[0].at,
    revision: basis.rev,
    status: basis.status,
    epoch: basis.epoch,
    units,
    totals: basis.totals,
    basis: {
      rev: basis.rev, type: basis.type, at: basis.at, memo: basis.memo,
      status: basis.status, epoch: basis.epoch, seq: basis.seq ?? null, totals: basis.totals,
    },
  };
}

function handoverCounts(rows) {
  const buckets = { open: 0, short: 0, delivered: 0, cancelled: 0 };
  for (const row of rows) buckets[row.bucket]++;
  return { buckets, ...shiftFigures(rows), todos: buckets.open };
}

export function buildHandover({ id, input, now, tickets, histories }) {
  const { cutoff, from, to, statuses } = handoverInput(input);
  const rows = [];
  for (const ticket of tickets) {
    const history = histories(ticket.id);
    const snapshot = asOf(ticket, history, cutoff);
    if (!snapshot) continue;
    if (from && snapshot.orderAt < from) continue;
    if (to && snapshot.orderAt > to) continue;
    if (!statuses.includes(snapshot.status)) continue;
    const bucket = bucketOf(snapshot.status);
    rows.push({
      ...snapshot,
      bucket,
      terminal: terminal.has(snapshot.status),
      lines: snapshot.units.length,
      collected: snapshot.units.filter(unit => unit.state === 'delivered').length,
      summary: [...new Set(snapshot.units.map(unit => unit.title))].join('、'),
    });
  }
  rows.sort((a, b) =>
    (bucketRank[a.bucket] - bucketRank[b.bucket]) || a.orderAt.localeCompare(b.orderAt) || a.id.localeCompare(b.id));
  return {
    id, cutoff, from, to, statuses, createdAt: now,
    rows, counts: handoverCounts(rows),
  };
}

export function handoverMeta(doc) {
  return {
    id: doc.id, cutoff: doc.cutoff, from: doc.from, to: doc.to,
    statuses: doc.statuses, createdAt: doc.createdAt,
    total: doc.rows.length, counts: doc.counts,
  };
}

// 列表页只投影首屏所需字段，保持旧交接链接冷开时业务响应足够小。
export function handoverRowView(row, live) {
  return {
    id: row.id, bucket: row.bucket, status: row.status, revision: row.revision,
    lines: row.lines, collected: row.collected, summary: row.summary,
    totals: { settled: row.totals.settled, unpaid: row.totals.unpaid, open: row.totals.open },
    basisRev: row.basis.rev,
    changed: live ? live.revision !== row.revision : false,
    current: live ? live.status : null,
  };
}

export function handoverTicketView(doc, ticketId, live, laterRows) {
  const snapshot = doc.rows.find(row => row.id === ticketId);
  ensure(snapshot, 'missing', '该取货单不在本次交接范围内', 404);
  const view = {
    cutoff: doc.cutoff,
    filters: { from: doc.from, to: doc.to, statuses: doc.statuses },
    snapshot,
    live: null,
    later: [],
    delta: null,
  };
  if (!live) return view;
  const current = ticketTotals(live.units);
  view.live = { revision: live.revision, status: live.status, totals: current };
  view.later = laterRows.map(row => ({
    rev: row.rev, type: row.type, at: row.at, memo: row.memo,
    status: row.status, seq: row.seq ?? null, totals: row.totals,
  }));
  view.delta = {
    settled: current.settled - snapshot.totals.settled,
    unpaid: current.unpaid - snapshot.totals.unpaid,
    open: current.open - snapshot.totals.open,
  };
  return view;
}
