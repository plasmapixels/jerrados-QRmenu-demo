// npm run check-config: checks config/bot.json for mistakes before you restart the bot.
import { loadConfig } from '../src/config.js';

const file = process.env.BOT_CONFIG || './config/bot.json';
try {
  const c = loadConfig(file);
  const flows = Object.entries(c.flows).map(([k, f]) => `${k} (${f.steps.length} questions)`).join(', ');
  console.log(`${file} looks good.\n  Menu: ${c.menu.items.length} options\n  Flows: ${flows}\n  Keyword rules: ${(c.keywords || []).length}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
