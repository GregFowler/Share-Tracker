import assert from "node:assert/strict";
import test from "node:test";

import {
  addDays,
  buildPortfolioDaily,
  formatPct,
  formatSignedGbp,
  londonDate,
  selectSeries,
  localDataUrl,
  remoteDataUrl,
  summarise,
  tone,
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

test("London dates and gain/loss formatting", () => {
  assert.equal(londonDate(new Date("2026-12-11T23:30:00Z")), "2026-12-11");
  assert.equal(londonDate(new Date("2026-07-11T23:30:00Z")), "2026-07-12");
  assert.match(formatSignedGbp(80), /^\+£80\.00$/);
  assert.match(formatSignedGbp(-12.5), /^−£12\.50$/);
  assert.equal(formatSignedGbp(0), "£0.00");
  assert.equal(formatPct(0.1), "+10.00%");
  assert.equal(formatPct(-0.1), "−10.00%");
  assert.equal(formatPct(null), "—");
  assert.equal(tone(1), "up");
  assert.equal(tone(-1), "down");
  assert.equal(tone(0), "flat");
});
