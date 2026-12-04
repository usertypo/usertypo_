// Admin channel: chat message flags and contact-form messages, for admins only.
// Stored in the GlobalChat Durable Object's own SQLite storage (not D1), so it needs no D1 schema change.

export type AdminEntry = {
  id: number;
  kind: 'report' | 'contact';
  at: number;
  title: string;
  body: string;
  meta: Record<string, unknown>;
};

export const ADMIN_PAGE = 50;
export const MAX_REASON_CHARS = 300;
export const MAX_CONTACT_CHARS = 2000;

type Row = { id: number; kind: string; at: number; title: string; body: string; meta: string };

function toEntry(r: Row): AdminEntry {
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(String(r.meta || '{}')); } catch { /* keep empty */ }
  return {
    id: Number(r.id),
    kind: r.kind === 'contact' ? 'contact' : 'report',
    at: Number(r.at),
    title: String(r.title || ''),
    body: String(r.body || ''),
    meta,
  };
}

export class AdminFeed {
  constructor(private sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS admin_feed (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      at INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}'
    )`);
  }

  add(kind: AdminEntry['kind'], title: string, body: string, meta: Record<string, unknown>): AdminEntry {
    const at = Date.now();
    const row = this.sql
      .exec<{ id: number }>('INSERT INTO admin_feed (kind, at, title, body, meta) VALUES (?, ?, ?, ?, ?) RETURNING id',
        kind, at, title, body, JSON.stringify(meta))
      .one();
    return { id: Number(row.id), kind, at, title, body, meta };
  }

  /** One page older than `before` (or the newest), oldest first. */
  history(before: number): AdminEntry[] {
    const rows = before
      ? this.sql.exec<Row>('SELECT * FROM admin_feed WHERE id < ? ORDER BY id DESC LIMIT ?', before, ADMIN_PAGE).toArray()
      : this.sql.exec<Row>('SELECT * FROM admin_feed ORDER BY id DESC LIMIT ?', ADMIN_PAGE).toArray();
    return rows.map(toEntry).reverse();
  }

  latestId(): number {
    const row = this.sql.exec<{ id: number | null }>('SELECT MAX(id) AS id FROM admin_feed').one();
    return Number(row.id || 0);
  }
}

/** Trims, strips control characters, caps length. Returns '' when nothing is left. */
export function cleanText(value: unknown, max: number): string {
  return String(value == null ? '' : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}
