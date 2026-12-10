import { anchor, dom, paragraph } from './parts.js';
import { showMenu } from './catalog-panel.js';

const workspace = document.querySelector('#workspace');
const mast = document.querySelector('#mast');
const asyncViews = {
  ticket: () => import('./ticker.js'),
  station: () => import('./staff-list.js'),
  job: () => import('./staff-ticket.js'),
};
let active;

function route() {
  const [view, id] = location.hash.slice(1).split('/');
  if (view === 'station') return { view };
  if (['job', 'ticket'].includes(view) && /^D-[a-f0-9-]{36}$/.test(id)) return { view, id };
  return { view: 'menu' };
}

function frame(view) {
  const staff = view === 'station' || view === 'job';
  const buyer = anchor('选购', '#');
  const employee = anchor('店员工作台', '#station');
  (staff ? employee : buyer).setAttribute('aria-current', 'page');
  return dom('div', { class: 'wrap' },
    anchor('便利店自提交付台', '#', 'brand'), dom('nav', { 'aria-label': '工作区' }, buyer, employee));
}

async function viewPage(focus) {
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  const { view, id } = route();
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(paragraph('正在读取本店状态…'));
  mast.replaceChildren(frame(view));
  try {
    const load = view === 'menu' ? showMenu : (await asyncViews[view]()).show;
    if (signal.aborted) return;
    const result = await load({ id, signal, refresh: () => viewPage(true) });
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
