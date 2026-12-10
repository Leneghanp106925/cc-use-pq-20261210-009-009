import { anchor, dom, paragraph } from './parts.js';

const workspace = document.querySelector('#workspace');
const mast = document.querySelector('#mast');
const asyncViews = {
  menu: () => import('./catalog-panel.js'),
  ticket: () => import('./ticker.js'),
  station: () => import('./staff-list.js'),
  job: () => import('./staff-ticket.js'),
  handover: () => import('./handover-list.js'),
  'handover-ticket': () => import('./handover-ticket.js'),
};
let active;

function route() {
  const fragment = location.hash.slice(1);
  const [path, query] = fragment.split('?');
  const [view, id, tail, ticketId] = path.split('/');
  if (view === 'station') return { view: 'station', query: query ?? '' };
  if ((view === 'job' || view === 'ticket') && /^D-[a-f0-9-]{36}$/.test(id)) {
    return { view: view === 'job' ? 'job' : 'ticket', id, query: query ?? '' };
  }
  if (view === 'handovers') {
    if (id == null) return { view: 'handover', id: null, query: query ?? '' };
    if (/^H-[a-f0-9-]{36}$/.test(id)) {
      if (tail === 'tickets' && /^D-[a-f0-9-]{36}$/.test(ticketId)) {
        return { view: 'handover-ticket', id, ticketId, query: query ?? '' };
      }
      if (tail == null) return { view: 'handover', id, query: query ?? '' };
    }
  }
  return { view: 'menu', query: query ?? '' };
}

function frame(view) {
  const staff = ['station', 'job', 'handover', 'handover-ticket'].includes(view);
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
  const { view, id, ticketId, query } = route();
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(paragraph('正在读取本店状态…'));
  mast.replaceChildren(frame(view));
  try {
    const { show: load } = await asyncViews[view]();
    if (signal.aborted) return;
    const result = await load({ id, ticketId, query, signal, refresh: () => viewPage(true) });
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
