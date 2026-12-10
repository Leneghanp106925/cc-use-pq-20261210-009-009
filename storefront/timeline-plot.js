export function windows(rows) {
  const maximum = Math.max(1, ...rows.map(row => row.totals.tray + row.totals.collected));
  return rows.map(row => ({
    revision: row.rev,
    waiting: row.totals.tray / maximum,
    delivered: row.totals.collected / maximum,
    handover: row.type === 'take',
  }));
}

export function drawTimeline(canvas, rows, chosen) {
  const painter = canvas.getContext('2d');
  const work = windows(rows);
  const { width, height } = canvas;
  painter.clearRect(0, 0, width, height);
  const dx = Math.min(68, (width - 48) / Math.max(rows.length, 1));
  const bar = Math.min(42, dx * .65);
  const peak = height - 56;
  painter.font = '14px sans-serif';
  painter.textAlign = 'center';
  for (const [index, step] of work.entries()) {
    const x = 24 + index * dx;
    const floor = height - 34;
    const delivered = step.delivered * peak;
    const waiting = step.waiting * peak;
    if (step.revision === chosen) {
      painter.fillStyle = '#dce1fb';
      painter.fillRect(x - 5, 12, bar + 10, height - 24);
    }
    painter.fillStyle = '#5660b3';
    painter.fillRect(x, floor - delivered, bar, delivered);
    painter.fillStyle = '#846726';
    painter.fillRect(x, floor - delivered - waiting, bar, waiting);
    painter.fillStyle = '#283458';
    painter.fillText(step.handover ? '接管' : String(step.revision), x + bar / 2, height - 13);
  }
}
