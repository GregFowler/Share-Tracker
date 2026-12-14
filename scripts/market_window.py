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


def next_session_open(now: datetime) -> datetime:
    """Next 14:15 UTC on a weekday, which is when the price loop should be awake."""
    moment = as_utc(now).replace(microsecond=0)
    opening = moment.replace(hour=14, minute=15, second=0, microsecond=0)
    if moment.weekday() < 5 and moment < opening:
        return opening
    nxt = (moment + timedelta(days=1)).replace(hour=14, minute=15, second=0, microsecond=0)
    while nxt.weekday() >= 5:
        nxt += timedelta(days=1)
    return nxt


def cover_plan(now: datetime, started: datetime) -> tuple[str, int]:
    """How a job that is outside the cash window stays alive until the next open.

    wait: sleep this many seconds. The open then fits in this job, so it can loop.
    relay: sleep this many seconds, start the next job, and exit. The open is
    further away than the 5h30m handoff, so this job must not try to span it.
    """
    moment = as_utc(now)
    if in_market_window(moment):
        return "loop", 0
    opens = next_session_open(moment)
    gap = max(int((opens - moment).total_seconds()), 0)
    remain = int((as_utc(started) + timedelta(minutes=HANDOFF_MINUTES) - moment).total_seconds())
    if gap + 90 <= remain:
        return "wait", gap
    return "relay", max(remain - 30, 0)


def decide(now: datetime, started: datetime, event: str, updated_at: datetime | None) -> str:
    """Return skip, once, loop, or handoff.

    skip: a scheduled kick arrived while a live loop has just written prices.
    once: outside the session — record one mark, then wait or relay toward the next open.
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
    parser.add_argument("--plan", default="", help="Set to 'cover' to print how to wait for the open")
    args = parser.parse_args(argv)
    started = parse_utc(args.started)
    if started is None:
        raise SystemExit(f"Could not parse --started {args.started!r}")
    now = parse_utc(args.now) if args.now else datetime.now(timezone.utc)
    if now is None:
        raise SystemExit(f"Could not parse --now {args.now!r}")
    if args.plan == "cover":
        action, seconds = cover_plan(now, started)
        print(f"{action} {seconds}")
        return 0
    print(decide(now, started, args.event, parse_utc(args.updated_at)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
