<script lang="ts">
  import { href } from "../lib/route";
  import { commanderArts } from "../lib/proxies";
  import type { Art, Cards, Deck, Proxies } from "../lib/types";
  import ThemeToggleButton from "./ThemeToggleButton.svelte";
  import Mana from "./Mana.svelte";
  import Bookshelf from "./Bookshelf.svelte";
  import { families as familiesOf } from "../lib/shelf";
  import { STATUS_LABEL, countLabel } from "../lib/labels";

  import { HOSTED, signOut } from "../lib/hosted";
  import { editDeck } from "../lib/api";
  import { editable } from "../lib/connection.svelte";

  let { decks, cards, art = {}, proxies = null, email = "", onDataChanged }: {
    decks: Deck[]; cards: Cards; art?: Art; proxies?: Proxies | null; email?: string; onDataChanged?: () => Promise<void>;
  } = $props();

  // Which decks view-only sign-ins see. A hidden deck isn't uploaded to the hosted snapshot at all.
  let saving = $state<string | null>(null);
  let problem = $state("");
  async function setShown(d: Deck, shown: boolean) {
    saving = d.id;
    problem = "";
    try {
      await editDeck(d.id, d.version, [{ op: "set_deck", field: "viewers", value: shown ? "" : "hidden" }],
        shown ? "shown to viewers" : "hidden from viewers");
      await onDataChanged?.();
    } catch (e) {
      problem = `${d.name}: ${(e as Error).message}`;
      await onDataChanged?.();
    } finally {
      saving = null;
    }
  }
  const hiddenCount = $derived(decks.filter((d) => d.viewers === "hidden").length);

  // Families: each deck without a parent, followed by its forks (and their forks).
  const families = $derived(familiesOf(decks));

  // Shelf (the printed boxes' spines) or tiles, remembered per browser.
  let view = $state<"shelf" | "tiles">((() => { try { return localStorage.getItem("decks.view") === "tiles" ? "tiles" : "shelf"; } catch { return "shelf"; } })());
  function setView(v: "shelf" | "tiles") { view = v; try { localStorage.setItem("decks.view", v); } catch {} }

  // Each commander's art (no card frame): picked in DeckGen for a deck with a proxy set, else the original
  // art crop; partners side by side.
  const arts = (d: Deck) => commanderArts(d, cards, proxies, art[d.id]).slice(0, 2);
  const parentName = (d: Deck) => decks.find((x) => x.id === d.parent)?.name;
  const cost = (colors: string | null) => (colors ?? "").split("").map((c) => `{${c}}`).join("");
  const totalCards = $derived(decks.reduce((n, d) => n + d.count + d.commanders.reduce((a, c) => a + c.count, 0), 0));
</script>

<div class="wrap">
  <header class="top">
    <div>
      <p class="eyebrow">Commander decks</p>
      <h1>Deck shelf</h1>
      <p class="sub">{decks.length} decks · {totalCards} cards listed{#if editable() && hiddenCount} · {hiddenCount} hidden from viewers{/if}</p>
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    </div>
    <div class="tools">
      <a class="search-link" href={href({ view: "search", q: "" })}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2"></circle><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg>
        Search all decks
      </a>
      <a class="catalog-link" href={href({ view: "catalog" })}>Card catalog</a>
      <div class="views" role="group" aria-label="Show decks as">
        <button class:on={view === "shelf"} aria-pressed={view === "shelf"} onclick={() => setView("shelf")}>Shelf</button>
        <button class:on={view === "tiles"} aria-pressed={view === "tiles"} onclick={() => setView("tiles")}>Tiles</button>
      </div>
      <ThemeToggleButton />
      {#if HOSTED}
        <button class="signout" onclick={() => signOut()} title={email ? `Signed in as ${email}` : undefined}>Sign out</button>
      {/if}
    </div>
  </header>

  {#snippet shown(d: Deck)}
    {#if editable()}
      <label class="viewers" class:warn={d.viewers === "hidden"} title="View-only sign-ins on the hosted site see this deck only when this is checked">
        <input type="checkbox" checked={d.viewers !== "hidden"} disabled={saving !== null}
          onchange={(e) => setShown(d, e.currentTarget.checked)} />
        {saving === d.id ? "Saving…" : d.viewers === "hidden" ? "Hidden from viewers" : "Shown to viewers"}
      </label>
    {/if}
  {/snippet}

  {#if view === "shelf"}
    <Bookshelf {decks} {cards} {proxies} {saving} onShown={editable() ? setShown : undefined} />
  {:else}
  {#each families as fam (fam.root.id)}
    <section class="family" aria-labelledby={`fam-${fam.root.id}`}>
      <div class="fam-head">
        <h2 id={`fam-${fam.root.id}`} class="eyebrow">{fam.members.length > 1 ? `${fam.root.name} and forks` : fam.root.name}</h2>
        {#if fam.listed.length > 1}
          <a class="compare" href={href({ view: "compare", decks: fam.listed.map((m) => m.id) })}>Compare {fam.listed.length === 2 ? "both" : `all ${fam.listed.length}`} →</a>
        {/if}
      </div>
      <ul class="tiles" role="list">
        {#each fam.members as d (d.id)}
          {@const pics = arts(d)}
          <li class:hidden-deck={d.viewers === "hidden"}>
            <a class="tile" class:empty={d.status === "no_list"} href={href({ view: "deck", deck: d.id })}>
              <div class="art" class:pair={pics.length > 1}>
                {#each pics as a (a.name)}
                  <div class="pic" class:proxy={a.proxy} style:background-image={`url("${a.url}")`}></div>
                {/each}
                {#if !pics.length}<span class="art-fallback" aria-hidden="true">{d.name.slice(0, 1)}</span>{/if}
              </div>
              <div class="body">
                <div class="title-row">
                  <h3>{d.name}</h3>
                  {#if d.colors}<Mana cost={cost(d.colors)} size="1rem" />{/if}
                </div>
                <p class="cmdr">{d.commanderNames.join(" + ")}</p>
                <div class="meta">
                  <span class="status status-{d.status}">{STATUS_LABEL[d.status]}</span>
                  <span class="mono count">{countLabel(d)}</span>
                </div>
                {#if d.parent && parentName(d)}<p class="fork">Fork of {parentName(d)}</p>{/if}
                {#if d.note}<p class="note">{d.note}</p>{/if}
              </div>
            </a>
            {@render shown(d)}
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  {/if}
</div>

<style>
  .wrap {

    margin: 0 auto;
    padding: var(--space-7) max(16px, env(safe-area-inset-right, 0px)) var(--space-8) max(16px, env(safe-area-inset-left, 0px));
    display: flex;
    flex-direction: column;
    gap: var(--space-7);
  }
  .top { display: flex; justify-content: space-between; align-items: start; gap: var(--space-4); flex-wrap: wrap; }
  .tools { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
  .search-link {
    display: inline-flex; align-items: center; gap: var(--space-2);
    min-width: 14rem; padding: 0.45rem 0.8rem; border: 1px solid var(--line); border-radius: var(--radius-m);
    background: var(--surface); color: var(--faint); text-decoration: none; font-size: var(--step--1);
  }
  .catalog-link {
    padding: 0.45rem 0.8rem; border: 1px solid var(--line); border-radius: var(--radius-m);
    background: var(--surface); color: var(--fg); text-decoration: none; font-size: var(--step--1);
  }
  .catalog-link:hover { border-color: var(--accent); }
  .search-link:hover { border-color: var(--accent); color: var(--fg); }
  .signout { font: inherit; font-size: var(--step--1); padding: 0.45rem 0.7rem; border: 1px solid var(--line); border-radius: var(--radius-m); background: transparent; color: var(--muted); cursor: pointer; }
  .signout:hover { color: var(--fg); border-color: var(--faint); }
  h1 { font-size: var(--step-4); letter-spacing: -0.025em; font-weight: 720; margin-top: var(--space-1); }
  .sub { color: var(--muted); margin-top: var(--space-2); }

  .family { display: flex; flex-direction: column; gap: var(--space-3); }
  .fam-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-3); flex-wrap: wrap; }
  .compare { font-size: var(--step--1); text-decoration: none; }
  .compare:hover { text-decoration: underline; }
  .tiles {
    list-style: none; padding: 0; margin: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
    gap: var(--space-4);
  }
  .tile {
    display: flex; flex-direction: column; height: 100%;
    border: 1px solid var(--line); border-radius: var(--radius-m);
    overflow: hidden; background: var(--surface);
    color: inherit; text-decoration: none;
    transition: border-color 140ms ease, transform 140ms ease;
  }
  .tile:hover { border-color: var(--accent); transform: translateY(-2px); }
  .tile.empty { opacity: 0.7; }
  li { display: flex; flex-direction: column; gap: var(--space-1); }
  li .tile { flex: 1; }
  .hidden-deck .tile { opacity: 0.55; border-style: dashed; }
  .viewers { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--step--1); color: var(--muted); cursor: pointer; align-self: start; }
  .viewers input { accent-color: var(--accent); }
  .viewers.warn { color: var(--warn); }
  .views { display: inline-flex; border: 1px solid var(--line); border-radius: var(--radius-m); overflow: hidden; }
  .views button { font: inherit; font-size: var(--step--1); padding: 0.45rem 0.75rem; border: 0; background: transparent; color: var(--muted); cursor: pointer; }
  .views button + button { border-left: 1px solid var(--line); }
  .views button.on { background: var(--surface-2); color: var(--fg); }
  .problem { color: var(--warn); font-size: var(--step--1); margin-top: var(--space-1); }
  .art {
    aspect-ratio: 16 / 7;
    background: var(--surface-2);
    display: grid; place-items: center;
  }
  .art.pair { grid-template-columns: 1fr 1fr; gap: 2px; place-items: stretch; }
  .pic { width: 100%; height: 100%; background: center 22% / cover no-repeat; }
  /* A whole proxy card: frame its art box (upper third of the card). */
  .pic.proxy { background-position: center 25%; }
  .pair .pic.proxy { background-size: 140% auto; background-position: center 20%; }
  .art-fallback { font-family: var(--font-display); font-size: var(--step-3); color: var(--faint); }
  .body { padding: var(--space-3) var(--space-4) var(--space-4); display: flex; flex-direction: column; gap: var(--space-2); flex: 1; }
  .title-row { display: flex; justify-content: space-between; align-items: start; gap: var(--space-2); }
  h3 { font-size: var(--step-1); font-weight: 650; }
  .cmdr { color: var(--muted); font-size: var(--step--1); }
  .meta { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; margin-top: auto; padding-top: var(--space-2); }
  .count { font-size: var(--step--2); color: var(--faint); }
  .fork { font-size: var(--step--1); color: var(--faint); }
  .note { font-size: var(--step--1); color: var(--muted); }

  .status {
    font-family: var(--font-mono); font-size: var(--step--2); letter-spacing: 0.04em;
    padding: 0.1rem 0.45rem; border-radius: var(--radius-s); border: 1px solid var(--line); color: var(--muted);
  }
  .status-complete { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, transparent); }
  .status-in_progress { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }
</style>
