import { money } from '../fulfillment/catalog.js';
import { action, anchor, badge, dom, heading, pane, paragraph, table } from './parts.js';
import { get } from './http.js';
function proof(signal) {
  const hold = dom('div', { 'aria-live': 'polite' });
  const open = action('核对货架与托盘', { class: 'secondary' });
  open.addEventListener('click', async () => {
    open.disabled = true;
    hold.replaceChildren(paragraph('正在核对实物分布…'));
    try {
      const { rows } = await get('inventory', signal);
      if (signal.aborted) return;
      hold.replaceChildren(table('当前实物分布', ['商品', '货位', '仍在货架', '预留', '可售', '托盘', '已交付', '缺失'],
        rows.map(item => [item.title, item.bin, item.onShelf.toString(), item.reserved.toString(),
          item.available.toString(), item.tray.toString(), item.delivered.toString(), item.missing.toString()])));
      open.textContent = '刷新实物分布';
    } catch (error) {
      if (!signal.aborted) hold.replaceChildren(paragraph(error.message, true));
    } finally {
      open.disabled = false;
    }
  });
  return pane(dom('h2', {}, '货架核对'), open, hold);
}

function summary(counts) {
  return pane(dom('h2', {}, '当前班次'),
    dom('p', {}, '待拣取 ' + counts.waiting + ' 单 · 办理中 ' + counts.working + ' 单 · 暂停 ' + counts.blocked
      + ' 单 · 接管 ' + counts.manual + ' 单 · 已结清 ' + counts.closed + ' 单'),
    dom('p', {}, '托盘 ' + counts.inTray + ' 件 · 已交付 ' + money(counts.settled) + ' · 未交付结清 ' + money(counts.excluded)));
}

function handoverEntry() {
  return pane(dom('h2', {}, '班次交接'),
    dom('p', {}, '按选定的班结时点冻结当班单据，分成缺货已结清、已经交出和待确认去向，生成可重新打开的交接链接。'),
    dom('div', { class: 'actions' }, anchor('进入班次交接', '#handovers', 'action secondary')));
}

export async function show({ signal }) {
  const { tickets, counts } = await get('station', signal);
  const rows = tickets.map(ticket => [
    ticket.id.slice(-8).toUpperCase(), ticket.summary, ticket.lines.toString(),
    ticket.collected.toString(), badge(ticket.status), anchor('现场办理', '#job/' + ticket.id),
  ]);
  return [
    heading('店员工作台', '核对设备进度和实际交付托盘。'),
    summary(counts),
    rows.length ? pane(table('本店取货单', ['单号', '商品', '件数', '已取货', '进度', '办理'], rows))
      : paragraph('还没有需要办理的订单。'),
    handoverEntry(),
    proof(signal),
  ];
}
