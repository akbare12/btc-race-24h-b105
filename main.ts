import { runBars } from './vendor/makefun-bars.ts';
// Vol-Scaled True-Anchor Washout Sniper V91-24h — BTC race 24h (btc-race-24h-20261130-0200)
// L1 vol-scaled dip threshold, L2 true-anchor latch arming, L3 trough+rebound trigger, L4 staged
// entry/exit (1 chunk/bar, client_id fill matching), L5 guardrail insurance micro-buy.
// Revisi: guard `entered` memastikan satu arming tidak memicu staged entry kedua; retry stage buy
// memakai client_id baru (duplicate client_id ditolak harness) dan dibatasi jendela 10 bar.
const SYM0 = ''; // resolved in onHello from hello.symbols (single-symbol race)
const KVOL = 3.9, ANCHOR_OFF = 85, TP = 258n, SL = 158n, CHUNK = 270_000_000n, SLIP_BUY = 30, SLIP_SELL = 100;
const TROUGH_BARS = 8, REBOUND = 20, TRAIL_ARM = 130n, TRAIL_GIVE = 80n, COOLDOWN = 120, WIN_LO = 60, WIN_HI = 1350, MAX_SHOTS = 2, INS_BAR = 1436;
let SYM = SYM0, warm = 0, i = -1, open0 = 0, armed = false, trough = 0, troughBar = -1, entered = false, stage = 0, trigBar = -1;
let peak = 0n, shots = 0, lastSell = -10000, trades = 0, exitSent = false, insSent = false;
let pend: { stage: number; sent: number; retry: number } | null = null;
const closes: number[] = []; // every bar's close (warmup + scored), as Number (price raw units)
const cid = (s: number, r = 0) => (r > 0 ? `c${trigBar}s${s}r${r}` : `c${trigBar}s${s}`);
function sma(n: number): number { let s = 0; for (let k = closes.length - n; k < closes.length; k++) s += closes[k]!; return s / n; }
function maxC(n: number): number { let m = 0; for (let k = Math.max(0, closes.length - n); k < closes.length; k++) if (closes[k]! > m) m = closes[k]!; return m; }
function vol60(): number { // RMS of last 120 abs returns (bps) * sqrt(60)
  const n = Math.min(120, closes.length - 1); if (n < 20) return 0; let ss = 0;
  for (let k = closes.length - n; k < closes.length; k++) { const r = (closes[k]! - closes[k - 1]!) / closes[k - 1]! * 10000; ss += r * r; }
  return Math.sqrt(ss / n) * Math.sqrt(60);
}
await runBars({
  onHello(s) { SYM = s.symbols.keys().next().value ?? 'BTC'; warm = s.warmupBars; },
  onBatch(s, b) {
    const out: any[] = [];
    for (const f of b.fills) { // match fills by explicit client_id (NOT decided_bar)
      if (f.status !== 'filled' && f.status !== 'rejected') continue;
      if (f.status === 'filled') trades++;
      if (f.client_id.startsWith('c')) { // staged entry fill / reject
        const m = /^c(\d+)s(\d+)(?:r(\d+))?$/.exec(f.client_id); if (!m) continue;
        const st = Number(m[2]);
        if (f.status === 'filled' && pend && pend.stage === st) { stage = st; pend = null; }
        else if (f.status === 'rejected' && pend && pend.stage === st) { /* retry next bar, same stage */ }
      } else if (f.client_id.startsWith('x') && f.status === 'filled' && f.side === 'sell') { // exit fill: reset latch
        armed = false; trough = 0; troughBar = -1; entered = false; stage = 0; pend = null; peak = 0n; exitSent = false; shots++; lastSell = i;
      }
    }
    const bar = b.bars.find((x) => x.symbol === SYM); if (!bar) return out;
    closes.push(Number(bar.c)); i = s.seq - warm; // scored index (warmup bars are i < 0)
    if (i < 0) return out; // warmup: build history only, no orders
    if (i === 0) open0 = Number(bar.o);
    const c = closes[closes.length - 1]!, held = s.positions.get(SYM);
    const val = held ? s.value(SYM, held.qty) : 0n, flat = !held || val < 1_000_000n; // sub-$1 counts as flat
    const gain = held && held.cost > 0n ? (val - held.cost) * 10000n / held.cost : 0n;
    if (!flat && gain > peak) peak = gain;
    // ---- L5 insurance: bar 1436, no trades yet, cash >= $2 -> micro-buy $1.50 (once)
    if (i === INS_BAR && trades === 0 && !insSent && flat && s.cash >= 2_000_000n) { out.push({ side: 'buy', symbol: SYM, notional_quote_units: 1_500_000n, max_slippage_bps: SLIP_BUY, client_id: 'ins1436' }); insSent = true; return out; }
    if (!flat) { // ---- holding branch: exit first; if no exit, fall through to staging
      let exit = false;
      if (gain <= -SL || gain >= TP || (peak >= TRAIL_ARM && peak - gain >= TRAIL_GIVE)) exit = true;
      if (exit && !exitSent) { out.push({ side: 'sell', symbol: SYM, qty: held!.qty, max_slippage_bps: SLIP_SELL, client_id: `x${i}` }); exitSent = true; return out; }
      if (!exitSent && stage > 0 && stage < 3 && !pend) { // next staged chunk, one per bar
        if (s.cash >= CHUNK) { out.push({ side: 'buy', symbol: SYM, notional_quote_units: CHUNK, max_slippage_bps: SLIP_BUY, client_id: cid(stage + 1) }); pend = { stage: stage + 1, sent: i, retry: 0 }; }
      } else if (!exitSent && pend && i - pend.sent >= 1 && i - pend.sent <= 10) { // retry rejected stage buy, new client_id
        if (s.cash >= CHUNK) { pend.retry++; out.push({ side: 'buy', symbol: SYM, notional_quote_units: CHUNK, max_slippage_bps: SLIP_BUY, client_id: cid(pend.stage, pend.retry) }); pend.sent = i; }
      } else if (!exitSent && pend && i - pend.sent > 10) { pend = null; stage = 3; } // retry window expired: abandon remaining stages
      return out;
    }
    // ---- flat branch: arming (LATCH) + trigger
    if (exitSent) { exitSent = false; peak = 0n; } // position gone without fill record: reset exit guard
    if (i < WIN_LO || i > WIN_HI || shots >= MAX_SHOTS || i - lastSell < COOLDOWN) return out;
    if (closes.length >= 360) {
      const anchor = Math.min(open0, sma(360)), mx = maxC(480), dyn = Math.max(130, KVOL * vol60());
      const dropHi = (1 - c / mx) * 10000;
      if (!armed && dropHi >= dyn && c <= anchor * (1 - ANCHOR_OFF / 10000)) { armed = true; trough = c; troughBar = i; }
      if (armed) { // latch: trough keeps tracking new lows until trigger; never disarm on recovery
        if (c < trough) { trough = c; troughBar = i; }
        const r5 = closes.length > 5 ? (c - closes[closes.length - 6]!) / closes[closes.length - 6]! * 10000 : 0;
        const r30 = closes.length > 30 ? (c - closes[closes.length - 31]!) / closes[closes.length - 31]! * 10000 : 0;
        const rebound = (c - trough) / trough * 10000;
        if (!entered && i - troughBar >= TROUGH_BARS && rebound >= REBOUND && r5 > 0 && r30 >= -40) {
          if (s.cash >= CHUNK) { trigBar = i; entered = true; stage = 0; out.push({ side: 'buy', symbol: SYM, notional_quote_units: CHUNK, max_slippage_bps: SLIP_BUY, client_id: cid(1) }); pend = { stage: 1, sent: i, retry: 0 }; }
        }
      }
    }
    return out;
  },
});
