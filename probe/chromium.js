import { chromium } from 'playwright-core';
import { account, layouts, ranges, streamDelta } from './accounting.js';

export function launch() {
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

function listen() {
  window.layoutClues = [];
  window.longClues = [];
  performance.setResourceTimingBufferSize(2000);
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.layoutClues.push({ at: entry.startTime, input: entry.hadRecentInput, value: entry.value });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) window.longClues.push({ at: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });
}

export async function audience(browser, narrow) {
  const context = await browser.newContext({
    viewport: narrow ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: narrow, hasTouch: narrow, deviceScaleFactor: 1, acceptDownloads: true,
  });
  await context.addInitScript(listen);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const inspector = await context.newCDPSession(page);
  await inspector.send('Network.enable');
  await inspector.send('Network.clearBrowserCache');
  await inspector.send('Performance.enable');
  if (narrow) {
    await inspector.send('Network.emulateNetworkConditions', {
      offline: false, latency: 70, downloadThroughput: 585000, uploadThroughput: 200000,
    });
    await inspector.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  const stream = [];
  const ongoing = new Set();
  const phases = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  inspector.on('Network.responseReceived', event => {
    const path = new URL(event.response.url).pathname;
    if (!path.endsWith('/events')) return;
    ongoing.add(event.requestId);
    stream.push({ type: 'open', path });
  });
  inspector.on('Network.eventSourceMessageReceived', () => stream.push({ type: 'frame' }));
  inspector.on('Network.dataReceived', ({ requestId, dataLength }) => {
    if (ongoing.has(requestId)) stream.push({ type: 'data', bytes: dataLength });
  });
  inspector.on('Network.loadingFinished', ({ requestId }) => ongoing.delete(requestId));
  inspector.on('Network.loadingFailed', ({ requestId }) => ongoing.delete(requestId));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });

  async function observe(name, operate, initial = false) {
    const mark = stream.length;
    const start = initial ? 0 : await page.evaluate(() => {
      performance.clearResourceTimings();
      return performance.now();
    });
    let outcome;
    try {
      outcome = await operate();
    } catch (error) {
      const view = await page.locator('main').innerText().catch(() => '');
      throw new Error(name + ' @ ' + page.url() + '\n' + view + '\n' + errors.join('\n'), { cause: error });
    }
    const samples = await page.evaluate(async beginning => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        frames: window.layoutClues.filter(row => row.at >= beginning),
        long: window.longClues.filter(row => row.at >= beginning).map(row => Math.round(row.duration)),
        elapsed: Math.round(performance.now() - beginning),
        resources: performance.getEntriesByType('resource').map(entry => entry.toJSON()),
        over: document.documentElement.scrollWidth > window.innerWidth,
      };
    }, start);
    phases.push({
      name, elapsed: samples.elapsed, layoutShift: layouts(samples.frames), longTasks: samples.long,
      scrollOverflow: samples.over, live: streamDelta(stream, mark), ...account(samples.resources),
    });
    return outcome;
  }

  async function end() {
    const coverage = ranges(await page.coverage.stopJSCoverage());
    const performance = (await inspector.send('Performance.getMetrics')).metrics
      .filter(item => /^(ScriptDuration|LayoutDuration|TaskDuration|JSHeapUsedSize)$/.test(item.name));
    return { phases, coverage, errors, performance };
  }
  return { page, observe, end, get lastPhase() { return phases.at(-1); }, close: () => context.close() };
}
