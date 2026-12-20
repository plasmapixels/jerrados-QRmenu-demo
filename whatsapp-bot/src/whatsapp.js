// Thin client for the WhatsApp Business Cloud API.
// https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages

import { randomBytes } from 'node:crypto';

export class WhatsAppError extends Error {
  constructor(message, code, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export function createWhatsApp({ token, phoneNumberId, apiVersion = 'v23.0', dryRun = false, onDryRun } = {}) {
  async function send(payload) {
    const body = { messaging_product: 'whatsapp', ...payload };
    if (dryRun) {
      onDryRun?.(body);
      return { messages: [{ id: `dry.${randomBytes(6).toString('hex')}` }] };
    }
    const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = data.error || {};
      throw new WhatsAppError(err.error_data?.details || err.message || `HTTP ${res.status}`, err.code, err);
    }
    return data;
  }

  return {
    dryRun,
    text: (to, text) => send({ recipient_type: 'individual', to, type: 'text', text: { body: clip(text, 4096), preview_url: true } }),

    /** Up to 3 reply buttons. buttons: [{ id, title }] (title up to 20 characters). */
    buttons: (to, text, buttons) => send({
      recipient_type: 'individual', to, type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: clip(text, 1024) },
        action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: clip(b.title, 20) } })) },
      },
    }),

    /** A list of up to 10 rows. rows: [{ id, title, description? }]. */
    list: (to, text, buttonLabel, rows) => send({
      recipient_type: 'individual', to, type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: clip(text, 4096) },
        action: {
          button: clip(buttonLabel, 20),
          sections: [{
            title: clip(buttonLabel, 24),
            rows: rows.slice(0, 10).map((r) => ({
              id: r.id, title: clip(r.title, 24), ...(r.description ? { description: clip(r.description, 72) } : {}),
            })),
          }],
        },
      },
    }),

    /** An approved message template; needed for anything sent more than 24 hours after the patron last wrote. */
    template: (to, name, language, { bodyParams = [], headerImage } = {}) => {
      const components = [];
      if (headerImage) components.push({ type: 'header', parameters: [{ type: 'image', image: { link: headerImage } }] });
      if (bodyParams.length) components.push({ type: 'body', parameters: bodyParams.map((t) => ({ type: 'text', text: String(t) })) });
      return send({ recipient_type: 'individual', to, type: 'template', template: { name, language: { code: language }, components } });
    },

    /** Checks the token and phone number ID; returns the number's details from Meta. */
    async phoneInfo() {
      if (dryRun) return null;
      const res = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new WhatsAppError(data.error?.message || `HTTP ${res.status}`, data.error?.code, data.error);
      return data;
    },

    markRead: (messageId) => (dryRun ? Promise.resolve() : send({ status: 'read', message_id: messageId })),
  };
}

/** Turns one webhook message into the shape the bot understands. */
export function normalizeInbound(msg, contacts = []) {
  const profileName = contacts.find((c) => c.wa_id === msg.from)?.profile?.name;
  const base = { from: msg.from, wamid: msg.id, profileName };
  switch (msg.type) {
    case 'text':
      return { ...base, text: msg.text?.body ?? '' };
    case 'interactive': {
      const r = msg.interactive?.button_reply || msg.interactive?.list_reply || {};
      return { ...base, replyId: r.id, replyTitle: r.title };
    }
    case 'button': // quick-reply button on a template
      return { ...base, replyId: msg.button?.payload, replyTitle: msg.button?.text };
    default:
      return { ...base, unsupported: msg.type || 'unknown' };
  }
}
