import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { serveCounter } from '../network/start.js';
import { startingCatalog } from '../fulfillment/catalog.js';
import { normal } from './help.js';

async function session(t, catalog, files = false) {
  const root = files ? await mkdtemp(join(tmpdir(), 'counter-ui-')) : process.cwd();
  const server = serveCounter({ root, catalog, clock: () => '2028-04-03T10:00:00.000Z' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (files) await rm(root, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    base, root,
    get: (route, opts) => fetch(base + route, opts),
    send: (path, key, input) => fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Counter-Request': key },
      body: JSON.stringify(input),
    }),
  };
}

async function placed(http, key, body = normal) {
  const result = await http.send('/api/tickets', key, body);
  assert.equal(result.status, 201);
  return (await result.json()).id;
}

async function frames(http, id, options = {}) {
  const controller = new AbortController();
  const response = await http.get('/api/tickets/' + id + '/events', {
    signal: controller.signal,
    headers: options.last ? { 'Last-Event-ID': String(options.last) } : {},
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let unread = '';
  return {
    next: async () => {
      while (true) {
        const boundary = unread.indexOf('\n\n');
        if (boundary >= 0) {
          const event = unread.slice(0, boundary);
          unread = unread.slice(boundary + 2);
          const rows = event.split('\n');
          if (rows[1] !== 'event: ticket') continue;
          return { id: Number(rows[0].slice(4)), body: JSON.parse(rows[2].slice(6)) };
        }
        const data = await reader.read();
        assert.equal(data.done, false);
        unread += decoder.decode(data.value, { stream: true });
      }
    },
    close: () => controller.abort(),
  };
}

test('并发下单对同一件仅占用一次，菜单和盘点均体现服务端余量', async t => {
  const fixture = startingCatalog();
  fixture[0].stock = 1;
  const http = await session(t, fixture);
  const submissions = await Promise.all([
    http.send('/api/tickets', 'race-one', normal),
    http.send('/api/tickets', 'race-two', normal),
  ]);
  assert.deepEqual(submissions.map(response => response.status).sort(), [201, 409]);
  const conflict = await submissions.find(response => response.status === 409).json();
  assert.equal(conflict.code, 'stock');
  assert.deepEqual(conflict.detail, { sku: 'T01', available: 0 });
  const menu = await (await http.get('/api/menu')).json();
  assert.equal(menu.items.find(item => item.sku === 'T01').available, 0);
  assert.equal(menu.items.find(item => item.sku === 'S01').available, 7);
  assert.equal(menu.items[0].bin, undefined);
  const { tickets, counts } = await (await http.get('/api/station')).json();
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].units, undefined);
  assert.equal(counts.waiting, 1);
  const { rows } = await (await http.get('/api/inventory')).json();
  assert.equal(rows.find(item => item.sku === 'T01').reserved, 1);
  assert.equal(rows.find(item => item.sku === 'T01').tray, 0);
});

test('SSE 按取货单隔离，只发成功的新状态，断开后首先取得当前快照', { timeout: 6500 }, async t => {
  const http = await session(t);
  const first = await placed(http, 'stream1');
  const second = await placed(http, 'stream2');
  const stream = await frames(http, first);
  try {
    const initial = await stream.next();
    assert.equal(initial.id, 1);
    assert.equal(initial.body.id, first);
    assert.equal(initial.body.status, 'waiting');
    const frame = { epoch: 1, seq: 1, unit: 'T01-1', kind: 'arm', memo: '首件开始' };
    assert.equal((await http.send('/api/tickets/' + second + '/frame', 'second-start', frame)).status, 200);
    const namespace = '/api/tickets/' + first;
    assert.equal((await http.send(namespace + '/frame', 'first-start', frame)).status, 200);
    const started = await stream.next();
    assert.equal(started.id, 2);
    assert.equal(started.body.id, first);
    assert.equal(started.body.status, 'working');
    assert.equal(started.body.lastSeq, undefined);
    const repeated = await http.send(namespace + '/frame', 'redeliver', frame);
    assert.equal((await repeated.json()).duplicate, true);
    const staged = await http.send(namespace + '/frame', 'load', { ...frame, seq: 2, kind: 'pick' });
    assert.equal(staged.status, 200);
    const updated = await stream.next();
    assert.equal(updated.id, 3);
    assert.equal(updated.body.totals.tray, 1);
    assert.equal(updated.body.totals.settled, 0);
  } finally {
    stream.close();
  }
  const reconnect = await frames(http, first, { last: 1 });
  try {
    const latest = await reconnect.next();
    assert.equal(latest.id, 3);
    assert.equal(latest.body.id, first);
    assert.equal(latest.body.totals.tray, 1);
    assert.equal(latest.body.totals.open, 1140);
  } finally {
    reconnect.close();
  }
});

test('客户取消、版本轨迹和下载都反映同一原始办理，错误方法不改状态', async t => {
  const http = await session(t);
  const id = await placed(http, 'cancel');
  const url = '/api/tickets/' + id;
  const wrong = await http.get(url + '/cancel');
  assert.equal(wrong.status, 405);
  const initial = await (await http.get(url)).json();
  assert.equal(initial.status, 'waiting');
  const cancel = await http.send(url + '/cancel', 'withdraw', { revision: 1, memo: '顾客取消原单' });
  assert.equal(cancel.status, 200);
  assert.equal((await cancel.json()).status, 'cancelled');
  const trace = await (await http.get(url + '/trace?limit=1')).json();
  assert.equal(trace.next, 1);
  assert.equal(trace.rows[0].type, 'order');
  const last = await (await http.get(url + '/trace?after=1&limit=1')).json();
  assert.equal(last.rows[0].memo, '顾客取消原单');
  assert.equal(last.rows[0].totals.open, 0);
  assert.equal(last.next, null);
  assert.equal((await http.get(url + '/trace?limit=200')).status, 400);
  const download = await http.get(url + '/proof.csv');
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="handover-D-/);
  assert.match(await download.text(), /顾客取消原单/);
  const { rows } = await (await http.get('/api/inventory')).json();
  assert.equal(rows.find(row => row.sku === 'T01').available, 8);
});

test('交接视图冻结班结依据，重开链接合并班后更正且分页名单稳定', async t => {
  let mark = Date.UTC(2028, 3, 3, 10);
  const root = process.cwd();
  const server = serveCounter({ root, clock: () => new Date(mark += 1000).toISOString() });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const http = {
    get: route => fetch(base + route),
    send: (path, key, input) => fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Counter-Request': key },
      body: JSON.stringify(input),
    }),
  };
  const id = await placed(http, 'handover-order', { lines: [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }] });
  const frame = (kind, unit, seq) => http.send('/api/tickets/' + id + '/frame', 'hf' + seq,
    { epoch: 1, seq, kind, unit, memo: kind + unit });
  await frame('arm', 'T01-1', 1);
  await frame('pick', 'T01-1', 2);
  await frame('arm', 'S01-1', 3);
  await frame('jam', 'S01-1', 4);
  const trace = await (await http.get('/api/tickets/' + id + '/trace?limit=100')).json();
  const jamAt = trace.rows.find(row => row.type === 'jam').at;
  const cutoff = new Date(Date.parse(jamAt) + 1).toISOString();
  const created = await http.send('/api/handovers', 'h-create', { cutoff, memo: '夜班', statuses: ['blocked'] });
  assert.equal(created.status, 201);
  const handover = await created.json();
  assert.match(handover.id, /^H-/);
  assert.equal(handover.total, 1);
  assert.deepEqual(handover.groups, { short: 0, delivered: 0, blocked: 1, open: 0 });
  // 班结冻结为 blocked、金额未成立
  const frozen = handover.tickets[0];
  assert.equal(frozen.status, 'blocked');
  assert.equal(frozen.totals.settled, 0);
  assert.equal(frozen.changed, false);
  // 班后接班人按实物结清
  let cur = await (await http.get('/api/tickets/' + id)).json();
  await http.send('/api/tickets/' + id + '/take', 'h-take', { revision: cur.revision, memo: '接管' });
  cur = await (await http.get('/api/tickets/' + id)).json();
  await http.send('/api/tickets/' + id + '/manual', 'h-hand',
    { revision: cur.revision, kind: 'hand', unit: 'T01-1', memo: '班后交付' });
  cur = await (await http.get('/api/tickets/' + id)).json();
  await http.send('/api/tickets/' + id + '/manual', 'h-short',
    { revision: cur.revision, kind: 'short', unit: 'S01-1', memo: '班后缺货' });
  // 冷开同一链接：冻结依据不变，附带班后更正
  const reopen = await (await http.get('/api/handovers/' + handover.id)).json();
  const row = reopen.tickets[0];
  assert.equal(row.status, 'blocked');
  assert.equal(row.totals.settled, 0);
  assert.equal(row.changed, true);
  assert.equal(row.current.status, 'partial');
  assert.equal(row.current.delta, 650);
  assert.deepEqual(row.current.later.map(event => event.type), ['take', 'hand', 'short']);
  // 单据详情区分班结依据与班后记录
  const detail = await (await http.get('/api/handovers/' + handover.id + '/tickets/' + id)).json();
  assert.equal(detail.basis.at(-1).type, 'jam');
  assert.deepEqual(detail.later.map(event => event.type), ['take', 'hand', 'short']);
  assert.equal(detail.frozen.basis.totals.settled, 0);
  // 校验与 404
  const bad = await http.send('/api/handovers', 'h-bad', { cutoff: 'not-stamp', memo: 'x' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'handover');
  assert.equal((await http.get('/api/handovers/H-absent')).status, 404);
  const summaries = await (await http.get('/api/handovers')).json();
  assert.equal(summaries.handovers[0].id, handover.id);
});

test('静态资源、正文大小、媒体类型和不存在的取货单各自有明确响应', async t => {
  const http = await session(t, undefined, true);
  await mkdir(join(http.root, 'assets'));
  await Promise.all([
    writeFile(join(http.root, 'index.html'), '<main>取货</main>'),
    writeFile(join(http.root, 'counter.css'), 'main { color: indigo }'),
    writeFile(join(http.root, 'assets', 'start-abcd.js'), 'export const app = 1;'),
    writeFile(join(http.root, 'counter.sqlite3'), 'private test'),
  ]);
  const layout = await http.get('/#station');
  assert.match(await layout.text(), /取货/);
  assert.equal(layout.headers.get('cache-control'), 'no-cache');
  const css = await http.get('/counter.css');
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const script = await http.get('/assets/start-abcd.js');
  assert.match(script.headers.get('cache-control'), /immutable/);
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await http.get('/counter.sqlite3')).status, 404);
  assert.equal((await http.get('/api/tickets/D-' + 'a'.repeat(36) + '/events')).status, 404);
  for (const [type, body, status, code] of [
    ['text/plain', '{}', 415, 'media'],
    ['application/json', 'null', 400, 'json'],
    ['application/json', '[]', 400, 'json'],
    ['application/json', '{bad', 400, 'json'],
    ['application/json', JSON.stringify({ memo: 'a'.repeat(20000) }), 413, 'limit'],
  ]) {
    const response = await fetch(http.base + '/api/tickets', {
      method: 'POST', headers: { 'Content-Type': type }, body,
    });
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  }
});
