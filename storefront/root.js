import { anchor, dom, paragraph } from './parts.js';
import { showMenu } from './catalog-panel.js';

const workspace = document.querySelector('#workspace');
const mast = document.querySelector('#mast');
const asyncViews = {
  ticket: () => import('./ticker.js'),
  station: () => import('./staff-list.js'),
  job: () => import('./staff-ticket.js'),
  handover: () => import('./handover-list.js'),
  handoverView: () => import('./handover-view.js'),
  handoverTicket: () => import('./handover-ticket.js'),
};
let active;

const ticketRef = 'D-[a-f0-9-]{36}';
const handoverRef = 'H-[a-zA-Z0-9-]{1,80}';

function route() {
  const [view, id, tail, ticketId] = location.hash.slice(1).split('/');
  if (view === 'station') return { view: 'station' };
  if (view === 'handover' && !id) return { view: 'handover' };
  if (view === 'handover' && id && tail === 'tickets' && new RegExp('^' + ticketRef + '$').test(ticketId)) {
    return { view: 'handoverTicket', id, ticketId };
  }
  if (view === 'handover' && id && new RegExp('^' + handoverRef + '$').test(id)) {
    return { view: 'handoverView', id };
  }
  if (['job', 'ticket'].includes(view) && new RegExp('^' + ticketRef + '$').test(id)) return { view, id };
  return { view: 'menu' };
}

function frame(view) {
  const staff = view === 'station' || view === 'job' || view.startsWith('handover');
  const buyer = anchor('选购', '#');
  const employee = anchor('店员工作台', '#station');
  const handover = anchor('班次交接', '#handover');
  (staff ? employee : buyer).setAttribute('aria-current', 'page');
  return dom('div', { class: 'wrap' },
    anchor('便利店自提交付台', '#', 'brand'),
    dom('nav', { 'aria-label': '工作区' }, buyer, employee, handover));
}

// 首屏占位由 index.html 的内联关键样式保证（页头高度 + 主区最小高度），
// 数据返回后正式内容接管，主区包围盒不发生可见位移。
async function viewPage(focus) {
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  const { view, id, ticketId } = route();
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(paragraph('正在读取本店状态…'));
  mast.replaceChildren(frame(view));
  try {
    const load = view === 'menu' ? showMenu : (await asyncViews[view]()).show;
    if (signal.aborted) return;
    const result = await load({ id, ticketId, signal, refresh: () => viewPage(true) });
    if (signal.aborted) return;
    workspace.replaceChildren(...result);
    if (focus) workspace.focus();
  } catch (error) {
    if (!signal.aborted) workspace.replaceChildren(paragraph(error.message, true));
  } finally {
    if (!signal.aborted) workspace.setAttribute('aria-busy', 'false');
  }
}
window.addEventListener('hashchange', () => viewPage(true));
viewPage(false);
