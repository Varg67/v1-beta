import { HOUR_MS } from './needsDefinitions.js';

// Local time of the companion's periods, in the Clock's time zone (the run's
// TZ). The Ask states periods and asks for times in local "HH:MM", and the app
// turns each answer back into an instant inside the period.

const MINUTE_MS = 60_000;
export const FALLBACK_TIME_ZONE = 'UTC';
const LOCAL_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/u;

const formatterCache = new Map();

function getFormatters(timeZone) {
  if (!formatterCache.has(timeZone)) {
    formatterCache.set(timeZone, {
      parts: new Intl.DateTimeFormat('en-US', {
        timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
      }),
      date: new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }),
      offset: new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }),
    });
  }
  return formatterCache.get(timeZone);
}

// A valid IANA time zone, or UTC.
export function resolveTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) return FALLBACK_TIME_ZONE;
  try {
    getFormatters(timeZone);
    return timeZone;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

// The zone as the companion reads it: "America/Sao_Paulo" becomes "Sao Paulo";
// a zone without a place name is shown by its offset, such as "GMT-3".
export function describeTimeZone(timeZone) {
  const zone = resolveTimeZone(timeZone);
  if (zone === 'UTC' || zone === 'Etc/UTC') return 'UTC';
  if (zone.includes('/') && !zone.startsWith('Etc/')) return zone.split('/').at(-1).replaceAll('_', ' ');
  const offset = getFormatters(zone).offset.formatToParts(0).find(({ type }) => type === 'timeZoneName');
  return offset?.value ?? zone;
}

function readLocal(timeMs, timeZone) {
  const parts = Object.fromEntries(getFormatters(timeZone).parts.formatToParts(timeMs)
    .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}

function localDateKey({ year, month, day }) {
  return `${year}-${month}-${day}`;
}

function previousLocalDateKey({ year, month, day }) {
  const prior = new Date(Date.UTC(year, month - 1, day - 1));
  return `${prior.getUTCFullYear()}-${prior.getUTCMonth() + 1}-${prior.getUTCDate()}`;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

// Local hour (0–23) at `timeMs` in the time zone: places the chronotype windows.
export function resolveLocalHour(timeMs, timeZone) {
  return readLocal(timeMs, resolveTimeZone(timeZone)).hour;
}

export function formatLocalTime(timeMs, timeZone) {
  const { hour, minute } = readLocal(timeMs, resolveTimeZone(timeZone));
  return `${pad(hour)}:${pad(minute)}`;
}

// Offset of local time from UTC at `timeMs`, in whole minutes.
function offsetAt(timeMs, timeZone) {
  const local = readLocal(timeMs, timeZone);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  return asUtc - Math.floor(timeMs / MINUTE_MS) * MINUTE_MS;
}

// A companion may write a time another way: in the template's brackets or
// quotes ("[12:30]"), with a dot ("12.30"), seconds ("12:30:00"), am/pm
// ("1:30 PM", "1pm"), an "h" ("13h", "13h30"), as four digits ("1330"), or
// "24:00" for midnight. Each becomes "HH:MM"; anything else is left as it is.
export function normalizeLocalTime(text) {
  let value = text.trim().toLowerCase().replace(/^["'[(]+|["'\]).]+$/gu, '').trim();
  let match = /^(\d{1,2})(?:[:.h](\d{2}))?(?::\d{2})?\s*([ap])\.?\s*m\.?$/u.exec(value);
  if (match) {
    const hour = Number(match[1]);
    if (hour < 1 || hour > 12) return value;
    return `${String((hour % 12) + (match[3] === 'p' ? 12 : 0)).padStart(2, '0')}:${match[2] ?? '00'}`;
  }
  match = /^(\d{1,2})[.h](\d{2})?$/u.exec(value) ?? /^(\d{2})(\d{2})$/u.exec(value) ?? /^(\d{1,2}):(\d{2}):\d{2}$/u.exec(value);
  if (match) value = `${match[1]}:${match[2] ?? '00'}`;
  return value === '24:00' ? '00:00' : value;
}

// The instant inside [startMs, endMs) whose local time is `text` ("HH:MM").
// A period shorter than a day holds at most one, except for the hour repeated
// when daylight saving time ends: the first one counts. A time inside the
// minute the period starts counts from the start. Null when there is none.
export function resolveLocalTime(text, startMs, endMs, timeZone) {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(startMs < endMs)) return null;
  const match = typeof text === 'string' ? LOCAL_TIME.exec(normalizeLocalTime(text)) : null;
  if (!match) return null;
  const zone = resolveTimeZone(timeZone);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const samples = [];
  for (let timeMs = startMs; timeMs < endMs; timeMs += 6 * HOUR_MS) samples.push(timeMs);
  samples.push(endMs - 1, endMs);
  const dates = new Map(samples.map((timeMs) => {
    const local = readLocal(timeMs, zone);
    return [localDateKey(local), local];
  }));
  const offsets = new Set(samples.map((timeMs) => offsetAt(timeMs, zone)));
  const firstMinuteMs = Math.floor(startMs / MINUTE_MS) * MINUTE_MS;
  const found = [];
  for (const { year, month, day } of dates.values()) {
    for (const offset of offsets) {
      const candidateMs = Date.UTC(year, month - 1, day, hour, minute) - offset;
      const local = readLocal(candidateMs, zone);
      if (candidateMs >= firstMinuteMs && candidateMs <= endMs && local.hour === hour && local.minute === minute &&
          local.day === day) {
        found.push(candidateMs === endMs ? endMs - 1 : Math.max(candidateMs, startMs));
      }
    }
  }
  return found.length ? Math.min(...found) : null;
}

function describeDate(timeMs, referenceMs, timeZone) {
  const key = localDateKey(readLocal(timeMs, timeZone));
  const reference = readLocal(referenceMs, timeZone);
  const name = getFormatters(timeZone).date.format(timeMs).replace(',', '');
  if (key === localDateKey(reference)) return `today, ${name}`;
  if (key === previousLocalDateKey(reference)) return `yesterday, ${name}`;
  return name;
}

function describeAgo(durationMs) {
  if (durationMs < HOUR_MS) {
    const minutes = Math.max(1, Math.round(durationMs / MINUTE_MS));
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  }
  const hours = Math.round(durationMs / HOUR_MS);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
}

// Whether a period runs across local midnight. A period ending exactly at
// midnight stays on its start's date.
export function crossesLocalMidnight(startMs, endMs, timeZone) {
  const zone = resolveTimeZone(timeZone);
  return localDateKey(readLocal(startMs, zone)) !== localDateKey(readLocal(endMs - 1, zone));
}

// A period as the companion reads it, relative to `referenceMs` (the end of
// the cycle): "since 14:00, 3 hours ago" for one that runs up to the cycle end
// on one date, otherwise with the date of each end, such as "from yesterday,
// Saturday 6 December, 22:00 to today, Sunday 7 December, 03:00".
export function describePeriod(startMs, endMs, referenceMs, timeZone) {
  const zone = resolveTimeZone(timeZone);
  const start = formatLocalTime(startMs, zone);
  const end = formatLocalTime(endMs, zone);
  if (crossesLocalMidnight(startMs, endMs, zone)) {
    return `from ${describeDate(startMs, referenceMs, zone)}, ${start} to ${describeDate(endMs, referenceMs, zone)}, ${end}`;
  }
  if (endMs === referenceMs) return `since ${start}, ${describeAgo(endMs - startMs)}`;
  const date = describeDate(startMs, referenceMs, zone);
  const day = date.startsWith('today') ? 'today' : (date.startsWith('yesterday') ? date : `on ${date}`);
  // A period that ends at midnight ends at 24:00 of its own date.
  return `from ${start} to ${end === '00:00' ? '24:00' : end} ${day}`;
}
