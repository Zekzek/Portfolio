import { describe, expect, it } from "vitest";
import { addTallies, drawResults, effect, normalTail, rate, standOut, swapResults, type RatingRun } from "../src/lib/ratings";
import { BLANK, DRAWS, drawFor, drawTest, place, swapped, swapTest, type Setup, type Tally } from "../src/lib/goldfish/rate";
import { DEFAULT_POLICY, playTable } from "../src/lib/goldfish/engine";
import type { Card, Cards, Deck } from "../src/lib/types";

const tally = (n: number, up: number, down: number, cast = n): Tally => ({ n, up, down, cast });

describe("card rating numbers", () => {
  it("measures a change in win rate, its range and its chance of being luck", () => {
    const e = effect(tally(2000, 400, 200));
    expect(e.change).toBeCloseTo(0.1);
    expect(e.margin).toBeCloseTo(0.0235, 3);
    expect(e.p).toBeLessThan(1e-10);
    expect(effect(tally(2000, 300, 300))).toMatchObject({ change: 0, p: 1 });
    expect(effect(tally(100, 0, 0))).toMatchObject({ change: 0, p: 1 });
    expect(effect(tally(0, 0, 0)).margin).toBe(1);
    // One changed shuffle says nothing, whatever the number of games.
    expect(effect(tally(5000, 1, 0)).p).toBe(1);
    expect(normalTail(1.96)).toBeCloseTo(0.05, 3);
    expect(normalTail(0)).toBeCloseTo(1, 5);
  });

  it("needs stronger evidence when many cards are tested", () => {
    expect(standOut({ a: 0.04 })).toEqual(new Set(["a"]));
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`c${i}`, (i + 1) / 61]));
    expect(standOut({ ...many, a: 0.04 }).size).toBe(0);
    expect(standOut({ ...many, a: 1e-6 })).toEqual(new Set(["a"]));
    expect(standOut({})).toEqual(new Set());
  });

  it("only rates cards it can, and calls the rest unclear", () => {
    const r = rate({
      gaps: ["Half read"],
      cards: { Good: tally(2000, 400, 200), Bad: tally(2000, 200, 400), Even: tally(2000, 300, 310), "Half read": tally(2000, 500, 100), Fog: tally(2000, 100, 400, 0) },
    });
    expect(r.map((x) => [x.name, x.verdict])).toEqual([["Good", "helps"], ["Even", "unclear"], ["Bad", "hurts"], ["Half read", "gaps"], ["Fog", "uncast"]]);
  });

  it("adds up shuffles of the same test only", () => {
    const run = (from: number, basis: string, extra: Partial<RatingRun> = {}): RatingRun => ({
      kind: "draw", deck: "zask", version: 1, list: "L", rules: "R", basis, from, games: 32, at: `2026-01-0${from > 1 ? 2 : 1}T00:00:00Z`, cards: { A: tally(32, 5, 2) }, gaps: [], ...extra,
    });
    const runs = [run(1, "B1"), run(33, "B1"), run(1, "B2", { at: "2026-01-03T00:00:00Z" }), run(1, "S1", { kind: "swap", swap: { out: "A", in: "B" } })];
    const [now, before] = drawResults(runs, "zask");
    expect([now.basis, now.cards.A.n, before.basis, before.games, before.cards.A]).toEqual(["B2", 32, "B1", 64, tally(64, 10, 4)]);
    expect(swapResults(runs, "zask").map((r) => r.swap)).toEqual([{ out: "A", in: "B" }]);
    expect(runs[0].cards.A.n).toBe(32); // what's recorded doesn't change
    expect(addTallies({ A: tally(1, 1, 0) }, { B: tally(2, 0, 1) })).toEqual({ A: tally(1, 1, 0), B: tally(2, 0, 1) });
  });
});

describe("card rating games", () => {
  const card = (name: string, type_line: string, oracle_text = "", extra: Partial<Card> = {}): Card => ({ name, type_line, oracle_text, ...extra });
  // Only the Wurm can win a game here: everything else is a land or too expensive to cast.
  const cards: Cards = {
    Forest: card("Forest", "Basic Land — Forest", "({T}: Add {G}.)", { produced_mana: ["G"], cmc: 0 }),
    Brick: card("Brick", "Artifact", "", { mana_cost: "{9}{9}", cmc: 18 }), // nobody can cast these
    "Giant Wurm": card("Giant Wurm", "Creature — Wurm", "", { mana_cost: "{G}", cmc: 1, power: "40", toughness: "40", colors: ["G"] }),
    Dud: card("Dud", "Artifact", "", { mana_cost: "{9}{9}", cmc: 18 }),
    "Other Dud": card("Other Dud", "Artifact", "", { mana_cost: "{9}{9}", cmc: 18 }),
  };
  const deck = {
    id: "t", name: "Test", colors: "G", status: "complete", commanderNames: [], commanders: [],
    categories: [
      { name: "All", cards: [{ name: "Forest", count: 40 }, { name: "Brick", count: 57 }, { name: "Giant Wurm", count: 1 }, { name: "Dud", count: 1 }] },
      { name: "Sideboard", excluded: true, cards: [{ name: "Other Dud", count: 1 }] },
    ],
  } as unknown as Deck;
  const opponent = { name: "Opp", archetype: "x", colors: "G", commander: "Brick", policy: DEFAULT_POLICY, library: ["Forest", "Brick"], pad: ["Forest", "Brick"] };
  const s: Setup = { deck, cards, scripts: {}, turns: 14, opponents: [opponent, { ...opponent, name: "Opp 2" }, { ...opponent, name: "Opp 3" }] };

  it("tests every draw in every seat equally", () => {
    const at = Array.from({ length: 32 }, (_, i) => `${i % 4}/${drawFor(i + 1)}`);
    expect(new Set(at).size).toBe(4 * DRAWS);
  });

  it("plays the card and the blank in the same place, and nothing else differs", () => {
    for (let seed = 1; seed <= 32; seed++) {
      const at = drawFor(seed);
      let seen = false;
      const library = (blank: boolean) => {
        let cardsNow: string[] = [];
        playTable(deck, cards, seed, {}, s.opponents, 1, "rotate", (me) => {
          seen = me.openingSeen().includes("Dud");
          if (!seen) place(me, "Dud", at, blank);
          cardsNow = me.library.map((c) => `${c.uid} ${c.name}`);
        });
        return cardsNow;
      };
      const [withCard, withBlank] = [library(false), library(true)];
      if (seen) continue;
      expect(withCard[at]).toMatch(/ Dud$/);
      expect(withBlank[at]).toMatch(/ Blank$/);
      expect(withCard.map((c, i) => (i === at ? "" : c))).toEqual(withBlank.map((c, i) => (i === at ? "" : c)));
    }
  });

  it("gives a blank exactly zero: not one game is different", () => {
    // Real cards around it, so the games can be won and lost, and the tested card is itself a blank.
    const withBlank = {
      ...deck,
      categories: [{ name: "All", cards: [{ name: "Forest", count: 40 }, { name: "Brick", count: 48 }, { name: "Giant Wurm", count: 10 }, { name: "Dud", count: 1 }] }],
    } as unknown as Deck;
    const out: Record<string, Tally> = {};
    const games: string[] = [];
    for (let seed = 1; seed <= 64; seed++) {
      drawTest({ ...s, deck: withBlank }, ["Dud"], seed, out);
      const g = playTable(withBlank, cards, seed, {}, s.opponents, s.turns);
      games.push(g.table!.result);
    }
    expect(new Set(games).size).toBeGreaterThan(1);
    expect(out.Dud).toMatchObject({ up: 0, down: 0, cast: 0 });
    expect(out.Dud.n).toBeGreaterThan(40);
    expect(BLANK.hold).toBeTruthy();
  }, 60000);

  it("finds that a card that can't be cast does nothing, and a huge one helps", () => {
    const out: Record<string, Tally> = {};
    for (let seed = 1; seed <= 64; seed++) drawTest(s, ["Dud", "Giant Wurm"], seed, out);
    expect(out.Dud.cast).toBe(0);
    expect([out.Dud.up, out.Dud.down]).toEqual([0, 0]);
    expect(out["Giant Wurm"].up).toBeGreaterThan(out["Giant Wurm"].down + 5);
    expect(out["Giant Wurm"].n).toBeLessThanOrEqual(64);
  }, 60000);

  it("swaps one card, keeping its place, and leaves the deck alone", () => {
    const other = swapped(deck, "Giant Wurm", "Other Dud");
    expect(other.categories[0].cards.map((e) => `${e.count} ${e.name}`)).toEqual(["40 Forest", "57 Brick", "1 Other Dud", "1 Dud"]);
    expect(swapped(deck, "Forest", "Other Dud").categories[0].cards.slice(0, 2)).toEqual([{ name: "Forest", count: 39 }, { name: "Other Dud", count: 1 }]);
    expect(deck.categories[0].cards[2].name).toBe("Giant Wurm");
    expect(() => swapped(deck, "Other Dud", "Forest")).toThrow(/isn't in/); // only in the sideboard
    // One uncastable card for another changes nothing; losing the Wurm does.
    const same = tally(0, 0, 0), worse = tally(0, 0, 0);
    for (let seed = 1; seed <= 16; seed++) {
      swapTest(s, swapped(deck, "Dud", "Other Dud"), "Other Dud", seed, same);
      swapTest(s, other, "Other Dud", seed, worse);
    }
    expect(same).toEqual(tally(16, 0, 0, 0));
    expect(worse.down).toBeGreaterThan(worse.up);
  }, 60000);
});
