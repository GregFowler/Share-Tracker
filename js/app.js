import {
  buildPortfolioDaily,
  buildPortfolioIntraday,
  formatGbp,
  formatLondon,
  formatPct,
  formatShares,
  formatSignedGbp,
  formatUsd,
  historySeries,
  londonDate,
  netDepositsOf,
  withLiveClose,
  priceSeries,
  profitVersusDeposits,
  selectSeries,
  localDataUrl,
  remoteDataUrl,
  summarise,
  tone,
  withPriorClose,
} from "./portfolio.js";

const UP = "#3ddc97";
const DOWN = "#ff6b7d";
const FLAT = "#93a0b0";
const DEPOSIT = "#e4c56d";
const REFRESH_MS = 60_000;

const state = {
  range: "All",
  expanded: null,
  model: null,
  stale: false,
};

const charts = new Map();

function setTone(element, value) {
  element.classList.remove("up", "down", "flat");
  element.classList.add(tone(value));
}

function axisLabel(stamp, range) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(stamp)) {
    const [year, month, day] = stamp.split("-").map(Number);
    const options = { day: "numeric", month: "short", timeZone: "UTC" };
    if (range === "6M" || range === "1Y") options.year = "2-digit";
    return new Intl.DateTimeFormat("en-GB", options).format(new Date(Date.UTC(year, month - 1, day)));
  }
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/London",
  }).format(new Date(stamp));
}

function strokeFor(points) {
  if (points.length < 2) return FLAT;
  const first = points[0].v;
  const last = points[points.length - 1].v;
  if (Math.abs(last - first) < 1e-9) return FLAT;
  return last > first ? UP : DOWN;
}

function colorFor(points) {
  if (!points.length) return FLAT;
  const last = points[points.length - 1];
  if (Number.isFinite(last.d)) {
    const gap = last.v - last.d;
    if (Math.abs(gap) < 0.005) return FLAT;
    return gap > 0 ? UP : DOWN;
  }
  return strokeFor(points);
}

function fillFor(color) {
  const rgb = color === UP ? "61, 220, 151" : color === DOWN ? "255, 107, 125" : "147, 160, 176";
  return (context) => {
    const { chart } = context;
    const area = chart.chartArea;
    if (!area) return "transparent";
    const gradient = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    gradient.addColorStop(0, `rgba(${rgb}, 0.28)`);
    gradient.addColorStop(1, `rgba(${rgb}, 0)`);
    return gradient;
  };
}

function chartOptions(gbp, spark) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    events: spark ? [] : ["mousemove", "mouseout", "click", "touchstart", "touchend"],
    plugins: {
      legend: { display: false },
      tooltip: spark
        ? { enabled: false }
        : {
            mode: "index",
            intersect: false,
            displayColors: false,
            backgroundColor: "#1c212b",
            titleColor: "#e8edf2",
            bodyColor: "#e8edf2",
            borderColor: "rgba(255,255,255,0.08)",
            borderWidth: 1,
            padding: 10,
            callbacks: {
              label: (item) => {
                const amount = gbp ? formatGbp(item.parsed.y) : formatUsd(item.parsed.y);
                return item.dataset.label ? `${item.dataset.label} ${amount}` : amount;
              },
            },
          },
    },
    scales: spark
      ? { x: { display: false }, y: { display: false } }
      : {
          x: {
            ticks: { color: "#93a0b0", maxTicksLimit: 6, maxRotation: 0, autoSkip: true },
            grid: { display: false },
            border: { display: false },
          },
          y: {
            afterDataLimits(scale) {
              const values = scale.chart.data.datasets.flatMap((dataset) => dataset.data);
              let lowest = Infinity;
              for (const value of values) {
                if (Number.isFinite(value)) lowest = Math.min(lowest, value);
              }
              if (lowest >= 0 && scale.min < 0) scale.min = 0;
              const span = scale.max - scale.min;
              if (span > 0) scale.max += span * 0.04;
            },
            ticks: {
              color: "#93a0b0",
              maxTicksLimit: 5,
              callback: (value) =>
                gbp
                  ? new Intl.NumberFormat("en-GB", {
                      style: "currency",
                      currency: "GBP",
                      maximumFractionDigits: 0,
                    }).format(value)
                  : formatUsd(value),
            },
            grid: { color: "rgba(255,255,255,0.06)" },
            border: { display: false },
          },
        },
    layout: {
      padding: spark ? 3 : { top: 8, right: 8, bottom: 0, left: 0 },
    },
    elements: {
      point: { radius: 0, hitRadius: spark ? 0 : 10 },
      line: { borderWidth: spark ? 1.6 : 2, tension: 0, cubicInterpolationMode: "monotone" },
    },
  };
}

function chartDatasets(points, color, withDeposits) {
  const datasets = [
    {
      label: "Value",
      data: points.map((point) => point.v),
      borderColor: color,
      backgroundColor: fillFor(color),
      fill: true,
      pointRadius: points.length < 2 ? 3 : 0,
      order: 2,
    },
  ];
  if (withDeposits) {
    datasets.push({
      label: "Deposited",
      data: points.map((point) => point.d),
      borderColor: DEPOSIT,
      backgroundColor: "transparent",
      borderDash: [5, 4],
      borderWidth: 1.75,
      fill: false,
      pointRadius: 0,
      stepped: true,
      spanGaps: true,
      order: 1,
    });
  }
  return datasets;
}

function upsertChart(key, canvas, points, { gbp, spark, range }) {
  const ChartLib = globalThis.Chart;
  if (!ChartLib || !canvas) return;
  const withDeposits = !spark && points.some((point) => Number.isFinite(point.d));
  const color = withDeposits ? colorFor(points) : strokeFor(points);
  const labels = points.map((point) => axisLabel(point.t, range));
  const datasets = chartDatasets(points, color, withDeposits);
  const existing = charts.get(key);
  if (existing) {
    existing.data.labels = labels;
    existing.data.datasets = datasets;
    existing.update("none");
    return;
  }
  const chart = new ChartLib(canvas, {
    type: "line",
    data: { labels, datasets },
    options: chartOptions(gbp, spark),
  });
  charts.set(key, chart);
}

function destroyChart(key) {
  const chart = charts.get(key);
  if (chart) {
    chart.destroy();
    charts.delete(key);
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function cardTemplate(line) {
  const symbol = escapeHtml(line.symbol);
  const name = escapeHtml(line.name);
  const spark = line.cash
    ? `<div class="spark spark-empty" aria-hidden="true"><span>Cash</span></div>`
    : `<div class="spark" aria-hidden="true"><canvas></canvas></div>`;
  return `<article class="card" data-symbol="${symbol}">
    <button type="button" class="tile" data-symbol="${symbol}" aria-label="Open details for ${symbol}, ${name}">
      <div class="tile-copy">
        <div class="tile-id">
          <h3>${symbol}</h3>
          <p class="name">${name}</p>
        </div>
        <p class="card-value" data-field="value"></p>
        <div class="tile-meta">
          <p class="tile-price" data-field="price"></p>
          <div class="tile-day" data-field="day"></div>
        </div>
      </div>
      ${spark}
    </button>
  </article>`;
}

function fillMeasure(element, amount, fraction) {
  element.replaceChildren();
  const primary = document.createElement("div");
  primary.textContent = formatSignedGbp(amount);
  setTone(primary, amount);
  const secondary = document.createElement("div");
  secondary.className = "pct";
  secondary.textContent = formatPct(fraction);
  setTone(secondary, fraction);
  element.append(primary, secondary);
}

function fillCard(card, line) {
  card.querySelector("[data-field=value]").textContent = formatGbp(line.valueGbp);
  const price = card.querySelector("[data-field=price]");
  price.replaceChildren();
  if (line.cash) {
    price.textContent = "GBP";
  } else {
    const amount = document.createElement("div");
    amount.textContent = formatUsd(line.priceUsd);
    const move = document.createElement("div");
    move.className = "pct";
    move.textContent = formatPct(line.priceChangePct);
    setTone(move, line.priceChangePct);
    price.append(amount, move);
  }
  fillMeasure(card.querySelector("[data-field=day]"), line.dayChangeGbp, line.dayChangePct);
}

function syncCards(summary) {
  const root = document.querySelector("#cards");
  const wanted = new Set(summary.lines.map((line) => line.symbol));
  for (const child of [...root.children]) {
    if (!wanted.has(child.dataset.symbol)) {
      destroyChart(`spark:${child.dataset.symbol}`);
      child.remove();
    }
  }
  for (const line of summary.lines) {
    let card = root.querySelector(`[data-symbol="${CSS.escape(line.symbol)}"]`);
    if (!card) {
      const holder = document.createElement("div");
      holder.innerHTML = cardTemplate(line);
      card = holder.firstElementChild;
      root.append(card);
    }
    fillCard(card, line);
  }
}

function seriesBundle() {
  const { holdings, prices, history, netDepositsGbp } = state.model;
  const quotes = prices.symbols || {};
  const fx = prices.fx || {};
  const summary = summarise(holdings, quotes, fx);
  const recorded = historySeries(history);
  const intraday = buildPortfolioIntraday(holdings, quotes, fx);
  const today = londonDate();
  let series;
  if (state.range === "1D") {
    if (intraday.length) {
      series = withPriorClose(intraday, summary.previousValueGbp);
    } else {
      series = recorded.slice(-2);
    }
    series = series.map((point) => ({ ...point, d: point.d ?? netDepositsGbp }));
  } else {
    series = selectSeries(recorded, [], state.range, today);
    if (!series.length) {
      series = selectSeries(buildPortfolioDaily(holdings, quotes, fx), [], state.range, today);
    }
    series = withLiveClose(series, today, summary.valueGbp, netDepositsGbp);
  }
  return { summary, quotes, today, series, netDepositsGbp };
}

function paintHeader(summary, updatedAt, staleNote, netDepositsGbp) {
  const profit = profitVersusDeposits(summary.valueGbp, netDepositsGbp);
  const pnlGbp = profit.pnlGbp == null ? summary.pnlGbp : profit.pnlGbp;
  const pnlPct = profit.pnlGbp == null ? summary.pnlPct : profit.pnlPct;
  document.querySelector("#total").textContent = formatGbp(summary.valueGbp);
  document.querySelector("#day").textContent = formatSignedGbp(summary.dayChangeGbp);
  document.querySelector("#day-pct").textContent = formatPct(summary.dayChangePct);
  document.querySelector("#pnl").textContent = formatSignedGbp(pnlGbp);
  document.querySelector("#pnl-pct").textContent = formatPct(pnlPct);
  document.querySelector("#cost").textContent = Number.isFinite(netDepositsGbp)
    ? `Deposited ${formatGbp(netDepositsGbp)}`
    : `Cost ${formatGbp(summary.costBasisGbp)}`;
  setTone(document.querySelector("#day"), summary.dayChangeGbp);
  setTone(document.querySelector("#day-pct"), summary.dayChangePct);
  setTone(document.querySelector("#pnl"), pnlGbp);
  setTone(document.querySelector("#pnl-pct"), pnlPct);

  const updated = document.querySelector("#updated");
  const when = formatLondon(updatedAt);
  const delay = "Prices can run about 15 minutes late.";
  updated.classList.toggle("warn", Boolean(staleNote));
  document.querySelector("#updated-time").textContent = when;
  if (!summary.complete) {
    document.querySelector("#updated-note").textContent = `Some holdings have no price yet. ${delay}`;
  } else if (staleNote) {
    document.querySelector("#updated-note").textContent = `Couldn't refresh, still showing the last prices. ${delay}`;
  } else {
    document.querySelector("#updated-note").textContent = delay;
  }
}

function paintRangeMove(series) {
  const element = document.querySelector("#range-move");
  if (series.length < 2) {
    element.textContent = "";
    element.className = "range-move flat";
    return;
  }
  const first = series[0];
  const last = series[series.length - 1];
  const hasDeposits = Number.isFinite(first.d) && Number.isFinite(last.d);
  const change = hasDeposits ? last.v - last.d - (first.v - first.d) : last.v - first.v;
  const depositsMoved = hasDeposits && Math.abs(last.d - first.d) >= 0.01;
  // When cash was paid in during the span, measure the change against that cash.
  // Otherwise it is a move against the portfolio value at the start of the span.
  const base = depositsMoved ? Math.max(first.d, last.d) : first.v;
  const pct = base ? change / base : null;
  element.textContent = `${formatSignedGbp(change)} · ${formatPct(pct)}`;
  setTone(element, change);
  element.classList.add("range-move");
}

function paintCharts(bundle) {
  const { series, quotes, today, summary } = bundle;
  const empty = document.querySelector("#main-empty");
  const canvas = document.querySelector("#main-chart");
  empty.hidden = series.length > 0;
  canvas.hidden = series.length === 0;
  const swatch = document.querySelector(".swatch-value");
  if (series.length) {
    const color = series.some((point) => Number.isFinite(point.d)) ? colorFor(series) : strokeFor(series);
    if (swatch) swatch.style.background = color;
    upsertChart("main", canvas, series, { gbp: true, spark: false, range: state.range });
  }

  for (const line of summary.lines) {
    if (line.cash) continue;
    const card = document.querySelector(`#cards [data-symbol="${CSS.escape(line.symbol)}"]`);
    const spark = card?.querySelector("canvas");
    const points = priceSeries(quotes[line.symbol], state.range, today);
    if (spark) upsertChart(`spark:${line.symbol}`, spark, points, { gbp: false, spark: true, range: state.range });
  }

  if (state.expanded && document.querySelector("#expand").open) paintExpand(bundle);
}

function addFact(facts, label, value, toneValue) {
  const wrap = document.createElement("div");
  const term = document.createElement("dt");
  term.textContent = label;
  const detail = document.createElement("dd");
  detail.textContent = value;
  if (toneValue != null) setTone(detail, toneValue);
  wrap.append(term, detail);
  facts.append(wrap);
}

function paintExpand(bundle = seriesBundle()) {
  const line = bundle.summary.lines.find((item) => item.symbol === state.expanded);
  if (!line) return;
  document.querySelector("#expand-title").textContent = `${line.symbol} · ${line.name}`;
  const facts = document.querySelector("#expand-facts");
  facts.replaceChildren();
  addFact(
    facts,
    line.cash ? "Balance" : "Shares",
    line.cash ? formatGbp(line.valueGbp) : formatShares(line.shares),
  );
  addFact(
    facts,
    "Price",
    line.cash ? "GBP" : `${formatUsd(line.priceUsd)} · ${formatPct(line.priceChangePct)}`,
    line.cash ? null : line.priceChangePct,
  );
  addFact(facts, "Value", formatGbp(line.valueGbp));
  addFact(
    facts,
    "Today",
    `${formatSignedGbp(line.dayChangeGbp)} · ${formatPct(line.dayChangePct)}`,
    line.dayChangeGbp,
  );
  addFact(
    facts,
    "vs cost",
    `${formatSignedGbp(line.pnlGbp)} · ${formatPct(line.pnlPct)}`,
    line.pnlGbp,
  );

  const chartBox = document.querySelector("#expand-chart-box");
  chartBox.hidden = Boolean(line.cash);
  if (line.cash) {
    destroyChart("expand");
    return;
  }
  const points = priceSeries(bundle.quotes[line.symbol], state.range, bundle.today);
  upsertChart("expand", document.querySelector("#expand-chart"), points, {
    gbp: false,
    spark: false,
    range: state.range,
  });
}

function paint() {
  if (!state.model) return;
  const bundle = seriesBundle();
  const staleNote = state.stale;
  document.querySelector("#account").textContent = state.model.account || "my portfolio";
  paintHeader(bundle.summary, state.model.prices.updatedAt, staleNote, bundle.netDepositsGbp);
  paintRangeMove(bundle.series);
  syncCards(bundle.summary);
  paintCharts(bundle);
}

async function loadJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
}

async function loadLiveData(name) {
  const stamp = Date.now();
  try {
    return await loadJson(remoteDataUrl(name, stamp));
  } catch (error) {
    console.warn(`Raw ${name} failed, using the site copy.`, error);
    return loadJson(localDataUrl(name, stamp));
  }
}

let loading = false;

async function load() {
  if (loading) return;
  loading = true;
  try {
    const [book, prices, history] = await Promise.all([
      loadJson(`holdings.json?t=${Date.now()}`),
      loadLiveData("prices.json"),
      loadLiveData("history/value.json").catch((error) => {
        console.warn("Recorded history is unavailable.", error);
        return null;
      }),
    ]);
    if (!prices?.fx?.gbpUsd || !prices.symbols) throw new Error("Price file is missing data");
    state.model = {
      account: book.account,
      holdings: book.holdings || [],
      netDepositsGbp: netDepositsOf(book, history),
      prices,
      history,
    };
    state.stale = false;
    paint();
  } catch (error) {
    const updated = document.querySelector("#updated");
    if (state.model) {
      state.stale = true;
      paint();
    } else {
      updated.classList.add("warn");
      document.querySelector("#updated-time").textContent = "Couldn't load prices.";
      document.querySelector("#updated-note").textContent = "Check the connection and reload.";
    }
    console.error(error);
  } finally {
    loading = false;
  }
}

function main() {
  if (globalThis.Chart) {
    globalThis.Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    globalThis.Chart.defaults.color = "#93a0b0";
  }

  document.querySelector(".ranges").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-range]");
    if (!button) return;
    state.range = button.dataset.range;
    for (const item of document.querySelectorAll(".ranges button")) {
      item.setAttribute("aria-pressed", String(item === button));
    }
    paint();
  });

  document.querySelector("#cards").addEventListener("click", (event) => {
    const button = event.target.closest(".tile");
    if (!button) return;
    state.expanded = button.dataset.symbol;
    const dialog = document.querySelector("#expand");
    dialog.showModal();
    requestAnimationFrame(() => {
      paintExpand();
      charts.get("expand")?.resize();
    });
  });

  const dialog = document.querySelector("#expand");
  document.querySelector("#expand-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    state.expanded = null;
    destroyChart("expand");
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") load();
  });

  load();
  setInterval(load, REFRESH_MS);
}

main();
