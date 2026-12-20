<script lang="ts">
  // What each card does for the deck's win rate, from scripts/rate.ts (lib/ratings.ts explains the numbers), and
  // the swaps tested. Only results for the list as it is now are shown as current.
  import { loadRatings } from "../lib/api";
  import { listKey } from "../lib/catalog";
  // (Imported under another name: with an `effect` here, Svelte would read $effect as a store.)
  import { drawResults, effect as effectOf, rate, standOut, swapResults, type Rating, type RatingsData } from "../lib/ratings";
  import type { Deck } from "../lib/types";

  let { deck }: { deck: Deck } = $props();

  let data = $state<RatingsData | null>(null);
  let error = $state("");
  $effect(() => {
    loadRatings().then((d) => { data = d; error = ""; }).catch((e) => (error = (e as Error).message));
  });

  const problem = $derived(error.includes("no data named") ? "Restart Deck Shelf's server to see these." : `Can't load the ratings: ${error}`);
  const list = $derived(listKey(deck));
  const run = $derived(data ? drawResults(data.runs, deck.id)[0] : undefined);
  const ratings = $derived(run ? rate(run) : []);
  const is = (...v: Rating["verdict"][]) => ratings.filter((r) => v.includes(r.verdict));
  const clear = $derived(is("helps", "hurts"));
  const unclear = $derived(is("unclear"));
  const unrated = $derived(is("gaps", "uncast"));
  // One scale for every bar, zero in the middle.
  const top = $derived(Math.max(0.05, ...[...clear, ...unclear].map((r) => Math.abs(r.change) + r.margin)));
  const at = (x: number) => `${50 + (50 * x) / top}%`;

  const swaps = $derived.by(() => {
    const now = (data ? swapResults(data.runs, deck.id) : []).filter((s) => s.list === list && s.swap);
    // The newest result for each pair of cards.
    const seen = new Set<string>();
    const tests = now.filter((s) => { const k = `${s.swap!.out}|${s.swap!.in}`; return !seen.has(k) && !!seen.add(k); })
      .map((s) => ({ ...s.swap!, gap: s.gaps.length > 0, without: s.minor?.[s.swap!.in] ?? [], tally: s.cards[s.swap!.in]!, ...effectOf(s.cards[s.swap!.in]!) }));
    const sure = standOut(Object.fromEntries(tests.filter((t) => !t.gap).map((t) => [`${t.out}|${t.in}`, t.p])));
    return tests.map((t) => ({ ...t, verdict: t.gap ? "not fully simulated" : !sure.has(`${t.out}|${t.in}`) ? "can't tell" : t.change > 0 ? "▲ better" : "▼ worse" }));
  });

  const pts = (x: number) => `${x < 0 ? "−" : "+"}${Math.abs(100 * x).toFixed(1)}`;
  const margin = (x: number) => `±${(100 * x).toFixed(1)}`;
  const pct = (n: number, of: number) => `${Math.round((100 * n) / Math.max(1, of))}%`;
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const LABEL = { helps: "▲ helps", hurts: "▼ hurts", unclear: "can't tell", gaps: "", uncast: "" };
</script>

{#snippet table(rows: Rating[])}
  <div class="scroll">
    <table>
      <thead><tr><th>Card</th><th>Win rate change</th><th>Points</th><th>Result</th><th>Cast</th></tr></thead>
      <tbody>
        {#each rows as r (r.name)}
          <tr>
            <td>{r.name}{#if run?.minor?.[r.name]}<span class="part">without {run.minor[r.name]!.join(", ")}</span>{/if}</td>
            <td>
              <div class="plot" title="{r.name}: {pts(r.change)} {margin(r.margin)} points. Of {r.tally.n} shuffles, it won {r.tally.up} the blank lost and lost {r.tally.down} the blank won." aria-hidden="true">
                <span class="zero"></span>
                <span class="bar {r.verdict}" style:left={at(Math.min(0, r.change))} style:width={`${(50 * Math.abs(r.change)) / top}%`}></span>
                <span class="range" style:left={at(r.change - r.margin)} style:width={`${(100 * r.margin) / top}%`}></span>
              </div>
            </td>
            <td class="num">{pts(r.change)} <span class="dim">{margin(r.margin)}</span></td>
            <td class={r.verdict}>{LABEL[r.verdict]}</td>
            <td class="num">{pct(r.tally.cast, r.tally.n)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/snippet}

<section>
  <h2>Card ratings</h2>
  {#if error}
    <p class="note">{problem}</p>
  {:else if !data}
    <p class="note">Loading…</p>
  {:else}
    {#if !run}
      <p class="note">Not rated yet. In <code>sites/mtg</code>, run <code>node scripts/rate.ts --deck {deck.id}</code>.</p>
    {:else}
      <p class="note">
        How drawing a card changes the deck's win rate, in points, compared with drawing a blank that's never cast. Each shuffle is played with the card, then with the blank, at the same point in the next 8 draws.
        The thin line is the likely range (95%). <b>Helps</b> and <b>hurts</b> stand out even after allowing for testing {clear.length + unclear.length} cards at once. Scores depend on how well the simulator plays a card: if one hurts, it may be playing it badly, so check before cutting it. <b>Without</b> lists keywords it doesn't play. Lands and commanders aren't rated.
      </p>
      <p class="small dim">Version {run.version}, {date(run.at)}, up to {run.games.toLocaleString()} shuffles a card.</p>
      {#if run.list !== list}<p class="warn small">The card list has changed since, so these may not apply any more.</p>{/if}
      {#if clear.length}{@render table(clear)}{:else}<p>No card stands out yet. More shuffles may show smaller differences (add <code>--more</code>).</p>{/if}
      {#if unclear.length}
        <details>
          <summary>Can't tell ({unclear.length})</summary>
          <p class="note">These could help a little, hurt a little, or do no more than a blank. This isn't the same as being weak.</p>
          {@render table(unclear)}
        </details>
      {/if}
      {#if unrated.length}
        <details>
          <summary>Not rated ({unrated.length})</summary>
          <ul>
            {#each unrated as r (r.name)}
              <li>{r.name} <span class="dim">({r.verdict === "gaps" ? "not fully simulated" : "almost never cast by the simulator"})</span></li>
            {/each}
          </ul>
        </details>
      {/if}
    {/if}

    {#if swaps.length}
      <h3>Swaps tested</h3>
      <p class="note">The deck's win rate with one card replaced, over the same shuffles. The new card is where the old one was, so this counts how often you'd draw it and what it costs to play.</p>
      <div class="scroll">
        <table>
          <thead><tr><th>Take out</th><th>Put in</th><th>Win rate change</th><th>Result</th><th>Shuffles</th></tr></thead>
          <tbody>
            {#each swaps as s (`${s.out}|${s.in}`)}
              <tr>
                <td>{s.out}</td><td>{s.in}{#if s.without.length}<span class="part">without {s.without.join(", ")}</span>{/if}</td><td class="num">{pts(s.change)} <span class="dim">{margin(s.margin)}</span></td>
                <td class:helps={s.verdict === "▲ better"} class:hurts={s.verdict === "▼ worse"}>{s.verdict}</td><td class="num">{s.tally.n.toLocaleString()}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</section>

<style>
  h2 { font-size: var(--step-1); margin-bottom: var(--space-2); }
  h3 { font-size: var(--step-0); margin: var(--space-4) 0 var(--space-1); }
  .note { color: var(--muted); font-size: var(--step--1); max-width: 48rem; margin-bottom: var(--space-2); }
  .small { font-size: var(--step--1); }
  .dim { color: var(--muted); }
  .warn { color: var(--warn); }
  code { font-family: var(--font-mono); font-size: 0.92em; }
  .scroll { overflow-x: auto; margin-top: var(--space-2); }
  table { border-collapse: collapse; font-size: var(--step--1); min-width: 100%; }
  th, td { text-align: left; padding: 0.35rem 1rem 0.35rem 0; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th { color: var(--muted); font-weight: 600; }
  .part { display: block; color: var(--muted); font-size: var(--step--2); }
  .num { font-variant-numeric: tabular-nums; }
  td.helps { color: var(--good); }
  td.hurts { color: var(--warn); }
  td.unclear { color: var(--muted); }
  .plot { position: relative; width: clamp(9rem, 22vw, 16rem); height: 1.4rem; }
  .zero { position: absolute; left: 50%; top: 0; bottom: 0; width: 1px; background: var(--muted); }
  .bar { position: absolute; top: 0.3rem; height: 0.8rem; background: var(--faint); }
  .bar.helps { background: var(--good); border-radius: 0 4px 4px 0; }
  .bar.hurts { background: var(--warn); border-radius: 4px 0 0 4px; }
  .plot:hover .bar { filter: brightness(1.12); }
  .range { position: absolute; top: calc(0.7rem - 2px); height: 4px; background: var(--fg); border: 1px solid var(--bg); }
  details { margin-top: var(--space-3); }
  summary { cursor: pointer; color: var(--accent); }
  details .note { margin-top: var(--space-2); }
  ul { margin: var(--space-2) 0 0; padding-left: 1.2rem; font-size: var(--step--1); }
</style>
