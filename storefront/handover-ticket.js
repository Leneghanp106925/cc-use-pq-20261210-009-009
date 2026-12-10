import { action, anchor, dom, heading, pane, paragraph, table } from './parts.js';
import { get } from './http.js';
import { eventNames, groupBadge, money, stampText, statusNames, unitNames } from './handover-shared.js';

function eventRow(row) {
  return [
    String(row.rev), eventNames[row.type] ?? row.type, row.actor === 'staff' ? '店员' : '设备/顾客',
    row.unit ?? '—', row.before ? unitNames[row.before] : '—',
    row.after ? unitNames[row.after] : '—', row.memo, money(row.totals.settled), row.at,
  ];
}

function frozenCard(frozen) {
  return pane(dom('h2', {}, '班结时的交接依据'),
    dom('p', {}, groupBadge(frozen.group), ' 班结进度 ', badge(statusNames[frozen.status]),
      ' · 班结版本 ' + frozen.revision),
    table('班结实物去向', ['商品单位', '品名', '状态', '单价'], frozen.units.map(unit => [
      unit.id, unit.title, unitNames[unit.state], money(unit.cents),
    ])),
    dom('p', {}, '班结已交付 ' + money(frozen.totals.settled)
      + ' · 未交付/待办 ' + money(frozen.totals.open + frozen.totals.unpaid)),
    dom('div', { class: 'notice' },
      dom('strong', {}, '所据现场记录：'),
      dom('p', {}, '版本 ' + frozen.basis.rev + ' · ' + eventNames[frozen.basis.type]
        + ' · ' + frozen.basis.at),
      dom('p', {}, frozen.basis.memo),
      dom('p', {}, '该记录成立时已交付金额 ' + money(frozen.basis.totals.settled)
        + ' · 托盘 ' + frozen.basis.totals.tray + ' 件')));
}

function badge(status) {
  return dom('span', { class: 'badge', 'data-status': status }, statusNames[status]);
}

function laterCard(frozen, later) {
  if (!frozen.changed) {
    return pane(dom('h2', {}, '班后实际办理（归后续班）'),
      paragraph('交班后该单没有新的现场记录，班结交代与金额仍然成立。'));
  }
  const current = frozen.current;
  const diff = current.delta;
  const diffText = diff === 0 ? '班后已交付金额无差额'
    : (diff > 0 ? '班后增加已交付 ' : '班后减少已交付 ') + money(Math.abs(diff));
  return pane(dom('h2', {}, '班后实际办理（归后续班）'),
    dom('p', { class: 'notice warning' },
      '当前进度 ' + statusNames[current.status] + ' · 当前版本 ' + current.revision
      + ' · ' + diffText),
    paragraph('以下记录均在班结时点或之后办理，差额属于这些后续记录，不改写上方班结依据。'),
    table('班后现场凭据', ['版本', '事件', '办理方', '单位', '原去向', '新去向', '现场记录', '当时已交付', '时间'],
      later.map(eventRow)));
}

export async function show({ id, ticketId, signal }) {
  const detail = await get('handovers/' + id + '/tickets/' + ticketId, signal);
  return [
    heading('交接单据核对', '取货单 ' + ticketId.slice(-8).toUpperCase(),
      dom('span', { class: 'subtle' }, detail.handover.memo)),
    pane(dom('h2', {}, '交接上下文'),
      dom('p', {}, stampText(detail.handover.cutoff)),
      paragraph('上半部分是班结冻结的事实与金额；下半部分是接班人后续按实物办理的记录，两不相混。')),
    frozenCard(detail.frozen),
    laterCard(detail.frozen, detail.later),
    pane(dom('h2', {}, '班结依据流水（可逐笔核对）'),
      table('班结前现场记录', ['版本', '事件', '办理方', '单位', '原去向', '新去向', '现场记录', '当时已交付', '时间'],
        detail.basis.map(eventRow)),
      dom('div', { class: 'actions' },
        anchor('单笔现场复盘（日常核对）', '#job/' + ticketId, 'action secondary'),
        anchor('下载该单交接凭据 CSV', '/api/tickets/' + ticketId + '/proof.csv', 'action secondary'),
        anchor('返回交接视图', '#handover/' + id, 'action secondary'))),
  ];
}
