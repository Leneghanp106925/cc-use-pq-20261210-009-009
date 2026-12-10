import { money } from '../fulfillment/catalog.js';
import { action, connectForm, dom, field, heading, pane, paragraph } from './parts.js';
import { get, send } from './http.js';

function goods(item) {
  const input = dom('input', { name: item.sku, type: 'number', value: 0, min: 0,
    max: Math.min(item.available, 6), disabled: !item.available });
  return dom('div', { class: 'tile' }, dom('h3', {}, item.title),
    dom('p', {}, money(item.cents) + ' · 可选 ' + item.available + ' 件'),
    field(item.title + '数量', input));
}

export async function showMenu({ signal, refresh }) {
  const { items } = await get('menu', signal);
  const costs = new Map(items.map(item => [item.sku, item.cents]));
  const categories = new Set(items.map(item => item.category));
  const status = dom('div', { 'aria-live': 'polite' });
  const estimate = dom('output', {}, '预计结算 ¥0.00');
  const buy = action('提交取货单', { type: 'submit' });
  const groups = [...categories].map(key => pane(dom('h2', {}, key),
    dom('div', { class: 'tiles' }, items.filter(item => item.category === key).map(goods))));
  const form = dom('form', {}, groups,
    dom('div', { class: 'actions' }, buy, estimate), status);
  function basket(data) {
    return [...data].filter(([, quantity]) => Number(quantity) > 0)
      .map(([sku, quantity]) => ({ sku, quantity: Number(quantity) }));
  }

  form.addEventListener('input', () => {
    const total = basket(new FormData(form)).reduce((sum, line) => sum + costs.get(line.sku) * line.quantity, 0);
    estimate.textContent = '预计结算 ' + money(total);
    status.replaceChildren();
  });
  connectForm(form, buy, async data => {
    const lines = basket(data);
    if (!lines.length) {
      status.replaceChildren(paragraph('请选择至少一件商品。', true));
      return;
    }
    try {
      const { id } = await send('tickets', { lines });
      if (!signal.aborted) location.hash = 'ticket/' + id;
    } catch (error) {
      if (signal.aborted) return;
      const retry = action('读取最新菜单', { class: 'secondary' });
      retry.addEventListener('click', refresh);
      status.replaceChildren(paragraph(error.message, true), retry);
    }
  });
  return [heading('当前可选商品', '确认实际取货后再核对模拟金额。'), form];
}
