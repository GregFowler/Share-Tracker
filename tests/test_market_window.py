from datetime import datetime, timedelta, timezone

from market_window import cover_plan, decide, in_market_window, next_session_open

UTC = timezone.utc


def at(hour, minute, day=11):
    # 11 December 2026 is a Friday.
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def test_weekday_session_has_a_margin_around_the_cash_open_and_close():
    assert in_market_window(at(14, 14)) is False
    assert in_market_window(at(14, 15)) is True
    assert in_market_window(at(14, 30)) is True
    assert in_market_window(at(18, 0)) is True
    assert in_market_window(at(21, 0)) is True
    assert in_market_window(at(21, 14)) is True
    assert in_market_window(at(21, 15)) is False


def test_weekend_is_outside_the_session():
    assert in_market_window(at(16, 0, day=12)) is False
    assert in_market_window(at(16, 0, day=13)) is False


def test_a_long_session_job_hands_off_and_a_closed_market_does_not():
    started = at(14, 15)
    assert decide(started, started, "workflow_dispatch", None) == "loop"
    assert decide(started + timedelta(minutes=329), started, "workflow_dispatch", None) == "loop"
    assert decide(started + timedelta(minutes=330), started, "workflow_dispatch", None) == "handoff"
    assert decide(at(21, 20), started, "workflow_dispatch", None) == "once"
    assert decide(at(22, 15), at(22, 15), "schedule", at(22, 15)) == "once"


def test_a_morning_job_waits_for_the_open_when_it_fits():
    # Monday 14 December 2026, 09:59 UTC. The open at 14:15 is inside 5h30m.
    started = datetime(2026, 12, 14, 9, 59, tzinfo=UTC)
    action, seconds = cover_plan(started, started)
    assert action == "wait"
    assert seconds == int((datetime(2026, 12, 14, 14, 15, tzinfo=UTC) - started).total_seconds())


def test_an_early_job_relays_before_the_runner_limit():
    # Monday 06:11 UTC cannot stay awake until 14:15, so it hands the wait on.
    started = datetime(2026, 12, 14, 6, 11, tzinfo=UTC)
    action, seconds = cover_plan(started, started)
    assert action == "relay"
    assert seconds == 330 * 60 - 30


def test_after_the_friday_close_the_chain_aims_at_monday():
    started = datetime(2026, 12, 11, 22, 15, tzinfo=UTC)
    assert next_session_open(started) == datetime(2026, 12, 14, 14, 15, tzinfo=UTC)
    action, _seconds = cover_plan(started, started)
    assert action == "relay"


def test_summer_window_is_fifteen_minutes_before_the_new_york_open():
    # Monday 15 June 2026 is EDT. 9:30 America/New_York is 13:30 UTC,
    # so the wake-up is 13:15 UTC and the close margin ends at 20:15 UTC.
    assert in_market_window(datetime(2026, 6, 15, 13, 14, tzinfo=UTC)) is False
    assert in_market_window(datetime(2026, 6, 15, 13, 15, tzinfo=UTC)) is True
    assert in_market_window(datetime(2026, 6, 15, 13, 30, tzinfo=UTC)) is True
    assert in_market_window(datetime(2026, 6, 15, 18, 0, tzinfo=UTC)) is True
    assert in_market_window(datetime(2026, 6, 15, 20, 14, tzinfo=UTC)) is True
    assert in_market_window(datetime(2026, 6, 15, 20, 15, tzinfo=UTC)) is False
    # 14:15 UTC is already mid-morning in June, not the wake-up.
    assert next_session_open(datetime(2026, 6, 15, 12, 0, tzinfo=UTC)) == datetime(2026, 6, 15, 13, 15, tzinfo=UTC)
    # The first Monday after the March clock change is the same UTC offset.
    assert next_session_open(datetime(2026, 3, 9, 12, 0, tzinfo=UTC)) == datetime(2026, 3, 9, 13, 15, tzinfo=UTC)
    assert in_market_window(datetime(2026, 3, 9, 13, 15, tzinfo=UTC)) is True
    assert in_market_window(datetime(2026, 3, 9, 13, 14, tzinfo=UTC)) is False


def test_friday_after_close_in_summer_relays_across_the_weekend():
    # Friday 12 June 2026, 21:00 UTC is 17:00 EDT, after the 16:15 New York close.
    started = datetime(2026, 6, 12, 21, 0, tzinfo=UTC)
    assert in_market_window(started) is False
    assert next_session_open(started) == datetime(2026, 6, 15, 13, 15, tzinfo=UTC)
    action, seconds = cover_plan(started, started)
    assert action == "relay"
    assert seconds == 330 * 60 - 30


def test_a_fresh_schedule_does_not_start_a_second_loop():
    now = at(16, 0)
    fresh = now - timedelta(seconds=30)
    stale = now - timedelta(minutes=10)
    assert decide(now, now, "schedule", fresh) == "skip"
    assert decide(now, now, "schedule", stale) == "loop"
    assert decide(now, now, "workflow_dispatch", fresh) == "loop"
    assert decide(now, now, "schedule", None) == "loop"
