#!/usr/bin/env python3
"""Rebuild daily portfolio history from data/transactions.json.

Replays every trade, marks each day with Yahoo's close, and writes
data/history/value.json. Also refreshes holdings.json (shares, average cost,
and net deposits) from the same replay.

USD listings are converted with that day's GBPUSD=X close. London listings
are kept in pounds. If Yahoo quotes one in pence (currency GBp/GBX, or a
close more than 20 times the trade price), the close is divided by 100.
A symbol with no Yahoo history is held at its trade price between the buy
and the sell.

The price loop does not run this script. It only refreshes today's point.
Run this again after adding trades.

    python scripts/backfill_history.py
"""

from __future__ import annotations

import json
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

import yfinance as yf

from ledger import (
    D,
    GBP_LISTINGS,
    YAHOO_SYMBOLS,
    build_points,
    holdings_document,
    listing_scale,
    load_transactions,
    money,
    replay,
    sterling_listing,
)

ROOT = Path(__file__).resolve().parents[1]
TRANSACTIONS_PATH = ROOT / "data" / "transactions.json"
HOLDINGS_PATH = ROOT / "holdings.json"
HISTORY_PATH = ROOT / "data" / "history" / "value.json"
FX_SYMBOL = "GBPUSD=X"
STATEMENT_TOTAL = Decimal("18463.28")
STATEMENT_PRICES = {
    "HELP": Decimal("6.08"),
    "NVDA": Decimal("98.53"),
    "ASTS": Decimal("18.51"),
    "IREN": Decimal("9.32"),
    "SPCX": Decimal("111.93"),
}


def london_today() -> str:
    return datetime.now(ZoneInfo("Europe/London")).date().isoformat()


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2) + "\n"
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(text)
    temporary.replace(path)


def _closes_from_frame(frame) -> list[tuple[str, Decimal]]:
    if frame is None or frame.empty or "Close" not in frame.columns:
        return []
    found = {}
    for ts, close in frame["Close"].items():
        try:
            price = float(close)
        except (TypeError, ValueError):
            continue
        if price != price:  # NaN
            continue
        found[ts.strftime("%Y-%m-%d")] = D(str(price))
    return sorted(found.items())


def fetch_history(symbol: str, start: str, end: str):
    ticker = yf.Ticker(symbol)
    # Unadjusted closes are the prices a sale would have got. Dividends we
    # actually received are already in the cash balance.
    frame = ticker.history(start=start, end=end, interval="1d", auto_adjust=False)
    currency = None
    try:
        currency = ticker.fast_info.get("currency")
    except Exception:  # noqa: BLE001 - currency is a hint, closes still work without it
        currency = None
    return currency, _closes_from_frame(frame)


def last_on(series: list[tuple[str, Decimal]], day: str):
    found = None
    for stamp, price in series:
        if stamp <= day:
            found = price
        else:
            break
    return found


def trade_prices(transactions: list, symbol: str) -> list:
    return [
        tx["priceGbp"]
        for tx in transactions
        if tx.get("type") == "trade" and tx.get("symbol") == symbol and tx.get("priceGbp") is not None
    ]


def load_market(transactions: list, start: str, end: str):
    """Yahoo closes in pounds or dollars, keyed by statement symbol."""
    # yfinance end date is exclusive.
    fetch_end = (date.fromisoformat(end) + timedelta(days=1)).isoformat()
    fetch_start = (date.fromisoformat(start) - timedelta(days=7)).isoformat()
    books: dict[str, dict] = {}
    for symbol, yahoo in YAHOO_SYMBOLS.items():
        currency, closes = fetch_history(yahoo, fetch_start, fetch_end)
        scale = listing_scale(currency, [price for _, price in closes], trade_prices(transactions, symbol))
        if scale != 1:
            closes = [(stamp, price * scale) for stamp, price in closes]
        kind = "GBP" if sterling_listing(yahoo, currency) else "USD"
        books[symbol] = {"yahoo": yahoo, "currency": currency, "kind": kind, "scale": scale, "closes": closes}
        print(
            f"{symbol:6} {yahoo:8} {kind} {currency or 'no currency':6} "
            f"scale {scale}  {len(closes)} closes"
        )
    fx_currency, fx_closes = fetch_history(FX_SYMBOL, fetch_start, fetch_end)
    if not fx_closes:
        raise SystemExit("No GBPUSD closes. Cannot value USD listings.")
    print(f"{'FX':6} {FX_SYMBOL:8} USD {fx_currency or ''} scale 1  {len(fx_closes)} closes")
    return books, fx_closes


def make_pricer(books: dict, fx_closes: list):
    def price_gbp(symbol: str, day: str, trade_price):
        book = books[symbol]
        native = last_on(book["closes"], day)
        if native is None:
            if trade_price is None:
                raise SystemExit(f"No price for {symbol} on {day}")
            return D(trade_price), "trade"
        if book["kind"] == "GBP":
            return native, "close"
        rate = last_on(fx_closes, day)
        if rate is None or rate <= 0:
            raise SystemExit(f"No GBPUSD rate on {day}")
        return native / rate, "close"

    return price_gbp


def main() -> int:
    payload = load_transactions(TRANSACTIONS_PATH)
    transactions = payload["transactions"]
    if not transactions:
        raise SystemExit("data/transactions.json has no transactions")
    start = min(tx["time"][:10] for tx in transactions)
    end = max(london_today(), max(tx["time"][:10] for tx in transactions))
    print(f"Replaying {start} to {end}")
    books, fx_closes = load_market(transactions, start, end)
    snapshots = replay(transactions, start=start, end=end)
    points, approximated = build_points(snapshots, make_pricer(books, fx_closes))
    history = {
        "note": (
            "One sterling mark per day, from the portfolio's own trades. "
            "valueGbp is the holdings and cash at that day's close. "
            "netDeposits is cash paid in minus cash taken out. "
            "pnlGbp is value minus the average cost of shares still held. "
            "totalPnlGbp is value minus netDeposits. "
            "The price update replaces today's point and leaves older days as they are."
        ),
        "points": points,
    }
    final = snapshots[-1]
    document = holdings_document(final, as_of=end)
    write_json(HISTORY_PATH, history)
    write_json(HOLDINGS_PATH, document)

    last = points[-1]
    print()
    print(f"Days: {len(points)}  {points[0]['date']} → {last['date']}")
    print(f"Cash: £{last['cashGbp']:.2f}")
    print(f"Net deposits: £{last['netDeposits']:.2f}")
    value = D(str(last["valueGbp"]))
    net = D(str(last["netDeposits"]))
    total_pnl = value - net
    pct = (total_pnl / net * 100) if net else Decimal("0")
    print(f"Replayed value: £{last['valueGbp']:.2f}")
    print(f"Statement value 12 Dec 2026: £{STATEMENT_TOTAL}")
    print(f"Difference: £{money(value - STATEMENT_TOTAL)}")
    print(f"Total P/L: £{money(total_pnl)} ({pct:.2f}%)")
    print("Cost basis of shares still held:")
    for holding in document["holdings"]:
        if holding.get("cash"):
            continue
        mark = None
        position = final["positions"].get(holding["symbol"])
        if position and position["qty"]:
            gbp, source = make_pricer(books, fx_closes)(holding["symbol"], end, position.get("tradePriceGbp"))
            mark = money(gbp)
        statement = STATEMENT_PRICES.get(holding["symbol"])
        extra = ""
        if mark is not None and statement is not None:
            extra = f"  mark £{mark} vs statement £{statement} ({money(mark - statement):+})"
        elif mark is not None:
            extra = f"  mark £{mark}"
        print(f"  {holding['symbol']:6} {holding['shares']} shares  cost £{holding['costBasisGbp']:.2f}{extra}")
    if approximated:
        print("Approximated at the trade price (no Yahoo history): " + ", ".join(sorted(approximated)))
    else:
        print("Approximated tickers: none")
    print(f"Wrote {HISTORY_PATH.relative_to(ROOT)} and {HOLDINGS_PATH.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
