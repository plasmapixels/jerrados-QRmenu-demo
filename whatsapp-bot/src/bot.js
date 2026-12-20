// The conversation engine: global commands, the main menu, keyword auto-replies
// and the question flows defined in config/bot.json.

import { nowIso } from './db.js';
import {
  localToday, localMinutesNow, parseDate, parseTime, timeToMinutes, normalizeEmail, normalizePhone,
  daysBetween, weekday, ageOn, formatDate, formatDob,
} from './validators.js';

const YES = new Set(['yes', 'y', 'yeah', 'yep', 'ok', 'okay', 'sure', 'agree', 'i agree', 'ใช่', 'ตกลง']);
const NO = new Set(['no', 'n', 'nope', 'no thanks', 'ไม่', 'ไม่ใช่']);
const PATRON_COLUMNS = ['name', 'phone', 'email', 'dob'];
const BOOKING_COLUMNS = ['date', 'time', 'party_size', 'name', 'notes'];

export const normalize = (s) => String(s ?? '').trim().toLowerCase().replace(/[!?.,]+$/g, '').replace(/\s+/g, ' ');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function fill(template, vars) {
  return String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}

export function createBot({ db, config, wa, staffNumbers = [], clock = () => new Date(), logger = console }) {
  const cfg = config;
  const M = cfg.messages;
  const tz = cfg.timezone;
  const ts = () => nowIso(clock());
  const today = () => localToday(tz, clock());

  // ---------- storage helpers ----------
  const getPatron = (waId) => db.prepare('SELECT * FROM patrons WHERE wa_id = ?').get(waId);

  function setPatron(waId, fields) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    db.prepare(`UPDATE patrons SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE wa_id = ?`)
      .run(...keys.map((k) => fields[k]), waId);
  }

  function logMessage(waId, direction, body, wamid, status) {
    db.prepare('INSERT INTO messages (wa_id, direction, body, wamid, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(waId, direction, body ?? '', wamid ?? null, status ?? null, ts());
  }

  // ---------- sending (never throws; failures are logged) ----------
  async function deliver(to, summary, fn, { log = true } = {}) {
    try {
      const r = await fn();
      if (log) logMessage(to, 'out', summary, r?.messages?.[0]?.id, 'sent');
      return r;
    } catch (e) {
      logger.error(`[send to ${to}] ${e.message}`);
      if (log) logMessage(to, 'out', summary, null, `failed: ${e.message}`);
      return null;
    }
  }
  const sendText = (to, text) => deliver(to, text, () => wa.text(to, text));
  const sendButtons = (to, text, buttons) =>
    deliver(to, `${text}\n${buttons.map((b) => `[${b.title}]`).join(' ')}`, () => wa.buttons(to, text, buttons));
  const sendList = (to, text, label, rows) =>
    deliver(to, `${text}\n${rows.map((r) => `• ${r.title}`).join('\n')}`, () => wa.list(to, text, label, rows));
  /** Buttons for up to 3 choices, otherwise a list. */
  const sendChoices = (to, text, rows, label) =>
    (rows.length <= 3 ? sendButtons(to, text, rows) : sendList(to, text, label || M.menu_button || 'Choose', rows));

  async function notifyStaff(text) {
    for (const n of staffNumbers) await deliver(n, text, () => wa.text(n, text), { log: false });
  }

  // ---------- template variables ----------
  function vars(p, extra = {}) {
    return {
      business_name: cfg.business_name,
      privacy_url: cfg.privacy_url ?? '',
      food_menu_url: cfg.food_menu_url ?? '',
      profile_name: p?.profile_name || 'there',
      name: p?.name || p?.profile_name || 'there',
      phone: p?.phone || (p ? `+${p.wa_id}` : ''),
      email: p?.email || '—',
      dob_display: p?.dob ? formatDob(p.dob) : '—',
      marketing: p?.marketing_opt_in ? 'Subscribed' : 'Not subscribed',
      ...extra,
    };
  }
  function answerVars(answers) {
    const out = {};
    for (const [k, v] of Object.entries(answers)) {
      out[k] = v ?? '—';
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) out[`${k}_display`] = formatDate(v);
    }
    return out;
  }

  const isCommand = (norm, kind) => (cfg.commands[kind] || []).some((w) => normalize(w) === norm);

  // ---------- entry point ----------
  async function handleInbound({ from, profileName, wamid, text, replyId, replyTitle, unsupported }) {
    if (wamid) {
      const r = db.prepare('INSERT OR IGNORE INTO processed (wamid, at) VALUES (?, ?)').run(wamid, ts());
      if (r.changes === 0) return; // WhatsApp re-sent a message we already handled
    }
    const isNew = !getPatron(from);
    db.prepare(`INSERT INTO patrons (wa_id, profile_name, created_at, last_inbound_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(wa_id) DO UPDATE SET profile_name = COALESCE(excluded.profile_name, patrons.profile_name),
                last_inbound_at = excluded.last_inbound_at`).run(from, profileName ?? null, ts(), ts());
    const raw = String(text ?? replyTitle ?? '').trim();
    logMessage(from, 'in', unsupported ? `[${unsupported}]` : raw, wamid, 'received');
    if (wamid) wa.markRead?.(wamid)?.catch?.(() => {});

    const p = getPatron(from);
    const norm = normalize(raw);

    // Commands that work everywhere, even mid-flow.
    if (isCommand(norm, 'stop') || replyId === 'act:stop') return optOut(p);
    if (isCommand(norm, 'start') || replyId === 'act:start') return optIn(p);
    if (isCommand(norm, 'delete') || replyId === 'act:delete') return askDelete(p);

    // While a team member is handling the chat, the bot stays quiet unless asked back.
    if (p.human_until && p.human_until > ts()) {
      if (!isCommand(norm, 'menu')) return;
      setPatron(from, { human_until: null });
      return showMenu(p, M.welcome_back);
    }

    if (p.state === 'confirm_delete') {
      setPatron(from, { state: null });
      if (replyId === 'del:yes' || YES.has(norm)) return deleteAll(p);
      return sendText(from, M.delete_kept);
    }

    if (p.state?.startsWith('flow:')) {
      if (isCommand(norm, 'cancel') || isCommand(norm, 'menu')) {
        setPatron(from, { state: null, draft: null });
        await sendText(from, M.cancelled);
        return showMenu(p, M.welcome_back);
      }
      return handleStep(p, raw, replyId);
    }

    if (replyId?.startsWith('menu:')) {
      const item = cfg.menu.items.find((i) => i.id === replyId.slice(5));
      if (item) return runAction(p, item.action);
    }
    if (replyId?.startsWith('act:')) return runAction(p, replyId.slice(4));

    if (isNew) return showMenu(p, M.welcome);
    if (isCommand(norm, 'menu') || isCommand(norm, 'cancel')) return showMenu(p, M.welcome_back);
    if (unsupported) return showMenu(p, M.unsupported_type);

    const byTitle = cfg.menu.items.find((i) => normalize(i.title) === norm);
    if (byTitle) return runAction(p, byTitle.action);
    const keyword = matchKeyword(norm);
    if (keyword) return runAction(p, keyword.action);
    return showMenu(p, M.fallback);
  }

  function matchKeyword(norm) {
    for (const k of cfg.keywords || []) {
      for (const w of k.match) {
        const word = normalize(w);
        // Latin words must match as whole words ("open" not inside "reopen"); Thai has no spaces, so match anywhere.
        const hit = /^[\x00-\x7F]+$/.test(word) ? new RegExp(`(^|[^a-z0-9])${escapeRe(word)}([^a-z0-9]|$)`).test(norm) : norm.includes(word);
        if (hit) return k;
      }
    }
    return null;
  }

  function showMenu(p, intro) {
    const rows = cfg.menu.items.map((i) => ({ id: `menu:${i.id}`, title: i.title, description: i.description }));
    return sendList(p.wa_id, fill(intro, vars(p)), cfg.menu.button || M.menu_button || 'Options', rows);
  }

  async function runAction(p, action) {
    const [kind, arg] = action.split(/:(.*)/s);
    switch (kind) {
      case 'flow': return startFlow(p, arg);
      case 'reply': {
        const t = cfg.replies?.[arg];
        if (!t) return showMenu(p, M.fallback);
        return sendText(p.wa_id, fill(t, vars(p)) + (M.more_hint || ''));
      }
      case 'handoff': {
        const until = new Date(clock().getTime() + (cfg.handoff_hours ?? 2) * 3600_000);
        setPatron(p.wa_id, { human_until: nowIso(until), state: null, draft: null });
        await sendText(p.wa_id, fill(M.handoff, vars(p)));
        return notifyStaff(fill(M.staff_handoff_alert, vars(p)));
      }
      case 'my_details': {
        if (!p.registered_at) {
          return sendButtons(p.wa_id, fill(M.not_registered, vars(p)), [{ id: 'act:flow:register', title: M.join_button || 'Join now' }]);
        }
        return sendButtons(p.wa_id, fill(M.my_details, vars(p)), [
          { id: 'act:flow:register', title: M.update_button || 'Update details' },
          { id: p.marketing_opt_in ? 'act:stop' : 'act:start', title: p.marketing_opt_in ? 'Stop promotions' : 'Get promotions' },
          { id: 'act:delete', title: M.delete_button || 'Delete my data' },
        ]);
      }
      default:
        logger.warn(`Unknown action "${action}"`);
        return showMenu(p, M.fallback);
    }
  }

  // ---------- consent and data rights ----------
  function optOut(p) {
    setPatron(p.wa_id, { marketing_opt_in: 0, opt_out_at: ts() });
    return sendText(p.wa_id, fill(M.opted_out, vars(p)));
  }
  function optIn(p) {
    setPatron(p.wa_id, { marketing_opt_in: 1, opt_in_at: ts(), opt_out_at: null });
    return sendText(p.wa_id, fill(M.opted_in, vars(p)));
  }
  function askDelete(p) {
    setPatron(p.wa_id, { state: 'confirm_delete', draft: null });
    return sendButtons(p.wa_id, fill(M.delete_confirm, vars(p)), [
      { id: 'del:yes', title: M.delete_yes || 'Yes, delete' },
      { id: 'del:no', title: M.delete_no || 'No, keep' },
    ]);
  }
  async function deleteAll(p) {
    erasePatron(p.wa_id);
    // Not logged, so nothing about them is written back after the deletion.
    await deliver(p.wa_id, '', () => wa.text(p.wa_id, fill(M.deleted, vars(null))), { log: false });
  }
  function erasePatron(waId) {
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM messages WHERE wa_id = ?').run(waId);
      db.prepare('DELETE FROM broadcast_recipients WHERE wa_id = ?').run(waId);
      db.prepare('DELETE FROM bookings WHERE wa_id = ?').run(waId);
      db.prepare('DELETE FROM patrons WHERE wa_id = ?').run(waId);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- question flows ----------
  async function startFlow(p, name) {
    const flow = cfg.flows?.[name];
    if (!flow) return showMenu(p, M.fallback);
    setPatron(p.wa_id, { state: `flow:${name}:0`, draft: '{}', human_until: null });
    if (flow.intro) await sendText(p.wa_id, fill(flow.intro, vars(p)));
    return advance(getPatron(p.wa_id), name, 0, {});
  }

  /** Asks the next unanswered question from index on, or finishes the flow. */
  async function advance(p, name, index, answers) {
    const flow = cfg.flows[name];
    for (let i = index; i < flow.steps.length; i++) {
      const step = flow.steps[i];
      const known = step.prefill_from_patron && p[step.prefill_from_patron];
      if (known) { answers[step.key] = known; continue; }
      if (step.type === 'time' && availableSlots(step, answers).length === 0) {
        // Nothing left that day: go back and ask for another date.
        const back = flow.steps.findIndex((s) => s.key === step.date_key);
        if (back > -1) {
          delete answers[step.date_key];
          setPatron(p.wa_id, { state: `flow:${name}:${back}`, draft: JSON.stringify(answers) });
          return ask(p, flow.steps[back], answers, step.no_slots_error);
        }
      }
      setPatron(p.wa_id, { state: `flow:${name}:${i}`, draft: JSON.stringify(answers) });
      return ask(p, step, answers);
    }
    return finish(p, name, answers);
  }

  function availableSlots(step, answers) {
    const date = step.date_key ? answers[step.date_key] : null;
    if (date !== today()) return step.slots.map((t, i) => ({ t, i }));
    const earliest = localMinutesNow(tz, clock()) + (step.min_notice_minutes ?? 0);
    return step.slots.map((t, i) => ({ t, i })).filter(({ t }) => timeToMinutes(t) >= earliest);
  }

  function ask(p, step, answers, lead) {
    const text = (lead ? `${fill(lead, vars(p))}\n\n` : '') + fill(step.prompt, vars(p, answerVars(answers)));
    const skip = step.optional ? [{ id: 'opt:skip', title: M.skip_button || 'Skip' }] : [];
    switch (step.type) {
      case 'consent':
        return sendButtons(p.wa_id, text, [{ id: 'opt:yes', title: step.yes || 'Yes' }, { id: 'opt:no', title: step.no || 'No' }]);
      case 'choice':
        return sendChoices(p.wa_id, text, [...step.options.map((o, i) => ({ id: `opt:${i}`, title: String(o) })), ...skip].slice(0, 10), step.list_button);
      case 'time':
        return sendChoices(p.wa_id, text, [...availableSlots(step, answers).map(({ t, i }) => ({ id: `opt:${i}`, title: t })), ...skip].slice(0, 10), step.list_button);
      case 'phone':
        return sendButtons(p.wa_id, text, [{ id: 'opt:wa', title: step.use_whatsapp_button || 'Use this number' }, ...skip]);
      default:
        return skip.length ? sendButtons(p.wa_id, text, skip) : sendText(p.wa_id, text);
    }
  }

  async function handleStep(p, raw, replyId) {
    const [, name, idx] = p.state.split(':');
    const flow = cfg.flows?.[name];
    const step = flow?.steps[Number(idx)];
    if (!step) {
      setPatron(p.wa_id, { state: null, draft: null });
      return showMenu(p, M.welcome_back);
    }
    let answers;
    try { answers = JSON.parse(p.draft || '{}'); } catch { answers = {}; }

    const r = parseAnswer(p, step, raw, replyId, answers);
    if (r.abort) {
      setPatron(p.wa_id, { state: null, draft: null });
      return sendText(p.wa_id, fill(r.abort, vars(p)));
    }
    if (!r.ok) return ask(p, step, answers, r.error);
    answers[step.key] = r.value;
    return advance(p, name, Number(idx) + 1, answers);
  }

  function parseAnswer(p, step, raw, replyId, answers) {
    const norm = normalize(raw);
    const err = (e) => ({ ok: false, error: e || step.error || M.choose_option || 'Please try again.' });
    if (step.optional && (replyId === 'opt:skip' || norm === normalize(M.skip_button || 'skip') || norm === 'skip')) {
      return { ok: true, value: null };
    }
    const pick = (options) => { // by button id, by typed title, or by typed number
      const byId = replyId?.startsWith('opt:') ? options.find((o) => `opt:${o.i}` === replyId) : null;
      if (byId) return byId;
      const byTitle = options.find((o) => normalize(o.t) === norm);
      if (byTitle) return byTitle;
      return /^\d+$/.test(norm) && Number(norm) >= 1 && Number(norm) <= options.length ? options[Number(norm) - 1] : null;
    };

    switch (step.type) {
      case 'consent': {
        if (replyId === 'opt:yes' || YES.has(norm) || norm === normalize(step.yes)) return { ok: true, value: 'yes' };
        if (replyId === 'opt:no' || NO.has(norm) || norm === normalize(step.no)) {
          return step.required ? { abort: step.decline_message || M.cancelled } : { ok: true, value: 'no' };
        }
        return err(M.choose_option);
      }
      case 'choice': {
        const o = pick(step.options.map((t, i) => ({ t: String(t), i })));
        return o ? { ok: true, value: o.t } : err();
      }
      case 'time': {
        const slots = availableSlots(step, answers);
        const typed = parseTime(raw);
        const o = pick(slots) || slots.find((s) => s.t === typed);
        return o ? { ok: true, value: o.t } : err();
      }
      case 'phone': {
        if (replyId === 'opt:wa') return { ok: true, value: `+${p.wa_id}` };
        const v = normalizePhone(raw, cfg.default_country_code);
        return v ? { ok: true, value: v } : err();
      }
      case 'email': {
        const v = normalizeEmail(raw);
        return v ? { ok: true, value: v } : err();
      }
      case 'number': {
        if (!/^\d{1,6}$/.test(norm)) return err();
        const n = Number(norm);
        if ((step.min !== undefined && n < step.min) || (step.max !== undefined && n > step.max)) return err();
        return { ok: true, value: n };
      }
      case 'date': {
        const t = today();
        const d = parseDate(raw, { today: t, allowNoYear: !step.past });
        if (!d) return err();
        if (step.past) {
          if (d >= t) return err();
          const age = ageOn(d, t);
          if (age > 120) return err();
          if (step.min_age && age < step.min_age) return { abort: step.min_age_error || step.error };
        }
        if (step.future) {
          if (d < t) return err(step.past_error);
          if (step.max_days_ahead !== undefined && daysBetween(t, d) > step.max_days_ahead) return err(step.too_far_error);
          if ((step.closed_weekdays || []).includes(weekday(d))) return err(step.closed_error);
          if ((step.closed_dates || []).includes(d)) return err(step.closed_error);
        }
        return { ok: true, value: d };
      }
      default: { // text
        const v = raw.trim();
        const min = step.min_length ?? 1;
        if (v.length < min || (step.max_length && v.length > step.max_length)) return err();
        return { ok: true, value: v };
      }
    }
  }

  async function finish(p, name, answers) {
    const flow = cfg.flows[name];
    setPatron(p.wa_id, { state: null, draft: null });
    const steps = Object.fromEntries(flow.steps.map((s) => [s.key, s]));
    let extraVars = {};

    if (flow.save_to === 'patron') {
      const fields = {};
      const extra = JSON.parse(p.extra || '{}');
      for (const [k, v] of Object.entries(answers)) {
        const step = steps[k];
        if (step?.type === 'consent' && step.purpose === 'privacy') {
          if (v === 'yes') fields.privacy_consent_at = ts();
        } else if (step?.type === 'consent' && step.purpose === 'marketing') {
          Object.assign(fields, v === 'yes'
            ? { marketing_opt_in: 1, opt_in_at: p.marketing_opt_in ? p.opt_in_at : ts(), opt_out_at: null }
            : { marketing_opt_in: 0, opt_out_at: p.marketing_opt_in ? ts() : p.opt_out_at });
        } else if (PATRON_COLUMNS.includes(k)) {
          if (v !== null || k === 'email') fields[k] = v; // skipping email clears an old one
        } else {
          extra[k] = v;
        }
      }
      fields.extra = JSON.stringify(extra);
      fields.registered_at = p.registered_at || ts();
      setPatron(p.wa_id, fields);
    } else {
      const extra = {};
      for (const [k, v] of Object.entries(answers)) if (!BOOKING_COLUMNS.includes(k)) extra[k] = v;
      const name_ = answers.name || p.name || p.profile_name || null;
      const r = db.prepare(`INSERT INTO bookings (wa_id, date, time, party_size, name, notes, extra, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(p.wa_id, answers.date ?? null, answers.time ?? null, answers.party_size ?? null, name_, answers.notes ?? null, JSON.stringify(extra), ts());
      extraVars = { id: Number(r.lastInsertRowid), name: name_ };
    }

    const fresh = getPatron(p.wa_id);
    const v = vars(fresh, { ...answerVars(answers), ...extraVars });
    await sendText(p.wa_id, fill(flow.done, v));
    if (flow.save_to === 'booking') await notifyStaff(fill(M.staff_booking_alert, v));
  }

  // ---------- actions from the dashboard ----------
  async function setBookingStatus(id, status) {
    const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    if (!b) return false;
    db.prepare('UPDATE bookings SET status = ?, updated_at = ? WHERE id = ?').run(status, ts(), id);
    const msg = { confirmed: M.booking_confirmed, declined: M.booking_declined, cancelled: M.booking_cancelled }[status];
    if (msg) {
      const p = getPatron(b.wa_id);
      await sendText(b.wa_id, fill(msg, vars(p, { ...b, name: b.name || p?.name || 'there', date_display: formatDate(b.date), notes: b.notes || '—' })));
    }
    return true;
  }

  async function staffReply(waId, text) {
    if (!getPatron(waId)) return null;
    const until = new Date(clock().getTime() + (cfg.handoff_hours ?? 2) * 3600_000);
    setPatron(waId, { human_until: nowIso(until) });
    return sendText(waId, text);
  }

  function releaseToBot(waId) { setPatron(waId, { human_until: null }); }

  /** Delivery receipts from WhatsApp (sent, delivered, read, failed). */
  function handleStatus(s) {
    const error = s.errors?.[0];
    const status = error ? `failed: ${error.title || error.message || error.code}` : s.status;
    db.prepare('UPDATE messages SET status = ? WHERE wamid = ?').run(status, s.id);
    db.prepare('UPDATE broadcast_recipients SET status = ?, error = COALESCE(?, error) WHERE wamid = ?')
      .run(error ? 'failed' : s.status, error ? (error.title || String(error.code)) : null, s.id);
    // 131050: the person turned off marketing messages from this business in WhatsApp itself.
    if (error?.code === 131050 && s.recipient_id) {
      setPatron(s.recipient_id, { marketing_opt_in: 0, opt_out_at: ts() });
    }
  }

  return { handleInbound, handleStatus, setBookingStatus, staffReply, releaseToBot, erasePatron, vars };
}
