import { readFileSync } from 'node:fs';
import { parseTime } from './validators.js';

const STEP_TYPES = ['text', 'email', 'phone', 'date', 'time', 'number', 'choice', 'consent'];
const ACTION_RE = /^(flow:[\w-]+|reply:[\w-]+|handoff|my_details)$/;

export function loadConfig(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Could not read ${file}: ${e.message}`);
  }
  const problems = validateConfig(config);
  if (problems.length) throw new Error(`${file} has problems:\n  - ${problems.join('\n  - ')}`);
  return config;
}

/** Returns a list of human-readable problems; empty means the config is usable. */
export function validateConfig(c) {
  const p = [];
  const need = (cond, msg) => { if (!cond) p.push(msg); };
  const checkAction = (a, where) => {
    if (!ACTION_RE.test(a || '')) return p.push(`${where}: unknown action "${a}" (use flow:<name>, reply:<name>, handoff or my_details)`);
    const [kind, arg] = a.split(':');
    if (kind === 'flow') need(c.flows?.[arg], `${where}: there is no flow called "${arg}"`);
    if (kind === 'reply') need(c.replies?.[arg], `${where}: there is no reply called "${arg}"`);
  };

  need(typeof c.business_name === 'string', 'business_name is missing');
  try { new Intl.DateTimeFormat('en', { timeZone: c.timezone }); } catch { p.push(`timezone "${c.timezone}" is not a valid time zone`); }
  for (const k of ['menu', 'cancel', 'stop', 'start', 'delete']) need(Array.isArray(c.commands?.[k]), `commands.${k} must be a list of words`);
  for (const k of ['welcome', 'welcome_back', 'fallback', 'cancelled', 'opted_out', 'opted_in', 'deleted', 'handoff', 'booking_confirmed']) {
    need(typeof c.messages?.[k] === 'string', `messages.${k} is missing`);
  }

  const items = c.menu?.items || [];
  need(items.length >= 1 && items.length <= 10, 'menu.items must have 1 to 10 items (WhatsApp lists hold at most 10)');
  const ids = new Set();
  items.forEach((it, i) => {
    const w = `menu.items[${i}]`;
    need(it.id && !ids.has(it.id), `${w}: needs a unique id`);
    ids.add(it.id);
    need(it.title && it.title.length <= 24, `${w}: title must be 1 to 24 characters ("${it.title}")`);
    need(!it.description || it.description.length <= 72, `${w}: description must be at most 72 characters`);
    checkAction(it.action, w);
  });
  need(!c.menu?.button || c.menu.button.length <= 20, 'menu.button must be at most 20 characters');

  (c.keywords || []).forEach((k, i) => {
    need(Array.isArray(k.match) && k.match.length, `keywords[${i}]: match must be a list of words`);
    checkAction(k.action, `keywords[${i}]`);
  });

  for (const [name, flow] of Object.entries(c.flows || {})) {
    const w = `flows.${name}`;
    need(['patron', 'booking'].includes(flow.save_to), `${w}: save_to must be "patron" or "booking"`);
    need(Array.isArray(flow.steps) && flow.steps.length, `${w}: needs at least one step`);
    need(typeof flow.done === 'string', `${w}: done message is missing`);
    const keys = new Set();
    (flow.steps || []).forEach((s, i) => {
      const sw = `${w}.steps[${i}]${s.key ? ` (${s.key})` : ''}`;
      need(s.key && /^\w+$/.test(s.key) && !keys.has(s.key), `${sw}: needs a unique key made of letters, digits or _`);
      keys.add(s.key);
      need(STEP_TYPES.includes(s.type), `${sw}: type must be one of ${STEP_TYPES.join(', ')}`);
      need(typeof s.prompt === 'string' && s.prompt.length <= 1024, `${sw}: prompt is missing or longer than 1024 characters`);
      const short = (t, label) => need(!t || t.length <= 20, `${sw}: ${label} "${t}" must be at most 20 characters`);
      short(s.yes, 'yes'); short(s.no, 'no'); short(s.use_whatsapp_button, 'use_whatsapp_button'); short(s.list_button, 'list_button');
      if (s.type === 'consent') need(!s.purpose || ['privacy', 'marketing'].includes(s.purpose), `${sw}: purpose must be privacy or marketing`);
      if (s.type === 'choice') {
        need(Array.isArray(s.options) && s.options.length >= 1 && s.options.length <= 10, `${sw}: options must list 1 to 10 choices`);
        (s.options || []).forEach((o) => need(String(o).length <= (s.options.length <= 3 ? 20 : 24), `${sw}: option "${o}" is too long (20 characters for 3 or fewer options, otherwise 24)`));
      }
      if (s.type === 'time') {
        need(Array.isArray(s.slots) && s.slots.length >= 1 && s.slots.length <= 10, `${sw}: slots must list 1 to 10 times`);
        (s.slots || []).forEach((t) => need(parseTime(t) === t, `${sw}: slot "${t}" must be written HH:MM, e.g. 19:30`));
        if (s.date_key) need(flow.steps.findIndex((x) => x.key === s.date_key) > -1 && flow.steps.findIndex((x) => x.key === s.date_key) < i, `${sw}: date_key "${s.date_key}" must name an earlier date step`);
      }
      if (s.type === 'number') need(s.min === undefined || s.max === undefined || s.min <= s.max, `${sw}: min must not exceed max`);
      if (flow.save_to === 'booking' && s.type === 'consent' && s.purpose) p.push(`${sw}: privacy/marketing consent belongs in a save_to "patron" flow`);
    });
  }

  if (c.birthday?.enabled) {
    need(c.birthday.template, 'birthday.template is missing');
    need(c.birthday.language, 'birthday.language is missing');
  }
  return p;
}
