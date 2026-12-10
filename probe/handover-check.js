import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { serveCounter } from '../network/start.js';
import { audience, launch } from './chromium.js';
import { pageAt } from './commands.js';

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

async function seed(base) {
  const post = async (path, body, key) => {
    const res = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counter-Request': key },
      body: JSON.stringify(body),
    });
    return res.json();
  };
  // 单 A：班结时暂停（blocked），接班人之后结清
  const a = (await post('/api/tickets', { lines: [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }] }, 'a')).id;
  const frame = async (id, kind, unit, n) => {
    const cur = await (await fetch(base + '/api/tickets/' + id)).json();
    return post('/api/tickets/' + id + '/frame',
      { epoch: cur.epoch, seq: cur.lastSeq + 1, kind, unit, memo: kind + ' ' + unit }, 'f' + n);
  };
  await frame(a, 'arm', 'T01-1', 1); await frame(a, 'pick', 'T01-1', 2);
  await frame(a, 'arm', 'S01-1', 3); await frame(a, 'jam', 'S01-1', 4);
  // 单 B：班结前已全部交付
  const b = (await post('/api/tickets', { lines: [{ sku: 'T02', quantity: 1 }] }, 'b')).id;
  await frame(b, 'arm', 'T02-1', 5); await frame(b, 'pick', 'T02-1', 6); await frame(b, 'collect', 'T02-1', 7);
  const jamAt = (await (await fetch(base + '/api/tickets/' + a + '/trace?limit=100')).json())
    .rows.find(row => row.type === 'jam').at;
  // 班结时点晚于全部种子事件，保证两单都在本班；仍严格用字符串比较划界
  return { a, b, cutoff: new Date(Date.parse(jamAt) + 60_000).toISOString() };
}

async function run(browser, mode) {
  const origin = await start(mode);
  const viewer = await audience(browser, true); // 窄屏 + 节流，模拟接班人冷开
  const page = viewer.page;
  const report = { mode, phases: [], errors: [] };
  try {
    const { a, b, cutoff } = await seed(origin.base);
    // 交班人在班结后生成交接（用宽屏无关，直接 API 冻结）
    const handover = await (await fetch(origin.base + '/api/handovers', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counter-Request': 'h1' },
      body: JSON.stringify({ cutoff, memo: '夜班交接', statuses: ['waiting', 'working', 'blocked', 'manual', 'closed'] }),
    })).json();
    const link = origin.base + '/#handover/' + handover.id;

    await viewer.observe('冷开旧交接链接', async () => {
      await page.goto(link);
      await pageAt(page, '交接视图');
      await page.getByRole('heading', { name: '班结数量与待办' }).waitFor();
      await page.getByRole('heading', { name: '班后更正提示' }).waitFor();
    }, true);

    // 班结数字与三类去向可读
    const main = page.locator('main');
    assert.match(await main.innerText(), /暂停未确认去向（1）/);
    assert.match(await main.innerText(), /已经交出（1）/);
    assert.match(await main.innerText(), /班结确认缺货（0）/);
    assert.match(await main.innerText(), /夜班交接/);
    assert.match(await main.innerText(), /状态筛选/);

    // 接班人随后按实物结清 A（班后）
    const send = async (path, body, key) => (await fetch(origin.base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Counter-Request': key },
      body: JSON.stringify(body),
    })).json();
    const cur = await (await fetch(origin.base + '/api/tickets/' + a)).json();
    await send('/api/tickets/' + a + '/take', { revision: cur.revision, memo: '接班人接管' }, 't1');
    let c2 = await (await fetch(origin.base + '/api/tickets/' + a)).json();
    await send('/api/tickets/' + a + '/manual', { revision: c2.revision, kind: 'hand', unit: 'T01-1', memo: '接班人交付苏打' }, 'm1');
    c2 = await (await fetch(origin.base + '/api/tickets/' + a)).json();
    await send('/api/tickets/' + a + '/manual', { revision: c2.revision, kind: 'short', unit: 'S01-1', memo: '接班人确认缺货' }, 'm2');

    // 冷缓存重开同一旧链接
    const client = await page.context().newCDPSession(page);
    await client.send('Network.clearBrowserCache');
    await viewer.observe('班后冷开旧交接链接看更正', async () => {
      await page.reload();
      await pageAt(page, '交接视图');
      await page.getByText('班后更正 1 单').waitFor();
    }, true);
    const reopened = page.locator('main');
    assert.match(await reopened.innerText(), /班结「暂停交付」→ 班后「部分取货已结清」/);
    assert.match(await reopened.innerText(), /已交付金额差额 \+¥6\.50/);
    // 冻结分组数字不变，名单不重复
    assert.match(await reopened.innerText(), /暂停未确认去向（1）/);
    assert.equal(await page.getByText('查看交接依据').count(), 2);

    // 点有班后更正的那张单：查班结依据 + 班后记录
    await viewer.observe('打开单据交接依据', async () => {
      const row = page.locator('tr', { hasText: '班后有更正' });
      await row.getByRole('link', { name: '查看交接依据' }).click();
      await pageAt(page, '交接单据核对');
    });
    const detail = page.locator('main');
    assert.match(await detail.innerText(), /班结时的交接依据/);
    assert.match(await detail.innerText(), /所据现场记录/);
    assert.match(await detail.innerText(), /班后实际办理（归后续班）/);
    assert.match(await detail.innerText(), /接班人交付苏打/);
    assert.match(await detail.innerText(), /接班人确认缺货/);
    assert.match(await detail.innerText(), /差额属于这些后续记录/);
    assert.match(await detail.innerText(), /单笔现场复盘（日常核对）/);

    // 回到交接视图翻页稳定（这里 2 单，limit=6 单页；验证无重复按钮异常即可）
    await page.getByRole('link', { name: '返回交接视图' }).click();
    await pageAt(page, '交接视图');

    const ended = await viewer.end();
    report.phases = ended.phases;
    report.errors = ended.errors;
    report.coverage = ended.coverage;
    return report;
  } finally {
    await viewer.close();
    await origin.close();
  }
}

const browser = await launch();
try {
  const split = await run(browser, 'split');
  console.log(JSON.stringify(split, null, 2));
  assert.deepEqual(split.errors, []);
  const cold = split.phases[0];
  const totalBytes = cold.scripts.encodedBytes + cold.business.encodedBytes;
  console.log('COLD scripts+business encoded bytes:', totalBytes);
  console.log('COLD layoutShift:', cold.layoutShift);
  assert.ok(totalBytes <= 16 * 1024, '首屏脚本+业务响应须不超过 16 KiB，实际 ' + totalBytes);
  assert.ok(cold.layoutShift <= 0.1, 'CLS 须不高于 0.10，实际 ' + cold.layoutShift);
} finally {
  await browser.close();
}
