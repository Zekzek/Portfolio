import { describe, expect, it } from "vitest";
import { addRun, histMedian, likely, listKey, nextSeed, tableResults, whatChanged, type Run, type TableRun } from "../src/lib/catalog";
import { href, parseRoute } from "../src/lib/route";
import type { Deck } from "../src/lib/types";

const run = (from: number, games: number, won: number, extra: Partial<TableRun> = {}): TableRun => ({
  kind: "table", deck: "zask", version: 1, list: "L1", rules: "R1", basis: "B1", from, games, at: `2026-01-01T00:00:${String(from % 60).padStart(2, "0")}Z`,
  stats: {
    won, lost: games - won, unfinished: 0, places: [won, games - won, 0, 0],
    seats: [1, 2, 3, 4].map((s) => ({ games: games / 4, won: s === 1 ? won : 0 })),
    winTurns: { 10: won }, deathTurns: { 8: games - won },
    deaths: [{ by: "Boros", how: "combat", n: games - won }], opponents: [{ name: "Boros", byUs: won, byOthers: 0 }],
  },
  ...extra,
});

describe("card catalog", () => {
  it("adds up different seeds of the same thing", () => {
    let runs: Run[] = addRun([], run(1, 100, 40)).runs;
    expect(nextSeed(runs, run(1, 1, 0))).toBe(101);
    runs = addRun(runs, run(101, 100, 60)).runs;
    const [r, ...rest] = tableResults(runs, "zask");
    expect(rest).toEqual([]);
    expect([r.games, r.stats.won, r.stats.lost]).toEqual([200, 100, 100]);
    expect(r.stats.places).toEqual([100, 100, 0, 0]);
    expect(r.stats.seats[0]).toEqual({ games: 50, won: 100 });
    expect(r.stats.winTurns).toEqual({ 10: 100 });
    expect(r.stats.deaths).toEqual([{ by: "Boros", how: "combat", n: 100 }]);
    expect(r.stats.opponents).toEqual([{ name: "Boros", byUs: 100, byOthers: 0 }]);
    // Adding up doesn't change what's recorded.
    expect((runs[0] as TableRun).stats.deaths[0].n).toBe(60);
  });

  it("never counts the same seeds twice", () => {
    const runs = addRun([], run(1, 100, 40)).runs;
    expect(tableResults(addRun(runs, run(1, 100, 40)).runs, "zask")[0].games).toBe(100);
    expect(addRun(runs, run(1, 20, 8))).toEqual({ runs, added: false });
    const bigger = addRun(runs, run(1, 200, 80));
    expect(bigger.added).toBe(true);
    expect(tableResults(bigger.runs, "zask")[0].games).toBe(200);
  });

  it("keeps the old result as history when the list or simulator changes", () => {
    const runs = addRun([run(1, 100, 40)], run(1, 100, 55, { basis: "B2", list: "L2", version: 2, at: "2026-02-01T00:00:00Z" })).runs;
    const [now, before] = tableResults(runs, "zask");
    expect([now.version, now.stats.won, before.version, before.stats.won]).toEqual([2, 55, 1, 40]);
    expect(whatChanged(now, before)).toBe("card list");
    expect(whatChanged({ list: "L1", rules: "R2" }, before)).toBe("simulator or opponents");
    expect(tableResults(runs, "sliver")).toEqual([]);
  });

  it("knows a list by its cards, not by categories or the sideboard", () => {
    const deck = (categories: Deck["categories"]) => ({ commanderNames: ["Zask"], categories }) as Deck;
    const e = (name: string, count = 1) => ({ name, count });
    const a = listKey(deck([{ name: "A", cards: [e("Forest", 2), e("Swamp")] }]));
    expect(listKey(deck([{ name: "B", cards: [e("Swamp")] }, { name: "C", cards: [e("Forest"), e("Forest")] }, { name: "Sideboard", excluded: true, cards: [e("Plains")] }]))).toBe(a);
    expect(listKey(deck([{ name: "A", cards: [e("Forest", 3), e("Swamp")] }]))).not.toBe(a);
  });

  it("gives medians and likely ranges", () => {
    expect(histMedian({ 3: 1, 10: 2 })).toBe(10);
    expect(histMedian({})).toBe(null);
    const r = likely(92, 200);
    expect(r.rate).toBeCloseTo(0.46);
    expect([r.lo.toFixed(2), r.hi.toFixed(2)]).toEqual(["0.39", "0.53"]);
    expect(likely(0, 200).lo).toBe(0);
    expect(likely(0, 0)).toEqual({ rate: 0, lo: 0, hi: 1 });
  });

  it("has its own address", () => {
    expect(parseRoute(href({ view: "catalog" }))).toEqual({ view: "catalog" });
  });
});
