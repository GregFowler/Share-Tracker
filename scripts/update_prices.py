#!/usr/bin/env python3
"""Fetch Yahoo Finance prices and write data/prices.json and data/history/value.json.

Uses yfinance (no API key). Commits are left to the caller: this script writes
the files only when the market data or the daily portfolio mark has changed.
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import yfinance as yf

from portfolio_math import (
    cash_amount,
    fx_change_pct,
    is_cash,
    latest_quote,
    quote_zone,
    round_money,
    should_record,
    summarise,
    trading_history_date,
    upsert_daily_point,
)

ROOT = Path(__file__).resolve().parents[1]
HOLDINGS_PATH = ROOT / "holdings.json"
PRICES_PATH = ROOT / "data" / "prices.json"
HISTORY_PATH = ROOT / "data" / "history" / "value.json"
FX_HISTORY_PATH = ROOT / "data" / "history" / "fx.json"
FX_SYMBOL = "GBPUSD=X"


def load_book(path: Path) -> dict:
    payload = json.loads(path.read_text())
    if not isinstance(payload, dict):
        raise SystemExit("holdings.json must be an object")
    return payload


def load_holdings(path: Path) -> list:
    payload = load_book(path)
    holdings = payload["holdings"]
    if not isinstance(holdings, list) or not holdings:
        raise SystemExit("holdings.json needs a non-empty holdings list")
    for holding in holdings:
        for key in ("symbol", "name", "shares", "costBasisGbp"):
            if key not in holding:
                raise SystemExit(f"Holding is missing {key}: {holding.get('symbol', holding)}")
        if not holding.get("cash") and not str(holding["symbol"]).strip():
            raise SystemExit("A stock holding needs a Yahoo symbol")
    return holdings


def _finite(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number:  # NaN
        return None
    return number


def bars_from_frame(frame, intraday: bool) -> list:
    if frame is None or frame.empty or "Close" not in frame.columns:
        return []
    rows = []
    seen = {}
    for ts, close in frame["Close"].items():
        price = _finite(close)
        if price is None:
            continue
        if intraday:
            if getattr(ts, "tzinfo", None) is None:
                ts = ts.tz_localize("UTC")
            stamp = ts.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
        else:
            stamp = ts.strftime("%Y-%m-%d")
        seen[stamp] = round(price, 6)
    for stamp in sorted(seen):
        rows.append([stamp, seen[stamp]])
    return rows


def session_date_of(symbol: str, frame) -> str | None:
    """Exchange-local date of the last bar. US bars use New York; London bars use London."""
    if frame is None or frame.empty:
        return None
    ts = frame.index[-1]
    if getattr(ts, "tzinfo", None) is None:
        ts = ts.tz_localize("UTC")
    return ts.tz_convert(ZoneInfo(quote_zone(symbol))).strftime("%Y-%m-%d")


def fetch_frame(symbol: str, period: str, interval: str):
    ticker = yf.Ticker(symbol)
    frame = ticker.history(period=period, interval=interval, auto_adjust=True, prepost=False)
    return frame


def fetch_symbol(symbol: str) -> dict:
    last_error = None
    for attempt in range(3):
        try:
            daily_frame = fetch_frame(symbol, "1y", "1d")
            intra_frame = fetch_frame(symbol, "1d", "5m")
            daily = bars_from_frame(daily_frame, intraday=False)
            intra = bars_from_frame(intra_frame, intraday=True)
            if not daily:
                raise RuntimeError(f"No daily prices for {symbol}")
            session = session_date_of(symbol, intra_frame) or session_date_of(symbol, daily_frame)
            daily_rows = [{"t": row[0], "c": row[1]} for row in daily]
            intra_rows = [{"t": row[0], "c": row[1]} for row in intra]
            price, prev = latest_quote(daily_rows, intra_rows, session)
            price = round(float(price), 6)
            prev = round(float(prev), 6)
            if intra and session == daily[-1][0]:
                daily[-1][1] = price
            elif intra and session and session > daily[-1][0]:
                daily.append([session, price])
            return {
                "priceUsd": price,
                "previousCloseUsd": prev,
                "sessionDate": session,
                "daily": daily,
                "intraday": intra,
            }
        except Exception as error:  # noqa: BLE001 - keep the last Yahoo error and retry
            last_error = error
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{symbol}: {last_error}")


def fetch_fx() -> dict:
    quote = fetch_symbol(FX_SYMBOL)
    latest = quote["priceUsd"]
    previous = quote["previousCloseUsd"]
    change = fx_change_pct(latest, previous)
    return {
        "pair": FX_SYMBOL,
        "gbpUsd": latest,
        "previousClose": previous,
        "changePct": None if change is None else round(change, 6),
        "sessionDate": quote.get("sessionDate"),
        "daily": quote["daily"],
        "intraday": quote["intraday"],
    }


def fx_history(fx: dict) -> dict:
    """One GBPUSD close per day, from the same daily bars stored on the price file."""
    points = []
    for row in fx.get("daily") or []:
        if not row or len(row) < 2:
            continue
        stamp = str(row[0])
        year, month, day = (int(part) for part in stamp[:10].split("-"))
        if datetime(year, month, day).weekday() >= 5:
            continue
        points.append({"t": stamp[:10], "gbpUsd": row[1]})
    return {
        "pair": FX_SYMBOL,
        "note": "Dollars per one pound. One close per day, replaced when the price update runs.",
        "points": points,
    }


def fingerprint(payload: dict) -> str:
    clone = json.loads(json.dumps(payload))
    clone.pop("updatedAt", None)
    return json.dumps(clone, sort_keys=True, separators=(",", ":"))


def load_json(path: Path, fallback):
    if not path.exists():
        return fallback
    return json.loads(path.read_text())


def london_date(now: datetime | None = None) -> str:
    moment = now or datetime.now(timezone.utc)
    return moment.astimezone(ZoneInfo("Europe/London")).strftime("%Y-%m-%d")


def history_point(now: str, day: str, summary: dict, holdings: list, net_deposits) -> dict:
    """Today's mark. Older fields stay, and net deposits are added beside them."""
    value = round_money(summary["valueGbp"])
    point = {
        "t": now,
        "date": day,
        "valueGbp": value,
        "value": value,
        "pnlGbp": round_money(summary["pnlGbp"]),
        "dayChangeGbp": round_money(summary["dayChangeGbp"]),
        "cashGbp": round_money(sum(cash_amount(holding) for holding in holdings if is_cash(holding))),
    }
    if net_deposits is not None:
        net = round_money(net_deposits)
        point["netDeposits"] = net
        point["totalPnlGbp"] = round_money(value - net)
    return point


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2) + "\n"
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(text)
    temporary.replace(path)


def quote_map(symbols: dict) -> dict:
    return {
        symbol: {
            "priceUsd": quote["priceUsd"],
            "previousCloseUsd": quote["previousCloseUsd"],
            "sessionDate": quote.get("sessionDate"),
            "daily": quote.get("daily"),
        }
        for symbol, quote in symbols.items()
    }


def main() -> int:
    book = load_book(HOLDINGS_PATH)
    holdings = load_holdings(HOLDINGS_PATH)
    stocks = [holding for holding in holdings if not holding.get("cash")]
    old_prices = load_json(PRICES_PATH, None)
    old_symbols = (old_prices or {}).get("symbols") or {}

    symbols = {}
    failed = []
    for holding in stocks:
        symbol = holding["symbol"]
        try:
            symbols[symbol] = fetch_symbol(symbol)
            quote = symbols[symbol]
            print(
                f"{symbol}: ${quote['priceUsd']:.4f} "
                f"(prev ${quote['previousCloseUsd']:.4f}, "
                f"{len(quote['daily'])} daily, {len(quote['intraday'])} intraday)"
            )
        except Exception as error:  # noqa: BLE001
            if symbol in old_symbols:
                symbols[symbol] = old_symbols[symbol]
                print(f"{symbol}: kept previous data ({error})", file=sys.stderr)
            else:
                failed.append(symbol)
                print(f"{symbol}: FAILED {error}", file=sys.stderr)

    if failed:
        print("Refusing to write without prices for: " + ", ".join(failed), file=sys.stderr)
        return 1

    try:
        fx = fetch_fx()
    except Exception as error:  # noqa: BLE001
        print(f"GBPUSD fetch failed: {error}", file=sys.stderr)
        return 1
    print(f"GBPUSD: {fx['gbpUsd']:.6f} (prev {fx['previousClose']:.6f})")

    moment = datetime.now(timezone.utc)
    now = moment.strftime("%Y-%m-%dT%H:%M:%SZ")
    prices = {"updatedAt": now, "fx": fx, "symbols": symbols}
    mapped = quote_map(symbols)
    summary = summarise(
        holdings,
        mapped,
        {"gbpUsd": fx["gbpUsd"], "previousClose": fx["previousClose"], "sessionDate": fx.get("sessionDate"), "daily": fx.get("daily")},
        moment,
    )
    if not summary["complete"]:
        print("Portfolio total is incomplete; not writing.", file=sys.stderr)
        return 1

    history = load_json(HISTORY_PATH, {"points": []})
    points = history.get("points") or []
    day = trading_history_date([quote.get("sessionDate") for quote in mapped.values()], moment)
    net_deposits = book.get("netDepositsGbp")
    if net_deposits is None and points:
        net_deposits = points[-1].get("netDeposits")
    record = should_record(
        None if not old_prices else fingerprint(old_prices),
        fingerprint(prices),
        points[-1] if points else None,
        now,
        summary["valueGbp"],
    )
    if not record:
        print(
            f"No material change. Portfolio £{summary['valueGbp']:.2f} "
            f"(P/L £{summary['pnlGbp']:.2f})."
        )
        return 0

    write_json(PRICES_PATH, prices)
    write_json(FX_HISTORY_PATH, fx_history(fx))
    if day:
        point = history_point(now, day, summary, holdings, net_deposits)
        upsert_daily_point(history, point)
        write_json(HISTORY_PATH, history)
    else:
        point = {
            "valueGbp": round_money(summary["valueGbp"]),
            "dayChangeGbp": round_money(summary["dayChangeGbp"]),
            "pnlGbp": round_money(summary["pnlGbp"]),
        }
        print("Market has not traded a new session. Leaving the daily history on the last session.")
    print(
        f"Wrote prices. Portfolio £{point['valueGbp']:.2f} "
        f"today {point['dayChangeGbp']:+.2f} "
        f"P/L {point['pnlGbp']:+.2f}."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
