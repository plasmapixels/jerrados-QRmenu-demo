// Promotions: sends an approved WhatsApp template to every subscribed patron, slowly enough
// to stay inside WhatsApp's rate limits. Also runs the daily birthday message.

import { nowIso } from './db.js';
import { fill } from './bot.js';
import { localToday, localMinutesNow } from './validators.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createBroadcaster({ db, wa, bot, config, clock = () => new Date(), logger = console, perSecond = 10 }) {
  const ts = () => nowIso(clock());

  /** Who a promotion goes to. Only patrons who said yes to promotions are ever included. */
  function audience(kind, { testNumber } = {}) {
    const base = 'SELECT * FROM patrons WHERE marketing_opt_in = 1';
    switch (kind) {
      case 'test': return db.prepare(`${base} AND wa_id = ?`).all(String(testNumber || '').replace(/\D/g, ''));
      case 'registered': return db.prepare(`${base} AND registered_at IS NOT NULL`).all();
      case 'birthday_month': {
        const month = localToday(config.timezone, clock()).slice(5, 7);
        return db.prepare(`${base} AND substr(dob, 6, 2) = ?`).all(month);
      }
      case 'subscribed':
      default: return db.prepare(base).all();
    }
  }

  async function sendTemplateTo(p, { template, language, params, headerImage }) {
    const bodyParams = (params || []).map((t) => fill(t, bot.vars(p)) || '-');
    return wa.template(p.wa_id, template, language, { bodyParams, headerImage: headerImage || undefined });
  }

  /** Starts a broadcast in the background and returns its id straight away. */
  function start({ template, language, params = [], headerImage, audienceKind = 'subscribed', testNumber, kind = 'promotion' }) {
    const recipients = audience(audienceKind, { testNumber });
    const r = db.prepare(`INSERT INTO broadcasts (kind, template, language, params, header_image, audience, total, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(kind, template, language, JSON.stringify(params), headerImage || null, audienceKind, recipients.length, ts());
    const id = Number(r.lastInsertRowid);
    const done = run(id, recipients, { template, language, params, headerImage }).catch((e) => logger.error(`[broadcast ${id}] ${e.message}`));
    return { id, total: recipients.length, done };
  }

  async function run(id, recipients, msg) {
    let sent = 0;
    let failed = 0;
    for (const p of recipients) {
      // Re-check in case they unsubscribed or deleted their data while this was running.
      const still = db.prepare('SELECT marketing_opt_in FROM patrons WHERE wa_id = ?').get(p.wa_id);
      if (!still?.marketing_opt_in) continue;
      try {
        const res = await sendTemplateTo(p, msg);
        const wamid = res?.messages?.[0]?.id;
        db.prepare('INSERT OR REPLACE INTO broadcast_recipients (broadcast_id, wa_id, wamid, status) VALUES (?, ?, ?, ?)').run(id, p.wa_id, wamid, 'sent');
        db.prepare('INSERT INTO messages (wa_id, direction, body, wamid, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(p.wa_id, 'out', `[template ${msg.template}]`, wamid, 'sent', ts());
        sent++;
      } catch (e) {
        db.prepare('INSERT OR REPLACE INTO broadcast_recipients (broadcast_id, wa_id, status, error) VALUES (?, ?, ?, ?)').run(id, p.wa_id, 'failed', e.message);
        failed++;
        logger.error(`[broadcast ${id} to ${p.wa_id}] ${e.message}`);
      }
      db.prepare('UPDATE broadcasts SET sent = ?, failed = ? WHERE id = ?').run(sent, failed, id);
      await sleep(1000 / perSecond);
    }
    db.prepare('UPDATE broadcasts SET finished_at = ? WHERE id = ?').run(ts(), id);
  }

  /** Sends the birthday template to subscribed patrons whose birthday is today (once a year each). */
  async function runBirthdays() {
    const b = config.birthday;
    if (!b?.enabled) return 0;
    const t = localToday(config.timezone, clock());
    if (localMinutesNow(config.timezone, clock()) < (b.send_hour ?? 10) * 60) return 0;
    const year = Number(t.slice(0, 4));
    const md = t.slice(5);
    const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
    const days = md === '02-28' && !leap ? ['02-28', '02-29'] : [md];
    const due = db.prepare(`SELECT * FROM patrons WHERE marketing_opt_in = 1 AND dob IS NOT NULL
                            AND substr(dob, 6, 5) IN (${days.map(() => '?').join(',')})
                            AND (last_birthday_year IS NULL OR last_birthday_year < ?)`).all(...days, year);
    for (const p of due) {
      db.prepare('UPDATE patrons SET last_birthday_year = ? WHERE wa_id = ?').run(year, p.wa_id);
      try {
        const res = await sendTemplateTo(p, { template: b.template, language: b.language, params: b.params, headerImage: b.header_image });
        db.prepare('INSERT INTO messages (wa_id, direction, body, wamid, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(p.wa_id, 'out', `[birthday template ${b.template}]`, res?.messages?.[0]?.id, 'sent', ts());
      } catch (e) {
        logger.error(`[birthday ${p.wa_id}] ${e.message}`);
      }
      await sleep(1000 / perSecond);
    }
    return due.length;
  }

  return { audience, start, runBirthdays };
}
