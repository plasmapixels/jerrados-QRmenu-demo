# Going live: step by step

About 30 minutes. You can do it all from a phone browser, though Meta's pages are easier on a computer.
You need: a GitHub login (you have one), a Facebook account, and a card for hosting (about US$7.25 a month).

There are three parts: **A** puts the bot on the internet, **B** connects it to a free WhatsApp test number so you can try it on your own phone, and **C** switches to the restaurant's real number.

---

## A. Put the bot online (Render, 10 minutes)

1. Go to **[render.com](https://render.com)** and sign up with **GitHub**. Allow it to see `jerrados-QRmenu-demo`.
2. Tap **New +** > **Blueprint**, pick **jerrados-QRmenu-demo**, and choose the branch **`claude/sleepy-archimedes-cpck0y`** (or `main` once this is merged).
3. Render reads `render.yaml` and asks for a few values:
   - **ADMIN_PASSWORD**: choose a strong password for the dashboard.
   - **STAFF_NUMBERS**: your WhatsApp number with country code and no `+` or spaces, e.g. `66812345678`. For several numbers, separate them with commas.
   - **WHATSAPP_TOKEN**, **WHATSAPP_PHONE_NUMBER_ID**, **WHATSAPP_APP_SECRET**: **leave these empty for now.**
4. Tap **Apply**. The first deploy takes a few minutes. It uses the Starter plan plus a 1 GB disk that keeps your patron database. Render backs the disk up daily.
5. Open **`https://jerrados-whatsapp-bot.onrender.com/admin`** (Render shows the exact address at the top of the service). Sign in with user **admin** and your password. A yellow banner says it isn't connected to WhatsApp yet; that's expected. Bookmark this page, or add it to your home screen.

## B. Try it on your phone with Meta's free test number (15 minutes)

1. Go to **[developers.facebook.com](https://developers.facebook.com)**, log in with Facebook, and tap **My Apps** > **Create app**. Choose **Other** > **Business**, name it e.g. "Jerrado's WhatsApp", and create or pick a business portfolio.
2. On the app's page, find **WhatsApp** and tap **Set up**. Open **WhatsApp > API Setup**. You'll see:
   - a **test phone number** that Meta gives you for free,
   - its **Phone number ID**: copy it,
   - a **temporary access token**: tap Generate and copy it. It lasts 24 hours, which is enough for testing.
3. On the same page, under **To**, tap **Manage phone number list** and **add your own WhatsApp number**. Enter the code WhatsApp sends you. The test number can only message up to 5 numbers added here.
4. Go to **App settings > Basic**, tap **Show** next to **App secret**, and copy it.
5. In Render, open your service > **Environment**. Paste the three values into **WHATSAPP_TOKEN**, **WHATSAPP_PHONE_NUMBER_ID** and **WHATSAPP_APP_SECRET**, then **Save**. Render restarts the bot.
6. In the dashboard, open **Setup**. The first line should say **Connected to +1 555…**. The webhook line shows a **Callback URL** and a **Verify token**.
7. Back in Meta, go to **WhatsApp > Configuration** > **Webhook** > **Edit**. Paste the Callback URL and Verify token, then tap **Verify and save**. Next to **Webhook fields**, tap **Manage** and **subscribe to `messages`**.
8. On your phone, tap **Open WhatsApp and say hi** on the Setup page, or message the test number "hi". **The bot answers.** Try joining the VIP list and booking a table, then confirm the booking in the dashboard and watch the confirmation arrive.

If nothing comes back, check the Setup page: each line says what's missing. Render's **Logs** tab also shows every message.

## C. Switch to the restaurant's real number

1. **Permanent token.** Go to [business.facebook.com](https://business.facebook.com) > **Settings** > **Users > System users** > **Add** (role Admin). Tap **Assign assets** and give it your app (full control) and your WhatsApp account (full control). Then tap **Generate new token**: pick the app, set expiry to **Never**, and tick `whatsapp_business_messaging` and `whatsapp_business_management`. Paste it into **WHATSAPP_TOKEN** on Render.
2. **Add your number.** In **WhatsApp > API Setup** > **Add phone number**, enter the display name (e.g. "Jerrado's") and verify the number by SMS or call. The number **must not be active in the WhatsApp or WhatsApp Business app**. Either use a new SIM, or delete the WhatsApp account on that phone first. Copy the new **Phone number ID** into **WHATSAPP_PHONE_NUMBER_ID** on Render.
3. **Payment.** In [WhatsApp Manager](https://business.facebook.com/wa/manage/home/), open **Payment settings** and add a card. Replies to patrons are free; promotions are charged per message.
4. **Verify your business** in Business Settings > **Security Center**. Until then, WhatsApp limits how many people you can message first each day, and your display name may not show.
5. **Publish the app.** In App settings > Basic, add your privacy policy URL, then switch the app from Development to **Live**.
6. **Your own words.** Replace the sample address, hours, promotions and `privacy_url` in `config/bot.json`. You can edit it on github.com from your phone (tap the file, then the pencil), and Render redeploys automatically. Or send the details to Claude and ask for the change.
7. **Promotions.** Create a Marketing template in WhatsApp Manager > Message templates, then send it from the dashboard's **Promotions** page (README section 4). Always send to one test number first.
8. **Tell your guests.** The Setup page shows a link `https://wa.me/66…?text=Hi`. Put it on Instagram and your website, or turn it into a QR code for the tables.

## One WhatsApp rule for staff alerts

WhatsApp only lets the bot send free messages to someone who has written to it in the last 24 hours. That includes staff, so booking alerts only reach a staff phone that has messaged the bot recently. **Staff should send the bot "hi" at the start of each shift**, or keep the dashboard's Overview page open: every booking request shows there either way.
