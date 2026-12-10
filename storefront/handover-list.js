import { money, statusNames } from '../fulfillment/catalog.js';
import { action, anchor, badge, connectForm, dom, field, heading, pane, paragraph, table } from './parts.js';
import { get, send } from './http.js';

export const bucketLabels = { open: '待确认去向', short: '缺货已结清', delivered: '已经交出', cancelled: '已撤回' };
const statusOptions = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];
const pageSize = 8;

function currentCutoff() {
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  now.setMinutes(0, 0, 0);
  return now.toISOString().slice(0, 16);
}

function statusChecks(selected) {
  const chosen = selected.length ? selected : statusOptions;
  return dom('div', { class: 'tiles' }, statusOptions.map(status =>
    dom('label', { class: 'check' },
      dom('input', { type: 'checkbox', name: 'statuses', value: status,
        ...(chosen.includes(status) ? { checked: true } : {}) }),
      statusNames[status])));
}

function createCard(query, signal) {
  const saved = new URLSearchParams(query);
  const cutoff = dom('input', { name: 'cutoff', type: 'datetime-local', required: true,
    value: saved.get('cutoff') ?? currentCutoff() });
  const from = dom('input', { name: 'from', type: 'date', value: saved.get('from') ?? '' });
  const to = dom('input', { name: 'to', type: 'date', value: saved.get('to') ?? '' });
  const feedback = dom('div', { 'aria-live': 'polite' });
  const form = dom('form', {},
    dom('h2', {}, '生成班次交接'),
    paragraph('以班结时点为界冻结该时点之前的现场记录；恰好该时点办理的记录归后续班。'),
    field('班结时点（本地时间）', cutoff),
    dom('div', { class: 'form' }, field('起始日期（可选）', from), field('结束日期（可选）', to)),
    field('班结状态筛选', statusChecks(saved.getAll('statuses'))),
    dom('div', { class: 'actions' }, action('生成交接视图', { type: 'submit' })), feedback);
  connectForm(form, form.querySelector('button'), async data => {
    try {
      const statuses = data.getAll('statuses');
      const payload = {
        cutoff: new Date(data.get('cutoff')).toISOString(),
        from: data.get('from') || null, to: data.get('to') || null, statuses,
      };
      const { id } = await send('handovers', payload);
      if (signal.aborted) return;
      // 把选定的日期范围与状态筛选带进链接，接班人打开时可原样还原表单
      const query = new URLSearchParams();
      if (payload.from) query.set('from', payload.from);
      if (payload.to) query.set('to', payload.to);
      for (const status of statuses) query.append('statuses', status);
      const suffix = query.toString();
      location.hash = 'handovers/' + id + (suffix ? '?' + suffix : '');
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(paragraph(error.message, true));
    }
  });
  return pane(form);
}

async function historyCard(signal) {
  const { handovers } = await get('handovers', signal);
  if (!handovers.length) return null;
  return pane(table('本店历史交接', ['班结时点', '生成于', '单据数', '待办', '打开'], handovers.map(item => [
    new Date(item.cutoff).toLocaleString(), new Date(item.createdAt).toLocaleString(),
    String(item.total), String(item.counts.todos),
    anchor('重新打开', '#handovers/' + item.id),
  ])));
}

function figures(meta) {
  const c = meta.counts;
  return pane(dom('h2', {}, '本班班结数量与待办'),
    dom('p', { 'data-handover': 'todos' },
      '待确认去向 ' + c.buckets.open + ' 单 · 缺货已结清 ' + c.buckets.short
      + ' 单 · 已经交出 ' + c.buckets.delivered + ' 单 · 已撤回 ' + c.buckets.cancelled + ' 单'),
    dom('p', {}, '托盘 ' + c.inTray + ' 件 · 已交付 ' + money(c.settled) + ' · 未交付结清 ' + money(c.excluded)),
    dom('p', { class: 'subtle' },
      '筛选：' + (meta.from ?? '最早') + ' 至 ' + (meta.to ?? '最新')
      + ' · 状态 ' + meta.statuses.map(status => statusNames[status]).join('、')));
}

function ticketTable(id, query, rows) {
  const suffix = query ? '?' + query : '';
  const body = rows.map(row => dom('tr', { 'data-changed': row.changed ? 'true' : 'false' },
    dom('td', {}, bucketLabels[row.bucket]),
    dom('td', {}, row.id.slice(-8).toUpperCase()),
    dom('td', {}, row.summary),
    dom('td', {}, String(row.lines)),
    dom('td', {}, badge(row.status)),
    dom('td', {}, money(row.totals.settled)),
    dom('td', {}, row.changed
      ? dom('span', { class: 'badge', 'data-status': 'manual' }, '班后新记录 · 现为 ' + statusNames[row.current])
      : dom('span', { class: 'subtle' }, '无班后记录')),
    dom('td', {}, anchor('查看交接依据', '#handovers/' + id + '/tickets/' + row.id + suffix))));
  return table('交接单据（冻结顺序）',
    ['分组', '单号', '商品', '件数', '班结状态', '当时已交付', '班后更正', '交接依据'], body);
}

async function openedView(id, query, signal) {
  const first = await get('handovers/' + id + '?after=0&limit=' + pageSize, signal);
  const meta = first.meta;
  const hold = dom('div');
  const shareHref = '#handovers/' + id + (query ? '?' + query : '');
  const pager = dom('div', { class: 'actions' });
  const note = dom('div', { 'aria-live': 'polite' });
  let cursor = 0;
  let changedCount = 0;

  function render(page) {
    changedCount += page.rows.filter(row => row.changed).length;
    hold.replaceChildren(ticketTable(id, query, page.rows));
    pager.replaceChildren();
    if (cursor > 0) {
      const prev = action('上一页', { class: 'secondary' });
      prev.addEventListener('click', () => load(cursor - pageSize));
      pager.append(prev);
    }
    if (page.next !== null) {
      const next = action('下一页', { class: 'secondary' });
      next.addEventListener('click', () => load(page.next));
      pager.append(next);
    }
    note.replaceChildren(changedCount > 0
      ? paragraph('更正提示：' + changedCount + ' 张单班后有新记录；冻结数字不变，点单据核对差额。', true)
      : paragraph('全部单据自班结以来没有新办理记录。'));
  }

  async function load(next) {
    cursor = next;
    render(await get('handovers/' + id + '?after=' + next + '&limit=' + pageSize, signal));
  }
  render(first);

  return [
    heading('班次交接视图', '班结时点 ' + new Date(meta.cutoff).toLocaleString(),
      dom('span', { class: 'subtle' }, '交接单 ' + id.slice(-8).toUpperCase())),
    figures(meta),
    pane(dom('h2', {}, '交接链接'), paragraph('本链接按班结时点冻结，班后办理不改变这里的数量、金额与分页。'),
      dom('div', { class: 'actions' }, anchor('复制本交接链接', shareHref, 'action secondary'))),
    pane(hold, pager, note),
  ];
}

export async function show({ id, query, signal }) {
  if (id) return openedView(id, query, signal);
  const history = await historyCard(signal);
  return [
    heading('班次交接', '把当班缺货、已交出和待确认订单分成可重开的交接视图。'),
    createCard(query, signal),
    history,
  ].filter(Boolean);
}
