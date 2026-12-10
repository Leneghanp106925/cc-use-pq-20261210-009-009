import { ensure, integer } from './contract.js';

export function shelfState(catalog, tickets) {
  const index = new Map(catalog.map(item => [item.sku, { ...item, reserved: 0, moved: 0, missing: 0 }]));
  for (const ticket of tickets) {
    for (const unit of ticket.units) {
      const item = index.get(unit.sku);
      if (!item) throw new Error('未知库存去向 ' + unit.sku);
      if (unit.state === 'held' || unit.state === 'moving') item.reserved++;
      if (unit.state === 'tray' || unit.state === 'delivered') item.moved++;
      if (unit.state === 'short') item.missing++;
    }
  }
  for (const item of index.values()) {
    item.onShelf = item.stock - item.moved - item.missing;
    item.available = item.onShelf - item.reserved;
    if (item.available < 0) throw new Error('占用超出实际货架 ' + item.sku);
  }
  return index;
}

export function reserve(index, lines) {
  ensure(Array.isArray(lines) && lines.length >= 1 && lines.length <= 8, 'lines', '请选择 1 至 8 种商品');
  const seen = new Set();
  let total = 0;
  const units = [];
  for (const line of lines) {
    ensure(line && typeof line === 'object', 'line', '商品行格式有误');
    const item = index.get(line.sku);
    ensure(item, 'sku', '未找到商品');
    ensure(!seen.has(line.sku), 'duplicate', '同一商品请合并数量');
    seen.add(line.sku);
    const quantity = integer(line.quantity, '商品数量', 1, 6);
    total += quantity;
    ensure(total <= 12, 'basket_limit', '一次最多办理 12 件商品');
    ensure(item.available >= quantity, 'stock', item.title + '目前可售不足', 409,
      { sku: item.sku, available: item.available });
    for (let i = 1; i <= quantity; i++) {
      units.push({ id: item.sku + '-' + i, sku: item.sku, title: item.title, cents: item.cents, bin: item.bin, state: 'held' });
    }
  }
  return units;
}

export function ticketTotals(units) {
  const result = { ordered: 0, settled: 0, unpaid: 0, open: 0, tray: 0, collected: 0 };
  for (const unit of units) {
    result.ordered += unit.cents;
    if (unit.state === 'delivered') {
      result.settled += unit.cents;
      result.collected++;
    } else if (unit.state === 'short' || unit.state === 'voided') {
      result.unpaid += unit.cents;
    } else {
      result.open += unit.cents;
      if (unit.state === 'tray') result.tray++;
    }
  }
  return result;
}
