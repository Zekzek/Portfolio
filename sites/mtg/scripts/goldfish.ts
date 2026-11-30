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
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cards, Deck } from "../src/lib/types.ts";
import { atTable, goldfish, type OpponentSpec } from "../src/lib/goldfish/engine.ts";
import { deckReport, indexReport, tableIndexReport } from "../src/lib/goldfish/report.ts";
import type { EngineSpec } from "../src/lib/goldfish/checks.ts";
import { addRun, fishCounts, hash, listKey, nextSeed, tableCounts, type CatalogData, type Run } from "../src/lib/catalog.ts";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, "");
  const v = process.argv[i + 1];
  if (v == null || v.startsWith("--")) args.set(k, "");
  else { args.set(k, v); i++; }
}

async function load<T>(name: string): Promise<T> {
  const dir = args.get("data");
  if (dir) return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  const r = await fetch(`${args.get("server") || "http://127.0.0.1:8765"}/data/${name}.json`);
  if (!r.ok) throw new Error(`${name}.json: ${r.status} (is the Deck Shelf server running?)`);
  return r.json() as Promise<T>;
}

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
// Forge rules scripts (python DeckSite/tools/forge_scripts.py); --forge none reads oracle text only.
const mtg = process.env.MTG_DIR ?? join(import.meta.dirname, "../../../../../OneDrive/Documents/MTG");
const more = args.has("more");
const record = more || args.has("record");
const out = args.get("out") ?? (record ? join(mtg, "Goldfish") : "goldfish");
// The catalog compares decks, so it only takes games played the standard way.
const odd = ["forge", "engines", "opponents", "cards", "data", "turns", ...(seat === "rotate" ? [] : ["seat"]), ...(more ? ["seed"] : [])].filter((k) => args.has(k));
if (record && odd.length) throw new Error(`--record and --more can't be used with --${odd.join(", --")}`);
const forgePath = args.get("forge") ?? join(mtg, "DeckSite/data/forge_scripts.json");
let scripts: Record<string, string> = {};
if (forgePath !== "none") {
  try {
    scripts = JSON.parse(readFileSync(forgePath, "utf8")).scripts;
  } catch {
    console.log(`no Forge scripts at ${forgePath}; reading oracle text only`);
  }
}
// Engine checks per deck: --engines <dir>, default MTG/Goldfish/engines/<deck>.json.
const enginesDir = args.get("engines") ?? join(mtg, "Goldfish/engines");
const specOf = (id: string): EngineSpec | undefined => {
  const p = join(enginesDir, `${id}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
};
// The fixed opponents and their cards.
let opponents: OpponentSpec[] = [];
if (table) {
  const dir = args.get("opponents") || join(mtg, "Goldfish/opponents");
  opponents = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ id: f.replace(/\.json$/, ""), ...JSON.parse(readFileSync(join(dir, f), "utf8")) }));
  const all = JSON.parse(readFileSync(args.get("cards") || join(mtg, "DeckSite/data/cards.json"), "utf8")).cards as Cards;
  cards = { ...all, ...cards };
}
mkdirSync(out, { recursive: true });

// What decides a game besides its seed, for the catalog: the simulator, the opponents, and the deck's cards.
const statsPath = join(mtg, "Goldfish/stats.json");
const loadStats = (): CatalogData => (existsSync(statsPath) ? JSON.parse(readFileSync(statsPath, "utf8")) : { runs: [] });
const cardText = (names: string[]) => {
  const all = new Set(names);
  for (const n of all) for (const m of (scripts[n] ?? "").matchAll(/^CopyFaceFrom:(.+?)\s*$/gm)) all.add(m[1]);
  return [...all].sort().map((n) => {
    const c = cards[n];
    return [n, scripts[n], c?.mana_cost, c?.cmc, c?.type_line, c?.oracle_text, c?.power, c?.toughness, c?.colors, c?.keywords, c?.produced_mana];
  });
};
const lib = join(import.meta.dirname, "../src/lib/goldfish");
const source = ["engine", "forge", "mana", "tagger"].map((f) => readFileSync(join(lib, `${f}.ts`), "utf8").replace(/\r/g, ""));
const rules = hash(JSON.stringify([source, turns, opponents, cardText(opponents.flatMap((o) => [o.commander, ...o.library, ...(o.pad ?? [])]))]));

const rows = [];
for (const deck of chosen) {
  const t0 = Date.now();
  const spec = specOf(deck.id);
  const kind = table ? "table" as const : "goldfish" as const;
  const list = listKey(deck);
  const cats = deck.categories.filter((c) => !c.excluded).map((c) => [c.name, c.cards.map((e) => e.name)] as const);
  // Goldfish results include the engine check, which can look at the deck's categories.
  const basis = hash(JSON.stringify([rules, list, cardText([...deck.commanderNames, ...cats.flatMap((c) => c[1])]), table ? null : [spec, cats]]));
  const first = more ? nextSeed(loadStats().runs, { kind, deck: deck.id, basis }) : seed;
  const results = table ? atTable(deck, cards, opponents, games, { turns, seed: first, scripts, seat }) : goldfish(deck, cards, games, { turns, seed: first, scripts });
  if (record) {
    const base = { deck: deck.id, version: deck.version, list, rules, basis, from: first, games, at: new Date().toISOString() };
    const run: Run = table ? { ...base, kind: "table", stats: tableCounts(results) } : { ...base, kind: "goldfish", stats: fishCounts(deck, results, spec) };
    const r = addRun(loadStats().runs, run); // read again: another run may have saved meanwhile
    if (r.added) {
      writeFileSync(`${statsPath}.tmp`, `{"runs":[\n${r.runs.map((x) => JSON.stringify(x)).join(",\n")}\n]}\n`);
      renameSync(`${statsPath}.tmp`, statsPath);
    }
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
