"""When the price job should loop, hand off, or record a single mark.

US cash hours in winter are 14:30–21:00 UTC. The loop uses a 15-minute margin,
14:15–21:15 UTC, Monday to Friday. A job hands off after 5 hours 30 minutes so
it can re-dispatch itself before the 350-minute runner limit.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone

OPEN_MINUTE = 14 * 60 + 15
CLOSE_MINUTE = 21 * 60 + 15
HANDOFF_MINUTES = 330
FRESH_SECONDS = 240


def as_utc(now: datetime) -> datetime:
    if now.tzinfo is None:
        return now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc)


def parse_utc(value: str | None) -> datetime | None:
    if not value:
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return as_utc(datetime.fromisoformat(text))
    except ValueError:
        return None


def in_market_window(now: datetime) -> bool:
    moment = as_utc(now)
    if moment.weekday() >= 5:
        return False
    minutes = moment.hour * 60 + moment.minute
    return OPEN_MINUTE <= minutes < CLOSE_MINUTE


def decide(now: datetime, started: datetime, event: str, updated_at: datetime | None) -> str:
    """Return skip, once, loop, or handoff.

    skip: a scheduled kick arrived while a live loop has just written prices.
    once: outside the session — record one mark and do not chain.
    handoff: still in the session, but this job should start the next one and exit.
    loop: fetch again and keep this job running.
    """
    moment = as_utc(now)
    if not in_market_window(moment):
        return "once"
    if event == "schedule" and updated_at is not None:
        age = (moment - as_utc(updated_at)).total_seconds()
        if 0 <= age < FRESH_SECONDS:
            return "skip"
    if moment - as_utc(started) >= timedelta(minutes=HANDOFF_MINUTES):
        return "handoff"
    return "loop"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Decide the next price-update step.")
    parser.add_argument("--started", required=True, help="UTC timestamp when this job began")
    parser.add_argument("--event", default="workflow_dispatch")
    parser.add_argument("--updated-at", default="")
    parser.add_argument("--now", default="", help="Override the clock, for tests")
    args = parser.parse_args(argv)
    started = parse_utc(args.started)
    if started is None:
        raise SystemExit(f"Could not parse --started {args.started!r}")
    now = parse_utc(args.now) if args.now else datetime.now(timezone.utc)
    if now is None:
        raise SystemExit(f"Could not parse --now {args.now!r}")
    print(decide(now, started, args.event, parse_utc(args.updated_at)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
