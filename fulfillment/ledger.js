import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { assertCatalog, startingCatalog } from './catalog.js';
import { ensure, stable, token } from './contract.js';
import { shelfState } from './shelf.js';
import { buildHandover, handoverMeta, handoverRowView, handoverTicketView } from './handoff.js';
import { assertTicket, assisted, cancel, deviceFrame, frameInput, order, takeOver } from './process.js';
import { shiftFigures, stockProof } from './reconcile.js';
import { stationRow, ticketCard, traceRow } from './readout.js';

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
  const handoverWrite = db.prepare('INSERT INTO handovers VALUES (?,?)');
  const handoverList = db.prepare('SELECT body FROM handovers ORDER BY rowid DESC');
  const handoverRead = db.prepare('SELECT body FROM handovers WHERE id=?');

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

  function handover(nonce, input) {
    token(nonce);
    const signature = JSON.stringify(['handover', stable(input)]);
    db.exec('BEGIN IMMEDIATE');
    try {
      const saved = previous.get(nonce);
      if (saved) {
        ensure(saved.signature === signature, 'receipt', '请求编号已用于不同办理', 409);
        db.exec('COMMIT');
        return { reply: JSON.parse(saved.result), changed: false };
      }
      const id = 'H-' + randomUUID();
      const doc = buildHandover({
        id, input, now: clock(), tickets: tickets(),
        histories: ticketId => history.all(ticketId, 0, 100000).map(row => JSON.parse(row.body)),
      });
      handoverWrite.run(id, JSON.stringify(doc));
      const reply = { id: doc.id, cutoff: doc.cutoff, total: doc.rows.length, counts: doc.counts };
      receipt.run(nonce, signature, JSON.stringify(reply));
      db.exec('COMMIT');
      return { reply, changed: true };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function handoverIndex() {
    return handoverList.all().map(row => handoverMeta(JSON.parse(row.body)));
  }

  function handoverDoc(id) {
    const row = handoverRead.get(token(id));
    ensure(row, 'missing', '找不到这次班次交接', 404);
    return JSON.parse(row.body);
  }

  function handoverPage(id, cursor, limit) {
    const doc = handoverDoc(id);
    const page = doc.rows.slice(cursor, cursor + limit);
    const liveIndex = new Map();
    for (const row of page) {
      const current = read.get(row.id);
      if (current) liveIndex.set(row.id, JSON.parse(current.body));
    }
    const last = cursor + page.length;
    return {
      id: doc.id,
      meta: handoverMeta(doc),
      rows: page.map(row => handoverRowView(row, liveIndex.get(row.id) ?? null)),
      next: last < doc.rows.length ? last : null,
    };
  }

  function handoverTicket(id, ticketId) {
    const doc = handoverDoc(id);
    const current = read.get(ticketId);
    const live = current ? JSON.parse(current.body) : null;
    const snapshot = doc.rows.find(row => row.id === ticketId);
    const later = live && snapshot
      ? history.all(ticketId, snapshot.revision, live.revision).map(row => JSON.parse(row.body))
      : [];
    return handoverTicketView(doc, ticketId, live, later);
  }

  return {
    mutate, get, trace,
    handover, handoverIndex, handoverPage, handoverTicket, handoverDoc,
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
