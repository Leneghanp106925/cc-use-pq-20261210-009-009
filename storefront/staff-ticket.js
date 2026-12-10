import { money, unitNames } from '../fulfillment/catalog.js';
import { ticketTotals } from '../fulfillment/shelf.js';
import { action, anchor, badge, dom, heading, pane, paragraph, table } from './parts.js';
import { get } from './http.js';
import { controlFor } from './staff-controls.js';

function staged(ticket) {
  const totals = ticketTotals(ticket.units);
  return pane(
    table('实物去向', ['商品单位', '品名', '原货位', '状态'], ticket.units.map(unit => [
      unit.id, unit.title, unit.bin, unitNames[unit.state],
    ])),
    dom('p', {}, '已交付 ' + money(totals.settled) + ' · 未交付已结清 ' + money(totals.unpaid)),
  );
}

function review(ticket, signal) {
  const out = dom('div', { 'aria-live': 'polite' });
  const show = action('展开交付复盘', { class: 'secondary' });
  show.addEventListener('click', async () => {
    show.disabled = true;
    out.replaceChildren(paragraph('正在读取交付轨迹…'));
    try {
      const { trace } = await import('./timeline-panel.js');
      if (signal.aborted) return;
      await trace(out, ticket.id, signal);
      if (!signal.aborted) show.remove();
    } catch (error) {
      if (!signal.aborted) out.replaceChildren(paragraph(error.message, true));
      show.disabled = false;
    }
  });
  return pane(dom('h2', {}, '现场复盘'),
    dom('div', { class: 'actions' }, show,
      anchor('下载交接凭据 CSV', '/api/tickets/' + ticket.id + '/proof.csv', 'action secondary')),
    out);
}

export async function show(context) {
  const { id, signal } = context;
  const ticket = await get('tickets/' + id, signal);
  const tag = dom('span', { 'data-revision': ticket.revision },
    badge(ticket.status), ' 版本 ' + ticket.revision + ' · 交接代 ' + ticket.epoch);
  return [
    heading('现场办理', '取货单 ' + id.slice(-8).toUpperCase(), tag),
    staged(ticket), controlFor(ticket, context), review(ticket, signal),
    anchor('返回待办', '#station'),
  ].filter(Boolean);
}
