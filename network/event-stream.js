export function createStreams() {
  const streams = new Map();

  function send(response, snapshot) {
    if (response.destroyed) return;
    if (response.writableLength > 64 * 1024) {
      response.destroy();
      return;
    }
    response.write('id: ' + snapshot.revision + '\nevent: ticket\ndata: ' + JSON.stringify(snapshot) + '\n\n');
  }

  function connect(response, snapshot) {
    const id = snapshot.id;
    const current = streams.get(id) ?? new Set();
    current.add(response);
    streams.set(id, current);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    response.once('close', () => {
      current.delete(response);
      if (!current.size) streams.delete(id);
    });
    send(response, snapshot);
  }

  const ticker = setInterval(() => {
    for (const set of streams.values()) {
      for (const response of set) {
        if (response.writableLength > 64 * 1024) response.destroy();
        else response.write(': counter\n\n');
      }
    }
  }, 15000);
  ticker.unref();

  return {
    connect,
    publish: snapshot => {
      for (const response of streams.get(snapshot.id) ?? []) send(response, snapshot);
    },
    close: () => {
      clearInterval(ticker);
      for (const set of streams.values()) for (const response of set) response.end();
      streams.clear();
    },
  };
}
