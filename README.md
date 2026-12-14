# Share Tracker

A one-screen portfolio page. GitHub Pages serves this repository from the root of `main`:

https://gregfowler.github.io/Share-Tracker/

There is no build step and no API key. The page is plain HTML, CSS, and JavaScript. A GitHub Action fetches prices from Yahoo Finance with `yfinance` and commits them back to the repo. During the US session that repeats about every 2 minutes. The open page reloads the live files every 60 seconds.

The holdings, cash, and history are rebuilt from the trades in `data/transactions.json`.

On a landscape screen the page is one dashboard: totals in a top bar, the value chart on the left, and the holdings on the right. A holding opens in an overlay. A narrow window stacks those regions and scrolls.

## Trades

`data/transactions.json` is the record of cash paid in, cash taken out, dividends, and trades. Times are GMT. The file has no name, address, or account number.

Each trade's `valueGbp` is the cash that trade moved. On these rows the commission is already inside that value, so it is not deducted again. `feesGbp` is a further cash debit. A dividend is cash received, and it is not money paid in.

`netDepositsGbp` in `holdings.json` is every top-up minus every withdrawal. The heading's profit or loss is the current value (shares plus cash) minus that figure.

To add a trade, append it and rebuild:

```bash
pip install -r requirements.txt
python scripts/backfill_history.py
```

That replays the transactions day by day from 16 June 2026, writes `data/history/value.json`, and refreshes the shares and average cost in `holdings.json`. Cost is the UK share pool: each buy adds what was paid, including fees, and a sale takes the same fraction off the remaining cost.

USD closes are divided by that day's `GBPUSD=X` close. London listings stay in pounds. If Yahoo quotes one in pence (`GBp` or `GBX`, or a close more than 20 times the trade price), the close is divided by 100. A symbol with no Yahoo history is held at its trade price between the buy and the sell. None of the symbols below needed that.

The price action does not replay history. It only replaces today's point, so the chart keeps growing after the rebuild. Run the backfill again when the trades change.

## Holdings

`holdings.json` is what the page and the price action value. Each holding has:

- `symbol` — the Yahoo Finance ticker
- `name` — the label on the tile
- `shares` — how many shares are in the holding
- `costBasisGbp` — average cost in pounds of the shares still held

Cash is the last entry. Set `"cash": true`. For cash, `shares` is the pound balance, and `costBasisGbp` should match it so cash shows no profit or loss on its own tile.

`netDepositsGbp` sits on the portfolio, next to the holdings. The phone widget reads `symbol`, `name`, `shares`, `costBasisGbp`, and `cash`. Those names stay. New fields are only added.

The open positions on 12 December 2026 were HELP 21.23332788, NVDA 63.5093758, ASTS 2.27409326, IREN 12.71684236, SPCX 106.45745541, and £0.08 cash. On 14 December 2026 another £1,000 was paid in at 19:04 GMT, taking net deposits to £20,000, and 10.17402679 NVDA shares were bought for £1,000.08 (the new deposit plus the £0.08 cash). NVDA is then 73.68340259 shares at a cost of £8,029.79, and cash is £0. History before that time still uses £19,000 paid in. From that trade on, total profit or loss is the value, including cash, minus £20,000.

## Tickers

Checked on 12 December 2026. Statement symbols map to Yahoo like this.

| Statement | Yahoo | Currency | What it is |
| --- | --- | --- | --- |
| SPCX | SPCX | USD | SpaceX |
| NVDA | NVDA | USD | NVIDIA |
| HELP | HELP | USD | Helus Pharma |
| IREN | IREN | USD | IREN Limited |
| ASTS | ASTS | USD | AST SpaceMobile |
| AVGO | AVGO | USD | Broadcom, sold |
| PRE | PRE | USD | Prenetics, sold |
| ANTA | ANTA | USD | Antalpha, sold |
| NMG | NMG | USD | Nouveau Monde Graphite, sold |
| NB | NB | USD | NioCorp, sold |
| CMPX | CMPX | USD | Compass Therapeutics, sold |
| ANVS | ANVS | USD | Annovis Bio, sold |
| SEMI | SEMI.L | GBP | iShares MSCI Global Semiconductors on the London listing. The US ticker SEMI is a different fund and does not match these trades. |
| TSLA | TSLA | USD | Tesla, sold |
| VUAG | VUAG.L | GBP | Vanguard S&P 500. Yahoo quotes it in pounds, not pence. The 12 October 2026 close was 114.36, the same figure as the trade. |

`SEMI.L` was also in pounds: its closes sit within about 20p of the trade prices. No holding was approximated.

The replayed portfolio on 12 December 2026, using Friday 11 December's close carried through Saturday, was £18,504.32. The statement's valuation that day was £18,463.28. The difference is £41.04. Each open holding's Friday close, in pounds, was a few pence above the statement mark.

## How the schedule works

`.github/workflows/update-prices.yml` runs `scripts/run_price_loop.sh`, which calls `scripts/update_prices.py`.

On a weekday, from 15 minutes before the 9:30 America/New_York open until 15 minutes after the 16:00 close, one job stays running and fetches prices about every 2 minutes. That is 14:15–21:15 UTC in winter and 13:15–20:15 UTC when the US is on daylight saving time. The job commits only when the market data or the recorded total has changed. Before each push it runs `git pull --rebase`, and it retries when that push loses a race.

A GitHub-hosted job cannot run longer than 6 hours, so this one stops itself after about 5 hours 30 minutes (`timeout-minutes: 350`). If the session is still open, it starts the next run with `gh workflow run` and exits. `GITHUB_TOKEN` can do that when the workflow has `actions: write` and `contents: write`.

Outside the window the job still records one mark, then stays awake until 15 minutes before the next 9:30 New York open when that fits in the same job. The Monday 09:59 run is an example: the open is about four hours away, so it sleeps and then loops. If the open is further away than the 5h30m handoff, it sleeps until the handoff and dispatches the next run. One job is therefore already up when the cash session starts, even when GitHub drops the cron kicks. The waiting job does not commit. After the Friday close the same chain walks toward Monday.

Cron is only a spare starter, because scheduled runs are often late or skipped:

- Every 5 minutes from 14:00 to 21:30 UTC, Monday to Friday.
- Every day at 22:15 UTC, including weekends.
- Every hour, at minute 5.

A spare run that finds prices written in the last few minutes exits, so it does not start a second loop. Runs share the `update-prices` concurrency group: one loop at a time, and a waiting run does not cancel the one that is already going.

For each symbol the script stores the latest price, today's 5-minute bars, and up to a year of daily closes (or as far back as Yahoo has them — SpaceX only from its 12 June 2026 listing). It also stores `GBPUSD=X`, including `changePct` (today's fractional move against the previous close). It writes `data/prices.json`, replaces today's point in `data/history/value.json`, and writes the daily pound rate to `data/history/fx.json`. Older portfolio days stay as the backfill wrote them. If the market data is unchanged and today's total is already on file, it leaves the files alone.

The page reads prices and history from `raw.githubusercontent.com` on `main`, with a cache-busting query, and uses the copies shipped with the site if that request fails. The dashboard does not wait for a GitHub Pages rebuild. The top bar shows the last updated time in UK time.

## What the numbers mean

Sterling value of a US listing is `shares × dollar price / GBPUSD`. London listings are already in pounds. Cash is already in pounds.

Today's change is this session's sterling value minus the previous session's close, converted at the previous session's pound rate, so a move in the pound is included. It stays at zero until that market has actually traded today: before the US open, at the weekend, and on a holiday the tiles and the heading are flat, and the page names the last close instead. The session date comes from the quote, in New York for US listings and in London for London listings and for the pound. The pound's own change is weekday-only. The percentage beside the share price is that share's move in the same session.

The heading, labelled total profit / loss, is the current value minus `netDepositsGbp`, in pounds and as a percentage of the cash paid in. On a holding tile, the share price sits beside the symbol in its own currency, with today's move underneath it: green and ▲ when up, red and ▼ when down, and no mark when the price is unchanged. The same move sits in brackets after the sterling value. Today and Today % are the sterling change since yesterday's close. A tile's profit against what was paid, in the overlay, is still that holding's value minus `costBasisGbp`. The cash tile shows the pound in dollars (`£1 = $…`), that rate's change today, and a small chart of the rate. It does not show a cash percentage. Green and red follow the figure that is printed: a percentage is coloured whenever it does not round to 0.00%, and a pound amount whenever it does not round to £0.00.

The chart's solid line is the portfolio at each day's close, from the first trade on 16 June 2026. Dots on that line sit on the axis ticks, with the value beside them, and the latest point is labelled too. Ticks are whole hours on 1D, Mondays on 1M, and the first of the month after that. The dashed line is net cash paid in, and it steps when money is added or taken out. The gap between the lines is the profit or loss. The figure beside the range buttons is how that profit changed over the selected span. `1D` is the latest session, labelled with its date when the market is closed. `1M`, `3M`, and `All` use the daily history.

The page shows the update time in UK time. Prices can be about 15 minutes behind the market.

## Files the widget reads

A separate script reads `data/prices.json`, `holdings.json`, and `data/history/value.json` from raw `main`. Existing names are kept. These fields were added:

On `holdings.json`:

- `netDepositsGbp` — cash paid in minus cash taken out, for the portfolio as it stands

On each point in `data/history/value.json` (one point per day; the price update replaces today):

- `t`, `valueGbp`, `pnlGbp`, `dayChangeGbp` — same names as before. `pnlGbp` is still value minus the average cost of the shares still held. On the live point, `dayChangeGbp` is still today's market move.
- `date` — `YYYY-MM-DD`
- `value` — the same number as `valueGbp`
- `netDeposits` — cash paid in minus cash taken out, up to that day
- `totalPnlGbp` — `valueGbp` minus `netDeposits`. This is the heading's profit or loss.
- `cashGbp` — cash balance that day

On `prices.json`, inside `fx` (existing `gbpUsd`, `previousClose`, `daily`, and `intraday` stay):

- `changePct` — `(gbpUsd - previousClose) / previousClose`

`data/history/fx.json` is the daily pound rate, `{ t, gbpUsd }`, one close per day. The phone widget does not need it.

## Local preview

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. The page fetches the JSON files, so opening `index.html` as a file will not load them. Prices and history come from the raw `main` copies first, then from this folder.

## Tests

```bash
node --test
pip install pytest
pytest
```

The value, day-change, and profit calculations are checked in JavaScript, which is what the page runs, and in Python, which is what the workflow stores. The trade replay (cash, deposits, average cost, and the history fields) is checked without calling Yahoo.

GitHub Pages for this repo deploys the `main` branch root. `.nojekyll` stops Pages from running the files through Jekyll.
