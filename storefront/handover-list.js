import { filterStatuses } from '../fulfillment/handover.js';
import { action, dom, field, heading, pane, paragraph, table } from './parts.js';
import { get, send } from './http.js';
import { countsCard, filterText, stampText } from './handover-shared.js';

function localStamp(date) {
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function createCard(signal) {
  const cutoff = dom('input', { name: 'cutoff', type: 'datetime-local', step: 1, required: true,
    value: localStamp(new Date()) });
  const from = dom('input', { name: 'from', type: 'date' });
  const to = dom('input', { name: 'to', type: 'date' });
  const memo = dom('input', { name: 'memo', maxlength: 120, placeholder: '如：夜班交接', required: true });
  const checks = dom('div', { class: 'form' }, filterStatuses.map(status =>
    dom('label', { class: 'check' }, dom('input', { type: 'checkbox', name: 'status', value: status, checked: true }),
      filterText([status]))));
  const submit = action('生成交接视图', { type: 'submit' });
  const feedback = dom('div', { 'aria-live': 'polite' });
  const form = dom('form', {},
    field('班结时点（该时点办理的记录归后续班）', cutoff),
    dom('div', { class: 'form' }, field('起始日期（可选）', from), field('结束日期（可选）', to)),
    field('交接说明', memo),
    dom('fieldset', {}, dom('legend', {}, '随链接还原的状态筛选'), checks),
    dom('div', { class: 'actions' }, submit), feedback);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const data = new FormData(form);
      const stamp = data.get('cutoff');
      const body = {
        cutoff: new Date(stamp).toISOString(),
        memo: data.get('memo') || '班次交接',
        statuses: data.getAll('status'),
      };
      if (data.get('from')) body.from = data.get('from');
      if (data.get('to')) body.to = data.get('to');
      const handover = await send('handovers', body);
      if (!signal.aborted) location.hash = 'handover/' + handover.id;
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(paragraph(error.message, true));
      submit.disabled = false;
    }
  });
  return pane(dom('h2', {}, '发起本班交接'),
    paragraph('按选定的班结时点冻结数量、待办和每笔现场凭据；接班人可用生成的链接重开。'), form);
}

function historyCard(rows) {
  if (!rows.length) return pane(dom('h2', {}, '历史交接'), paragraph('还没有生成过交接视图。'));
  return pane(dom('h2', {}, '历史交接'),
    table('可重开的交接', ['说明', '班结时点', '日期范围', '状态筛选', '单数', '打开'],
      rows.map(item => [
        item.memo,
        stampText(item.cutoff),
        item.from || item.to ? ((item.from ?? '最早') + ' 至 ' + (item.to ?? '最晚')) : '全部日期',
        filterText(item.statuses),
        String(item.total),
        anchor('重开交接视图', '#handover/' + item.id),
      ])));
}

export async function show({ signal }) {
  const { handovers } = await get('handovers', signal);
  const latest = handovers[0];
  const blocks = [
    heading('班次交接', '冻结班结时点的订单与现场凭据，供接班人重开核对。'),
    createCard(signal),
  ];
  if (latest) {
    blocks.push(pane(dom('h2', {}, '最近一次班结数量'),
      dom('p', {}, latest.memo + ' · ' + stampText(latest.cutoff)),
      countsCard(latest.counts),
      dom('div', { class: 'actions' }, anchor('打开最近交接', '#handover/' + latest.id, 'action secondary'))));
  }
  blocks.push(historyCard(handovers));
  return blocks;
}
