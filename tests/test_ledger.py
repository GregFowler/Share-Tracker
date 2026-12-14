"""Replay of the portfolio trades. No Yahoo calls."""

import json
from datetime import date as date_cls
from decimal import Decimal
from pathlib import Path

from ledger import (
    YAHOO_SYMBOLS,
    build_points,
    listing_scale,
    load_transactions,
    money,
    replay,
)
from portfolio_math import upsert_daily_point

ROOT = Path(__file__).resolve().parents[1]
TRANSACTIONS = ROOT / "data" / "transactions.json"
HOLDINGS = ROOT / "holdings.json"
HISTORY = ROOT / "data" / "history" / "value.json"

EXPECTED_QTY = {
    "HELP": Decimal("21.23332788"),
    "NVDA": Decimal("63.5093758"),
    "ASTS": Decimal("2.27409326"),
    "IREN": Decimal("12.71684236"),
    "SPCX": Decimal("106.45745541"),
}
EXPECTED_COST = {
    "HELP": Decimal("199.30"),
    "NVDA": Decimal("7029.71"),
    "ASTS": Decimal("100.18"),
    "IREN": Decimal("394.70"),
    "SPCX": Decimal("10808.38"),
}


def book():
    """The 12 December 2026 statement, before the later NVDA buy."""
    payload = load_transactions(TRANSACTIONS)
    return replay(payload["transactions"], end="2026-12-12")[-1]


def latest_book():
    payload = load_transactions(TRANSACTIONS)
    return replay(payload["transactions"])[-1]


def test_transactions_have_no_personal_details():
    text = TRANSACTIONS.read_text().lower()
    assert "revolut" not in text
    assert "account number" not in text
    assert "address" not in text
    payload = load_transactions(TRANSACTIONS)
    kinds = {}
    for tx in payload["transactions"]:
        kinds[tx["type"]] = kinds.get(tx["type"], 0) + 1
    assert kinds == {"topup": 23, "withdrawal": 4, "trade": 62, "dividend": 1}
    assert payload["account"] == "my portfolio"


def test_cash_ends_at_eight_pence_and_deposits_exclude_the_dividend():
    final = book()
    assert money(final["cash"]) == Decimal("0.08")
    # The 85p dividend is cash in, so it is not part of the £19,000 paid in.
    assert money(final["netDeposits"]) == Decimal("19000.00")
    assert set(final["positions"]) == set(EXPECTED_QTY)
    for symbol, qty in EXPECTED_QTY.items():
        assert final["positions"][symbol]["qty"] == qty
        assert money(final["positions"][symbol]["cost"]) == EXPECTED_COST[symbol]


def test_partial_sale_reduces_average_cost_in_proportion():
    transactions = [
        {"time": "2026-01-01T10:00:00Z", "type": "topup", "valueGbp": Decimal("400"), "feesGbp": 0, "commissionGbp": 0},
        {
            "time": "2026-01-01T11:00:00Z",
            "type": "trade",
            "symbol": "AAA",
            "qty": Decimal("10"),
            "priceGbp": Decimal("10"),
            "side": "buy",
            "valueGbp": Decimal("100"),
            "feesGbp": Decimal("1"),
            "commissionGbp": Decimal("5"),
        },
        {
            "time": "2026-01-02T11:00:00Z",
            "type": "trade",
            "symbol": "AAA",
            "qty": Decimal("10"),
            "priceGbp": Decimal("20"),
            "side": "buy",
            "valueGbp": Decimal("200"),
            "feesGbp": 0,
            "commissionGbp": 0,
        },
        {
            "time": "2026-01-03T11:00:00Z",
            "type": "trade",
            "symbol": "AAA",
            "qty": Decimal("10"),
            "priceGbp": Decimal("15"),
            "side": "sell",
            "valueGbp": Decimal("150"),
            "feesGbp": Decimal("1"),
            "commissionGbp": 0,
        },
        {
            "time": "2026-01-03T12:00:00Z",
            "type": "dividend",
            "symbol": "AAA",
            "valueGbp": Decimal("2"),
            "feesGbp": 0,
            "commissionGbp": 0,
        },
    ]
    final = replay(transactions)[-1]
    # Buy cost is value + fees. The £5 commission is already inside the £100 value.
    # Pool cost 301, half sold, £150.50 left. Dividend is not a deposit.
    assert final["positions"]["AAA"]["qty"] == Decimal("10")
    assert money(final["positions"]["AAA"]["cost"]) == Decimal("150.50")
    # 400 paid in, buys cost 101 and 200, sale returns 149 after the fee, dividend adds 2.
    assert money(final["cash"]) == Decimal("250")
    assert money(final["netDeposits"]) == Decimal("400")


def test_missing_yahoo_history_is_held_at_the_trade_price():
    transactions = [
        {"time": "2026-01-01T10:00:00Z", "type": "topup", "valueGbp": Decimal("100"), "feesGbp": 0, "commissionGbp": 0},
        {
            "time": "2026-01-01T11:00:00Z",
            "type": "trade",
            "symbol": "AAA",
            "qty": Decimal("2"),
            "priceGbp": Decimal("40"),
            "side": "buy",
            "valueGbp": Decimal("80"),
            "feesGbp": 0,
            "commissionGbp": 0,
        },
    ]
    snapshots = replay(transactions, end="2026-01-02")

    def price_gbp(symbol, day, trade_price):
        return trade_price, "trade"

    points, approximated = build_points(snapshots, price_gbp)
    assert approximated == {"AAA"}
    assert points[0]["date"] == "2026-01-01"
    assert points[0]["valueGbp"] == 100
    assert points[0]["value"] == 100
    assert points[0]["netDeposits"] == 100
    assert points[0]["totalPnlGbp"] == 0
    assert points[1]["valueGbp"] == 100
    for key in ("t", "valueGbp", "pnlGbp", "dayChangeGbp", "netDeposits"):
        assert key in points[0]


def test_london_listings_are_scaled_out_of_pence():
    assert listing_scale("GBP", [Decimal("114.36")], [Decimal("114.36")]) == Decimal("1")
    assert listing_scale("GBp", [Decimal("11436")], [Decimal("114.36")]) == Decimal("0.01")
    assert listing_scale(None, [Decimal("11000")], [Decimal("110")]) == Decimal("0.01")
    assert listing_scale("USD", [Decimal("144")], [Decimal("112")]) == Decimal("1")
    assert YAHOO_SYMBOLS["SEMI"] == "SEMI.L"
    assert YAHOO_SYMBOLS["VUAG"] == "VUAG.L"
    assert YAHOO_SYMBOLS["SPCX"] == "SPCX"


def test_14_december_buy_raises_deposits_and_clears_cash():
    final = latest_book()
    assert final["date"] == "2026-12-14"
    assert money(final["cash"]) == Decimal("0.00")
    assert money(final["netDeposits"]) == Decimal("20000.00")
    assert final["positions"]["NVDA"]["qty"] == Decimal("63.5093758") + Decimal("10.17402679")
    assert money(final["positions"]["NVDA"]["cost"]) == Decimal("8029.79")
    # The £1,000 deposit is not applied to the 12 December book.
    prior = book()
    assert money(prior["cash"]) == Decimal("0.08")
    assert money(prior["netDeposits"]) == Decimal("19000.00")
    assert prior["positions"]["NVDA"]["qty"] == Decimal("63.5093758")


def test_holdings_file_matches_the_replay():
    final = latest_book()
    payload = json.loads(HOLDINGS.read_text())
    assert payload["account"] == "my portfolio"
    assert "sample" not in payload["note"].lower()
    assert payload["netDepositsGbp"] == 20000
    assert payload["baseCurrency"] == "GBP"
    symbols = [holding["symbol"] for holding in payload["holdings"]]
    assert symbols == ["SPCX", "NVDA", "HELP", "IREN", "ASTS", "CASH"]
    for holding in payload["holdings"]:
        if holding.get("cash"):
            assert holding["shares"] == 0
            assert holding["costBasisGbp"] == 0
            continue
        assert abs(holding["shares"] - float(final["positions"][holding["symbol"]]["qty"])) < 1e-8
        assert holding["costBasisGbp"] == float(money(final["positions"][holding["symbol"]]["cost"]))
    assert "revolut" not in json.dumps(payload).lower()


def test_history_is_one_point_per_day_and_keeps_the_old_fields():
    history = json.loads(HISTORY.read_text())
    points = history["points"]
    assert points
    dates = [point["date"] for point in points]
    assert dates[0] == "2026-06-16"
    assert dates == sorted(set(dates))
    assert dates[-1] == max(dates)
    # The price loop keeps adding days after the 12 December backfill.
    assert dates[-1] >= "2026-12-12"
    required = ("t", "date", "valueGbp", "value", "netDeposits", "pnlGbp", "totalPnlGbp", "dayChangeGbp", "cashGbp")
    for point in (points[0], points[-1]):
        for key in required:
            assert key in point
    latest = points[-1]
    assert latest["value"] == latest["valueGbp"]
    assert abs(latest["totalPnlGbp"] - (latest["valueGbp"] - latest["netDeposits"])) < 0.001

    # Pinned to the backfill day, not whatever day the live loop wrote last.
    closing = next(point for point in points if point["date"] == "2026-12-12")
    for key in required:
        assert key in closing
    assert closing["netDeposits"] == 19000
    assert closing["cashGbp"] == 0.08
    assert closing["dayChangeGbp"] == 0
    cutoff = "2026-12-14T19:04:00Z"
    for point in points:
        if point["t"] < cutoff:
            assert point["netDeposits"] != 20000
        else:
            assert point["netDeposits"] == 20000
            assert point["cashGbp"] == 0
            assert abs(point["totalPnlGbp"] - (point["valueGbp"] - point["netDeposits"])) < 0.001
    assert points[-1]["t"] >= cutoff
    for point in points:
        year, month, day = (int(part) for part in point["date"].split("-"))
        if date_cls(year, month, day).weekday() >= 5:
            assert point["dayChangeGbp"] == 0
    assert closing["value"] == closing["valueGbp"]
    assert abs(closing["totalPnlGbp"] - (closing["valueGbp"] - closing["netDeposits"])) < 0.001
    # Against the statement's £18,463.28. Later days are live marks and are not pinned.
    assert abs(closing["valueGbp"] - 18463.28) < 80


def test_the_price_loop_replaces_today_instead_of_appending_another_point():
    history = {"points": [{"t": "2026-12-11T21:00:00Z", "date": "2026-12-11", "valueGbp": 10}]}
    upsert_daily_point(history, {"t": "2026-12-12T15:00:00Z", "date": "2026-12-12", "valueGbp": 11, "netDeposits": 19000})
    upsert_daily_point(history, {"t": "2026-12-12T15:02:00Z", "date": "2026-12-12", "valueGbp": 12, "netDeposits": 19000})
    assert [point["valueGbp"] for point in history["points"]] == [10, 12]
    assert history["points"][-1]["t"] == "2026-12-12T15:02:00Z"
