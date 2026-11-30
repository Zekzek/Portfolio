<script lang="ts">
  import { SIDEBOARD, alignedRows, groupDeck, isSideboard, mainEntries, sortEntries, type Group, manaCurve, pipCounts, typeCounts, type GroupBy, type SortBy } from "../lib/deck";
  import { STATUS_LABEL, countLabel } from "../lib/labels";
  import { href } from "../lib/route";
  import { ApiError, editDeck, loadRatings, revertDeck } from "../lib/api";
  import { listKey } from "../lib/catalog";
  import { drawResults, rate, type RatingsData } from "../lib/ratings";
  import { editable } from "../lib/connection.svelte";
  import { artCount, coverage, deckArt, proxyFor } from "../lib/proxies";
  import { BOX_STYLE_NAMES, boxLabel, boxStyles, shownBoxStyle } from "../lib/box";
  import type { BackFace, Cards, Deck, DeckArt, DeckEntry, EditOp, Proxies } from "../lib/types";
  import AddCard from "./AddCard.svelte";
  import CardDialog from "./CardDialog.svelte";
  import EditControls from "./EditControls.svelte";
  import CardTile from "./CardTile.svelte";
  import Mana from "./Mana.svelte";
  import ProxyPanel from "./ProxyPanel.svelte";
  import SampleHand from "./SampleHand.svelte";
  import DeckBoxView from "./DeckBoxView.svelte";
  import BeetleView from "./BeetleView.svelte";
  import Stats from "./Stats.svelte";
  import ThemeToggleButton from "./ThemeToggleButton.svelte";

  let { deck, decks, cards, art, proxies, openCard, onArtChanged, onDataChanged }: {
    deck: Deck; decks: Deck[]; cards: Cards; art?: DeckArt; proxies: Proxies | null; openCard?: string;
    onArtChanged: () => Promise<void>; onDataChanged: () => Promise<void>;
  } = $props();

  // View settings are remembered per browser.
  const saved = (k: string, fallback: string) => { try { return localStorage.getItem(k) ?? fallback; } catch { return fallback; } };
  const remember = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
  let groupBy = $state(saved("deck.groupBy", "category") as GroupBy);
  let sortBy = $state(saved("deck.sortBy", "cmc") as SortBy);
  // Card images: the deck's proxy set by default (newest version per card), or the original cards.
  let imageSet = $state(deck.proxySet || "original");
  $effect(() => { remember("deck.groupBy", groupBy); remember("deck.sortBy", sortBy); });
  const hasScores = $derived(Object.keys(deck.scores ?? {}).length > 0);
  // A deck without scores can't sort by them.
  const sortUsed = $derived(sortBy === "score" && !hasScores ? "cmc" : sortBy);

  // Collapsed groups, remembered per deck and grouping ("category:Ramp", "keyword:Flying").
  const collapseKey = `deck.collapsed.${deck.id}`;
  let collapsed = $state(new Set<string>(JSON.parse(saved(collapseKey, "[]")) as string[]));
  $effect(() => remember(collapseKey, JSON.stringify([...collapsed])));
  const groupKey = (k: string) => `${editing ? "category" : groupBy}:${k}`;
  function toggleGroup(k: string) {
    const next = new Set(collapsed);
    next.has(groupKey(k)) ? next.delete(groupKey(k)) : next.add(groupKey(k));
    collapsed = next;
  }
  function setAll(collapse: boolean) {
    const keys = new Set(foldKeys.map(groupKey));
    const next = new Set([...collapsed].filter((k) => !keys.has(k)));
    if (collapse) keys.forEach((k) => next.add(k));
    collapsed = next;
  }
  const allCollapsed = $derived(foldKeys.length > 0 && foldKeys.every((k) => collapsed.has(groupKey(k))));
  /** The number shown on a tile for the chosen sort. */
  function badgeFor(name: string): string | null {
    if (sortUsed === "score") return deck.scores?.[name] != null ? String(deck.scores[name]) : "–";
    return null;
  }

  // What the simulator says each card does for the win rate: only for the list as it is now. The page works
  // without them (an older server, or nothing uploaded yet).
  let ratingsData = $state<RatingsData | null>(null);
  $effect(() => { loadRatings().then((d) => (ratingsData = d)).catch(() => {}); });
  const ratings = $derived.by(() => {
    const run = ratingsData ? drawResults(ratingsData.runs, deck.id)[0] : undefined;
    return new Map(run && run.list === listKey(deck) ? rate(run).map((r) => [r.name, r]) : []);
  });

  // Editing: every change goes to the deck store with the version this page shows.
  let editing = $state(false);
  let busy = $state(false);
  let why = $state("");
  let message = $state<{ ok: boolean; text: string } | null>(null);
  // Every category plus the Sideboard (created on first use).
  const categoryNames = $derived([...deck.categories.filter((c) => !isSideboard(c)).map((c) => c.name), SIDEBOARD]);
  const sideboardEntries = $derived(sortEntries(deck.categories.find(isSideboard)?.cards ?? [], cards, sortUsed, deck.scores));
  const sideboardCount = $derived(sideboardEntries.reduce((n, e) => n + e.count, 0));
  // Categories a card can go back into from the Sideboard.
  const deckCategories = $derived(categoryNames.filter((c) => c !== SIDEBOARD));

  // Side panels: filters and stats on the left, the Sideboard on the right. Remembered per browser.
  let showSide = $state(saved("deck.showSide", "1") === "1");
  let showBoard = $state(saved("deck.showBoard", "1") === "1");
  $effect(() => { remember("deck.showSide", showSide ? "1" : "0"); remember("deck.showBoard", showBoard ? "1" : "0"); });
  const columns = $derived(showSide ? "15.5rem minmax(0, 1fr)" : "minmax(0, 1fr)");
  // Sideboard width in cards, the same size as the deck's.
  const MAX_BOARD_COLS = 6;
  let boardCols = $state(Math.min(MAX_BOARD_COLS, Math.max(1, Number(saved("deck.boardCols", "2")) || 2)));
  $effect(() => remember("deck.boardCols", String(boardCols)));
  // Groups in the main area are categories when grouping by them, so cards can be dropped onto them.
  const byCategory = $derived(editing || groupBy === "category");
  // Grouped by anything but category, each deck group sits next to the same group of the Sideboard.
  const aligned = $derived(showBoard && !byCategory);
  const rows = $derived(aligned ? alignedRows(deck, cards, groupBy as Exclude<GroupBy, "category">, sortUsed) : []);
  const foldKeys = $derived(aligned ? rows.map((r) => r.key) : groups.map((g) => g.key));

  // Drag and drop (connected to this PC): between categories, and in and out of the Sideboard.
  const DRAG_TYPE = "application/x-deckshelf-card";
  let dragging = $state<{ card: string; from: string } | null>(null);
  let dropOn = $state<string | null>(null);
  function dragStart(e: DragEvent, card: string, from: string) {
    if (!editable() || busy || !e.dataTransfer) return;
    e.dataTransfer.setData(DRAG_TYPE, card);
    e.dataTransfer.effectAllowed = "move";
    dragging = { card, from };
  }
  function dragEnd() { dragging = null; dropOn = null; }
  function dragOver(e: DragEvent, category: string) {
    if (!dragging || busy || dragging.from === category) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    dropOn = category;
  }
  function dragLeave(e: DragEvent, category: string) {
    const to = e.relatedTarget as Node | null;
    if (dropOn === category && !(to && (e.currentTarget as Node).contains(to))) dropOn = null;
  }
  function drop(e: DragEvent, category: string) {
    e.preventDefault();
    const d = dragging;
    dragEnd();
    if (!d || d.from === category) return;
    edit([category === SIDEBOARD ? { op: "sideboard", card: d.card } : { op: "move", card: d.card, category }]);
  }

  async function edit(ops: EditOp[], label?: string): Promise<boolean> {
    busy = true;
    message = null;
    try {
      const r = await editDeck(deck.id, deck.version, ops, why.trim());
      await onDataChanged();
      message = { ok: true, text: `${label ?? r.done.join("; ")} (version ${r.version})` };
      why = ""; // a reason belongs to one change
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const by = e.data.lastBy ? ` by ${e.data.lastBy}${e.data.lastWhy ? `: “${e.data.lastWhy}”` : ""}` : "";
        message = { ok: false, text: `This deck changed somewhere else (now version ${e.data.version}${by}). It has been reloaded: check it and redo your change.` };
        await onDataChanged();
      } else {
        message = { ok: false, text: (e as Error).message };
      }
      return false;
    } finally {
      busy = false;
    }
  }

  async function undoTo(version: number) {
    busy = true;
    message = null;
    try {
      const r = await revertDeck(deck.id, deck.version, version, why.trim() || "undo");
      await onDataChanged();
      message = { ok: true, text: `Back to how version ${version} looked (now version ${r.version})` };
      why = "";
    } catch (e) {
      message = { ok: false, text: (e as Error).message };
      if (e instanceof ApiError && e.status === 409) await onDataChanged();
    } finally {
      busy = false;
    }
  }

  // The Sideboard shows only in its panel, never in the main list.
  const groups = $derived(groupDeck(deck, cards, editing ? "category" : groupBy, sortUsed).filter((g) => !g.sideboard));
  const curve = $derived(manaCurve(deck, cards));
  const types = $derived(typeCounts(deck, cards));
  const pips = $derived(pipCounts(deck, cards));
  const parent = $derived(decks.find((d) => d.id === deck.parent));
  const forks = $derived(decks.filter((d) => d.parent === deck.id));
  const bannerArt = $derived(deckArt(deck, cards, proxies, art));
  const banner = $derived(bannerArt?.url ?? null);
  const deckNames = $derived([...deck.commanders, ...mainEntries(deck)].map((e) => e.name));
  const setChoices = $derived((proxies?.sets ?? []).map((s) => ({ ...s, covered: coverage(proxies, s.id, deckNames) })));

  function imageFor(name: string): string | null {
    const p = imageSet === "original" ? undefined : proxyFor(proxies, imageSet, name);
    if (p) return p.url;
    return cards[name]?.image ?? null;
  }
  /** How many different arts the shown set has for a card (Forest.png, Forest_2.png ...). */
  const artsOf = (name: string) => (imageSet === "original" ? 1 : artCount(proxies, imageSet, name));
  const isProxy = (name: string) => imageSet !== "original" && !!proxyFor(proxies, imageSet, name);
  /** A proxy set is showing but has no image for this card, so it's the original. */
  const isFallback = (name: string) => imageSet !== "original" && !proxyFor(proxies, imageSet, name);
  /** The card's other face, if it has one: drawn in the shown proxy set, else the original back. */
  function backFor(name: string): BackFace | null {
    const face = cards[name]?.faces?.[1];
    const back = deck.backs?.[name] ?? face?.name;
    if (!back) return null;
    const p = imageSet === "original" ? undefined : proxyFor(proxies, imageSet, back);
    const official = cards[name]?.faces?.find((f) => f.name === back)?.image ?? null;
    return { name: back, image: p?.url ?? official, proxy: !!p, original: imageSet !== "original" && !p };
  }
  const tokenCount = $derived((deck.tokens ?? []).reduce((n, e) => n + e.count, 0));
  const cardHref = (name: string) => href({ view: "deck", deck: deck.id, card: name });
  const cost = (colors: string | null) => (colors ?? "").split("").map((c) => `{${c}}`).join("");

  const driftCount = $derived(deck.drift ? deck.drift.onlyInDoc.length + deck.drift.onlyInList.length : 0);
  let showHand = $state(false);
  let showBox = $state(false);
  // Deck box style: the one picked here (remembered per deck), else the deck's default, else the book.
  const boxKey = `deck.boxStyle.${deck.id}`;
  let pickedBox = $state<string | null>(saved(boxKey, "") || null);
  const boxChoices = $derived(boxStyles(deck.box));
  const boxStyle = $derived(shownBoxStyle(deck.box, pickedBox, deck.boxStyle));
  const boxDefault = $derived(shownBoxStyle(deck.box, null, deck.boxStyle));
  function pickBox(style: string) { pickedBox = style; remember(boxKey, style); showBox = true; }
  let copied = $state(false);
  async function copyList() {
    if (!deck.list) return;
    const lines = [...deck.commanders.map((c) => `${c.count}x ${c.name} *CMDR*`),
      ...deck.categories.filter((g) => !g.excluded).flatMap((g) => [`# ${g.name.replace(/[^A-Za-z0-9]+/g, "")}`, ...g.cards.map((e) => `${e.count}x ${e.name}`)])];
    try { await navigator.clipboard.writeText(lines.join("\n")); copied = true; setTimeout(() => (copied = false), 1800); } catch {}
  }
</script>

<div class="deck">
  <header class="hero" style:--banner={banner ? `url("${banner}")` : "none"}>
    <div class="hero-inner">
      <div class="crumbs">
        <a href={href({ view: "decks" })}>← All decks</a>
        <ThemeToggleButton />
      </div>
      <div class="hero-text">
        <p class="eyebrow">{deck.commanderNames.join(" + ")}</p>
        <h1>{deck.name}</h1>
        <div class="facts">
          {#if deck.colors}<Mana cost={cost(deck.colors)} size="1.15rem" />{/if}
          <span class="status status-{deck.status}">{STATUS_LABEL[deck.status]}</span>
          <span class="mono">{countLabel(deck)}</span>
          {#if parent}
            <a href={href({ view: "deck", deck: parent.id })}>Fork of {parent.name}</a>
            {#if parent.status !== "no_list"}<a href={href({ view: "compare", decks: [deck.id, parent.id] })}>Compare with {parent.name}</a>{/if}
          {/if}
          {#if forks.length}<span class="forks">Forks: {#each forks as f, i (f.id)}{i ? ", " : ""}<a href={href({ view: "deck", deck: f.id })}>{f.name}</a>{/each}</span>{/if}
        </div>
        {#if deck.note}<p class="note">{deck.note}</p>{/if}
        <p class="doc mono"><a href={href({ view: "history", deck: deck.id })}>Version {deck.version}</a> · updated {new Date(deck.updated).toLocaleString()}{#if deck.doc} · notes: {deck.doc}{/if}</p>
      </div>
    </div>
  </header>

  {#if driftCount}
    <details class="drift">
      <summary>
        <strong>The Deck List in the notes was edited by hand and differs on {driftCount} {driftCount === 1 ? "card" : "cards"}.</strong>
        This page shows the deck store.
      </summary>
      <div class="drift-body">
        <div>
          <h3 class="eyebrow">Only in the notes ({deck.drift!.onlyInDoc.length})</h3>
          <p>{deck.drift!.onlyInDoc.join(", ") || "None"}</p>
        </div>
        <div>
          <h3 class="eyebrow">Only in the list ({deck.drift!.onlyInList.length})</h3>
          <p>{deck.drift!.onlyInList.join(", ") || "None"}</p>
        </div>
        <p class="drift-hint">Make those changes here (or with <span class="mono">deck.py</span>), then rewrite the list in the notes from the store:
          <code>python DeckSite/deck.py export {deck.id}</code></p>
      </div>
    </details>
  {/if}

  {#if deck.status === "no_list"}
    <section class="empty">
      <h2>No list yet</h2>
      <p>This deck only exists as notes in <span class="mono">{deck.doc}</span>. Add a deck file for it in <span class="mono">DeckSite/decks/</span> to see it here.</p>
    </section>
  {:else}
    <div class="panel-toggles">
      <button class="toggle" onclick={() => (showSide = !showSide)} aria-pressed={showSide} aria-controls="deck-side">
        <span aria-hidden="true">{showSide ? "◂" : "▸"}</span> {showSide ? "Hide filters & stats" : "Filters & stats"}
      </button>
      <button class="toggle" onclick={() => (showBoard = !showBoard)} aria-pressed={showBoard} aria-controls="deck-board">
        {showBoard ? "Hide sideboard" : `Sideboard${sideboardCount ? ` (${sideboardCount})` : ""}`} <span aria-hidden="true">{showBoard ? "▸" : "◂"}</span>
      </button>
    </div>
    <div class="layout" style:--cols={columns}>
      {#if showSide}
      <aside class="side" id="deck-side">
        <div class="controls" role="group" aria-label="View options">
          <label>
            <span class="eyebrow">Group by</span>
            <select bind:value={groupBy} id="group-by" disabled={editing} title={editing ? "Editing groups by your categories" : undefined}>
              <option value="category">My categories</option>
              <option value="type">Card type</option>
              <option value="cmc">Mana value</option>
              <option value="color">Color</option>
              <option value="keyword">Keyword</option>
            </select>
          </label>
          <label>
            <span class="eyebrow">Sort</span>
            <select bind:value={sortBy} id="sort-by">
              <option value="cmc">Mana value</option>
              <option value="name">Name</option>
              <option value="score" disabled={!hasScores}>Score{hasScores ? "" : " (no scores in the notes)"}</option>
              <option value="power">Power</option>
              <option value="toughness">Toughness</option>
            </select>
          </label>
          <label>
            <span class="eyebrow">Card images</span>
            <select bind:value={imageSet} id="image-set">
              {#each setChoices as s (s.id)}
                <option value={s.id}>{s.name} · {s.covered} cards{s.id === deck.proxySet ? " (default)" : ""}</option>
              {/each}
              <option value="original">Original cards{!deck.proxySet ? " (default)" : ""}</option>
            </select>
          </label>
          {#if editable() && imageSet !== (deck.proxySet || "original")}
            <button class="link-btn" disabled={busy}
              onclick={() => edit([{ op: "set_deck", field: "proxySet", value: imageSet === "original" ? "" : imageSet }])}>
              Make this the deck's default
            </button>
          {/if}
          <label>
            <span class="eyebrow">Compare with</span>
            <select id="compare-with" onchange={(e) => { const v = e.currentTarget.value; if (v) location.hash = href({ view: "compare", decks: [deck.id, v] }); }}>
              <option value="">Choose a deck…</option>
              {#each decks.filter((d) => d.id !== deck.id && d.status !== "no_list") as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
            </select>
          </label>
          {#if !editable()}<p class="readonly-note">Showing the last upload. Connect to your PC (bottom left) to edit.</p>{:else}<button class="btn" class:on={editing} onclick={() => { editing = !editing; message = null; }} aria-pressed={editing}>{editing ? "Done editing" : "Edit list"}</button>{/if}
          {#if deck.status !== "pool"}<button class="btn" onclick={() => (showHand = !showHand)} aria-pressed={showHand}>{showHand ? "Hide sample hand" : "Sample hand"}</button>{/if}
          {#if deck.status !== "pool"}<a class="btn" href={href({ view: "goldfish", deck: deck.id })} title="Play 200 goldfish games: ramp, land drops, whether the engine comes online">Goldfish</a>{/if}
          {#if boxChoices.length > 1}
            <label>
              <span class="eyebrow">Deck box style</span>
              <select id="box-style" value={boxStyle} onchange={(e) => pickBox(e.currentTarget.value)}>
                {#each boxChoices as s (s)}<option value={s}>{BOX_STYLE_NAMES[s]}{s === boxDefault ? " (default)" : ""}</option>{/each}
              </select>
            </label>
            {#if editable() && boxStyle !== boxDefault}
              <button class="link-btn" disabled={busy}
                onclick={() => edit([{ op: "set_deck", field: "boxStyle", value: boxStyle === "book" ? "" : boxStyle ?? "" }])}>
                Make this the deck's default box
              </button>
            {/if}
          {/if}
          {#if deck.box}<button class="btn" onclick={() => (showBox = !showBox)} aria-pressed={showBox}>{showBox ? "Hide deck box" : "Deck box (3D)"}</button>{/if}
          {#if deck.list}<button class="btn" onclick={copyList}>{copied ? "Copied" : "Copy for TappedOut"}</button>{/if}
        </div>
        <Stats {curve} {types} {pips} />
        <div class="version">
          <a class="mono" href={href({ view: "history", deck: deck.id })} title="Full change history">version {deck.version}</a>
          {#if deck.version > 1 && editable()}
            <button class="mini" disabled={busy} onclick={() => undoTo(deck.version - 1)} title="Undo the last change to this list">Undo last</button>
          {/if}
        </div>
        <ProxyPanel {deck} {art} {proxies} {onDataChanged} />
      </aside>
      {/if}

      <main class="grid-area">
        {#if editing}
          <section class="editor" aria-label="Edit this deck">
            <AddCard categories={categoryNames} {busy}
              onAdd={(name, category, count) => edit([{ op: "add", card: name, category, count }])} />
            <div class="editor-row">
              <label class="field">
                <span class="eyebrow">Status</span>
                <select id="deck-status" value={deck.status} disabled={busy}
                  onchange={(e) => edit([{ op: "set_deck", field: "status", value: e.currentTarget.value }])}>
                  <option value="complete">Complete</option>
                  <option value="in_progress">In progress</option>
                  <option value="pool">Candidate pool</option>
                </select>
              </label>
              <label class="field grow">
                <span class="eyebrow">Deck note</span>
                <input id="deck-note" type="text" value={deck.note ?? ""} disabled={busy} placeholder="e.g. 96/99, 3 open slots"
                  onchange={(e) => edit([{ op: "set_deck", field: "note", value: e.currentTarget.value }])} />
              </label>
              <label class="field grow">
                <span class="eyebrow">Reason for your next change (saved in the history)</span>
                <input id="edit-why" type="text" bind:value={why} placeholder="Optional, e.g. cutting for the graveyard plan" />
              </label>
            </div>
            <p class="editor-hint">Drag cards between categories, or into the Sideboard to set them aside. × sets a card aside; × in the Sideboard deletes it. Changes save right away and update the .txt and the Deck List in the notes. Undo is under Changes.</p>
          </section>
        {/if}
        {#if message}<p class="msg" class:err={!message.ok} role="status">{message.text}</p>{/if}
        {#if dragging?.from === SIDEBOARD}
          <div class="return-bar" role="group" aria-label="Put back into a category">
            <span class="dim">Put {dragging.card} back into:</span>
            {#each deckCategories as c (c)}
              <span class="chip" class:drop-target={dropOn === c} role="listitem"
                ondragover={(e) => dragOver(e, c)} ondragleave={(e) => dragLeave(e, c)} ondrop={(e) => drop(e, c)}>{c}</span>
            {/each}
          </div>
        {/if}
        {#if showBox && deck.box && boxStyle === "beetle" && deck.box.beetle}
          <BeetleView beetle={deck.box.beetle} label={boxLabel(deck.box)} onClose={() => (showBox = false)} />
        {:else if showBox && deck.box}
          <DeckBoxView box={deck.box} colors={deck.colors} commanderImage={deck.commanders[0] ? imageFor(deck.commanders[0].name) : null} backImage={deck.box.backInsert?.image ?? (deck.box.backCard ? imageFor(deck.box.backCard) : null)} backSize={deck.box.backInsert ? [deck.box.backInsert.w, deck.box.backInsert.h] : null} onClose={() => (showBox = false)} />
        {/if}
        {#if showHand}
          <SampleHand {deck} {cards} {imageFor} {cardHref} onClose={() => (showHand = false)} />
        {/if}
        {#if deck.commanders.length}
          <section class="group">
            <h2 class="group-head"><span>Commander</span></h2>
            <ul class="grid" role="list">
              {#each deck.commanders as e (e.name)}
                <li><CardTile entry={e} card={cards[e.name]} image={imageFor(e.name)} proxy={isProxy(e.name)} original={isFallback(e.name)} arts={artsOf(e.name)} back={backFor(e.name)} href={cardHref(e.name)} /></li>
              {/each}
            </ul>
          </section>
        {/if}
        {#snippet tile(e: DeckEntry, from: string)}
          <li draggable={editable() && !busy} class:lifted={dragging?.card === e.name}
            ondragstart={(ev) => dragStart(ev, e.name, from)} ondragend={dragEnd}>
            <CardTile entry={e} card={cards[e.name]} image={imageFor(e.name)} proxy={isProxy(e.name)} original={isFallback(e.name)} arts={artsOf(e.name)} back={backFor(e.name)} badge={badgeFor(e.name)} badgeTitle="Score from the deck notes" rating={ratings.get(e.name)} href={cardHref(e.name)} />
            {#if editing}<EditControls entry={e} category={from} categories={categoryNames} {busy} onEdit={(ops) => edit(ops)} />{/if}
          </li>
        {/snippet}
        {#snippet head(key: string, label: string, count: number)}
          {@const shut = collapsed.has(groupKey(key))}
          <h2 class="group-head">
            <button class="fold" aria-expanded={!shut} onclick={() => toggleGroup(key)}>
              <span class="chev" aria-hidden="true">{shut ? "▸" : "▾"}</span>
              <span>{label}</span> <span class="mono dim">{count}</span>
            </button>
          </h2>
        {/snippet}
        {#snippet mainGroup(g: Group)}
          <section class="group" class:side={g.sideboard} class:drop-target={dropOn === g.key} role="group" aria-label={g.label}
            ondragover={(e) => byCategory && dragOver(e, g.key)} ondragleave={(e) => dragLeave(e, g.key)} ondrop={(e) => byCategory && drop(e, g.key)}>
            {@render head(g.key, g.label, g.count)}
            {#if !collapsed.has(groupKey(g.key))}
              {#if g.entries.length}
                <ul class="grid" role="list">{#each g.entries as e (e.name)}{@render tile(e, g.sideboard ? SIDEBOARD : g.key)}{/each}</ul>
              {:else}
                <p class="none">None in the deck</p>
              {/if}
            {/if}
          </section>
        {/snippet}
        {#snippet sideCell(key: string, label: string, entries: DeckEntry[], count: number, foldable: boolean)}
          <section class="board-cell" class:drop-target={dropOn === SIDEBOARD} role="group" aria-label="{SIDEBOARD}: {label}"
            ondragover={(e) => dragOver(e, SIDEBOARD)} ondragleave={(e) => dragLeave(e, SIDEBOARD)} ondrop={(e) => drop(e, SIDEBOARD)}>
            {#if foldable}{@render head(key, label, count)}{/if}
            {#if !foldable || !collapsed.has(groupKey(key))}
              {#if entries.length}
                <ul class="grid board-grid" role="list">{#each entries as e (e.name)}{@render tile(e, SIDEBOARD)}{/each}</ul>
              {:else}
                <p class="none">{foldable ? "None set aside" : "Empty"}</p>
              {/if}
            {/if}
          </section>
        {/snippet}

        {#if showBoard}
          <div class="split" style:--board-cols={boardCols}>
            <div class="split-head">
              {#if (aligned ? rows.length : groups.length) > 1}<button class="link-btn" onclick={() => setAll(!allCollapsed)}>{allCollapsed ? "Expand all" : "Collapse all"}</button>{/if}
            </div>
            <div class="split-head board-head">
              <span class="board-title">{SIDEBOARD} <span class="mono dim">{sideboardCount}</span></span>
              <span class="width" role="group" aria-label="Sideboard width">
                <button class="mini" onclick={() => (boardCols = Math.max(1, boardCols - 1))} disabled={boardCols <= 1} aria-label="Narrower">−</button>
                <input type="range" min="1" max={MAX_BOARD_COLS} step="1" bind:value={boardCols} aria-label="Sideboard width in cards" />
                <button class="mini" onclick={() => (boardCols = Math.min(MAX_BOARD_COLS, boardCols + 1))} disabled={boardCols >= MAX_BOARD_COLS} aria-label="Wider">+</button>
                <span class="mono dim">{boardCols} {boardCols === 1 ? "card" : "cards"} wide</span>
              </span>
            </div>
            {#if aligned}
              {#each rows as r (r.key)}
                <div class="cell">{@render mainGroup(r.main ?? { key: r.key, label: r.label, entries: [], count: 0 })}</div>
                <div class="cell">{@render sideCell(r.key, r.label, r.side?.entries ?? [], r.side?.count ?? 0, true)}</div>
              {/each}
            {:else}
              <div class="cell stack">{#each groups as g (g.key)}{@render mainGroup(g)}{/each}</div>
              <div class="cell sticky">
                <p class="dim-text">Sideboard cards have no category. Group by card type, mana value, color or keyword to see them next to the matching deck cards.</p>
                {@render sideCell(SIDEBOARD, SIDEBOARD, sideboardEntries, sideboardCount, false)}
              </div>
            {/if}
          </div>
        {:else}
          {#if groups.length > 1}
            <div class="group-tools"><button class="link-btn" onclick={() => setAll(!allCollapsed)}>{allCollapsed ? "Expand all" : "Collapse all"}</button></div>
          {/if}
          {#each groups as g (g.key)}{@render mainGroup(g)}{/each}
        {/if}
        {#if deck.tokens?.length}
          <section class="group extra">
            <h2 class="group-head"><span>Tokens</span> <span class="mono dim">{tokenCount}</span></h2>
            <p class="dim-text">Tokens this deck makes, drawn in the DeckGen manifest <span class="mono">{deck.deckgen}</span>. Not counted in the deck; ×N is how many get printed.</p>
            <ul class="grid" role="list">
              {#each deck.tokens as e (e.name)}
                <li><CardTile entry={e} card={cards[e.name]} image={imageFor(e.name)} proxy={isProxy(e.name)} original={isFallback(e.name)} arts={artsOf(e.name)} href={cardHref(e.name)} /></li>
              {/each}
            </ul>
          </section>
        {/if}
        {#if deck.proxyOnly.length}
          <section class="group extra">
            <h2 class="group-head"><span>Proxy art, not in this list</span> <span class="mono dim">{deck.proxyOnly.length}</span></h2>
            <p class="dim-text">These cards are in the DeckGen manifest <span class="mono">{deck.deckgen}</span> but not in <span class="mono">{deck.list}</span>.</p>
            <ul class="grid" role="list">
              {#each deck.proxyOnly as name (name)}
                <li><CardTile entry={{ name, count: 1 }} card={cards[name]} image={imageFor(name)} proxy={isProxy(name)} href={cardHref(name)} /></li>
              {/each}
            </ul>
          </section>
        {/if}
      </main>
    </div>
  {/if}
</div>

{#if dragging && dragging.from !== SIDEBOARD && !showBoard}
  <div class="aside-bar" class:drop-target={dropOn === SIDEBOARD} role="region" aria-label="Sideboard drop zone"
    ondragover={(e) => dragOver(e, SIDEBOARD)} ondragleave={(e) => dragLeave(e, SIDEBOARD)} ondrop={(e) => drop(e, SIDEBOARD)}>
    Drop here to set {dragging.card} aside in the Sideboard
  </div>
{/if}

{#if openCard}
  <CardDialog name={openCard} card={cards[openCard]} {cards} {deck} {decks} {art} {proxies} currentSet={imageSet} closeHref={href({ view: "deck", deck: deck.id })} {onArtChanged}
    onEdit={!editable() ? undefined : (ops) => edit(ops)} />
{/if}

<style>
  .hero {
    position: relative;
    background:
      linear-gradient(180deg, color-mix(in srgb, var(--bg) 35%, transparent) 0%, var(--bg) 92%),
      var(--banner) center 25% / cover no-repeat,
      var(--surface);
  }
  .hero-inner {
    margin: 0 auto;
    padding: var(--space-5) max(16px, env(safe-area-inset-right, 0px)) var(--space-6) max(16px, env(safe-area-inset-left, 0px));
    min-height: 17rem;
    display: flex; flex-direction: column; justify-content: space-between; gap: var(--space-6);
  }
  .crumbs { display: flex; justify-content: space-between; align-items: center; }
  .crumbs a { color: var(--fg); text-decoration: none; font-size: var(--step--1); background: color-mix(in srgb, var(--bg) 70%, transparent); padding: 0.3rem 0.6rem; border-radius: var(--radius-m); }
  .hero-text { display: flex; flex-direction: column; gap: var(--space-2); }
  h1 { font-size: var(--step-4); letter-spacing: -0.025em; font-weight: 720; text-shadow: 0 2px 18px color-mix(in srgb, var(--bg) 80%, transparent); }
  .facts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-4); font-size: var(--step--1); }
  .facts .mono { color: var(--muted); }
  .note { color: var(--muted); max-width: 70ch; }
  .doc { color: var(--faint); font-size: var(--step--2); }

  .status { font-family: var(--font-mono); font-size: var(--step--2); padding: 0.1rem 0.45rem; border-radius: var(--radius-s); border: 1px solid var(--line); color: var(--muted); background: color-mix(in srgb, var(--bg) 60%, transparent); }
  .status-complete { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, transparent); }
  .status-in_progress { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }

  .drift {
    margin: 0 auto var(--space-2);
    padding: 0 max(16px, env(safe-area-inset-right, 0px)) 0 max(16px, env(safe-area-inset-left, 0px));
    font-size: var(--step--1); color: var(--muted);
  }
  .drift summary {
    cursor: pointer; padding: var(--space-3) var(--space-4);
    border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--line)); border-radius: var(--radius-m);
    background: color-mix(in srgb, var(--warn) 8%, var(--surface));
  }
  .drift summary strong { color: var(--warn); }
  .drift-body { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--space-4); padding: var(--space-4); }
  .drift-body h3 { margin-bottom: var(--space-1); }
  .drift-hint { grid-column: 1 / -1; color: var(--faint); }
  .drift-hint code { display: block; margin-top: var(--space-1); font-family: var(--font-mono); font-size: var(--step--2); color: var(--fg); background: var(--surface-2); padding: 0.4rem 0.6rem; border-radius: var(--radius-s); overflow-x: auto; white-space: nowrap; }
  .empty { max-width: 46rem; margin: 0 auto; padding: var(--space-7) max(16px, env(safe-area-inset-left, 0px)); display: flex; flex-direction: column; gap: var(--space-3); color: var(--muted); }
  .empty h2 { color: var(--fg); }

  .layout {
    margin: 0 auto;
    padding: var(--space-5) max(16px, env(safe-area-inset-right, 0px)) var(--space-8) max(16px, env(safe-area-inset-left, 0px));
    display: grid; grid-template-columns: var(--cols, 15.5rem minmax(0, 1fr)); gap: var(--space-6); align-items: start;
  }
  .panel-toggles {
    display: flex; justify-content: space-between; gap: var(--space-3);
    padding: var(--space-4) max(16px, env(safe-area-inset-right, 0px)) 0 max(16px, env(safe-area-inset-left, 0px));
  }
  .toggle { font: inherit; font-size: var(--step--1); padding: 0.3rem 0.7rem; border-radius: var(--radius-m); border: 1px solid var(--line); background: var(--surface); color: var(--muted); cursor: pointer; }
  .toggle:hover { color: var(--fg); border-color: var(--faint); }
  .split {
    --card-w: 14.625rem;
    display: grid; grid-template-columns: minmax(var(--card-w), 1fr) calc(var(--board-cols) * var(--card-w) + (var(--board-cols) - 1) * var(--space-3));
    column-gap: var(--space-5); row-gap: var(--space-6); align-items: start;
  }
  .split-head { display: flex; align-items: center; gap: var(--space-3); min-height: 2rem; }
  .board-head { justify-content: space-between; flex-wrap: wrap; padding: 0 var(--space-2); }
  .board-title { font-family: var(--font-display); font-size: var(--step-1); font-weight: 600; }
  .width { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--step--2); }
  .width input { width: 6rem; accent-color: var(--accent); }
  .cell { min-width: 0; align-self: stretch; }
  .cell.stack { display: flex; flex-direction: column; gap: var(--space-6); }
  .cell.sticky { position: sticky; top: var(--space-4); align-self: start; max-height: calc(100dvh - 2 * var(--space-4)); overflow-y: auto; scrollbar-width: thin; }
  .board-cell {
    height: 100%; padding: 0 var(--space-2) var(--space-2); border-radius: var(--radius-m);
    background: color-mix(in srgb, var(--surface) 70%, transparent); border-left: 2px solid var(--line);
  }
  .board-cell.drop-target { outline: 2px dashed var(--accent); outline-offset: 2px; background: var(--accent-soft); }
  /* Side by side, deck and Sideboard cards are exactly the same width (no stretching to fill). */
  .split .grid { grid-template-columns: repeat(auto-fill, var(--card-w)); }
  .split .grid.board-grid { grid-template-columns: repeat(var(--board-cols), var(--card-w)); }
  .none { color: var(--faint); font-size: var(--step--2); padding: var(--space-2) 0; }
  .return-bar {
    position: sticky; top: var(--space-2); z-index: 5;
    display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center;
    padding: var(--space-3); border: 1px solid var(--accent); border-radius: var(--radius-m); background: var(--surface);
    box-shadow: 0 6px 20px color-mix(in srgb, var(--bg) 70%, transparent);
  }
  .chip { font-size: var(--step--1); padding: 0.3rem 0.65rem; border-radius: 999px; border: 1px dashed var(--line); color: var(--fg); }
  .chip.drop-target { border-style: solid; border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
  .side {
    position: sticky; top: var(--space-4);
    max-height: calc(100dvh - 2 * var(--space-4)); overflow-y: auto; scrollbar-width: thin;
    padding-right: var(--space-2); padding-bottom: var(--space-4);
    display: flex; flex-direction: column; gap: var(--space-6);
  }
  .controls { display: flex; flex-direction: column; gap: var(--space-4); }
  .controls label { display: flex; flex-direction: column; gap: var(--space-1); }
  select {
    font: inherit; font-size: var(--step--1); color: var(--fg);
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-m);
    padding: 0.4rem 0.5rem;
  }
  .seg { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--space-1); }
  .seg legend { padding: 0; margin-bottom: var(--space-1); }
  .seg label { flex-direction: row; align-items: center; gap: var(--space-2); font-size: var(--step--1); cursor: pointer; }
  .seg input { accent-color: var(--accent); }
  .dim { color: var(--faint); font-size: var(--step--2); }
  .btn { font: inherit; font-size: var(--step--1); padding: 0.45rem 0.75rem; border-radius: var(--radius-m); border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
  .btn:hover { border-color: var(--faint); }
  a.btn { text-decoration: none; display: inline-block; }

  .grid-area { display: flex; flex-direction: column; gap: var(--space-6); min-width: 0; }
  .group-head { font-family: var(--font-display); font-size: var(--step-1); font-weight: 600; display: flex; align-items: baseline; gap: var(--space-2); padding-bottom: var(--space-2); border-bottom: 1px solid var(--line); margin-bottom: var(--space-3); }
  .extra .grid { opacity: 0.85; }
  .link-btn { font: inherit; font-size: var(--step--1); border: 0; background: none; padding: 0; color: var(--accent); cursor: pointer; text-decoration: underline; text-underline-offset: 0.2em; text-align: left; }
  .link-btn:disabled { opacity: 0.5; cursor: progress; }
  .readonly-note { font-size: var(--step--2); color: var(--faint); }
  .btn.on { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 700; }
  .editor { border: 1px solid var(--accent); border-radius: var(--radius-m); background: var(--surface); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  .editor-row { display: flex; flex-wrap: wrap; gap: var(--space-3); align-items: end; }
  .editor .field { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
  .editor .grow { flex: 1 1 14rem; }
  .editor input, .editor select { font: inherit; font-size: var(--step--1); color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-m); padding: 0.4rem 0.55rem; }
  .editor-hint { font-size: var(--step--2); color: var(--faint); }
  .msg { font-size: var(--step--1); color: var(--good); }
  .msg.err { color: var(--warn); }
  .dim-text { color: var(--faint); font-size: var(--step--1); margin: calc(-1 * var(--space-1)) 0 var(--space-3); }
  .grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 14.625rem), 1fr)); gap: var(--space-3); }
  /* Tokens and other extras: the same card size as the deck above. */
  .group.extra .grid { grid-template-columns: repeat(auto-fill, 14.625rem); }

  @media (max-width: 860px) {
    .layout { grid-template-columns: minmax(0, 1fr); }
    .side, .cell.sticky { position: static; max-height: none; overflow: visible; }
    .controls { flex-direction: row; flex-wrap: wrap; align-items: end; }
    .grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr)); gap: var(--space-2); }
    .split { grid-template-columns: minmax(0, 1fr); }
    .split .grid, .split .grid.board-grid, .group.extra .grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr)); }
  }

  /* Editing: drag and drop */
  .group.drop-target { outline: 2px dashed var(--accent); outline-offset: 6px; border-radius: var(--radius-m); }
  .group.side .group-head { color: var(--muted); }
  li[draggable="true"] { cursor: grab; }
  li.lifted { opacity: 0.4; }
  .aside-bar {
    position: fixed; z-index: 20; left: 50%; transform: translateX(-50%);
    bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    width: min(36rem, calc(100vw - 32px)); padding: var(--space-4); text-align: center;
    background: var(--surface); color: var(--fg); font-weight: 650;
    border: 2px dashed var(--accent); border-radius: var(--radius-m);
    box-shadow: 0 12px 30px -12px rgb(0 0 0 / 0.7);
  }
  .aside-bar.drop-target { background: color-mix(in srgb, var(--accent) 22%, var(--surface)); }

  /* Sidebar version line, collapsible groups */
  .version { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--step--1); }
  .version a { color: var(--muted); }
  .mini { font: inherit; font-size: var(--step--2); padding: 0.15rem 0.5rem; border-radius: var(--radius-s); border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
  .mini:hover:not(:disabled) { border-color: var(--accent); }
  .mini:disabled { opacity: 0.5; cursor: default; }
  .group-tools { display: flex; justify-content: flex-end; margin-bottom: calc(-1 * var(--space-3)); }
  .fold { all: unset; cursor: pointer; display: flex; align-items: baseline; gap: var(--space-2); width: 100%; }
  .fold:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: var(--radius-s); }
  .chev { font-size: 0.75em; color: var(--faint); width: 1em; }
</style>
