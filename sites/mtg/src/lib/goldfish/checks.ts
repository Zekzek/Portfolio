// Engine checks: is a deck "working" by turn 4–6? Each deck can have a spec (MTG/Goldfish/engines/<deck>.json)
// naming its engines, each a list of conditions on the board at the end of a turn (after the end step) or on
// what has happened so far. An engine is online on a turn when all its conditions hold.
import type { Deck } from "../types.ts";
import type { BoardItem, GameResult } from "./engine.ts";

/** One condition. What it counts is picked by the fields given (all of them must match a permanent):
 *  - `commander` (true for any commander, or a name), `cards` (names), `category` (deck categories),
 *    `tag` (see tagsOf in engine.ts: landfall, extraLands, landsFromGraveyard, lifeGained, lifegain, creatureEnters,
 *    anthem, mana, tokenMaker, ...), `token` (creature tokens of a type, "" for any), `subtype`, `creature`;
 *  - or `stat`: creatures, power, permanents (nonland, not tokens), tokens (creature tokens), stolen (pieces taken
 *    from opponents), gained (life), or a turn event: lands, landfall, explore, exploreLand, lifeGain, steal,
 *    borrow, copy, tokens, spells. Events are summed over the game so far, or this turn with `over: "turn"`.
 *  `commander: false` leaves commanders out; `kind` picks cards, tokens or stolen pieces; `any` sums several conditions' values.
 *  `measure: "power"` sums the power of what matched instead of counting it. It holds when min <= value <= max. */
export interface Condition {
  label: string;
  commander?: boolean | string;
  cards?: string[];
  category?: string | string[];
  tag?: string | string[];
  token?: string;
  subtype?: string;
  creature?: boolean;
  kind?: "card" | "token" | "stolen";
  stat?: string; // "steal+borrow+copy" sums several events
  any?: Omit<Condition, "label">[]; // the sum of these values
  over?: "turn" | "game";
  measure?: "count" | "power";
  min?: number;
  max?: number;
}

export interface Engine { name: string; note?: string; all: Condition[] }
export interface EngineSpec { note?: string; engines: Engine[]; stats?: Condition[] }

const BOARD_STATS = new Set(["creatures", "power", "permanents", "tokens", "stolen"]);
const list = (x: string | string[] | undefined) => (x == null ? [] : Array.isArray(x) ? x : [x]);

/** The value a condition measures on turn index `i` (0-based) of a game. */
export function measure(c: Condition, deck: Deck, g: GameResult, i: number): number {
  const t = g.turns[i];
  if (c.any) return c.any.reduce((n, x) => n + measure({ label: "", ...x }, deck, g, i), 0);
  if (c.stat === "gained") return c.over === "turn" ? t.gained : g.turns.slice(0, i + 1).reduce((n, x) => n + x.gained, 0);
  if (c.stat && !BOARD_STATS.has(c.stat)) {
    const turns = c.over === "turn" ? [t] : g.turns.slice(0, i + 1);
    const keys = c.stat.split("+");
    return turns.reduce((n, x) => n + keys.reduce((m, k) => m + (x.events[k] ?? 0), 0), 0);
  }
  const board = t.board;
  if (c.stat === "creatures") return board.filter((b) => b.creature).length;
  if (c.stat === "power") return board.reduce((n, b) => n + b.power, 0);
  if (c.stat === "permanents") return board.filter((b) => b.kind === "card").length;
  if (c.stat === "tokens") return board.filter((b) => b.kind === "token" && b.creature).length;
  if (c.stat === "stolen") return board.filter((b) => b.kind === "stolen").length;
  const hit = board.filter((b) => matches(c, deck, b));
  return c.measure === "power" ? hit.reduce((n, b) => n + b.power, 0) : hit.length;
}

function matches(c: Condition, deck: Deck, b: BoardItem): boolean {
  if (c.commander === false && deck.commanderNames.includes(b.name)) return false;
  if (c.commander != null && c.commander !== false && !(c.commander === true ? deck.commanderNames.includes(b.name) : b.name === c.commander)) return false;
  if (c.kind && b.kind !== c.kind) return false;
  if (c.cards && !c.cards.includes(b.name)) return false;
  const cats = list(c.category);
  if (cats.length && !deck.categories.some((k) => cats.includes(k.name) && k.cards.some((e) => e.name === b.name))) return false;
  const tags = list(c.tag);
  if (tags.length && !tags.some((x) => b.tags.includes(x))) return false;
  if (c.token != null && !(b.kind === "token" && b.creature && (c.token === "" || b.allTypes || b.subtypes.includes(c.token)))) return false;
  if (c.subtype && !b.allTypes && !b.subtypes.includes(c.subtype)) return false;
  if (c.creature != null && b.creature !== c.creature) return false;
  return true;
}

export function holds(c: Condition, deck: Deck, g: GameResult, i: number): boolean {
  const v = measure(c, deck, g, i);
  return v >= (c.min ?? 1) && v <= (c.max ?? Infinity);
}

/** Names and categories in a spec that the deck doesn't have (so a stale spec shows up in the report). */
export function staleNames(spec: EngineSpec, deck: Deck): string[] {
  const names = new Set([...deck.commanderNames, ...deck.categories.filter((k) => !k.excluded).flatMap((k) => k.cards.map((e) => e.name))]);
  const cats = new Set(deck.categories.map((k) => k.name));
  const out: string[] = [];
  const all = [...spec.engines.flatMap((e) => e.all), ...(spec.stats ?? [])];
  for (const c of [...all, ...all.flatMap((x) => x.any ?? [])] as Condition[]) {
    for (const n of c.cards ?? []) if (!names.has(n)) out.push(n);
    if (typeof c.commander === "string" && !deck.commanderNames.includes(c.commander)) out.push(c.commander);
    for (const k of list(c.category)) if (!cats.has(k)) out.push(`category "${k}"`);
  }
  return [...new Set(out)];
}

export interface EngineResult {
  engine: Engine;
  turns: number[]; // 1-based turns checked
  online: number[]; // games online, per checked turn
  met: number[][]; // [condition][turn]: games where it held
  // At the last checked turn, among games where the engine is offline: games where each condition failed,
  // and games where it was the only one that failed.
  offline: number;
  failed: number[];
  only: number[];
}

/** Turns 4 to 6 (or whatever of them the games have). */
export function checkedTurns(games: GameResult[]): number[] {
  const n = games[0]?.turns.length ?? 0;
  const ts = [4, 5, 6].filter((t) => t <= n);
  return ts.length ? ts : Array.from({ length: n }, (_, i) => i + 1);
}

export function runEngine(engine: Engine, deck: Deck, games: GameResult[]): EngineResult {
  const turns = checkedTurns(games);
  const met = engine.all.map(() => turns.map(() => 0));
  const online = turns.map(() => 0);
  const last = turns[turns.length - 1] - 1;
  const failed = engine.all.map(() => 0);
  const only = engine.all.map(() => 0);
  let offline = 0;
  for (const g of games) {
    turns.forEach((t, j) => {
      const ok = engine.all.map((c) => holds(c, deck, g, t - 1));
      ok.forEach((x, k) => { if (x) met[k][j]++; });
      if (ok.every(Boolean)) online[j]++;
      if (t - 1 !== last || ok.every(Boolean)) return;
      offline++;
      const miss = ok.flatMap((x, k) => (x ? [] : [k]));
      for (const k of miss) failed[k]++;
      if (miss.length === 1) only[miss[0]]++;
    });
  }
  return { engine, turns, online, met, offline, failed, only };
}
