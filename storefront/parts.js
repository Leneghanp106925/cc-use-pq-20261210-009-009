import { statusNames } from '../fulfillment/catalog.js';

export function dom(tag, attrs = {}, ...children) {
  const item = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== false && value != null) item.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) item.append(child);
  return item;
}
export const action = (text, attrs) => dom('button', { type: 'button', ...attrs }, text);
export const anchor = (text, href, className) => dom('a', { href, class: className }, text);
export const pane = (...children) => dom('section', { class: 'card' }, children);
export const textField = (name, max = 120) => dom('input', { name, maxlength: max, required: true });

export const paragraph = (text, warn) => dom('p', { class: 'notice' + (warn ? ' warning' : ''),
  role: warn ? 'alert' : 'status' }, text);

let fieldSequence = 0;
export function field(text, input) {
  const id = 'caption-' + ++fieldSequence;
  input.setAttribute('aria-labelledby', id);
  return dom('label', {}, dom('span', { id }, text), input);
}

export function list(name, values) {
  return dom('select', { name }, values.map(([key, title]) => dom('option', { value: key }, title)));
}

export function heading(title, hint, further) {
  return dom('div', { class: 'header' },
    dom('div', {}, dom('h1', {}, title), hint && dom('p', { class: 'subtle' }, hint)), further);
}

export const badge = status => dom('span', { class: 'badge', 'data-status': status }, statusNames[status]);

export function table(title, columns, rows) {
  const cell = value => (value instanceof Node) ? value : dom('td', {}, value ?? '—');
  const body = rows.map(row => (row instanceof Node) ? row : dom('tr', {}, row.map(cell)));
  return dom('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': title },
    dom('table', {}, dom('caption', {}, title),
      dom('thead', {}, dom('tr', {}, columns.map(column => dom('th', { scope: 'col' }, column)))),
      dom('tbody', {}, body)));
}

export function connectForm(form, control, submit) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (control.disabled) return;
    control.disabled = true;
    try {
      await submit(new FormData(form));
    } finally {
      control.disabled = false;
    }
  });
}
