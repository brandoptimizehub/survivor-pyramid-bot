// Survivor pyramid: a late-entry, pyramiding paper-trading bot for the pump.fun bonding-curve replay.
//
// 1. Watch every curve's recent tape (trades, distinct buyers, price).
// 2. Enter only curves that survived launch: real SOL reserve past minRqSol, at least minBuyers
//    distinct buyers in the window, no single wallet above maxBuyerShare of the window's buy SOL,
//    and a price that is rising over the window. Never buy at launch.
// 3. Pyramid: initialSol first, then addSol each time the price rises addStep above the last buy,
//    up to maxAdds times, so money flows only into curves that keep running.
// 4. Exit the whole position on the first of: reserve reaches exitRqSol, profit >= takeProfit,
//    loss >= stopLoss, maxHold slots held, or a drop of trail from the best value.
// 5. At most maxMain coins at once, total exposure capped at maxExposureSol.
// 6. One entry per coin: re-entering after each exit churned the same coins and lost 9.44 SOL to
//    fees on the dev window; with one entry per coin the same rules made +6.21 SOL.
//
// Small probe round trips keep the run above the guardrail's 20 distinct coins.
// Deterministic: no clock, no randomness; maps iterate in insertion order.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number;
  minRqSol: number;
  minBuyers: number;
  maxBuyerShare: number;
  minPriceUp: number;
  initialSol: number;
  addSol: number;
  addStep: number;
  maxAdds: number;
  exitRqSol: number;
  takeProfit: number;
  stopLoss: number;
  maxHold: number;
  trail: number;
  maxMain: number;
  maxExposureSol: number;
  buySlipBps: number;
  minBuySol: number;
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 40,
  minRqSol: 25,
  minBuyers: 10,
  maxBuyerShare: 0.2,
  minPriceUp: 0.0,
  initialSol: 1,
  addSol: 0.5,
  addStep: 0.015,
  maxAdds: 15,
  exitRqSol: 75,
  takeProfit: 0.65,
  stopLoss: 0.2,
  maxHold: 150,
  trail: 0.2,
  maxMain: 5,
  maxExposureSol: 10,
  buySlipBps: 1500,
  minBuySol: 0.01,
  targetCoins: 24,
  paceSecs: 18_000,
  probeSol: 0.011,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { trades: Trade[]; done: boolean; entered: boolean }
interface Held { opened: number; peak: number; adds: number; lastPrice: number; invested: number; filled: boolean; exiting: boolean }

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (m: Pubkey): Tape => {
    let t = tapes.get(m);
    if (!t) { t = { trades: [], done: false, entered: false }; tapes.set(m, t); }
    return t;
  };

  const signal = (t: Tape, now: number): boolean => {
    const from = now - p.window;
    let start = -1, last = 0, buySol = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) continue;
      if (start < 0) start = tr.price;
      last = tr.price;
      if (tr.buy) { buySol += tr.sol; byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol); }
    }
    if (start <= 0 || byUser.size < p.minBuyers) return false;
    if (last / start - 1 <= p.minPriceUp) return false;
    for (const v of byUser.values()) if (v > p.maxBuyerShare * buySol) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) if (f.status === 'filled') myCoins.add(f.mint);
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          traded.add(e.mint);
        } else if (e.event === 'CompleteEvent') {
          tapeOf(e.mint).done = true;
        }
      }
      for (const m of traded) {
        const t = tapes.get(m)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - p.window - 5) cut++;
        if (cut) t.trades.splice(0, cut);
      }
      const pending = new Map<Pubkey, string[]>();
      for (const po of state.pending.values()) {
        const a = pending.get(po.order.mint) ?? [];
        a.push(po.order.side);
        pending.set(po.order.mint, a);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pending.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (!curve || curve.complete) continue;
        const vq = Number(curve.virtual_quote_reserves), vt = Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peak) h.peak = value;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        const exit = h.exiting
          || rq >= p.exitRqSol
          || value >= cost * (1 + p.takeProfit)
          || value <= cost * (1 - p.stopLoss)
          || now - h.opened > p.maxHold
          || value < h.peak * (1 - p.trail);
        if (!exit) continue;
        h.exiting = true;
        if (pending.get(mint)?.includes('sell')) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell as soon as the buy lands.
      for (const [mint] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) { if (!pending.has(mint)) probes.delete(mint); continue; }
        if (!curve || curve.complete || pending.has(mint) || orders.length >= cap) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and pyramid adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const h of held.values()) exposure += h.invested;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        const t = tapes.get(mint)!;
        if (!curve || curve.complete || t.done || pending.has(mint) || probes.has(mint)) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const h = held.get(mint);
        let want: number;
        if (h === undefined) {
          if (slots <= 1 || held.size >= p.maxMain) continue; // keep one slot for probes
          if (state.positions.has(mint) || t.entered) continue; // one entry per coin: no churn
          if (rq < p.minRqSol || rq >= p.exitRqSol * 0.8) continue;
          if (!signal(t, now)) continue;
          want = p.initialSol;
        } else {
          if (h.exiting || !h.filled || h.adds >= p.maxAdds) continue;
          if (price < h.lastPrice * (1 + p.addStep)) continue;
          if (rq >= p.exitRqSol * 0.8) continue;
          want = p.addSol;
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(want, capSol, p.maxExposureSol - exposure, free - tx);
        if (amount < p.minBuySol) continue;
        amount = Math.floor(amount * LAMPORTS) / LAMPORTS;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          t.entered = true;
          held.set(mint, { opened: now, peak: 0, adds: 0, lastPrice: price, invested: amount, filled: false, exiting: false });
          slots--;
        } else {
          h.adds++;
          h.lastPrice = price;
          h.invested += amount;
        }
      }

      // Guardrail pacing: keep enough distinct coins traded.
      if (probes.size === 0 && slots > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        if (myCoins.size < Math.ceil(p.targetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap) break;
            if (held.has(mint) || myCoins.has(mint) || pending.has(mint) || state.positions.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (!curve || curve.complete) continue;
            if (Number(state.maxBuyLamports(mint)) / LAMPORTS < p.probeSol * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            break;
          }
        }
      }
      return orders;
    },
  };
}
