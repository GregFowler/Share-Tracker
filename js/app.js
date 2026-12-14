import {
  axisBoundaries,
  buildPortfolioDaily,
  buildPortfolioIntraday,
  formatCompactGbp,
  formatGbp,
  formatLondon,
  formatPct,
  formatShares,
  formatSignedGbp,
  formatUsd,
  fxShownChange,
  historySeries,
  interpolateValue,
  londonDate,
  netDepositsOf,
  withLiveClose,
  pointTime,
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

function setTone(element, value, kind = "money") {
  element.classList.remove("up", "down", "flat");
  element.classList.add(tone(value, kind));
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

function formatTooltipWhen(ms, range) {
  if (!Number.isFinite(ms)) return "";
  if (range === "1D") {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/London",
    }).format(new Date(ms));
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
}

function formatBoundary(ms, range) {
  if (!Number.isFinite(ms)) return "";
  if (range === "1D") {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Europe/London",
    }).format(new Date(ms));
  }
  if (range === "1M") {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(ms));
  }
  return new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(new Date(ms));
}

function chartRange(chart) {
  return chart?.options?.plugins?.valueMarkers?.range || "All";
}

function yValues(dataset) {
  return (dataset?.data || []).map((point) => (point && typeof point === "object" ? point.y : point));
}

const valueMarkers = {
  id: "valueMarkers",
  afterDatasetsDraw(chart) {
    const options = chart.options.plugins?.valueMarkers;
    if (!options?.enabled) return;
    const dataset = chart.data.datasets[0];
    const points = (dataset?.data || [])
      .map((point) => ({ x: point.x, y: point.y }))
      .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    if (!points.length) return;
    const xScale = chart.scales.x;
    const yScale = chart.scales.y;
    const area = chart.chartArea;
    if (!xScale || !yScale || !area) return;
    const range = chartRange(chart);
    const color = typeof dataset.borderColor === "string" ? dataset.borderColor : UP;
    const { ctx } = chart;
    const fontSize = chart.width < 480 ? 11 : 12;
    ctx.save();
    ctx.font = `650 ${fontSize}px ${chart.options.font?.family || "sans-serif"}`;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    const markers = [];
    for (const tick of xScale.ticks || []) {
      const value = interpolateValue(points, tick.value);
      if (!Number.isFinite(value)) continue;
      markers.push({
        x: xScale.getPixelForValue(tick.value),
        y: yScale.getPixelForValue(value),
        text: formatCompactGbp(value),
        latest: false,
      });
    }
    const latest = points[points.length - 1];
    markers.push({
      x: xScale.getPixelForValue(latest.x),
      y: yScale.getPixelForValue(latest.y),
      text: chart.width < 640 ? formatCompactGbp(latest.y) : formatGbp(latest.y),
      latest: true,
    });

    for (const marker of markers) {
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, marker.latest ? 4 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#0c0e12";
      ctx.stroke();
    }
    const placed = [];
    const ordered = [...markers.filter((marker) => marker.latest), ...markers.filter((marker) => !marker.latest)];
    for (const marker of ordered) {
      const width = ctx.measureText(marker.text).width;
      const height = fontSize + 4;
      let left = marker.x - width / 2;
      let top = marker.y - height - 8;
      if (top < area.top) top = marker.y + 10;
      if (left < area.left) left = area.left;
      if (left + width > area.right) left = Math.max(area.left, area.right - width);
      const box = { left: left - 4, top: top - 1, right: left + width + 4, bottom: top + height + 1 };
      const hit = placed.some((item) => item.left < box.right && item.right > box.left && item.top < box.bottom && item.bottom > box.top);
      if (hit) continue;
      placed.push(box);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(12, 14, 18, 0.9)";
      ctx.strokeText(marker.text, left, top + height / 2);
      ctx.fillStyle = "#e8edf2";
      ctx.fillText(marker.text, left, top + height / 2);
    }
    ctx.restore();
  },
};

function chartOptions(gbp, spark, time, range) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    clip: spark ? true : false,
    events: spark ? [] : ["mousemove", "mouseout", "click", "touchstart", "touchend"],
    plugins: {
      legend: { display: false },
      valueMarkers: { enabled: Boolean(time), range },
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
              title: (items) => formatTooltipWhen(items[0]?.parsed?.x, chartRange(items[0]?.chart)),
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
            type: time ? "linear" : "category",
            afterBuildTicks(scale) {
              if (!time) return;
              const xs = [];
              for (const point of scale.chart.data.datasets[0]?.data || []) {
                if (point && Number.isFinite(point.x)) xs.push(point.x);
              }
              if (!xs.length) {
                scale.ticks = [];
                return;
              }
              const width = scale.chart.chartArea?.width || scale.width || 600;
              const maxTicks = width < 420 ? 4 : width < 760 ? 6 : 8;
              const marks = axisBoundaries(Math.min(...xs), Math.max(...xs), chartRange(scale.chart), maxTicks);
              scale.ticks = marks.map((value) => ({ value }));
            },
            ticks: time
              ? {
                  color: "#93a0b0",
                  maxTicksLimit: 12,
                  maxRotation: 0,
                  autoSkip: false,
                  callback(value) {
                    return formatBoundary(value, chartRange(this.chart));
                  },
                }
              : { color: "#93a0b0", maxTicksLimit: 6, maxRotation: 0, autoSkip: true },
            grid: { display: false },
            border: { display: false },
          },
          y: {
            afterDataLimits(scale) {
              let lowest = Infinity;
              for (const dataset of scale.chart.data.datasets) {
                for (const value of yValues(dataset)) {
                  if (Number.isFinite(value)) lowest = Math.min(lowest, value);
                }
              }
              if (lowest >= 0 && scale.min < 0) scale.min = 0;
              const span = scale.max - scale.min;
              if (span > 0) {
                const pad = span > 8000 ? Math.min(span * 0.025, 400) : Math.max(span * 0.06, 200);
                scale.max += pad;
              }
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
      padding: spark ? 3 : { top: 22, right: 12, bottom: 0, left: 4 },
    },
    elements: {
      point: { radius: 0, hitRadius: spark ? 0 : 10 },
      line: { borderWidth: spark ? 1.6 : 2, tension: 0, cubicInterpolationMode: "monotone" },
    },
  };
}

function timedPoint(point, field) {
  const y = point[field];
  return { x: pointTime(point.t), y: Number.isFinite(y) ? y : null };
}

function chartDatasets(points, color, withDeposits, time) {
  const datasets = [
    {
      label: "Value",
      data: time ? points.map((point) => timedPoint(point, "v")) : points.map((point) => point.v),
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
      data: time ? points.map((point) => timedPoint(point, "d")) : points.map((point) => point.d),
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

function ensurePlugins() {
  const ChartLib = globalThis.Chart;
  if (!ChartLib) return;
  if (ChartLib.registry?.plugins?.get?.("valueMarkers")) return;
  ChartLib.register(valueMarkers);
}

function upsertChart(key, canvas, points, { gbp, spark, range, time }) {
  const ChartLib = globalThis.Chart;
  ensurePlugins();
  if (!ChartLib || !canvas) return;
  const withDeposits = !spark && points.some((point) => Number.isFinite(point.d));
  const color = withDeposits ? colorFor(points) : strokeFor(points);
  const labels = time ? [] : points.map((point) => axisLabel(point.t, range));
  const datasets = chartDatasets(points, color, withDeposits, time);
  const existing = charts.get(key);
  if (existing) {
    existing.data.labels = labels;
    existing.data.datasets = datasets;
    if (time && existing.options.plugins?.valueMarkers) existing.options.plugins.valueMarkers.range = range;
    existing.update("none");
    return;
  }
  const chart = new ChartLib(canvas, {
    type: "line",
    data: { labels, datasets },
    options: chartOptions(gbp, spark, time, range),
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
    ? `<div class="fx-panel">
        <p class="fx-rate" data-field="fx-rate">—</p>
        <p class="fx-change flat" data-field="fx-change"></p>
        <div class="spark fx-spark" aria-hidden="true"><canvas></canvas></div>
      </div>`
    : `<div class="spark" aria-hidden="true"><canvas></canvas></div>`;
  const quote = line.cash
    ? ""
    : `<div class="quote-stack" data-field="quote"></div>`;
  return `<article class="card" data-symbol="${symbol}">
    <button type="button" class="tile" data-symbol="${symbol}" aria-label="Open details for ${symbol}, ${name}">
      <div class="tile-copy">
        <div class="tile-id">
          <div class="tile-heading">
            <h3>${symbol}</h3>
            ${quote}
          </div>
          <p class="name">${name}</p>
        </div>
        <p class="card-value" data-field="value"></p>
        <div class="tile-meta">
          <div class="tile-day" data-field="day"></div>
        </div>
      </div>
      ${spark}
    </button>
  </article>`;
}

function labeledFigure(label, text, toneValue, kind = "money") {
  const wrap = document.createElement("span");
  wrap.className = "fig";
  const kicker = document.createElement("span");
  kicker.className = "fig-label";
  kicker.textContent = label;
  const amount = document.createElement("span");
  amount.className = kind === "pct" ? "fig-value fig-pct" : "fig-value";
  amount.textContent = text;
  if (toneValue != null) setTone(amount, toneValue, kind);
  wrap.append(kicker, amount);
  return wrap;
}

function bracketPct(fraction) {
  const span = document.createElement("span");
  span.className = "fig-pct";
  span.textContent = `(${formatPct(fraction)})`;
  setTone(span, fraction, "pct");
  return span;
}

function fillQuote(element, line) {
  element.replaceChildren();
  const known = Number.isFinite(line.priceUsd);
  const change = known ? line.priceChangePct : null;
  const direction = known ? tone(change, "pct") : "flat";
  const price = document.createElement("p");
  price.className = "quote-price";
  if (direction === "up" || direction === "down") {
    const mark = document.createElement("span");
    mark.className = "quote-arrow";
    mark.textContent = direction === "up" ? "▲" : "▼";
    mark.setAttribute("aria-hidden", "true");
    price.append(mark);
  }
  const amount = document.createElement("span");
  amount.textContent = formatUsd(line.priceUsd);
  price.append(amount);
  setTone(price, change, "pct");

  const pct = document.createElement("p");
  pct.className = "quote-pct";
  pct.textContent = known ? formatPct(change) : "";
  setTone(pct, change, "pct");
  element.append(price, pct);
}

function fillCard(card, line, fx) {
  const value = card.querySelector("[data-field=value]");
  const day = card.querySelector("[data-field=day]");
  value.replaceChildren(labeledFigure("Value", formatGbp(line.valueGbp)));
  if (!line.cash) value.append(bracketPct(line.priceChangePct));
  if (line.cash) {
    day.replaceChildren();
    const rate = card.querySelector("[data-field=fx-rate]");
    const change = card.querySelector("[data-field=fx-change]");
    const gbpUsd = Number(fx?.gbpUsd);
    if (rate) rate.textContent = Number.isFinite(gbpUsd) ? `£1 = $${gbpUsd.toFixed(4)}` : "—";
    if (change) {
      const pct = fxShownChange(fx);
      change.textContent = formatPct(pct);
      setTone(change, pct, "pct");
    }
    return;
  }
  const quote = card.querySelector("[data-field=quote]");
  if (quote) fillQuote(quote, line);
  day.replaceChildren(
    labeledFigure("Today", formatSignedGbp(line.dayChangeGbp), line.dayChangeGbp),
    labeledFigure("Today %", formatPct(line.dayChangePct), line.dayChangePct, "pct"),
  );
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
    fillCard(card, line, state.model?.prices?.fx);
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
      series = summary.tradedToday ? withPriorClose(intraday, summary.previousValueGbp) : intraday.slice();
    } else {
      series = recorded.slice(-2);
    }
    series = series.map((point) => ({ ...point, d: point.d ?? netDepositsGbp }));
  } else {
    series = selectSeries(recorded, [], state.range, today);
    if (!series.length) {
      series = selectSeries(buildPortfolioDaily(holdings, quotes, fx), [], state.range, today);
    }
    if (summary.tradedToday) series = withLiveClose(series, today, summary.valueGbp, netDepositsGbp);
  }
  return { summary, quotes, fx, today, series, netDepositsGbp };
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
  setTone(document.querySelector("#day-pct"), summary.dayChangePct, "pct");
  setTone(document.querySelector("#pnl"), pnlGbp);
  setTone(document.querySelector("#pnl-pct"), pnlPct, "pct");
  const sessionNote = document.querySelector("#session-note");
  if (sessionNote) {
    sessionNote.textContent =
      summary.tradedToday === false && summary.sessionLabel
        ? `Market closed · last close ${summary.sessionLabel}`
        : "";
  }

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
  element.replaceChildren();
  const money = document.createElement("span");
  money.className = "range-money";
  money.textContent = formatSignedGbp(change);
  setTone(money, change);
  const move = document.createElement("span");
  move.className = "range-pct";
  move.textContent = formatPct(pct);
  setTone(move, pct, "pct");
  const separator = document.createElement("span");
  separator.className = "range-sep";
  separator.textContent = " · ";
  element.append(money, separator, move);
  element.className = "range-move";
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
    upsertChart("main", canvas, series, { gbp: true, spark: false, range: state.range, time: true });
  }

  for (const line of summary.lines) {
    const card = document.querySelector(`#cards [data-symbol="${CSS.escape(line.symbol)}"]`);
    const spark = card?.querySelector("canvas");
    if (!spark) continue;
    const points = line.cash
      ? priceSeries(bundle.fx, state.range, today)
      : priceSeries(quotes[line.symbol], state.range, today);
    upsertChart(`spark:${line.symbol}`, spark, points, { gbp: false, spark: true, range: state.range, time: false });
  }

  if (state.expanded && document.querySelector("#expand").open) paintExpand(bundle);
}

function colored(text, value, kind = "money") {
  const span = document.createElement("span");
  span.textContent = text;
  if (value != null) setTone(span, value, kind);
  return span;
}

function addFact(facts, label, value, toneValue, kind = "money") {
  const wrap = document.createElement("div");
  const term = document.createElement("dt");
  term.textContent = label;
  const detail = document.createElement("dd");
  if (Array.isArray(value)) {
    value.forEach((node, index) => {
      if (index) detail.append(document.createTextNode(" · "));
      detail.append(node);
    });
  } else {
    detail.textContent = value;
    if (toneValue != null) setTone(detail, toneValue, kind);
  }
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
    line.cash
      ? "GBP"
      : [
          colored(formatUsd(line.priceUsd), line.priceChangePct, "pct"),
          colored(formatPct(line.priceChangePct), line.priceChangePct, "pct"),
        ],
  );
  addFact(facts, "Value", formatGbp(line.valueGbp));
  addFact(facts, "Today", [
    colored(formatSignedGbp(line.dayChangeGbp), line.dayChangeGbp),
    colored(formatPct(line.dayChangePct), line.dayChangePct, "pct"),
  ]);
  addFact(facts, "vs cost", [
    colored(formatSignedGbp(line.pnlGbp), line.pnlGbp),
    colored(formatPct(line.pnlPct), line.pnlPct, "pct"),
  ]);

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

function paintSessionFoot(summary) {
  const foot = document.querySelector(".footnote");
  if (!foot) return;
  if (state.range === "1D" && summary.tradedToday === false && summary.sessionLabel) {
    foot.textContent = `Last session · ${summary.sessionLabel}. Dashed line is cash paid in.`;
    return;
  }
  foot.textContent = "Dashed line is cash paid in. The gap is profit or loss.";
}

function paint() {
  if (!state.model) return;
  const bundle = seriesBundle();
  paintSessionFoot(bundle.summary);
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
