import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from portfolio_math import counts_as_today, fx_change_pct, latest_quote, should_record, summarise, trading_history_date

ROOT = Path(__file__).resolve().parents[1]


def test_value_day_change_and_pnl():
    holdings = [
        {"symbol": "AAA", "name": "Aaa", "shares": 10, "costBasisGbp": 700},
        {"symbol": "CASH", "name": "Cash", "shares": 0.08, "costBasisGbp": 0.08, "cash": True},
    ]
    quotes = {"AAA": {"priceUsd": 100, "previousCloseUsd": 90}}
    fx = {"gbpUsd": 1.25, "previousClose": 1.25}
    result = summarise(holdings, quotes, fx)

    assert result["complete"] is True
    assert result["valueGbp"] == 800.08
    assert result["previousValueGbp"] == 720.08
    assert result["dayChangeGbp"] == 80
    assert result["costBasisGbp"] == 700.08
    assert result["pnlGbp"] == 100
    assert abs(result["dayChangePct"] - (80 / 720.08)) < 1e-12
    assert abs(result["pnlPct"] - (100 / 700.08)) < 1e-12

    stock, cash = result["lines"]
    assert stock["valueGbp"] == 800
    assert stock["pnlGbp"] == 100
    assert abs(stock["pnlPct"] - (100 / 700)) < 1e-12
    assert stock["dayChangeGbp"] == 80
    assert abs(stock["dayChangePct"] - (80 / 720)) < 1e-12
    assert stock["priceChangePct"] == pytest.approx(10 / 90)
    assert cash["valueGbp"] == 0.08
    assert cash["dayChangeGbp"] == 0
    assert cash["pnlGbp"] == 0
    assert sum(line["dayChangeGbp"] for line in result["lines"]) == result["dayChangeGbp"]


def test_fx_move_is_part_of_the_day_change():
    # Price rises 10%, and the pound's dollar price rises 10%, so sterling value is unchanged.
    holdings = [{"symbol": "AAA", "name": "Aaa", "shares": 10, "costBasisGbp": 500}]
    quotes = {"AAA": {"priceUsd": 110, "previousCloseUsd": 100}}
    result = summarise(holdings, quotes, {"gbpUsd": 1.1, "previousClose": 1.0})
    assert result["valueGbp"] == pytest.approx(1000)
    assert result["previousValueGbp"] == pytest.approx(1000)
    assert result["dayChangeGbp"] == pytest.approx(0)
    assert result["pnlGbp"] == pytest.approx(500)
    assert result["lines"][0]["priceChangePct"] == pytest.approx(0.1)


def test_missing_quote_is_left_out_of_the_total():
    holdings = [
        {"symbol": "AAA", "name": "Aaa", "shares": 2, "costBasisGbp": 10},
        {"symbol": "BBB", "name": "Bbb", "shares": 2, "costBasisGbp": 999},
    ]
    result = summarise(holdings, {"AAA": {"priceUsd": 5, "previousCloseUsd": 5}}, {"gbpUsd": 1, "previousClose": 1})
    assert result["complete"] is False
    assert result["valueGbp"] == 10
    assert result["costBasisGbp"] == 10
    assert result["pnlGbp"] == 0
    assert result["lines"][1]["valueGbp"] is None


def test_sample_marks_match_published_gbp_values():
    """11 Dec 2026 sample marks, converted at the single rate implied by those marks."""
    published = [
        ("SPCX", 106.45, 140.98, 11585.86, 10981),
        ("NVDA", 63.5, 125.30, 6143.04, 7113),
        ("HELP", 21.23, 7.77, 127.36, 208),
        ("IREN", 12.71, 12.61, 123.79, 400),
        ("ASTS", 2.27, 24.33, 42.71, 102),
    ]
    usd = sum(shares * price for _, shares, price, _, _ in published)
    gbp_stocks = sum(gbp for _, _, _, gbp, _ in published)
    fx = usd / gbp_stocks
    holdings = [
        {"symbol": symbol, "name": symbol, "shares": shares, "costBasisGbp": cost}
        for symbol, shares, _, _, cost in published
    ]
    holdings.append({"symbol": "CASH", "name": "Cash", "shares": 0.08, "costBasisGbp": 0.08, "cash": True})
    quotes = {
        symbol: {"priceUsd": price, "previousCloseUsd": price}
        for symbol, _, price, _, _ in published
    }
    result = summarise(holdings, quotes, {"gbpUsd": fx, "previousClose": fx})

    assert abs(result["valueGbp"] - 18022.84) < 0.02
    assert abs(result["pnlGbp"] - (18022.84 - 18804.08)) < 0.05
    for symbol, _, _, gbp, _ in published:
        line = next(item for item in result["lines"] if item["symbol"] == symbol)
        # Each published line can imply a slightly different rate. A single GBPUSD
        # rate still lands within 50p of every sample mark.
        assert abs(line["valueGbp"] - gbp) < 0.50, symbol


def test_latest_quote_uses_the_prior_session():
    daily = [{"t": "2026-12-10", "c": 10}, {"t": "2026-12-11", "c": 11}]
    intraday = [{"t": "2026-12-11T15:00:00Z", "c": 11.5}]
    price, prev = latest_quote(daily, intraday, "2026-12-11")
    assert price == 11.5
    assert prev == 10

    price, prev = latest_quote(daily, [], None)
    assert price == 11
    assert prev == 10

    # Intraday is ahead of the daily bars: yesterday's close is the previous close.
    price, prev = latest_quote([{"t": "2026-12-10", "c": 10}], intraday, "2026-12-11")
    assert price == 11.5
    assert prev == 10


def test_weekend_and_preopen_moves_are_not_today():
    holdings = [{"symbol": "SPCX", "name": "SpaceX", "shares": 10, "costBasisGbp": 1000}]
    friday = {"priceUsd": 144.86, "previousCloseUsd": 139.22, "sessionDate": "2026-12-11"}
    fx = {"gbpUsd": 1.29, "previousClose": 1.30, "sessionDate": "2026-12-11"}
    saturday = datetime(2026, 12, 12, 15, tzinfo=timezone.utc)
    closed = summarise(holdings, {"SPCX": friday}, fx, saturday)
    assert closed["tradedToday"] is False
    assert closed["dayChangeGbp"] == 0
    assert closed["lines"][0]["priceChangePct"] == 0
    assert closed["lines"][0]["dayChangeGbp"] == 0

    # Monday 13:30 UTC is 08:30 in New York, before the cash open. London is already open.
    preopen = datetime(2026, 12, 14, 13, 30, tzinfo=timezone.utc)
    waiting = summarise(holdings, {"SPCX": friday}, fx, preopen)
    assert waiting["tradedToday"] is False
    assert waiting["dayChangeGbp"] == 0
    assert waiting["sessionDate"] == "2026-12-11"

    opened = datetime(2026, 12, 14, 15, tzinfo=timezone.utc)
    live = {"priceUsd": 150, "previousCloseUsd": 144.86, "sessionDate": "2026-12-14"}
    trading = summarise(holdings, {"SPCX": live}, fx, opened)
    assert trading["tradedToday"] is True
    assert trading["lines"][0]["priceChangePct"] == pytest.approx((150 - 144.86) / 144.86)
    assert trading["dayChangeGbp"] != 0


def test_fx_is_weekday_only_and_london_listings_use_london():
    monday_morning = datetime(2026, 12, 14, 13, 30, tzinfo=timezone.utc)
    saturday = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)
    assert counts_as_today({"sessionDate": "2026-12-12"}, "GBPUSD=X", saturday) is False
    assert counts_as_today({"sessionDate": "2026-12-14"}, "GBPUSD=X", monday_morning) is True
    assert counts_as_today({"sessionDate": "2026-12-14"}, "VUAG.L", monday_morning) is True
    assert counts_as_today({"sessionDate": "2026-12-11"}, "SEMI.L", monday_morning) is False
    assert counts_as_today({"sessionDate": "2026-12-11"}, "SPCX", monday_morning) is False
    assert trading_history_date(["2026-12-11"], monday_morning) is None
    assert trading_history_date(["2026-12-14"], datetime(2026, 12, 14, 15, tzinfo=timezone.utc)) == "2026-12-14"


def test_fx_change_is_the_move_against_the_previous_close():
    assert fx_change_pct(1.1, 1.0) == pytest.approx(0.1)
    assert fx_change_pct(1.29, 1.30) == pytest.approx((1.29 - 1.30) / 1.30)
    assert fx_change_pct(1.2, 0) is None
    assert fx_change_pct(None, 1.2) is None


def test_should_record_skips_an_unchanged_same_day_mark():
    assert should_record("a", "a", {"t": "2026-12-11T15:00:00Z", "valueGbp": 10}, "2026-12-11T16:00:00Z", 10) is False
    assert should_record("a", "b", {"t": "2026-12-11T15:00:00Z", "valueGbp": 10}, "2026-12-11T16:00:00Z", 10) is True
    assert should_record("a", "a", {"t": "2026-12-10T15:00:00Z", "valueGbp": 10}, "2026-12-11T16:00:00Z", 10) is True
    assert should_record("a", "a", {"t": "2026-12-11T15:00:00Z", "valueGbp": 10}, "2026-12-11T16:00:00Z", 10.02) is True
    assert should_record(None, "a", None, "2026-12-11T16:00:00Z", 10) is True


def test_holdings_file_is_the_open_portfolio():
    payload = json.loads((ROOT / "holdings.json").read_text())
    assert payload["account"] == "my portfolio"
    assert payload["netDepositsGbp"] == 19000
    symbols = []
    for holding in payload["holdings"]:
        assert holding["symbol"]
        assert holding["name"]
        assert holding["shares"] >= 0
        assert holding["costBasisGbp"] >= 0
        symbols.append(holding["symbol"])
    assert symbols == ["SPCX", "NVDA", "HELP", "IREN", "ASTS", "CASH"]
    cash = payload["holdings"][-1]
    assert cash["cash"] is True
    assert cash["shares"] == 0.08
    assert "revolut" not in json.dumps(payload).lower()
