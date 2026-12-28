// Shared period math — used by both app.js (inlined via copy) and the
// OG-image generator. Pure ES module, no DOM, no Node-specific APIs.
// Keep this in sync with app.js if you change the schedule.

export const TZ = 'America/Toronto';
export const SUMMER_FIRST = { month: 4, day: 1 };   // May 1
export const SUMMER_LAST  = { month: 9, day: 31 };  // Oct 31
export const PERIOD_LABEL = { off: 'Off-Peak', mid: 'Mid-Peak', on: 'On-Peak' };

/** Returns { year, monthIndex, day, hour, minute, weekday } in Toronto time. */
export function torontoParts(date) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hour12: false,
    weekday: 'long',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
  return {
    year:        parseInt(parts.year, 10),
    monthIndex:  parseInt(parts.month, 10) - 1,
    day:         parseInt(parts.day, 10),
    hour:        parseInt(parts.hour === '24' ? '0' : parts.hour, 10),
    minute:      parseInt(parts.minute, 10),
    weekday:     parts.weekday,
  };
}

function isWeekend(weekday) {
  return weekday === 'Saturday' || weekday === 'Sunday';
}

// TOU holiday pricing days. Copy of the helpers in app.js; keep in sync.
// If a holiday falls on a weekend, the next weekday that is not also
// a holiday gets holiday prices all day (OEB rule).
const _DAY_MS = 86_400_000;
const _calKey = ms => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
const _nthMonday = (y, m, n) => {
  let seen = 0;
  for (let day = 1; day <= 31; day++) {
    if (new Date(Date.UTC(y, m, day)).getUTCDay() === 1 && ++seen === n) return day;
  }
  return 0;
};
const _easterSunday = y => {
  const a = y % 19, b = (y / 100) | 0, c = y % 100, d = (b / 4) | 0, e = b % 4;
  const f = ((b + 8) / 25) | 0, g = ((b - f + 1) / 3) | 0;
  const h = (19 * a + b - d - e - g + 15) % 30;
  const i = (c / 4) | 0, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const mm = ((a + 11 * h + 22 * l) / 451) | 0;
  const month = ((h + l - 7 * mm + 114) / 31) | 0;
  const day = ((h + l - 7 * mm + 114) % 31) + 1;
  return Date.UTC(y, month - 1, day);
};
const _holidayCache = {};
export function touHolidayPricingDays(y) {
  if (_holidayCache[y]) return _holidayCache[y];
  let victoria = 0;
  for (let day = 24; day >= 18; day--) {
    if (new Date(Date.UTC(y, 4, day)).getUTCDay() === 1) { victoria = day; break; }
  }
  const actual = [
    Date.UTC(y, 0, 1),
    Date.UTC(y, 1, _nthMonday(y, 1, 3)),
    _easterSunday(y) - 2 * _DAY_MS,
    Date.UTC(y, 4, victoria),
    Date.UTC(y, 6, 1),
    Date.UTC(y, 7, _nthMonday(y, 7, 1)),
    Date.UTC(y, 8, _nthMonday(y, 8, 1)),
    Date.UTC(y, 9, _nthMonday(y, 9, 2)),
    Date.UTC(y, 11, 25),
    Date.UTC(y, 11, 26),
  ].sort((x, z) => x - z);
  const actualKeys = new Set(actual.map(_calKey));
  const claimed = new Set();
  for (const h of actual) {
    let d = h;
    const dow = new Date(d).getUTCDay();
    if (dow === 6) d += 2 * _DAY_MS;
    else if (dow === 0) d += _DAY_MS;
    for (;;) {
      const wd = new Date(d).getUTCDay();
      const key = _calKey(d);
      if (wd !== 0 && wd !== 6 && !claimed.has(key) && !(actualKeys.has(key) && d !== h)) break;
      d += _DAY_MS;
    }
    claimed.add(_calKey(d));
  }
  _holidayCache[y] = claimed;
  return claimed;
}
export function isTOUHoliday(y, monthIndex, day) {
  if (!Number.isFinite(y) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) return false;
  return touHolidayPricingDays(y).has(_calKey(Date.UTC(y, monthIndex, day)));
}

function isSummer(monthIndex, day) {
  const afterStart = (monthIndex > SUMMER_FIRST.month)
                  || (monthIndex === SUMMER_FIRST.month && day >= SUMMER_FIRST.day);
  const onOrBeforeEnd = (monthIndex < SUMMER_LAST.month)
                     || (monthIndex === SUMMER_LAST.month && day <= SUMMER_LAST.day);
  return afterStart && onOrBeforeEnd;
}

/** Returns { start, end, period }[] for the given day in Toronto time. */
export function buildDaySegments(date) {
  const p = torontoParts(date);
  const allOff = isWeekend(p.weekday) || isTOUHoliday(p.year, p.monthIndex, p.day);
  const summer = isSummer(p.monthIndex, p.day);

  let on = [], mid = [];
  if (!allOff) {
    if (summer) { on = [[11, 17]]; mid = [[7, 11], [17, 19]]; }
    else        { on = [[7, 11], [17, 19]]; mid = [[11, 17]]; }
  }
  const segs = Array(24).fill('off');
  for (const [s, e] of on)  for (let h = s; h < e; h++) segs[h] = 'on';
  for (const [s, e] of mid) for (let h = s; h < e; h++) segs[h] = 'mid';

  const segments = [];
  let cur = segs[0], start = 0;
  for (let h = 1; h <= 24; h++) {
    const next = h === 24 ? null : segs[h];
    if (next !== cur) {
      segments.push({ start, end: h, period: cur });
      cur = next; start = h;
    }
  }
  return segments;
}

const fmt12 = (h, m = 0) => {
  const hh24 = ((h % 24) + 24) % 24;
  const period = hh24 >= 12 ? 'PM' : 'AM';
  const hh = ((hh24 + 11) % 12) + 1;
  return `${hh}:${String(m).padStart(2, '0')} ${period}`;
};

/**
 * Returns { period, rate, periodLabel, endLabel, endTime } for the given
 * Date in Toronto time. Rate is from RATES.
 */
export function currentState(date, rates) {
  const p = torontoParts(date);
  const hour = p.hour + p.minute / 60;
  const segs = buildDaySegments(date);
  let current = segs.find(s => hour >= s.start && hour < s.end) || segs[segs.length - 1];
  const period = current.period;
  return {
    period,
    rate: rates[period],
    periodLabel: PERIOD_LABEL[period],
    endLabel: period === 'off' ? 'Until next period' : `Until ${fmt12(current.end)}`,
    endTime: fmt12(current.end),
    hour: p.hour,
    minute: p.minute,
  };
}