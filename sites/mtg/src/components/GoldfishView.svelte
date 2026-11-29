<script lang="ts">
  // Goldfish games for one deck, played here in the browser by the same simulator as scripts/goldfish.ts:
  // ramp and land drops per turn, what can't be cast, whether the deck's engine is online by turns 4-6,
  // and the first games turn by turn.
  import { loadGoldfish, type GoldfishData } from "../lib/api";
  import { Game, type GameResult } from "../lib/goldfish/engine";
  import { checkedTurns, measure, runEngine, staleNames, type EngineResult } from "../lib/goldfish/checks";
  import { commanderLines, mulliganText, range, share, stuckCards, summarize, unaffordableCards, unmodelledCards } from "../lib/goldfish/report";
  import { href } from "../lib/route";
  import type { Cards, Deck } from "../lib/types";
  import ThemeToggleButton from "./ThemeToggleButton.svelte";

  let { deck, cards }: { deck: Deck; cards: Cards } = $props();

  const TURNS = 6;
  const LOGGED = 10;
  let count = $state(200);
  let seed = $state(1);
  let data = $state<GoldfishData | null>(null);
  let error = $state("");
  let games = $state<GameResult[] | null>(null);
  let played = $state(0);
  let running = $state(false);
  let ranVersion = $state(0);
  let ranMs = $state(0);
  let runId = 0;

  // Play in small batches, so the page stays responsive and shows progress.
  async function run() {
    if (!data) return;
    const id = ++runId;
    running = true;
    played = 0;
    const out: GameResult[] = [];
    const t0 = performance.now();
    try {
      for (let i = 0; i < count; i++) {
        out.push(new Game(deck, cards, seed + i, data.scripts).play(TURNS));
        if (i % 10 === 9) {
          played = i + 1;
          await new Promise((r) => setTimeout(r));
          if (id !== runId) return; // a newer run started
        }
      }
      games = out;
      ranVersion = deck.version;
      ranMs = performance.now() - t0;
      error = "";
    } catch (e) {
      error = `The simulator stopped: ${(e as Error).message}`;
    } finally {
      if (id === runId) running = false;
    }
  }

  $effect(() => {
    loadGoldfish().then((d) => { data = d; run(); }).catch((e) => (error = (e as Error).message));
  });
  // The deck changed (edited here or elsewhere): play again.
  $effect(() => {
    if (data && games && deck.version !== ranVersion && !running) run();
  });

  const spec = $derived(data?.engines[deck.id]);
  const s = $derived(games ? summarize(deck, games) : null);
  const turns = $derived(games ? checkedTurns(games) : []);
  const engines = $derived<EngineResult[]>(games && spec ? spec.engines.map((e) => runEngine(e, deck, games!)) : []);
  const stale = $derived(spec ? staleNames(spec, deck) : []);
  const oracle = $derived(games?.[0]?.oracleOnly ?? []);
  const pct = (n: number) => share(n, games?.length ?? 1);
  const indent = (l: string) => l.startsWith("  ");
</script>

<div class="page">
  <div class="crumbs">
    <a href={href({ view: "deck", deck: deck.id })}>← {deck.name}</a>
    <ThemeToggleButton />
  </div>
  <header class="head">
    <div>
      <p class="eyebrow">Goldfish</p>
      <h1>{deck.name} <span class="dim mono">· version {deck.version}</span></h1>
      <p class="lede">The first {TURNS} turns played alone, many times over: no opponents, so nothing is blocked, countered or removed. The player keeps a sensible hand, plays the land that does the most, ramps early and spends its mana.</p>
    </div>
    <form class="controls" onsubmit={(e) => { e.preventDefault(); run(); }}>
      <label>Games
        <select bind:value={count} disabled={running}>
          {#each [50, 200, 500, 1000] as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
      <label>Seed <input type="number" min="1" bind:value={seed} disabled={running} /></label>
      <button class="btn" disabled={running || !data}>{running ? `Playing ${played} of ${count}…` : "Play"}</button>
    </form>
  </header>

  {#if error}
    <p class="err">{error}</p>
  {/if}
  {#if !games}
    {#if !error}<p class="dim">{data ? `Playing ${played} of ${count} games…` : "Loading card scripts…"}</p>{/if}
  {:else if s}
    <p class="dim small">{games.length} games, seeds {games[0].seed}–{games[games.length - 1].seed}, in {(ranMs / 1000).toFixed(1)} s.
      {oracle.length ? `Read from oracle text (no Forge script): ${oracle.join(", ")}.` : "Every card read from its Forge rules script."}</p>

    <section>
      <h2>Ramp and land drops</h2>
      <p class="note">Median, with the middle 80% of games in brackets, at the end of each turn. <b>Mana</b> is what the board could make on the next turn before its land drop; <b>spent</b> is mana used that turn. <b>No land</b>: games that played no land that turn. <b>Can't afford</b>: spells in hand that next turn's mana can't pay for; <b>short on colours</b>: games where one of those had the mana in total but not the colours.</p>
      <div class="scroll">
        <table>
          <thead><tr><th>Turn</th><th>Lands</th><th>Mana</th><th>Spent</th><th>No land</th><th>Missed drop</th><th>Can't afford</th><th>Short on colours</th><th>Damage so far</th></tr></thead>
          <tbody>
            {#each s.perTurn as t (t.turn)}
              <tr><td>{t.turn}</td><td>{range(t.lands)}</td><td>{range(t.mana)}</td><td>{range(t.spent)}</td><td>{pct(t.noLand)}</td><td>{pct(t.missed)}</td><td>{range(t.unaffordable)}</td><td>{pct(t.colorsShort)}</td><td>{range(t.damage)}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      <ul class="facts">
        {#each commanderLines(s) as c (c.name)}<li><b>{c.name}</b> {c.text}</li>{/each}
        <li>Mulligans: {mulliganText(s)}</li>
      </ul>
    </section>

    <section>
      <h2>Is it working?</h2>
      {#if !spec}
        <p class="dim">No engine checks for this deck yet. They live in <code>MTG/Goldfish/engines/{deck.id}.json</code>.</p>
      {:else}
        <p class="note">Checked on the board at the end of each turn (after the end step).{spec.note ? ` ${spec.note}` : ""}</p>
        {#if stale.length}<p class="err small">Not in the deck any more (update <code>Goldfish/engines/{deck.id}.json</code>): {stale.join(", ")}</p>{/if}
        {#each engines as r (r.engine.name)}
          <div class="engine">
            <h3>{r.engine.name}</h3>
            {#if r.engine.note}<p class="note">{r.engine.note}</p>{/if}
            <div class="scroll">
              <table>
                <thead><tr><th></th>{#each r.turns as t (t)}<th>T{t}</th>{/each}</tr></thead>
                <tbody>
                  <tr class="all"><td>All of these</td>{#each r.online as n, j (j)}<td>{pct(n)}</td>{/each}</tr>
                  {#each r.engine.all as c, k (k)}
                    <tr><td>{c.label}</td>{#each r.met[k] as n, j (j)}<td>{pct(n)}</td>{/each}</tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if r.offline}
              <p class="small">Not online at T{r.turns[r.turns.length - 1]} in {pct(r.offline)} of games. Missing then:</p>
              <ul class="facts small">
                {#each r.engine.all.map((c, k) => ({ c, failed: r.failed[k], only: r.only[k] })).filter((x) => x.failed).sort((a, b) => b.only - a.only || b.failed - a.failed) as x (x.c.label)}
                  <li>{x.c.label}: {share(x.failed, r.offline)}{x.only ? ` (the only gap in ${share(x.only, r.offline)})` : ""}</li>
                {/each}
              </ul>
            {/if}
          </div>
        {/each}
        {#if spec.stats?.length}
          <h3>Board numbers</h3>
          <div class="scroll">
            <table>
              <thead><tr><th></th>{#each turns as t (t)}<th>T{t}</th>{/each}</tr></thead>
              <tbody>
                {#each spec.stats as c (c.label)}
                  <tr><td>{c.label}</td>{#each turns as t (t)}<td>{range(games.map((g) => measure(c, deck, g, t - 1)))}</td>{/each}</tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/if}
    </section>

    {#if unaffordableCards(games).length}
      <section>
        <h2>Can't afford at the end of turn {TURNS}</h2>
        <p class="note">Spells in hand that turn {TURNS + 1}'s mana (before its land drop) couldn't pay for, in at least 5% of games. <b>Colours</b>: how often the total was there but not the colours.</p>
        <ul class="facts">
          {#each unaffordableCards(games) as e (e.name)}
            <li>{e.name} <span class="mono">{e.cost}</span>: {pct(e.n)}{e.colors ? ` (colours ${share(e.colors, e.n)})` : ""}</li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if stuckCards(games).length}
      <section>
        <h2>Still in hand after turn {TURNS}</h2>
        <ul class="facts">{#each stuckCards(games) as e (e.label)}<li>{e.label}: {pct(e.n)}</li>{/each}</ul>
      </section>
    {/if}

    {#if unmodelledCards(games).length}
      <details>
        <summary>Cast, but some of their text isn't simulated ({unmodelledCards(games).length})</summary>
        <ul class="facts small">{#each unmodelledCards(games) as [name, lines] (name)}<li><b>{name}</b>: {lines.join(" / ")}</li>{/each}</ul>
      </details>
    {/if}

    <section>
      <h2>The first {Math.min(LOGGED, games.length)} games, turn by turn</h2>
      {#each games.slice(0, LOGGED) as g, i (g.seed)}
        <details class="game">
          <summary>Game {i + 1} <span class="dim">(seed {g.seed})</span> · {g.mulligans ? `${g.mulligans} mulligan${g.mulligans > 1 ? "s" : ""}` : "kept 7"} · mana by turn {g.turns.map((t) => t.mana).join(" ")} · damage {g.damage}</summary>
          {#each g.mulliganWhy ?? [] as w, k (k)}<p class="small dim">Mulligan ({w})</p>{/each}
          <p class="small">Kept {g.kept.length}: {g.kept.join(", ")}{g.bottomed.length ? `; bottomed ${g.bottomed.join(", ")}` : ""}</p>
          {#each g.turns as t (t.turn)}
            <h4>Turn {t.turn} <span class="dim mono">lands {t.lands} · mana {t.mana} · spent {t.spent}{t.damage ? ` · damage ${t.damage}` : ""}{t.gained ? ` · gained ${t.gained} life` : ""} · hand {t.hand}</span></h4>
            <ul class="log">{#each t.lines as l, k (k)}<li class:sub={indent(l)}>{l.trim()}</li>{/each}</ul>
          {/each}
          <p class="small">Life {g.life}, damage dealt {g.damage}.</p>
        </details>
      {/each}
    </section>
    <p class="dim small">Card behaviour comes from Forge's rules scripts{data?.fetched ? ` (fetched ${data.fetched})` : ""}, <a href="https://github.com/Card-Forge/forge" rel="noreferrer">Card-Forge/forge</a>, GPL-3.0.</p>
  {/if}
</div>

<style>
  .page {
    max-width: 64rem; margin: 0 auto;
    padding: var(--space-5) max(16px, env(safe-area-inset-right, 0px)) var(--space-8) max(16px, env(safe-area-inset-left, 0px));
    display: flex; flex-direction: column; gap: var(--space-5);
  }
  .crumbs { display: flex; justify-content: space-between; align-items: center; }
  .crumbs a { text-decoration: none; }
  .head { display: flex; justify-content: space-between; align-items: end; gap: var(--space-4); flex-wrap: wrap; }
  h1 { font-size: var(--step-3); letter-spacing: -0.02em; }
  h2 { font-size: var(--step-1); margin-bottom: var(--space-2); }
  h3 { font-size: var(--step-0); margin: var(--space-3) 0 var(--space-1); }
  h4 { font-size: var(--step--1); margin: var(--space-3) 0 var(--space-1); }
  .lede { color: var(--muted); max-width: 40rem; margin-top: var(--space-1); }
  .note { color: var(--muted); font-size: var(--step--1); max-width: 48rem; margin-bottom: var(--space-2); }
  .dim { color: var(--faint); }
  .small { font-size: var(--step--1); }
  .mono { font-family: var(--font-mono); }
  .err { color: var(--warn); }
  .controls { display: flex; gap: var(--space-3); align-items: end; flex-wrap: wrap; }
  .controls label { display: flex; flex-direction: column; gap: 0.2rem; font-size: var(--step--1); color: var(--muted); }
  .controls select, .controls input { font: inherit; font-size: var(--step--1); padding: 0.35rem 0.5rem; border-radius: var(--radius-m); border: 1px solid var(--line); background: var(--surface); color: var(--fg); }
  .controls input { width: 6rem; }
  .btn { font: inherit; font-size: var(--step--1); padding: 0.45rem 0.8rem; border-radius: var(--radius-m); border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
  .btn:disabled { opacity: 0.6; cursor: default; }
  .scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
  table { border-collapse: collapse; font-size: var(--step--1); font-variant-numeric: tabular-nums; min-width: 100%; }
  th, td { text-align: left; padding: 0.35rem 0.7rem 0.35rem 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
  td:first-child { white-space: normal; min-width: 10rem; }
  th { color: var(--faint); font-weight: 600; }
  tr.all td { font-weight: 700; }
  .engine { border-left: 2px solid var(--line); padding-left: var(--space-3); margin-bottom: var(--space-3); }
  .facts { list-style: none; padding: 0; margin: var(--space-2) 0 0; display: flex; flex-direction: column; gap: 0.2rem; }
  details > summary { cursor: pointer; color: var(--accent); }
  .game { border-top: 1px solid var(--line); padding: var(--space-2) 0; }
  .game[open] > summary { margin-bottom: var(--space-2); }
  .log { list-style: none; padding: 0; margin: 0; font-size: var(--step--1); display: flex; flex-direction: column; gap: 0.1rem; }
  .log li.sub { padding-left: 1.2rem; color: var(--muted); }
  .log li.sub::before { content: "↳ "; color: var(--faint); }
</style>
