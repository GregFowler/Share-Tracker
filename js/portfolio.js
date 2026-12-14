/**
 * Portfolio maths shared by the page and the tests.
 *
 * Share prices are in USD. GBPUSD is US dollars per one pound, so a holding's
 * sterling value is shares * priceUsd / gbpUsd. Day change is today's sterling
 * value minus yesterday's close converted at yesterday's rate, so a move in
 * the pound is part of the result.
 */

export const RAW_DATA_BASE = "https://raw.githubusercontent.com/GregFowler/Share-Tracker/main/data";

export function remoteDataUrl(name, cacheBust) {
  return `${RAW_DATA_BASE}/${name}?t=${cacheBust}`;
}

export function localDataUrl(name, cacheBust) {
  return `data/${name}?t=${cacheBust}`;
}

export function isCash(holding) {
  return holding?.cash === true;
}

export function cashAmount(holding) {
  const amount = holding.cashGbp != null ? holding.cashGbp : holding.shares;
  const value = Number(amount);
  return Number.isFinite(value) ? value : 0;
}

function ratio(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

/** US listings use New York. London listings and the pound use London. */
export function marketTimeZone(symbol) {
  const name = String(symbol || "");
  if (name === "GBPUSD=X" || name === "GBP=X" || name.endsWith(".L")) return "Europe/London";
  return "America/New_York";
}

export function marketDate(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isWeekend(timeZone, now = new Date()) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(now);
  return day === "Sat" || day === "Sun";
}

/** Session date stamped on the quote, or the last daily bar. */
export function quoteSessionDate(quote) {
  if (quote?.sessionDate) return String(quote.sessionDate);
  const daily = normaliseBars(quote?.daily);
  return daily.length ? daily[daily.length - 1].t : null;
}

/**
 * True when the quote's session is the current date in that market.
 * Missing session data keeps the old behaviour. GBPUSD is weekday-only.
 * The session date comes from the quote; the calendar date is only the comparison.
 */
export function countsAsToday(quote, symbol, now = new Date()) {
  const session = quoteSessionDate(quote);
  if (!session) return true;
  const zone = marketTimeZone(symbol);
  if ((symbol === "GBPUSD=X" || symbol === "GBP=X") && isWeekend(zone, now)) return false;
  return session === marketDate(zone, now);
}

export function formatSessionDay(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ""))) return "";
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/**
 * Shown move in the pound. Zero until that session is the current London weekday.
 */
export function fxShownChange(fx, now = new Date()) {
  const raw = fxChangePct(fx);
  if (!countsAsToday(fx, "GBPUSD=X", now)) return 0;
  return raw;
}

/**
 * @returns totals plus one line per holding, in input order.
 * Unpriced stocks are listed but left out of the totals.
 * A move counts as today only when the quote's session date is the current
 * session in that market. Until then the day figures are flat.
 */
export function summarise(holdings, quotes, fx, now = new Date()) {
  const gbpUsd = Number(fx?.gbpUsd);
  const prevFx = Number(fx?.previousClose);
  const fxNow = Number.isFinite(gbpUsd) && gbpUsd > 0 ? gbpUsd : null;
  const fxThen = Number.isFinite(prevFx) && prevFx > 0 ? prevFx : fxNow;

  const lines = [];
  let valueGbp = 0;
  let previousValueGbp = 0;
  let costBasisGbp = 0;
  let complete = true;

  for (const holding of holdings || []) {
    const cost = Number(holding.costBasisGbp) || 0;

    if (isCash(holding)) {
      const amount = cashAmount(holding);
      valueGbp += amount;
      previousValueGbp += amount;
      costBasisGbp += cost;
      lines.push({
        symbol: holding.symbol,
        name: holding.name,
        cash: true,
        shares: Number(holding.shares) || amount,
        priceUsd: null,
        previousCloseUsd: null,
        valueGbp: amount,
        previousValueGbp: amount,
        dayChangeGbp: 0,
        dayChangePct: 0,
        costBasisGbp: cost,
        pnlGbp: amount - cost,
        pnlPct: ratio(amount - cost, cost),
      });
      continue;
    }

    const quote = quotes?.[holding.symbol];
    const price = Number(quote?.priceUsd);
    const priced = quote && Number.isFinite(price) && fxNow;
    if (!priced) {
      complete = false;
      lines.push({
        symbol: holding.symbol,
        name: holding.name,
        cash: false,
        shares: Number(holding.shares) || 0,
        priceUsd: Number.isFinite(price) ? price : null,
        previousCloseUsd: null,
        valueGbp: null,
        previousValueGbp: null,
        dayChangeGbp: null,
        dayChangePct: null,
        costBasisGbp: cost,
        pnlGbp: null,
        pnlPct: null,
      });
      continue;
    }

    const active = countsAsToday(quote, holding.symbol, now);
    const sessionDate = quoteSessionDate(quote);
    const previousClose = Number(quote.previousCloseUsd);
    const prevPrice = active && Number.isFinite(previousClose) ? previousClose : price;
    const rateThen = active ? fxThen : fxNow;
    const current = (Number(holding.shares) * price) / fxNow;
    const previous = (Number(holding.shares) * prevPrice) / rateThen;
    const dayChangeGbp = current - previous;
    const pnlGbp = current - cost;

    valueGbp += current;
    previousValueGbp += previous;
    costBasisGbp += cost;
    lines.push({
      symbol: holding.symbol,
      name: holding.name,
      cash: false,
      shares: Number(holding.shares) || 0,
      priceUsd: price,
      previousCloseUsd: prevPrice,
      valueGbp: current,
      previousValueGbp: previous,
      dayChangeGbp,
      dayChangePct: ratio(dayChangeGbp, previous),
      priceChangePct: ratio(price - prevPrice, prevPrice),
      costBasisGbp: cost,
      pnlGbp,
      pnlPct: ratio(pnlGbp, cost),
      tradedToday: active,
      sessionDate,
    });
  }

  const dayChangeGbp = valueGbp - previousValueGbp;
  const pnlGbp = valueGbp - costBasisGbp;
  const stocks = lines.filter((line) => !line.cash);
  const sessionDates = stocks.map((line) => line.sessionDate).filter(Boolean).sort();
  const sessionDate = sessionDates.length ? sessionDates[sessionDates.length - 1] : null;
  const tradedToday = stocks.length > 0 && stocks.every((line) => line.tradedToday !== false);
  return {
    valueGbp,
    previousValueGbp,
    dayChangeGbp,
    dayChangePct: ratio(dayChangeGbp, previousValueGbp),
    costBasisGbp,
    pnlGbp,
    pnlPct: ratio(pnlGbp, costBasisGbp),
    complete,
    tradedToday,
    sessionDate,
    sessionLabel: formatSessionDay(sessionDate),
    lines,
  };
}

/** Accept [{t, c}] or [t, c] bars. Last close wins for a repeated timestamp. */
export function normaliseBars(bars) {
  const byTime = new Map();
  for (const bar of bars || []) {
    const time = Array.isArray(bar) ? bar[0] : bar?.t;
    const close = Number(Array.isArray(bar) ? bar[1] : bar?.c);
    if (time == null || !Number.isFinite(close)) continue;
    byTime.set(String(time), close);
  }
  return [...byTime.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([t, c]) => ({ t, c }));
}

function portfolioPoints(holdings, quotes, fxBars, constantFx, timeOf) {
  const stocks = (holdings || []).filter((holding) => !isCash(holding));
  const cash = (holdings || []).filter(isCash).reduce((sum, holding) => sum + cashAmount(holding), 0);
  if (!stocks.length) return [];

  const series = {};
  let start = null;
  for (const holding of stocks) {
    const bars = normaliseBars(timeOf(quotes?.[holding.symbol]));
    if (!bars.length) return [];
    series[holding.symbol] = bars;
    if (start == null || bars[0].t > start) start = bars[0].t;
  }

  const fx = normaliseBars(fxBars);
  const dates = new Set();
  for (const holding of stocks) {
    for (const bar of series[holding.symbol]) {
      if (bar.t >= start) dates.add(bar.t);
    }
  }

  const ordered = [...dates].sort();
  const index = Object.fromEntries(stocks.map((holding) => [holding.symbol, 0]));
  const lastPrice = {};
  let fxIndex = 0;
  let lastFx = null;
  const points = [];

  for (const day of ordered) {
    for (const holding of stocks) {
      const bars = series[holding.symbol];
      let cursor = index[holding.symbol];
      while (cursor < bars.length && bars[cursor].t <= day) {
        lastPrice[holding.symbol] = bars[cursor].c;
        cursor += 1;
      }
      index[holding.symbol] = cursor;
    }
    while (fxIndex < fx.length && fx[fxIndex].t <= day) {
      lastFx = fx[fxIndex].c;
      fxIndex += 1;
    }
    const rate = lastFx || constantFx;
    if (!rate || rate <= 0) continue;
    let value = cash;
    let priced = true;
    for (const holding of stocks) {
      const price = lastPrice[holding.symbol];
      if (price == null) {
        priced = false;
        break;
      }
      value += (Number(holding.shares) * price) / rate;
    }
    if (priced) points.push({ t: day, v: value });
  }
  return points;
}

/** Sterling value of the current holdings on each daily close. */
export function buildPortfolioDaily(holdings, quotes, fx) {
  return portfolioPoints(
    holdings,
    quotes,
    fx?.daily,
    Number(fx?.gbpUsd) || null,
    (quote) => quote?.daily,
  );
}

/** Sterling value through today's 5-minute bars. */
export function buildPortfolioIntraday(holdings, quotes, fx) {
  const stocks = (holdings || []).filter((holding) => !isCash(holding));
  const cash = (holdings || []).filter(isCash).reduce((sum, holding) => sum + cashAmount(holding), 0);
  if (!stocks.length) return [];

  const series = {};
  const times = new Set();
  let anyBars = false;
  for (const holding of stocks) {
    const bars = normaliseBars(quotes?.[holding.symbol]?.intraday);
    series[holding.symbol] = bars;
    if (bars.length) anyBars = true;
    for (const bar of bars) times.add(bar.t);
  }
  if (!anyBars) return [];

  const ordered = [...times].sort();
  const fxBars = normaliseBars(fx?.intraday);
  const index = {};
  const lastPrice = {};
  for (const holding of stocks) {
    index[holding.symbol] = 0;
    lastPrice[holding.symbol] = series[holding.symbol].length
      ? null
      : Number(quotes?.[holding.symbol]?.priceUsd) || null;
  }

  let fxIndex = 0;
  let lastFx = null;
  const fallback = Number(fx?.gbpUsd) || null;
  const points = [];

  for (const time of ordered) {
    for (const holding of stocks) {
      const bars = series[holding.symbol];
      let cursor = index[holding.symbol];
      while (cursor < bars.length && bars[cursor].t <= time) {
        lastPrice[holding.symbol] = bars[cursor].c;
        cursor += 1;
      }
      index[holding.symbol] = cursor;
    }
    while (fxIndex < fxBars.length && fxBars[fxIndex].t <= time) {
      lastFx = fxBars[fxIndex].c;
      fxIndex += 1;
    }
    const rate = lastFx || fallback;
    if (!rate || rate <= 0) continue;
    let value = cash;
    let priced = true;
    for (const holding of stocks) {
      const price = lastPrice[holding.symbol];
      if (price == null) {
        priced = false;
        break;
      }
      value += (Number(holding.shares) * price) / rate;
    }
    if (priced) points.push({ t: time, v: value });
  }
  return points;
}

export const RANGE_DAYS = { "1W": 7, "1M": 31, "3M": 92, "6M": 183, "1Y": 366 };

/**
 * Profit against cash paid in. netDeposits is top-ups minus withdrawals.
 * @returns {{pnlGbp: number|null, pnlPct: number|null, netDeposits: number|null}}
 */
export function profitVersusDeposits(valueGbp, netDeposits) {
  if (netDeposits == null || netDeposits === "") {
    return { pnlGbp: null, pnlPct: null, netDeposits: null };
  }
  const net = Number(netDeposits);
  if (!Number.isFinite(valueGbp) || !Number.isFinite(net)) {
    return { pnlGbp: null, pnlPct: null, netDeposits: null };
  }
  const pnlGbp = valueGbp - net;
  return { pnlGbp, pnlPct: ratio(pnlGbp, net), netDeposits: net };
}

/** One point per day from the recorded history. Last mark wins if a day is repeated. */
export function historySeries(history) {
  const byDate = new Map();
  for (const point of history?.points || []) {
    const date = point.date || String(point.t || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const value = Number(point.valueGbp != null ? point.valueGbp : point.value);
    if (!Number.isFinite(value)) continue;
    const deposits = Number(point.netDeposits);
    byDate.set(date, {
      t: date,
      v: value,
      d: Number.isFinite(deposits) ? deposits : null,
    });
  }
  return [...byDate.values()].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}

/** Keep the chart's latest day on the live total, so it matches the headline. */
export function withLiveClose(series, today, valueGbp, netDeposits) {
  if (!series.length || !Number.isFinite(valueGbp)) return series.slice();
  const parsed = netDeposits == null || netDeposits === "" ? null : Number(netDeposits);
  const deposits = Number.isFinite(parsed) ? parsed : null;
  const last = series[series.length - 1];
  if (last.t === today) {
    const next = series.slice();
    next[next.length - 1] = { ...last, v: valueGbp, d: deposits == null ? last.d : deposits };
    return next;
  }
  if (last.t < today) {
    return [...series, { t: today, v: valueGbp, d: deposits == null ? last.d : deposits }];
  }
  return series.slice();
}

export function netDepositsOf(book, history) {
  const fromBook = Number(book?.netDepositsGbp);
  if (Number.isFinite(fromBook)) return fromBook;
  const points = history?.points || [];
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = Number(points[index].netDeposits);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

export function addDays(isoDate, days) {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function londonDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function sliceDaily(points, range, today) {
  const days = RANGE_DAYS[range];
  if (!days) return points.slice();
  const cutoff = addDays(today, -days);
  return points.filter((point) => point.t >= cutoff);
}

/** Put yesterday's close just before the first intraday bar so 1D includes the opening gap. */
export function withPriorClose(intraday, previousValue) {
  if (!intraday.length || !Number.isFinite(previousValue)) return intraday.slice();
  const start = new Date(intraday[0].t);
  if (Number.isNaN(start.getTime())) return intraday.slice();
  start.setUTCMinutes(start.getUTCMinutes() - 5);
  const stamp = start.toISOString().replace(/\.\d{3}Z$/, "Z");
  return [{ t: stamp, v: previousValue }, ...intraday];
}

export function selectSeries(daily, intraday, range, today) {
  if (range === "1D") {
    if (intraday.length) return intraday.slice();
    return daily.slice(-2);
  }
  const sliced = sliceDaily(daily, range, today);
  return sliced.length ? sliced : daily.slice();
}

export function priceSeries(quote, range, today) {
  const daily = normaliseBars(quote?.daily).map((bar) => ({ t: bar.t, v: bar.c }));
  const intraday = normaliseBars(quote?.intraday).map((bar) => ({ t: bar.t, v: bar.c }));
  return selectSeries(daily, intraday, range, today);
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Milliseconds for a daily date or an intraday timestamp. */
export function pointTime(stamp) {
  if (typeof stamp === "number" && Number.isFinite(stamp)) return stamp;
  const text = String(stamp || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  }
  const ms = new Date(text).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function thinMarks(marks, maxTicks) {
  if (marks.length <= maxTicks) return marks;
  const stride = Math.ceil(marks.length / maxTicks);
  return marks.filter((_, index) => index % stride === 0);
}

/**
 * X-axis instants inside [minMs, maxMs]. 1D uses whole hours. 1M uses Mondays.
 * Longer ranges use the first of each month. Every returned instant is one of those boundaries.
 */
export function axisBoundaries(minMs, maxMs, range, maxTicks = 6) {
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || maxMs < minMs) return [];
  const limit = Math.max(2, maxTicks);
  if (range === "1D") {
    const start = Math.ceil(minMs / HOUR_MS) * HOUR_MS;
    const hours = [];
    for (let time = start; time <= maxMs; time += HOUR_MS) hours.push(time);
    return thinMarks(hours, limit);
  }
  if (range === "1M") {
    const day = new Date(minMs);
    let cursor = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
    const untilMonday = (1 - new Date(cursor).getUTCDay() + 7) % 7;
    cursor += untilMonday * DAY_MS;
    if (cursor < minMs) cursor += 7 * DAY_MS;
    const weeks = [];
    for (let time = cursor; time <= maxMs; time += 7 * DAY_MS) weeks.push(time);
    return thinMarks(weeks, limit);
  }
  const first = new Date(minMs);
  let cursor = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  if (cursor < minMs) cursor = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
  const months = [];
  while (cursor <= maxMs) {
    months.push(cursor);
    const point = new Date(cursor);
    cursor = Date.UTC(point.getUTCFullYear(), point.getUTCMonth() + 1, 1);
  }
  return thinMarks(months, limit);
}

/** Value of a sorted series at timeMs, linearly between the surrounding points. */
export function interpolateValue(points, timeMs) {
  const series = [];
  for (const point of points || []) {
    const x = pointTime(point.t ?? point.x);
    const y = Number(point.v ?? point.y);
    if (x == null || !Number.isFinite(y)) continue;
    series.push({ x, y });
  }
  series.sort((a, b) => a.x - b.x);
  if (!series.length || !Number.isFinite(timeMs)) return null;
  if (timeMs <= series[0].x) return series[0].y;
  const last = series[series.length - 1];
  if (timeMs >= last.x) return last.y;
  let lo = 0;
  let hi = series.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (series[mid].x <= timeMs) lo = mid;
    else hi = mid;
  }
  const left = series[lo];
  const right = series[hi];
  const span = right.x - left.x;
  if (span === 0) return left.y;
  const weight = (timeMs - left.x) / span;
  return left.y + weight * (right.y - left.y);
}

/** Compact sterling for chart dots, such as £18.5k. */
export function formatCompactGbp(value) {
  if (!Number.isFinite(value)) return "";
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const thousands = abs / 1000;
    const digits = thousands >= 100 ? 0 : 1;
    const body = thousands.toFixed(digits).replace(/\.0$/, "");
    return `${sign}£${body}k`;
  }
  return `${sign}£${Math.round(abs)}`;
}

/** Fraction move in the pound. Uses changePct when the file has it. */
export function fxChangePct(fx) {
  const stored = Number(fx?.changePct);
  if (fx && fx.changePct != null && Number.isFinite(stored)) return stored;
  const latest = Number(fx?.gbpUsd);
  const previous = Number(fx?.previousClose);
  if (!Number.isFinite(latest) || !Number.isFinite(previous) || previous === 0) return null;
  return (latest - previous) / previous;
}

const gbpFormat = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const shareFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 4 });

export function formatGbp(value) {
  if (!Number.isFinite(value)) return "—";
  return gbpFormat.format(value);
}

export function formatUsd(value) {
  if (!Number.isFinite(value)) return "—";
  return usdFormat.format(value);
}

export function formatShares(value) {
  if (!Number.isFinite(value)) return "—";
  return shareFormat.format(value);
}

export function formatSignedGbp(value) {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.005) return gbpFormat.format(0);
  const body = gbpFormat.format(Math.abs(value));
  return value > 0 ? `+${body}` : `−${body}`;
}

export function formatPct(fraction) {
  if (!Number.isFinite(fraction)) return "—";
  const percent = fraction * 100;
  if (Math.abs(percent) < 0.005) return "0.00%";
  const body = `${Math.abs(percent).toFixed(2)}%`;
  return percent > 0 ? `+${body}` : `−${body}`;
}

export function tone(value, kind = "money") {
  if (!Number.isFinite(value)) return "flat";
  // Colour follows the text that is actually shown. Money prints to the penny,
  // so half a penny is neutral. A percentage prints to 0.01%, so the same 0.005
  // cut-off applies to the percent figure, not to the raw fraction: a +0.40%
  // move is green, and only a figure that rounds to 0.00% is grey.
  const shown = kind === "pct" ? value * 100 : value;
  if (Math.abs(shown) < 0.005) return "flat";
  return value > 0 ? "up" : "down";
}

export function formatLondon(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(date);
}
