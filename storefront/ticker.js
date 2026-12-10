import { money, unitNames } from '../fulfillment/catalog.js';
import { action, anchor, badge, dom, heading, pane, paragraph, table } from './parts.js';
import { send } from './http.js';

const guidance = {
  waiting: '订单已锁定可售数量，正在等待拣取。',
  working: '请等待实际交付或根据提示取货。',
  blocked: '分拣暂时暂停，请等店员到场并核对已在托盘的商品。',
  manual: '店员正在按实物处理，保留已到托盘的商品。',
  complete: '商品已交付，清单和金额已确认。',
  partial: '已按实际取货金额结清，缺货件不计入结算。',
  empty: '订单没有实际交付，确认金额为零。',
  cancelled: '未启程的取货单已撤回，预留商品已释放。',
};

function contents(snapshot) {
  const tally = snapshot.totals;
  const lines = snapshot.lines.map(line => [
    line.title,
    Object.entries(line.counts).map(([state, count]) => unitNames[state] + ' ' + count + ' 件').join(' · '),
  ]);
  return [
    heading('取货进度', '取货单 ' + snapshot.id.slice(-8).toUpperCase(), badge(snapshot.status)),
    pane(paragraph(guidance[snapshot.status], snapshot.status === 'blocked'),
      table('实际去向', ['商品', '状态'], lines)),
    pane(dom('h2', {}, '办理金额'), dom('p', { 'data-total': 'settled' }, '已交付 ' + money(tally.settled)),
      dom('p', { 'data-total': 'unpaid' }, '未交付已结清 ' + money(tally.unpaid)),
      dom('p', {}, '尚待办理 ' + money(tally.open))),
  ];
}

export function show({ id, signal }) {
  const stream = new EventSource('/api/tickets/' + id + '/events');
  signal.addEventListener('abort', () => stream.close(), { once: true });
  const region = dom('div', {}, paragraph('正在连接本单交付状态…'));
  const alert = dom('div');
  const controls = dom('div', { class: 'actions' });
  let current;
  let busy = false;
  const withdrawal = action('撤回未拣取订单', { class: 'secondary' });

  withdrawal.addEventListener('click', async () => {
    if (!current || busy || stream.readyState !== EventSource.OPEN) return;
    busy = true;
    withdrawal.disabled = true;
    try {
      await send('tickets/' + id + '/cancel', { revision: current.revision, memo: '顾客撤回未拣取订单' });
    } catch (error) {
      if (!signal.aborted) alert.replaceChildren(paragraph(error.message, true));
    } finally {
      busy = false;
      withdrawal.disabled = stream.readyState !== EventSource.OPEN;
    }
  });

  stream.addEventListener('ticket', event => {
    const snapshot = JSON.parse(event.data);
    if (snapshot.id !== id || (current && current.revision > snapshot.revision)) return;
    current = snapshot;
    region.replaceChildren(...contents(snapshot));
    controls.replaceChildren(
      snapshot.status === 'waiting' ? withdrawal : null,
      anchor('返回选购', '#', 'action secondary'),
    );
    withdrawal.disabled = busy;
    alert.replaceChildren();
  });
  stream.addEventListener('error', () => {
    withdrawal.disabled = true;
    alert.replaceChildren(paragraph('连接暂不可用，正在重连；此前显示的是上次收到的状态。', true));
  });
  return [region, alert, controls];
}
