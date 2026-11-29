// Play goldfish games from the command line and write the logs as Markdown.
//   node scripts/goldfish.ts [--decks zask,sliver] [--games 200] [--logged 10] [--turns 6] [--seed 1] [--data <dir>] [--out <dir>] [--forge <forge_scripts.json>|none]
// Decks and cards come from the Deck Shelf server (http://127.0.0.1:8765) unless --data names a folder
// with decks.json and cards.json (python DeckSite/build_data.py <dir>).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cards, Deck } from "../src/lib/types.ts";
import { goldfish } from "../src/lib/goldfish/engine.ts";
import { deckReport, indexReport } from "../src/lib/goldfish/report.ts";
import type { EngineSpec } from "../src/lib/goldfish/checks.ts";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1] ?? "");

async function load<T>(name: string): Promise<T> {
  const dir = args.get("data");
  if (dir) return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  const r = await fetch(`http://127.0.0.1:8765/data/${name}.json`);
  if (!r.ok) throw new Error(`${name}.json: ${r.status} (is the Deck Shelf server running?)`);
  return r.json() as Promise<T>;
}

const decks = await load<Deck[]>("decks");
const cards = await load<Cards>("cards");
const wanted = args.get("decks")?.split(",");
const chosen = decks.filter((d) => (wanted ? wanted.includes(d.id) : d.status === "complete" || d.status === "in_progress"));
// The summary covers --games games; the first --logged of them are written out turn by turn.
const games = Number(args.get("games") ?? 200);
const logged = Number(args.get("logged") ?? 10);
const turns = Number(args.get("turns") ?? 6);
const seed = Number(args.get("seed") ?? 1);
const out = args.get("out") ?? "goldfish";
// Forge rules scripts (python DeckSite/tools/forge_scripts.py); --forge none reads oracle text only.
const mtg = process.env.MTG_DIR ?? join(import.meta.dirname, "../../../../../OneDrive/Documents/MTG");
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
mkdirSync(out, { recursive: true });

const rows = [];
for (const deck of chosen) {
  const t0 = Date.now();
  const results = goldfish(deck, cards, games, { turns, seed, scripts });
  const spec = specOf(deck.id);
  writeFileSync(join(out, `${deck.id}.md`), deckReport(deck, results, logged, spec));
  rows.push({ deck, games: results, spec });
  console.log(`${deck.id}: ${games} games in ${Date.now() - t0} ms`);
}
writeFileSync(join(out, "README.md"), indexReport(rows));
console.log(`wrote ${out}`);
