// Card ratings from the simulator's paired games (goldfish/rate.ts), recorded by scripts/rate.ts in
// MTG/Goldfish/ratings.json. Runs add up the same way as the card catalog's (lib/catalog.ts).
import { results, type Recorded } from "./catalog.ts";
import type { Tally } from "./goldfish/rate.ts";

export interface RatingRun extends Recorded {
  kind: "draw" | "swap";
  swap?: { out: string; in: string };
  cards: Record<string, Tally>; // draw: every card tested; swap: the new card
  gaps: string[]; // tested cards with text the simulator leaves out
  minor?: Record<string, string[]>; // keywords it leaves out: those cards are still rated
}
export interface RatingsData { runs: RatingRun[] }

export function addTally(a: Tally | undefined, b: Tally): Tally {
  return a ? { n: a.n + b.n, up: a.up + b.up, down: a.down + b.down, cast: a.cast + b.cast } : { ...b };
}
export function addTallies(a: Record<string, Tally>, b: Record<string, Tally>): Record<string, Tally> {
  const out = { ...a };
  for (const [name, t] of Object.entries(b)) out[name] = addTally(out[name], t);
  return out;
}

/** The change in win rate, the 95% range either side (`margin`), and the chance of a gap this big by luck (`p`). */
export function effect(t: Tally): { change: number; margin: number; p: number } {
  if (!t.n || t.up + t.down === 0) return { change: 0, margin: t.n ? 3 / t.n : 1, p: 1 };
  const change = (t.up - t.down) / t.n;
  const se = Math.sqrt(((t.up + t.down) / t.n - change * change) / t.n);
  // Only shuffles whose result changed say which way the card pushes (McNemar's test, with its small-sample
  // correction): no difference would split them evenly.
  const z = Math.max(0, Math.abs(t.up - t.down) - 1) / Math.sqrt(t.up + t.down);
  return { change, margin: 1.96 * se, p: z ? normalTail(z) : 1 };
}

/** The chance of a normal value at least z from the middle, either side (Abramowitz & Stegun 7.1.26). */
export function normalTail(z: number): number {
  const x = z / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  return Math.min(1, ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}

/** Testing many cards at once, some look good or bad by luck. This keeps the ones that stand out even so, with
 *  about 5% of those kept expected to be luck (Benjamini-Hochberg). */
export function standOut(ps: Record<string, number>, rate = 0.05): Set<string> {
  const sorted = Object.entries(ps).sort((a, b) => a[1] - b[1]);
  let keep = 0;
  sorted.forEach(([, p], i) => { if (p <= (rate * (i + 1)) / sorted.length) keep = i + 1; });
  return new Set(sorted.slice(0, keep).map(([name]) => name));
}

export type Verdict = "helps" | "hurts" | "unclear" | "gaps" | "uncast";
export interface Rating { name: string; verdict: Verdict; change: number; margin: number; tally: Tally }

/** Cast in fewer than this share of its test games, a card's result says nothing about what casting it does. */
export const MIN_CAST = 0.05;

/** A deck's ratings from a draw run, best first; cards that can't be rated come last. */
export function rate(run: Pick<RatingRun, "cards" | "gaps">): Rating[] {
  const gaps = new Set(run.gaps);
  const why = (name: string, t: Tally): Verdict | null => (gaps.has(name) ? "gaps" : t.cast < t.n * MIN_CAST ? "uncast" : null);
  const all = Object.entries(run.cards).map(([name, tally]) => ({ name, tally, ...effect(tally), not: why(name, tally) }));
  const clear = standOut(Object.fromEntries(all.filter((x) => !x.not).map((x) => [x.name, x.p])));
  return all
    .map(({ name, tally, change, margin, not }): Rating => ({ name, tally, change, margin, verdict: not ?? (!clear.has(name) ? "unclear" : change > 0 ? "helps" : "hurts") }))
    .sort((a, b) => Number(a.verdict === "gaps" || a.verdict === "uncast") - Number(b.verdict === "gaps" || b.verdict === "uncast") || b.change - a.change);
}

const add = (a: RatingRun, b: RatingRun): Pick<RatingRun, "cards" | "gaps" | "minor"> => ({ cards: addTallies(a.cards, b.cards), gaps: a.gaps, minor: a.minor });
/** A deck's draw results, newest first (the first is the current one). */
export const drawResults = (runs: RatingRun[], deck: string) => results(runs.filter((r) => r.kind === "draw" && r.deck === deck), add);
/** A deck's swap tests, newest first. Each is for one pair of cards and one version of everything else. */
export const swapResults = (runs: RatingRun[], deck: string) => results(runs.filter((r) => r.kind === "swap" && r.deck === deck), add);
