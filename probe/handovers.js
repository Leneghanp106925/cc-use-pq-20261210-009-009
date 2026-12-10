import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { serveCounter } from '../network/start.js';
import { audience, launch } from './chromium.js';
import { api, apiFrame, apiHandover, apiManual, apiOrder, apiTake, createHandoverUI, pageAt } from './commands.js';

const allStatuses = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];
const budgetBytes = 16 * 1024;

function start(mode) {
  let slot = 0;
  const clock = () => new Date(Date.UTC(2029, 2, 4, 8, slot++)).toISOString();
  const server = serveCounter({ root: resolve('dist', mode), clock });
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveStart({
      base: 'http://127.0.0.1:' + server.address().port,
      close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }),
    }));
  });
}

async function seed(page) {
  // 跨班单：班结时暂停、托盘上有一件，接班人之后按实物结清
  const blocked = await apiOrder(page, [{ sku: 'T01', quantity: 1 }, { sku: 'S01', quantity: 1 }], 'seed-blocked');
  await apiFrame(page, blocked, 1, 'arm', 'T01-1');
  await apiFrame(page, blocked, 2, 'pick', 'T01-1');
  await apiFrame(page, blocked, 3, 'arm', 'S01-1');
  await apiFrame(page, blocked, 4, 'jam', 'S01-1');

  // 已交出单：班结前全部交付
  const done = await apiOrder(page, [{ sku: 'T03', quantity: 1 }], 'seed-done');
  await apiFrame(page, done, 1, 'arm', 'T03-1');
  await apiFrame(page, done, 2, 'pick', 'T03-1');
  await apiFrame(page, done, 3, 'collect', 'T03-1');

  // 缺货已结清单：班结前人工确认缺货
  const short = await apiOrder(page, [{ sku: 'T02', quantity: 1 }], 'seed-short');
  await apiFrame(page, short, 1, 'arm', 'T02-1');
  await apiFrame(page, short, 2, 'jam', 'T02-1');
  await apiTake(page, short, 3, '班结前接管');
  await apiManual(page, short, 4, 'short', 'T02-1', '班结前确认乌龙缺货');
  return { blocked, done, short };
}

function bytes(phase) {
  return phase.scripts.encodedBytes + phase.business.encodedBytes;
}

async function run(browser, mode) {
  const origin = await start(mode);
  // seed、表单操作、接班人冷开各自独立页面，避免 resource timing 跨流程累计
  const setup = await audience(browser, true);
  const clerk = await audience(browser, true);
  const successor = await audience(browser, true);
  const seedPage = setup.page;
  const formPage = clerk.page;
  const page = successor.page;
  const captures = {};  try {
    await seedPage.goto(origin.base);
    await pageAt(seedPage, '当前可选商品');
    const tickets = await seed(seedPage);

    // 班结：以 10:00 为界生成交接（全部记录都在 08:xx，早于切点）
    const cutoff = '2029-03-04T10:00:00.000Z';
    const handover = await apiHandover(seedPage, cutoff, allStatuses);
    assert.equal(handover.total, 3);
    assert.deepEqual(handover.counts.buckets, { open: 1, short: 1, delivered: 1, cancelled: 0 });
    assert.equal(handover.counts.todos, 1);

    // 接班人之后才按实物结清跨班单（班后记录）
    await apiTake(seedPage, tickets.blocked, 5, '接班人接管核对托盘');
    await apiManual(seedPage, tickets.blocked, 6, 'hand', 'T01-1', '接班人当面交付苏打');
    await apiManual(seedPage, tickets.blocked, 7, 'short', 'S01-1', '接班人确认米饼缺货');
    // 班后新单，绝不能出现在旧交接里
    const late = await apiOrder(seedPage, [{ sku: 'S02', quantity: 1 }], 'seed-late');
    await setup.close();

    // 表单路径：日期范围与状态筛选随表单提交，链接可重新打开并还原
    await formPage.goto(origin.base);
    await pageAt(formPage, '当前可选商品');
    const filteredHash = await clerk.observe('表单生成带筛选的交接', async () => {
      const hash = await createHandoverUI(formPage, '2029-03-04T10:30');
      const filtered = await api(formPage, 'GET', '/' + hash);
      assert.equal(filtered.status, 200);
      assert.deepEqual(filtered.body.meta.statuses, allStatuses);
      return hash;
    });
    assert.match(filteredHash, /^handovers\/H-[0-9a-f-]{36}(\?from=[^&]*&statuses=blocked)?/);
    assert.match(filteredHash, /statuses=blocked/);
    await clerk.close();

    // 冷缓存打开旧交接链接：班结数字与更正提示首屏可读（该页面此前未访问过应用）
    await successor.observe('冷开旧交接链接读取冻结数字与更正', async () => {
      const client = await page.context().newCDPSession(page);
      await client.send('Network.clearBrowserCache');
      await page.goto(origin.base + '/#handovers/' + handover.id);
      await pageAt(page, '班次交接视图');
      await page.getByText('待确认去向 1 单').waitFor();
      await page.getByText(/更正提示：1 张单班后有新记录/).waitFor();
      const rows = page.getByRole('table', { name: '交接单据（冻结顺序）' }).getByRole('row');
      assert.equal(await rows.count(), 4); // 表头 + 3 张冻结单
      assert.equal(await page.getByText(late.slice(-8).toUpperCase()).count(), 0);
    }, true);
    const coldPhase = successor.lastPhase;
    captures.cold = bytes(coldPhase);
    if (mode === 'split') {
      assert.ok(captures.cold > 0 && captures.cold <= budgetBytes,
        '首屏脚本与业务响应 ' + captures.cold + ' B 超过 16 KiB');
    }
    assert.ok(coldPhase.layoutShift <= 0.10, 'CLS ' + coldPhase.layoutShift + ' 高于 0.10');

    // 继续查看其他页：班后变化不令单据重复或消失（本例只有一页，验证再次打开仍为同一冻结集）
    await successor.observe('重开分页仍是冻结集合', async () => {
      await page.reload();
      await pageAt(page, '班次交接视图');
      const rows = page.getByRole('table', { name: '交接单据（冻结顺序）' }).getByRole('row');
      assert.equal(await rows.count(), 4);
    });

    // 选择现场凭据：详情解释班结数字，并展示班后差额归属
    await successor.observe('打开单据交接依据并核对差额', async () => {
      await page.getByRole('link', { name: '查看交接依据' }).first().click();
      await pageAt(page, '交接依据');
      const text = await page.locator('main').innerText();
      assert.match(text, /班结时所据现场记录/);
      assert.match(text, /拣取暂停/);
      assert.match(text, /当时尚待办理（金额尚未成立） ¥11.40/);
      assert.match(text, /接班人当面交付苏打/);
      assert.match(text, /相对班结的已交付差额 ¥6.50/);
      assert.match(text, /相对班结新增的未交付结清 ¥4.90/);
      assert.match(text, /版本 8/);
    });
    const detailPhase = successor.lastPhase;
    captures.detail = bytes(detailPhase);
    if (mode === 'split') {
      assert.ok(captures.detail <= budgetBytes, '详情脚本与业务响应 ' + captures.detail + ' B 超过 16 KiB');
    }
    assert.ok(detailPhase.layoutShift <= 0.10, '详情 CLS ' + detailPhase.layoutShift + ' 高于 0.10');

    // 日常单笔现场复盘与下载仍可从详情进入
    await successor.observe('详情可进入单笔现场复盘', async () => {
      await page.getByRole('link', { name: '打开单笔现场复盘' }).click();
      await pageAt(page, '现场办理');
      assert.ok(await page.getByRole('button', { name: '展开交付复盘' }).count());
    });

    const profile = await successor.end();
    assert.deepEqual(profile.errors, []);
    return {
      profile,
      result: {
        buckets: handover.counts.buckets,
        todos: handover.counts.todos,
        coldBytes: captures.cold, detailBytes: captures.detail,
        coldLayout: coldPhase.layoutShift, detailLayout: detailPhase.layoutShift,
        coldScripts: coldPhase.scripts.encodedBytes, coldBusiness: coldPhase.business.encodedBytes,
        detailScripts: detailPhase.scripts.encodedBytes, detailBusiness: detailPhase.business.encodedBytes,
        filteredHash: filteredHash.replace(/H-[0-9a-f-]{36}/, 'H-<id>'),
      },
    };
  } finally {
    await successor.close();
    await clerk.close().catch(() => {});
    await setup.close().catch(() => {});
    await origin.close();
  }
}

const browser = await launch();
try {
  const split = await run(browser, 'split');
  const single = await run(browser, 'single');
  // 两种构建的业务结果与合规判定必须一致；字节数因整包与分包策略不同，只各自对照预算
  const pick = entry => {
    const result = { ...entry.result };
    delete result.coldBytes;
    delete result.detailBytes;
    delete result.coldScripts;
    delete result.coldBusiness;
    delete result.detailScripts;
    delete result.detailBusiness;
    return result;
  };
  assert.deepEqual(pick(split), pick(single));
  // 16 KiB 是门店实际使用的分包（split）构建门槛；single 是整包对照，只验证业务结果一致
  assert.ok(split.result.coldBytes <= budgetBytes, 'split 冷开 ' + split.result.coldBytes + ' B 超预算');
  assert.ok(split.result.detailBytes <= budgetBytes, 'split 详情 ' + split.result.detailBytes + ' B 超预算');
  for (const [label, entry] of [['split', split], ['single', single]]) {
    console.error('[' + label + '] cold=' + entry.result.coldBytes + ' detail=' + entry.result.detailBytes
      + ' coldCLS=' + entry.result.coldLayout + ' detailCLS=' + entry.result.detailLayout);
  }
  console.log(JSON.stringify({
    chromium: browser.version(),
    constraints: { viewport: [390, 844], latencyMs: 70, cpuSlowdown: 3, budgetBytes, maxCLS: 0.1 },
    split: split.result,
    single: single.result,
    coldResources: split.profile.phases.find(phase => phase.name.startsWith('冷开旧交接')),
    detailResources: split.profile.phases.find(phase => phase.name.startsWith('打开单据交接依据')),
  }, null, 2));
} finally {
  await browser.close();
}
