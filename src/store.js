import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, event TEXT NOT NULL,
        mode TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (tenant, event, mode)
      );
      CREATE TABLE IF NOT EXISTS optouts (contact TEXT PRIMARY KEY);
    `);
  }

  make(shipment, tenant, mode, contact, now) {
    const existing = this.db.prepare('SELECT data FROM conversations WHERE tenant = ? AND event = ? AND mode = ?')
      .get(tenant, shipment.ndr_id, mode);
    if (existing) return JSON.parse(existing.data);
    const conversation = {
      id: randomUUID(), shipment, tenant, mode, contact,
      status: 'waiting', created: now, messages: [], timeline: [], draft: {},
      language: shipment.language
    };
    this.db.prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?)')
      .run(conversation.id, tenant, shipment.ndr_id, mode, JSON.stringify(conversation));
    return conversation;
  }

  get(id) {
    const row = this.db.prepare('SELECT data FROM conversations WHERE id = ?').get(id);
    return row && JSON.parse(row.data);
  }

  save(c) {
    this.db.prepare('UPDATE conversations SET data = ? WHERE id = ?').run(JSON.stringify(c), c.id);
  }

  list() {
    return this.db.prepare('SELECT data FROM conversations ORDER BY rowid DESC').all().map(row => JSON.parse(row.data));
  }

  optedOut(contact) {
    return Boolean(this.db.prepare('SELECT 1 FROM optouts WHERE contact = ?').get(contact));
  }

  optOut(contact) {
    this.db.prepare('INSERT OR IGNORE INTO optouts VALUES (?)').run(contact);
  }
}
