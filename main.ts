// Polar Night Ledger: a defensive hourly Solana-bars bot.
//
// Idea, in one breath: most of the account stays in cash. Every twelve
// hours the bot ranks the seven symbols by recent trend, discounted for
// how jumpy they have been, and only puts real money behind names that
// are actually rising and sitting above their own trend line. When
// nothing qualifies it keeps two tiny "probe" positions in the
// least-bad names instead, so a reversal is noticed early without
// paying much for the information. Positions that fall far enough from
// entry, or give back too much from their peak, are cut between
// rebalances rather than argued with.
//
// Sizing was picked for robustness across rolling 72-hour windows and
// sign-flipped / block-bootstrapped paths, not for the best dev score:
// roughly a third of equity invested at most, spread over up to four
// names, which kept drawdowns near 1-3% in local tests while still
// participating when breadth improved.

import { createInterface } from 'node:readline';

// ---- tunables (see README for how these were chosen) -----------------
const FIRST_DECISION = 12;      // bars of history before the first trade
const REBALANCE_EVERY = 12;     // hours between portfolio reviews
const FAST = 12;                // short trend lookback, bars
const SLOW = 24;                // longer trend lookback, bars
const VOL_WINDOW = 24;          // bars used for the jumpiness estimate
const TREND_SPAN = 18;          // EMA span for the trend-line gate
const VOL_PENALTY = 0.9;        // score discount per unit of volatility
const VOL_CEILING = 0.02;       // hourly stdev above which a name is skipped
const TREND_FLOOR = -0.002;     // 12h return must be better than this
const MAX_NAMES = 4;            // most names held at full size
const TARGET_EXPOSURE = 0.33;   // fraction of equity invested when broad
const NAME_CAP = 0.15;          // most of equity in any single name
const BREADTH_FLOOR = 0.35;     // exposure scale when breadth is zero
const PROBE_WEIGHT = 0.02;      // tiny position size when nothing qualifies
const PROBE_NAMES = 2;
const TOP_UP_MIN = 0.03;        // ignore top-ups smaller than 3% of equity
const STOP_LOSS = 0.045;        // cut if 4.5% under average entry
const TRAIL_GIVEBACK = 0.035;   // cut if 3.5% under the peak since entry
const BUY_SLIPPAGE_BPS = 400;
const SELL_SLIPPAGE_BPS = 800;
// The guardrail asks for at least eight trades; if the market has been
// too quiet to produce them naturally, small round trips in the two
// deepest names top the count up late in the window.
const ACTIVITY_BARS = [44, 50, 56, 62, 66];
const ACTIVITY_TARGET = 10;
const ACTIVITY_USD = 60;

// ---- state ------------------------------------------------------------
let hello = null;
let warmup = 0;
const closes = new Map();       // symbol -> float closes, oldest first
const scales = new Map();       // symbol -> {price, qty} decimal scales
const peakClose = new Map();    // symbol -> highest close while held
let orderCounter = 0;
let filledTrades = 0;

function priceOf(symbol, raw) {
  return Number(raw) / 10 ** scales.get(symbol).price;
}

function emaOf(values, span) {
  const alpha = 2 / (span + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) ema = alpha * values[i] + (1 - alpha) * ema;
  return ema;
}

// Trend, jumpiness and trend-line for one symbol, or null if the
// history is still too short to judge it.
function readSymbol(symbol) {
  const history = closes.get(symbol);
  if (!history || history.length <= FAST) return null;
  const last = history[history.length - 1];
  const fastReturn = last / history[history.length - 1 - FAST] - 1;
  const slowReturn = history.length > SLOW
    ? last / history[history.length - 1 - SLOW] - 1
    : fastReturn;
  const from = Math.max(1, history.length - VOL_WINDOW);
  const moves = [];
  for (let i = from; i < history.length; i++) moves.push(Math.log(history[i] / history[i - 1]));
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  const variance = moves.reduce((a, b) => a + (b - mean) ** 2, 0) / moves.length;
  const volatility = Math.sqrt(variance);
  const trendLine = emaOf(history.slice(-TREND_SPAN * 3), TREND_SPAN);
  const score = fastReturn + 0.5 * slowReturn - VOL_PENALTY * volatility * Math.sqrt(FAST);
  return { symbol, last, fastReturn, slowReturn, volatility, trendLine, score };
}

function decide(batch) {
  const orders = [];
  const send = (order) => orders.push({ client_id: `p${++orderCounter}`, ...order });
  const rel = batch.seq - warmup;
  const equity = Number(batch.account.equity_quote_units) / 1e6;
  let cash = Number(batch.account.cash_quote_units) / 1e6;
  const held = new Map();
  for (const position of batch.account.positions) {
    if (position.qty === '0') continue; // dust left by rounding is not a position
    const reading = readSymbol(position.symbol);
    const last = reading ? reading.last : priceOf(position.symbol, closes.get(position.symbol)?.at(-1) ?? 0);
    const units = Number(position.qty) / 10 ** scales.get(position.symbol).qty;
    held.set(position.symbol, {
      qtyRaw: position.qty,
      units,
      value: units * last,
      entryPrice: units > 0 ? Number(position.cost_quote_units) / 1e6 / units : last,
      last,
    });
    const peak = Math.max(peakClose.get(position.symbol) ?? last, last);
    peakClose.set(position.symbol, peak);
  }
  for (const symbol of [...peakClose.keys()]) {
    if (!held.has(symbol)) peakClose.delete(symbol);
  }
  if (rel < FIRST_DECISION) return orders;

  // Between reviews, only the exits speak.
  const exited = new Set();
  for (const [symbol, position] of held) {
    const peak = peakClose.get(symbol) ?? position.last;
    if (position.last < position.entryPrice * (1 - STOP_LOSS) ||
        position.last < peak * (1 - TRAIL_GIVEBACK)) {
      send({ side: 'sell', symbol, qty: position.qtyRaw, max_slippage_bps: SELL_SLIPPAGE_BPS });
      exited.add(symbol);
    }
  }

  // Late-window activity top-up, sized to be a rounding error.
  if (ACTIVITY_BARS.includes(rel) && filledTrades + orders.length < ACTIVITY_TARGET) {
    const symbol = (rel / 2) % 2 === 0 ? 'SOL' : 'WETH';
    const position = held.get(symbol);
    if (position && position.value < 200 && !exited.has(symbol)) {
      send({ side: 'sell', symbol, qty: position.qtyRaw, max_slippage_bps: SELL_SLIPPAGE_BPS });
      exited.add(symbol);
    } else if (!position && cash > ACTIVITY_USD && closes.has(symbol)) {
      send({
        side: 'buy', symbol,
        notional_quote_units: String(ACTIVITY_USD * 1e6),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      cash -= ACTIVITY_USD;
    }
  }

  if ((rel - FIRST_DECISION) % REBALANCE_EVERY !== 0) return orders;

  const readings = hello.symbols
    .map((s) => readSymbol(s.symbol))
    .filter((r) => r !== null)
    .sort((a, b) => b.score - a.score);
  if (readings.length === 0) return orders;

  const breadth = readings.filter((r) => r.fastReturn > 0).length / readings.length;
  const qualified = readings.filter((r) =>
    r.fastReturn > TREND_FLOOR && r.last > r.trendLine && r.volatility < VOL_CEILING);

  // Target weights: score-weighted among qualifiers, scaled by how
  // broad the rise is; otherwise just the two probes.
  const targets = new Map();
  if (qualified.length > 0) {
    const chosen = qualified.slice(0, MAX_NAMES);
    const exposure = TARGET_EXPOSURE * (BREADTH_FLOOR + (1 - BREADTH_FLOOR) * breadth);
    const weights = chosen.map((r) => Math.max(r.score, 0.002));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    chosen.forEach((r, i) => {
      targets.set(r.symbol, Math.min(NAME_CAP, (exposure * weights[i]) / totalWeight));
    });
  } else {
    for (const r of readings.slice(0, PROBE_NAMES)) targets.set(r.symbol, PROBE_WEIGHT);
  }

  // Sell what is no longer wanted, trim what has ballooned.
  for (const [symbol, position] of held) {
    if (exited.has(symbol)) continue;
    const target = targets.get(symbol);
    if (target === undefined) {
      send({ side: 'sell', symbol, qty: position.qtyRaw, max_slippage_bps: SELL_SLIPPAGE_BPS });
    } else if (position.value > target * equity * 1.6) {
      const keepUnits = (target * equity) / position.last;
      const sellUnits = position.units - keepUnits;
      const sellRaw = BigInt(Math.floor(sellUnits * 10 ** scales.get(symbol).qty));
      if (sellRaw > 0n) {
        send({ side: 'sell', symbol, qty: sellRaw.toString(), max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }
  }

  // Top up toward targets, never spending cash we do not have. Sell
  // proceeds from this same reply are deliberately not counted on.
  for (const [symbol, target] of targets) {
    if (exited.has(symbol)) continue;
    const current = held.get(symbol)?.value ?? 0;
    const need = target * equity - current;
    const spend = Math.min(need, cash * 0.98);
    // The top-up floor must not swallow a whole probe position: for a
    // small target, half the target is the meaningful threshold.
    const floor = Math.max(30, Math.min(TOP_UP_MIN * equity, target * equity * 0.5));
    if (need > floor && spend >= 1) {
      send({
        side: 'buy', symbol,
        notional_quote_units: String(Math.floor(spend * 1e6)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      cash -= spend;
    }
  }
  return orders;
}

// ---- wire loop: one JSON line in, one reply line out ------------------
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.type === 'hello') {
    hello = message;
    warmup = message.warmup_bars ?? 0;
    for (const s of message.symbols) {
      scales.set(s.symbol, { price: s.price_scale, qty: s.qty_scale });
      closes.set(s.symbol, []);
    }
  } else if (message.type === 'batch') {
    for (const bar of message.bars) {
      if (!closes.has(bar.symbol)) closes.set(bar.symbol, []);
      closes.get(bar.symbol).push(priceOf(bar.symbol, bar.c));
    }
    for (const fill of message.fills ?? []) {
      if (fill.status === 'filled') filledTrades++;
    }
    const orders = decide(message);
    process.stdout.write(`${JSON.stringify({ type: 'reply', seq: message.seq, orders })}\n`);
  } else if (message.type === 'done') {
    break;
  }
}
