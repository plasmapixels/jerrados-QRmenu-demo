import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadConfig, validateConfig } from '../src/config.js';
import { createBot } from '../src/bot.js';
import { createBroadcaster } from '../src/broadcast.js';
import { parseDate, parseTime, normalizePhone, normalizeEmail } from '../src/validators.js';

const config = loadConfig(new URL('../config/bot.json', import.meta.url).pathname);
const ME = '66811111111';

// 20 Dec 2026, 10:00 in Bangkok (03:00 UTC)
function setup({ now = '2026-12-20T03:00:00Z', cfg = config } = {}) {
  const db = openDb(':memory:');
  const sent = [];
  const rec = (kind) => (to, ...args) => { sent.push({ kind, to, args }); return Promise.resolve({ messages: [{ id: `out.${sent.length}` }] }); };
  const wa = { text: rec('text'), buttons: rec('buttons'), list: rec('list'), template: rec('template') };
  let clockNow = new Date(now);
  const bot = createBot({ db, config: cfg, wa, staffNumbers: ['66899999999'], clock: () => clockNow, logger: { error() {}, warn() {} } });
  let n = 0;
  const say = (text, extra = {}) => bot.handleInbound({ from: ME, profileName: 'Ana', wamid: `in.${n++}`, text, ...extra });
  const tap = (replyId) => bot.handleInbound({ from: ME, profileName: 'Ana', wamid: `in.${n++}`, replyId, replyTitle: replyId });
  const last = () => sent.filter((s) => s.to === ME).at(-1);
  const lastText = () => last()?.args[0];
  const patron = () => db.prepare('SELECT * FROM patrons WHERE wa_id = ?').get(ME);
  return { db, bot, sent, say, tap, last, lastText, patron, wa, setNow: (d) => { clockNow = new Date(d); } };
}

test('the shipped config is valid', () => {
  assert.deepEqual(validateConfig(config), []);
});

test('config validation explains mistakes', () => {
  const bad = structuredClone(config);
  bad.menu.items[0].title = 'A title that is far too long for WhatsApp';
  bad.menu.items[1].action = 'flow:nope';
  bad.flows.register.steps[1].type = 'banana';
  const problems = validateConfig(bad).join('\n');
  assert.match(problems, /title must be 1 to 24/);
  assert.match(problems, /no flow called "nope"/);
  assert.match(problems, /type must be one of/);
});

test('a first message gets the welcome menu', async () => {
  const t = setup();
  await t.say('hello?');
  assert.equal(t.last().kind, 'list');
  assert.match(t.lastText(), /Welcome to Jerrado's/);
});

test('full VIP sign-up saves name, phone, email, birthday and consents', async () => {
  const t = setup();
  await t.say('hi');
  await t.tap('menu:register');
  assert.match(t.lastText(), /Do you agree/);
  await t.tap('opt:yes');
  assert.match(t.lastText(), /full name/);
  await t.say('A');
  assert.match(t.lastText(), /full name \(2 to 80/); // validation error, asked again
  await t.say('Ana Rossi');
  await t.tap('opt:wa');
  await t.say('not-an-email');
  assert.match(t.lastText(), /doesn't look like an email/);
  await t.say('Ana@Example.com');
  await t.say('31/02/1990');
  assert.match(t.lastText(), /DD\/MM\/YYYY/);
  await t.say('25/12/2533'); // Thai Buddhist year = 1990
  await t.tap('opt:yes');
  assert.match(t.lastText(), /Grazie Ana Rossi/);
  const p = t.patron();
  assert.equal(p.name, 'Ana Rossi');
  assert.equal(p.phone, `+${ME}`);
  assert.equal(p.email, 'ana@example.com');
  assert.equal(p.dob, '1990-12-25');
  assert.equal(p.marketing_opt_in, 1);
  assert.ok(p.privacy_consent_at && p.registered_at);
  assert.equal(p.state, null);
});

test('declining the privacy notice saves nothing', async () => {
  const t = setup();
  await t.say('hi');
  await t.tap('menu:register');
  await t.tap('opt:no');
  assert.match(t.lastText(), /haven't saved anything/);
  assert.equal(t.patron().registered_at, null);
  assert.equal(t.patron().state, null);
});

test('under-age guests are stopped and not saved', async () => {
  const t = setup();
  await t.say('hi');
  await t.tap('menu:register');
  await t.tap('opt:yes');
  await t.say('Kid');
  await t.tap('opt:wa');
  await t.tap('opt:skip');
  await t.say('01/01/2015');
  assert.match(t.lastText(), /18 and over/);
  assert.equal(t.patron().name, null);
  assert.equal(t.patron().registered_at, null);
});

test('booking a table, then staff confirm it', async () => {
  const t = setup();
  await t.say('hi');
  await t.say('can I book a table?'); // keyword starts the booking flow
  assert.match(t.lastText(), /Which date/);
  await t.say('19/12'); // no year: next 19 Dec, i.e. 2027, too far ahead
  assert.match(t.lastText(), /up to 60 days/);
  await t.say('tomorrow');
  assert.equal(t.last().kind, 'list'); // time slots
  await t.say('7:30pm');
  await t.say('25');
  assert.match(t.lastText(), /1 to 20/);
  await t.say('4');
  assert.match(t.lastText(), /name/);
  await t.say('Ana');
  await t.tap('opt:skip');
  assert.match(t.lastText(), /request for 4 on Mon, 21 Dec 2026 at 19:30/);
  const b = t.db.prepare('SELECT * FROM bookings').get();
  assert.deepEqual([b.date, b.time, b.party_size, b.name, b.notes, b.status], ['2026-12-21', '19:30', 4, 'Ana', null, 'pending']);
  assert.ok(t.sent.some((s) => s.to === '66899999999' && /New booking request #1/.test(s.args[0])), 'staff alerted');

  await t.bot.setBookingStatus(b.id, 'confirmed');
  assert.match(t.lastText(), /Confirmed! Your table for 4 on Mon, 21 Dec 2026 at 19:30/);
});

test('booking for today hides times that have passed', async () => {
  const t = setup({ now: '2026-12-20T13:10:00Z' }); // 20:10 in Bangkok
  await t.say('hi');
  await t.tap('menu:book');
  await t.say('today');
  const rows = t.last().args[1].map((r) => r.title); // buttons: 3 or fewer left
  assert.deepEqual(rows, ['21:00']);
  t.setNow('2026-12-20T14:00:00Z'); // 21:00, nothing left
  await t.say('cancel');
  await t.tap('menu:book');
  await t.say('today');
  assert.match(t.lastText(), /no more times left/);
  assert.match(t.lastText(), /Which date/);
});

test('booking skips the name question for known patrons', async () => {
  const t = setup();
  await t.say('hi');
  t.db.prepare("UPDATE patrons SET name = 'Ana Rossi' WHERE wa_id = ?").run(ME);
  await t.tap('menu:book');
  await t.say('tomorrow');
  await t.tap('opt:0'); // 12:00
  await t.say('2');
  assert.match(t.lastText(), /special requests/);
});

test('CANCEL leaves a flow without saving', async () => {
  const t = setup();
  await t.say('hi');
  await t.tap('menu:book');
  await t.say('cancel');
  assert.equal(t.patron().state, null);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 0);
});

test('keywords give auto-replies', async () => {
  const t = setup();
  await t.say('hi');
  await t.say('What time do you open on Sunday?');
  assert.match(t.lastText(), /Open daily 11:00/);
  await t.say('any promotions this week?');
  assert.match(t.lastText(), /2-for-1/);
  await t.say('blah blah');
  assert.match(t.lastText(), /didn't catch that/);
});

test('STOP and START change promotion consent at any time', async () => {
  const t = setup();
  await t.say('hi');
  await t.say('START');
  assert.equal(t.patron().marketing_opt_in, 1);
  await t.tap('menu:book');
  await t.say('STOP'); // works even mid-flow
  assert.equal(t.patron().marketing_opt_in, 0);
  assert.match(t.lastText(), /unsubscribed/);
});

test('DELETE MY DATA erases everything after confirmation', async () => {
  const t = setup();
  await t.say('hi');
  await t.say('delete my data');
  await t.tap('del:no');
  assert.ok(t.patron());
  await t.say('delete my data');
  await t.tap('del:yes');
  assert.equal(t.patron(), undefined);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE wa_id = ?').get(ME).n, 0);
});

test('talk to staff pauses the bot until HELP', async () => {
  const t = setup();
  await t.say('hi');
  await t.tap('menu:staff');
  assert.ok(t.sent.some((s) => s.to === '66899999999' && /wants to talk/.test(s.args[0])));
  const count = t.sent.length;
  await t.say('my order was cold');
  assert.equal(t.sent.length, count, 'bot stays quiet');
  await t.say('help');
  assert.equal(t.last().kind, 'list');
});

test('duplicate webhook deliveries are handled once', async () => {
  const t = setup();
  await t.bot.handleInbound({ from: ME, wamid: 'same', text: 'hi' });
  await t.bot.handleInbound({ from: ME, wamid: 'same', text: 'hi' });
  assert.equal(t.sent.length, 1);
});

test('promotions only go to subscribed patrons, with their names filled in', async () => {
  const t = setup();
  const ins = t.db.prepare('INSERT INTO patrons (wa_id, name, marketing_opt_in, created_at) VALUES (?, ?, ?, ?)');
  ins.run('661', 'Yes Person', 1, 'x');
  ins.run('662', 'No Person', 0, 'x');
  const b = createBroadcaster({ db: t.db, wa: t.wa, bot: t.bot, config, perSecond: 1000, clock: () => new Date('2026-12-20T03:00:00Z') });
  const r = b.start({ template: 'weekend_promo', language: 'en', params: ['{name}', '20% off'] });
  await r.done;
  const sends = t.sent.filter((s) => s.kind === 'template');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].to, '661');
  assert.deepEqual(sends[0].args[2].bodyParams, ['Yes Person', '20% off']);
  assert.equal(t.db.prepare('SELECT sent, total, finished_at IS NOT NULL AS done FROM broadcasts').get().done, 1);
});

test('birthday messages go out once a year after the send hour', async () => {
  const cfg = structuredClone(config);
  cfg.birthday.enabled = true;
  const t = setup({ cfg });
  t.db.prepare("INSERT INTO patrons (wa_id, name, dob, marketing_opt_in, created_at) VALUES ('661', 'Bday', '1990-12-20', 1, 'x')").run();
  let now = new Date('2026-12-20T01:00:00Z'); // 08:00 Bangkok, before send_hour 10
  const b = createBroadcaster({ db: t.db, wa: t.wa, bot: t.bot, config: cfg, perSecond: 1000, clock: () => now });
  assert.equal(await b.runBirthdays(), 0);
  now = new Date('2026-12-20T04:00:00Z');
  assert.equal(await b.runBirthdays(), 1);
  assert.equal(await b.runBirthdays(), 0);
});

test('answer parsing', () => {
  const today = '2026-12-20';
  assert.equal(parseDate('25/12/1990', { today }), '1990-12-25');
  assert.equal(parseDate('Dec 25 1990', { today }), '1990-12-25');
  assert.equal(parseDate('25 december 1990', { today }), '1990-12-25');
  assert.equal(parseDate('25/12/90', { today }), null);
  assert.equal(parseDate('24/12', { today }), null);
  assert.equal(parseDate('24/12', { today, allowNoYear: true }), '2026-12-24');
  assert.equal(parseDate('01/01', { today, allowNoYear: true }), '2027-01-01');
  assert.equal(parseTime('7:30pm'), '19:30');
  assert.equal(parseTime('12am'), '00:00');
  assert.equal(parseTime('1930'), '19:30');
  assert.equal(parseTime('25:00'), null);
  assert.equal(normalizePhone('081-234-5678', '66'), '+66812345678');
  assert.equal(normalizePhone('+44 7700 900123', '66'), '+447700900123');
  assert.equal(normalizePhone('12345', '66'), null);
  assert.equal(normalizeEmail(' A@B.co '), 'a@b.co');
  assert.equal(normalizeEmail('a@b'), null);
});
