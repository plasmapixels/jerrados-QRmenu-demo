import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS patrons (
      wa_id TEXT PRIMARY KEY,            -- WhatsApp number, digits only (e.g. 66812345678)
      profile_name TEXT,                 -- name on their WhatsApp profile
      name TEXT,
      phone TEXT,                        -- contact number they gave, E.164
      email TEXT,
      dob TEXT,                          -- YYYY-MM-DD
      extra TEXT NOT NULL DEFAULT '{}',  -- answers to any extra questions you add
      privacy_consent_at TEXT,
      marketing_opt_in INTEGER NOT NULL DEFAULT 0,
      opt_in_at TEXT,
      opt_out_at TEXT,
      registered_at TEXT,
      created_at TEXT NOT NULL,
      last_inbound_at TEXT,
      state TEXT,                        -- where they are in a conversation flow
      draft TEXT,                        -- answers so far in that flow
      human_until TEXT,                  -- bot stays quiet until then while staff reply
      last_birthday_year INTEGER
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wa_id TEXT NOT NULL REFERENCES patrons(wa_id) ON DELETE CASCADE,
      date TEXT, time TEXT, party_size INTEGER, name TEXT, notes TEXT,
      extra TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending', -- pending | confirmed | declined | cancelled
      created_at TEXT NOT NULL,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS bookings_date ON bookings(date, time);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wa_id TEXT NOT NULL,
      direction TEXT NOT NULL,           -- in | out
      body TEXT,
      wamid TEXT,
      status TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_wa ON messages(wa_id, id);
    CREATE INDEX IF NOT EXISTS messages_wamid ON messages(wamid);

    CREATE TABLE IF NOT EXISTS processed (wamid TEXT PRIMARY KEY, at TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'promotion',
      template TEXT NOT NULL, language TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '[]', header_image TEXT,
      audience TEXT NOT NULL,
      total INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS broadcast_recipients (
      broadcast_id INTEGER NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
      wa_id TEXT NOT NULL,
      wamid TEXT, status TEXT, error TEXT,
      PRIMARY KEY (broadcast_id, wa_id)
    );
    CREATE INDEX IF NOT EXISTS broadcast_recipients_wamid ON broadcast_recipients(wamid);
  `);
  return db;
}

export const nowIso = (d = new Date()) => d.toISOString();
