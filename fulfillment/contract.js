export class Rejected extends Error {
  constructor(code, message, status, detail) {
    super(message);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export function ensure(condition, code, message, status = 400, detail) {
  if (!condition) throw new Rejected(code, message, status, detail);
}
export function integer(value, label, min, max) {
  ensure(Number.isSafeInteger(value) && value >= min && value <= max,
    'number', label + '需为从 ' + min + ' 到 ' + max + ' 的整数');
  return value;
}
export function token(value) {
  ensure(typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value), 'token', '请求编号无效');
  return value;
}
export function note(value) {
  ensure(typeof value === 'string' && value.trim() && value.length <= 120
    && !/[\u0000-\u001f\u007f]/.test(value), 'memo', '现场凭据应为 1 到 120 个可见字符');
  return value.trim();
}
export function version(ticket, expected) {
  ensure(ticket.revision === expected, 'revision', '订单已有更新，请读取当前办理状态', 409,
    { revision: ticket.revision });
}
export function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  }
  return value;
}
