// Rate a deck's cards with paired games at the fixed table (src/lib/goldfish/rate.ts says how), and add the
// results to MTG/Goldfish/ratings.json, which the deck's page shows.
//   node scripts/rate.ts --deck zask                                        every nonland card, against a blank
//   node scripts/rate.ts --deck zask --cards "Sol Ring;Maskwood Nexus"      just these (shown, never saved)
//   node scripts/rate.ts --deck zask --swap "Maskwood Nexus => Scute Mob"   replace a card in the deck
// --shuffles N (default 2048; 8192 for a swap)   --more: shuffles not tested yet, added to the same result
// --workers N   --server <url>   --dry: show the result, save nothing
import { cpus } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { Cards, Deck } from "../src/lib/types.ts";
import { addRun, listKey, nextSeed } from "../src/lib/catalog.ts";
import { Player, Table } from "../src/lib/goldfish/engine.ts";
import { drawTest, swapped, swapTest, type Setup, type Tally } from "../src/lib/goldfish/rate.ts";
import { addTallies, effect, rate, type RatingRun } from "../src/lib/ratings.ts";
import { args, keys, load, loadOpponents, loadRuns, loadScripts, mtg, saveRuns } from "./sim.ts";

interface Job { setup: Setup; names: string[]; swap?: { out: string; in: string }; from: number; shuffles: number; worker: number; workers: number }

if (!isMainThread) {
  const { setup, names, swap, from, shuffles, worker, workers } = workerData as Job;
  const out: Record<string, Tally> = {};
  const other = swap && swapped(setup.deck, swap.out, swap.in);
  let done = 0;
  for (let i = worker; i < shuffles; i += workers) {
    if (swap && other) swapTest(setup, other, swap.in, from + i, (out[swap.in] ??= { n: 0, up: 0, down: 0, cast: 0 }));
    else drawTest(setup, names, from + i, out);
    if (++done % 8 === 0) parentPort!.postMessage({ done: 8 });
  }
  parentPort!.postMessage({ out });
} else {
  const TURNS = 20;
  // Ratings are only comparable when they're all made the same way.
  const odd = ["forge", "opponents", "data", "seed", "turns", "seat"].filter((k) => args.has(k));
  if (odd.length) throw new Error(`rate.ts doesn't take --${odd.join(", --")}`);
  const deck = (await load<Deck[]>("decks")).find((d) => d.id === args.get("deck"));
  if (!deck) throw new Error(`--deck: no deck called "${args.get("deck") ?? ""}"`);
  // --cards is a list of names here, so it mustn't be read as goldfish.ts's path to cards.json.
  const only = args.get("cards")?.split(";").map((n) => n.trim()).filter(Boolean);
  args.delete("cards");
  const { opponents, cards: every } = loadOpponents();
  const cards: Cards = { ...every, ...(await load<Cards>("cards")) };
  const scripts = loadScripts();

  const played = deck.categories.filter((c) => !c.excluded).flatMap((c) => c.cards.map((e) => e.name));
  const isLand = (n: string) => /\bLand\b/.test((cards[n]?.type_line ?? "").split("//")[0]);
  const pair = args.get("swap")?.split("=>").map((x) => x.trim());
  if (args.has("swap") && (pair?.length !== 2 || !pair[0] || !pair[1])) throw new Error('--swap wants "Card in the deck => Card to try"');
  const swap = pair ? { out: pair[0]!, in: pair[1]! } : undefined;
  const names = only ?? [...new Set(played)].filter((n) => !isLand(n));
  for (const n of swap ? [swap.out] : names) if (!played.includes(n)) throw new Error(`${n} isn't in ${deck.name} (its sideboard doesn't count)`);
  if (swap && !cards[swap.in]) throw new Error(`no card text for ${swap.in}: add it to a deck's sideboard first (deck.py add --category Sideboard)`);
  if (swap && played.includes(swap.in) && !/^Basic Land/.test(cards[swap.in]?.type_line ?? "")) throw new Error(`${swap.in} is already in ${deck.name}`);

  const path = join(mtg, "Goldfish/ratings.json");
  const { rules, basis } = keys(cards, scripts, opponents, TURNS);
  const method = readFileSync(join(import.meta.dirname, "../src/lib/goldfish/rate.ts"), "utf8").replace(/\r/g, "");
  const kind = swap ? "swap" as const : "draw" as const;
  const key = { kind, deck: deck.id, basis: basis(swap ? swapped(deck, swap.out, swap.in) : deck, [method, kind, swap ? [swap, basis(deck)] : null]) };
  const from = args.has("more") ? nextSeed(loadRuns<RatingRun>(path), key) : 1;
  const shuffles = Number(args.get("shuffles") || (swap ? 8192 : 2048));
  if (!(shuffles > 0) || shuffles % 32) throw new Error("--shuffles must be a multiple of 32, so every seat and draw is tested equally");
  const save = !args.has("dry") && !only;

  const setup: Setup = { deck, cards, scripts, opponents, turns: TURNS };
  // What the simulator leaves out of these cards: any such card isn't rated.
  const reader = new Table(false);
  const reading = new Player(swap ? swapped(deck, swap.out, swap.in) : deck, cards, 1, scripts, { table: reader });
  const gaps = reading.library.filter((c) => c.m.ignored.length && (swap ? c.name === swap.in : names.includes(c.name))).map((c) => c.name);

  const tested = reading.library.filter((c) => (swap ? c.name === swap.in : names.includes(c.name)));
  const minor = Object.fromEntries(tested.filter((c) => c.m.minor).map((c) => [c.name, c.m.minor!]));
  const workers = Math.min(shuffles, Number(args.get("workers")) || Math.max(1, cpus().length - 4));
  console.log(`${deck.name} v${deck.version}: ${swap ? `${swap.out} => ${swap.in}` : `${names.length} cards`}, shuffles ${from}-${from + shuffles - 1}, ${workers} workers`);
  const t0 = Date.now();
  let done = 0, shown = 0;
  const parts = await Promise.all(Array.from({ length: workers }, (_, worker) => new Promise<Record<string, Tally>>((resolve, reject) => {
    const job: Job = { setup, names, swap, from, shuffles, worker, workers };
    const w = new Worker(new URL(import.meta.url), { workerData: job });
    let out: Record<string, Tally> | null = null;
    w.on("message", (m: { done?: number; out?: Record<string, Tally> }) => {
      if (m.out) out = m.out;
      done += m.done ?? 0;
      if (done / shuffles >= shown + 0.1) { shown = Math.floor((10 * done) / shuffles) / 10; console.log(`  ${Math.round(100 * shown)}% after ${Math.round((Date.now() - t0) / 1000)} s`); }
    });
    w.on("error", reject);
    w.on("exit", (code) => (code === 0 && out ? resolve(out) : reject(new Error(`a worker stopped early (exit ${code})`))));
  })));
  const tallies = parts.reduce<Record<string, Tally>>((a, b) => addTallies(a, b), {});
  console.log(`done in ${Math.round((Date.now() - t0) / 1000)} s`);

  const pts = (x: number) => `${x >= 0 ? "+" : ""}${(100 * x).toFixed(1)}`;
  if (swap) {
    const t = tallies[swap.in], e = effect(t);
    console.log(`${swap.in} instead of ${swap.out}: ${pts(e.change)} ±${(100 * e.margin).toFixed(1)} points (${t.n} shuffles: ${t.up} won, ${t.down} lost by it; p=${e.p.toFixed(3)})${gaps.length ? `\n${swap.in} isn't fully simulated` : ""}`);
  } else {
    for (const r of rate({ cards: tallies, gaps })) {
      console.log(`${r.name.padEnd(34)} ${pts(r.change).padStart(6)} ±${(100 * r.margin).toFixed(1)}  ${r.verdict.padEnd(8)} cast in ${Math.round((100 * r.tally.cast) / Math.max(1, r.tally.n))}%`);
    }
  }

  if (save) {
    const run: RatingRun = { ...key, version: deck.version, list: listKey(deck), rules, from, games: shuffles, at: new Date().toISOString(), ...(swap ? { swap } : {}), cards: tallies, gaps, minor };
    const r = addRun(loadRuns<RatingRun>(path), run);
    if (r.added) saveRuns(path, r.runs);
    console.log(r.added ? `saved to ${path}` : "not saved: more shuffles with these seeds already are (use --more for new ones)");
  }
}
