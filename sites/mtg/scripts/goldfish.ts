// Play goldfish games from the command line and write the logs as Markdown.
//   node scripts/goldfish.ts [--decks zask,sliver] [--games 200] [--logged 10] [--turns 6] [--seed 1] [--data <dir>] [--out <dir>]
//                            [--forge <forge_scripts.json>|none] [--engines <dir>] [--table [--opponents <dir>] [--cards <cards.json>] [--seat 1-4|rotate]]
// Decks and cards come from the Deck Shelf server (http://127.0.0.1:8765, or --server <url>) unless --data names a folder
// with decks.json and cards.json (python DeckSite/build_data.py <dir>).
// --table plays against the fixed opponents (MTG/Goldfish/opponents/*.json) instead, 20 turns by default, and
// writes <deck>.table.md and TABLE.md. Their card data comes from MTG/DeckSite/data/cards.json (--cards). Our seat in the
// turn order rotates with the seed unless --seat fixes it.
// --record also adds the games to MTG/Goldfish/stats.json, which the page's card catalog shows, and writes the
// reports to MTG/Goldfish. --more records games from seeds not played yet, to firm up the same result; it leaves
// the reports alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cards, Deck } from "../src/lib/types.ts";
import { atTable, goldfish, type OpponentSpec } from "../src/lib/goldfish/engine.ts";
import { deckReport, indexReport, tableIndexReport } from "../src/lib/goldfish/report.ts";
import type { EngineSpec } from "../src/lib/goldfish/checks.ts";
import { addRun, fishCounts, listKey, nextSeed, tableCounts, type Run } from "../src/lib/catalog.ts";
import { args, keys, load, loadOpponents, loadRuns, loadScripts, mtg, saveRuns } from "./sim.ts";

const decks = await load<Deck[]>("decks");
let cards = await load<Cards>("cards");
const wanted = args.get("decks")?.split(",");
const chosen = decks.filter((d) => (wanted ? wanted.includes(d.id) : d.status === "complete" || d.status === "in_progress"));
const table = args.has("table");
// The summary covers --games games; the first --logged of them are written out turn by turn.
const games = Number(args.get("games") ?? 200);
const logged = Number(args.get("logged") ?? 10);
const turns = Number(args.get("turns") ?? (table ? 20 : 6));
const seed = Number(args.get("seed") ?? 1);
const seat = !args.get("seat") || args.get("seat") === "rotate" ? "rotate" as const : Number(args.get("seat"));
const more = args.has("more");
const record = more || args.has("record");
const out = args.get("out") ?? (record ? join(mtg, "Goldfish") : "goldfish");
// The catalog compares decks, so it only takes games played the standard way.
const odd = ["forge", "engines", "opponents", "cards", "data", "turns", ...(seat === "rotate" ? [] : ["seat"]), ...(more ? ["seed"] : [])].filter((k) => args.has(k));
if (record && odd.length) throw new Error(`--record and --more can't be used with --${odd.join(", --")}`);
const scripts = loadScripts();
// Engine checks per deck: --engines <dir>, default MTG/Goldfish/engines/<deck>.json.
const enginesDir = args.get("engines") ?? join(mtg, "Goldfish/engines");
const specOf = (id: string): EngineSpec | undefined => {
  const p = join(enginesDir, `${id}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
};
// The fixed opponents and their cards.
let opponents: OpponentSpec[] = [];
if (table) {
  const all = loadOpponents();
  opponents = all.opponents;
  cards = { ...all.cards, ...cards };
}
mkdirSync(out, { recursive: true });

const statsPath = join(mtg, "Goldfish/stats.json");
const { rules, basis: basisOf } = keys(cards, scripts, opponents, turns);

const rows = [];
for (const deck of chosen) {
  const t0 = Date.now();
  const spec = specOf(deck.id);
  const kind = table ? "table" as const : "goldfish" as const;
  const list = listKey(deck);
  // Goldfish results include the engine check, which can look at the deck's categories.
  const basis = basisOf(deck, table ? null : [spec, deck.categories.filter((c) => !c.excluded).map((c) => [c.name, c.cards.map((e) => e.name)])]);
  const first = more ? nextSeed(loadRuns<Run>(statsPath), { kind, deck: deck.id, basis }) : seed;
  const results = table ? atTable(deck, cards, opponents, games, { turns, seed: first, scripts, seat }) : goldfish(deck, cards, games, { turns, seed: first, scripts });
  if (record) {
    const base = { deck: deck.id, version: deck.version, list, rules, basis, from: first, games, at: new Date().toISOString() };
    const run: Run = table ? { ...base, kind: "table", stats: tableCounts(results) } : { ...base, kind: "goldfish", stats: fishCounts(deck, results, spec) };
    const r = addRun(loadRuns<Run>(statsPath), run); // read again: another run may have saved meanwhile
    if (r.added) saveRuns(statsPath, r.runs);
    console.log(`${deck.id}: seeds ${first}-${first + games - 1} ${r.added ? "recorded" : "not recorded (more games with these seeds already are)"}`);
  }
  if (more) continue;
  writeFileSync(join(out, `${deck.id}${table ? ".table" : ""}.md`), deckReport(deck, results, logged, spec, opponents));
  rows.push({ deck, games: results, spec });
  console.log(`${deck.id}: ${games} games in ${Date.now() - t0} ms`);
}
// Recording only some decks leaves the summary of all of them alone.
if (!more && !(record && wanted)) writeFileSync(join(out, table ? "TABLE.md" : "README.md"), table ? tableIndexReport(rows) : indexReport(rows));
console.log(more ? `added to ${statsPath}` : `wrote ${out}`);
