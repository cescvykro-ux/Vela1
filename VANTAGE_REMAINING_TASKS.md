# VANTAGE remaining tasks

The inventory (`VANTAGE_FEATURE_INVENTORY.md`) lists what exists; this file lists what is left.
Items are ordered by what unblocks the most.

## Surface what the library already has

Each of these is implemented and tested in the library but unreachable from the terminal. See
the gap register in `VANTAGE_FEATURE_INVENTORY.md`.

- Indicator picker, presets and templates in the terminal.
- A replay control, and a Strategy Tester tab that uses it instead of describing it.
- Heatmap, compare overlay, volume profile and screenshot entry points.
- Object tree and data window (the workspace sidebar is off by default).
- Paper fills as chart marks, and modelled paper positions with an unrealised P&L.

## Panel refresh (done)

The panel now refreshes only for the active chart's own events, coalesced into one render, and
caches the nine-timeframe frames per symbol for a minute with in-flight de-duplication. The
watchlist fetches at tab open only. A chart with no bars shows the analyst's no-data state
instead of a bias fetched for that symbol elsewhere, and switching the active chart's market
clears the previous market's bias and table at once rather than at the settle refresh.

Still open from that work:

- Add a poll timer for the watchlist now that opening it no longer costs a request per chart
  event.
- Hold the first analyst paint until the active chart reports its first bars, so a cold start
  does not flash the waiting state.
- State in the bias headline which timeframes it aggregates, so a bearish bias next to a
  bullish active-chart structure does not read as a contradiction.

## Requires external credentials or services

- AI model selection, provider fallback and structured orchestration.
- News aggregation, economic calendar and source-attributed fundamental reports.
- MT5 terminal detection, telemetry and trade-journal synchronization.
- Authenticated application backend and persistent database.

## Requires a separate application or host

- Backtest execution with commission, spread and slippage models.
- Alert rules and notifications.
- Detachable host windows and multi-monitor window management.

## Safety boundary

Live order execution remains intentionally unimplemented. Broker credential storage and
automatic trade placement must not be added without an explicit separate design,
authorization and manual approval workflow.

## Manual verification still outstanding

- Mobile and tablet layouts of the terminal.
- Coinbase and Hyperliquid live providers (unit suites pass; no live network run).
