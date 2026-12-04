# Undervisited Radar

Entry for the make.fun bounty
[Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4):
rank the under-25,000-visit Roblox games most likely to reach 100,000 total
visits within 30 days of the snapshot.

[![Competition](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/hyj970/undervisited-radar-20261204/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/hyj970/undervisited-radar-20261204/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

Referral code: `4j4xc18h`

## How it works

`main.ts` (Node 22, TypeScript run as-is, no dependencies) reads the snapshot
from `/input/<id>.in` and writes `{"ranked": [...]}` to `/output/<id>.out`.
For each eligible game (under 25,000 visits) it computes a score — projected
30-day visits divided by the visits still needed to reach 100,000 — and lists
the games scoring at least 0.65, best first, at most 10.

- **Trend projection.** A log-linear fit to the 14 daily counts gives a daily
  growth rate and a current level; the projection sums 30 days of visits with
  the growth rate decaying exponentially (growth does not last forever).
- **Spike cleaning.** A sudden jump to more than 2.5x the previous day is a
  launch spike that fades within days, not growth, so spike days are removed
  before fitting.
- **Short-history shrinkage.** Growth rates from few observed days are
  unreliable: the fitted rate is shrunk toward zero (factor n / (n + 4)) and
  the score is discounted for games with few observed days (2–3 days: x0.3,
  4–7 days: x0.6, 1 day: x0.3 with a platform-drift growth prior).
- **Staying power.** Session length multiplies the score by
  exp(0.5 * (avg_session_min − 14) / 10), clipped to [0.5, 1.5].
- **Dead-week gate.** The week kind is read off platform drift (median log
  growth of established games, plus platform totals). In a dead week almost
  nothing breaks out, so the program outputs an empty list unless a game
  scores overwhelmingly (≥ 2.5).

## Local results (kit checker, bar 0.4)

| case | score | case | score |
| ---- | ----- | ---- | ----- |
| ex1  | 1.000 | p07  | 0.712 |
| p01  | 0.469 | p08  | 0.870 |
| p02  | 0.613 | p09  | 0.655 |
| p03  | 0.765 | p10  | 1.000 (empty) |
| p04  | 0.655 | p11  | 1.000 (empty) |
| p05  | 0.637 | p12  | 1.000 (empty) |
| p06  | 0.555 | | |

13/13 pass. Runtime ~160–370 ms per case (cap: 2 s). Output is
deterministic: two runs write identical bytes.

## Run it

```sh
node main.ts <input.in> <output.out>
# or, as the grader does: place the case at /input/<id>.in and run `node main.ts`
```
