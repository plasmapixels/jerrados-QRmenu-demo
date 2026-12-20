// npm run build-demo: builds demo/index.html, a single page that runs the real conversation
// engine (src/bot.js) and config/bot.json in the browser, with an in-memory stand-in for the database.
// Re-run it after changing config/bot.json so the demo shows your latest questions and replies.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { loadConfig } from '../src/config.js';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const strip = (code) => code
  .replace(/^import[\s\S]*?from\s+'[^']+';\s*$/gm, '')
  .replace(/^export\s+/gm, '');

const config = loadConfig(new URL(process.env.BOT_CONFIG || 'config/bot.json', root).pathname);
const engine = [
  '// ---- scripts/demo-db.js ----', strip(read('scripts/demo-db.js')),
  '// ---- src/validators.js ----', strip(read('src/validators.js')),
  '// ---- src/bot.js ----', strip(read('src/bot.js')),
].join('\n');

const logo = read('scripts/assets/logo.svg').replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const avatar = `data:image/png;base64,${readFileSync(new URL('scripts/assets/avatar.png', root)).toString('base64')}`;

const html = read('scripts/demo-template.html')
  .replace('/*__LOGO__*/', () => logo)
  .replace('/*__AVATAR__*/', () => avatar)
  .replace('/*__ENGINE__*/', () => engine.replace(/<\/script/gi, '<\\/script'))
  .replace('/*__CONFIG__*/', () => JSON.stringify(config).replace(/</g, '\\u003c'));

mkdirSync(new URL('demo/', root), { recursive: true });
writeFileSync(new URL('demo/index.html', root), html);
console.log(`Built demo/index.html (${Math.round(html.length / 1024)} KB)`);
