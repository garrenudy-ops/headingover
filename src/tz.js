// America/Denver helpers (DST-safe, no deps).
const TZ = 'America/Denver';

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
});

function denverParts(date) {
  const o = {};
  for (const p of partsFmt.formatToParts(date)) o[p.type] = p.value;
  return {
    year: +o.year, month: +o.month, day: +o.day,
    hour: +o.hour, minute: +o.minute, second: +o.second, weekday: o.weekday,
  };
}

// Offset in minutes (negative for Denver) at a given instant.
function offsetMinutes(date) {
  const p = denverParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

function offsetString(date) {
  const m = offsetMinutes(date);
  const sign = m < 0 ? '-' : '+';
  const a = Math.abs(m);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

// Wall-clock time in Denver -> real Date.
function denverWallToDate(y, mo, d, h = 0, mi = 0) {
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    guess = Date.UTC(y, mo - 1, d, h, mi) - offsetMinutes(new Date(guess)) * 60000;
  }
  return new Date(guess);
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (p) => `${p.year}-${pad(p.month)}-${pad(p.day)}`;

function denverDateString(date) { return ymd(denverParts(date)); }

// Add n calendar days to a YYYY-MM-DD string.
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

// Take whatever the model gave us ("2026-12-03T13:00:00-07:00", "...Z", no offset)
// and treat the date + wall-clock digits as Denver time. Returns a Date or null.
function parseDenverWall(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(str || ''));
  if (!m) return null;
  return denverWallToDate(+m[1], +m[2], +m[3], +m[4], +m[5]);
}

// ISO string with a Denver offset, e.g. 2026-12-03T13:00:00-07:00
function toDenverISO(date) {
  const p = denverParts(date);
  return `${ymd(p)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${offsetString(date)}`;
}

// "Thu 1:00 PM" (adds the date when more than 6 days out or in the past).
function formatWhen(date, now = new Date()) {
  const p = denverParts(date);
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const time = `${h12}:${pad(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'}`;
  const toDay = (str) => { const [y, m, d] = str.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  const days = (toDay(ymd(p)) - toDay(denverDateString(now))) / 86400000;
  const mon = new Date(Date.UTC(p.year, p.month - 1, p.day)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = days < 0 || days > 6 ? ` ${mon} ${p.day}` : '';
  return `${p.weekday}${day} ${time}`;
}

function formatDay(dateStr, now = new Date()) {
  const today = denverDateString(now);
  if (dateStr === today) return 'today';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = dt.toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const mon = dt.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return dateStr === addDays(today, 1) ? 'tomorrow' : `${wd} ${mon} ${d}`;
}

module.exports = {
  TZ, denverParts, offsetString, denverWallToDate, denverDateString, addDays,
  parseDenverWall, toDenverISO, formatWhen, formatDay,
};
