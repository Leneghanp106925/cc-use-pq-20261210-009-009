import { groupNames } from '../fulfillment/handover.js';
import { money, statusNames, unitNames, eventNames } from '../fulfillment/catalog.js';
import { anchor, badge, dom, paragraph, table } from './parts.js';

export { groupNames, money, statusNames, unitNames, eventNames };

export function groupBadge(group) {
  return dom('span', { class: 'badge', 'data-group': group }, groupNames[group]);
}

export function stampText(cutoff) {
  return '班结时点 ' + new Date(cutoff).toLocaleString('zh-CN', { hour12: false });
}

export function filterText(statuses) {
  return statuses.map(status => statusNames[status]).join(' / ');
}

export function countsCard(counts) {
  return table('班结数量与待办',
    ['等待拣取', '办理中', '暂停', '接管', '已结清', '托盘件数', '已交付金额', '未交付结清金额'],
    [[
      String(counts.waiting), String(counts.working), String(counts.blocked), String(counts.manual),
      String(counts.closed), String(counts.inTray), money(counts.settled), money(counts.excluded),
    ]]);
}

export function groupSections(page, base) {
  const buckets = new Map(Object.keys(groupNames).map(key => [key, []]));
  for (const ticket of page.tickets) buckets.get(ticket.group).push(ticket);
  return Object.entries(groupNames).map(([group, title]) => {
    const rows = buckets.get(group);
    const head = dom('h3', {}, title + '（' + page.groups[group] + '）');
    if (!rows.length) return dom('section', { class: 'card' }, head, paragraph('本页没有该去向的取货单。'));
    const body = table(title, ['单号', '商品', '件数', '班结进度', '班结金额', '班后', '查看'],
      rows.map(ticket => [
        ticket.id.slice(-8).toUpperCase(),
        ticket.summary,
        String(ticket.units.length),
        badge(ticket.status),
        money(ticket.totals.settled),
        ticket.changed ? dom('span', { class: 'badge', 'data-group': 'changed' }, '班后有更正')
          : dom('span', { class: 'subtle' }, '无变化'),
        anchor('查看交接依据', base + '/tickets/' + ticket.id),
      ]));
    return dom('section', { class: 'card' }, head, body);
  });
}

export function noticesCard(tickets) {
  const changed = tickets.filter(ticket => ticket.changed);
  if (!changed.length) return paragraph('打开后暂无班后更正，班结数字仍然成立。');
  return dom('div', { class: 'notice warning', role: 'status' },
    dom('strong', {}, '班后更正 ' + changed.length + ' 单：'),
    dom('ul', {}, changed.map(ticket => {
      const diff = ticket.current.delta;
      const text = diff === 0 ? '已交付金额未变' : '已交付金额差额 ' + (diff > 0 ? '+' : '-') + money(Math.abs(diff));
      return dom('li', {}, ticket.id.slice(-8).toUpperCase()
        + '：班结「' + statusNames[ticket.status] + '」→ 班后「' + statusNames[ticket.current.status]
        + '」，' + text + '，点单据查看归属记录。');
    })));
}
