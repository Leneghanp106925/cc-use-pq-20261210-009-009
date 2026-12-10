import { randomUUID } from 'node:crypto';
import { ensure, integer, note, version } from './contract.js';
import { reserve } from './shelf.js';

export const terminal = new Set(['complete', 'partial', 'empty', 'cancelled']);

function matchUnit(ticket, id) {
  const item = ticket.units.find(unit => unit.id === id);
  ensure(item, 'unit', '不存在此取货件', 404);
  return item;
}

function fits(unit, allowed) {
  ensure(allowed.includes(unit.state), 'unit_state', '该件当前状态不能执行此操作', 409);
}

function ending(ticket) {
  if (ticket.units.every(unit => unit.state === 'delivered')) ticket.status = 'complete';
  else if (ticket.units.every(unit => ['delivered', 'short'].includes(unit.state))) {
    ticket.status = ticket.units.some(unit => unit.state === 'delivered') ? 'partial' : 'empty';
  }
}

export function order(index, input) {
  const units = reserve(index, input.lines);
  return {
    ticket: {
      id: 'D-' + randomUUID(), revision: 1, authority: 'device', epoch: 1, lastSeq: 0,
      active: null, status: 'waiting', units,
    },
    event: { type: 'order', actor: 'kiosk', memo: '顾客确认取货' },
  };
}

export function frameInput(ticket, input) {
  ensure(ticket.authority === 'device' && ticket.epoch === input.epoch,
    'authority', '设备交接代已结束，请查看当前办理方', 409, { epoch: ticket.epoch });
  return {
    epoch: input.epoch, seq: integer(input.seq, '设备序号', 1, 20000),
    kind: input.kind, unit: input.unit, memo: note(input.memo),
  };
}

const device = {
  arm(ticket, unit) {
    fits(unit, ['held']);
    ensure(ticket.active === null, 'busy', '前一件拣取还未登记结果', 409);
    ticket.active = unit.id;
    unit.state = 'moving';
  },
  pick(ticket, unit) {
    fits(unit, ['moving']);
    ensure(ticket.active === unit.id, 'unit_mismatch', '取件回执不对应正在拣取的单位', 409);
    ticket.active = null;
    unit.state = 'tray';
  },
  collect(_ticket, unit) {
    fits(unit, ['tray']);
    unit.state = 'delivered';
  },
  jam(ticket, unit, memo) {
    fits(unit, ['moving']);
    ensure(ticket.active === unit.id, 'unit_mismatch', '暂停记录不对应正在拣取的单位', 409);
    ticket.status = 'blocked';
    ticket.reason = memo;
  },
};

export function deviceFrame(ticket, frame) {
  ensure(frame.seq === ticket.lastSeq + 1, 'sequence', '设备回执序号不连续', 409,
    { next: ticket.lastSeq + 1 });
  ensure(['waiting', 'working'].includes(ticket.status), 'device_paused', '设备流程已结束或暂停', 409);
  ensure(Object.hasOwn(device, frame.kind), 'event', '不识别该设备回执');
  const unit = matchUnit(ticket, frame.unit);
  const before = unit.state;
  ticket.status = 'working';
  device[frame.kind](ticket, unit, frame.memo);
  ticket.lastSeq = frame.seq;
  ending(ticket);
  return { type: frame.kind, actor: 'device', unit: unit.id, before, after: unit.state,
    memo: frame.memo, seq: frame.seq, epoch: frame.epoch };
}

export function takeOver(ticket, input) {
  version(ticket, input.revision);
  ensure(ticket.status === 'blocked', 'takeover', '只可接管已暂停的订单', 409);
  const memo = note(input.memo);
  ticket.epoch++;
  ticket.status = 'manual';
  ticket.authority = 'staff';
  ticket.active = null;
  return { type: 'take', actor: 'staff', memo };
}

const settledUnit = {
  stage: { from: ['held', 'moving'], to: 'tray' },
  hand: { from: ['tray'], to: 'delivered' },
  short: { from: ['held', 'moving'], to: 'short' },
};

export function assisted(ticket, input) {
  version(ticket, input.revision);
  ensure(ticket.authority === 'staff' && ticket.status === 'manual', 'manual', '先确认接管，再登记实物去向', 409);
  ensure(Object.hasOwn(settledUnit, input.kind), 'event', '不识别该人工记录');
  const unit = matchUnit(ticket, input.unit);
  const action = settledUnit[input.kind];
  const before = unit.state;
  fits(unit, action.from);
  const memo = note(input.memo);
  unit.state = action.to;
  ending(ticket);
  return { type: input.kind, actor: 'staff', unit: unit.id, before, after: unit.state, memo };
}

export function cancel(ticket, input) {
  version(ticket, input.revision);
  ensure(ticket.status === 'waiting', 'started', '订单已进入交付，需由店员按实物处理', 409);
  const memo = note(input.memo);
  ticket.units.forEach(unit => { unit.state = 'voided'; });
  ticket.status = 'cancelled';
  return { type: 'cancel', actor: 'kiosk', memo };
}

export function assertTicket(ticket) {
  const states = new Set(ticket.units.map(unit => unit.state));
  const distinct = new Set(ticket.units.map(unit => unit.id));
  if (distinct.size !== ticket.units.length || ticket.units.length === 0) throw new Error('取货件登记重复');
  if (terminal.has(ticket.status) && ['held', 'moving', 'tray'].some(state => states.has(state))) {
    throw new Error('已结清订单存在未处理实物');
  }
  if (ticket.authority === 'device') {
    const moving = ticket.units.filter(unit => unit.state === 'moving');
    if (moving.length > 1 || (moving[0]?.id ?? null) !== ticket.active) {
      throw new Error('设备正在处理的实物与托盘记录冲突');
    }
  }
}
