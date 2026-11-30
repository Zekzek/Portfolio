// Shared by the simulator's scripts (goldfish.ts, rate.ts): their options, the decks, cards, rules scripts and
// fixed opponents, and the keys that say which recorded games can be added up (lib/catalog.ts).
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, listKey } from "../src/lib/catalog.ts";
import type { OpponentSpec } from "../src/lib/goldfish/engine.ts";
import type { Cards, Deck } from "../src/lib/types.ts";

/** --name value, or --name alone (""). */
export const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, "");
  const v = process.argv[i + 1];
  if (v == null || v.startsWith("--")) args.set(k, "");
  else { args.set(k, v); i++; }
}

export const mtg = process.env.MTG_DIR ?? join(import.meta.dirname, "../../../../../OneDrive/Documents/MTG");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** decks or cards, from the Deck Shelf server or a folder (--data). */
export async function load<T>(name: string): Promise<T> {
  const dir = args.get("data");
  if (dir) return readJson(join(dir, `${name}.json`));
  const r = await fetch(`${args.get("server") || "http://127.0.0.1:8765"}/data/${name}.json`);
  if (!r.ok) throw new Error(`${name}.json: ${r.status} (is the Deck Shelf server running?)`);
  return r.json() as Promise<T>;
}

/** Forge rules scripts (python DeckSite/tools/forge_scripts.py); --forge none reads oracle text only. */
export function loadScripts(): Record<string, string> {
  const path = args.get("forge") ?? join(mtg, "DeckSite/data/forge_scripts.json");
  if (path === "none") return {};
  try {
    return readJson(path).scripts;
  } catch {
    console.log(`no Forge scripts at ${path}; reading oracle text only`);
    return {};
  }
}

/** The fixed opponents, and every card we have text for (theirs aren't all in our decks). */
export function loadOpponents(): { opponents: OpponentSpec[]; cards: Cards } {
  const dir = args.get("opponents") || join(mtg, "Goldfish/opponents");
  return {
    opponents: readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ id: f.replace(/\.json$/, ""), ...readJson(join(dir, f)) })),
    cards: readJson(args.get("cards") || join(mtg, "DeckSite/data/cards.json")).cards,
  };
}

/** What decides a game besides its seed. `rules`: the simulator, the opponents and the length of a game.
 *  `basis`: those, the deck's cards as the simulator reads them, and anything else that matters (`extra`). */
export function keys(cards: Cards, scripts: Record<string, string>, opponents: OpponentSpec[], turns: number) {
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
  const basis = (deck: Deck, extra: unknown = null) => {
    const played = [...deck.commanderNames, ...deck.categories.filter((c) => !c.excluded).flatMap((c) => c.cards.map((e) => e.name))];
    return hash(JSON.stringify([rules, listKey(deck), cardText(played), extra]));
  };
  return { rules, basis };
}

/** Recorded runs, one per line so git can show what changed. Saved through a second file, so a run that's
 *  stopped halfway can't leave a broken one. */
export const loadRuns = <R>(path: string): R[] => (existsSync(path) ? readJson(path).runs : []);
export function saveRuns(path: string, runs: unknown[]) {
  writeFileSync(`${path}.tmp`, `{"runs":[\n${runs.map((x) => JSON.stringify(x)).join(",\n")}\n]}\n`);
  renameSync(`${path}.tmp`, path);
}
