<script lang="ts">
  // The card catalog: every deck's recorded simulator results side by side (lib/catalog.ts adds them up).
  // Runs come from `node scripts/goldfish.ts --record`, not from games played on a deck's Goldfish page.
  import { loadCatalog } from "../lib/api";
  import { fishResults, histGames, histMedian, likely, listKey, tableResults, whatChanged, type CatalogData, type TableRun } from "../lib/catalog";
  import { conn } from "../lib/connection.svelte";
  import { fmt } from "../lib/goldfish/report";
  import { href } from "../lib/route";
  import type { Deck } from "../lib/types";
  import ThemeToggleButton from "./ThemeToggleButton.svelte";

  let { decks }: { decks: Deck[] } = $props();

  let data = $state<CatalogData | null>(null);
  let error = $state("");
  $effect(() => {
    void decks; // reload with the decks
    loadCatalog().then((d) => { data = d; error = ""; }).catch((e) => (error = (e as Error).message));
  });

  const EVEN = 0.25; // four players, so an even share of wins
  const pct = (n: number, of = 1) => (of ? `${Math.round((100 * n) / of)}%` : "–");
  const num = (n: number | null) => (n == null ? "–" : fmt(n));
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

  const rows = $derived(decks.map((deck) => ({
    deck, list: listKey(deck),
    table: tableResults(data?.runs ?? [], deck.id),
    fish: fishResults(data?.runs ?? [], deck.id)[0],
  })));
  const played = $derived(rows.filter((r) => r.table.length).map((r) => {
    const now = r.table[0], s = now.stats;
    const places = s.places.reduce((n, c, i) => n + c * (i + 1), 0);
    return {
      deck: r.deck, now, win: likely(s.won, now.games), changed: now.list !== r.list,
      place: places / Math.max(1, s.places.reduce((a, b) => a + b, 0)),
      winTurn: histMedian(s.winTurns), outTurn: histMedian(s.deathTurns), killer: s.deaths[0],
    };
  }));
  type Row = (typeof played)[number];

  // Sorting: best win rate first, until a column heading is picked.
  const COLUMNS: { key: string; label: string; value: (r: Row) => string | number | null; up?: boolean }[] = [
    { key: "deck", label: "Deck", value: (r) => r.deck.name, up: true },
    { key: "win", label: "Win rate", value: (r) => r.win.rate },
    { key: "games", label: "Games", value: (r) => r.now.games },
    { key: "place", label: "Average finish", value: (r) => r.place, up: true },
    { key: "winTurn", label: "Wins on turn", value: (r) => r.winTurn, up: true },
    { key: "outTurn", label: "Out on turn", value: (r) => r.outTurn },
  ];
  let sort = $state({ key: "win", up: false });
  const sortBy = (c: (typeof COLUMNS)[number]) => (sort = sort.key === c.key ? { key: c.key, up: !sort.up } : { key: c.key, up: !!c.up });
  const sorted = $derived.by(() => {
    const value = COLUMNS.find((c) => c.key === sort.key)!.value;
    return [...played].sort((a, b) => {
      const x = value(a), y = value(b);
      if (x == null || y == null) return x === y ? 0 : x == null ? 1 : -1; // decks without one go last
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.up ? 1 : -1);
    });
  });

  // The bars share one scale, wide enough for the widest range.
  const top = $derived(Math.max(0.5, Math.ceil(Math.max(0, ...played.map((r) => r.win.hi)) * 4) / 4));
  const at = (x: number) => `${(100 * x) / top}%`;

  const latest = $derived(played.map((r) => r.now).reduce<TableRun | null>((a, b) => (!a || b.at > a.at ? b : a), null));
  const mixed = $derived(played.some((r) => r.now.rules !== latest?.rules));
  const games = $derived(played.reduce((n, r) => n + r.now.games, 0));
  const average = $derived(played.reduce((n, r) => n + r.win.rate, 0) / Math.max(1, played.length));

  // Opponents, across every deck's current games.
  const opponents = $derived.by(() => {
    const losses = played.reduce((n, r) => n + r.now.stats.lost, 0);
    return [...new Set(played.flatMap((r) => r.now.stats.opponents.map((o) => o.name)))].map((name) => {
      const mine = played.flatMap((r) => r.now.stats.opponents.filter((o) => o.name === name));
      const how = new Map<string, number>();
      for (const r of played) for (const d of r.now.stats.deaths) if (d.by === name) how.set(d.how, (how.get(d.how) ?? 0) + d.n);
      const beat = [...how.values()].reduce((a, b) => a + b, 0);
      return { name, beat, losses, how: [...how].sort((a, b) => b[1] - a[1]), byUs: mine.reduce((n, o) => n + o.byUs, 0), byOthers: mine.reduce((n, o) => n + o.byOthers, 0) };
    }).sort((a, b) => b.beat - a.beat);
  });

  const fish = $derived(rows.flatMap((r) => (r.fish ? [{ deck: r.deck, run: r.fish, changed: r.fish.list !== r.list }] : [])));
  const past = $derived(rows.filter((r) => r.table.length > 1));
  const missing = $derived(rows.filter((r) => !r.table.length));
</script>

<div class="page">
  <div class="crumbs">
    <a href={href({ view: "decks" })}>← Deck shelf</a>
    <ThemeToggleButton />
  </div>
  <header>
    <p class="eyebrow">Every deck's results</p>
    <h1>Card catalog</h1>
    <p class="lede">How the decks do in the simulator, not in real games. At the table, each deck plays the same three opponents. With four players, an even share is {pct(EVEN)} of the wins.</p>
  </header>

  {#if error}
    <p class="warn" role="alert">
      {#if conn.mode === "snapshot"}The results haven't been uploaded yet. Run <code>python DeckSite/export.py</code> in your MTG folder.
      {:else if /no data named/.test(error)}Deck Shelf's server is older than this page. Restart <code>python DeckSite/server.py</code>, then reload.
      {:else}Can't load the results: {error}{/if}
    </p>
  {/if}
  {#if !data}
    {#if !error}<p class="dim">Loading results…</p>{/if}
  {:else if !played.length && !fish.length}
    <p>No results recorded yet. In <code>sites/mtg</code>, run <code>node scripts/goldfish.ts --table --record</code>.</p>
  {:else}
    {#if played.length}
      <div class="tiles">
        <div class="tile"><span>Decks played</span><span class="big">{played.length}</span></div>
        <div class="tile"><span>Table games</span><span class="big">{games.toLocaleString()}</span></div>
        <div class="tile"><span>Average win rate</span><span class="big">{pct(average)}</span></div>
        <div class="tile"><span>Last played</span><span class="big">{latest ? date(latest.at) : "–"}</span></div>
      </div>

      <section>
        <h2>At the table</h2>
        <p class="note">The thin line on each bar is the range the true win rate is likely in (95%); it narrows with more games. Where two decks' ranges overlap a lot, the difference may be luck. The upright line marks {pct(EVEN)}. A game still going at the last turn doesn't count as a win.</p>
        {#if mixed}<p class="warn small">Some decks were last played with an older simulator or other opponents, so they don't compare directly. They're marked below.</p>{/if}
        <div class="scroll">
          <table class="main">
            <thead>
              <tr>
                {#each COLUMNS as c (c.key)}
                  <th aria-sort={sort.key === c.key ? (sort.up ? "ascending" : "descending") : "none"}>
                    <button onclick={() => sortBy(c)}>{c.label}<span class="arrow" aria-hidden="true">{sort.key === c.key ? (sort.up ? "▲" : "▼") : ""}</span></button>
                  </th>
                {/each}
                <th>Most often beaten by</th>
              </tr>
            </thead>
            <tbody>
              {#each sorted as r (r.deck.id)}
                <tr>
                  <td>
                    <a href={href({ view: "goldfish", deck: r.deck.id })}>{r.deck.name}</a>
                    <span class="sub">version {r.now.version}{#if r.changed}<span class="flag">card list changed since</span>{/if}{#if r.now.rules !== latest?.rules}<span class="flag">older simulator</span>{/if}</span>
                  </td>
                  <td>
                    <div class="rate" title="{r.deck.name}: won {r.now.stats.won} of {r.now.games} games">
                      <span class="value">{pct(r.now.stats.won, r.now.games)}</span>
                      <span class="plot" aria-hidden="true">
                        <span class="bar" style:width={at(r.win.rate)}></span>
                        <span class="even" style:left={at(EVEN)}></span>
                        <span class="range" style:left={at(r.win.lo)} style:width={at(r.win.hi - r.win.lo)}></span>
                      </span>
                      <span class="sub">{pct(r.win.lo)}–{pct(r.win.hi)}</span>
                    </div>
                  </td>
                  <td>{r.now.games}</td>
                  <td>{r.place.toFixed(1)}</td>
                  <td>{num(r.winTurn)}</td>
                  <td>{num(r.outTurn)}</td>
                  <td>{#if r.killer}{r.killer.by} <span class="dim">({r.killer.how}, {pct(r.killer.n, r.now.stats.lost)} of losses)</span>{:else}–{/if}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Win rate by seat</h2>
        <p class="note">Each deck's win rate by its place in the turn order. A seat gets a quarter of the games, so these are rougher than the overall rate.</p>
        <div class="scroll">
          <table>
            <thead><tr><th>Deck</th>{#each ["1st", "2nd", "3rd", "4th"] as s (s)}<th>{s}</th>{/each}</tr></thead>
            <tbody>
              {#each sorted as r (r.deck.id)}
                <tr><td>{r.deck.name}</td>{#each r.now.stats.seats as s, i (i)}<td>{pct(s.won, s.games)}</td>{/each}</tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>The opponents</h2>
        <p class="note">Added up across every deck's current games.</p>
        <div class="scroll">
          <table>
            <thead><tr><th>Opponent</th><th>Share of our losses</th><th>How</th><th>We knocked them out</th><th>Another opponent did</th></tr></thead>
            <tbody>
              {#each opponents as o (o.name)}
                <tr>
                  <td>{o.name}</td><td>{pct(o.beat, o.losses)}</td>
                  <td>{o.how.map(([h, n]) => `${h} ${pct(n, o.beat)}`).join(", ") || "–"}</td>
                  <td>{pct(o.byUs, games)} <span class="dim">of games</span></td><td>{pct(o.byOthers, games)} <span class="dim">of games</span></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}

    {#if fish.length}
      <section>
        <h2>Playing alone</h2>
        <p class="note">The first 6 turns with no opponents. Turns, mana and damage are medians. <b>Commander cast</b> is the turn it's cast, and how often it is by turn 6. <b>Engine online</b> is how often the deck's first engine check passes.</p>
        <div class="scroll">
          <table>
            <thead><tr><th>Deck</th><th>Games</th><th>Commander cast</th><th>Mana, turn 4</th><th>Damage by turn 6</th><th>Engine online</th></tr></thead>
            <tbody>
              {#each fish as f (f.deck.id)}
                {@const s = f.run.stats}
                <tr>
                  <td>
                    <a href={href({ view: "goldfish", deck: f.deck.id })}>{f.deck.name}</a>
                    {#if f.changed}<span class="sub">version {f.run.version}<span class="flag">card list changed since</span></span>{/if}
                  </td>
                  <td>{f.run.games}</td>
                  <td>{histGames(s.cast) ? `turn ${num(histMedian(s.cast))}` : "–"} <span class="dim">({pct(histGames(s.cast), f.run.games)})</span></td>
                  <td>{num(histMedian(s.mana4))}</td>
                  <td>{num(histMedian(s.damage6))}</td>
                  <td>{#if s.engine}{pct(s.engine.online, f.run.games)} <span class="dim">by turn {s.engine.turn} ({s.engine.name})</span>{:else}–{/if}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}

    {#if played.length}
      <section>
        <h2>Past results</h2>
        {#if !past.length}
          <p class="note">None yet. When a deck's cards or the simulator change, its next recorded games start a new result and the old one moves here.</p>
        {:else}
          <p class="note">Each deck's table results, newest first. A new result starts when something that affects the games changes.</p>
          {#each past as r (r.deck.id)}
            <details>
              <summary>{r.deck.name} <span class="dim">({r.table.length} results)</span></summary>
              <div class="scroll">
                <table>
                  <thead><tr><th>Last played</th><th>Version</th><th>Win rate</th><th>Likely range</th><th>Games</th><th>Changed from the one before</th></tr></thead>
                  <tbody>
                    {#each r.table as t, i (t.basis)}
                      {@const w = likely(t.stats.won, t.games)}
                      <tr>
                        <td>{date(t.at)}</td><td>{t.version}</td><td>{pct(t.stats.won, t.games)}</td><td>{pct(w.lo)}–{pct(w.hi)}</td><td>{t.games}</td>
                        <td>{r.table[i + 1] ? whatChanged(t, r.table[i + 1]) : "–"}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </details>
          {/each}
        {/if}
      </section>
    {/if}

    {#if missing.length}
      <p class="dim small">No table results: {missing.map((r) => r.deck.name).join(", ")}.</p>
    {/if}
  {/if}
</div>

<style>
  .page {
    max-width: 72rem; margin: 0 auto;
    padding: var(--space-5) max(16px, env(safe-area-inset-right, 0px)) var(--space-8) max(16px, env(safe-area-inset-left, 0px));
    display: flex; flex-direction: column; gap: var(--space-6);
  }
  .crumbs { display: flex; justify-content: space-between; align-items: center; }
  .crumbs a { text-decoration: none; }
  h1 { font-size: var(--step-3); letter-spacing: -0.02em; }
  h2 { font-size: var(--step-1); margin-bottom: var(--space-2); }
  .lede { color: var(--muted); max-width: 44rem; margin-top: var(--space-2); }
  .note { color: var(--muted); font-size: var(--step--1); max-width: 52rem; margin-bottom: var(--space-3); }
  .dim { color: var(--muted); }
  .small { font-size: var(--step--1); }
  .warn { color: var(--warn); }
  .warn.small { margin-bottom: var(--space-3); }
  code { font-family: var(--font-mono); font-size: 0.92em; }

  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: var(--space-3); }
  .tile {
    display: flex; flex-direction: column; padding: var(--space-3) var(--space-4);
    border: 1px solid var(--line); border-radius: var(--radius-m); background: var(--surface);
    font-size: var(--step--1); color: var(--muted);
  }
  .big { font-size: var(--step-2); font-weight: 700; color: var(--fg); line-height: 1.3; }

  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; font-size: var(--step--1); font-variant-numeric: tabular-nums; min-width: 100%; }
  th, td { text-align: left; padding: 0.45rem 1rem 0.45rem 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th { color: var(--muted); font-weight: 600; }
  th button { font: inherit; color: inherit; background: none; border: 0; padding: 0.2rem 0; cursor: pointer; }
  th button:hover, th[aria-sort="ascending"] button, th[aria-sort="descending"] button { color: var(--fg); }
  .arrow { display: inline-block; width: 1.1em; text-align: right; font-size: 0.7em; }
  .sub { display: block; color: var(--muted); font-size: var(--step--2); }
  .flag { color: var(--warn); }
  .flag::before { content: " · "; color: var(--muted); }

  /* win rate: a bar from zero, its likely range, and the even share */
  .rate { display: grid; grid-template-columns: 2.6rem minmax(9rem, 16rem) 4.5rem; align-items: center; gap: var(--space-2); }
  .value { font-weight: 700; }
  .plot { position: relative; height: 1.5rem; }
  .bar { position: absolute; left: 0; top: 0.3rem; height: 0.9rem; background: var(--accent); border-radius: 0 4px 4px 0; }
  .rate:hover .bar { filter: brightness(1.12); }
  .range { position: absolute; top: calc(0.75rem - 2px); height: 4px; background: var(--fg); border: 1px solid var(--bg); }
  .even { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--muted); }

  details { border-top: 1px solid var(--line); padding: var(--space-2) 0; }
  summary { cursor: pointer; }
</style>
