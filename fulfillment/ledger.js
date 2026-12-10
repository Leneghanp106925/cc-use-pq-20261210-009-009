import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { assertCatalog, startingCatalog } from './catalog.js';
import { ensure, stable, token } from './contract.js';
import { shelfState } from './shelf.js';
import { assertTicket, assisted, cancel, deviceFrame, frameInput, order, takeOver } from './process.js';
import { shiftFigures, stockProof } from './reconcile.js';
import { stationRow, ticketCard, traceRow } from './readout.js';
import { buildHandover, withCurrent } from './handover.js';
import { handoverId, handoverInput } from './handover-guard.js';

const operations = { take: takeOver, manual: assisted, cancel };

export function createLedger(path, options = {}) {
  const clock = options.clock ?? (() => new Date().toISOString());
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 2400;
    CREATE TABLE IF NOT EXISTS catalog (single INTEGER PRIMARY KEY CHECK(single=1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS timeline (id TEXT, rev INTEGER, body TEXT NOT NULL, PRIMARY KEY(id,rev));
    CREATE TABLE IF NOT EXISTS frames (id TEXT, epoch INTEGER, seq INTEGER, body TEXT, rev INTEGER,
      PRIMARY KEY(id,epoch,seq));
    CREATE TABLE IF NOT EXISTS receipts (nonce TEXT PRIMARY KEY, signature TEXT NOT NULL, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS handovers (id TEXT PRIMARY KEY, body TEXT NOT NULL);
  `);
  const supplied = options.catalog ?? startingCatalog();
  let catalog;
  try {
    const prior = db.prepare('SELECT body FROM catalog WHERE single=1');
    const stored = prior.get();
    catalog = stored ? JSON.parse(stored.body) : supplied;
    assertCatalog(catalog);
    db.prepare('INSERT OR IGNORE INTO catalog VALUES (1,?)').run(JSON.stringify(catalog));
    catalog = JSON.parse(prior.get().body);
  } catch (error) {
    db.close();
    throw error;
  }
  const list = db.prepare('SELECT body FROM tickets ORDER BY rowid DESC');
  const read = db.prepare('SELECT body FROM tickets WHERE id=?');
  const write = db.prepare('INSERT INTO tickets VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
  const record = db.prepare('INSERT INTO timeline VALUES (?,?,?)');
  const history = db.prepare('SELECT body FROM timeline WHERE id=? AND rev>? ORDER BY rev LIMIT ?');
  const frameSeen = db.prepare('SELECT body, rev FROM frames WHERE id=? AND epoch=? AND seq=?');
  const stampFrame = db.prepare('INSERT INTO frames VALUES (?,?,?,?,?)');
  const previous = db.prepare('SELECT signature,result FROM receipts WHERE nonce=?');
  const receipt = db.prepare('INSERT INTO receipts VALUES (?,?,?)');
  const writeHandover = db.prepare('INSERT INTO handovers VALUES (?,?)');
  const readHandover = db.prepare('SELECT body FROM handovers WHERE id=?');
  const listHandovers = db.prepare('SELECT body FROM handovers ORDER BY rowid DESC');

  const tickets = () => list.all().map(item => JSON.parse(item.body));
  function get(id) {
    const row = read.get(token(id));
    ensure(row, 'missing', '找不到此取货单', 404);
    return JSON.parse(row.body);
  }

  function mutate(action, id, nonce, input) {
    token(nonce);
    const signature = JSON.stringify([action, id, stable(input)]);
    db.exec('BEGIN IMMEDIATE');
    try {
      const saved = previous.get(nonce);
      if (saved) {
        ensure(saved.signature === signature, 'receipt', '请求编号已用于不同办理', 409);
        db.exec('COMMIT');
        return { reply: JSON.parse(saved.result), changed: false };
      }
      let ticket;
      let event;
      if (action === 'order') {
        ({ ticket, event } = order(shelfState(catalog, tickets()), input));
      } else {
        ticket = get(id);
        if (action === 'frame') {
          const frame = frameInput(ticket, input);
          const stamped = frameSeen.get(id, frame.epoch, frame.seq);
          const body = JSON.stringify(frame);
          if (stamped) {
            ensure(stamped.body === body, 'frame_conflict', '相同设备序号包含不同事实', 409);
            const reply = { id, revision: stamped.rev, duplicate: true };
            receipt.run(nonce, signature, JSON.stringify(reply));
            db.exec('COMMIT');
            return { reply, changed: false };
          }
          event = deviceFrame(ticket, frame);
          stampFrame.run(id, frame.epoch, frame.seq, body, ticket.revision + 1);
        } else {
          ensure(Object.hasOwn(operations, action), 'action', '未知办理请求', 404);
          event = operations[action](ticket, input);
        }
        ticket.revision++;
      }
      assertTicket(ticket);
      write.run(ticket.id, JSON.stringify(ticket));
      shelfState(catalog, tickets());
      record.run(ticket.id, ticket.revision, JSON.stringify(traceRow(ticket, event, clock())));
      const reply = { id: ticket.id, revision: ticket.revision, status: ticket.status };
      receipt.run(nonce, signature, JSON.stringify(reply));
      db.exec('COMMIT');
      return { reply, changed: true, customer: ticketCard(ticket) };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function trace(id, cursor, limit) {
    const current = get(id);
    const rows = history.all(id, cursor, limit).map(row => JSON.parse(row.body));
    const last = rows.at(-1)?.rev ?? cursor;
    return { rows, next: last < current.revision ? last : null, current: current.revision };
  }

  function allTraceRows(id) {
    return history.all(id, 0, 1_000_000).map(row => JSON.parse(row.body));
  }

  function storedHandover(id) {
    const row = readHandover.get(handoverId(id));
    ensure(row, 'missing', '找不到该交接视图', 404);
    return JSON.parse(row.body);
  }

  // 班结：以交班人选定的时点冻结交接依据，之后订单再变化也不改动已存内容。
  function createHandover(input) {
    const request = handoverInput(input);
    const id = 'H-' + randomUUID();
    const latest = tickets();
    const body = buildHandover({
      id,
      memo: request.memo,
      cutoff: request.cutoff,
      from: request.from,
      to: request.to,
      statuses: request.statuses,
      loadRows: allTraceRows,
      tickets: latest,
    });
    writeHandover.run(id, JSON.stringify(body));
    return handoverPage(id, 0, 1_000_000);
  }

  // 重开交接：分页仍以冻结名单为准，班后变化只补充更正，不令订单重复或消失。
  function handoverPage(id, offset, limit) {
    const handover = storedHandover(id);
    const slice = handover.tickets.slice(offset, offset + limit).map(frozen => {
      const current = get(frozen.id);
      const later = allTraceRows(frozen.id).filter(row => row.at >= handover.cutoff);
      return withCurrent(frozen, current, later);
    });
    return {
      id: handover.id,
      memo: handover.memo,
      cutoff: handover.cutoff,
      from: handover.from,
      to: handover.to,
      statuses: handover.statuses,
      groups: handover.groups,
      counts: handover.counts,
      total: handover.tickets.length,
      offset,
      limit,
      next: offset + slice.length < handover.tickets.length ? offset + slice.length : null,
      tickets: slice,
    };
  }

  function handoverTicket(id, ticketId) {
    const handover = storedHandover(id);
    const frozen = handover.tickets.find(row => row.id === token(ticketId));
    ensure(frozen, 'missing', '该取货单不在本次交接范围内', 404);
    const rows = allTraceRows(frozen.id);
    const basisRows = rows.filter(row => row.at < handover.cutoff);
    const laterRows = rows.filter(row => row.at >= handover.cutoff);
    return {
      handover: { id: handover.id, cutoff: handover.cutoff, memo: handover.memo },
      frozen: withCurrent(frozen, get(frozen.id), laterRows),
      basis: basisRows,
      later: laterRows,
    };
  }

  function handoverSummaries() {
    return listHandovers.all().map(row => {
      const body = JSON.parse(row.body);
      return {
        id: body.id, memo: body.memo, cutoff: body.cutoff, createdAt: body.createdAt,
        from: body.from, to: body.to, statuses: body.statuses,
        groups: body.groups, counts: body.counts, total: body.tickets.length,
      };
    });
  }

  return {
    mutate, get, trace,
    createHandover, handoverPage, handoverTicket, handoverSummaries,
    menu: () => [...shelfState(catalog, tickets()).values()].map(({ sku, title, category, cents, available }) => ({
      sku, title, category, cents, available,
    })),
    station: () => {
      const latest = tickets();
      return { tickets: latest.map(stationRow), counts: shiftFigures(latest) };
    },
    inventory: () => stockProof(catalog, tickets()),
    customer: id => ticketCard(get(id)),
    close: () => db.close(),
  };
}
