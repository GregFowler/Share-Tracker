# Share Tracker

A static demo that tracks sample share holdings. GitHub Pages serves this repository from the root of `main`:

https://gregfowler.github.io/Share-Tracker/

There is no build step and no API key. The page is plain HTML, CSS, and JavaScript. A GitHub Action fetches prices from Yahoo Finance with `yfinance` and commits them back to the repo. The open page reloads those files every 60 seconds.

The figures in `holdings.json` are sample holdings for illustration only. They are not a record of anyone's account, and the page is not financial advice.

On a landscape screen the page is one dashboard: totals in a top bar, the value chart on the left, and the sample holdings on the right. A holding opens in an overlay. A narrow window stacks those regions and scrolls.

## Edit holdings

`holdings.json` is the portfolio. Each holding has:

- `symbol` — the Yahoo Finance ticker
- `name` — the label on the tile
- `shares` — how many shares are in the holding
- `costBasisGbp` — approximate cost in pounds

Cash is the last entry. Set `"cash": true`. For cash, `shares` is the pound balance, and `costBasisGbp` should match it so cash shows no profit or loss.

Buying more of an existing holding: add the new shares, and add the amount paid in pounds to `costBasisGbp`.

Selling part of a holding: take the shares off, and take the same fraction off the cost.

```text
average = costBasisGbp / shares
costBasisGbp = costBasisGbp - sold * average
shares = shares - sold
```

Selling all of a holding: delete its object. A new company is a new object. Commit the file to `main`. The next price run reads it. In US market hours that is usually within a few minutes, plus any delay before GitHub starts the job. The workflow can also be started from the Actions tab (Update prices → Run workflow), or locally:

```bash
pip install -r requirements.txt
python scripts/update_prices.py
```

## Tickers

Checked on 11 December 2026. All five symbols in the sample holdings resolve on Yahoo Finance to these companies. `SPCX` and `HELP` are the right tickers, so nothing was remapped.

| Symbol | Yahoo listing | Sample reference price | Yahoo while checking |
| --- | --- | --- | --- |
| SPCX | Space Exploration Technologies Corp. (SpaceX) | $140.98 | $142.09 |
| NVDA | NVIDIA | $125.30 | $125.49 |
| HELP | Helus Pharma Inc. | $7.77 | $7.72 |
| IREN | IREN Limited (formerly Iris Energy) | $12.61 | $12.67 |
| ASTS | AST SpaceMobile, Inc. | $24.33 | $24.39 |

The sample sterling marks used for that check were £11,585.86, £6,143.04, £127.36, £123.79 and £42.71, plus £0.08 cash, totalling £18,022.84. Those implied about 1.295 dollars to the pound. During the check the live rate was about 1.293 and the demo portfolio was about £18,159. The difference is the morning's move in the shares (mostly SpaceX) and the pound. Yahoo will not match another published mark to the penny.

## How the schedule works

`.github/workflows/update-prices.yml` runs `scripts/update_prices.py`.

- Every 5 minutes from 14:00 to 21:30 UTC, Monday to Friday. That covers the US cash session in winter (14:30–21:00 UTC) with a short buffer. In summer the US open is 13:30 UTC, so the first half hour is picked up at 14:00.
- Every day at 22:15 UTC, including weekends, so a total is still recorded if the intraday runs were skipped.
- By hand, with `workflow_dispatch`.

GitHub-hosted cron jobs often start a few minutes late, and a busy spell can skip a scheduled run. The daily job is the backstop. Runs share the `update-prices` concurrency group, so a second run waits instead of committing at the same time.

For each symbol the script stores the latest price, today's 5-minute bars, and up to a year of daily closes (or as far back as Yahoo has them — SpaceX only from its 12 June 2026 listing). It also stores `GBPUSD=X`. It writes `data/prices.json` and appends the sterling total to `data/history/value.json`. If the market data is unchanged and today's total is already on file, it leaves both files alone. The workflow commits with the default `GITHUB_TOKEN` only when those files have changed.

## What the numbers mean

Sterling value is `shares × dollar price / GBPUSD`. Cash is already in pounds.

Today's change is today's sterling value minus yesterday's close, converted at yesterday's pound rate, so a move in the pound is included. The percentage under the dollar price on each tile is just the share's own move.

Profit / loss is the current sterling value minus `costBasisGbp`. The sample costs are the figures dated 11 December 2026.

The chart prices the current sample holdings at older prices. It starts on the first day every current holding has a price, which is SpaceX's first session, 12 June 2026. It is not a history of cash paid in. `data/history/value.json` is the total saved each time the updater recorded a new mark.

The page shows the update time in UK time. Prices can be about 15 minutes behind the market.

## Local preview

```bash
python3 -m http.server 8000
```

Open http://localhost:8000. The page fetches the JSON files, so opening `index.html` as a file will not load them.

## Tests

```bash
node --test
pip install pytest
pytest
```

The value, day-change, and profit calculations are checked in JavaScript, which is what the page runs, and in Python, which is what the workflow stores.

GitHub Pages for this repo deploys the `main` branch root. `.nojekyll` stops Pages from running the files through Jekyll.
