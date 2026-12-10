import { action, anchor, dom, heading, pane, paragraph } from './parts.js';
import { get } from './http.js';
import { countsCard, filterText, groupSections, noticesCard, stampText } from './handover-shared.js';

export async function show({ id, signal }) {
  const limit = 6;
  let offset = 0;
  let page;

  async function load() {
    page = await get('handovers/' + id + '?offset=' + offset + '&limit=' + limit, signal);
  }
  await load();

  const listRegion = dom('div', { 'aria-live': 'polite' });
  const noticeRegion = dom('div', { class: 'notice-slot' });

  function render() {
    const base = '#handover/' + id;
    noticeRegion.replaceChildren(pane(dom('h2', {}, '班后更正提示'), noticesCard(page.tickets)));
    listRegion.replaceChildren(
      ...groupSections(page, base),
      dom('div', { class: 'actions' },
        offset > 0 ? action('上一页', { class: 'secondary' }) : null,
        page.next !== null ? action('读取下一页', { class: 'secondary' }) : null,
        dom('span', { class: 'subtle' },
          '第 ' + (page.total ? offset + 1 : 0) + '–' + Math.min(offset + limit, page.total)
          + ' 单，共 ' + page.total + ' 单（名单按班结冻结，翻页不随班后变化）')),
    );
    const [prev, next] = listRegion.querySelectorAll('button');
    prev?.addEventListener('click', async () => {
      offset = Math.max(0, offset - limit);
      await load();
      render();
    });
    next?.addEventListener('click', async () => {
      offset = page.next;
      await load();
      render();
    });
  }
  render();

  const range = page.from || page.to
    ? ((page.from ?? '最早') + ' 至 ' + (page.to ?? '最晚'))
    : '全部日期';
  return [
    heading('交接视图', page.memo + ' · 单号 ' + id.slice(-8).toUpperCase()),
    pane(dom('h2', {}, '班结说明'),
      dom('p', {}, stampText(page.cutoff)),
      dom('p', {}, '日期范围：' + range),
      dom('p', {}, '状态筛选：' + filterText(page.statuses)),
      paragraph('恰好落在班结时点办理的现场记录归后续班，不计入下列依据。')),
    pane(dom('h2', {}, '班结数量与待办'), countsCard(page.counts)),
    noticeRegion,
    listRegion,
    pane(dom('h2', {}, '继续办理'),
      anchor('返回店员工作台', '#station', 'action secondary'),
      anchor('交接总览', '#handover', 'action secondary')),
  ];
}
