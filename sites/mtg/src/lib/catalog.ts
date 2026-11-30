// The card catalog's numbers: recorded simulator runs (MTG/Goldfish/stats.json, written by
// `scripts/goldfish.ts --record`), added up per deck.
// A seed always plays the same game, so games only add up when they're different seeds of the same thing: the
// same list, card data, simulator and opponents (`basis`). When any of those changes, a new result starts and
// the old one stays as history.
import type { Deck } from "./types.ts";
import type { GameResult } from "./goldfish/engine.ts";
import { checkedTurns, runEngine, type EngineSpec } from "./goldfish/checks.ts";
import { median, summarizeTable } from "./goldfish/report.ts";

/** How many games had each value: adds up across runs, unlike a median. */
export type Hist = Record<string, number>;

export interface TableCounts {
  won: number; lost: number; unfinished: number;
  places: number[]; // games finishing 1st..4th
  seats: { games: number; won: number }[]; // by our seat in the turn order, 1st..4th
  winTurns: Hist; deathTurns: Hist;
  deaths: { by: string; how: string; n: number }[];
  opponents: { name: string; byUs: number; byOthers: number }[];
}
export interface FishCounts {
  commander: string; cast: Hist; // games by the turn the first commander was cast (games without it are left out)
  mana4: Hist; damage6: Hist;
  engine?: { name: string; turn: number; online: number };
}
/** A recorded run of games: what it was of, and its seeds. */
export interface Recorded {
  kind: string;
  deck: string;
  version: number; // the deck's version when it was played
  list: string; // listKey: the cards played
  rules: string; // the simulator (and opponents)
  basis: string; // everything that decides a game, apart from the seed
  from: number; games: number; // seeds from..from+games-1
  at: string;
}
export type TableRun = Recorded & { kind: "table"; stats: TableCounts };
export type FishRun = Recorded & { kind: "goldfish"; stats: FishCounts };
export type Run = TableRun | FishRun;
export interface CatalogData { runs: Run[] }

/** A short hash of a text (cyrb53): the same in Node and the browser. Not for security. */
export function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The cards a deck plays, whatever categories they're in (not its sideboard, notes or look). */
export function listKey(deck: Pick<Deck, "commanderNames" | "categories">): string {
  const n = new Map<string, number>();
  for (const c of deck.categories) if (!c.excluded) for (const e of c.cards) n.set(e.name, (n.get(e.name) ?? 0) + e.count);
  return hash(JSON.stringify([[...deck.commanderNames].sort(), [...n].sort((x, y) => (x[0] < y[0] ? -1 : 1))]));
}

export function hist(xs: number[]): Hist {
  const h: Hist = {};
  for (const x of xs) h[x] = (h[x] ?? 0) + 1;
  return h;
}
function addHist(a: Hist, b: Hist): Hist {
  const out = { ...a };
  for (const [k, n] of Object.entries(b)) out[k] = (out[k] ?? 0) + n;
  return out;
}
export const histGames = (h: Hist) => Object.values(h).reduce((x, y) => x + y, 0);
/** The middle value, or null when no game had one. */
export const histMedian = (h: Hist): number | null =>
  histGames(h) ? median(Object.entries(h).flatMap(([k, n]) => Array<number>(n).fill(Number(k)))) : null;

export function tableCounts(games: GameResult[]): TableCounts {
  const s = summarizeTable(games);
  if (!s) throw new Error("these aren't games at a table");
  return {
    won: s.won, lost: s.lost, unfinished: s.unfinished, places: s.places,
    seats: [1, 2, 3, 4].map((n) => {
      const x = s.bySeat.find((b) => b.seat === n);
      return { games: x?.games ?? 0, won: x?.won ?? 0 };
    }),
    winTurns: hist(s.winTurns), deathTurns: hist(s.deathTurns), deaths: s.deaths,
    opponents: s.kills.map(({ name, byUs, byOthers }) => ({ name, byUs, byOthers })),
  };
}

export function fishCounts(deck: Deck, games: GameResult[], spec?: EngineSpec): FishCounts {
  const commander = deck.commanderNames[0] ?? "";
  const e = spec?.engines[0];
  const turns = checkedTurns(games);
  return {
    commander,
    cast: hist(games.map((g) => g.commanderTurn[commander]).filter((t): t is number => t != null)),
    mana4: hist(games.map((g) => g.turns[3].mana)),
    damage6: hist(games.map((g) => g.turns.slice(0, 6).reduce((n, t) => n + t.damage, 0))),
    ...(e ? { engine: { name: e.name, turn: turns[turns.length - 1], online: runEngine(e, deck, games).online[turns.length - 1] } } : {}),
  };
}

function addTable(a: TableCounts, b: TableCounts): TableCounts {
  const deaths = a.deaths.map((d) => ({ ...d }));
  for (const d of b.deaths) {
    const hit = deaths.find((x) => x.by === d.by && x.how === d.how);
    if (hit) hit.n += d.n;
    else deaths.push({ ...d });
  }
  return {
    won: a.won + b.won, lost: a.lost + b.lost, unfinished: a.unfinished + b.unfinished,
    places: a.places.map((n, i) => n + b.places[i]),
    seats: a.seats.map((s, i) => ({ games: s.games + b.seats[i].games, won: s.won + b.seats[i].won })),
    winTurns: addHist(a.winTurns, b.winTurns), deathTurns: addHist(a.deathTurns, b.deathTurns),
    deaths: deaths.sort((x, y) => y.n - x.n),
    opponents: a.opponents.map((o) => {
      const x = b.opponents.find((y) => y.name === o.name);
      return { name: o.name, byUs: o.byUs + (x?.byUs ?? 0), byOthers: o.byOthers + (x?.byOthers ?? 0) };
    }),
  };
}
function addFish(a: FishCounts, b: FishCounts): FishCounts {
  return {
    commander: a.commander, cast: addHist(a.cast, b.cast), mana4: addHist(a.mana4, b.mana4), damage6: addHist(a.damage6, b.damage6),
    ...(a.engine && b.engine ? { engine: { ...a.engine, online: a.engine.online + b.engine.online } } : {}),
  };
}

type Which = Pick<Recorded, "kind" | "deck" | "basis">;
const same = (a: Which, b: Which) => a.kind === b.kind && a.deck === b.deck && a.basis === b.basis;

/** The first seed not played yet for this result. */
export const nextSeed = (runs: Recorded[], r: Which) => Math.max(1, ...runs.filter((x) => same(x, r)).map((x) => x.from + x.games));

/** Add a run. Seeds already counted would be the same games again, so where they overlap the bigger side stays. */
export function addRun<R extends Recorded>(runs: R[], run: R): { runs: R[]; added: boolean } {
  const overlap = runs.filter((x) => same(x, run) && x.from < run.from + run.games && run.from < x.from + x.games);
  if (overlap.reduce((n, x) => n + x.games, 0) > run.games) return { runs, added: false };
  return { runs: [...runs.filter((x) => !overlap.includes(x)), run], added: true };
}

/** One deck's results of one kind, newest first: runs of the same thing added up (`games` = different games).
 *  The first is the current result, the rest are history. */
export function results<R extends Recorded>(mine: R[], add: (a: R, b: R) => Partial<R>): R[] {
  const out = new Map<string, R>();
  for (const r of mine) {
    const a = out.get(r.basis);
    if (!a) { out.set(r.basis, r); continue; }
    const newer = r.at > a.at ? r : a;
    out.set(r.basis, { ...newer, from: Math.min(a.from, r.from), games: a.games + r.games, ...add(a, r) });
  }
  return [...out.values()].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
}
export const tableResults = (runs: Run[], deck: string): TableRun[] =>
  results(runs.filter((r): r is TableRun => r.kind === "table" && r.deck === deck), (a, b) => ({ stats: addTable(a.stats, b.stats) }));
export const fishResults = (runs: Run[], deck: string): FishRun[] =>
  results(runs.filter((r): r is FishRun => r.kind === "goldfish" && r.deck === deck), (a, b) => ({ stats: addFish(a.stats, b.stats) }));

/** What changed between a result and the one before it. */
export function whatChanged(now: Pick<Run, "list" | "rules">, before: Pick<Run, "list" | "rules">): string {
  const why: string[] = [];
  if (now.list !== before.list) why.push("card list");
  if (now.rules !== before.rules) why.push("simulator or opponents");
  return why.join(", ") || "card data or engine checks";
}

/** A rate and the range the true one is likely in (95%, Wilson), from `n` of `of` games. */
export function likely(n: number, of: number): { rate: number; lo: number; hi: number } {
  if (!of) return { rate: 0, lo: 0, hi: 1 };
  const z = 1.96, p = n / of, d = 1 + (z * z) / of;
  const mid = (p + (z * z) / (2 * of)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / of + (z * z) / (4 * of * of))) / d;
  return { rate: p, lo: Math.max(0, mid - half), hi: Math.min(1, mid + half) };
}
