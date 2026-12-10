import assert from 'node:assert/strict';

export async function pageAt(page, heading) {
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
  await page.locator('main[aria-busy="false"]').waitFor();
}

export async function viewStatus(page, state) {
  await page.locator('.header [data-status="' + state + '"]').waitFor();
  await page.locator('main[aria-busy="false"]').waitFor();
}

export async function buy(page) {
  await page.getByLabel('青柠苏打数量', { exact: true }).fill('1');
  await page.getByLabel('海盐米饼数量', { exact: true }).fill('1');
  assert.match(await page.locator('output').textContent(), /¥11.40/);
  await page.getByRole('button', { name: '提交取货单' }).click();
  await pageAt(page, '取货进度');
  await viewStatus(page, 'waiting');
  return page.url().split('/').at(-1);
}

export async function transition(page, kind, unit, memo, revision, manual = false) {
  await page.getByLabel('现场动作', { exact: true }).selectOption(kind);
  await page.getByLabel('商品单位', { exact: true }).selectOption(unit);
  await page.getByLabel('现场凭据', { exact: true }).fill(memo);
  await page.getByRole('button', { name: manual ? '保存人工处理' : '发送设备回执', exact: true }).click();
  await page.locator('[data-revision="' + revision + '"]').waitFor();
  await pageAt(page, '现场办理');
}

export async function acceptHandover(page) {
  await page.getByLabel('接管凭据').fill('当场确认托盘和货架');
  await page.getByRole('button', { name: '确认人工接管' }).click();
  await viewStatus(page, 'manual');
}

export async function oldFrame(page, id) {
  const reply = await page.evaluate(async ticket => {
    const response = await fetch('/api/tickets/' + ticket + '/frame', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Counter-Request': 'device-stale' },
      body: JSON.stringify({ epoch: 1, seq: 5, kind: 'pick', unit: 'S01-1', memo: '中断前滞留回执' }),
    });
    return { status: response.status, ...(await response.json()) };
  }, id);
  assert.equal(reply.status, 409);
  assert.equal(reply.code, 'authority');
  assert.equal(reply.detail.epoch, 2);
}

export async function inspect(page) {
  await page.getByRole('button', { name: '展开交付复盘' }).click();
  await page.getByRole('table', { name: '复盘流水' }).waitFor();
  const rows = page.getByRole('table', { name: '复盘流水' }).getByRole('row');
  assert.equal(await rows.count(), 5);
  await page.getByRole('button', { name: '读取下一段' }).click();
  await rows.filter({ hasText: '确认人工接管' }).waitFor();
  assert.equal(await rows.count(), 9);
  await page.getByLabel('选择事件版本').selectOption('6');
  assert.match(await page.getByRole('region', { name: '当前现场证据' }).innerText(), /当场确认托盘和货架/);
  const pending = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载交接凭据 CSV' }).click();
  const document = await pending;
  assert.match(document.suggestedFilename(), /^handover-D-/);
  const chunks = [];
  for await (const chunk of await document.createReadStream()) chunks.push(chunk);
  const normalized = Buffer.concat(chunks).toString().replace(/D-[a-f0-9-]{36}/g, '<单号>');
  assert.match(normalized, /确认货架确无该件/);
  assert.doesNotMatch(normalized, /中断前滞留回执/);
  return normalized;
}

export async function api(page, method, path, body) {
  return page.evaluate(async ({ method, path, body }) => {
    const response = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json', 'X-Counter-Request': 'probe-' + Math.random().toString(36).slice(2) } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await response.json();
    return { status: response.status, body: json };
  }, { method, path, body });
}

export async function apiOrder(page, lines, key) {
  const reply = await api(page, 'POST', '/tickets', { lines });
  assert.equal(reply.status, 201);
  return reply.body.id;
}

export async function apiFrame(page, id, seq, kind, unit, epoch = 1) {
  const reply = await api(page, 'POST', '/tickets/' + id + '/frame',
    { epoch, seq, kind, unit, memo: '设备记录 ' + kind + ' ' + unit + ' ' + seq });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body;
}

export async function apiTake(page, id, revision, memo) {
  const reply = await api(page, 'POST', '/tickets/' + id + '/take', { revision, memo });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body;
}

export async function apiManual(page, id, revision, kind, unit, memo) {
  const reply = await api(page, 'POST', '/tickets/' + id + '/manual', { revision, kind, unit, memo });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body;
}

const allStatuses = ['waiting', 'working', 'blocked', 'manual', 'complete', 'partial', 'empty', 'cancelled'];

export async function apiHandover(page, cutoff, statuses = allStatuses, extra = {}) {
  const reply = await api(page, 'POST', '/handovers', { cutoff, statuses, ...extra });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body;
}

// 用 UI 表单生成交接，验证日期范围与状态筛选能随表单提交并由链接还原。
// 调用方需先把页面打开在菜单页。
export async function createHandoverUI(page, cutoffLocal) {
  await page.evaluate(hash => { location.hash = hash; }, 'handovers');
  await pageAt(page, '班次交接');
  await page.getByLabel('班结时点（本地时间）').fill(cutoffLocal);
  await page.getByRole('button', { name: '生成交接视图' }).click();
  await pageAt(page, '班次交接视图');
  return page.url().split('#')[1];
}
