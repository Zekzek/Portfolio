// Games that test single cards at the fixed table (scripts/rate.ts runs them; lib/ratings.ts reads the results).
// Each test plays a shuffle twice, the same except for one thing, and counts the shuffles it won or lost:
//   draw   the card is put among the next eight draws after the opening hand, against a blank in exactly that
//          place: nothing else is different. A blank is never cast, so this is what the card does for the mana
//          it takes. Each card has its own blank games: sharing them would move every card's result together.
//   swap   the deck, against the deck with one card replaced (the new card is where the old one was).
// Which cards get cast isn't compared: longer games and games going well let you cast more, so cast cards look
// good whatever they do. These compare the same shuffle with and without the card, so only the card differs.
import type { Cards, Deck } from "../types.ts";
import { playTable, type OpponentSpec, type Player } from "./engine.ts";
import { model, type Model } from "./tagger.ts";

/** Shuffles tested, how many the card won (`up`) or lost (`down`), and how many it was cast in. Adds up. */
export interface Tally { n: number; up: number; down: number; cast: number }
export interface Setup { deck: Deck; cards: Cards; scripts: Record<string, string>; opponents: OpponentSpec[]; turns: number }

export const DRAWS = 8;
/** Where the tested card goes in the library: each of the next eight draws in turn, in each of the four seats. */
export const drawFor = (seed: number) => Math.floor((seed - 1) / 4) % DRAWS;

/** A card that does nothing and is never cast. It's `dead`, so it's discarded first and never returned or searched
 *  for in place of a real card (the simulator weighs those by mana value, so no mana value would be fair). Its high
 *  mana value makes cascade and discover pass over it. */
export const BLANK: Model = { ...model({ name: "Blank", type_line: "Artifact", oracle_text: "" }), mv: 99, dead: true, hold: "a blank card" };

/** One game, and whether we won it, what we cast, and which cards our opening hand had already dealt with. */
function play(s: Setup, deck: Deck, seed: number, arrange: (me: Player) => void = () => {}): { won: boolean; cast: Set<string>; seen: Set<string> } {
  let player: Player | undefined;
  const g = playTable(deck, s.cards, seed, s.scripts, s.opponents, s.turns, "rotate", (me) => { player = me; arrange(me); });
  return { won: g.table?.result === "won", cast: player!.spellsCast, seen: new Set(player!.openingSeen()) };
}
function count(t: Tally, withIt: { won: boolean; cast: Set<string> }, without: { won: boolean }, name: string) {
  t.n++;
  if (withIt.won && !without.won) t.up++;
  if (!withIt.won && without.won) t.down++;
  if (withIt.cast.has(name)) t.cast++;
}

/** Put a card from our library at a draw, as itself or with a blank in its place. */
export function place(me: Player, name: string, at: number, blank: boolean): void {
  const i = me.library.findIndex((c) => c.name === name);
  if (i < 0) throw new Error(`${name} isn't in the library`);
  const [card] = me.library.splice(i, 1);
  me.library.splice(at, 0, blank ? { uid: card!.uid, name: BLANK.name, m: BLANK } : card!);
}

/** The draw test for these cards on one shuffle, added to `out`. A card already in the opening hand, or put on the
 *  bottom by a mulligan, isn't tested on that shuffle. */
export function drawTest(s: Setup, names: string[], seed: number, out: Record<string, Tally>): void {
  const at = drawFor(seed);
  const { seen } = play({ ...s, turns: 1 }, s.deck, seed);
  for (const name of names) {
    if (seen.has(name)) continue;
    const game = play(s, s.deck, seed, (me) => place(me, name, at, false));
    const blank = play(s, s.deck, seed, (me) => place(me, name, at, true));
    count((out[name] ??= { n: 0, up: 0, down: 0, cast: 0 }), game, blank, name);
  }
}

/** The deck with one copy of a card replaced, keeping its place in the list (so each shuffle puts it there too). */
export function swapped(deck: Deck, out: string, into: string): Deck {
  let done = false;
  const categories = deck.categories.map((c) => {
    if (c.excluded || done) return c;
    const i = c.cards.findIndex((e) => e.name === out);
    if (i < 0) return c;
    done = true;
    const e = c.cards[i];
    // The library is made in list order, so the last of several copies is the one replaced.
    const instead = [...(e.count > 1 ? [{ ...e, count: e.count - 1 }] : []), { name: into, count: 1 }];
    return { ...c, cards: [...c.cards.slice(0, i), ...instead, ...c.cards.slice(i + 1)] };
  });
  if (!done) throw new Error(`${out} isn't in ${deck.name}`);
  return { ...deck, categories };
}

/** The swap test on one shuffle: `t.up` counts shuffles the new card won. */
export function swapTest(s: Setup, other: Deck, into: string, seed: number, t: Tally): void {
  count(t, play(s, other, seed), play(s, s.deck, seed), into);
}
