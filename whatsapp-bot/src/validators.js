// Parsing and validation of patrons' answers. Dates are ISO strings (YYYY-MM-DD)
// in the restaurant's own time zone, so "today" means today in Bangkok, not on the server.

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

export function localToday(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Minutes since local midnight in the given time zone. */
export function localMinutesNow(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return get('hour') * 60 + get('minute');
}

export function isoFromParts(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);
}

export function weekday(iso) {
  return new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
}

export function ageOn(dobIso, todayIso) {
  const [by, bm, bd] = dobIso.split('-').map(Number);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

/**
 * Accepts 25/12/1990, 25-12-1990, 25.12.1990, 1990-12-25, "25 Dec 1990", "Dec 25 1990",
 * Thai Buddhist years (25/12/2533), "today", "tomorrow", and, when allowNoYear is set,
 * "24/12" or "24 Dec" (the next such date). Returns an ISO date or null.
 */
export function parseDate(input, { today, allowNoYear = false }) {
  const s = String(input).trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;
  if (s === 'today' || s === 'วันนี้') return today;
  if (s === 'tomorrow' || s === 'พรุ่งนี้') return addDays(today, 1);

  let d, mo, yStr, m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    [yStr, mo, d] = [m[1], +m[2], +m[3]];
  } else if ((m = s.match(/^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?$/))) {
    [d, mo, yStr] = [+m[1], +m[2], m[3]];
  } else if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?: (\d{4}))?$/))) {
    [d, mo, yStr] = [+m[1], MONTHS[m[2]], m[3]];
  } else if ((m = s.match(/^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/))) {
    [mo, d, yStr] = [MONTHS[m[1]], +m[2], m[3]];
  } else {
    return null;
  }
  if (!mo) return null;

  if (yStr === undefined) {
    if (!allowNoYear) return null;
    const year = Number(today.slice(0, 4));
    const thisYear = isoFromParts(year, mo, d);
    if (!thisYear) return isoFromParts(year + 1, mo, d); // e.g. 29/02 in a non-leap year
    return thisYear >= today ? thisYear : isoFromParts(year + 1, mo, d);
  }
  if (yStr.length !== 4) return null; // two-digit years are ambiguous
  let y = Number(yStr);
  if (y > 2400) y -= 543; // Thai Buddhist Era
  return isoFromParts(y, mo, d);
}

/** Accepts 19:30, 19.30, 1930, 7:30pm, 7pm. Returns "HH:MM" or null. */
export function parseTime(input) {
  const s = String(input).trim().toLowerCase().replace(/\s+/g, '');
  const m = s.match(/^(\d{1,2})(?:[:.]?(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3] === 'pm' && h !== 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
  } else if (!m[2] && s.length > 2) {
    return null;
  }
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function normalizeEmail(input) {
  const s = String(input).trim().toLowerCase();
  if (s.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? s : null;
}

/** Returns an E.164 number like +66812345678, or null. Local numbers starting with 0 get the default country code. */
export function normalizePhone(input, defaultCountryCode) {
  let s = String(input).trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (/^0\d{8,10}$/.test(s) && defaultCountryCode) s = `+${defaultCountryCode}${s.slice(1)}`;
  if (/^\d{10,15}$/.test(s)) s = `+${s}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

// Dates are calendar dates, so they are formatted in UTC to avoid shifting the day.
export function formatDate(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}

export function formatDob(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}
