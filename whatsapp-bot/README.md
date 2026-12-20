# Jerrado's WhatsApp bot

A WhatsApp assistant for the restaurant. Patrons message your WhatsApp Business number and the bot:

- **answers automatically**: opening hours, location, menu link and promotions, from keywords or a tap-to-choose menu;
- **signs them up** to a VIP list with questions you write: name, contact number, email and birthday by default, with privacy and marketing consent;
- **takes table bookings**: date, time, party size, name and requests. Staff get an alert, confirm with one click, and the guest is told on WhatsApp;
- **hands over to a person** when someone asks for the team, and pauses itself so it doesn't talk over staff;
- **handles STOP, START and DELETE MY DATA** at any point.

A **dashboard** at `/admin` lists patrons and bookings, shows each chat (staff can reply from it), exports CSV, and **sends promotions** to everyone subscribed. An optional **birthday message** goes out on the day.

It uses WhatsApp's official **Business Cloud API** from Meta. Unofficial "WhatsApp Web" bots get numbers banned, especially numbers that send promotions.

**Ready to go live? Follow [GO-LIVE.md](GO-LIVE.md)**: about 30 minutes, doable from your phone.

Nothing to install except **Node.js 22.5 or newer**. Everything else is built in, including the database (a single SQLite file).

---

## 1. Try it first, without WhatsApp

```bash
cd whatsapp-bot
npm run simulate
```

Chat as a patron in the terminal. Or run `npm run build-demo` and open `demo/index.html` in a browser: the same bot in a phone-style chat, with a mini dashboard to confirm bookings. Rebuild it after changing `config/bot.json`.

In the terminal simulator, When the bot shows options, type the option's number to tap it. Type `/db` to see what was saved and `/reset` to start again as a new person. Run `npm test` to check everything works.

## 2. Program the questions and replies

Everything the bot says and asks is in **`config/bot.json`**. Edit it, run `npm run check-config` to catch mistakes, then restart the bot.

| Section | What it controls |
|---|---|
| `messages` | Every fixed sentence: welcome, errors, confirmations, staff alerts |
| `menu.items` | The tap-to-choose main menu (up to 10 items, titles up to 24 characters) |
| `replies` | Auto-reply texts, such as `hours` and `promotions` |
| `keywords` | Words that trigger an action, e.g. "open" or "address" sends `reply:hours` |
| `flows.register` | The VIP sign-up questions |
| `flows.booking` | The booking questions, time slots, closed days and how far ahead people can book |
| `commands` | Words for HELP, CANCEL, STOP, START and DELETE MY DATA (English and Thai included) |
| `birthday` | The birthday message (off until you have an approved template) |

**Actions** used by the menu and keywords: `flow:<name>` starts a question flow, `reply:<name>` sends a reply, `handoff` passes the chat to staff, and `my_details` shows someone their saved data.

**Adding a question** means adding a step to a flow:

```json
{ "key": "favourite_dish", "type": "choice", "prompt": "What's your favourite?", "options": ["Pizza", "Pasta", "Tiramisu"] }
```

Step types:

| type | Accepts | Options |
|---|---|---|
| `text` | Any text | `min_length`, `max_length` |
| `email` | An email address | |
| `phone` | A number, or a tap on "Use this number" | `use_whatsapp_button` |
| `date` | 25/12/1990, 25 Dec 1990, Thai years (2533), today, tomorrow | `past`, `min_age`, `future`, `max_days_ahead`, `closed_weekdays` (0 = Sunday), `closed_dates` |
| `time` | One of your time slots (past ones are hidden for today) | `slots`, `date_key`, `min_notice_minutes` |
| `number` | A whole number | `min`, `max` |
| `choice` | One of up to 10 options (3 or fewer show as buttons, more as a list) | `options` |
| `consent` | Yes or no | `purpose`: `privacy` (required to join) or `marketing` (promotions) |

Every step can have `"optional": true` (adds a Skip button) and an `error` message. `{name}`, `{business_name}`, `{privacy_url}` and earlier answers such as `{party_size}` or `{date_display}` can be used in any text. Answers to questions you add are saved too: they show on the patron's page and in the CSV.

## 3. Connect your WhatsApp Business number

You need a Meta Business account and a phone number that is **not** already used in the WhatsApp or WhatsApp Business app. You can move a number over, but it stops working in the app.

1. Go to [developers.facebook.com](https://developers.facebook.com), create an app of type **Business**, and add the **WhatsApp** product.
2. Under **WhatsApp > API Setup**, add and verify your restaurant's phone number. Copy its **Phone number ID**.
3. In **Business Settings > Users > System users**, create a system user, give it the app with `whatsapp_business_messaging` and `whatsapp_business_management`, and generate a **permanent token**. The temporary token on the API Setup page expires in 24 hours.
4. Copy **App settings > Basic > App secret**.
5. Copy `.env.example` to `.env` and fill in those values, your staff numbers and a dashboard password.
6. Put the bot on a server with an HTTPS address (see step 5), then in **WhatsApp > Configuration > Webhook** enter:
   - Callback URL: `https://your-server/webhook`
   - Verify token: the `WHATSAPP_VERIFY_TOKEN` from your `.env`
   - Subscribe to the **messages** field.
7. Add a payment method in WhatsApp Manager. Replies to patrons are free; promotions and other template messages are charged per message by Meta.

## 4. Promotions need approved templates

WhatsApp only lets a business message someone first, or more than 24 hours after their last message, with a **message template** that Meta has approved. Promotions and birthday messages are always templates.

1. In [WhatsApp Manager > Message templates](https://business.facebook.com/wa/manage/message-templates/), create a template in the **Marketing** category, e.g. `weekend_promo`:
   > Ciao {{1}}! This weekend at Jerrado's: {{2}}. Reply STOP to unsubscribe.

   You can add an image header and a "Stop promotions" button, which WhatsApp handles for you.
2. Once it's approved (usually within minutes), open **Promotions** in the dashboard and enter the template name, its language code and one line per variable (`{name}` becomes each patron's name).
3. **Send to "One number (test)" first** with your own number. To be eligible, join the VIP list from your phone and say yes to promotions.
4. Then send to everyone subscribed. Progress and failures show in the history.

For birthdays, create a template such as `birthday_treat` and set `"enabled": true` in the `birthday` section of `config/bot.json`.

## 5. Running it

```bash
npm start
```

The easiest host is **Render**: `render.yaml` at the top of this repository sets everything up (see [GO-LIVE.md](GO-LIVE.md)). Any host that runs Node.js or Docker and gives you an HTTPS address also works (Railway, Fly.io, a VPS); a `Dockerfile` is included. The dashboard's **Setup** page checks the connection and shows the webhook address to give Meta. Keep the `data/` folder on **persistent storage**: it holds the database. Back it up, because it is your patron list.

- Without a token, or with `DRY_RUN=1`, the bot prints messages instead of sending them.
- `GET /healthz` returns `ok` for uptime checks.
- Dashboard: `https://your-server/admin`, user `admin`, password `ADMIN_PASSWORD`.

## Privacy and WhatsApp rules (please read)

You're collecting personal data in Thailand, so the **PDPA** applies. WhatsApp's **Business Messaging Policy** also requires opt-in before promotional messages. The bot is built for both:

- Nobody joins without tapping **I agree** to a privacy notice. Set `privacy_url` to your own notice saying what you collect, why, how long you keep it and how to contact you.
- **Promotions are a separate yes/no.** Only patrons who say yes, or send START, get promotions. STOP works at any time, including from WhatsApp's own "Stop promotions" button.
- **DELETE MY DATA** erases a patron, their bookings and their chat history. Staff can do the same from the dashboard.
- The VIP list is 18+ by default (`min_age`); change it if you like, but don't collect children's data.
- Consent times are recorded and included in the CSV export, in case you ever need to show them.
- Keep `.env` and `data/` private. The dashboard has passwords and CSRF protection, but only use it over HTTPS.

This is not legal advice; have someone check your privacy notice.

## Files

```
config/bot.json     everything the bot says and asks (edit this)
src/server.js       web server: WhatsApp webhook, dashboard, birthday timer
src/bot.js          the conversation engine
src/broadcast.js    promotions and birthday messages
src/admin.js        the dashboard
src/whatsapp.js     WhatsApp Cloud API client
src/validators.js   understanding dates, times, phone numbers and emails
src/config.js       checks config/bot.json for mistakes
src/db.js           database tables
scripts/            terminal simulator and config checker
test/               automated tests (npm test)
```
