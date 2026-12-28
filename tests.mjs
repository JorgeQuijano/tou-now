// Smoke test for the TOU schedule logic in app.js.
// Run with: `node tests.mjs`
// Validates the hour boundaries, weekend rule, and season flips
// (May 1 = start of summer, Nov 1 = start of winter).

const TZ = 'America/Toronto';

function torontoParts(input) {
  const d = input instanceof Date ? input : new Date(input);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
  let h = parseInt(parts.hour, 10);
  if (h === 24) h = 0;
  return {
    hour: h, minute: parseInt(parts.minute, 10),
    day: parseInt(parts.day, 10), monthIndex: parseInt(parts.month, 10) - 1,
    year: parseInt(parts.year, 10),
  };
}

const SUMMER_FIRST = { month: 4, day: 1 };
const SUMMER_LAST  = { month: 9, day: 31 };

// TOU holiday pricing days. Copy of the helpers in app.js; keep in sync.
const DAY_MS = 86_400_000;
const calKey = ms => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
const nthMonday = (y, m, n) => {
  let seen = 0;
  for (let day = 1; day <= 31; day++) {
    if (new Date(Date.UTC(y, m, day)).getUTCDay() === 1 && ++seen === n) return day;
  }
  return 0;
};
const easterSunday = y => {
  const a = y % 19, b = (y / 100) | 0, c = y % 100, d = (b / 4) | 0, e = b % 4;
  const f = ((b + 8) / 25) | 0, g = ((b - f + 1) / 3) | 0;
  const h = (19 * a + b - d - e - g + 15) % 30;
  const i = (c / 4) | 0, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const mm = ((a + 11 * h + 22 * l) / 451) | 0;
  const month = ((h + l - 7 * mm + 114) / 31) | 0;
  const day = ((h + l - 7 * mm + 114) % 31) + 1;
  return Date.UTC(y, month - 1, day);
};
const holidayCache = {};
function touHolidayPricingDays(y) {
  if (holidayCache[y]) return holidayCache[y];
  let victoria = 0;
  for (let day = 24; day >= 18; day--) {
    if (new Date(Date.UTC(y, 4, day)).getUTCDay() === 1) { victoria = day; break; }
  }
  const actual = [
    Date.UTC(y, 0, 1),
    Date.UTC(y, 1, nthMonday(y, 1, 3)),
    easterSunday(y) - 2 * DAY_MS,
    Date.UTC(y, 4, victoria),
    Date.UTC(y, 6, 1),
    Date.UTC(y, 7, nthMonday(y, 7, 1)),
    Date.UTC(y, 8, nthMonday(y, 8, 1)),
    Date.UTC(y, 9, nthMonday(y, 9, 2)),
    Date.UTC(y, 11, 25),
    Date.UTC(y, 11, 26),
  ].sort((x, z) => x - z);
  const actualKeys = new Set(actual.map(calKey));
  const claimed = new Set();
  for (const h of actual) {
    let d = h;
    const dow = new Date(d).getUTCDay();
    if (dow === 6) d += 2 * DAY_MS;
    else if (dow === 0) d += DAY_MS;
    for (;;) {
      const wd = new Date(d).getUTCDay();
      const key = calKey(d);
      if (wd !== 0 && wd !== 6 && !claimed.has(key) && !(actualKeys.has(key) && d !== h)) break;
      d += DAY_MS;
    }
    claimed.add(calKey(d));
  }
  holidayCache[y] = claimed;
  return claimed;
}
function isTOUHoliday(y, monthIndex, day) {
  if (!Number.isFinite(y) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) return false;
  return touHolidayPricingDays(y).has(calKey(Date.UTC(y, monthIndex, day)));
}

function buildDaySegments(isAllOff, isSummer) {
  let on = [], mid = [];
  if (isAllOff) {}
  else if (isSummer) { on = [[11,17]]; mid = [[7,11],[17,19]]; }
  else               { on = [[7,11],[17,19]]; mid = [[11,17]]; }
  const segs = Array(24).fill('off');
  for (const [s,e] of on)  for (let h=s;h<e;h++) segs[h]='on';
  for (const [s,e] of mid) for (let h=s;h<e;h++) segs[h]='mid';
  const segments = [];
  let cur = segs[0], start = 0;
  for (let h=1;h<=24;h++) {
    const p = h===24 ? null : segs[h];
    if (p !== cur) { segments.push({start,end:h,period:cur}); cur=p; start=h; }
  }
  return segments;
}

function periodAt(now) {
  const parts = torontoParts(now);
  const hour = parts.hour + parts.minute/60;
  const wk = new Intl.DateTimeFormat('en-US', { weekday:'long', timeZone:TZ }).format(now);
  const isWeekend = wk === 'Saturday' || wk === 'Sunday';
  const m = parts.monthIndex, d = parts.day;
  const isSummer = (m > SUMMER_FIRST.month || (m === SUMMER_FIRST.month && d >= SUMMER_FIRST.day))
                && (m < SUMMER_LAST.month  || (m === SUMMER_LAST.month  && d <= SUMMER_LAST.day));
  const isHoliday = isTOUHoliday(parts.year, m, d);
  const segs = buildDaySegments(isWeekend || isHoliday, isSummer);
  return segs.find(s => hour >= s.start && hour < s.end) || segs[segs.length-1];
}

function torontoDate(y, mo, d, h, mi) {
  const ref = new Date(Date.UTC(y, mo-1, d, h, mi));
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour12:false,
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(ref).map(p => [p.type, p.value]));
  let refH = parseInt(p.hour,10); if (refH===24) refH=0;
  const offsetHours = refH - h;
  return new Date(ref.getTime() - offsetHours * 3600 * 1000);
}

const tests = [
  // Summer weekday (Tue Jul 6 2027)
  [torontoDate(2027, 7,  6,  6,30), 'off', 'Summer Tue 06:30'],
  [torontoDate(2027, 7,  6,  7, 0), 'mid', 'Summer Tue 07:00 boundary'],
  [torontoDate(2027, 7,  6, 10,59), 'mid', 'Summer Tue 10:59'],
  [torontoDate(2027, 7,  6, 11, 0), 'on',  'Summer Tue 11:00 boundary'],
  [torontoDate(2027, 7,  6, 14, 0), 'on',  'Summer Tue 14:00'],
  [torontoDate(2027, 7,  6, 17, 0), 'mid', 'Summer Tue 17:00 boundary'],
  [torontoDate(2027, 7,  6, 18,59), 'mid', 'Summer Tue 18:59'],
  [torontoDate(2027, 7,  6, 19, 0), 'off', 'Summer Tue 19:00 boundary'],
  [torontoDate(2027, 7,  6, 23,30), 'off', 'Summer Tue 23:30'],
  // Winter weekday (Tue Jan 12 2027)
  [torontoDate(2027, 1,  4,  8, 0),'on',  'Regular winter Mon Jan 4 08:00'],
  [torontoDate(2027, 1, 11,  8, 0),'on',  'Regular winter Mon Jan 11 08:00'],
  [torontoDate(2027, 1, 12,  6,30),'off', 'Winter Tue 06:30'],
  [torontoDate(2027, 1, 12,  7, 0),'on',  'Winter Tue 07:00 boundary'],
  [torontoDate(2027, 1, 12, 10,59),'on',  'Winter Tue 10:59'],
  [torontoDate(2027, 1, 12, 11, 0),'mid', 'Winter Tue 11:00 boundary'],
  [torontoDate(2027, 1, 12, 14, 0),'mid', 'Winter Tue 14:00'],
  [torontoDate(2027, 1, 12, 17, 0),'on',  'Winter Tue 17:00 boundary'],
  [torontoDate(2027, 1, 12, 18,59),'on',  'Winter Tue 18:59'],
  [torontoDate(2027, 1, 12, 19, 0),'off', 'Winter Tue 19:00 boundary'],
  [torontoDate(2027, 1, 12, 20, 0),'off', 'Winter Tue 20:00'],
  // Weekends all off-peak
  [torontoDate(2026, 7,  4, 12, 0), 'off', 'Summer Sat 12:00'],
  [torontoDate(2026, 7,  5, 18, 0), 'off', 'Summer Sun 18:00'],
  [torontoDate(2027, 1,  9, 12, 0), 'off', 'Winter Sat 12:00'],
  // Holidays are off-peak all day (OEB holiday pricing days)
  [torontoDate(2026, 12, 28,  8, 0), 'off', 'Boxing Day observed Mon 2026 08:00'],
  [torontoDate(2026, 12, 28, 12, 0), 'off', 'Boxing Day observed Mon 2026 12:00'],
  [torontoDate(2026, 12, 28, 18, 0), 'off', 'Boxing Day observed Mon 2026 18:00'],
  [torontoDate(2026,  1,  1, 12, 0), 'off', "New Year's Day 2026 12:00"],
  [torontoDate(2026,  2, 16, 12, 0), 'off', 'Family Day 2026 12:00'],
  [torontoDate(2026,  4,  3, 12, 0), 'off', 'Good Friday 2026 12:00'],
  [torontoDate(2027, 12, 27,  8, 0), 'off', 'Christmas observed Mon 2027 08:00'],
  [torontoDate(2027, 12, 28,  8, 0), 'off', 'Boxing Day observed Tue 2027 08:00'],
  // Season flips (use Tuesdays to avoid weekend collision)
  [torontoDate(2026, 4, 30, 14, 0), 'mid', 'Apr 30 2026 (winter) weekday 14:00'],
  [torontoDate(2026, 5,  5, 14, 0), 'on',  'May 5 2026 (summer) weekday 14:00'],
  [torontoDate(2026,10, 27, 11, 0), 'on',  'Oct 27 2026 (still summer) weekday 11:00'],
  [torontoDate(2026,11,  3, 18, 0), 'on',  'Nov 3 2026 (winter) weekday 18:00'],
  [torontoDate(2027, 1,  5, 18, 0), 'on',  'Jan 5 2027 (winter) weekday 18:00'],
  [torontoDate(2027, 2, 16, 11,30), 'mid', 'Feb 16 2027 (winter) weekday 11:30'],
  [torontoDate(2027, 4, 27, 18, 0), 'on',  'Apr 27 2027 (winter) weekday 18:00'],
  [torontoDate(2027, 5,  4, 11, 0), 'on',  'May 4 2027 (summer) weekday 11:00'],
];

let pass = 0, fail = 0;
for (const [t, exp, label] of tests) {
  const got = periodAt(t);
  const ok = got && got.period === exp;
  console.log(`${ok ? 'PASS' : 'FAIL'}  want=${exp.padEnd(4)} got=${got?.period.padEnd(4)}  ${label}`);
  if (ok) pass++; else fail++;
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
