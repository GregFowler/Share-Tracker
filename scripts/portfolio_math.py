"""Portfolio value and P/L. Mirrors js/portfolio.js.

Share prices are USD. GBPUSD is dollars per pound, so sterling value is
shares * price_usd / gbp_usd. Day change compares today's sterling value
with yesterday's close converted at yesterday's rate.
"""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo


def is_cash(holding: dict) -> bool:
    return holding.get("cash") is True


def cash_amount(holding: dict) -> float:
    amount = holding["cashGbp"] if holding.get("cashGbp") is not None else holding.get("shares")
    try:
        return float(amount)
    except (TypeError, ValueError):
        return 0.0


def _ratio(numerator: float, denominator: float):
    if denominator is None or denominator == 0:
        return None
    return numerator / denominator


def quote_zone(symbol: str) -> str:
    """US listings use New York. London listings and the pound use London."""
    name = str(symbol or "")
    if name in {"GBPUSD=X", "GBP=X"} or name.endswith(".L"):
        return "Europe/London"
    return "America/New_York"


def market_today(zone_name: str, now: datetime) -> str:
    moment = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
    return moment.astimezone(ZoneInfo(zone_name)).strftime("%Y-%m-%d")


def quote_session_date(quote) -> str | None:
    if not quote:
        return None
    if quote.get("sessionDate"):
        return str(quote["sessionDate"])
    daily = quote.get("daily") or []
    if not daily:
        return None
    last = daily[-1]
    if isinstance(last, (list, tuple)):
        return str(last[0])
    if isinstance(last, dict) and last.get("t"):
        return str(last["t"])
    return None


def counts_as_today(quote, symbol: str, now: datetime) -> bool:
    """True when this quote's session is the current one in its market.

    No session date keeps the previous behaviour. GBPUSD trades on weekdays only.
    """
    session = quote_session_date(quote)
    if not session:
        return True
    zone = quote_zone(symbol)
    moment = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
    if symbol in {"GBPUSD=X", "GBP=X"} and moment.astimezone(ZoneInfo(zone)).weekday() >= 5:
        return False
    return session == market_today(zone, moment)


def trading_history_date(session_dates, now: datetime) -> str | None:
    """New York session date to record, or None when that session is not today."""
    dates = [str(day) for day in session_dates if day]
    if not dates:
        return None
    today = market_today("America/New_York", now)
    if all(day == today for day in dates):
        return today
    return None


def summarise(holdings, quotes, fx, now: datetime | None = None) -> dict:
    """Totals plus one line per holding. Unpriced stocks are excluded from totals."""
    try:
        gbp_usd = float(fx.get("gbpUsd")) if fx and fx.get("gbpUsd") is not None else None
    except (TypeError, ValueError):
        gbp_usd = None
    try:
        prev_fx = float(fx.get("previousClose")) if fx and fx.get("previousClose") is not None else None
    except (TypeError, ValueError):
        prev_fx = None

    fx_now = gbp_usd if gbp_usd and gbp_usd > 0 else None
    fx_then = prev_fx if prev_fx and prev_fx > 0 else fx_now

    lines = []
    value_gbp = 0.0
    previous_value_gbp = 0.0
    cost_basis_gbp = 0.0
    complete = True

    for holding in holdings or []:
        cost = float(holding.get("costBasisGbp") or 0)

        if is_cash(holding):
            amount = cash_amount(holding)
            value_gbp += amount
            previous_value_gbp += amount
            cost_basis_gbp += cost
            lines.append(
                {
                    "symbol": holding.get("symbol"),
                    "name": holding.get("name"),
                    "cash": True,
                    "shares": float(holding.get("shares") or amount),
                    "priceUsd": None,
                    "previousCloseUsd": None,
                    "valueGbp": amount,
                    "previousValueGbp": amount,
                    "dayChangeGbp": 0.0,
                    "dayChangePct": 0.0,
                    "costBasisGbp": cost,
                    "pnlGbp": amount - cost,
                    "pnlPct": _ratio(amount - cost, cost),
                }
            )
            continue

        quote = (quotes or {}).get(holding.get("symbol"))
        try:
            price = float(quote.get("priceUsd")) if quote and quote.get("priceUsd") is not None else None
        except (TypeError, ValueError):
            price = None

        if price is None or fx_now is None:
            complete = False
            lines.append(
                {
                    "symbol": holding.get("symbol"),
                    "name": holding.get("name"),
                    "cash": False,
                    "shares": float(holding.get("shares") or 0),
                    "priceUsd": price,
                    "previousCloseUsd": None,
                    "valueGbp": None,
                    "previousValueGbp": None,
                    "dayChangeGbp": None,
                    "dayChangePct": None,
                    "costBasisGbp": cost,
                    "pnlGbp": None,
                    "pnlPct": None,
                }
            )
            continue

        moment = now or datetime.now(timezone.utc)
        active = counts_as_today(quote, holding.get("symbol"), moment)
        try:
            previous_close = float(quote.get("previousCloseUsd"))
        except (TypeError, ValueError):
            previous_close = price
        if quote.get("previousCloseUsd") is None or not active:
            previous_close = price

        shares = float(holding.get("shares") or 0)
        rate_then = fx_then if active else fx_now
        current = (shares * price) / fx_now
        previous = (shares * previous_close) / rate_then
        day_change = current - previous
        pnl = current - cost

        value_gbp += current
        previous_value_gbp += previous
        cost_basis_gbp += cost
        lines.append(
            {
                "symbol": holding.get("symbol"),
                "name": holding.get("name"),
                "cash": False,
                "shares": shares,
                "priceUsd": price,
                "previousCloseUsd": previous_close,
                "valueGbp": current,
                "previousValueGbp": previous,
                "dayChangeGbp": day_change,
                "dayChangePct": _ratio(day_change, previous),
                "priceChangePct": _ratio(price - previous_close, previous_close),
                "costBasisGbp": cost,
                "pnlGbp": pnl,
                "pnlPct": _ratio(pnl, cost),
                "tradedToday": active,
                "sessionDate": quote_session_date(quote),
            }
        )

    day_change = value_gbp - previous_value_gbp
    pnl = value_gbp - cost_basis_gbp
    stocks = [line for line in lines if not line.get("cash")]
    session_dates = sorted(line["sessionDate"] for line in stocks if line.get("sessionDate"))
    traded_today = bool(stocks) and all(line.get("tradedToday") is not False for line in stocks)
    return {
        "valueGbp": value_gbp,
        "previousValueGbp": previous_value_gbp,
        "dayChangeGbp": day_change,
        "dayChangePct": _ratio(day_change, previous_value_gbp),
        "costBasisGbp": cost_basis_gbp,
        "pnlGbp": pnl,
        "pnlPct": _ratio(pnl, cost_basis_gbp),
        "complete": complete,
        "tradedToday": traded_today,
        "sessionDate": session_dates[-1] if session_dates else None,
        "lines": lines,
    }


def round_money(value: float) -> float:
    return round(float(value) + 1e-9, 2)


def fx_change_pct(latest, previous):
    """Fractional move in GBPUSD. None when the previous close is missing."""
    try:
        latest_value = float(latest)
        previous_value = float(previous)
    except (TypeError, ValueError):
        return None
    if previous_value == 0:
        return None
    return (latest_value - previous_value) / previous_value


def upsert_daily_point(history: dict, point: dict) -> None:
    """Keep one history point per day. A later mark on the same day replaces it."""
    points = history.setdefault("points", [])
    day = point.get("date") or str(point.get("t", ""))[:10]
    stored = dict(point)
    stored["date"] = day
    if points:
        last = points[-1]
        last_day = last.get("date") or str(last.get("t", ""))[:10]
        if last_day == day:
            points[-1] = stored
            return
    points.append(stored)


def should_record(old_fingerprint, new_fingerprint, last_point, now_iso: str, value_gbp: float) -> bool:
    """True when prices moved, the value moved, or we do not yet have a mark today."""
    if old_fingerprint is None or old_fingerprint != new_fingerprint:
        return True
    if not last_point:
        return True
    if str(last_point.get("t", ""))[:10] != now_iso[:10]:
        return True
    if abs(float(last_point.get("valueGbp", 0)) - round_money(value_gbp)) >= 0.01:
        return True
    return False


def latest_quote(daily, intraday, session_date):
    """Pick the live price and the previous session close.

    daily and intraday are ascending [{t, c}] rows. session_date is the
    exchange-local date of the last intraday bar, or None when there is no
    intraday data. When today's bar exists, the previous close is the prior
    session. When intraday is ahead of the daily bars, yesterday's daily close
    is the previous close.
    """
    if not daily:
        raise ValueError("no daily bars")
    last = daily[-1]
    if intraday and session_date == last["t"]:
        price = intraday[-1]["c"]
        prev = daily[-2]["c"] if len(daily) > 1 else price
    elif intraday and session_date and session_date > last["t"]:
        price = intraday[-1]["c"]
        prev = last["c"]
    else:
        price = last["c"]
        prev = daily[-2]["c"] if len(daily) > 1 else price
    return price, prev
