import { eventNames, money, statusNames, unitNames } from '../fulfillment/catalog.js';
import { action, dom, field, list, paragraph, table } from './parts.js';
import { get } from './http.js';
import { drawTimeline } from './timeline-plot.js';

function receipt(row) {
  return [
    dom('h3', {}, '版本 ' + row.rev + ' · ' + eventNames[row.type]),
    dom('p', {}, row.memo),
    dom('p', {}, '当时状态 ' + statusNames[row.status] + ' · 代次 ' + row.epoch
      + (row.seq ? ' · 设备序号 ' + row.seq : '')),
    dom('p', {}, '已交付 ' + money(row.totals.settled) + ' · 托盘 ' + row.totals.tray + ' 件'),
  ];
}

export async function trace(target, id, signal) {
  const history = [];
  let after = 0;
  const result = dom('div');
  const note = dom('div', { 'aria-live': 'polite' });
  const next = action('读取下一段', { class: 'secondary' });
  const canvas = dom('canvas', { width: 640, height: 180, 'aria-hidden': true });
  const picked = list('step', []);
  const reading = dom('section', { 'aria-label': '当前现场证据' });


  function rendered() {
    const selected = Number(picked.value);
    const active = history.find(row => row.rev === selected);
    if (!active) return;
    const offset = Math.min(Math.max(0, history.indexOf(active) - 5), Math.max(0, history.length - 12));
    drawTimeline(canvas, history.slice(offset, offset + 12), selected);
    reading.replaceChildren(...receipt(active));
  }

  function renderHistory() {
    const saved = picked.value;
    picked.replaceChildren(...history.map(row =>
      dom('option', { value: row.rev }, '版本 ' + row.rev + ' · ' + eventNames[row.type])));
    if (saved) picked.value = saved;
    rendered();
    result.replaceChildren(table('复盘流水', ['版本', '事件', '单位', '上一步', '归属'], history.map(row => [
      String(row.rev), eventNames[row.type], row.unit, unitNames[row.before], unitNames[row.after],
    ])));
  }

  async function extend() {
    next.disabled = true;
    note.replaceChildren();
    try {
      const loaded = await get('tickets/' + id + '/trace?after=' + after + '&limit=4', signal);
      if (signal.aborted) return;
      history.push(...loaded.rows);
      after = loaded.next;
      renderHistory();
      next.hidden = after === null;
    } catch (error) {
      if (!signal.aborted) note.replaceChildren(paragraph(error.message, true));
    } finally {
      next.disabled = false;
    }
  }

  picked.addEventListener('change', rendered);
  next.addEventListener('click', extend);
  target.replaceChildren(dom('h3', {}, '交付轨迹'), dom('p', {}, '深色为已取货，浅色为仍在托盘。'),
    canvas, result, next, note, field('选择事件版本', picked), reading);
  await extend();
}
