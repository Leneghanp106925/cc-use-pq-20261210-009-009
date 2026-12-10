import { terminal } from './process.js';
import { shelfState, ticketTotals } from './shelf.js';

export function shiftFigures(tickets) {
  const counts = { waiting: 0, working: 0, blocked: 0, manual: 0, closed: 0, inTray: 0, settled: 0, excluded: 0 };
  for (const ticket of tickets) {
    if (terminal.has(ticket.status)) counts.closed++;
    else counts[ticket.status]++;
    const tally = ticketTotals(ticket.units);
    counts.inTray += tally.tray;
    counts.settled += tally.settled;
    counts.excluded += tally.unpaid;
  }
  return counts;
}

export function stockProof(catalog, tickets) {
  const shelf = [...shelfState(catalog, tickets).values()];
  const trays = new Map();
  for (const ticket of tickets) {
    for (const unit of ticket.units) {
      if (unit.state === 'tray') trays.set(unit.sku, (trays.get(unit.sku) ?? 0) + 1);
    }
  }
  return shelf.map(item => {
    const tray = trays.get(item.sku) ?? 0;
    const delivered = item.moved - tray;
    return {
      sku: item.sku, title: item.title, bin: item.bin, onShelf: item.onShelf, reserved: item.reserved,
      available: item.available, tray, delivered, missing: item.missing,
    };
  });
}
