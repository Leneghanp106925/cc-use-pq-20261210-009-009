import { eventNames, money, statusNames, unitNames } from '../fulfillment/catalog.js';
import { anchor, badge, dom, heading, pane, paragraph, table } from './parts.js';
import { get } from './http.js';
import { bucketLabels } from './handover-list.js';

function moneyLine(label, value) {
  return dom('p', {}, label + ' ' + money(value));
}

function unitsTable(units) {
  return table('班结时实物去向（冻结）', ['商品单位', '品名', '原货位', '班结状态'],
    units.map(unit => [unit.id, unit.title, unit.bin, unitNames[unit.state]]));
}

function basisCard(basis) {
  return pane(dom('h2', {}, '班结时所据现场记录'),
    dom('p', {}, '版本 ' + basis.rev + ' · ' + eventNames[basis.type]
      + (basis.seq ? ' · 设备序号 ' + basis.seq : '')),
    dom('p', {}, '记录时间 ' + new Date(basis.at).toLocaleString() + ' · 当时状态 ' + statusNames[basis.status]),
    dom('p', {}, '现场凭据：' + (basis.memo ?? '—')),
    dom('p', {}, '该笔记录成立时已交付 ' + money(basis.totals.settled)
      + ' · 托盘 ' + basis.totals.tray + ' 件 · 尚待办理 ' + money(basis.totals.open)));
}

function snapshotCard(snapshot) {
  return pane(dom('h2', {}, '班结口径'),
    dom('p', {}, bucketLabels[snapshot.bucket] + ' · ', badge(snapshot.status),
      ' 冻结于版本 ' + snapshot.revision),
    unitsTable(snapshot.units),
    moneyLine('当时已交付金额', snapshot.totals.settled),
    moneyLine('当时未交付已结清', snapshot.totals.unpaid),
    moneyLine('当时尚待办理（金额尚未成立）', snapshot.totals.open),
    paragraph(snapshot.terminal
      ? '该单在班结时已结清，上方金额即为交接成立金额。'
      : '该单在班结时仍待确认去向，已交付金额只含当时实际交付的件，其余金额尚未成立。'));
}

function laterCard(detail) {
  if (!detail.live) {
    return pane(dom('h2', {}, '班后办理'), paragraph('该单在当前系统中已找不到后续记录。'));
  }
  if (!detail.later.length) {
    return pane(dom('h2', {}, '班后办理'), paragraph('班结后没有新的现场记录，班结口径仍然有效。'));
  }
  const rows = detail.later.map((row, index) => {
    const previous = index === 0 ? detail.snapshot.totals : detail.later[index - 1].totals;
    const diff = row.totals.settled - previous.settled;
    return [
      '版本 ' + row.rev, eventNames[row.type], new Date(row.at).toLocaleString(),
      statusNames[row.status], row.memo ?? '—',
      (diff > 0 ? '+' : '') + money(diff),
    ];
  });
  return pane(dom('h2', {}, '班后实际办理与差额归属'),
    paragraph('以下记录均晚于班结时点，属于后续班次；差额按每笔记录之间的已交付金额计算。', true),
    table('班后现场记录', ['版本', '事件', '时间', '办理后状态', '现场凭据', '本笔已交付差额'], rows),
    moneyLine('当前已交付金额', detail.live.totals.settled),
    moneyLine('相对班结的已交付差额', detail.delta.settled),
    moneyLine('相对班结新增的未交付结清', detail.delta.unpaid),
    dom('p', {}, '当前状态 ' + statusNames[detail.live.status] + ' · 最新版本 ' + detail.live.revision));
}

export async function show({ id, ticketId, query, signal }) {
  const detail = await get('handovers/' + id + '/tickets/' + ticketId, signal);
  const back = '#handovers/' + id + (query ? '?' + query : '');
  return [
    heading('交接依据', '取货单 ' + ticketId.slice(-8).toUpperCase(),
      badge(detail.snapshot.status)),
    pane(dom('h2', {}, '交接范围'),
      dom('p', {}, '班结时点 ' + new Date(detail.cutoff).toLocaleString()),
      dom('p', { class: 'subtle' }, '日期 ' + (detail.filters.from ?? '最早') + ' 至 ' + (detail.filters.to ?? '最新')
        + ' · 状态筛选 ' + detail.filters.statuses.map(status => statusNames[status]).join('、')),
      dom('div', { class: 'actions' },
        anchor('返回交接视图', back),
        anchor('打开单笔现场复盘', '#job/' + ticketId, 'action secondary'),
        anchor('下载该单完整凭据 CSV', '/api/tickets/' + ticketId + '/proof.csv', 'action secondary'))),
    snapshotCard(detail.snapshot),
    basisCard(detail.snapshot.basis),
    laterCard(detail),
  ];
}
