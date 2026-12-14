import assert from "node:assert/strict";
import test from "node:test";

import {
  addDays,
  buildPortfolioDaily,
  formatPct,
  formatSignedGbp,
  axisBoundaries,
  countsAsToday,
  formatCompactGbp,
  formatSessionDay,
  fxChangePct,
  fxShownChange,
  historySeries,
  interpolateValue,
  londonDate,
  netDepositsOf,
  profitVersusDeposits,
  selectSeries,
  localDataUrl,
  remoteDataUrl,
  summarise,
  tone,
  withLiveClose,
  withPriorClose,
} from "../js/portfolio.js";

test("value, day change, and profit against cost", () => {
  const holdings = [
    { symbol: "AAA", name: "Aaa", shares: 10, costBasisGbp: 700 },
    { symbol: "CASH", name: "Cash", shares: 0.08, costBasisGbp: 0.08, cash: true },
  ];
  const result = summarise(holdings, { AAA: { priceUsd: 100, previousCloseUsd: 90 } }, {
    gbpUsd: 1.25,
    previousClose: 1.25,
  });

  assert.equal(result.complete, true);
  assert.equal(result.valueGbp, 800.08);
  assert.equal(result.previousValueGbp, 720.08);
  assert.equal(result.dayChangeGbp, 80);
  assert.equal(result.costBasisGbp, 700.08);
  assert.equal(result.pnlGbp, 100);
  assert.ok(Math.abs(result.dayChangePct - 80 / 720.08) < 1e-12);
  assert.ok(Math.abs(result.pnlPct - 100 / 700.08) < 1e-12);

  const [stock, cash] = result.lines;
  assert.equal(stock.valueGbp, 800);
  assert.equal(stock.pnlGbp, 100);
  assert.ok(Math.abs(stock.pnlPct - 100 / 700) < 1e-12);
  assert.equal(stock.dayChangeGbp, 80);
  assert.ok(Math.abs(stock.priceChangePct - 10 / 90) < 1e-12);
  assert.equal(cash.valueGbp, 0.08);
  assert.equal(cash.dayChangeGbp, 0);
  assert.equal(cash.pnlGbp, 0);
  const summed = result.lines.reduce((sum, line) => sum + line.dayChangeGbp, 0);
  assert.equal(summed, result.dayChangeGbp);
});

test("a currency move is part of the day's sterling change", () => {
  const result = summarise(
    [{ symbol: "AAA", name: "Aaa", shares: 10, costBasisGbp: 500 }],
    { AAA: { priceUsd: 110, previousCloseUsd: 100 } },
    { gbpUsd: 1.1, previousClose: 1 },
  );
  assert.ok(Math.abs(result.valueGbp - 1000) < 1e-6);
  assert.ok(Math.abs(result.previousValueGbp - 1000) < 1e-6);
  assert.ok(Math.abs(result.dayChangeGbp) < 1e-6);
  assert.ok(Math.abs(result.pnlGbp - 500) < 1e-6);
  assert.ok(Math.abs(result.lines[0].priceChangePct - 0.1) < 1e-12);
});

test("an unpriced holding is left out of the total", () => {
  const result = summarise(
    [
      { symbol: "AAA", name: "Aaa", shares: 2, costBasisGbp: 10 },
      { symbol: "BBB", name: "Bbb", shares: 2, costBasisGbp: 999 },
    ],
    { AAA: { priceUsd: 5, previousCloseUsd: 5 } },
    { gbpUsd: 1, previousClose: 1 },
  );
  assert.equal(result.complete, false);
  assert.equal(result.valueGbp, 10);
  assert.equal(result.costBasisGbp, 10);
  assert.equal(result.lines[1].valueGbp, null);
});

test("live prices and history are read from raw main, with a site-copy fallback", () => {
  assert.equal(
    remoteDataUrl("prices.json", 5),
    "https://raw.githubusercontent.com/GregFowler/Share-Tracker/main/data/prices.json?t=5",
  );
  assert.equal(
    remoteDataUrl("history/value.json", 5),
    "https://raw.githubusercontent.com/GregFowler/Share-Tracker/main/data/history/value.json?t=5",
  );
  assert.equal(localDataUrl("prices.json", 5), "data/prices.json?t=5");
  assert.equal(localDataUrl("history/value.json", 5), "data/history/value.json?t=5");
});

test("the 11 Dec 2026 sample marks match the sterling formula", () => {
  const published = [
    ["SPCX", 106.45, 140.98, 11585.86, 10981],
    ["NVDA", 63.5, 125.3, 6143.04, 7113],
    ["HELP", 21.23, 7.77, 127.36, 208],
    ["IREN", 12.71, 12.61, 123.79, 400],
    ["ASTS", 2.27, 24.33, 42.71, 102],
  ];
  const usd = published.reduce((sum, [, shares, price]) => sum + shares * price, 0);
  const gbpStocks = published.reduce((sum, [, , , gbp]) => sum + gbp, 0);
  const fx = usd / gbpStocks;
  const holdings = published.map(([symbol, shares, , , cost]) => ({
    symbol,
    name: symbol,
    shares,
    costBasisGbp: cost,
  }));
  holdings.push({ symbol: "CASH", name: "Cash", shares: 0.08, costBasisGbp: 0.08, cash: true });
  const quotes = Object.fromEntries(
    published.map(([symbol, , price]) => [symbol, { priceUsd: price, previousCloseUsd: price }]),
  );
  const result = summarise(holdings, quotes, { gbpUsd: fx, previousClose: fx });

  assert.ok(Math.abs(result.valueGbp - 18022.84) < 0.02);
  assert.ok(Math.abs(result.pnlGbp - (18022.84 - 18804.08)) < 0.05);
  for (const [symbol, , , gbp] of published) {
    const line = result.lines.find((item) => item.symbol === symbol);
    assert.ok(Math.abs(line.valueGbp - gbp) < 0.5, `${symbol} ${line.valueGbp} vs ${gbp}`);
  }
});

test("daily portfolio history waits until every holding has a price", () => {
  const holdings = [
    { symbol: "AAA", name: "Aaa", shares: 2, costBasisGbp: 1 },
    { symbol: "BBB", name: "Bbb", shares: 4, costBasisGbp: 1 },
    { symbol: "CASH", name: "Cash", shares: 1, costBasisGbp: 1, cash: true },
  ];
  const quotes = {
    AAA: { daily: [["2026-01-01", 10], ["2026-01-02", 10], ["2026-01-03", 12]] },
    BBB: { daily: [["2026-01-02", 5], ["2026-01-03", 5]] },
  };
  const points = buildPortfolioDaily(holdings, quotes, {
    gbpUsd: 4,
    daily: [["2026-01-01", 2], ["2026-01-03", 4]],
  });
  assert.deepEqual(points.map((point) => point.t), ["2026-01-02", "2026-01-03"]);
  assert.equal(points[0].v, 21);
  assert.equal(points[1].v, 12);
});

test("a missing session is filled from the previous close", () => {
  const holdings = [
    { symbol: "AAA", name: "Aaa", shares: 2, costBasisGbp: 1 },
    { symbol: "BBB", name: "Bbb", shares: 4, costBasisGbp: 1 },
    { symbol: "CASH", name: "Cash", shares: 1, costBasisGbp: 1, cash: true },
  ];
  const quotes = {
    AAA: { daily: [["2026-01-02", 10], ["2026-01-04", 14]] },
    BBB: { daily: [["2026-01-02", 5], ["2026-01-03", 6], ["2026-01-04", 6]] },
  };
  const points = buildPortfolioDaily(holdings, quotes, { gbpUsd: 2, daily: [] });
  const onThird = points.find((point) => point.t === "2026-01-03");
  assert.equal(onThird.v, 23);
});

test("range buttons slice daily history and prefer intraday for 1D", () => {
  const daily = [
    { t: "2026-01-01", v: 1 },
    { t: "2026-01-03", v: 2 },
    { t: "2026-01-10", v: 3 },
  ];
  const intraday = [
    { t: "2026-01-10T15:00:00Z", v: 4 },
    { t: "2026-01-10T15:05:00Z", v: 5 },
  ];
  assert.deepEqual(selectSeries(daily, intraday, "1D", "2026-01-10"), intraday);
  assert.deepEqual(
    selectSeries(daily, [], "1D", "2026-01-10").map((point) => point.t),
    ["2026-01-03", "2026-01-10"],
  );
  assert.deepEqual(
    selectSeries(daily, intraday, "1W", "2026-01-10").map((point) => point.t),
    ["2026-01-03", "2026-01-10"],
  );
  const withGap = withPriorClose([{ t: "2026-01-10T15:00:00Z", v: 5 }], 4);
  assert.deepEqual(withGap, [
    { t: "2026-01-10T14:55:00Z", v: 4 },
    { t: "2026-01-10T15:00:00Z", v: 5 },
  ]);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("headline profit is the portfolio value minus cash paid in", () => {
  const profit = profitVersusDeposits(18463.28, 19000);
  assert.ok(Math.abs(profit.pnlGbp - (18463.28 - 19000)) < 1e-9);
  assert.ok(Math.abs(profit.pnlPct - (18463.28 - 19000) / 19000) < 1e-12);
  assert.equal(profitVersusDeposits(10, null).pnlGbp, null);
  assert.equal(netDepositsOf({ netDepositsGbp: 19000 }, { points: [{ netDeposits: 1 }] }), 19000);
  assert.equal(netDepositsOf({}, { points: [{ netDeposits: 10 }, { netDeposits: 12 }] }), 12);
});

test("recorded history keeps one point per day and the deposits line", () => {
  const points = historySeries({
    points: [
      { t: "2026-06-16T21:00:00Z", date: "2026-06-16", valueGbp: 1000, netDeposits: 1000, pnlGbp: 0, dayChangeGbp: 0 },
      { t: "2026-06-16T22:00:00Z", valueGbp: 1001, netDeposits: 1000 },
      { t: "2026-06-17T21:00:00Z", value: 1100, netDeposits: 1500 },
    ],
  });
  assert.deepEqual(points, [
    { t: "2026-06-16", v: 1001, d: 1000 },
    { t: "2026-06-17", v: 1100, d: 1500 },
  ]);
  const live = withLiveClose(points, "2026-06-17", 1110, 1500);
  assert.equal(live[1].v, 1110);
  assert.equal(live[0].v, 1001);
  const extended = withLiveClose(points, "2026-06-18", 1120, 1500);
  assert.equal(extended.at(-1).t, "2026-06-18");
  assert.equal(extended.at(-1).v, 1120);
  assert.equal(extended.at(-1).d, 1500);
});

test("3M and All slice the recorded history", () => {
  const daily = [
    { t: "2026-06-16", v: 1, d: 1 },
    { t: "2026-09-01", v: 2, d: 2 },
    { t: "2026-12-01", v: 3, d: 3 },
  ];
  assert.deepEqual(
    selectSeries(daily, [], "All", "2026-12-12").map((point) => point.t),
    ["2026-06-16", "2026-09-01", "2026-12-01"],
  );
  assert.deepEqual(selectSeries(daily, [], "3M", "2026-12-12").map((point) => point.t), ["2026-12-01"]);
  assert.equal(selectSeries(daily, [], "All", "2026-12-12")[0].d, 1);
});

test("chart ticks land on hours, Mondays, and month starts", () => {
  const min = Date.parse("2026-12-11T14:35:00Z");
  const max = Date.parse("2026-12-11T21:05:00Z");
  const hours = axisBoundaries(min, max, "1D", 8);
  assert.equal(hours[0], Date.parse("2026-12-11T15:00:00Z"));
  assert.ok(hours.at(-1) <= max);
  for (const ms of hours) {
    assert.equal(new Date(ms).getUTCMinutes(), 0);
    assert.equal(new Date(ms).getUTCSeconds(), 0);
    assert.ok(ms >= min && ms <= max);
  }
  const weeks = axisBoundaries(Date.UTC(2026, 10, 12), Date.UTC(2026, 11, 12), "1M", 8);
  assert.ok(weeks.length >= 3);
  for (const ms of weeks) assert.equal(new Date(ms).getUTCDay(), 1);
  const months = axisBoundaries(Date.UTC(2026, 5, 16), Date.UTC(2026, 11, 12), "All", 8);
  assert.equal(new Date(months[0]).toISOString().slice(0, 10), "2026-07-01");
  for (const ms of months) assert.equal(new Date(ms).getUTCDate(), 1);
});

test("a chart dot uses the value interpolated at the tick", () => {
  const value = interpolateValue(
    [
      { t: "2026-12-11T14:00:00Z", v: 100 },
      { t: "2026-12-11T16:00:00Z", v: 300 },
    ],
    Date.parse("2026-12-11T15:00:00Z"),
  );
  assert.equal(value, 200);
  assert.equal(formatCompactGbp(18504), "£18.5k");
  assert.equal(formatCompactGbp(1037.6), "£1k");
  assert.ok(Math.abs(fxChangePct({ gbpUsd: 1.1, previousClose: 1 }) - 0.1) < 1e-12);
  assert.equal(fxChangePct({ changePct: -0.02, gbpUsd: 1, previousClose: 2 }), -0.02);
});

test("a closed session is not presented as today", () => {
  const holdings = [{ symbol: "SPCX", name: "SpaceX", shares: 10, costBasisGbp: 1000 }];
  const friday = { priceUsd: 144.86, previousCloseUsd: 139.22, sessionDate: "2026-12-11" };
  const fx = { gbpUsd: 1.29, previousClose: 1.3, sessionDate: "2026-12-11" };
  const saturday = summarise(holdings, { SPCX: friday }, fx, new Date("2026-12-12T15:00:00Z"));
  assert.equal(saturday.tradedToday, false);
  assert.equal(saturday.dayChangeGbp, 0);
  assert.equal(saturday.lines[0].priceChangePct, 0);
  assert.equal(saturday.lines[0].dayChangeGbp, 0);
  assert.equal(formatSessionDay("2026-12-11"), "Fri 11 Dec");

  const preopen = summarise(holdings, { SPCX: friday }, fx, new Date("2026-12-14T13:30:00Z"));
  assert.equal(preopen.tradedToday, false);
  assert.equal(preopen.dayChangeGbp, 0);
  assert.equal(preopen.sessionDate, "2026-12-11");

  const live = { priceUsd: 150, previousCloseUsd: 144.86, sessionDate: "2026-12-14" };
  const open = summarise(holdings, { SPCX: live }, fx, new Date("2026-12-14T15:00:00Z"));
  assert.equal(open.tradedToday, true);
  assert.ok(Math.abs(open.lines[0].priceChangePct - (150 - 144.86) / 144.86) < 1e-12);
  assert.notEqual(open.dayChangeGbp, 0);

  assert.equal(countsAsToday({ sessionDate: "2026-12-12" }, "GBPUSD=X", new Date("2026-12-12T12:00:00Z")), false);
  assert.equal(countsAsToday({ sessionDate: "2026-12-14" }, "GBPUSD=X", new Date("2026-12-14T13:30:00Z")), true);
  assert.equal(countsAsToday({ sessionDate: "2026-12-14" }, "VUAG.L", new Date("2026-12-14T13:30:00Z")), true);
  assert.equal(fxShownChange({ gbpUsd: 1.2, previousClose: 1, sessionDate: "2026-12-11" }, new Date("2026-12-13T12:00:00Z")), 0);
});

test("London dates and gain/loss formatting", () => {
  assert.equal(londonDate(new Date("2026-12-11T23:30:00Z")), "2026-12-11");
  assert.equal(londonDate(new Date("2026-07-11T23:30:00Z")), "2026-07-12");
  assert.match(formatSignedGbp(80), /^\+£80\.00$/);
  assert.match(formatSignedGbp(-12.5), /^−£12\.50$/);
  assert.equal(formatSignedGbp(0), "£0.00");
  assert.equal(formatPct(0.1), "+10.00%");
  assert.equal(formatPct(-0.1), "−10.00%");
  assert.equal(formatPct(0.004), "+0.40%");
  assert.equal(formatPct(0.00004), "0.00%");
  assert.equal(formatPct(null), "—");
  assert.equal(tone(1), "up");
  assert.equal(tone(-1), "down");
  assert.equal(tone(0), "flat");
  assert.equal(tone(0.004), "flat");
  assert.equal(tone(-0.004), "flat");
  assert.equal(tone(0.004, "pct"), "up");
  assert.equal(tone(-0.002, "pct"), "down");
  assert.equal(tone(0.00004, "pct"), "flat");
  assert.equal(tone(-0.00004, "pct"), "flat");
});
