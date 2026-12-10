import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serveCounter } from '../network/start.js';
import { audience, launch } from './chromium.js';
import { acceptHandover, buy, inspect, oldFrame, pageAt, transition, viewStatus } from './commands.js';

async function start(mode) {
  let time = Date.UTC(2028, 3, 3, 10);
  const server = serveCounter({
    root: resolve('dist', mode), clock: () => new Date(time += 4330).toISOString(),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

async function run(browser, mode) {
  const origin = await start(mode);
  const shopper = await audience(browser, true);
  const employee = await audience(browser, false);
  const desk = employee.page;
  const kiosk = shopper.page;
  const seen = [];
  try {
    await shopper.observe('窄屏冷开菜单', async () => {
      await kiosk.goto(origin.base);
      await pageAt(kiosk, '当前可选商品');
      assert.equal(await kiosk.locator('input[type=number]').count(), 8);
    }, true);
    const id = await shopper.observe('提交订单和订阅', () => buy(kiosk));
    seen.push('waiting');
    await employee.observe('店员打开实物办理', async () => {
      await desk.goto(origin.base + '/#station');
      await pageAt(desk, '店员工作台');
      await desk.getByRole('link', { name: '现场办理' }).click();
      await pageAt(desk, '现场办理');
    }, true);
    await shopper.observe('等待设备交付状态', () => employee.observe('模拟逐件拣取后中断', async () => {
      await transition(desk, 'arm', 'T01-1', '启动苏打拣取', 2);
      await transition(desk, 'pick', 'T01-1', '苏打进入托盘', 3);
      await transition(desk, 'arm', 'S01-1', '启动米饼拣取', 4);
      await transition(desk, 'jam', 'S01-1', '出料传感器未确认', 5);
      await viewStatus(kiosk, 'blocked');
    }));
    seen.push('blocked');
    await shopper.observe('接管后的实物状态', () => employee.observe('接管并拒绝迟到回执', async () => {
      await acceptHandover(desk);
      await viewStatus(kiosk, 'manual');
      await oldFrame(desk, id);
      const units = desk.getByRole('table', { name: '实物去向' });
      assert.match(await units.getByRole('row').filter({ hasText: 'T01-1' }).innerText(), /在交付托盘/);
      assert.match(await units.getByRole('row').filter({ hasText: 'S01-1' }).innerText(), /正在拣取/);
    }));
    seen.push('manual');
    const settlement = await shopper.observe('收取部分商品后结清', () => employee.observe('人工逐件结清', async () => {
      await transition(desk, 'hand', 'T01-1', '当面交付苏打', 7, true);
      await transition(desk, 'short', 'S01-1', '确认货架确无该件', 8, true);
      await viewStatus(kiosk, 'partial');
      const paid = await kiosk.locator('[data-total=settled]').textContent();
      const excluded = await kiosk.locator('[data-total=unpaid]').textContent();
      assert.equal(paid, '已交付 ¥6.50');
      assert.equal(excluded, '未交付已结清 ¥4.90');
      return { paid, excluded, goods: await kiosk.getByRole('table', { name: '实际去向' }).innerText() };
    }));
    seen.push('partial');
    const evidence = await employee.observe('按需复盘与分页', () => inspect(desk));
    await shopper.observe('重开后读取已结清快照', async () => {
      const response = kiosk.waitForResponse(reply => reply.url().endsWith('/events'));
      await kiosk.reload();
      await response;
      await viewStatus(kiosk, 'partial');
      assert.equal(await kiosk.locator('[data-total=settled]').textContent(), settlement.paid);
    }, true);
    const client = await shopper.end();
    const staff = await employee.end();
    assert.deepEqual(client.errors, []);
    assert.deepEqual(staff.errors, []);
    assert.ok(client.phases.every(phase => !phase.scrollOverflow));
    assert.ok(client.coverage.length > 0 && staff.coverage.length > 0);
    return { client, staff, result: { seen, settlement, evidence } };
  } finally {
    await Promise.all([shopper.close(), employee.close()]);
    await origin.close();
  }
}

function compare(split, single, manifest) {
  assert.deepEqual(split.result, single.result);
  const small = split.client.phases[0];
  const unified = single.client.phases[0];
  const coldSplit = small.scripts.encodedBytes;
  const coldSingle = unified.scripts.encodedBytes;
  assert.ok(coldSplit > 0 && coldSplit < coldSingle * .55);
  assert.deepEqual(small.business.items.map(row => row.path), ['/api/menu']);
  // 菜单首屏：路由入口 + 共享工具块 + 菜单视图块，均为按需分包而非整包
  const menuChunk = manifest.scripts.find(item => item.modules.includes('storefront/catalog-panel.js')).path;
  const sharedChunk = manifest.scripts.find(item => item.modules.includes('storefront/parts.js')).path;
  assert.deepEqual(small.scripts.items.map(row => row.path).sort(),
    [manifest.entry, menuChunk, sharedChunk].sort());
  assert.ok(!small.scripts.items.some(row => row.path.endsWith('timeline-panel-' ) ||
    row.path.includes('handover') || row.path.includes('staff-')));
  const timeline = manifest.scripts.find(chunk => chunk.modules.includes('storefront/timeline-panel.js')).path;
  assert.ok(split.client.phases.every(phase => phase.scripts.items.every(row => row.path !== timeline)));
  assert.ok(split.staff.phases.slice(0,-1).every(phase => phase.scripts.items.every(row => row.path !== timeline)));
  const expanded = split.staff.phases.at(-1);
  assert.ok(expanded.scripts.items.some(row => row.path === timeline));
  assert.equal(expanded.business.items.filter(row => row.path.endsWith('/trace')).length, 2);
  const live = split.client.phases[1].live;
  assert.equal(live.starts.length, 1);
  assert.match(live.starts[0], /\/events$/);
  assert.ok(live.notifications >= 1);
  return {
    splitBytes: coldSplit, singleBytes: coldSingle,
    transferSplit: small.scripts.transferBytes, transferSingle: unified.scripts.transferBytes,
    saving: Math.round((1 - coldSplit / coldSingle) * 1000) / 10,
  };
}

function brief({ result, ...profiles }) {
  return { ...profiles, statusJourney: result.seen, settlement: result.settlement,
    auditSHA: createHash('sha256').update(result.evidence).digest('hex') };
}

const browser = await launch();
try {
  const manifest = JSON.parse(await readFile('dist/split/manifest.json', 'utf8'));
  const split = await run(browser, 'split');
  const single = await run(browser, 'single');
  console.log(JSON.stringify({
    chromium: browser.version(), mobile: { dimensions: [390, 844], latency: 70, cpu: 3 },
    home: compare(split, single, manifest), split: brief(split), single: brief(single),
  }, null, 2));
} finally {
  await browser.close();
}
