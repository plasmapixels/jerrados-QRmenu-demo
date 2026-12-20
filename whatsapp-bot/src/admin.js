// Staff dashboard at /admin: patrons, bookings, chats with live replies, and promotions.
// Protected by HTTP Basic auth (user "admin", password ADMIN_PASSWORD) plus a CSRF token on every form.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { formatDate, formatDob } from './validators.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha = (s) => createHash('sha256').update(String(s)).digest();
// Spreadsheet apps run cells that start with = + - @ as formulas; prefix them so patron input can't.
const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && !/^\+\d{6,15}$/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '');

export function createAdmin({ db, bot, broadcaster, config, password, wa, status = {}, clock = () => new Date() }) {
  const csrf = createHmac('sha256', String(password)).update('csrf').digest('hex');
  const tz = config.timezone;

  function authorized(req) {
    const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
    if (!m) return false;
    const [user, ...rest] = Buffer.from(m[1], 'base64').toString().split(':');
    return user === 'admin' && timingSafeEqual(sha(rest.join(':')), sha(password));
  }

  function page(title, body, flash) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(config.business_name)} WhatsApp</title><meta name="robots" content="noindex">
<style>
:root{--ink:#1c2b22;--muted:#5f6b63;--line:#dfe5e0;--bg:#f6f8f6;--accent:#1f7a4d;--warn:#b3261e}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg)}
header{background:var(--ink);color:#fff;padding:12px 20px;display:flex;gap:20px;align-items:center;flex-wrap:wrap}
header b{font-size:17px}header a{color:#cfe3d6;text-decoration:none}header a:hover{color:#fff}
main{max-width:1100px;margin:0 auto;padding:20px}h1{font-size:22px;margin:0 0 16px}h2{font-size:17px;margin:24px 0 8px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:16px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.stat b{display:block;font-size:26px}.stat span{color:var(--muted)}
table{width:100%;border-collapse:collapse;background:#fff}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:13px;color:var(--muted);font-weight:600}td small{color:var(--muted)}.wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
input,select,textarea{font:inherit;padding:8px;border:1px solid var(--line);border-radius:6px;width:100%}textarea{min-height:80px}
label{display:block;margin:10px 0 4px;font-weight:600}.hint{color:var(--muted);font-size:13px;margin:4px 0 0}
button,.btn{font:inherit;background:var(--accent);color:#fff;border:0;border-radius:6px;padding:8px 14px;cursor:pointer;text-decoration:none;display:inline-block}
button.ghost{background:#fff;color:var(--ink);border:1px solid var(--line)}button.danger{background:var(--warn)}
form.inline{display:inline}.row{display:flex;gap:8px;align-items:end;flex-wrap:wrap}.row>*{flex:1;min-width:160px}
.pill{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;background:#eef2ef}.pill.pending{background:#fff3cd}.pill.confirmed{background:#d7f0e0}.pill.declined,.pill.cancelled{background:#f8dcda}
.chat{display:flex;flex-direction:column;gap:6px}.msg{max-width:75%;padding:8px 12px;border-radius:10px;white-space:pre-wrap;word-wrap:break-word}
.msg.in{background:#fff;border:1px solid var(--line);align-self:flex-start}.msg.out{background:#dcf3e4;align-self:flex-end}.msg small{display:block;color:var(--muted);font-size:11px}
.flash{background:#d7f0e0;border:1px solid #a8d8b9;padding:10px 14px;border-radius:8px;margin-bottom:16px}.warn{color:var(--warn)}
</style></head><body><header><b>${esc(config.business_name)} · WhatsApp</b>
<a href="/admin">Overview</a><a href="/admin/bookings">Bookings</a><a href="/admin/patrons">Patrons</a><a href="/admin/broadcast">Promotions</a><a href="/admin/setup">Setup</a></header>
<main>${status.dryRun ? '<div class="flash" style="background:#fff3cd;border-color:#eed27a">Not connected to WhatsApp yet: messages are only printed in the server log. <a href="/admin/setup">Finish setup</a></div>' : ''}${flash ? `<div class="flash">${esc(flash)}</div>` : ''}${body}</main></body></html>`;
  }

  const form = (action, inner, cls = 'inline') => `<form class="${cls}" method="post" action="${esc(action)}"><input type="hidden" name="_csrf" value="${csrf}">${inner}</form>`;
  const pill = (s) => `<span class="pill ${esc(s)}">${esc(s)}</span>`;

  function bookingRows(rows) {
    if (!rows.length) return '<div class="card">No bookings yet.</div>';
    return `<div class="wrap"><table><tr><th>#</th><th>When</th><th>Guests</th><th>Name</th><th>Notes</th><th>Status</th><th></th></tr>
${rows.map((b) => `<tr><td>${b.id}</td><td>${esc(formatDate(b.date))}<br><small>${esc(b.time)}</small></td><td>${esc(b.party_size)}</td>
<td><a href="/admin/patrons/${esc(b.wa_id)}">${esc(b.name || b.wa_id)}</a><br><small>+${esc(b.wa_id)}</small></td><td>${esc(b.notes || '')}</td><td>${pill(b.status)}</td>
<td>${b.status === 'pending' ? form(`/admin/bookings/${b.id}`, '<button name="status" value="confirmed">Confirm</button> <button class="ghost" name="status" value="declined">Decline</button>')
    : b.status === 'confirmed' ? form(`/admin/bookings/${b.id}`, '<button class="ghost" name="status" value="cancelled">Cancel</button>') : ''}</td></tr>`).join('')}</table></div>`;
  }

  function overview(flash) {
    const one = (sql, ...a) => Object.values(db.prepare(sql).get(...a))[0];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(clock());
    const stats = [
      ['Contacts', one('SELECT COUNT(*) FROM patrons')],
      ['VIP members', one('SELECT COUNT(*) FROM patrons WHERE registered_at IS NOT NULL')],
      ['Subscribed to promotions', one('SELECT COUNT(*) FROM patrons WHERE marketing_opt_in = 1')],
      ['Bookings waiting', one("SELECT COUNT(*) FROM bookings WHERE status = 'pending'")],
      ['Waiting for the team', one('SELECT COUNT(*) FROM patrons WHERE human_until > ?', clock().toISOString())],
    ];
    const pending = db.prepare("SELECT * FROM bookings WHERE status = 'pending' ORDER BY date, time").all();
    const upcoming = db.prepare("SELECT * FROM bookings WHERE status = 'confirmed' AND date >= ? ORDER BY date, time LIMIT 20").all(today);
    const handoffs = db.prepare('SELECT * FROM patrons WHERE human_until > ? ORDER BY last_inbound_at DESC').all(clock().toISOString());
    return page('Overview', `<h1>Overview</h1><div class="stats">${stats.map(([l, n]) => `<div class="card stat"><b>${n}</b><span>${l}</span></div>`).join('')}</div>
${handoffs.length ? `<h2>Waiting for the team</h2><div class="card">${handoffs.map((p) => `<a href="/admin/patrons/${esc(p.wa_id)}">${esc(p.name || p.profile_name || p.wa_id)}</a>`).join(' · ')}</div>` : ''}
<h2>Bookings to confirm</h2>${bookingRows(pending)}<h2>Upcoming confirmed bookings</h2>${bookingRows(upcoming)}`, flash);
  }

  function bookings(url, flash) {
    const status = url.searchParams.get('status') || '';
    const rows = status
      ? db.prepare('SELECT * FROM bookings WHERE status = ? ORDER BY date DESC, time DESC LIMIT 500').all(status)
      : db.prepare('SELECT * FROM bookings ORDER BY date DESC, time DESC LIMIT 500').all();
    const tabs = ['', 'pending', 'confirmed', 'declined', 'cancelled']
      .map((s) => `<a href="/admin/bookings${s ? `?status=${s}` : ''}">${s ? (status === s ? `<b>${s}</b>` : s) : (status ? 'all' : '<b>all</b>')}</a>`).join(' · ');
    return page('Bookings', `<h1>Bookings</h1><p>${tabs} · <a href="/admin/bookings.csv">Download CSV</a></p>${bookingRows(rows)}`, flash);
  }

  function patrons(url) {
    const q = (url.searchParams.get('q') || '').trim();
    const like = `%${q}%`;
    const rows = q
      ? db.prepare('SELECT * FROM patrons WHERE name LIKE ? OR profile_name LIKE ? OR wa_id LIKE ? OR email LIKE ? OR phone LIKE ? ORDER BY created_at DESC LIMIT 500').all(like, like, like, like, like)
      : db.prepare('SELECT * FROM patrons ORDER BY created_at DESC LIMIT 500').all();
    return page('Patrons', `<h1>Patrons</h1>
<form class="row" method="get"><input name="q" value="${esc(q)}" placeholder="Search name, number or email"><button>Search</button><a class="btn" href="/admin/patrons.csv">Download CSV</a></form><br>
<div class="wrap"><table><tr><th>Name</th><th>Phone</th><th>Email</th><th>Birthday</th><th>Promotions</th><th>Joined</th></tr>
${rows.map((p) => `<tr><td><a href="/admin/patrons/${esc(p.wa_id)}">${esc(p.name || p.profile_name || '(no name)')}</a>${p.registered_at ? '' : '<br><small>not registered</small>'}</td>
<td>${esc(p.phone || `+${p.wa_id}`)}</td><td>${esc(p.email || '')}</td><td>${esc(formatDob(p.dob))}</td><td>${p.marketing_opt_in ? 'Yes' : 'No'}</td><td><small>${esc(when(p.registered_at || p.created_at))}</small></td></tr>`).join('') || '<tr><td colspan="6">Nobody yet.</td></tr>'}
</table></div>`);
  }

  function patron(waId, flash) {
    const p = db.prepare('SELECT * FROM patrons WHERE wa_id = ?').get(waId);
    if (!p) return null;
    const msgs = db.prepare('SELECT * FROM (SELECT * FROM messages WHERE wa_id = ? ORDER BY id DESC LIMIT 200) ORDER BY id').all(waId);
    const bks = db.prepare('SELECT * FROM bookings WHERE wa_id = ? ORDER BY date DESC').all(waId);
    const extra = Object.entries(JSON.parse(p.extra || '{}'));
    const inWindow = p.last_inbound_at && clock() - new Date(p.last_inbound_at) < 24 * 3600_000;
    const handling = p.human_until && p.human_until > clock().toISOString();
    return page(p.name || p.wa_id, `<h1>${esc(p.name || p.profile_name || `+${p.wa_id}`)}</h1>
<div class="card"><table>
<tr><th>WhatsApp</th><td>+${esc(p.wa_id)} ${p.profile_name ? `<small>(profile: ${esc(p.profile_name)})</small>` : ''}</td></tr>
<tr><th>Contact number</th><td>${esc(p.phone || '')}</td></tr><tr><th>Email</th><td>${esc(p.email || '')}</td></tr>
<tr><th>Birthday</th><td>${esc(formatDob(p.dob))}</td></tr>
${extra.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}
<tr><th>Privacy consent</th><td>${p.privacy_consent_at ? esc(when(p.privacy_consent_at)) : 'No'}</td></tr>
<tr><th>Promotions</th><td>${p.marketing_opt_in ? `Subscribed ${esc(when(p.opt_in_at))}` : `Not subscribed${p.opt_out_at ? ` (unsubscribed ${esc(when(p.opt_out_at))})` : ''}`}</td></tr>
</table></div>
<h2>Chat</h2><div class="card"><div class="chat">${msgs.map((m) => `<div class="msg ${m.direction}">${esc(m.body)}<small>${esc(when(m.created_at))}${m.direction === 'out' && m.status ? ` · ${esc(m.status)}` : ''}</small></div>`).join('') || 'No messages.'}</div></div>
<div class="card">${handling ? `<p>The bot is paused for this chat while the team replies. ${form(`/admin/patrons/${p.wa_id}/release`, '<button class="ghost">Hand back to the bot</button>')}</p>` : ''}
${inWindow ? form(`/admin/patrons/${p.wa_id}/reply`, '<label for="text">Reply as the team</label><textarea id="text" name="text" required maxlength="4096"></textarea><p class="hint">Sending pauses the bot for this chat so it doesn\'t talk over you.</p><button>Send on WhatsApp</button>', '')
    : '<p class="warn">This person last wrote more than 24 hours ago, so WhatsApp only allows approved templates. Use Promotions with the audience "One number (test)".</p>'}</div>
<h2>Bookings</h2>${bookingRows(bks)}
<h2>Data</h2><div class="card">${form(`/admin/patrons/${p.wa_id}/delete`, '<button class="danger" onclick="return confirm(\'Permanently delete this person, their bookings and chat?\')">Delete all their data</button>')}
<p class="hint">Use this if someone asks you to erase their data in person or by email. They can also do it themselves by sending DELETE MY DATA.</p></div>`, flash);
  }

  function broadcast(flash) {
    const counts = Object.fromEntries(['subscribed', 'registered', 'birthday_month'].map((k) => [k, broadcaster.audience(k).length]));
    const history = db.prepare('SELECT * FROM broadcasts ORDER BY id DESC LIMIT 30').all();
    return page('Promotions', `<h1>Promotions</h1>
<div class="card"><p>WhatsApp only lets businesses start a conversation with an <b>approved message template</b>. Create and get templates approved in
<a href="https://business.facebook.com/wa/manage/message-templates/" target="_blank" rel="noopener">WhatsApp Manager</a> first, then send them here.
Only patrons who said yes to promotions are included, and anyone who replies STOP is removed automatically.</p>
${form('/admin/broadcast', `
<div class="row"><div><label for="template">Template name</label><input id="template" name="template" required pattern="[a-z0-9_]+" placeholder="weekend_promo"></div>
<div><label for="language">Language code</label><input id="language" name="language" required value="en" placeholder="en, en_US, th"></div></div>
<label for="params">Template variables, one per line</label><textarea id="params" name="params" placeholder="{name}&#10;20% off pizzas this weekend"></textarea>
<p class="hint">Line 1 fills {{1}} in your template, line 2 fills {{2}}, and so on. {name} becomes each patron's name.</p>
<label for="header_image">Header image URL (only if the template has an image header)</label><input id="header_image" name="header_image" type="url" placeholder="https://…/promo.jpg">
<div class="row"><div><label for="audience">Send to</label><select id="audience" name="audience">
<option value="test">One number (test first!)</option>
<option value="subscribed">Everyone subscribed (${counts.subscribed})</option>
<option value="registered">VIP members subscribed (${counts.registered})</option>
<option value="birthday_month">Subscribed, birthday this month (${counts.birthday_month})</option></select></div>
<div><label for="test_number">Test number (with country code)</label><input id="test_number" name="test_number" placeholder="66812345678"></div></div>
<p class="hint">The test number must belong to someone subscribed, such as your own phone after you join the VIP list.</p><br>
<button onclick="return this.form.audience.value==='test' || confirm('Send this promotion now?')">Send</button>`, '')}</div>
<h2>History</h2><div class="wrap"><table><tr><th>When</th><th>Template</th><th>Audience</th><th>Sent</th><th>Failed</th><th>Status</th></tr>
${history.map((b) => `<tr><td><small>${esc(when(b.created_at))}</small></td><td>${esc(b.template)} <small>${esc(b.language)}</small>${b.kind !== 'promotion' ? ` <small>(${esc(b.kind)})</small>` : ''}</td><td>${esc(b.audience)}</td><td>${b.sent} / ${b.total}</td><td>${b.failed}</td><td>${b.finished_at ? 'Done' : 'Sending…'}</td></tr>`).join('') || '<tr><td colspan="6">Nothing sent yet.</td></tr>'}</table></div>`, flash);
  }

  async function setup(req) {
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'your-server';
    const proto = /^(localhost|127\.|\[::1\])/.test(host) ? 'http' : 'https';
    const webhook = `${proto}://${host}/webhook`;
    let number = null;
    let numberError = null;
    if (!status.dryRun) {
      try { number = await wa.phoneInfo(); } catch (e) { numberError = e.message; }
    }
    const ok = (good, text) => `<td>${good ? '✅' : '⬜'}</td><td>${text}</td>`;
    const digits = number?.display_phone_number?.replace(/\D/g, '');
    return page('Setup', `<h1>Setup</h1>
<div class="wrap"><table>
<tr>${ok(number, status.dryRun ? 'WhatsApp token and phone number ID: <b>not set</b>. Add WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to the server settings, then restart.'
    : number ? `Connected to <b>${esc(number.display_phone_number)}</b> (${esc(number.verified_name)})${number.quality_rating ? `, quality ${esc(number.quality_rating)}` : ''}`
      : `Meta rejected the token or phone number ID: <span class="warn">${esc(numberError)}</span>`)}</tr>
<tr>${ok(status.hasAppSecret, status.hasAppSecret ? 'App secret is set, so fake webhook calls are rejected.' : 'WHATSAPP_APP_SECRET is not set.')}</tr>
<tr>${ok(status.verifyToken, `In Meta: WhatsApp > Configuration > Webhook, enter<br>Callback URL: <code>${esc(webhook)}</code><br>Verify token: <code>${esc(status.verifyToken || '(set WHATSAPP_VERIFY_TOKEN first)')}</code><br>then subscribe to the <b>messages</b> field.`)}</tr>
<tr>${ok(status.lastWebhookAt, status.lastWebhookAt ? `Last message from WhatsApp: ${esc(when(status.lastWebhookAt))}` : 'No message from WhatsApp since the server started. Once the webhook is set, send the number a message.')}</tr>
<tr>${ok(status.staffNumbers?.length, status.staffNumbers?.length ? `Staff alerts go to ${status.staffNumbers.map((n) => `+${esc(n)}`).join(', ')}` : 'STAFF_NUMBERS is not set, so nobody gets booking alerts on WhatsApp.')}</tr>
</table></div>
${digits ? `<h2>Try it from your phone</h2><div class="card"><p><a class="btn" href="https://wa.me/${digits}?text=Hi">Open WhatsApp and say hi</a></p>
<p class="hint">Patrons can use the same link: <code>https://wa.me/${digits}?text=Hi</code>. Put it on your website or Instagram, or turn it into a QR code for the tables.</p></div>` : ''}
<p class="hint">Staff alerts only reach staff phones that have messaged the bot in the last 24 hours (a WhatsApp rule). Staff should send the bot "hi" at the start of each shift, or keep this dashboard open.</p>`);
  }

  function csv(res, filename, header, rows) {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` });
    res.end(`\uFEFF${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}`);
  }

  const redirect = (res, to, flash) => { res.writeHead(303, { Location: flash ? `${to}${to.includes('?') ? '&' : '?'}flash=${encodeURIComponent(flash)}` : to }); res.end(); };
  const html = (res, body, status = 200) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' }); res.end(body); };

  /** Returns true if it handled the request. */
  async function handle(req, res, url, rawBody) {
    if (!url.pathname.startsWith('/admin')) return false;
    if (!authorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="WhatsApp dashboard", charset="UTF-8"' });
      res.end('Sign in with user name admin and your ADMIN_PASSWORD.');
      return true;
    }
    const path = url.pathname.replace(/\/+$/, '') || '/admin';
    const flash = url.searchParams.get('flash');

    if (req.method === 'POST') {
      const f = new URLSearchParams(rawBody.toString());
      if (f.get('_csrf') !== csrf) { html(res, 'Form expired. Go back, reload and try again.', 403); return true; }
      let m;
      if ((m = path.match(/^\/admin\/bookings\/(\d+)$/))) {
        const status = f.get('status');
        if (['confirmed', 'declined', 'cancelled'].includes(status)) await bot.setBookingStatus(Number(m[1]), status);
        let back = '/admin';
        try { const r = new URL(req.headers.referer); if (r.pathname.startsWith('/admin')) back = r.pathname + r.search.replace(/[?&]flash=[^&]*/g, ''); } catch { /* no referer */ }
        return redirect(res, back, `Booking #${m[1]} ${status}; the guest has been told.`), true;
      }
      if ((m = path.match(/^\/admin\/patrons\/(\d+)\/reply$/))) {
        const text = (f.get('text') || '').trim();
        const ok = text && (await bot.staffReply(m[1], text));
        return redirect(res, `/admin/patrons/${m[1]}`, ok ? 'Sent.' : 'Could not send; see the server log.'), true;
      }
      if ((m = path.match(/^\/admin\/patrons\/(\d+)\/release$/))) {
        bot.releaseToBot(m[1]);
        return redirect(res, `/admin/patrons/${m[1]}`, 'The bot will answer this chat again.'), true;
      }
      if ((m = path.match(/^\/admin\/patrons\/(\d+)\/delete$/))) {
        bot.erasePatron(m[1]);
        return redirect(res, '/admin/patrons', 'Deleted.'), true;
      }
      if (path === '/admin/broadcast') {
        const template = (f.get('template') || '').trim();
        const language = (f.get('language') || '').trim();
        if (!/^[a-z0-9_]+$/.test(template) || !/^[a-zA-Z_]{2,10}$/.test(language)) return redirect(res, '/admin/broadcast', 'Check the template name and language code.'), true;
        const params = (f.get('params') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const r = broadcaster.start({
          template, language, params, headerImage: (f.get('header_image') || '').trim() || undefined,
          audienceKind: f.get('audience') || 'test', testNumber: f.get('test_number'),
        });
        const msg = r.total ? `Sending to ${r.total} ${r.total === 1 ? 'person' : 'people'}. Refresh to follow progress.` : 'Nobody matched that audience (a test number must be subscribed).';
        return redirect(res, '/admin/broadcast', msg), true;
      }
      html(res, 'Not found', 404);
      return true;
    }

    if (path === '/admin') return html(res, overview(flash)), true;
    if (path === '/admin/bookings') return html(res, bookings(url, flash)), true;
    if (path === '/admin/patrons') return html(res, patrons(url)), true;
    if (path === '/admin/broadcast') return html(res, broadcast(flash)), true;
    if (path === '/admin/setup') return html(res, await setup(req)), true;
    if (path === '/admin/patrons.csv') {
      const rows = db.prepare('SELECT * FROM patrons ORDER BY created_at').all();
      csv(res, 'patrons.csv', ['whatsapp', 'name', 'profile_name', 'phone', 'email', 'birthday', 'promotions', 'privacy_consent_at', 'opt_in_at', 'opt_out_at', 'registered_at', 'first_contact', 'extra'],
        rows.map((p) => [`+${p.wa_id}`, p.name, p.profile_name, p.phone, p.email, p.dob, p.marketing_opt_in ? 'yes' : 'no', p.privacy_consent_at, p.opt_in_at, p.opt_out_at, p.registered_at, p.created_at, p.extra === '{}' ? '' : p.extra]));
      return true;
    }
    if (path === '/admin/bookings.csv') {
      const rows = db.prepare('SELECT * FROM bookings ORDER BY date, time').all();
      csv(res, 'bookings.csv', ['id', 'date', 'time', 'guests', 'name', 'whatsapp', 'notes', 'status', 'requested_at'],
        rows.map((b) => [b.id, b.date, b.time, b.party_size, b.name, `+${b.wa_id}`, b.notes, b.status, b.created_at]));
      return true;
    }
    const m = path.match(/^\/admin\/patrons\/(\d+)$/);
    if (m) {
      const body = patron(m[1], flash);
      return html(res, body || 'Not found', body ? 200 : 404), true;
    }
    html(res, 'Not found', 404);
    return true;
  }

  return { handle };
}
