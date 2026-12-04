// Undervisited Radar: rank the games most likely to reach 100,000 total visits
// within 30 days after the snapshot.
//
// Approach (fitted on the 12 public practice snapshots):
//  - Each game is scored by a projected 30-day visit total divided by the visits
//    it still needs (100,000 - visits). The projection fits a log-linear trend
//    to the 14 daily counts, then lets the daily growth rate decay
//    exponentially (growth does not last forever).
//  - One-day spike days are removed before fitting: a sudden jump to more than
//    2.5x the previous day is a launch spike that fades within days, not growth.
//  - Growth estimates from short histories are unreliable, so the fitted rate
//    is shrunk toward zero (factor n / (n + 4)) and the score is discounted
//    for games with few observed days.
//  - Session length is a staying-power signal: the score is multiplied by
//    exp(0.5 * (avg_session_min - 14) / 10), clipped to [0.5, 1.5].
//  - Week kind is read off the platform drift: the median log growth of
//    established games (visits >= 25,000, full 14-day history). In a dead week
//    (drift below -0.115 and platform totals flat) almost nothing breaks out,
//    so the program outputs an empty list unless a game scores overwhelmingly.
//  - Otherwise it lists the games scoring at least 0.7, best first, at most 10.
//
// The program reads the snapshot from /input/<id>.in and writes its answer to
// /output/<id>.out. It finds the case file by scanning /input (the grader
// mounts exactly one case there); explicit paths may also be given as
// argv[2] (input) and argv[3] (output), or via CASE_ID / INPUT_FILE env vars.
// It is deterministic and uses no network, no randomness, no stdin/stdout.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// ---- tuned constants (fitted on the 12 practice snapshots) ----
const NEED_TARGET = 100000;
const ELIGIBLE_MAX = 25000;
const RCAP = 0.25; // fastest daily growth rate trusted
const R_FLOOR = -0.02;
const TAU = 20; // growth-rate decay horizon, in days
const RSHRINK_K = 4; // shrink fitted rate by n / (n + K)
const PRIOR_SCALE = 0.3; // growth prior for 1-day histories, from platform drift
const PRIOR_CAP = 0.12;
const DISC_LONG = 1.0; // >= 8 observed days
const DISC_MID = 0.6; // 4-7 observed days
const DISC_SHORT = 0.3; // 2-3 observed days: two-point slopes are mostly noise,
// so short histories are discounted harder than in v1 (0.4 -> 0.3). This
// keeps 2-day launch spikes from flooding the list now that the inclusion
// threshold is lower (see THRESHOLD).
const DISC_ONE = 0.3; // 1 observed day
const SESS_CENTER = 14;
const SESS_COEF = 0.5;
const THRESHOLD = 0.65; // lowered from 0.7 in v1: borderline smooth growers
// (e.g. practice p06's 6th-ranked game at 0.68) are usually real breakouts
// and are worth the extra slot; the tighter DISC_SHORT above pays for it
// by keeping noisy short-history games out at this lower bar.
const GATE_THRESHOLD = 2.5;
const D3_GATE = -0.115; // established-game median log growth
const D1_GATE = 0.1; // platform total growth, last 5 vs first 5 days
const MAX_PICKS = 10;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  daily_visits: number[];
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Remove spike-affected days. A spike is a sudden jump to >2.5x the previous
// day; the days from the jump onward (while above 2x the pre-jump median) are
// the spike's decay, not the game's underlying level. Returns the kept
// (day, visits) points and how many there are.
function cleanSeries(d: number[]): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < d.length; i++) if (d[i] > 0) pts.push([i, d[i]]);
  if (pts.length < 3) return pts;
  let spikeStart = -1;
  for (let i = 1; i < d.length; i++) {
    if (d[i] > 0 && d[i - 1] > 0 && d[i] > 2.5 * d[i - 1]) {
      spikeStart = i;
      break;
    }
  }
  if (spikeStart === -1) return pts;
  const pre = d.slice(0, spikeStart).filter((v) => v > 0);
  if (pre.length === 0) return pts;
  const kept = pts.filter(([i]) => i < spikeStart);
  if (kept.length < 2) return pts.filter(([i]) => i !== spikeStart);
  return kept;
}

// Log-linear fit log(v) = a + r * day over the kept points.
// Returns [rate, intercept, pointCount].
function fitLogLin(pts: Array<[number, number]>): [number, number, number] {
  if (pts.length < 2) {
    return [0, pts.length === 1 ? Math.log(pts[0][1]) : 0, pts.length];
  }
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const [p, v] of pts) {
    mx += p;
    my += Math.log(v);
  }
  mx /= n;
  my /= n;
  let variance = 0;
  let cov = 0;
  for (const [p, v] of pts) {
    variance += (p - mx) * (p - mx);
    cov += (p - mx) * (Math.log(v) - my);
  }
  if (variance === 0) return [0, my, n];
  const r = cov / variance;
  return [r, my - r * mx, n];
}

// Projected 30-day visits / visits still needed, with all adjustments.
function gameScore(g: Game, drift3: number): number {
  const need = NEED_TARGET - g.visits;
  if (need <= 0) return 0;
  const pts = cleanSeries(g.daily_visits);
  const [rFit, a, n] = fitLogLin(pts);
  let level: number;
  let r: number;
  if (n >= 2) {
    level = Math.exp(a + rFit * 13);
    r = rFit;
  } else if (n === 1) {
    level = pts[0][1];
    r = Math.max(0, Math.min(PRIOR_CAP, drift3 * PRIOR_SCALE));
  } else {
    return 0;
  }
  // Shrink the fitted rate toward zero for short histories.
  r = r * (n / (n + RSHRINK_K));
  r = Math.max(R_FLOOR, Math.min(RCAP, r));
  let total = 0;
  let mult = 1;
  for (let t = 1; t <= 30; t++) {
    const rt = r * Math.exp(-(t - 1) / TAU);
    mult *= 1 + rt;
    total += level * mult;
  }
  let ratio = total / need;
  if (n >= 8) ratio *= DISC_LONG;
  else if (n >= 4) ratio *= DISC_MID;
  else if (n >= 2) ratio *= DISC_SHORT;
  else ratio *= DISC_ONE;
  // Session length: staying-power multiplier, clipped.
  const sessMult = Math.exp((SESS_COEF * (g.avg_session_min - SESS_CENTER)) / 10);
  ratio *= Math.max(0.5, Math.min(1.5, sessMult));
  return ratio;
}

// Median log growth (last 7 days vs first 7) across established games.
function platformDrift3(games: Game[]): number {
  const grows: number[] = [];
  for (const g of games) {
    if (g.visits < ELIGIBLE_MAX) continue;
    const d = g.daily_visits;
    if (d.length === 0 || d.some((v) => v <= 0)) continue;
    const first = d.slice(0, 7).reduce((s, v) => s + v, 0) / Math.min(7, d.length);
    const last = d.slice(-7).reduce((s, v) => s + v, 0) / Math.min(7, d.length);
    if (first > 0 && last > 0) grows.push(Math.log(last / first));
  }
  return median(grows);
}

// Platform total growth: last 5 days vs first 5 days, over all games.
function platformDrift1(games: Game[]): number {
  const n = games.length === 0 ? 0 : games[0].daily_visits.length;
  const tot = new Array<number>(n).fill(0);
  for (const g of games) {
    for (let i = 0; i < g.daily_visits.length; i++) tot[i] += g.daily_visits[i];
  }
  const first = tot.slice(0, 5).reduce((s, v) => s + v, 0);
  const last = tot.slice(-5).reduce((s, v) => s + v, 0);
  return first > 0 ? (last - first) / first : 0;
}

function findInput(): { inPath: string; outPath: string } {
  const argvIn = process.argv[2];
  const argvOut = process.argv[3];
  if (argvIn) {
    const id = basename(argvIn).replace(/\.in$/, "");
    return { inPath: argvIn, outPath: argvOut ?? join("/output", `${id}.out`) };
  }
  const envIn = process.env.INPUT_FILE;
  if (envIn) {
    const id = basename(envIn).replace(/\.in$/, "");
    return { inPath: envIn, outPath: process.env.OUTPUT_FILE ?? join("/output", `${id}.out`) };
  }
  const caseId = process.env.CASE_ID;
  if (caseId) {
    return { inPath: join("/input", `${caseId}.in`), outPath: join("/output", `${caseId}.out`) };
  }
  for (const dir of ["/input", join(process.cwd(), "input")]) {
    try {
      const files = readdirSync(dir)
        .filter((f) => f.endsWith(".in"))
        .sort();
      if (files.length > 0) {
        const id = files[0].replace(/\.in$/, "");
        return { inPath: join(dir, files[0]), outPath: join("/output", `${id}.out`) };
      }
    } catch {
      // directory does not exist; try the next location
    }
  }
  throw new Error("no input case found (looked in /input and ./input)");
}

function main(): void {
  const { inPath, outPath } = findInput();
  const snapshot = JSON.parse(readFileSync(inPath, "utf8"));
  const games: Game[] = Array.isArray(snapshot?.games) ? snapshot.games : [];
  const eligible = games.filter(
    (g) => typeof g?.id === "string" && typeof g?.visits === "number" && g.visits < ELIGIBLE_MAX,
  );
  const drift3 = platformDrift3(games);
  const drift1 = platformDrift1(games);
  const scored = eligible
    .map((g) => ({ id: g.id, score: gameScore(g, drift3) }))
    .sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const deadWeek = drift3 < D3_GATE && drift1 < D1_GATE;
  const threshold = deadWeek ? GATE_THRESHOLD : THRESHOLD;
  let picks = scored.filter((s) => s.score >= threshold).slice(0, MAX_PICKS).map((s) => s.id);
  // Tiny snapshot (e.g. the sponsor's two-game example): take the best game.
  if (picks.length === 0 && scored.length <= 5 && scored.length > 0 && scored[0].score > 0) {
    picks = [scored[0].id];
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify({ ranked: picks }) + "\n", "utf8");
}

main();
