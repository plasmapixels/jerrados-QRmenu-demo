// A tiny in-memory stand-in for the SQLite database, covering only the statements the
// conversation engine (src/bot.js) uses. It lets the browser demo run the real bot code.

export function createDemoDb() {
  const patrons = new Map();
  const bookings = [];
  const messages = [];
  const processed = new Set();
  let nextBookingId = 1;
  const none = { changes: 0 };

  function prepare(sql) {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT * FROM patrons WHERE wa_id')) {
      return { get: (id) => (patrons.has(id) ? { ...patrons.get(id) } : undefined) };
    }
    if (s.startsWith('UPDATE patrons SET')) {
      const keys = [...s.matchAll(/(\w+) = \?/g)].map((m) => m[1]).filter((k) => k !== 'wa_id');
      return {
        run: (...a) => {
          const p = patrons.get(a.at(-1));
          if (!p) return none;
          keys.forEach((k, i) => { p[k] = a[i]; });
          return { changes: 1 };
        },
      };
    }
    if (s.startsWith('INSERT INTO patrons')) {
      return {
        run: (waId, profileName, createdAt, lastInbound) => {
          const p = patrons.get(waId);
          if (p) {
            p.profile_name = profileName ?? p.profile_name;
            p.last_inbound_at = lastInbound;
          } else {
            patrons.set(waId, {
              wa_id: waId, profile_name: profileName, name: null, phone: null, email: null, dob: null, extra: '{}',
              privacy_consent_at: null, marketing_opt_in: 0, opt_in_at: null, opt_out_at: null, registered_at: null,
              created_at: createdAt, last_inbound_at: lastInbound, state: null, draft: null, human_until: null, last_birthday_year: null,
            });
          }
          return { changes: 1 };
        },
      };
    }
    if (s.startsWith('INSERT OR IGNORE INTO processed')) {
      return { run: (id) => (processed.has(id) ? none : (processed.add(id), { changes: 1 })) };
    }
    if (s.startsWith('INSERT INTO messages')) {
      return { run: (wa_id, direction, body) => { messages.push({ wa_id, direction, body }); return { changes: 1 }; } };
    }
    if (s.startsWith('INSERT INTO bookings')) {
      return {
        run: (wa_id, date, time, party_size, name, notes, extra, created_at) => {
          const id = nextBookingId++;
          bookings.push({ id, wa_id, date, time, party_size, name, notes, extra, status: 'pending', created_at, updated_at: null });
          return { changes: 1, lastInsertRowid: id };
        },
      };
    }
    if (s.startsWith('SELECT * FROM bookings WHERE id')) {
      return { get: (id) => { const b = bookings.find((x) => x.id === id); return b && { ...b }; } };
    }
    if (s.startsWith('UPDATE bookings SET status')) {
      return {
        run: (status, updatedAt, id) => {
          const b = bookings.find((x) => x.id === id);
          if (!b) return none;
          Object.assign(b, { status, updated_at: updatedAt });
          return { changes: 1 };
        },
      };
    }
    const del = s.match(/^DELETE FROM (\w+) WHERE wa_id = \?$/);
    if (del) {
      return {
        run: (id) => {
          if (del[1] === 'patrons') patrons.delete(id);
          const list = { bookings, messages }[del[1]];
          if (list) for (let i = list.length - 1; i >= 0; i--) if (list[i].wa_id === id) list.splice(i, 1);
          return { changes: 1 };
        },
      };
    }
    if (s.startsWith('UPDATE messages SET') || s.startsWith('UPDATE broadcast_recipients')) return { run: () => none };
    throw new Error(`Demo database does not support: ${s}`);
  }

  return { prepare, exec() {}, patrons, bookings, messages };
}

export const nowIso = (d = new Date()) => d.toISOString();
