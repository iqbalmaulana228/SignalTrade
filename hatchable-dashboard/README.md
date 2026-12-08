# SignalTrade Hosted Dashboard (Hatchable)

Source snapshot: **SignalTrade Preview v28**  
Published application: https://signaltrade-preview.hatchable.site  
Snapshot date: 8 December 2026

This directory mirrors the Hatchable-hosted dashboard source. It is intentionally kept separate from the Python FastAPI scanner at the repository root because it uses Hatchable's API runtime, PostgreSQL database, and deployment pipeline.

## Structure

- `api/`: market data, paper account, paper scanner/tick, and backtest endpoints
- `lib/`: Indodax candle/pair adapter, baseline backtest engine, and Structured EMA 200 + MACD strategy
- `migrations/`: Paper Trading account, tick-monitor, and multi-pair portfolio schema
- `public/`: dashboard pages, styles, browser logic, and vendored Lightweight Charts

## Included functionality

- Dynamic IDR market discovery from Indodax pair metadata
- Historical OHLC retrieval, including paginated longer timeframe requests
- Backtest modes for baseline and experimental Structured EMA 200 4H + MACD 12/26/9
- Buy fee, sell fee, and per-side slippage modeling
- Four-market Paper Trading workspace with independent chart/position state and shared virtual balance
- Live market monitor and strategy configuration interface

## Strategy research status

The Structured EMA 200 + MACD strategy is experimental. Its reported win-rate claims from external tests are not assumed to transfer to Indodax. Backtests must be judged using actual sample coverage, closed-trade count, net return after costs, profit factor, and drawdown. In the Dec 8, 2026 sample check, BTCIDR on 30m over 90 days generated only three completed trades and a negative net result; that is not sufficient evidence of an edge.

## Execution safety

- Paper Trading is simulated and does not send exchange orders.
- The Live Trade interface is a market/configuration workspace only.
- Live BUY/SELL execution remains locked.
- No Indodax private API key, secret, Telegram credential, or hosted database credential is included in this source snapshot.
- Do not add exchange credentials to source files, browser storage, or Git.

## Deployment

This folder is a source mirror, not a standalone FastAPI sub-application. To redeploy it, copy the contents of this directory into the root of the matching Hatchable project while preserving the `api/`, `lib/`, `migrations/`, and `public/` paths, then run the project's normal validation and deployment workflow.

The Python application at the repository root is unchanged and continues to run separately.
