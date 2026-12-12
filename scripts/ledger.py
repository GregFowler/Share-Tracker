"""Replay portfolio trades into cash, share pools, and daily marks.

No market data lives here. Prices are passed in, so the tests do not call Yahoo.

Cash rules, reconciled to a £0.08 balance:
- A trade's value is the cash that trade moved. On these rows the commission
  is already inside that value (buys sit above price × quantity by about the
  commission; sells sit below it). Deducting commission again double-counts it.
- The fees column is an extra cash debit, on buys and on sells.
- Top-ups and withdrawals change cash and net deposits. A withdrawal value
  is already negative.
- A dividend is cash in. It is not a deposit.

Cost of shares still held is the UK share pool (Section 104): each buy adds
its value plus fees, and a sale removes the same fraction of the pool cost
as of the shares.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

TWOPLACES = Decimal("0.01")
QTY_TOLERANCE = Decimal("0.00000005")

# Statement symbols to Yahoo symbols. Checked 12 Dec 2026.
# SEMI on the US listing is a different fund (about twice the trade price).
# The London listing SEMI.L matches the statement prices and is quoted in pounds.
# VUAG.L is also quoted in pounds, not pence.
YAHOO_SYMBOLS = {
    "SPCX": "SPCX",
    "NVDA": "NVDA",
    "HELP": "HELP",
    "IREN": "IREN",
    "ASTS": "ASTS",
    "AVGO": "AVGO",
    "PRE": "PRE",
    "ANTA": "ANTA",
    "NMG": "NMG",
    "NB": "NB",
    "CMPX": "CMPX",
    "ANVS": "ANVS",
    "SEMI": "SEMI.L",
    "TSLA": "TSLA",
    "VUAG": "VUAG.L",
}

# Used when Yahoo does not report a currency. Both were GBP, not pence, when checked.
GBP_LISTINGS = {"SEMI.L", "VUAG.L"}

HOLDING_ORDER = ["SPCX", "NVDA", "HELP", "IREN", "ASTS"]
HOLDING_NAMES = {
    "SPCX": "SpaceX",
    "NVDA": "NVIDIA",
    "HELP": "Helus Pharma",
    "IREN": "Iris Energy",
    "ASTS": "AST SpaceMobile",
}


def D(value) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def money(value: Decimal) -> Decimal:
    return D(value).quantize(TWOPLACES, rounding=ROUND_HALF_UP)


def load_transactions(path: Path) -> dict:
    """Load transactions with exact decimal text (no binary float)."""
    return json.loads(path.read_text(), parse_float=Decimal, parse_int=Decimal)


def is_pence_currency(currency: str | None) -> bool:
    if not currency:
        return False
    if currency in {"GBp", "GBX", "GBx"}:
        return True
    return currency.upper() == "GBX"


def is_sterling_currency(currency: str | None) -> bool:
    if not currency:
        return False
    if currency in {"GBp", "GBX", "GBx"}:
        return True
    return currency.upper() in {"GBP", "GBX"}


def listing_scale(currency: str | None, closes: list, trade_prices: list) -> Decimal:
    """Pounds per quoted unit. London listings are sometimes quoted in pence."""
    if is_pence_currency(currency):
        return Decimal("0.01")
    if closes and trade_prices:
        ordered_closes = sorted(D(price) for price in closes)
        ordered_trades = sorted(D(price) for price in trade_prices if D(price) > 0)
        if ordered_trades:
            median_close = ordered_closes[len(ordered_closes) // 2]
            median_trade = ordered_trades[len(ordered_trades) // 2]
            if median_close > median_trade * 20:
                return Decimal("0.01")
    return Decimal("1")


def sterling_listing(yahoo_symbol: str, currency: str | None) -> bool:
    if yahoo_symbol in GBP_LISTINGS:
        return True
    return is_sterling_currency(currency)


class Pool:
    def __init__(self) -> None:
        self.qty = Decimal("0")
        self.cost = Decimal("0")


def _fees(tx: dict) -> Decimal:
    return D(tx.get("feesGbp") or 0)


def _cash_delta(tx: dict) -> Decimal:
    kind = tx["type"]
    value = D(tx["valueGbp"])
    fees = _fees(tx)
    if kind in {"topup", "withdrawal", "dividend"}:
        return value
    if kind != "trade":
        raise ValueError(f"Unknown transaction type: {kind}")
    # Commission is already included in value. Fees are a further debit.
    if tx["side"] == "buy":
        return -(value + fees)
    if tx["side"] == "sell":
        return value - fees
    raise ValueError(f"Unknown trade side: {tx.get('side')}")


def _apply(pools: dict[str, Pool], tx: dict) -> None:
    if tx["type"] != "trade":
        return
    symbol = tx["symbol"]
    pool = pools.setdefault(symbol, Pool())
    qty = D(tx["qty"])
    value = D(tx["valueGbp"])
    fees = _fees(tx)
    if qty <= 0:
        raise ValueError(f"{symbol} trade has no quantity")
    if tx["side"] == "buy":
        pool.qty += qty
        pool.cost += value + fees
        return
    if tx["side"] != "sell":
        raise ValueError(f"Unknown trade side: {tx.get('side')}")
    if pool.qty <= 0:
        raise ValueError(f"Sell of {symbol} with nothing held")
    if qty > pool.qty + QTY_TOLERANCE:
        raise ValueError(f"Sell of {qty} {symbol} exceeds holding {pool.qty}")
    if qty >= pool.qty - QTY_TOLERANCE:
        pool.qty = Decimal("0")
        pool.cost = Decimal("0")
        return
    pool.cost = pool.cost * (pool.qty - qty) / pool.qty
    pool.qty -= qty


def _copy_positions(pools: dict[str, Pool], trade_prices: dict[str, Decimal]) -> dict:
    positions = {}
    for symbol, pool in pools.items():
        if pool.qty <= QTY_TOLERANCE:
            continue
        positions[symbol] = {
            "qty": pool.qty,
            "cost": pool.cost,
            "tradePriceGbp": trade_prices.get(symbol),
        }
    return positions


def replay(transactions: list, start: str | None = None, end: str | None = None) -> list[dict]:
    """One snapshot per calendar day, after that day's transactions.

    Each snapshot is the end-of-day book: cash, net deposits, and the share
    pools still open. It is not marked to market.
    """
    ordered = sorted(transactions, key=lambda tx: tx["time"])
    if not ordered:
        return []
    by_day: dict[str, list] = {}
    for tx in ordered:
        by_day.setdefault(tx["time"][:10], []).append(tx)

    first = date.fromisoformat(start or ordered[0]["time"][:10])
    last = date.fromisoformat(end or ordered[-1]["time"][:10])
    pools: dict[str, Pool] = {}
    trade_prices: dict[str, Decimal] = {}
    cash = Decimal("0")
    net_deposits = Decimal("0")
    snapshots = []
    day = first
    while day <= last:
        key = day.isoformat()
        for tx in by_day.get(key, []):
            cash += _cash_delta(tx)
            if tx["type"] in {"topup", "withdrawal"}:
                net_deposits += D(tx["valueGbp"])
            if tx["type"] == "trade":
                trade_prices[tx["symbol"]] = D(tx["priceGbp"])
            _apply(pools, tx)
        snapshots.append(
            {
                "date": key,
                "cash": cash,
                "netDeposits": net_deposits,
                "positions": _copy_positions(pools, trade_prices),
            }
        )
        day += timedelta(days=1)
    return snapshots


def final_book(snapshots: list[dict]) -> dict:
    if not snapshots:
        raise ValueError("no snapshots")
    return snapshots[-1]


def build_points(snapshots: list[dict], price_gbp) -> tuple[list[dict], set[str]]:
    """Mark each snapshot. price_gbp(symbol, date, trade_price) -> (gbp, source).

    source is "close" or "trade". Symbols priced from the trade are returned
    so the caller can say they were approximated.
    """
    points = []
    approximated: set[str] = set()
    previous_value = None
    previous_net = None
    for snapshot in snapshots:
        value = snapshot["cash"]
        for symbol, position in snapshot["positions"].items():
            gbp, source = price_gbp(symbol, snapshot["date"], position.get("tradePriceGbp"))
            if source == "trade":
                approximated.add(symbol)
            value += position["qty"] * D(gbp)
        book_cost = snapshot["cash"] + sum(position["cost"] for position in snapshot["positions"].values())
        value_m = money(value)
        net_m = money(snapshot["netDeposits"])
        book_m = money(book_cost)
        if previous_value is None:
            day_change = value_m - net_m
        else:
            day_change = (value_m - previous_value) - (net_m - previous_net)
        points.append(
            {
                "t": f"{snapshot['date']}T21:00:00Z",
                "date": snapshot["date"],
                "valueGbp": float(value_m),
                "value": float(value_m),
                "netDeposits": float(net_m),
                "pnlGbp": float(money(value_m - book_m)),
                "totalPnlGbp": float(money(value_m - net_m)),
                "dayChangeGbp": float(day_change),
                "cashGbp": float(money(snapshot["cash"])),
            }
        )
        previous_value = value_m
        previous_net = net_m
    return points, approximated


def holdings_document(snapshot: dict, as_of: str | None = None) -> dict:
    """Current positions and average cost for holdings.json."""
    positions = snapshot["positions"]
    holdings = []
    for symbol in HOLDING_ORDER:
        position = positions.get(symbol)
        if position is None:
            continue
        holdings.append(
            {
                "symbol": symbol,
                "name": HOLDING_NAMES[symbol],
                "shares": float(position["qty"]),
                "costBasisGbp": float(money(position["cost"])),
            }
        )
    for symbol, position in positions.items():
        if symbol in HOLDING_ORDER:
            continue
        holdings.append(
            {
                "symbol": YAHOO_SYMBOLS.get(symbol, symbol),
                "name": HOLDING_NAMES.get(symbol, symbol),
                "shares": float(position["qty"]),
                "costBasisGbp": float(money(position["cost"])),
            }
        )
    cash = money(snapshot["cash"])
    holdings.append(
        {
            "symbol": "CASH",
            "name": "Cash",
            "shares": float(cash),
            "costBasisGbp": float(cash),
            "cash": True,
        }
    )
    return {
        "account": "my portfolio",
        "note": (
            "Holdings and average cost rebuilt from this portfolio's trades. "
            "Cost is the average amount paid for the shares still held, including buy commission, "
            "reduced in proportion when shares are sold."
        ),
        "baseCurrency": "GBP",
        "asOf": as_of or snapshot["date"],
        "netDepositsGbp": float(money(snapshot["netDeposits"])),
        "holdings": holdings,
    }


def parse_day(iso_date: str) -> date:
    return datetime.strptime(iso_date, "%Y-%m-%d").date()
