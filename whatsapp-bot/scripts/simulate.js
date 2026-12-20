// Chat with the bot in your terminal, no WhatsApp account needed:
//   npm run simulate
// Type messages as a patron would. When the bot shows buttons or a list, type the number
// of an option to tap it. Commands: /reset (start over as a new person), /db (show saved data), /quit.

import readline from 'node:readline';
import { openDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { createBot } from '../src/bot.js';

const config = loadConfig(process.env.BOT_CONFIG || './config/bot.json');
const db = openDb(':memory:');
const ME = '66800000001';
const STAFF = '66899999999';
let options = []; // what the last message offered, so "2" can tap option 2

const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, bot: (s) => `\x1b[32m${s}\x1b[0m`, btn: (s) => `\x1b[36m${s}\x1b[0m` };
const show = (to, text, opts = []) => {
  if (to === STAFF) return console.log(c.dim(`  [alert to staff] ${text.replace(/\n/g, ' | ')}`));
  console.log(c.bot(`\nBot: ${text.replace(/\n/g, '\n     ')}`));
  if (opts.length) {
    options = opts;
    opts.forEach((o, i) => console.log(c.btn(`     [${i + 1}] ${o.title}${o.description ? c.dim(` (${o.description})`) : ''}`)));
  }
  return Promise.resolve({ messages: [{ id: `sim.${Math.random().toString(36).slice(2)}` }] });
};
const wa = {
  text: (to, t) => { options = []; return show(to, t); },
  buttons: (to, t, b) => show(to, t, b),
  list: (to, t, _label, rows) => show(to, t, rows),
  template: (to, name) => show(to, `[template ${name}]`),
};
const bot = createBot({ db, config, wa, staffNumbers: [STAFF], logger: { error: console.error, warn: console.warn } });

console.log(c.dim(`Simulating ${config.business_name}'s WhatsApp bot. You are +${ME}. Say hi!`));
console.log(c.dim('Type a number to tap an option. /reset, /db, /quit.'));
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '\nYou: ' });
rl.prompt();
let n = 0;
let queue = Promise.resolve(); // handle lines one at a time, in order (matters when input is pasted or piped)
rl.on('line', (line) => { queue = queue.then(() => onLine(line)); });
async function onLine(line) {
  const text = line.trim();
  if (text === '/quit') return rl.close();
  if (text === '/reset') { bot.erasePatron(ME); options = []; console.log(c.dim('Forgot you. Say hi again.')); return rl.prompt(); }
  if (text === '/db') {
    console.log(db.prepare('SELECT wa_id, name, phone, email, dob, marketing_opt_in, registered_at, state FROM patrons').all());
    console.log(db.prepare('SELECT id, date, time, party_size, name, notes, status FROM bookings').all());
    return rl.prompt();
  }
  const picked = /^\d+$/.test(text) && options[Number(text) - 1];
  const msg = picked
    ? { from: ME, profileName: 'Sim', wamid: `in.${n++}`, replyId: picked.id, replyTitle: picked.title }
    : { from: ME, profileName: 'Sim', wamid: `in.${n++}`, text };
  await bot.handleInbound(msg);
  rl.prompt();
}
rl.on('close', () => queue.then(() => process.exit(0)));
