import { action, connectForm, dom, field, list, pane, paragraph, textField } from './parts.js';
import { send } from './http.js';

const deviceRules = [
  ['arm', '开始拣取', ['held']],
  ['pick', '登记进入托盘', ['moving']],
  ['collect', '登记设备交付', ['tray']],
  ['jam', '登记拣取暂停', ['moving']],
];
const manualRules = [
  ['stage', '登记人工放入托盘', ['held', 'moving']],
  ['hand', '登记人工交付', ['tray']],
  ['short', '确认货架缺失', ['held', 'moving']],
];

function available(ticket, rules) {
  return rules.map(([key, label, states]) => [key, label,
    ticket.units.filter(unit => states.includes(unit.state) && (key !== 'arm' || !ticket.active))])
    .filter(([, , units]) => units.length);
}

async function write(ticket, context, path, payload, feedback) {
  try {
    await send('tickets/' + ticket.id + '/' + path, payload);
    if (!context.signal.aborted) await context.refresh();
  } catch (error) {
    if (context.signal.aborted) return;
    const refresh = action('读取当前订单', { class: 'secondary' });
    refresh.addEventListener('click', context.refresh);
    feedback.replaceChildren(paragraph(error.message, true), refresh);
  }
}

function transfer(ticket, context, manual) {
  const entries = available(ticket, manual ? manualRules : deviceRules);
  const kind = list('kind', entries.map(([key, label]) => [key, label]));
  const unit = list('unit', []);
  const memo = textField('memo');
  const commit = action(manual ? '保存人工处理' : '发送设备回执', { type: 'submit' });
  const feedback = dom('div', { 'aria-live': 'polite' });
  const form = dom('form', {}, dom('div', { class: 'form' },
    field('现场动作', kind), field('商品单位', unit), field('现场凭据', memo)), commit, feedback);
  function selectUnits() {
    const rows = entries.find(([key]) => key === kind.value)?.[2] ?? [];
    unit.replaceChildren(...rows.map(item => dom('option', { value: item.id }, item.title + ' · ' + item.id)));
  }
  selectUnits();
  kind.addEventListener('change', selectUnits);
  connectForm(form, commit, values => {
    const body = { kind: values.get('kind'), unit: values.get('unit'), memo: values.get('memo') };
    const version = manual ? { revision: ticket.revision } : { seq: ticket.lastSeq + 1, epoch: ticket.epoch };
    return write(ticket, context, manual ? 'manual' : 'frame', { ...body, ...version }, feedback);
  });
  return pane(dom('h2', {}, manual ? '人工实物核对' : '设备回执模拟'),
    !manual && dom('p', {}, '下一设备序号 ' + (ticket.lastSeq + 1) + ' · 代次 ' + ticket.epoch),
    form);
}

function takeover(ticket, context) {
  const reason = textField('memo');
  const confirm = action('确认人工接管', { type: 'submit' });
  const feedback = dom('div', { 'aria-live': 'polite' });
  const form = dom('form', {}, field('接管凭据', reason), dom('div', { class: 'actions' }, confirm), feedback);
  connectForm(form, confirm, values => write(ticket, context, 'take',
    { revision: ticket.revision, memo: values.get('memo') }, feedback));
  return pane(dom('h2', {}, '接管待处理实物'),
    paragraph('设备报告 ' + ticket.reason + '。接管后只保留已登记的实物去向。', true), form);
}

export function controlFor(ticket, context) {
  if (ticket.status === 'blocked') return takeover(ticket, context);
  if (ticket.status === 'manual') return transfer(ticket, context, true);
  if (['waiting', 'working'].includes(ticket.status)) return transfer(ticket, context, false);
  return null;
}
