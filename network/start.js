import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensure, integer, Rejected } from '../fulfillment/contract.js';
import { createLedger } from '../fulfillment/ledger.js';
import { csv } from '../fulfillment/readout.js';
import { createStreams } from './event-stream.js';

const detail = /^\/api\/tickets\/(D-[0-9a-f-]{36})(?:\/(events|trace|proof\.csv|frame|take|manual|cancel))?$/;
const handoverDetail = /^\/api\/handovers\/(H-[0-9a-f-]{36})(?:\/tickets\/(D-[0-9a-f-]{36}))?$/;
const chunk = /^\/assets\/[\w-]+\.js$/;

function answer(response, data, options = {}) {
  const { status = 200, type = 'application/json; charset=utf-8', cache = 'no-store', headers = {} } = options;
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function unpack(request) {
  ensure(/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? ''), 'media', '请求须使用 JSON', 415);
  const fragments = [];
  let bytes = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > 16000) {
      request.resume();
      ensure(false, 'limit', '请求超过尺寸上限', 413);
    }
    fragments.push(part);
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.concat(fragments).toString());
  } catch {
    ensure(false, 'json', '此处需要一个 JSON 对象');
  }
  ensure(payload && typeof payload === 'object' && !Array.isArray(payload), 'json', '此处需要一个 JSON 对象');
  return payload;
}

function update(context, response, operation, id, key, input) {
  const { reply, changed, customer } = context.ledger.mutate(operation, id, key, input);
  answer(response, reply, { status: operation === 'order' ? 201 : 200 });
  if (changed) context.streams.publish(customer);
}

async function assets(response, root, path) {
  const cached = chunk.test(path);
  const known = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/counter.css': ['counter.css', 'text/css; charset=utf-8'],
  };
  const selection = known[path] ?? (cached ? [path.slice(1), 'text/javascript; charset=utf-8'] : null);
  ensure(selection, 'missing', '找不到该页面', 404);
  const [name, type] = selection;
  answer(response, await readFile(join(root, name)), {
    type, cache: cached ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
}

async function handle(context, request, response) {
  const { ledger, streams, root } = context;
  const url = new URL(request.url, 'http://127.0.0.1');
  const path = url.pathname;
  if (request.method === 'GET') {
    if (path === '/api/menu') return answer(response, { items: ledger.menu() });
    if (path === '/api/station') return answer(response, ledger.station());
    if (path === '/api/inventory') return answer(response, { rows: ledger.inventory() });
    if (!path.startsWith('/api/')) return assets(response, root, path);
  }
  if (request.method === 'POST' && path === '/api/tickets') {
    return update(context, response, 'order', null, request.headers['x-counter-request'], await unpack(request));
  }
  if (request.method === 'GET' && path === '/api/handovers') {
    return answer(response, { handovers: ledger.handoverIndex() });
  }
  if (request.method === 'POST' && path === '/api/handovers') {
    const { reply } = ledger.handover(request.headers['x-counter-request'], await unpack(request));
    return answer(response, reply, { status: 201 });
  }
  const handover = handoverDetail.exec(path);
  if (handover) {
    ensure(request.method === 'GET', 'method', '该接口不支持此请求方式', 405);
    const [, hid, ticketId] = handover;
    if (ticketId) return answer(response, ledger.handoverTicket(hid, ticketId));
    const cursor = integer(Number(url.searchParams.get('after') ?? 0), '分页游标', 0, 100000);
    const limit = integer(Number(url.searchParams.get('limit') ?? 8), '页面单据数', 1, 50);
    return answer(response, ledger.handoverPage(hid, cursor, limit));
  }
  const target = detail.exec(path);
  ensure(target, 'missing', '找不到该办理入口', 404);
  const [, id, suffix] = target;
  if (request.method === 'POST' && ['frame', 'take', 'manual', 'cancel'].includes(suffix)) {
    return update(context, response, suffix, id, request.headers['x-counter-request'], await unpack(request));
  }
  ensure(request.method === 'GET', 'method', '该接口不支持此请求方式', 405);
  if (!suffix) return answer(response, ledger.get(id));
  if (suffix === 'events') return streams.connect(response, ledger.customer(id));
  if (suffix === 'trace') {
    const after = integer(Number(url.searchParams.get('after') ?? 0), '复盘游标', 0, 1000000);
    const limit = integer(Number(url.searchParams.get('limit') ?? 6), '页面记录数', 1, 100);
    return answer(response, ledger.trace(id, after, limit));
  }
  if (suffix === 'proof.csv') {
    return answer(response, csv(id, ledger.trace(id, 0, Number.MAX_SAFE_INTEGER).rows), {
      type: 'text/csv; charset=utf-8',
      headers: { 'Content-Disposition': 'attachment; filename="handover-' + id + '.csv"' },
    });
  }
  ensure(false, 'method', '该操作应提交 POST 请求', 405);
}

export function serveCounter({ root, database = ':memory:', clock, catalog }) {
  const context = { root, ledger: createLedger(database, { clock, catalog }), streams: createStreams() };
  const server = createServer(async (request, response) => {
    try {
      await handle(context, request, response);
    } catch (error) {
      if (response.destroyed) return;
      const known = error instanceof Rejected;
      const missing = error.code === 'ENOENT';
      if (!known && !missing) console.error(error);
      answer(response, {
        code: known ? error.code : missing ? 'missing' : 'internal',
        message: known ? error.message : missing ? '找不到构建文件' : '店内办理暂不可用',
        detail: known ? error.detail : undefined,
      }, { status: known ? error.status : missing ? 404 : 500 });
    }
  });
  server.once('close', () => { context.streams.close(); context.ledger.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const database = resolve(process.env.COUNTER_DB || 'var/counter.sqlite3');
  mkdirSync(dirname(database), { recursive: true });
  const server = serveCounter({ root: resolve(process.env.COUNTER_WEB || 'dist/split'), database });
  server.listen(Number(process.env.PORT || 4189), '127.0.0.1', () => {
    console.log('自提交付演练台 http://127.0.0.1:' + server.address().port);
  });
}
