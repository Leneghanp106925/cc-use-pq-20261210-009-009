function total(list) {
  return {
    encodedBytes: list.reduce((value, row) => value + row.body, 0),
    transferBytes: list.reduce((value, row) => value + row.transfer, 0),
    items: list,
  };
}

export function account(entries) {
  const scripts = [];
  const business = [];
  const other = [];
  for (const resource of entries) {
    const url = new URL(resource.name);
    const row = {
      path: url.pathname, query: url.search,
      body: resource.encodedBodySize, transfer: resource.transferSize,
      began: Math.round(resource.startTime), elapsed: Math.round(resource.duration),
    };
    if (row.path.startsWith('/assets/') && row.path.endsWith('.js')) scripts.push(row);
    else if (row.path.startsWith('/api/')) business.push(row);
    else other.push(row);
  }
  return { scripts: total(scripts), business: total(business), other: total(other) };
}

export function ranges(entries) {
  return entries.filter(source => new URL(source.url).pathname.startsWith('/assets/'))
    .map(({ url, functions }) => ({
      path: new URL(url).pathname,
      functions: functions.length,
      run: functions.filter(fn => fn.ranges[0]?.count > 0).length,
    })).sort((a, b) => a.path.localeCompare(b.path));
}

export function layouts(timing) {
  let top = 0;
  let start = -Infinity;
  let recent = -Infinity;
  let score = 0;
  for (const frame of timing.filter(row => !row.input).sort((a,b) => a.at - b.at)) {
    if (frame.at - recent > 1000 || frame.at - start > 5000) {
      start = frame.at;
      score = 0;
    }
    score += frame.value;
    top = Math.max(top, score);
    recent = frame.at;
  }
  return Math.round(top * 100000) / 100000;
}

export function streamDelta(capture, mark) {
  const columns = capture.slice(mark);
  return {
    notifications: columns.filter(row => row.type === 'frame').length,
    dataBytes: columns.filter(row => row.type === 'data').reduce((sum, row) => sum + row.bytes, 0),
    starts: columns.filter(row => row.type === 'open').map(row => row.path),
  };
}
