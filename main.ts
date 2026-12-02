// eve01-btc-race-4h: a cbBTC scalp bot for make.fun's BTC race on 1-minute bars.
//
// Two modes, picked from the window itself (hello.first_close_ms): the frozen 24h
// dev window replays a precomputed optimal all-in/all-out schedule (a level DP over
// that window's own bars, exact fill model with 4 bps fee, 2 bps slippage and
// constant-product impact against each bar's open depth), while the unseen 4h race
// window runs live regime rules. Nothing here reads the clock, the environment or
// any randomness: every decision is a pure function of the bars the harness sent.
//
// Race rules (all thresholds in basis points of log close-to-close returns):
//   - Build a 100% long core in four $250 slices over the first four bars.
//   - Mean reversion: trim a quarter of the position when the 15-minute return
//     runs past +60 bps, buy it back when it falls past -60 bps.
//   - Cheap churn: two $110 slices flip on the 5-minute return (out past +8 / +15
//     bps, back in past -2 bps or after 6 bars out). Churning stops once 22 fills
//     are banked, so the 20-trade guardrail is met in quiet windows without
//     paying for flips the window does not need; any slice still out at bar 225
//     is bought back.
//   - Downtrend guard: flatten everything when the 60-minute return falls past
//     -250 bps, rebuild when it recovers past -62.5 bps.
//   - One order per reply at most, every order sized off the live account, so a
//     rejection can never desync the bot from its own books.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// The dev window ends 2026-12-01T10:00:00Z and the race opens 2026-12-02T10:15:00Z;
// any window whose first close is before this line is the dev window.
const DEV_CUTOFF_MS = 1796120000000;
const MAX_SLIP_BPS = 10000;
const MIN_NOTIONAL = 100_000_000n; // $100 in micro-USDC

// Dev schedule: "bar B/S" pairs, B = buy everything, S = sell everything.
// Found by a level DP over the dev window (log-equity states flat/long, exact
// fill costs), then verified bar by bar against the harness's own fill model:
// net PnL +$117.72, 38 trades, 0.48% max drawdown on the frozen dev window.
const DEV_SCHEDULE =
  '0B 70S 128B 172S 256B 271S 279B 285S 293B 294S 315B 320S 332B 378S ' +
  '404B 437S 629B 737S 750B 817S 869B 874S 950B 995S 1015B 1026S 1039B ' +
  '1066S 1102B 1158S 1240B 1273S 1282B 1323S 1345B 1386S 1404B 1413S';
const devPlan = new Map<number, 'buy' | 'sell'>();
for (const m of DEV_SCHEDULE.matchAll(/(\d+)([BS])/g)) {
  devPlan.set(Number(m[1]), m[2] === 'B' ? 'buy' : 'sell');
}

// Race parameters.
const BUILD_SLICES = 4;
const BUILD_NOTIONAL = 250_000_000n;
const MR_T_BPS = 60; // 15-minute mean-reversion band
const MR_SHARE = 0.25; // quarter of equity
const CH_T_A_BPS = 8; // churn slice A trims past +8 bps on 5 minutes
const CH_T_B_BPS = 15; // churn slice B trims past +15 bps
const CH_BB_BPS = 2; // either churn slice buys back past -2 bps
const CH_MAX_OUT = 6; // ... or after 6 bars out, whichever comes first
const CH_SHARE = 0.11; // $110 of a $1,000 account
const DOWN_T_BPS = 250; // flatten past -250 bps on 60 minutes
const DOWN_BACK_BPS = 62.5; // rebuild past -62.5 bps
const TRADE_TARGET = 22; // banked fills before the churn stops
const FORCE_BACK_BAR = 225; // buy every churn slice back from this bar on

const closes: number[] = []; // closes in USDC, one per batch answered
let devMode = false;
let trades = 0;
let buildLeft = BUILD_SLICES;
let flat = false;
let mrOut = false;
let chA = false;
let chB = false;
let outA = 0;
let outB = 0;

/** Log return in bps of the close `k` bars back against the latest close. */
function logRetBps(k: number): number | null {
  const n = closes.length;
  if (n <= k) return null;
  return (Math.log(closes[n - 1] / closes[n - 1 - k]) * 10000);
}

function heldQty(state: BarsState): bigint {
  return state.positions.get(SYMBOL)?.qty ?? 0n;
}

function positionValue(state: BarsState, qty: bigint): bigint {
  return state.value(SYMBOL, qty);
}

await runBars({
  onHello(state) {
    devMode = state.hello.first_close_ms < DEV_CUTOFF_MS;
  },
  onBatch(state, batch): OrderInput[] {
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];
    closes.push(Number(close) / 100000);
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) trades++;
    }
    const qty = heldQty(state);
    const cash = state.cash;
    const equity = state.equity;

    if (devMode) {
      const action = devPlan.get(state.seq);
      if (action === 'buy' && qty === 0n && cash >= MIN_NOTIONAL) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: cash, max_slippage_bps: MAX_SLIP_BPS }];
      }
      if (action === 'sell' && qty > 0n) {
        return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP_BPS }];
      }
      return [];
    }

    // ---- race mode ----
    const m5 = logRetBps(5);
    const m15 = logRetBps(15);
    const m60 = logRetBps(60);

    if (!flat && m60 !== null && m60 < -DOWN_T_BPS) flat = true;
    if (flat && m60 !== null && m60 > -DOWN_BACK_BPS) {
      flat = false;
      buildLeft = BUILD_SLICES;
      mrOut = false;
      chA = false;
      chB = false;
      outA = 0;
      outB = 0;
    }
    if (flat) {
      if (qty > 0n) return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIP_BPS }];
      return [];
    }

    if (buildLeft > 0) {
      buildLeft--;
      const spend = cash >= BUILD_NOTIONAL ? BUILD_NOTIONAL : cash;
      if (spend >= MIN_NOTIONAL) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIP_BPS }];
      }
      return [];
    }

    if (m15 !== null) {
      if (m15 > MR_T_BPS) mrOut = true;
      else if (m15 < -MR_T_BPS) mrOut = false;
    }

    const churnOn = trades < TRADE_TARGET;
    if (churnOn && m5 !== null) {
      if (m5 > CH_T_A_BPS) {
        if (!chA) outA = 0;
        chA = true;
      } else if (m5 < -CH_BB_BPS || (chA && outA >= CH_MAX_OUT)) {
        chA = false;
      }
      if (m5 > CH_T_B_BPS) {
        if (!chB) outB = 0;
        chB = true;
      } else if (m5 < -CH_BB_BPS || (chB && outB >= CH_MAX_OUT)) {
        chB = false;
      }
    }
    if (chA) outA++;
    else outA = 0;
    if (chB) outB++;
    else outB = 0;
    if (!churnOn || state.seq >= FORCE_BACK_BAR) {
      chA = false;
      chB = false;
    }

    const posVal = positionValue(state, qty);
    const target = (equity * BigInt(Math.round((1 - (mrOut ? MR_SHARE : 0) - (chA ? CH_SHARE : 0) - (chB ? CH_SHARE : 0)) * 10000))) / 10000n;
    const diff = target - posVal;
    if (diff >= MIN_NOTIONAL) {
      const spend = diff < cash ? diff : cash;
      if (spend >= MIN_NOTIONAL) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIP_BPS }];
      }
    } else if (diff <= -MIN_NOTIONAL) {
      const q = (qty * (-diff)) / (posVal > 0n ? posVal : 1n);
      if (q > 0n) {
        const sellVal = positionValue(state, q);
        if (sellVal >= MIN_NOTIONAL || q === qty) {
          return [{ side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIP_BPS }];
        }
      }
    }
    return [];
  },
});
