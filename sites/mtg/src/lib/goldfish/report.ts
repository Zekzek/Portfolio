// Goldfish results as Markdown: a summary across games, then every game turn by turn.
import type { Deck } from "../types.ts";
import type { GameResult } from "./engine.ts";
import { checkedTurns, measure, runEngine, staleNames, type EngineSpec } from "./checks.ts";

export const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
// The median, then the middle 80% of games (10th–90th percentile), so one wild game doesn't set the range.
export const range = (xs: number[]) => `${fmt(median(xs))} (${pct(xs, 0.1)}–${pct(xs, 0.9)})`;
export const share = (n: number, of: number) => `${Math.round((100 * n) / Math.max(1, of))}%`;

export interface DeckSummary {
  deck: string;
  games: number;
  perTurn: { turn: number; lands: number[]; mana: number[]; spent: number[]; missed: number; noLand: number; damage: number[]; unaffordable: number[]; colorsShort: number }[];
  commander: Record<string, (number | null)[]>;
  mulligans: number[];
}

export function summarize(deck: Deck, games: GameResult[]): DeckSummary {
  const turns = games[0]?.turns.length ?? 0;
  const perTurn = Array.from({ length: turns }, (_, i) => ({
    turn: i + 1,
    lands: games.map((g) => g.turns[i].lands),
    mana: games.map((g) => g.turns[i].mana),
    spent: games.map((g) => g.turns[i].spent),
    missed: games.filter((g) => g.turns[i].landPlayed < g.turns[i].landAllowed).length,
    noLand: games.filter((g) => g.turns[i].landPlayed === 0).length,
    damage: games.map((g) => g.turns.slice(0, i + 1).reduce((n, t) => n + t.damage, 0)),
    unaffordable: games.map((g) => g.turns[i].unaffordable.length),
    colorsShort: games.filter((g) => g.turns[i].unaffordable.some((u) => u.why === "colors")).length,
  }));
  const commander: Record<string, (number | null)[]> = {};
  for (const name of deck.commanderNames) commander[name] = games.map((g) => g.commanderTurn[name] ?? null);
  return { deck: deck.id, games: games.length, perTurn, commander, mulligans: games.map((g) => g.mulligans) };
}

/** "cast in 98% of games (median turn 3); cast by T3 87%, ..." per commander. */
export function commanderLines(s: DeckSummary): { name: string; text: string }[] {
  return Object.entries(s.commander).map(([name, ts]) => {
    const cast = ts.filter((t): t is number => t != null);
    const by = s.perTurn.map((t) => `T${t.turn} ${share(cast.filter((c) => c <= t.turn).length, ts.length)}`).filter((x) => !x.endsWith(" 0%"));
    return { name, text: `cast in ${share(cast.length, ts.length)} of games${cast.length ? ` (median turn ${fmt(median(cast))}); cast by ${by.join(", ")}` : ""}` };
  });
}

export function mulliganText(s: DeckSummary): string {
  const mull = new Map<number, number>();
  for (const m of s.mulligans) mull.set(m, (mull.get(m) ?? 0) + 1);
  return [...mull.entries()].sort((a, b) => a[0] - b[0]).map(([m, n]) => `${m === 0 ? "kept 7" : `${m} mulligan${m > 1 ? "s" : ""}`} ${share(n, s.games)}`).join(", ");
}

/** Spells next turn's mana couldn't pay for at the end of the last turn, in at least 5% of games (all, for 20 games or fewer). */
export function unaffordableCards(games: GameResult[]): { name: string; cost: string; n: number; colors: number }[] {
  const last = (games[0]?.turns.length ?? 1) - 1;
  const short = new Map<string, { name: string; n: number; colors: number; cost: string }>();
  for (const g of games) for (const u of g.turns[last]?.unaffordable ?? []) {
    const e = short.get(u.name) ?? { name: u.name, n: 0, colors: 0, cost: u.cost };
    e.n++;
    if (u.why === "colors") e.colors++;
    short.set(u.name, e);
  }
  return [...short.values()].sort((a, b) => b.n - a.n).filter((e) => e.n >= games.length * 0.05 || games.length <= 20);
}

/** Cards still in hand after the last turn, and why, in at least 5% of games. */
export function stuckCards(games: GameResult[]): { label: string; n: number }[] {
  const stuck = new Map<string, number>();
  for (const g of games) for (const h of g.finalHand) {
    const k = `${h.name} (${h.why.startsWith("{") ? `couldn't afford ${h.why}` : h.why})`;
    stuck.set(k, (stuck.get(k) ?? 0) + 1);
  }
  return [...stuck.entries()].sort((a, b) => b[1] - a[1]).filter(([, n]) => n >= games.length * 0.05 || games.length <= 20).map(([label, n]) => ({ label, n }));
}

/** Cards that were cast with some of their text not simulated, and that text. */
export function unmodelledCards(games: GameResult[]): [string, string[]][] {
  const unmodelled = new Map<string, string[]>();
  for (const g of games) for (const [k, v] of Object.entries(g.unmodelled)) unmodelled.set(k, v.map((l) => l.replace(/\n/g, " ")));
  return [...unmodelled.entries()].sort();
}

/** The summary covers every game; only the first `logged` games are written out turn by turn. */
export function deckReport(deck: Deck, games: GameResult[], logged = 10, spec?: EngineSpec): string {
  const s = summarize(deck, games);
  const out: string[] = [];
  out.push(`# Goldfish: ${deck.name}`, "");
  out.push(`${games.length} games, ${s.perTurn.length} turns each, seeds ${games[0]?.seed}–${games[games.length - 1]?.seed}; the first ${Math.min(logged, games.length)} are logged below. No opponents: nothing is blocked, countered or removed.`, "");
  const oracle = games[0]?.oracleOnly ?? [];
  out.push(oracle.length ? `Cards read from oracle text (no Forge script): ${oracle.join(", ")}.` : "Every card was read from its Forge rules script.", "");
  out.push("## Summary", "");
  out.push("Median (middle 80% of games) at the end of each turn. *Mana* is what the board could make on the next turn before its land drop; *spent* is mana used that turn. *No land* is games that played no land that turn; *missed drop* also counts unused extra land plays (Azusa, Exploration). *Can't afford* is spells in hand at the end of the turn that next turn's mana can't pay for; *short on colours* is games where one of those had the mana in total but not the colours.", "");
  out.push("| Turn | Lands | Mana | Spent | No land | Missed drop | Can't afford | Short on colours | Damage so far |", "|---|---|---|---|---|---|---|---|---|");
  for (const t of s.perTurn) out.push(`| ${t.turn} | ${range(t.lands)} | ${range(t.mana)} | ${range(t.spent)} | ${share(t.noLand, s.games)} | ${share(t.missed, s.games)} | ${range(t.unaffordable)} | ${share(t.colorsShort, s.games)} | ${range(t.damage)} |`);
  out.push("");
  for (const c of commanderLines(s)) out.push(`- **${c.name}** ${c.text}`);
  out.push(`- Mulligans: ${mulliganText(s)}`);
  const last = s.perTurn.length - 1;
  const short = unaffordableCards(games);
  if (short.length) {
    out.push("", `### Can't afford at the end of turn ${last + 1}`, "");
    out.push(`Spells in hand that turn ${last + 2}'s mana (before its land drop) couldn't pay for, in at least 5% of games; *colours* is how often the total was there but not the colours.`, "");
    for (const e of short) out.push(`- ${e.name} ${e.cost}: ${share(e.n, games.length)}${e.colors ? ` (colours ${share(e.colors, e.n)})` : ""}`);
  }
  const stuck = stuckCards(games);
  if (stuck.length) {
    out.push("", "### Still in hand after the last turn", "");
    out.push(`Cards still in hand in at least 5% of games, by how often.`, "");
    for (const e of stuck) out.push(`- ${e.label}: ${share(e.n, games.length)}`);
  }
  const unmodelled = unmodelledCards(games);
  if (unmodelled.length) {
    out.push("", "### Cast, but some of their text isn't simulated", "");
    for (const [k, v] of unmodelled) out.push(`- **${k}**: ${v.join(" / ")}`);
  }
  out.push("");
  if (spec) out.push(...engineSection(deck, games, spec));
  games.slice(0, logged).forEach((g, i) => {
    out.push(`## Game ${i + 1} (seed ${g.seed})`, "");
    for (const w of g.mulliganWhy ?? []) out.push(`Mulligan (${w})`, "");
    out.push(`Kept ${g.kept.length}${g.mulligans ? ` after ${g.mulligans} mulligan${g.mulligans > 1 ? "s" : ""}` : ""}: ${g.kept.join(", ")}${g.bottomed.length ? `; bottomed ${g.bottomed.join(", ")}` : ""}`, "");
    for (const t of g.turns) {
      out.push(`**Turn ${t.turn}** — lands ${t.lands}, mana ${t.mana}, spent ${t.spent}${t.damage ? `, damage ${t.damage}` : ""}${t.gained ? `, gained ${t.gained} life` : ""}, hand ${t.hand}`, "");
      for (const l of t.lines) out.push(`- ${l.replace(/^ {2}/, "  ↳ ")}`);
      out.push("");
    }
    out.push(`Life ${g.life}, damage dealt ${g.damage}.`, "");
  });
  return out.join("\n");
}

/** "Is it working?": each engine's share of games online at T4–T6, each piece's share, what's missing, and board numbers. */
export function engineSection(deck: Deck, games: GameResult[], spec: EngineSpec): string[] {
  const out: string[] = ["## Is it working?", ""];
  const turns = checkedTurns(games);
  out.push(`Checked on the board at the end of each turn (after the end step), from MTG/Goldfish/engines/${deck.id}.json.${spec.note ? ` ${spec.note}` : ""}`, "");
  const stale = staleNames(spec, deck);
  if (stale.length) out.push(`**Not in the deck any more** (update the spec): ${stale.join(", ")}`, "");
  const head = `| | ${turns.map((t) => `T${t}`).join(" | ")} |`;
  const rule = `|---|${"---|".repeat(turns.length)}`;
  for (const e of spec.engines) {
    const r = runEngine(e, deck, games);
    out.push(`### ${e.name}`, "");
    if (e.note) out.push(e.note, "");
    out.push(head, rule);
    out.push(`| **All of these** | ${r.online.map((n) => `**${share(n, games.length)}**`).join(" | ")} |`);
    e.all.forEach((c, k) => out.push(`| ${c.label} | ${r.met[k].map((n) => share(n, games.length)).join(" | ")} |`));
    out.push("");
    if (r.offline) {
      const last = turns[turns.length - 1];
      const gaps = e.all.map((c, k) => ({ c, failed: r.failed[k], only: r.only[k] })).filter((x) => x.failed).sort((a, b) => b.only - a.only || b.failed - a.failed);
      out.push(`Not online at T${last} in ${share(r.offline, games.length)} of games. What was missing then (and how often it was the only gap):`, "");
      for (const x of gaps) out.push(`- ${x.c.label}: ${share(x.failed, r.offline)}${x.only ? ` (the only gap in ${share(x.only, r.offline)})` : ""}`);
      out.push("");
    }
  }
  if (spec.stats?.length) {
    out.push("### Board numbers", "", "Median (middle 80% of games).", "", head, rule);
    for (const c of spec.stats) out.push(`| ${c.label} | ${turns.map((t) => range(games.map((g) => measure(c, deck, g, t - 1)))).join(" | ")} |`);
    out.push("");
  }
  return out;
}

export function indexReport(rows: { deck: Deck; games: GameResult[]; spec?: EngineSpec }[]): string {
  const n = rows[0]?.games.length ?? 0;
  const out = ["# Goldfish summary", "", `Medians across ${n} games per deck. Mana = what the board could make the next turn, before its land drop. *No land* = share of turns with no land played; *missed drops* also counts unused extra land plays. *Can't afford* = share of games with at least one spell in hand at the end of that turn that the next turn's mana couldn't pay for.`, ""];
  const turns = rows[0]?.games[0]?.turns.length ?? 0;
  const checked = rows[0]?.games.length ? checkedTurns(rows[0].games) : [];
  const ct = checked.map((t) => `T${t}`).join("/");
  out[2] += ` *Engine* = share of games where the deck's first engine check (its "Is it working?" section) is online at ${ct}.`;
  out.push(`| Deck | ${Array.from({ length: turns }, (_, i) => `T${i + 1} mana`).join(" | ")} | Commander turn (cast) | No land | Missed drops | Can't afford ${[4, turns].filter((t, i, a) => t <= turns && a.indexOf(t) === i).map((t) => `T${t}`).join("/")} | Damage by T${turns} | Engine ${ct} |`);
  out.push(`|---|${"---|".repeat(turns)}---|---|---|---|---|---|`);
  for (const { deck, games, spec } of rows) {
    const s = summarize(deck, games);
    const cmd = Object.values(s.commander)[0] ?? [];
    const cast = cmd.filter((t): t is number => t != null);
    const missed = s.perTurn.reduce((n, t) => n + t.missed, 0);
    const noLand = s.perTurn.reduce((n, t) => n + t.noLand, 0);
    const all = s.games * turns;
    out.push(`| [${deck.name}](${deck.id}.md) | ${s.perTurn.map((t) => fmt(median(t.mana))).join(" | ")} | ${cast.length ? fmt(median(cast)) : "–"} (${share(cast.length, cmd.length)}) | ${share(noLand, all)} | ${share(missed, all)} | ${[4, turns].filter((t, i, a) => t <= turns && a.indexOf(t) === i).map((t) => share(s.perTurn[t - 1].unaffordable.filter((n) => n > 0).length, s.games)).join(" / ")} | ${fmt(median(s.perTurn[turns - 1].damage))} | ${spec?.engines[0] ? `${runEngine(spec.engines[0], deck, games).online.map((n) => share(n, games.length)).join(" / ")} (${spec.engines[0].name})` : "–"} |`);
  }
  return out.join("\n") + "\n";
}
