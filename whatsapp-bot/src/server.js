import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { openDb } from './db.js';
import { loadConfig } from './config.js';
import { createWhatsApp, normalizeInbound } from './whatsapp.js';
import { createBot } from './bot.js';
import { createBroadcaster } from './broadcast.js';
import { createAdmin } from './admin.js';

// ---------- settings ----------
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const env = process.env;
const token = env.WHATSAPP_TOKEN;
const dryRun = env.DRY_RUN === '1' || !token;
const appSecret = env.WHATSAPP_APP_SECRET;
if (!dryRun && !appSecret) {
  console.error('WHATSAPP_APP_SECRET is required so the server can check that webhooks really come from WhatsApp.');
  process.exit(1);
}

const config = loadConfig(env.BOT_CONFIG || './config/bot.json');
const db = openDb(env.DATABASE_FILE || './data/bot.db');
const wa = createWhatsApp({
  token, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, apiVersion: env.GRAPH_API_VERSION || 'v23.0', dryRun,
  onDryRun: (m) => console.log('[dry run] would send', JSON.stringify(m)),
});
const staffNumbers = (env.STAFF_NUMBERS || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);
const bot = createBot({ db, config, wa, staffNumbers });
const broadcaster = createBroadcaster({ db, wa, bot, config });
const status = {
  dryRun, lastWebhookAt: null, staffNumbers,
  hasAppSecret: Boolean(appSecret), verifyToken: env.WHATSAPP_VERIFY_TOKEN || '', hasPhoneNumberId: Boolean(env.WHATSAPP_PHONE_NUMBER_ID),
};
const admin = env.ADMIN_PASSWORD ? createAdmin({ db, bot, broadcaster, config, wa, status, password: env.ADMIN_PASSWORD }) : null;

// Messages from one person are handled in order; different people in parallel.
const queues = new Map();
function enqueue(key, fn) {
  const next = (queues.get(key) || Promise.resolve()).then(fn).catch((e) => console.error(`[inbound ${key}]`, e))
    .finally(() => { if (queues.get(key) === next) queues.delete(key); });
  queues.set(key, next);
}

function validSignature(raw, header) {
  if (!appSecret) return true; // dry run only
  const expected = `sha256=${createHmac('sha256', appSecret).update(raw).digest('hex')}`;
  const a = Buffer.from(String(header || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function handleWebhook(payload) {
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      if (env.WHATSAPP_PHONE_NUMBER_ID && v.metadata?.phone_number_id && v.metadata.phone_number_id !== env.WHATSAPP_PHONE_NUMBER_ID) continue;
      for (const msg of v.messages || []) {
        const inbound = normalizeInbound(msg, v.contacts);
        enqueue(inbound.from, () => bot.handleInbound(inbound));
      }
      for (const s of v.statuses || []) {
        try { bot.handleStatus(s); } catch (e) { console.error('[status]', e); }
      }
    }
  }
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/webhook' && req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && env.WHATSAPP_VERIFY_TOKEN
        && url.searchParams.get('hub.verify_token') === env.WHATSAPP_VERIFY_TOKEN;
      res.writeHead(ok ? 200 : 403, { 'Content-Type': 'text/plain' });
      return res.end(ok ? url.searchParams.get('hub.challenge') : 'Verification failed');
    }
    if (url.pathname === '/webhook' && req.method === 'POST') {
      const raw = await readBody(req);
      if (!validSignature(raw, req.headers['x-hub-signature-256'])) {
        res.writeHead(401);
        return res.end();
      }
      status.lastWebhookAt = new Date().toISOString();
      res.writeHead(200); // answer quickly, or WhatsApp retries
      res.end();
      let payload;
      try { payload = JSON.parse(raw.toString()); } catch { return; }
      return handleWebhook(payload);
    }
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    }
    if (url.pathname.startsWith('/admin')) {
      if (!admin) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('The dashboard is off. Set ADMIN_PASSWORD to turn it on.');
      }
      const raw = req.method === 'POST' ? await readBody(req, 100_000) : Buffer.alloc(0);
      if (await admin.handle(req, res, url, raw)) return;
    }
    if (url.pathname === '/') {
      res.writeHead(302, { Location: '/admin' });
      return res.end();
    }
    res.writeHead(404);
    res.end();
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

const port = Number(env.PORT || 3000);
server.listen(port, () => {
  console.log(`WhatsApp bot listening on http://localhost:${port}`);
  console.log(`  webhook:   /webhook${dryRun ? '   (DRY RUN: messages are printed, not sent)' : ''}`);
  console.log(`  dashboard: ${admin ? '/admin (user: admin)' : 'off (set ADMIN_PASSWORD)'}`);
  console.log(`  staff alerts to: ${staffNumbers.length ? staffNumbers.join(', ') : 'nobody (set STAFF_NUMBERS)'}`);
});

// Birthday messages: checked every 15 minutes; each patron gets at most one a year.
const birthdayTimer = setInterval(() => broadcaster.runBirthdays().catch((e) => console.error('[birthday]', e)), 15 * 60_000);
birthdayTimer.unref();

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
