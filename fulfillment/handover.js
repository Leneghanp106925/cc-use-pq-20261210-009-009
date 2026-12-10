import { terminal } from './status.js';
import { ticketTotals } from './shelf.js';
import { shiftFigures } from './reconcile.js';

// 交接分组：已确认缺货 / 已交出 / 暂停未确认去向 / 其他在办
export const handoverGroups = ['short', 'delivered', 'blocked', 'open'];

export const groupNames = {
  short: '班结确认缺货',
  delivered: '已经交出',
  blocked: '暂停未确认去向',
  open: '其他在办',
};

export const filterStatuses = ['waiting', 'working', 'blocked', 'manual', 'closed'];

// 以班结时点为界，重放严格早于 cutoff 的现场记录，投影出当时的订单。
// 恰好等于 cutoff 时点办理的记录归后续班，不进入交接依据。
export function projectAt(ticket, rows, cutoff) {
  const before = rows.filter(row => row.at < cutoff);
  if (before.length === 0) return null;
  const units = ticket.units.map(unit => ({ ...unit, state: 'held' }));
  const unitIndex = new Map(units.map(unit => [unit.id, unit]));
  let status = 'waiting';
  let epoch = 1;
  let revision = 0;
  let reason;
  for (const row of before) {
    revision = row.rev;
    epoch = row.epoch;
    status = row.status;
    if (row.type === 'jam') reason = row.memo;
    if (row.unit) {
      const unit = unitIndex.get(row.unit);
      if (unit && row.after) unit.state = row.after;
    }
  }
  const projected = {
    ...ticket,
    revision,
    epoch,
    status,
    reason,
    authority: before.some(row => row.type === 'take') ? 'staff' : 'device',
    units,
  };
  projected.active = status === 'working' ? (units.find(unit => unit.state === 'moving')?.id ?? null) : null;
  return projected;
}

export function groupOf(projected) {
  if (projected.status === 'blocked' || projected.status === 'manual') return 'blocked';
  if (terminal.has(projected.status)) {
    return projected.units.some(unit => unit.state === 'short') ? 'short' : 'delivered';
  }
  return 'open';
}

function orderDateOf(firstRow) {
  return firstRow.at.slice(0, 10);
}

function keepByStatus(projected, statuses) {
  const key = terminal.has(projected.status) ? 'closed' : projected.status;
  return statuses.includes(key);
}

function compactUnit(unit) {
  return { id: unit.id, sku: unit.sku, title: unit.title, cents: unit.cents, state: unit.state };
}

// 冻结行只保留班结时点事实；班后更正由读取方按当前订单实时合并，绝不改写冻结依据。
export function handoverRow(projected, basis) {
  return {
    id: projected.id,
    group: groupOf(projected),
    status: projected.status,
    revision: projected.revision,
    summary: [...new Set(projected.units.map(unit => unit.title))].join('、'),
    units: projected.units.map(compactUnit),
    totals: ticketTotals(projected.units),
    basis: { rev: basis.rev, type: basis.type, memo: basis.memo, at: basis.at, totals: basis.totals },
  };
}

// 重开时合并班后实际办理：返回带 changed/current 的视图，冻结行本身保持不变。
export function withCurrent(frozen, current, later) {
  const row = { ...frozen, changed: current ? current.revision !== frozen.revision : false };
  if (current && current.revision !== frozen.revision) {
    row.current = {
      revision: current.revision,
      status: current.status,
      totals: ticketTotals(current.units),
      later: later.map(event => ({
        rev: event.rev, type: event.type, actor: event.actor, at: event.at, memo: event.memo,
        unit: event.unit, before: event.before, after: event.after, totals: event.totals,
      })),
      delta: ticketTotals(current.units).settled - frozen.totals.settled,
    };
  }
  return row;
}

// 依据当前全部订单、各班轨迹和班结时点，生成可重开的交接依据。
export function buildHandover({ id, memo, cutoff, from, to, statuses, loadRows, tickets }) {
  const entries = [];
  for (const ticket of tickets) {
    const rows = loadRows(ticket.id);
    const first = rows[0];
    if (!first || first.at >= cutoff) continue; // 班结后才建立的单不属于本班
    if (from && orderDateOf(first) < from) continue;
    if (to && orderDateOf(first) > to) continue;
    const projected = projectAt(ticket, rows, cutoff);
    if (!projected || !keepByStatus(projected, statuses)) continue;
    entries.push({ ticket, projected, rows });
  }
  const projectedTickets = entries.map(entry => entry.projected);
  const counts = shiftFigures(projectedTickets);
  const groups = Object.fromEntries(handoverGroups.map(key => [key, 0]));
  for (const entry of entries) groups[groupOf(entry.projected)]++;
  const handoverTickets = entries.map(({ projected, rows }) =>
    handoverRow(projected, rows.filter(row => row.at < cutoff).at(-1)));
  return {
    id,
    memo,
    cutoff,
    from: from ?? null,
    to: to ?? null,
    statuses: [...statuses],
    groups,
    counts,
    createdAt: new Date().toISOString(),
    tickets: handoverTickets,
  };
}

