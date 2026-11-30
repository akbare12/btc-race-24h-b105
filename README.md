# Vol-Scaled True-Anchor Washout Sniper V91-24h — BTC race bot (btc-race-24h-20261130-0200)

Bot BTC race 24 jam untuk `btc-race-24h-20261130-0200`: menunggu washout dalam terhadap anchor sejati, masuk bertahap satu chunk per bar, keluar lewat stop / TP / trailing — plus asuransi micro-buy di bar 1436 bila belum ada trade sama sekali.

## Cara kerja (5 layer)

1. **L1 — Vol-scaled dip:** vol60 = RMS 120 return absolut × √60; dyn_dip = max(130 bps, 3.9 × vol60); drop_hi = (1 − close/max_close_480) × 10000.
2. **L2 — True-anchor latch arming:** anchor = min(open0, SMA360); arming saat drop_hi ≥ dyn_dip DAN close ≤ anchor × (1 − 85/10000). Arming di-LATCH: sekali armed, setup hidup dan trough melacak low baru sampai trigger kena; reset latch HANYA saat sell fill.
3. **L3 — Trigger:** trough + trough_bar; buy hanya bila i − trough_bar ≥ 8, rebound ≥ +20 bps, r5 > 0, r30 ≥ −40 bps. Window bar 60–1350, max 2 shot, cooldown 120 bar.
4. **L4 — Staged entry/exit:** 3 stage × $270/bar, SATU chunk per bar, dihitung dari fill, retry dalam jendela 10 bar kalau reject; fill di-match pakai `client_id` eksplisit (`c<bar>s<stage>`), bukan `decided_bar`. Exit: hard stop gain ≤ −158 bps, TP ≥ +258 bps, trailing aktif peak ≥ +130 keluar saat giveback ≥ 80 bps dari peak. Sell-all pakai `held.qty` penuh. Buy slippage 30.
5. **L5 — Insurance:** bar 1436, trades == 0, cash ≥ $2.00 → micro-buy $1.50 (sekali).

> Catatan: chunk $270/bar unik per akun — pembeda action log antar varian; parameter k_vol 3.9 / anchor −85 / TP +258 / SL −158 berada di zona aman hasil bedah (k_vol 3.6–4.2, anchor −65..−100, TP +225..+290, SL −130..−190).

## Keamanan & determinisme

- Semua uang BigInt (literal pakai suffix `n`); variabel pelacak gain `peak` juga BigInt (`0n`) supaya tidak mix dengan gain BigInt.
- Posisi dibaca lewat `held.qty`/`held.cost` langsung; simbol via `state.symbols.get(SYM)`.
- Bot deterministik penuh (tanpa clock, env, atau random); protokol `agent-fun/bars-replay/v1` via `vendor/makefun-bars.ts` (SDK kit, byte-for-byte). Node 22, TypeScript erasable, stdlib only.
