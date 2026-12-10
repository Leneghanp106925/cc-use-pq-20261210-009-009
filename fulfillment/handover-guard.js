import { ensure, integer, note, token } from './contract.js';
import { filterStatuses } from './handover.js';

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const isoStamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function handoverInput(input) {
  ensure(input && typeof input === 'object', 'handover', '交接请求须为对象');
  const cutoff = input.cutoff;
  ensure(typeof cutoff === 'string' && isoStamp.test(cutoff) && !Number.isNaN(Date.parse(cutoff)),
    'handover', '班结时点须为 ISO 时间');
  const from = input.from;
  const to = input.to;
  if (from !== undefined && from !== null) {
    ensure(typeof from === 'string' && isoDate.test(from), 'handover', '起始日期格式应为 YYYY-MM-DD');
  }
  if (to !== undefined && to !== null) {
    ensure(typeof to === 'string' && isoDate.test(to), 'handover', '结束日期格式应为 YYYY-MM-DD');
  }
  ensure(from === undefined || from === null || to === undefined || to === null || from <= to,
    'handover', '日期范围起始不能晚于结束');
  let statuses = input.statuses;
  if (statuses !== undefined && statuses !== null) {
    ensure(Array.isArray(statuses), 'handover', '状态筛选须为数组');
    ensure(statuses.length >= 1 && new Set(statuses).size === statuses.length
      && statuses.every(status => filterStatuses.includes(status)), 'handover', '状态筛选含不支持的进度');
  } else {
    statuses = [...filterStatuses];
  }
  const memo = note(input.memo ?? '班次交接');
  return {
    cutoff,
    from: from ?? null,
    to: to ?? null,
    statuses,
    memo,
  };
}

export function handoverId(value) {
  token(value);
  ensure(/^H-[a-zA-Z0-9-]{1,80}$/.test(value), 'handover', '交接编号无效');
  return value;
}

export function listQuery(params) {
  const limit = integer(Number(params.get('limit') ?? 6), '每页数量', 1, 100);
  const offset = integer(Number(params.get('offset') ?? 0), '分页偏移', 0, 1_000_000);
  return { limit, offset };
}
