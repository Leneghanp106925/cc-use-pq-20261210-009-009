import { ticketTotals } from './shelf.js';
import { eventNames } from './catalog.js';

export function ticketCard(ticket) {
  const grouped = new Map();
  for (const unit of ticket.units) {
    const row = grouped.get(unit.sku) ?? { sku: unit.sku, title: unit.title, counts: {} };
    row.counts[unit.state] = (row.counts[unit.state] ?? 0) + 1;
    grouped.set(unit.sku, row);
  }
  const visible = {
    id: ticket.id, revision: ticket.revision, status: ticket.status,
    attendant: ticket.authority === 'staff', lines: [...grouped.values()],
    totals: ticketTotals(ticket.units),
  };
  return visible;
}

export function traceRow(ticket, event, recordedAt) {
  return {
    rev: ticket.revision, epoch: ticket.epoch, status: ticket.status,
    ...event, totals: ticketTotals(ticket.units), at: recordedAt,
  };
}

export function stationRow(ticket) {
  return {
    id: ticket.id, status: ticket.status, revision: ticket.revision, lines: ticket.units.length,
    collected: ticket.units.filter(unit => unit.state === 'delivered').length,
    summary: [...new Set(ticket.units.map(unit => unit.title))].join('、'),
  };
}

function csvField(value) {
  const plain = String(value ?? '');
  const escaped = typeof value === 'string' && /^[\s]*[=+@-]/.test(plain) ? "'" + plain : plain;
  return '"' + escaped.replaceAll('"', '""') + '"';
}

export function csv(id, rows) {
  return '\ufeff' + [
    ['取货单', id],
    ['版本', '发生时间', '办理方', '代次', '设备序号', '事件', '实物', '原去向', '新去向', '现场记录', '已交付金额（分）'],
    ...rows.map(row => [row.rev, row.at, row.actor, row.epoch, row.seq, eventNames[row.type],
      row.unit, row.before, row.after, row.memo, row.totals.settled]),
  ].map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}
