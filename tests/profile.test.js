import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { bundle } from '../probe/build.js';
import { account, layouts, ranges, streamDelta } from '../probe/accounting.js';
import { drawTimeline, windows } from '../storefront/timeline-plot.js';

test('真实打包将顾客、店员和轨迹拆到可判别的加载边界', async t => {
  const root = await mkdtemp(join(tmpdir(), 'counter-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { split, single } = await bundle(root);
  const home = split.scripts.find(item => item.entry);
  const branch = file => split.scripts.find(item => item.modules.includes('storefront/' + file));
  const ticker = branch('ticker.js');
  const job = branch('staff-ticket.js');
  const plot = branch('timeline-plot.js');
  const handoverList = branch('handover-list.js');
  const handoverTicket = branch('handover-ticket.js');
  const catalogPanel = branch('catalog-panel.js');
  const shared = split.scripts.find(item => item.modules.includes('storefront/parts.js'));
  assert.equal(new Set([home.path, ticker.path, job.path, plot.path,
    handoverList.path, handoverTicket.path, catalogPanel.path, shared.path]).size, 8);
  assert.ok(home.dynamic.includes(ticker.path));
  assert.ok(home.dynamic.includes(job.path));
  assert.ok(home.dynamic.includes(handoverList.path));
  assert.ok(home.dynamic.includes(handoverTicket.path));
  assert.ok(!home.imports.includes(job.path));
  assert.ok(!ticker.imports.includes(plot.path));
  assert.ok(job.dynamic.includes(plot.path));
  assert.ok(!home.modules.includes('storefront/catalog-panel.js'));
  assert.ok(catalogPanel.modules.includes('storefront/catalog-panel.js'));
  assert.ok(shared.modules.includes('fulfillment/catalog.js'));
  assert.ok(shared.modules.includes('storefront/http.js'));
  // 交接列表与交接详情是各自独立的按需块
  assert.ok(!handoverList.modules.includes('storefront/handover-ticket.js'));
  assert.ok(handoverTicket.imports.includes(handoverList.path));
  assert.equal(single.scripts.length, 1);
  assert.ok(single.scripts[0].modules.includes('storefront/timeline-plot.js'));
  assert.ok(home.body < single.scripts[0].body * .55);
  for (const store of [split, single]) {
    const text = await readFile(join(root, store.mode, 'index.html'), 'utf8');
    assert.ok(text.includes(store.entry));
    assert.ok(!text.includes('__ENTRY__'));
    for (const script of store.scripts) {
      const contents = await readFile(join(root, store.mode, script.path));
      assert.equal(contents.byteLength, script.body);
      assert.ok(script.brotli < script.body);
    }
  }
});

test('真实浏览器资源归因保留未传输缓存和分页查询，下发消息独立汇总', () => {
  const measured = account([
    { name: 'http://local/assets/menu.js', encodedBodySize: 4600, transferSize: 4900, startTime: 2.5, duration: 12.3 },
    { name: 'http://local/assets/job.js', encodedBodySize: 810, transferSize: 0, startTime: 14.1, duration: 1.2 },
    { name: 'http://local/api/tickets/D-example/trace?after=4&limit=4', encodedBodySize: 706,
      transferSize: 1006, startTime: 75.2, duration: 24.9 },
    { name: 'http://local/counter.css', encodedBodySize: 590, transferSize: 890, startTime: 2.3, duration: 3.4 },
  ]);
  assert.equal(measured.scripts.encodedBytes, 5410);
  assert.equal(measured.scripts.transferBytes, 4900);
  assert.equal(measured.business.transferBytes, 1006);
  assert.equal(measured.business.items[0].query, '?after=4&limit=4');
  assert.equal(measured.business.items[0].elapsed, 25);
  assert.equal(measured.other.items[0].path, '/counter.css');
  const stream = [
    { type: 'frame' }, { type: 'data', bytes: 15 },
    { type: 'open', path: '/api/tickets/D-other/events' }, { type: 'frame' }, { type: 'data', bytes: 220 },
  ];
  assert.deepEqual(streamDelta(stream, 2), {
    notifications: 1, dataBytes: 220, starts: ['/api/tickets/D-other/events'],
  });
  assert.deepEqual(streamDelta(stream, 5), { notifications: 0, dataBytes: 0, starts: [] });
});

test('执行覆盖的读取和布局窗口不把用户输入跳转当作自动布局位移', () => {
  const readout = ranges([
    { url: 'http://local/assets/app.js', functions: [
      { ranges: [{ count: 1 }] }, { ranges: [{ count: 0 }] }, { ranges: [{ count: 10 }] },
    ] },
    { url: 'http://local/runner', functions: [{ ranges: [{ count: 7 }] }] },
  ]);
  assert.deepEqual(readout, [{ path: '/assets/app.js', functions: 3, run: 2 }]);
  assert.equal(layouts([
    { at: 1, input: false, value: .05 },
    { at: 210, input: false, value: .03 },
    { at: 211, input: true, value: 5 },
    { at: 5000, input: false, value: .07 },
  ]), .08);
  assert.equal(layouts([{ at: 210, input: true, value: .8 }]), 0);
});

test('画布用同一总件数比例区分托盘与已交付且保留接管标记', () => {
  const series = [
    { rev: 1, type: 'order', totals: { tray: 0, collected: 0 } },
    { rev: 4, type: 'pick', totals: { tray: 2, collected: 0 } },
    { rev: 5, type: 'take', totals: { tray: 1, collected: 1 } },
    { rev: 6, type: 'hand', totals: { tray: 0, collected: 2 } },
  ];
  assert.deepEqual(windows(series), [
    { revision: 1, waiting: 0, delivered: 0, handover: false },
    { revision: 4, waiting: 1, delivered: 0, handover: false },
    { revision: 5, waiting: .5, delivered: .5, handover: true },
    { revision: 6, waiting: 0, delivered: 1, handover: false },
  ]);
  const draws = [];
  const fake = {
    clearRect: (...args) => draws.push(['clear', ...args]),
    fillRect: (...args) => draws.push(['rect', ...args]),
    fillText: (...args) => draws.push(['text', ...args]),
  };
  drawTimeline({ width: 640, height: 180, getContext: type => type === '2d' && fake }, series, 5);
  assert.deepEqual(draws[0], ['clear', 0, 0, 640, 180]);
  assert.equal(draws.filter(row => row[0] === 'rect').length, 9);
  assert.ok(draws.some(row => row[0] === 'text' && row[1] === '接管'));
});
