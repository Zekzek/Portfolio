// Goldfish games: a table of players, each a set of plain heuristics: keep a sensible hand, play the land that
// does the most, ramp early, spend the mana, attack. Alone (a goldfish game) nothing is blocked, countered or
// removed. At a table (playTable) the other seats are fixed opponents (MTG/Goldfish/opponents): the same cards in
// the same order every game, deciding by the same rules every time, so their play changes only when the game does.
// Every choice with alternatives is written to the turn log, so the log can be checked by hand.
import type { Cards, Deck } from "../types.ts";
import { ANY, colorsOf, costText, costValue, maxX, pay, potential, type Color, type Cost, type ManaAbility, type Source } from "./mana.ts";
import { BASIC_TYPES, interactive, model, type Opp, type Amount, type CardFilter, type Effect, type LandFilter, type LandModel, type Model, type TargetSpec } from "./tagger.ts";
import { forgeModel } from "./forge.ts";

// of: the card whose adventure/omen half this is; prepFrom: the prepared creature (its uid) whose spell copy this is
export interface GameCard { uid: number; name: string; m: Model; of?: GameCard; prepFrom?: number }

interface Perm {
  uid: number;
  card: GameCard;
  owner: Player; // whose card (or token) it is; its controller is the player whose battlefield it's on
  tapped: boolean;
  sick: boolean;
  token?: "Treasure" | "Gold" | "Lander" | "creature" | "stolen" | "rock";
  borrowed?: Player; // stolen until end of turn, from this player
  power: number;
  toughness: number;
  damage?: number; // marked this turn
  deathtouched?: boolean;
  exiled?: { card: GameCard; owner: Player }[]; // Oblivion Ring: what it holds
  loyalty?: number; // a planeswalker's
  usedLoyalty?: boolean; // a loyalty ability this turn
  tempPower?: number; // until end of turn (Nantuko Husk, Mightform Harmonizer)
  tempToughness?: number;
  unblockable?: boolean; // this turn (Alora)
  bounceAtEnd?: boolean; // back to its owner's hand at the end step (Alora)
  asLand?: LandModel; // a land (or an MDFC played as its land face)
  chosen?: Color[]; // a pathway's face
  level?: number;
  attachedTo?: number; // an Equipment: the creature it's on
  prepared?: boolean; // a prepare creature whose spell can be cast as a copy
}

export interface TurnLog {
  turn: number;
  lines: string[];
  lands: number; // lands on the battlefield at end of turn
  mana: number; // mana it could make at the end of the turn, if everything untapped (next turn's mana before its land)
  spent: number; // mana spent this turn
  gained: number; // life gained this turn
  cast: string[];
  landPlayed: number;
  landAllowed: number;
  damage: number;
  hand: number;
  board: BoardItem[]; // nonland permanents at the end of the turn (after the end step)
  // Spells in hand at the end of the turn that next turn's mana (before its land drop) can't pay for: "mana" when
  // it's short of the total, "colors" when the total is there but not the colours. Held cards aren't counted.
  unaffordable: { name: string; cost: string; why: "mana" | "colors" }[];
  events: Record<string, number>; // what happened this turn: landfall, explore, exploreLand, lifeGain, steal, borrow, copy, tokens, spells
  life: number; // ours, at the end of the round
  // At a table: each opponent at the end of the round (after every seat's turn).
  table?: { name: string; life: number; power: number; mana: number; alive: boolean }[];
  over?: boolean; // the game had already ended: the board is carried forward (empty if we lost)
}

/** How a seat at the table decides. Every number is a weight or a threshold for the same rules. */
export interface Policy {
  lowLife: number; // attack whoever is lowest
  threat: number; // attack (and remove) whoever is most dangerous
  keepBack: number; // 0-1: how much life it keeps safe from the biggest attack coming back, by holding blockers
  counterMin: number; // a spell's value worth a counterspell
  removalMin: number; // a target's value worth a removal spell
  wipeAt: number; // how far behind on board before a board wipe
  burnFace: boolean; // burn spells may go at a player
  blocks: "good" | "trade"; // only free blocks, or trades too
  holdCounter?: boolean; // keeps mana up for a counterspell in hand
}
export const DEFAULT_POLICY: Policy = { lowLife: 1, threat: 1, keepBack: 0.5, counterMin: 4, removalMin: 3, wipeAt: 8, burnFace: false, blocks: "trade" };

/** A fixed opponent (MTG/Goldfish/opponents/<id>.json): the library is in this order, top first; the first
 *  seven are the opening hand, and the rest of the 99 is `pad` (basic lands, in turn). */
export interface OpponentSpec { id?: string; name: string; archetype: string; note?: string; colors: string; commander: string; policy: Policy; library: string[]; pad?: string[] }

/** What happened at the table, from our seat. */
export interface TableResult {
  opponents: string[];
  seat: number; // ours in the turn order, 1 = first
  result: "won" | "lost" | "unfinished";
  endTurn: number; // the turn the game ended on (or the last one played)
  place: number; // 1 = won; 4 = first out
  died?: { turn: number; by: string; how: string };
  out: { name: string; turn: number; by: string; how: string }[]; // opponents, as they were eliminated
  hurt: { turn: number; what: string; by: string; how: string }[]; // what the table did to us: removal, theft, counters
  dealt: Record<string, number>; // life we took from each opponent
  taken: Record<string, number>; // life each opponent took from us
}

/** One nonland permanent on the battlefield, for the engine checks (report.ts). */
export interface BoardItem {
  name: string;
  kind: "card" | "token" | "stolen";
  subtypes: string[];
  creature: boolean;
  power: number;
  tags: string[]; // what the card does, from its model (see tagsOf)
}

/** Tags an engine check can ask for: what kind of synergy piece a permanent is. */
export function tagsOf(m: Model): string[] {
  const t: string[] = [];
  const effects = [m.etb, m.spell, m.landfall, m.attack, m.combatDamage, m.creatureEnters, m.magecraft, m.upkeep, m.endStep, m.lifeGained ?? [], ...(m.castTriggers ?? []).map((c) => c.effects)];
  if (m.landfall.length || m.landfallIf?.length || m.landTriggersTwice) t.push("landfall");
  if (m.extraLands) t.push("extraLands");
  if (m.landsFromGraveyard) t.push("landsFromGraveyard");
  if (m.landsFromTop) t.push("landsFromTop");
  if (m.landToYard?.length) t.push("landToYard");
  if (m.lifeGained?.length) t.push("lifeGained");
  if (m.creatureEnters.length) t.push("creatureEnters");
  if (m.pumps?.length) t.push("anthem");
  if (m.mana) t.push("mana");
  // Repeatable life gain: on creatures entering, on casting, on landfall, at upkeep or end step, or lifelink.
  const repeat = [m.creatureEnters, m.landfall, m.upkeep, m.endStep, m.attack, m.combatDamage, ...(m.castTriggers ?? []).map((c) => c.effects)];
  if (m.lifelink || repeat.some((es) => es.some((e) => e.k === "gainLife")) || (m.pumps ?? []).some((p) => p.keywords?.includes("Lifelink"))) t.push("lifegain");
  if (effects.some((es) => es.some((e) => e.k === "token"))) t.push("tokenMaker");
  return t;
}

export interface GameResult {
  seed: number;
  mulligans: number;
  mulliganWhy: string[]; // why each hand went back
  opening: string[];
  kept: string[];
  bottomed: string[];
  turns: TurnLog[];
  commanderTurn: Record<string, number | null>;
  damage: number;
  life: number;
  unmodelled: Record<string, string[]>; // cards cast whose text was partly ignored
  finalHand: { name: string; why: string }[]; // spells still in hand after the last turn, and why
  oracleOnly: string[]; // cards read from oracle text because they have no Forge script
  table?: TableResult;
}

export interface GoldfishOptions { turns?: number; seed?: number; scripts?: Record<string, string>; seat?: number | "rotate" }

const TREASURE: Model = blankModel("Treasure", { cost: 0, out: [ANY], sac: true });
const GOLD: Model = blankModel("Gold", { cost: 0, out: [ANY], sac: true });
const LANDER: Model = {
  ...blankModel("Lander", null),
  activated: [{ label: "Lander: {2}, {T}, Sacrifice: a basic land, tapped", cost: { generic: 2, pips: [], x: 0 }, tap: true, sacSelf: true,
    effects: [{ k: "fetch", n: 1, filter: { basic: true, types: [] }, dest: "battlefield", tapped: true }] }],
};

// What theft and copy effects are assumed to find across the table early on.
const OPP_ROCK: Model = { ...blankModel("an opponent's mana rock", { cost: 0, out: [ANY] }), types: ["Artifact"] };
const OPP_DORK: Model = { ...blankModel("an opponent's mana dork", { cost: 0, out: [ANY] }), types: ["Creature"], subtypes: ["Elf"], power: 1, toughness: 1 };

function blankModel(name: string, mana: ManaAbility | null): Model {
  return {
    name, cost: { generic: 0, pips: [], x: 0 }, mv: 0, types: ["Artifact"], subtypes: [], colors: [], power: 0, toughness: 0,
    land: null, backLand: null, mana, etb: [], spell: [], landfall: [], attack: [], combatDamage: [], creatureEnters: [],
    magecraft: [], upkeep: [], endStep: [], attackYou: [], damageYou: [], activated: [], extraLands: 0, landsFromGraveyard: false, landsFromTop: false,
    landsUntapped: false, reducers: [], noPermanents: false, extraTreasure: false, bigTreasure: false, cascade: false,
    haste: false, canAttack: true, hold: null, ignored: [], role: "other",
  };
}

// Text that only matters with opponents around, or needs targets a goldfish game doesn't have.
const IDLE_TEXT = /can't attack you|can attack you each combat|attack you unless|Prevent all combat damage|can't attack or block|Goad |Exchange control|target creature card from (?:a|your) graveyard|copy of target/i;

/** True when nothing the card does shows up against an empty table: defensive cards (Crawlspace), walls,
 *  cards that need targets we don't have. Cards with abilities we simply don't simulate (Rhystic Study,
 *  Impact Tremors) aren't idle: a player would still cast them early. */
export function idle(m: Model, text = ""): boolean {
  if (m.land || m.mana || m.hold) return false;
  const effects = [m.etb, m.spell, m.landfall, m.attack, m.attackYou, m.combatDamage, m.damageYou, m.creatureEnters,
    m.magecraft, m.upkeep, m.endStep, m.equippedAttack ?? [], m.dies ?? []];
  if (effects.some((e) => e.length) || m.activated.length) return false;
  if (m.lifeGained?.length || m.castTriggers?.length || m.lifelink || m.landToYard?.length) return false;
  if (m.tableTriggers?.length || m.leaves?.length || m.allyAttacks?.length) return false;
  if (m.loyaltyAbilities?.length || m.damaged?.length || m.landfallIf?.length || m.landTriggersTwice || m.graveyardLandfall || m.reanimateMilled || m.castFromYard || m.yardLandTypes || m.sacOutlet || m.preventOthers) return false;
  if (m.extraLands || m.landsFromGraveyard || m.landsFromTop || m.landsUntapped || m.reducers.length || m.affinity) return false;
  if (m.noPermanents || m.manaCascade || m.extraTreasure || m.bigTreasure || m.cascade || m.grantsCascade) return false;
  if (m.equip || m.pumps?.length || m.doubleStrike) return false;
  if (m.types.includes("Creature") && m.canAttack && (m.power > 0 || m.powerFrom)) return false;
  return !m.ignored.length || IDLE_TEXT.test(text);
}

/** Seeded random numbers (mulberry32), so a game can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The deck's most common creature type (what "choose a creature type" picks). */
export function mainType(deck: Deck, cards: Cards): string | undefined {
  const n = new Map<string, number>();
  for (const c of deck.categories) {
    if (c.excluded) continue;
    for (const e of c.cards) {
      const t = cards[e.name]?.type_line ?? "";
      if (!/Creature/.test(t.split(" // ")[0])) continue;
      for (const s of (t.split(" — ")[1] ?? "").split(" // ")[0].split(" ").filter(Boolean)) n.set(s, (n.get(s) ?? 0) + e.count);
    }
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export class Player {
  table: Table;
  seat: number;
  name: string;
  policy: Policy;
  alive = true;
  decked = false;
  fixed: boolean; // a fixed opponent: library in a set order, no mulligans
  lastHit?: { by: string; how: string }; // who last took life from us, and how
  commanderDamage = new Map<string, number>(); // combat damage from each commander ("seat:name")
  hurt: TableResult["hurt"] = [];
  dealt: Record<string, number> = {};
  taken: Record<string, number> = {};
  combatTarget?: Player; // the player we're attacking this combat
  combatAttackers?: Perm[];
  private emitDepth = 0;
  private lastDamage = 0; // damage just dealt, for "whenever ~ is dealt damage"
  trigCard?: { card: GameCard; owner: Player }; // the card a table trigger is about (Zask: the Insect that died)
  library: GameCard[] = [];
  hand: GameCard[] = [];
  graveyard: GameCard[] = [];
  exile: GameCard[] = [];
  command: GameCard[] = [];
  given: GameCard[] = []; // ours, now an opponent's (exchanged away)
  bf: Perm[] = [];
  pool: { slot: Color[]; label: string }[] = [];
  casts: Record<string, number> = {};
  commanderTurn: Record<string, number | null> = {};
  turn = 0;
  landsPlayed = 0;
  life = 40;
  damage = 0;
  spent = 0;
  gained = 0;
  events: Record<string, number> = {};
  private lifeDepth = 0;
  private chosenColor: Color | undefined; // Prism Ring and the like: the deck's most common colour
  castThisTurn: string[] = [];
  pendingCascade = false; // Codie's mana was used: the next spell cascades into an instant or sorcery
  delayedReturn: GameCard[] = []; // flickered until the end step (Eerie Interlude)
  unmodelled: Record<string, string[]> = {};
  creatureEntersCount = new Map<number, number>();
  private uid = 0;
  private random: () => number;
  private colorsWanted: Color[];
  private scores: Record<string, number>;

  private seed: number;
  oracleOnly: string[] = [];
  private total = 0;

  /** `scripts`: Forge rules scripts by card name (MTG/DeckSite/data/forge_scripts.json); cards without one are read from oracle text.
   *  `opts.fixed`: a fixed opponent's library order (top first), played without shuffling or mulligans. */
  constructor(deck: Deck, cards: Cards, seed: number, scripts: Record<string, string> = {}, opts: { table?: Table; seat?: number; policy?: Policy; fixed?: string[] } = {}) {
    this.seed = seed;
    this.random = rng(seed);
    this.table = opts.table ?? new Table(true);
    this.seat = opts.seat ?? 0;
    this.name = deck.name;
    this.policy = opts.policy ?? DEFAULT_POLICY;
    this.fixed = !!opts.fixed;
    this.uid = this.seat * 1_000_000;
    if (opts.fixed) deck = { ...deck, categories: [{ name: "Library", cards: opts.fixed.map((name) => ({ name, count: 1 })) }] } as Deck;
    const chosenType = mainType(deck, cards);
    const models = new Map<string, Model>();
    const make = (name: string): GameCard => {
      if (!models.has(name)) {
        const card = cards[name];
        const base = card ? model(card, { chosenType }) : blankModel(name, null);
        const script = scripts[name];
        const m: Model = card && script ? forgeModel(script, base, (card.produced_mana ?? []) as Color[], { chosenType, scriptOf: (n) => scripts[n] }) : { ...base, source: "oracle" };
        // A board wipe would only kill our own creatures.
        if (!m.hold && card && !m.types.includes("Creature") && /(?:All|each) creatures? get -|Destroy all (?:creatures|nonland)|damage to each creature/.test(card.oracle_text ?? "")) m.hold = "board wipe";
        m.idle = idle(m, card?.oracle_text ?? "");
        if (m.alt) m.alt.idle = idle(m.alt);
        if (m.prepare) m.prepare.idle = idle(m.prepare);
        models.set(name, m);
      }
      return { uid: ++this.uid, name, m: models.get(name)! };
    };
    for (const c of deck.categories) if (!c.excluded) for (const e of c.cards) for (let i = 0; i < e.count; i++) this.library.push(make(e.name));
    for (const e of deck.commanders) {
      this.command.push(make(e.name));
      this.commanderTurn[e.name] = null;
    }
    this.oracleOnly = [...models.values()].filter((m) => m.source !== "forge").map((m) => m.name);
    this.colorsWanted = (deck.colors ?? "").split("") as Color[];
    const colorCount = new Map<Color, number>();
    for (const c of this.library) if (!c.m.land) for (const k of c.m.colors) colorCount.set(k, (colorCount.get(k) ?? 0) + 1);
    this.chosenColor = [...colorCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    this.total = this.library.length + this.command.length;
    this.scores = deck.scores ?? {};
  }

  // ---------- small helpers ----------
  // At a table every seat writes to one log; other seats' lines carry their name.
  private say(line: string) { this.table.ticks++; this.table.log.push(this.seat === 0 ? line : line.replace(/^(\s*)/, `$1[${this.name}] `)); }
  private ev(k: string, n = 1) { this.events[k] = (this.events[k] ?? 0) + n; }
  /** A model's card text that's held back from casting. At a table, removal and wipes are cast when there's
   *  something worth hitting; counterspells only answer a spell (tryCounter). */
  private held(m: Model): boolean {
    if (!m.hold) return false;
    if (this.table.solo) return true;
    return !interactive(m) || m.spell.some((e) => e.k === "counter");
  }
  private shuffle() {
    const a = this.library;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
  }
  private draw(n = 1, why = "") {
    const got: string[] = [];
    for (let i = 0; i < n; i++) {
      if (!this.library.length) { if (!this.table.solo) this.decked = true; break; }
      const c = this.library.shift()!;
      this.hand.push(c);
      got.push(c.name);
    }
    if (got.length) this.say(`${why || "Draw"}: ${got.join(", ")}`);
    if (!this.table.solo) for (let i = 0; i < got.length; i++) this.table.emit("draw", this, {});
  }
  private onBattlefield(pred: (m: Model) => boolean) { return this.bf.filter((p) => pred(p.card.m)); }
  private isCreature(p: Perm) { return p.token === "creature" || (p.card.m.types.includes("Creature") && !p.asLand); }
  private artifacts() { return this.bf.filter((p) => p.card.m.types.includes("Artifact") || p.token === "Treasure" || p.token === "Gold").length; }
  private lands() { return this.bf.filter((p) => p.asLand); }
  private landTypes(p: Perm): string[] {
    if (this.onBattlefield((m) => m.name === "Dryad of the Ilysian Grove").length) return [...BASIC_TYPES];
    return p.asLand?.types ?? [];
  }
  private statics() {
    const ms = this.bf.filter((p) => !p.token).map((p) => p.card.m);
    let extra = ms.reduce((n, m) => n + m.extraLands, 0);
    extra += this.bf.filter((p) => (p.level ?? 1) >= 2 && p.card.m.activated.some((a) => a.level === 2)).length;
    return {
      extraLands: extra,
      fromGraveyard: ms.some((m) => m.landsFromGraveyard),
      fromTop: ms.some((m) => m.landsFromTop),
      untapped: ms.some((m) => m.landsUntapped),
      noPermanents: ms.some((m) => m.noPermanents),
      extraTreasure: ms.filter((m) => m.extraTreasure).length,
      bigTreasure: ms.some((m) => m.bigTreasure),
      cascadeType: ms.map((m) => m.grantsCascade).find(Boolean),
      landsAny: ms.some((m) => m.landsAnyColor),
      noMaxHand: ms.some((m) => m.noMaxHand),
    };
  }
  private handNeeds(): Map<Color, number> {
    const need = new Map<Color, number>();
    // Cards we'll actually cast soon count; held cards (fogs, removal) and far-off ones count little.
    const lands = this.lands().length;
    for (const c of [...this.hand, ...this.command]) {
      if (c.m.hold || c.m.types.includes("Land")) continue;
      const w = c.m.mv <= lands + 2 ? 1 : 0.4;
      for (const p of c.m.cost.pips) if (p.length === 1) need.set(p[0], (need.get(p[0]) ?? 0) + w);
    }
    return need;
  }

  // ---------- mana ----------
  private sources(): Source[] {
    const out: Source[] = [];
    const st = this.statics();
    const big = st.bigTreasure;
    const anyColor = st.landsAny;
    for (const p of this.bf) {
      if (p.tapped) continue;
      if (p.asLand) {
        const a = p.asLand.ability;
        if (!a) continue;
        let ability = p.chosen ? { ...a, out: [p.chosen] } : a;
        // Chromatic Lantern: every land also taps for any colour.
        if (anyColor && ability.out.length <= 1 && !ability.cost && !ability.costPips) ability = { cost: 0, out: [ANY] };
        const keep = a.cost ? 1.5 : ability.out[0].length >= 5 ? 2 : ability.out[0].length > 1 ? 1 : 0;
        out.push({ id: String(p.uid), label: p.card.name, ability, keep });
      } else if (p.token === "Treasure" || p.token === "Gold") {
        out.push({ id: String(p.uid), label: p.token, ability: big ? { ...p.card.m.mana!, out: [ANY, ANY] } : p.card.m.mana!, keep: 10 });
      } else if (p.card.m.mana && !(this.isCreature(p) && p.sick && !this.has(p, "Haste"))) {
        out.push({ id: String(p.uid), label: p.card.name, ability: p.card.m.mana, keep: p.card.m.mana.cost ? 3 : 0.5 });
      }
    }
    const grant = this.bf.flatMap((p) => (p.token ? [] : p.card.m.grantMana ?? []));
    if (grant.length) {
      for (const p of this.bf) {
        if (p.tapped || p.asLand || !this.isCreature(p) || p.card.m.mana || (p.sick && !this.has(p, "Haste"))) continue;
        if (grant.some((t) => p.card.m.subtypes.includes(t) || p.card.m.subtypes.includes("Shapeshifter"))) out.push({ id: String(p.uid), label: p.card.name, ability: { cost: 0, out: [ANY] }, keep: 4 });
      }
    }
    this.pool.forEach((f, i) => out.push({ id: `pool:${i}`, label: `floating (${f.label})`, ability: { cost: 0, out: [f.slot] }, keep: -1, floating: true }));
    return out;
  }

  /** What a card costs right now: commander tax, cost reducers, affinity. */
  costOf(c: GameCard, fromCommand = false): Cost {
    const m = c.m;
    const cost: Cost = { generic: m.cost.generic, pips: [...m.cost.pips], x: m.cost.x };
    if (fromCommand) cost.generic += 2 * (this.casts[c.name] ?? 0);
    const creature = m.types.includes("Creature");
    for (const p of this.bf) {
      for (const r of p.card.m.reducers) {
        if (r.creature && !creature) continue;
        if (r.color && !m.colors.includes(r.color)) continue;
        if (r.subtype && !m.subtypes.includes(r.subtype) && !m.subtypes.includes("Shapeshifter")) continue;
        if (r.colored) cost.pips = cost.pips.filter((pip, i, all) => !(pip.length === 1 && all.findIndex((q) => q.length === 1 && q[0] === pip[0]) === i));
        else cost.generic = Math.max(0, cost.generic - r.amount);
      }
    }
    if (m.affinity) {
      const n = m.affinity.toLowerCase() === "artifact" ? this.artifacts() : this.bf.filter((p) => this.isCreature(p) && p.card.m.subtypes.includes(m.affinity!)).length;
      cost.generic = Math.max(0, cost.generic - n);
    }
    // Delve: exile cards from the graveyard to pay generic mana.
    if (m.delve) cost.generic = Math.max(0, cost.generic - this.graveyard.length);
    // "Costs {1} less for each creature on the battlefield" (everyone's, at a table).
    if (m.selfReduce) cost.generic = Math.max(0, cost.generic - (this.table.solo ? this.count(m.selfReduce, m.name) : this.table.players.filter((q) => q.alive).reduce((n, q) => n + q.count(m.selfReduce!, m.name), 0)));
    // Opponents' taxes (Grand Arbiter Augustin IV).
    if (!this.table.solo) for (const q of this.opps) for (const p of q.bf) if (p.card.m.taxOpp && !p.token) cost.generic += p.card.m.taxOpp;
    return cost;
  }

  private spend(payment: { used: Source[]; leftover: Color[][] }, cost: Cost) {
    const used = new Set(payment.used.map((s) => s.id));
    if (this.bf.some((p) => used.has(String(p.uid)) && p.card.m.manaCascade)) this.pendingCascade = true;
    const poolUsed = new Set(payment.used.filter((s) => s.floating).map((s) => Number(s.id.slice(5))));
    this.pool = this.pool.filter((_, i) => !poolUsed.has(i));
    for (const p of [...this.bf]) {
      if (!used.has(String(p.uid))) continue;
      if (p.token === "Treasure" || p.token === "Gold") { this.bf = this.bf.filter((q) => q !== p); this.table.emit("sacrificed", this, { m: p.card.m, perm: p }); }
      else p.tapped = true;
    }
    for (const slot of payment.leftover) this.pool.push({ slot, label: "left over" });
    this.spent += costValue(cost);
    return payment.used.filter((s) => !s.floating).map((s) => s.label);
  }

  // ---------- casting ----------
  /** A castable card with the cost it would be paid at (X chosen). */
  private castable(c: GameCard, fromCommand: boolean): { cost: Cost; x: number } | null {
    const m = c.m;
    if (this.held(m) || m.types.includes("Land")) return null;
    const permanent = !m.types.includes("Instant") && !m.types.includes("Sorcery");
    if (permanent && this.statics().noPermanents) return null;
    if (m.spell.some((e) => e.k === "flicker") && !this.flickerTargets(1).length) return null;
    // At a table: removal, wipes and theft only when there's something worth it (creatures are cast regardless).
    if (!this.table.solo && !m.types.includes("Creature")) {
      if (interactive(m) && this.interactionScore(m) < 0) return null;
      const theft = [...m.spell, ...m.etb].find((e) => e.k === "steal" || e.k === "copyOpp");
      if (theft && (theft.k === "steal" || theft.k === "copyOpp") && !this.theftTargets(theft.what, theft.k === "steal" ? theft.until : "permanent").length) return null;
    }
    const cost = this.costOf(c, fromCommand);
    const src = this.sources();
    const creature = m.types.includes("Creature");
    if (cost.x) {
      const x = maxX(src, cost, creature);
      if (x < 1) return null;
      return { cost: { ...cost, generic: cost.generic + x, x: 0 }, x };
    }
    return pay(src, cost, creature) ? { cost, x: 0 } : null;
  }

  private value(c: GameCard, fromCommand: boolean): number {
    const m = c.m;
    // Cards are played as in a real game, including ones that only matter with opponents around (Crawlspace);
    // those are marked in the log instead, since nothing they do shows up here.
    let v = m.mv;
    if (m.role === "ramp" && this.turn <= 6) v += 3;
    if (m.role === "draw") v += 1;
    if (fromCommand) v += 2.5;
    if (c.prepFrom != null) v += 1 + (this.bf.some((p) => p.card.m.copyPrepared) ? m.mv + (m.role === "draw" ? 1 : 0) : 0);
    if (m.extraLands && this.landOptions().length > 1) v += 2;
    if (!this.table.solo && interactive(m)) v += 2 + Math.max(0, this.interactionScore(m));
    return v;
  }

  /** The best cast now, looking one more cast ahead so two cheap spells can beat one expensive one. */
  private chooseSpell(mode: "main" | "eot"): { card: GameCard; fromCommand: boolean; cost: Cost; x: number; others: string[] } | null {
    const cands = [
      ...this.hand.map((c) => ({ card: c, fromCommand: false })),
      // An adventure or omen card's spell half (Swift End, Coil and Catch).
      ...this.hand.filter((c) => c.m.alt).map((c) => ({ card: { uid: c.uid, name: c.m.alt!.name, m: c.m.alt!, of: c }, fromCommand: false })),
      ...this.command.map((c) => ({ card: c, fromCommand: true })),
      // Zask: Insect spells from the graveyard.
      ...this.yardCastable().map((c) => ({ card: c, fromCommand: false })),
      // A prepared creature's spell, cast as a copy (Codie, Ravenous Codex copies it again).
      ...this.bf.filter((p) => p.prepared && p.card.m.prepare).map((p) => ({ card: { uid: p.uid, name: p.card.m.prepare!.name, m: p.card.m.prepare!, prepFrom: p.uid }, fromCommand: false })),
    ]
      .filter((o) => (mode === "eot" ? o.card.m.types.includes("Instant") : !o.card.m.types.includes("Instant") || o.card.m.role !== "draw"))
      .filter((o) => this.canGive(o.card))
      .map((o) => ({ ...o, how: this.castable(o.card, o.fromCommand) }))
      .filter((o) => o.how);
    if (!cands.length) return null;
    // A seat that holds up counterspells keeps the mana for its cheapest one (a board wipe goes anyway).
    const reserve = mode === "main" && !this.table.solo ? this.reserveCost() : null;
    let best: { i: number; score: number } | null = null;
    for (let i = 0; i < cands.length; i++) {
      const a = cands[i];
      const src = this.sources();
      const p = pay(src, a.how!.cost, a.card.m.types.includes("Creature"))!;
      const used = new Set(p.used.map((s) => s.id));
      const rest: Source[] = [...src.filter((s) => !used.has(s.id)), ...p.leftover.map((slot, k) => ({ id: `left:${k}`, label: "left", ability: { cost: 0, out: [slot] }, keep: -1, floating: true }))];
      // A mana rock (or a dork with haste) can be tapped right away for the next spell.
      const am = a.card.m;
      if (am.mana && (!am.types.includes("Creature") || am.haste)) rest.push({ id: "new", label: am.name, ability: am.mana, keep: 0 });
      for (const e of [...am.etb, ...am.spell]) if (e.k === "treasure" && !e.tapped) for (let t = 0; t < (typeof e.n === "number" ? e.n : 1); t++) rest.push({ id: `t${t}`, label: "Treasure", ability: { cost: 0, out: [ANY], sac: true }, keep: 10 });
      if (reserve && !am.spell.some((e) => e.k === "wipe") && !pay(rest, reserve)) continue;
      let follow = 0;
      for (let j = 0; j < cands.length; j++) {
        if (j === i || cands[j].card.name === a.card.name) continue;
        const b = cands[j];
        const bc = this.costOf(b.card, b.fromCommand);
        if (bc.x) continue;
        if (pay(rest, bc, b.card.m.types.includes("Creature"))) follow = Math.max(follow, this.value(b.card, b.fromCommand));
      }
      // Ties go to the cheaper spell (it leaves more room).
      const score = this.value(a.card, a.fromCommand) + a.how!.x + follow - costValue(a.how!.cost) * 0.01;
      if (!best || score > best.score) best = { i, score };
    }
    if (!best) return null;
    const pick = cands[best.i];
    return { card: pick.card, fromCommand: pick.fromCommand, cost: pick.how!.cost, x: pick.how!.x, others: cands.filter((_, i) => i !== best!.i).map((o) => o.card.name) };
  }

  private cast(card: GameCard, fromCommand: boolean, cost: Cost, x: number, others: string[], free = false) {
    let fromYard = false;
    let paid: string[] = [];
    if (!free) {
      const p = pay(this.sources(), cost, card.m.types.includes("Creature"));
      if (!p) throw new Error(`can't pay for ${card.name}`);
      paid = this.spend(p, cost);
    }
    if (card.m.delve && !free) {
      const n = Math.min(this.graveyard.length, card.m.cost.generic + (fromCommand ? 2 * (this.casts[card.name] ?? 0) : 0) - cost.generic);
      if (n > 0) {
        this.exile.push(...this.graveyard.splice(0, n));
        paid.push(`delve ${n}`);
      }
    }
    if (fromCommand) {
      this.command = this.command.filter((c) => c !== card);
      this.casts[card.name] = (this.casts[card.name] ?? 0) + 1;
      if (this.commanderTurn[card.name] == null) this.commanderTurn[card.name] = this.turn;
    } else if (card.prepFrom != null) {
      const p = this.bf.find((q) => q.uid === card.prepFrom);
      if (p) p.prepared = false;
      this.ev("prepared");
    } else {
      this.hand = this.hand.filter((c) => c !== (card.of ?? card));
      if (this.graveyard.includes(card)) { this.graveyard = this.graveyard.filter((c) => c !== card); fromYard = true; }
    }
    this.castThisTurn.push(card.name);
    const how = free ? "free" : `${costText(cost)}${x ? ` (X=${x})` : ""} with ${paid.join(", ") || "floating mana"}`;
    this.say(`Cast ${card.name}${fromYard ? " (from the graveyard)" : ""}${card.prepFrom != null ? ` (prepared, from ${this.bf.find((q) => q.uid === card.prepFrom)?.card.name ?? "?"})` : ""}${fromCommand ? " (commander)" : ""}${card.m.idle ? " (no effect in a goldfish)" : ""} for ${how}${others.length ? `; also castable: ${[...new Set(others)].join(", ")}` : ""}`);
    if (card.m.ignored.length) this.unmodelled[card.name] = card.m.ignored;
    const m = card.m;
    // Cascade.
    const cascadeType = this.statics().cascadeType;
    if (m.cascade || (cascadeType && m.subtypes.includes(cascadeType))) this.cascade(card);
    if (this.pendingCascade && !free) {
      this.pendingCascade = false;
      this.cascade(card, true);
    }
    for (const p of [...this.bf]) for (const ct of p.card.m.castTriggers ?? []) {
      if (p.token) continue;
      const color = ct.color === "chosen" ? this.chosenColor : ct.color;
      if (color && !m.colors.includes(color)) continue;
      this.resolve(ct.effects, `${p.card.name} (spell cast)`, 0, p);
    }
    // At a table: other players' "whenever an opponent casts" triggers, then their chance to counter it.
    if (!this.table.solo) {
      this.table.emit("cast", this, { m });
      if (!m.uncounterable && this.table.counter(this, card)) {
        if (fromCommand) this.command.push(card);
        else if (card.prepFrom == null) this.graveyard.push(card.of ?? card);
        return;
      }
    }
    if (m.types.includes("Instant") || m.types.includes("Sorcery")) {
      for (const p of this.bf) if (p.card.m.magecraft.length) this.resolve(p.card.m.magecraft, p.card.name);
      this.resolve(m.spell, card.name, x);
      if (card.prepFrom != null) {
        // The copy ceases to exist; Codie, Ravenous Codex copies it first.
        const codie = this.bf.find((p) => p.card.m.copyPrepared);
        if (codie) {
          this.say(`  ${codie.card.name} copies ${card.name}`);
          this.ev("preparedCopy");
          this.resolve(m.spell, `${card.name} (copy)`, x);
        }
      } else if (card.of?.m.altKind === "adventure") {
        // On an adventure: exiled, and the permanent castable from there later (not simulated).
        this.exile.push(card.of);
        this.say(`  ${card.of.name} goes on an adventure (exiled)`);
      } else if (card.of) {
        this.library.splice(Math.floor(this.random() * (this.library.length + 1)), 0, card.of);
        this.say(`  ${card.of.name} is shuffled into the library (omen)`);
      } else this.graveyard.push(card);
    } else {
      this.enter(card);
    }
  }

  private cascade(card: GameCard, spellsOnly = false, limit?: number) {
    const exiled: GameCard[] = [];
    while (this.library.length) {
      const c = this.library.shift()!;
      exiled.push(c);
      const kind = spellsOnly ? c.m.types.includes("Instant") || c.m.types.includes("Sorcery") : !c.m.types.includes("Land");
      if (kind && (limit != null ? c.m.mv <= limit : c.m.mv < card.m.mv)) {
        exiled.pop();
        const permanent = !c.m.types.includes("Instant") && !c.m.types.includes("Sorcery");
        const ok = !this.held(c.m) && !(permanent && this.statics().noPermanents) && !c.m.cost.x;
        this.say(`  ${spellsOnly ? "Codie exiles until" : limit != null ? `Discover ${limit} into` : "Cascade into"} ${c.name}${ok ? "" : ` (not cast: ${c.m.hold ?? "can't"})`}`);
        if (ok) this.cast(c, false, { generic: 0, pips: [], x: 0 }, 0, [], true);
        else exiled.push(c);
        break;
      }
    }
    // The rest go to the bottom in a random order.
    for (let i = exiled.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [exiled[i], exiled[j]] = [exiled[j], exiled[i]];
    }
    this.library.push(...exiled);
    if (this.hand.includes(card)) this.hand = this.hand.filter((c) => c !== card);
  }

  private enter(card: GameCard, tapped = false) {
    const m = card.m;
    const p: Perm = { uid: card.uid, card, owner: this, tapped, sick: true, power: m.power, toughness: m.toughness, ...(m.loyalty ? { loyalty: m.loyalty } : {}) };
    this.bf.push(p);
    if (m.entersPrepared) this.setPrepared(p, "enters prepared");
    this.resolve(m.etb, card.name, 0, p);
    for (const q of [...this.bf]) for (const g of q.token ? [] : q.card.m.grantEtb ?? []) {
      if (m.subtypes.includes(g.affected) || m.subtypes.includes("Shapeshifter") || (g.affected === "Creature" && this.isCreature(p))) this.resolve(g.effects, `${card.name} (from ${q.card.name})`, 0, p);
    }
    if (this.isCreature(p)) this.creatureEntered(p);
    if (!this.table.solo) this.table.emit("enters", this, { m, perm: p });
  }

  /** A prepare creature becomes prepared: a copy of its spell waits in exile. */
  private setPrepared(p: Perm, why: string) {
    if (!p.card.m.prepare || p.prepared) return false;
    p.prepared = true;
    this.say(`  ${p.card.name} ${why}: ${p.card.m.prepare.name} ready`);
    return true;
  }

  /** Our prepare creatures that aren't prepared, best spell first. */
  private unprepared(): Perm[] {
    return this.bf.filter((p) => p.card.m.prepare && !p.prepared && !p.borrowed).sort((a, b) => b.card.m.prepare!.mv - a.card.m.prepare!.mv);
  }

  /** Creatures worth flickering: prepare creatures that would come back prepared (commanders stay put). */
  private flickerTargets(n: number): Perm[] {
    return this.bf.filter((p) => !p.token && p.card.m.entersPrepared && p.card.m.prepare && !p.prepared && !(p.card.name in this.commanderTurn)).slice(0, n);
  }

  private flicker(n: number, delayed: boolean, from: string) {
    const ts = this.flickerTargets(n);
    if (!ts.length) { this.say(`  ${from}: nothing worth flickering`); return; }
    this.bf = this.bf.filter((p) => !ts.includes(p));
    this.say(`  ${from} flickers ${summarize(ts.map((p) => p.card.name))}${delayed ? " (back at the end step)" : ""}`);
    for (const p of ts) {
      if (delayed) this.delayedReturn.push(p.card);
      else this.enter(p.card);
    }
  }

  private creatureEntered(p: Perm) {
    for (const q of this.bf) {
      if (q === p || !q.card.m.creatureEnters.length) continue;
      const n = this.creatureEntersCount.get(q.uid) ?? 0;
      if (q.card.m.creatureEntersLimit && n >= q.card.m.creatureEntersLimit) continue;
      this.creatureEntersCount.set(q.uid, n + 1);
      this.resolve(q.card.m.creatureEnters, q.card.name);
    }
  }

  /** A number from a card: fixed, the hand size plus one, or a Forge count of what we control. */
  private amount(n: Amount, from: string): number {
    if (typeof n === "number") return n;
    if (n === "hand+1") return this.hand.length + 1;
    if (n === "damage") return this.lastDamage;
    if (n === "power") {
      const p = this.bf.find((q) => q.card.name === from.replace(/ (hits|attacks|\(.*\))$/, ""));
      return p ? this.powerOf(p) : 1;
    }
    if (n.startsWith("Count$")) return this.count(n, from);
    this.say(`  (${from}: amount "${n.slice(1)}" isn't simulated; using 1)`);
    return 1;
  }

  /** "Count$Valid Creature.namedHare Apparent+YouCtrl+Other", "Count$Valid Land.YouCtrl", "Count$ValidGraveyard Creature.YouOwn" */
  private count(expr: string, from: string): number {
    const m = /^Count\$(Valid|ValidHand|ValidGraveyard) ([^/]+)(?:\/Plus\.(\d+))?/.exec(expr);
    if (!m) return 1;
    const plus = Number(m[3] ?? 0);
    const spec = m[2];
    const match = (name: string, mm: Model) => spec.split(",").some((alt) => {
      const named = /named([^+]+)/.exec(alt)?.[1];
      const [base, ...props] = alt.replace(/named[^+]+/, "").split(/[.+]/).filter(Boolean);
      if (base === "Land" ? !mm.land : base !== "Card" && base !== "Permanent" && !mm.types.includes(base) && !mm.subtypes.includes(base)) return false;
      if (named && name !== named) return false;
      void props;
      return true;
    });
    if (m[1] === "ValidHand") return this.hand.filter((c) => match(c.name, c.m)).length + plus;
    if (m[1] === "ValidGraveyard") return this.graveyard.filter((c) => match(c.name, c.m)).length + plus;
    let n = this.bf.filter((p) => match(p.card.name, p.asLand ? { ...p.card.m, land: p.asLand } : p.card.m)).length;
    // "Other" leaves out the card itself.
    if (/\+Other/.test(spec) && this.bf.some((p) => p.card.name === from)) n -= 1;
    return Math.max(0, n) + plus;
  }

  /** Whose battlefield a permanent is on (its controller). */
  ctl(p: Perm): Player {
    if (this.bf.includes(p)) return this;
    return this.table.players.find((q) => q.bf.includes(p)) ?? this;
  }
  private pumpHits(pump: { affected: string; color?: Color }, m: Model): boolean {
    if (pump.color && !m.colors.includes(pump.color)) return false;
    return pump.affected === "Creature" || m.subtypes.includes(pump.affected) || m.subtypes.includes("Shapeshifter");
  }

  /** A creature's power right now: printed or counted, plus lords and Equipment (its controller's). */
  private powerOf(p: Perm): number {
    const m = p.card.m;
    const c = this.ctl(p);
    let pw = p.power + (p.tempPower ?? 0);
    if (m.powerFrom) pw = m.powerFrom.startsWith("+") ? p.power + c.count(m.powerFrom.slice(1), m.name) : c.count(m.powerFrom, m.name);
    for (const q of c.bf) {
      for (const pump of q.card.m.pumps ?? []) {
        if (pump.other && q === p) continue;
        if (this.pumpHits(pump, m) && this.pumpLive(pump, c)) pw += pump.power + this.perCount(pump);
      }
      if (q.attachedTo === p.uid) pw += q.card.m.equipPower ?? 0;
    }
    return pw;
  }

  /** Sliver Legion: +1/+1 for each other one on the battlefield (everyone's). */
  private perCount(pump: { perCount?: string }): number {
    if (!pump.perCount) return 0;
    const type = /^Count\$Valid (\w+)$/.exec(pump.perCount)?.[1];
    let n = 0;
    for (const q of this.table.players) {
      if (!q.alive) continue;
      if (!type) { n += q.count(pump.perCount, ""); continue; }
      for (const p of q.bf) if (!p.asLand && (p.card.m.subtypes.includes(type) || p.card.m.subtypes.includes("Shapeshifter"))) n++;
    }
    return Math.max(0, n - 1);
  }
  /** Sedge Sliver: only while its controller has a Swamp. */
  private pumpLive(pump: { ifControl?: string }, c: Player): boolean {
    return !pump.ifControl || c.lands().some((l) => c.landTypes(l).includes(pump.ifControl!));
  }

  /** Toughness right now: printed plus counters, lords and damage already marked. */
  private toughnessOf(p: Perm): number {
    const m = p.card.m;
    let t = p.toughness + (p.tempToughness ?? 0);
    for (const q of this.ctl(p).bf) for (const pump of q.card.m.pumps ?? []) {
      if (pump.other && q === p) continue;
      if ((pump.toughness || pump.perCount) && this.pumpHits(pump, m) && this.pumpLive(pump, this.ctl(p))) t += (pump.toughness ?? 0) + this.perCount(pump);
    }
    return t;
  }

  /** Haste or double strike: printed, from a lord (Thrumming Hivepool), or from Equipment. */
  private has(p: Perm, kw: "Haste" | "Double Strike" | "Lifelink"): boolean {
    const m = p.card.m;
    if (kw === "Haste" ? m.haste || !!p.borrowed : kw === "Lifelink" ? m.lifelink : m.doubleStrike) return true;
    return this.ctl(p).bf.some((q) =>
      (q.attachedTo === p.uid && q.card.m.equipKeywords?.includes(kw)) ||
      (q.card.m.pumps ?? []).some((pump) => pump.keywords?.includes(kw) && this.pumpHits(pump, m)));
  }

  /** A combat keyword: printed, or from a lord or Equipment. */
  private kw(p: Perm, k: string): boolean {
    if (k === "Double Strike" || k === "Haste" || k === "Lifelink") return this.has(p, k);
    if (p.card.m.kw?.includes(k)) return true;
    const m = p.card.m;
    return this.ctl(p).bf.some((q) => (q.attachedTo === p.uid && q.card.m.equipKeywords?.includes(k)) || (q.card.m.pumps ?? []).some((pump) => pump.keywords?.includes(k) && this.pumpHits(pump, m)));
  }

  /** Put an unattached Equipment on the best creature that can attack this turn. */
  private equip(): boolean {
    const able = (p: Perm) => this.isCreature(p) && p.card.m.canAttack && !p.card.m.mana && !p.tapped;
    const ready = this.bf.filter((p) => able(p) && (!p.sick || this.has(p, "Haste")));
    const carrying = (c: Perm) => this.bf.filter((q) => q.attachedTo === c.uid).length;
    for (const e of this.bf) {
      const cost = e.card.m.equip;
      if (!cost || (e.attachedTo != null && this.bf.some((p) => p.uid === e.attachedTo))) continue;
      // Haste-giving Equipment (Lightning Greaves) goes on a creature that just arrived; the rest on one that can attack.
      const hasty = e.card.m.equipKeywords?.includes("Haste");
      const fresh = this.bf.filter((p) => able(p) && p.sick && !this.has(p, "Haste"));
      const pool = hasty && fresh.length ? fresh : ready;
      if (!pool.length) continue;
      const target = [...pool].sort((a, b) => carrying(a) - carrying(b) || this.powerOf(b) - this.powerOf(a))[0];
      const pm = pay(this.sources(), cost);
      if (!pm) continue;
      this.spend(pm, cost);
      e.attachedTo = target.uid;
      this.say(`Equip ${e.card.name} to ${target.card.name} for ${costText(cost)}`);
      return true;
    }
    return false;
  }

  /** Gain life; each gain is one event for "whenever you gain life" (Amalia explores once per event). */
  private gainLife(n: number, from: string) {
    if (n <= 0) return;
    this.life += n;
    this.gained += n;
    this.ev("lifeGain");
    this.say(`  ${from}: gain ${n} life`);
    if (this.lifeDepth > 10) return;
    this.lifeDepth++;
    for (const q of [...this.bf]) if (q.card.m.lifeGained?.length && !q.token && this.bf.includes(q)) this.resolve(q.card.m.lifeGained, `${q.card.name} (life gained)`, 0, q);
    this.lifeDepth--;
  }

  /** Explore: a land goes to hand; anything else gives a +1/+1 counter and stays on top or goes to the graveyard. */
  private explore(p: Perm | undefined, from: string) {
    const top = this.library[0];
    if (!top) return;
    const who = p?.card.name ?? from;
    this.ev("explore");
    if (top.m.land) {
      this.ev("exploreLand");
      this.library.shift();
      this.hand.push(top);
      this.say(`  ${who} explores: ${top.name} (land) to hand`);
      return;
    }
    if (p) { p.power += 1; p.toughness += 1; }
    // Keep it only if we'd want to draw it next turn: castable then, and either ramp/draw or the hand is short of
    // plays. Otherwise bin it, so the next explore sees a new card (and maybe a land).
    const next = this.lands().length + 1;
    const playable = (c: GameCard) => !c.m.land && !c.m.hold && !c.m.idle && c.m.mv <= next;
    const keep = playable(top) && (top.m.role === "ramp" || top.m.role === "draw" || this.hand.filter(playable).length < 2);
    if (keep) {
      this.say(`  ${who} explores: ${top.name}, +1/+1 counter (now ${p ? this.powerOf(p) : "?"} power); keeps it on top`);
    } else {
      this.library.shift();
      this.graveyard.push(top);
      this.say(`  ${who} explores: ${top.name}, +1/+1 counter (now ${p ? this.powerOf(p) : "?"} power); puts it into the graveyard`);
      this.toYard([top]);
      this.milledCreatures([top]);
    }
  }

  /** Steal an opponent's mana rock or dork (alone: what's assumed to be across the table early on). */
  private steal(n: number, what: Opp[], until: "eot" | "permanent", give: boolean, from: string, all = false) {
    if (!this.table.solo) { this.stealAtTable(n, what, until, give, from, all); return; }
    for (let i = 0; i < n; i++) {
      // For good: a rock taps right away. For a turn: a dork, untapped and hasty, so it taps and can attack.
      let kind: Opp = until === "permanent" ? (what.includes("rock") ? "rock" : "dork") : what.includes("dork") ? "dork" : "rock";
      let gave = "";
      if (give) {
        const g = this.giveAway(what);
        if (!g) { this.say(`  ${from}: nothing of ours to exchange`); return; }
        kind = g.kind;
        gave = `, giving ${g.name}`;
      }
      const p = this.oppPiece(kind);
      if (until === "eot") { p.borrowed = this; p.sick = false; }
      this.ev(until === "eot" ? "borrow" : "steal");
      this.say(`  ${from}: ${until === "eot" ? "borrows" : "steals"} ${p.card.name}${until === "eot" ? " until end of turn" : ""}${gave}`);
    }
  }

  private copyOpp(n: number, what: Opp[], from: string) {
    if (!this.table.solo) {
      for (let i = 0; i < n; i++) {
        const t = this.theftTargets(what, "permanent")[0];
        if (!t) { this.say(`  ${from}: nothing to copy`); return; }
        const m = t.card.m;
        const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, owner: this, tapped: false, sick: true, token: "stolen", power: m.power, toughness: m.toughness };
        this.bf.push(p);
        this.ev("copy");
        this.say(`  ${from}: a token copy of ${m.name} (${this.ctl(t).name})`);
        this.resolve(m.etb, m.name, 0, p);
        if (this.isCreature(p)) this.creatureEntered(p);
      }
      return;
    }
    for (let i = 0; i < n; i++) {
      const p = this.oppPiece(what.includes("rock") ? "rock" : "dork");
      this.ev("copy");
      this.say(`  ${from}: a token copy of ${p.card.name}`);
    }
  }

  private oppPiece(kind: Opp): Perm {
    const m = kind === "rock" ? OPP_ROCK : OPP_DORK;
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, owner: this, tapped: false, sick: true, token: "stolen", power: m.power, toughness: m.toughness };
    this.bf.push(p);
    if (kind === "dork") this.creatureEntered(p);
    return p;
  }

  /** What we'd hand over in an exchange: a token first (a Treasure for a rock, a creature token for a dork), then
   *  our weakest creature that isn't a commander. Lands aren't offered. */
  private giveAway(what: Opp[], to?: Player): { kind: Opp; name: string } | null {
    const offer = (p: Perm) => !p.asLand && !this.commanderTurn.hasOwnProperty(p.card.name) && !p.borrowed;
    const art = what.includes("rock") ? this.bf.filter((p) => offer(p) && (p.token === "Treasure" || p.token === "Gold" || p.token === "Lander" || (p.card.m.types.includes("Artifact") && !p.card.m.mana && !p.token))) : [];
    const crt = what.includes("dork") ? this.bf.filter((p) => offer(p) && this.isCreature(p) && p.token !== "stolen").sort((a, b) => Number(!!b.token) - Number(!!a.token) || this.powerOf(a) - this.powerOf(b)) : [];
    const pick = art[0] ? { p: art[0], kind: "rock" as Opp } : crt[0] ? { p: crt[0], kind: "dork" as Opp } : null;
    if (!pick) return null;
    if (to) { this.moveTo(pick.p, to); pick.p.sick = true; return { kind: pick.kind, name: pick.p.card.name }; }
    this.bf = this.bf.filter((q) => q !== pick.p);
    for (const q of this.bf) if (q.attachedTo === pick.p.uid) q.attachedTo = undefined;
    if (!pick.p.token) this.given.push(pick.p.card);
    return { kind: pick.kind, name: pick.p.card.name };
  }

  // ---------- the table ----------
  /** The other players still in the game. */
  get opps(): Player[] { return this.table.players.filter((q) => q !== this && q.alive); }
  isCommander(p: Perm): boolean { return !p.token && !p.asLand && Object.prototype.hasOwnProperty.call(p.owner.commanderTurn, p.card.name); }
  private creatures(): Perm[] { return this.bf.filter((p) => this.isCreature(p)); }
  private attacksNextTurn(p: Perm): boolean { return this.isCreature(p) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana; }

  /** How much a permanent matters, to whoever has to deal with it. */
  permValue(p: Perm): number {
    const m = p.card.m;
    if (p.asLand) return 0.5;
    let v = 0;
    if (this.isCreature(p)) {
      v += this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1) + this.toughnessOf(p) * 0.4;
      if (this.kw(p, "Flying") || this.kw(p, "Trample") || this.kw(p, "Menace")) v += this.powerOf(p) * 0.5;
      if (this.kw(p, "Deathtouch") || this.kw(p, "First Strike")) v += 1;
      if (this.kw(p, "Lifelink")) v += 0.5;
    }
    const tags = p.token ? [] : this.tagCache(m);
    v += tags.filter((t) => t !== "mana").length * 2;
    if (m.mana) v += 1.5 + (m.mana.out.length - 1);
    if (m.noPermanents || m.copyPrepared || m.taxOpp || m.tableTriggers?.length) v += 3;
    if (this.isCommander(p)) v += 4;
    if (m.loyaltyAbilities?.length) v += 3 + (p.loyalty ?? 0) * 0.5;
    if (m.damaged?.length || m.sacOutlet || m.preventOthers) v += 2;
    if (!p.token) v += m.mv * 0.3;
    else if (p.token === "Treasure" || p.token === "Gold") v = 0.5;
    return v;
  }

  /** How dangerous another player looks from this seat: board, mana lead, engine pieces, commander, grudges. */
  threat(q: Player): number {
    // The same between two logged actions (nothing on the table changed): cached.
    const hit = this.threatCache.get(q);
    if (hit && hit.tick === this.table.ticks) return hit.v;
    const v = this.threatNow(q);
    this.threatCache.set(q, { tick: this.table.ticks, v });
    return v;
  }
  private threatCache = new Map<Player, { tick: number; v: number }>();
  private threatNow(q: Player): number {
    const power = q.creatures().filter((p) => q.attacksNextTurn(p)).reduce((n, p) => n + q.powerOf(p), 0);
    const mana = potential(q.everythingUntapped());
    const avg = this.table.players.filter((x) => x.alive).reduce((n, x) => n + potential(x.everythingUntapped()), 0) / Math.max(1, this.table.players.filter((x) => x.alive).length);
    const engines = q.bf.filter((p) => !p.asLand && !q.isCreature(p) && !p.token && q.tagCache(p.card.m).some((t) => t !== "mana")).length;
    const cmd = q.bf.some((p) => q.isCommander(p)) ? 3 : 0;
    return Math.max(0.5, power + 0.5 * (mana - avg) + 1.5 * engines + cmd + 0.5 * (this.taken[q.name] ?? 0) / Math.max(1, this.table.turn));
  }
  /** Weight for a target owned by q: the more dangerous q is, the more its permanents are worth answering. */
  private ownerWeight(q: Player): number {
    const all = this.opps.map((x) => this.threat(x));
    return 0.6 + 0.4 * (this.threat(q) / Math.max(...all, 0.5));
  }

  private matches(p: Perm, t: TargetSpec): boolean {
    const m = p.card.m;
    const types = p.asLand ? ["Land"] : this.isCreature(p) ? [...new Set([...m.types, "Creature"])] : m.types;
    if (t.permanents === false) return false;
    if (!t.types.includes("Permanent") && !t.types.some((x) => types.includes(x))) return false;
    if (t.types.includes("Permanent") && types.includes("Land") && t.not?.includes("Land")) return false;
    for (const n of t.not ?? []) {
      const color = ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, Color>)[n];
      if (color ? m.colors.includes(color) : types.includes(n)) return false;
    }
    return !this.kw(p, "Hexproof") && !this.kw(p, "Shroud");
  }

  /** The best thing for a removal effect to hit: an opponent's permanent, or (damage) a player's face. */
  private bestTarget(e: Extract<Effect, { k: "removal" }>): { perm?: Perm; player?: Player; value: number } | null {
    let best: { perm?: Perm; player?: Player; value: number } | null = null;
    const n = e.n == null ? 0 : this.amount(e.n, "removal");
    for (const q of this.opps) {
      const w = this.ownerWeight(q);
      for (const p of q.bf) {
        if (!this.matches(p, e.target)) continue;
        if ((e.how === "destroy" || e.how === "damage") && this.kw(p, "Indestructible")) continue;
        if (e.how === "damage" && (!this.isCreature(p) || n < this.toughnessOf(p) - (p.damage ?? 0))) continue;
        let v = this.permValue(p) * w;
        if (e.how === "bounce") v *= p.token ? 1 : 0.4;
        if (e.token) v -= 3;
        if (!best || v > best.value) best = { perm: p, value: v };
      }
      if (e.target.players && e.how === "damage") {
        const v = q.life <= n ? 100 : this.policy.burnFace ? n * (0.5 + this.policy.lowLife * (40 - q.life) / 40) : -1;
        if (v > 0 && (!best || v > best.value)) best = { player: q, value: v };
      }
    }
    return best;
  }

  /** How good a board wipe is for us right now: what it takes from the others minus what it takes from us. */
  private wipeValue(e: Extract<Effect, { k: "wipe" }>, x?: number): number {
    let v = 0;
    for (const q of this.table.players) {
      if (!q.alive) continue;
      for (const p of q.bf) {
        if (!this.wipeHits(p, e, x)) continue;
        v += q === this ? -1.3 * this.permValue(p) : this.permValue(p) * this.ownerWeight(q);
      }
    }
    // Facing lethal next round: a wipe is worth a lot more.
    if (this.opps.some((q) => q.swingAt(this, this.creatures()) >= this.life)) v += 10;
    return v;
  }
  private wipeHits(p: Perm, e: Extract<Effect, { k: "wipe" }>, x?: number): boolean {
    if (p.asLand) return false;
    if (e.types.includes("Creature") && !this.isCreature(p)) return false;
    if (e.how === "shrink") return this.toughnessOf(p) <= (x ?? 0);
    if (e.how === "damage") return this.toughnessOf(p) <= this.amount(e.n ?? 0, "wipe") && !this.kw(p, "Indestructible");
    return e.how === "bounce" || !this.kw(p, "Indestructible");
  }
  /** Toxic Deluge's X: the size that does the most for the life it costs (keeping at least 10). */
  private shrinkX(e: Extract<Effect, { k: "wipe" }>): number {
    let best = { x: 0, v: -Infinity };
    for (let x = 1; x <= Math.min(this.life - 10, 15); x++) {
      const v = this.wipeValue(e, x) - x * 0.3;
      if (v > best.v) best = { x, v };
    }
    return best.x;
  }

  /** What an interaction card is worth now, above the seat's threshold (negative: not worth casting). */
  interactionScore(m: Model): number {
    let best = -Infinity;
    for (const e of [...m.spell, ...m.etb]) {
      if (e.k === "removal") { const t = this.bestTarget(e); best = Math.max(best, t ? t.value - this.policy.removalMin : -1); }
      else if (e.k === "wipe") best = Math.max(best, (e.how === "shrink" ? this.wipeValue(e, this.shrinkX(e)) : this.wipeValue(e)) - this.policy.wipeAt);
      else if (e.k === "drain" || (e.k === "faceDamage" && e.who === "each")) best = Math.max(best, this.amount(e.n, m.name) * this.opps.length - 1);
    }
    return best;
  }

  /** The biggest attack q could make at `target` next turn, after `blockers` each stop one attacker. */
  swingAt(target: Player, blockers: Perm[]): number {
    const atk = this.creatures().filter((p) => this.attacksNextTurn(p)).map((p) => ({ p, dmg: this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1) })).sort((a, b) => b.dmg - a.dmg);
    const free = [...blockers];
    let total = 0;
    for (const a of atk) {
      const i = free.findIndex((b) => target.canBlock(b, a.p));
      if (i >= 0 && !this.kw(a.p, "Trample")) { free.splice(i, 1); continue; }
      total += a.dmg;
    }
    return total;
  }

  /** What q's creatures would do to us next turn if they all attacked us, after the blocks we'd make with `blockers`. */
  private incoming(q: Player, blockers: Perm[]): number {
    const atk = q.creatures().filter((p) => q.attacksNextTurn(p));
    if (!atk.length) return 0;
    const plan = this.planBlocks(atk, q, blockers);
    return atk.reduce((n, a) => n + q.fight(a, plan.get(a) ?? [], false).through, 0);
  }

  canBlock(b: Perm, a: Perm): boolean {
    if (b.card.m.cantBlock || a.unblockable) return false;
    const ac = this.ctl(a);
    for (const q of ac.bf) {
      const t = q.card.m.evasion;
      if (t && (a.card.m.subtypes.includes(t) || a.card.m.subtypes.includes("Shapeshifter")) && !b.card.m.subtypes.includes(t) && !b.card.m.subtypes.includes("Shapeshifter")) return false;
    }
    if (this.kw(a, "Flying") && !this.kw(b, "Flying") && !this.kw(b, "Reach")) return false;
    return !this.kw(a, "Menace");
  }

  /** Permanents of other players that theft could take: "rock" an artifact, "dork" a creature. */
  private theftTargets(what: Opp[], until: "eot" | "permanent"): Perm[] {
    const out: { p: Perm; v: number }[] = [];
    for (const q of this.opps) for (const p of q.bf) {
      if (p.asLand || this.kw(p, "Hexproof") || this.kw(p, "Shroud")) continue;
      const art = p.card.m.types.includes("Artifact") || p.token === "Treasure" || p.token === "Gold";
      const crt = q.isCreature(p);
      if (!((what.includes("rock") && art) || (what.includes("dork") && crt))) continue;
      const mana = p.card.m.mana ? 3 + p.card.m.mana.out.length : 0;
      const v = until === "eot" ? q.powerOf(p) * 2 + mana : mana + q.permValue(p);
      out.push({ p, v: v * this.ownerWeight(q) });
    }
    return out.sort((a, b) => b.v - a.v).map((x) => x.p);
  }

  /** Move a permanent to another player's battlefield (theft, exchange, a borrowed creature going home). */
  private moveTo(p: Perm, to: Player) {
    const from = this.ctl(p);
    from.bf = from.bf.filter((q) => q !== p);
    for (const q of from.bf) if (q.attachedTo === p.uid) q.attachedTo = undefined;
    p.attachedTo = undefined;
    to.bf.push(p);
  }

  private stealAtTable(n: number, what: Opp[], until: "eot" | "permanent", give: boolean, from: string, all = false) {
    for (let i = 0; i < n; i++) {
      const p = this.theftTargets(what, until)[0];
      if (!p) { if (!all || !i) this.say(`  ${from}: nothing to ${until === "eot" ? "borrow" : "steal"}`); return; }
      const victim = this.ctl(p);
      let gave = "";
      if (give) {
        const g = this.giveAway(what, victim);
        if (!g) { this.say(`  ${from}: nothing of ours to exchange`); return; }
        gave = `, giving ${g.name}`;
      }
      this.moveTo(p, this);
      p.sick = true;
      if (until === "eot") { p.borrowed = victim; p.sick = false; p.tapped = false; }
      this.ev(until === "eot" ? "borrow" : "steal");
      this.say(`  ${from}: ${until === "eot" ? "borrows" : "steals"} ${p.card.name} from ${victim.name}${until === "eot" ? " until end of turn" : ""}${gave}`);
      victim.noteHurt(p.card.name, this, until === "eot" ? "borrowed" : "stolen");
      if (this.isCreature(p)) this.creatureEntered(p);
    }
  }

  /** Something the table did to us, for the report. */
  noteHurt(what: string, by: Player, how: string) {
    if (this.seat === 0 && by !== this) this.hurt.push({ turn: this.table.turn, what, by: by.name, how });
  }

  /** Life lost to another player (or to ourselves: by === this). */
  loseLife(n: number, by: Player, how: string) {
    if (n <= 0 || !this.alive) return;
    this.life -= n;
    if (by !== this) {
      this.lastHit = { by: by.name, how };
      this.taken[by.name] = (this.taken[by.name] ?? 0) + n;
      by.dealt[this.name] = (by.dealt[this.name] ?? 0) + n;
      if (how === "combat" || how === "burn") this.table.emit("damaged", by, { victim: this });
    }
  }

  /** A permanent leaves the battlefield: destroyed, exiled, bounced or sacrificed. Its card goes to its owner
   *  (a commander to the command zone); dies and leaves triggers happen for its controller. */
  removePerm(p: Perm, how: "destroy" | "exile" | "bounce" | "damage" | "sacrifice", from: string, by: Player = this, note = true) {
    const c = this.ctl(p);
    if (!c.bf.includes(p)) return;
    c.bf = c.bf.filter((q) => q !== p);
    for (const q of c.bf) if (q.attachedTo === p.uid) q.attachedTo = undefined;
    const died = how === "destroy" || how === "damage" || how === "sacrifice";
    const creature = c.isCreature(p);
    const verb = { destroy: "destroys", damage: "kills", exile: "exiles", bounce: "returns", sacrifice: "sacrifices" }[how];
    if (how !== "sacrifice") this.say(`  ${from} ${verb} ${p.card.name}${c !== this ? ` (${c.name})` : ""}`);
    if (note && p.owner === c) c.noteHurt(p.card.name, by, { destroy: "destroyed", damage: "killed", exile: "exiled", bounce: "bounced", sacrifice: "died" }[how]);
    if (!p.token) {
      const o = p.owner;
      if (c.isCommander(p)) { o.command.push(p.card); this.say(`  ${p.card.name} goes to the command zone`); }
      else if (how === "exile") o.exile.push(p.card);
      else if (how === "bounce") o.hand.push(p.card);
      else { o.graveyard.push(p.card); o.toYard([p.card]); }
    }
    if (p.exiled?.length) {
      for (const x of p.exiled) {
        x.owner.exile = x.owner.exile.filter((k) => k !== x.card);
        this.say(`  ${x.card.name} returns (${p.card.name} left)`);
        x.owner.enter(x.card);
      }
    }
    if (died && !p.token && p.card.m.dies?.length) c.resolve(p.card.m.dies, `${p.card.name} dies`, 0, p);
    if (!p.token && p.card.m.leaves?.length) c.resolve(p.card.m.leaves, `${p.card.name} leaves`, 0, p);
    if (died) {
      c.trigCard = p.token ? undefined : { card: p.card, owner: p.owner };
      this.table.emit("dies", c, { m: p.card.m, perm: p, land: !!p.asLand });
      c.trigCard = undefined;
    }
    void creature;
  }

  private removal(e: Extract<Effect, { k: "removal" }>, from: string, src?: Perm) {
    if (this.table.solo) return;
    const t = this.bestTarget(e);
    if (!t) { this.say(`  ${from}: nothing to hit`); return; }
    const n = e.n == null ? 0 : this.amount(e.n, from);
    if (t.player) {
      this.say(`  ${from}: ${n} damage to ${t.player.name}`);
      t.player.loseLife(n, this, "burn");
      return;
    }
    const p = t.perm!;
    const victim = this.ctl(p);
    const power = victim.powerOf(p);
    if (victim !== this && (e.how === "destroy" || e.how === "damage") && !e.noRegen && victim.tryRegen(p, from)) return;
    if (victim !== this && victim.saveBySac(p, `in response to ${from}`)) return;
    if (e.how === "exile" && src && (src.card.m.holdsExiled || e.until) && !p.token) {
      // Oblivion Ring: removed into the ring, back when it leaves.
      this.removePerm(p, "exile", from);
      // (A commander goes to the command zone instead, and isn't held.)
      if (p.owner.exile.includes(p.card)) (src.exiled ??= []).push({ card: p.card, owner: p.owner });
    } else this.removePerm(p, e.how, from);
    if (e.lifeForPower) victim.gainLife(power, `${victim.name} (${p.card.name}'s power)`);
    if (e.token) {
      const tk = victim.token("creature", e.token.type, e.token.power, e.token.toughness);
      victim.say(`  ${victim.name} gets a ${e.token.power}/${e.token.toughness} ${e.token.type} token`);
      victim.creatureEntered(tk);
    }
  }

  private wipe(e: Extract<Effect, { k: "wipe" }>, from: string) {
    if (this.table.solo) return;
    let x: number | undefined;
    if (e.how === "shrink") {
      x = this.shrinkX(e);
      this.loseLife(x, this, "life paid");
      this.say(`  ${from}: X = ${x} (pays ${x} life)`);
    }
    const hit = this.table.players.filter((q) => q.alive).flatMap((q) => q.bf.filter((p) => this.wipeHits(p, e, x)));
    this.say(`  ${from}: ${hit.length} creature${hit.length === 1 ? "" : "s"} ${e.how === "bounce" ? "returned" : "die"}`);
    for (const p of hit) {
      if ((e.how === "destroy" || e.how === "damage") && !e.noRegen && this.ctl(p).tryRegen(p, from)) continue;
      if (e.how !== "bounce" && this.ctl(p).saveBySac(p, `in response to ${from}`)) continue;
      if (this.ctl(p).seat === 0 && p.owner.seat === 0 && this.seat !== 0) this.table.players[0].noteHurt(p.card.name, this, "wiped");
      this.removePerm(p, e.how === "bounce" ? "bounce" : "sacrifice", from, this, false);
    }
  }

  /** Mana to keep up through the other turns: a fog when the attacks coming could hurt, else (a control seat) a counterspell. */
  private reserveCost(): Cost | null {
    const fogs = this.hand.filter((c) => c.m.spell.some((e) => e.k === "fog")).map((c) => this.costOf(c)).sort((a, b) => costValue(a) - costValue(b));
    if (fogs.length) {
      const blockers = this.creatures().filter((p) => !p.card.m.cantBlock);
      const danger = this.opps.reduce((n, q) => n + this.incoming(q, blockers), 0);
      if (danger >= this.fogAt()) return fogs[0];
    }
    return this.policy.holdCounter ? this.counterReserve() : null;
  }
  /** How much combat damage is worth a fog. */
  private fogAt(): number { return Math.min(8, Math.max(3, this.life * 0.35)); }

  /** The cheapest counterspell in hand, as a cost to keep mana up for. */
  private counterReserve(): Cost | null {
    const cs = this.hand.filter((c) => c.m.spell.some((e) => e.k === "counter")).map((c) => this.costOf(c)).sort((a, b) => costValue(a) - costValue(b));
    return cs[0] ?? null;
  }

  /** What another player's spell is worth stopping, from this seat. */
  private spellThreat(card: GameCard, caster: Player): number {
    const m = card.m;
    let v = m.mv;
    if (Object.prototype.hasOwnProperty.call(caster.commanderTurn, card.name)) v += 4;
    if (m.types.includes("Creature")) v += m.power * 0.5;
    if (m.role === "ramp" || m.role === "draw") v += 1;
    const w = m.spell.find((e) => e.k === "wipe");
    if (w && w.k === "wipe") v += this.creatures().reduce((n, p) => n + this.permValue(p), 0) * 0.5;
    if (m.noPermanents || m.copyPrepared || m.tableTriggers?.length || m.pumps?.length) v += 2;
    return v * this.ownerWeight(caster);
  }

  /** Answer another player's spell with a counterspell from hand, if it's worth it and we can pay. */
  tryCounter(caster: Player, card: GameCard): boolean {
    const m = card.m;
    const fits = (what: string) => what === "any" || (what === "creature" ? m.types.includes("Creature") : !m.types.includes("Creature"));
    const options = this.hand.filter((c) => c.m.spell.some((e) => e.k === "counter" && fits(e.what)))
      .map((c) => ({ c, cost: this.costOf(c), e: c.m.spell.find((e) => e.k === "counter") as Extract<Effect, { k: "counter" }> }))
      .sort((a, b) => costValue(a.cost) - costValue(b.cost));
    if (!options.length) return false;
    if (this.spellThreat(card, caster) < this.policy.counterMin) return false;
    for (const o of options) {
      const p = pay(this.sources(), o.cost, false);
      if (!p) continue;
      // "Unless its controller pays": they pay when they can, so that one isn't worth casting then.
      if (o.e.unless && pay(caster.sources(), { generic: o.e.unless, pips: [], x: 0 })) continue;
      this.spend(p, o.cost);
      this.hand = this.hand.filter((c) => c !== o.c);
      this.graveyard.push(o.c);
      this.say(`  ${o.c.name} counters ${card.name}${caster.seat === 0 ? "" : ` (${caster.name})`}`);
      caster.noteHurt(card.name, this, "countered");
      this.ev("countered");
      this.resolve(o.c.m.spell.filter((e) => e.k !== "counter"), o.c.name);
      return true;
    }
    return false;
  }

  /** Our triggers on what someone at the table did. */
  fireTableTriggers(on: string, actor: Player, data: { m?: Model; perm?: Perm; land?: boolean; victim?: Player }) {
    if (this.emitDepth > 4) return;
    this.emitDepth++;
    for (const p of [...this.bf]) {
      if (p.token && p.token !== "stolen") continue;
      for (const t of p.card.m.tableTriggers ?? []) {
        if (t.on !== on) continue;
        if (t.who === "you" ? actor !== this : t.who === "opponent" ? actor === this : false) continue;
        if (on === "damaged" && data.victim !== this) continue;
        if (on === "attacked" && data.victim !== this) continue;
        const m = data.m;
        if (t.types?.length && m && !t.types.some((x) => (x === "Land" ? !!data.land || !!m.land : m.types.includes(x) || m.subtypes.includes(x)))) continue;
        if (t.other && data.perm === p) continue;
        if (t.nontoken && data.perm?.token) continue;
        if (t.unless) {
          const pm = actor !== this ? pay(actor.sources(), t.unless) : null;
          if (pm) { actor.spend(pm, t.unless); this.say(`  ${actor.name} pays ${costText(t.unless)} for ${p.card.name}`); continue; }
        }
        this.resolve(t.effects, `${p.card.name} (${on === "cast" ? `${actor.name} cast a spell` : on === "dies" ? "a creature died" : on === "draw" ? `${actor.name} drew` : on})`, 0, p);
      }
    }
    this.emitDepth--;
  }

  /** Who "target player loses N life" picks: a player it kills, else by the seat's weights. */
  private drainTarget(n: number): Player[] {
    const opps = this.opps;
    if (!opps.length) return [];
    const kill = opps.find((q) => q.life <= n);
    if (kill) return [kill];
    return [opps.sort((a, b) => (this.policy.threat * this.threat(b) + this.policy.lowLife * (40 - b.life) / 5) - (this.policy.threat * this.threat(a) + this.policy.lowLife * (40 - a.life) / 5))[0]];
  }

  /** A card back from our graveyard (or hand): the best one that fits. */
  private regrow(e: Extract<Effect, { k: "regrow" }>, from: string) {
    const fits = (c: GameCard) => {
      const m = c.m;
      const types = m.land ? ["Land", ...m.types] : m.types;
      const ok = e.types.some((t) => (t === "Permanent" ? !types.includes("Instant") && !types.includes("Sorcery") : types.includes(t) || m.subtypes.includes(t)));
      return ok && (e.maxMv !== "lands" || m.mv <= this.lands().length);
    };
    const pool = [...this.graveyard.filter(fits).map((c) => ({ c, zone: "graveyard" as const })), ...(e.fromHand ? this.hand.filter(fits).map((c) => ({ c, zone: "hand" as const })) : [])];
    if (!pool.length) { this.say(`  ${from}: nothing to return`); return; }
    const score = (c: GameCard) => (c.m.land ? this.landScore(c.m.land) : (this.scores[c.name] ?? 0) * 5 + c.m.mv + (c.m.types.includes("Creature") ? c.m.power : 0));
    const pick = pool.sort((a, b) => score(b.c) - score(a.c))[0];
    if (pick.zone === "graveyard") this.graveyard = this.graveyard.filter((k) => k !== pick.c);
    else this.hand = this.hand.filter((k) => k !== pick.c);
    this.say(`  ${from}: returns ${pick.c.name} from the ${pick.zone} to ${e.dest === "hand" ? "hand" : "the battlefield"}`);
    if (e.dest === "hand") { this.hand.push(pick.c); return; }
    if (pick.c.m.land) { this.putLand(pick.c, pick.c.m.land, false); return; }
    this.enter(pick.c);
    const p = this.bf.find((q) => q.card === pick.c);
    if (p && e.counters) { p.power += e.counters; p.toughness += e.counters; }
  }

  /** Spells we may cast from the graveyard (Zask: Insects). */
  private yardCastable(): GameCard[] {
    const types = this.bf.flatMap((p) => p.card.m.castFromYard ?? []);
    if (!types.length) return [];
    return this.graveyard.filter((c) => !c.m.land && types.some((t) => c.m.subtypes.includes(t) || c.m.subtypes.includes("Shapeshifter")));
  }

  /** Creature cards just put into the graveyard from the library: Colossal Grave-Reaver puts one onto the battlefield. */
  private milledCreatures(cards: GameCard[]) {
    const reaver = this.bf.find((p) => p.card.m.reanimateMilled && !p.token);
    if (!reaver) return;
    const c = cards.filter((k) => k.m.types.includes("Creature") && this.graveyard.includes(k)).sort((a, b) => b.m.mv - a.m.mv)[0];
    if (!c) return;
    this.graveyard = this.graveyard.filter((k) => k !== c);
    this.say(`  ${reaver.card.name}: ${c.name} from the graveyard onto the battlefield`);
    this.enter(c);
  }

  /** Each planeswalker uses one loyalty ability: a minus when it's worth more than the loyalty, else a plus. */
  private useLoyalty(): boolean {
    for (const p of this.bf) {
      const abs = p.card.m.loyaltyAbilities;
      if (!abs?.length || p.usedLoyalty || p.loyalty == null) continue;
      let best: { a: (typeof abs)[number]; score: number } | null = null;
      for (const a of abs) {
        if (p.loyalty + a.cost < (a.cost < 0 ? 0 : 1)) continue;
        const v = this.abilityValue(a.effects, p);
        if (v === -Infinity) continue;
        // A minus has to be worth what it costs (or win the game); keeping the walker alive matters too.
        const score = v >= 100 ? v : v + a.cost * 1.2 - (p.loyalty + a.cost <= 0 ? 4 : 0);
        if (!best || score > best.score) best = { a, score };
      }
      if (!best) continue;
      p.usedLoyalty = true;
      p.loyalty += best.a.cost;
      this.say(`${p.card.name} ${best.a.cost >= 0 ? "+" : ""}${best.a.cost} (loyalty ${p.loyalty}): ${best.a.label.split(". ")[0]}`);
      this.resolve(best.a.effects, p.card.name, 0, p);
      if (p.loyalty <= 0) this.removePerm(p, "sacrifice", p.card.name, this, false);
      return true;
    }
    return false;
  }
  private abilityValue(effects: Effect[], src: Perm): number {
    let v = 0;
    for (const e of effects) {
      switch (e.k) {
        case "token": v += (e.power + e.toughness * 0.5) * (typeof e.n === "number" ? e.n : 1); break;
        case "drain": { const n = this.amount(e.n, src.card.name); v += this.opps.some((q) => q.life <= n) ? 100 : n * (e.target ? 1 : this.opps.length); break; }
        case "removal": { if (this.table.solo) return -Infinity; const t = this.bestTarget(e); if (!t) return -Infinity; v += t.value; break; }
        case "sacrifice": if (!this.creatures().length) return -Infinity; v -= Math.min(...this.creatures().map((q) => this.permValue(q))); break;
        case "regrow": v += 4; break;
        case "mana": v += 1; break;
        case "mill": v += this.bf.some((q) => q.card.m.reanimateMilled || q.card.m.castFromYard) || this.statics().fromGraveyard ? 1 : 0.2; break;
        case "draw": v += 2; break;
        default: v += 0.5;
      }
    }
    return v;
  }

  /** A sacrifice outlet (Nantuko Husk): a creature of ours that's going to die anyway is sacrificed instead,
   *  so the outlet grows and "whenever you sacrifice" happens. True when it was. */
  saveBySac(p: Perm, why: string): boolean {
    if (!this.isCreature(p) || !this.bf.includes(p)) return false;
    const outlet = this.bf.find((q) => q.card.m.sacOutlet && !q.token && q !== p) ?? (p.card.m.sacOutlet ? p : undefined);
    if (!outlet) return false;
    const o = outlet.card.m.sacOutlet!;
    this.say(`  ${outlet.card.name}: sacrifices ${p.card.name} (${why})`);
    this.sacrificePerm(p, outlet.card.name);
    if (outlet !== p && this.bf.includes(outlet)) { outlet.tempPower = (outlet.tempPower ?? 0) + o.power; outlet.tempToughness = (outlet.tempToughness ?? 0) + o.toughness; }
    return true;
  }

  /** Regenerate a creature of ours that would be destroyed, when we can pay (Sedge Sliver's {B}, Clot Sliver's {2}). */
  tryRegen(p: Perm, why: string): boolean {
    if (!this.isCreature(p) || !this.bf.includes(p) || this.permValue(p) < 2) return false;
    const fits = (t?: string) => !t || p.card.m.subtypes.includes(t) || p.card.m.subtypes.includes("Shapeshifter") || (t === "Creature");
    const abs = [...(p.card.m.regen ?? []).filter((r) => !r.affected), ...this.bf.filter((q) => !q.token).flatMap((q) => (q.card.m.regen ?? []).filter((r) => r.affected && fits(r.affected)))]
      .sort((a, b) => costValue(a.cost) - costValue(b.cost));
    for (const r of abs) {
      const pm = pay(this.sources().filter((s) => s.id !== String(p.uid)), r.cost);
      if (!pm) continue;
      this.spend(pm, r.cost);
      p.tapped = true;
      p.damage = 0;
      p.deathtouched = false;
      this.say(`  ${p.card.name} regenerates for ${costText(r.cost)} (${why})`);
      this.ev("regenerate");
      return true;
    }
    return false;
  }

  /** In the main phase, once nothing else can be cast: a tutor ability with the mana left (Sliver Overlord),
   *  keeping a fog or counterspell's mana up. The card found may then be cast. */
  private tutorMain(): boolean {
    for (const p of this.bf) {
      for (const a of p.card.m.activated) {
        if (!a.effects.some((e) => e.k === "tutor") || a.level || !this.canFind(a.effects)) continue;
        if (a.sacSelf && p.card.m.mana) continue;
        if (a.tap && (p.tapped || (this.isCreature(p) && p.sick))) continue;
        const src = this.sources().filter((s) => !(a.tap && s.id === String(p.uid)));
        const pm = pay(src, a.cost);
        if (!pm) continue;
        const reserve = this.table.solo ? null : this.reserveCost();
        if (reserve) {
          const used = new Set(pm.used.map((s) => s.id));
          if (!pay(src.filter((s) => !used.has(s.id)), reserve)) continue;
        }
        this.say(`Activate ${p.card.name} for ${costText(a.cost)}: ${a.label.split(". ")[0].replace(/^.*?: /, "")}`);
        this.spend(pm, a.cost);
        if (a.tap) p.tapped = true;
        if (a.sacSelf) this.sacrificePerm(p, p.card.name);
        this.resolve(a.effects, p.card.name, 0, p);
        return true;
      }
    }
    return false;
  }

  /** What a card would add to our board now: its body, what its lords give the creatures we have, mana,
   *  answers it brings. For choosing what a tutor finds. */
  private boardGain(m: Model): number {
    const mine = this.creatures();
    const of = (t: string) => mine.filter((p) => t === "Creature" || p.card.m.subtypes.includes(t) || p.card.m.subtypes.includes("Shapeshifter")).length
      + (m.types.includes("Creature") && (t === "Creature" || m.subtypes.includes(t) || m.subtypes.includes("Shapeshifter")) ? 1 : 0);
    const KW: Record<string, number> = { Flying: 1.5, "First Strike": 1, "Double Strike": 2, Indestructible: 2, Shroud: 1, Hexproof: 1, Trample: 0.7, Deathtouch: 1, Lifelink: 0.7, Haste: 0.4, Vigilance: 0.4, Menace: 0.8 };
    let v = m.types.includes("Creature") ? m.power * 0.6 + m.toughness * 0.2 + (m.kw ?? []).reduce((n, k) => n + (KW[k] ?? 0.3), 0) : 0;
    for (const pump of m.pumps ?? []) {
      const n = of(pump.affected);
      v += n * (pump.power + (pump.toughness ?? 0) * 0.5 + (pump.perCount ? Math.max(0, n - 1) * 1.5 : 0) + (pump.keywords ?? []).reduce((k, w) => k + (KW[w] ?? 0.3), 0));
    }
    for (const t of m.grantMana ?? []) v += of(t) * (this.turn <= 8 ? 1.5 : 0.5);
    for (const g of m.grantEtb ?? []) for (const e of g.effects) if (e.k === "removal" && !this.table.solo && this.bestTarget(e)) v += 4;
    for (const r of m.regen ?? []) v += (r.affected ? of(r.affected) : 1) * 0.4;
    if (!this.table.solo && interactive(m)) v += Math.max(0, this.interactionScore(m) + this.policy.removalMin);
    v += (m.tableTriggers?.length ?? 0) + (m.activated.length ? 1 : 0);
    return v;
  }

  /** A fog from hand when an attack would hurt: lethal, or a big share of our life. */
  tryFog(atk: Player, attackers: Perm[], blocks: Map<Perm, Perm[]>): boolean {
    const fogs = this.hand.filter((c) => c.m.spell.some((e) => e.k === "fog"));
    if (!fogs.length) return false;
    const through = attackers.reduce((n, a) => n + atk.fight(a, blocks.get(a) ?? [], false).through, 0);
    const cmd = attackers.some((a) => atk.isCommander(a) && !(blocks.get(a)?.length) && (this.commanderDamage.get(`${atk.seat}:${a.card.name}`) ?? 0) + atk.fight(a, [], false).through >= 21);
    if (!(through >= this.life || cmd || through >= this.fogAt())) return false;
    for (const c of fogs) {
      const cost = this.costOf(c);
      const pm = pay(this.sources(), cost, false);
      if (!pm) continue;
      this.spend(pm, cost);
      this.hand = this.hand.filter((k) => k !== c);
      this.say(`  ${c.name} (fog) against ${through} damage from ${atk.name}`);
      this.table.emit("cast", this, { m: c.m });
      if (!c.m.uncounterable && this.table.counter(this, c)) { this.graveyard.push(c); return false; }
      // Buyback: sacrifice a land and keep the card (Constant Mists), while there are lands to spare.
      if (c.m.buybackSacLand && this.lands().length >= 5) {
        const l = this.lands().sort((a, b) => Number(b.tapped) - Number(a.tapped) || this.landScore(a.asLand!) - this.landScore(b.asLand!))[0];
        this.say(`  Buyback: sacrifice ${l.card.name}, ${c.name} back to hand`);
        this.sacrificePerm(l, c.name);
        this.hand.push(c);
      } else this.graveyard.push(c);
      this.ev("fog");
      return true;
    }
    return false;
  }

  /** An exchange needs something of ours to give. */
  private canGive(c: GameCard): boolean {
    const ex = [...c.m.spell, ...c.m.etb].find((e) => e.k === "steal" && e.give);
    if (!ex || ex.k !== "steal") return true;
    const offer = (p: Perm) => !p.asLand && !this.commanderTurn.hasOwnProperty(p.card.name);
    return this.bf.some((p) => offer(p) && ((ex.what.includes("rock") && (p.token === "Treasure" || p.token === "Gold" || p.token === "Lander" || (p.card.m.types.includes("Artifact") && !p.card.m.mana && !p.token))) || (ex.what.includes("dork") && this.isCreature(p) && p.token !== "stolen")));
  }

  // ---------- effects ----------
  private resolve(effects: Effect[], from: string, x = 0, src?: Perm) {
    for (const e of effects) {
      switch (e.k) {
        case "gainLife": this.gainLife(this.amount(e.n, from), from); break;
        case "explore": this.explore(src ?? this.bf.find((p) => p.card.name === from.replace(/ \(.*\)$/, "")), from); break;
        case "prepare": {
          if (e.who === "all") { const n = this.unprepared().filter((p) => this.setPrepared(p, `prepared by ${from}`)).length; if (!n) this.say(`  ${from}: nothing to prepare`); }
          else if (e.who === "one") { const t = this.unprepared()[0]; if (t) this.setPrepared(t, `prepared by ${from}`); }
          else { const me = src ?? this.bf.find((p) => p.card.name === from.replace(/ \(.*\)$/, "")); if (me) this.setPrepared(me, "becomes prepared"); }
          break;
        }
        case "flicker": this.flicker(e.n, e.delayed, from); break;
        case "rock": {
          const n = this.amount(e.n, from);
          for (let i = 0; i < n; i++) {
            const m: Model = { ...blankModel(e.name, { cost: 0, out: e.out }), types: ["Artifact"] };
            this.bf.push({ uid: ++this.uid + 100000, card: { uid: this.uid, name: e.name, m }, owner: this, tapped: false, sick: true, token: "rock", power: 0, toughness: 0 });
          }
          this.say(`  ${from}: ${n} ${e.name} token${n > 1 ? "s" : ""}`);
          break;
        }
        case "wipeAt20": {
          if (!src || this.powerOf(src) !== 20) break;
          if (!this.table.solo) {
            const all = this.table.players.filter((q) => q.alive).flatMap((q) => q.bf.filter((p) => p !== src && q.isCreature(p) && !q.kw(p, "Indestructible")));
            this.say(`  ${from}: power is exactly 20, so all other creatures are destroyed (${all.length})`);
            for (const p of all) this.removePerm(p, "sacrifice", from, this, false);
            break;
          }
          const others = this.bf.filter((p) => p !== src && this.isCreature(p));
          this.bf = this.bf.filter((p) => !others.includes(p));
          for (const p of others) if (!p.token) this.graveyard.push(p.card);
          this.say(`  ${from}: power is exactly 20, so all other creatures are destroyed (${others.length})`);
          break;
        }
        case "removal": this.removal(e, from, src); break;
        case "counters": {
          const n = this.amount(e.n, from);
          const ps = e.who === "all" ? this.creatures() : src && this.bf.includes(src) ? [src] : [];
          for (const p of ps) {
            if (e.loyalty) p.loyalty = (p.loyalty ?? 0) + n;
            else { p.power += n; p.toughness += n; }
          }
          if (ps.length) this.say(`  ${from}: ${e.loyalty ? `${n} loyalty` : `+${n}/+${n}`} on ${e.who === "all" ? `each creature (${ps.length})` : ps[0].card.name}`);
          break;
        }
        case "pump": {
          const p = e.who === "self" ? (src && this.bf.includes(src) ? src : undefined)
            : this.creatures().filter((q) => !q.tapped && (!q.sick || this.has(q, "Haste")) && q.card.m.canAttack).sort((a, b) => this.powerOf(b) - this.powerOf(a))[0];
          if (!p) break;
          const n = e.n === "double" ? this.powerOf(p) : e.n;
          p.tempPower = (p.tempPower ?? 0) + n;
          if (e.toughness) p.tempToughness = (p.tempToughness ?? 0) + e.toughness;
          this.say(`  ${from}: ${p.card.name} gets +${n}/+${e.toughness ?? 0} (now ${this.powerOf(p)} power)`);
          break;
        }
        case "regrow": this.regrow(e, from); break;
        case "if": {
          const have = this.count(e.count, from);
          const m = /^(GE|LE|EQ|GT|LT)(\d+)$/.exec(e.cmp);
          const n = Number(m?.[2] ?? 1);
          const ok = { GE: have >= n, LE: have <= n, EQ: have === n, GT: have > n, LT: have < n }[(m?.[1] ?? "GE") as "GE"];
          if (ok) this.resolve(e.then, from, x, src);
          break;
        }
        case "tuck": {
          const c = this.trigCard;
          if (c && c.owner.graveyard.includes(c.card)) {
            c.owner.graveyard = c.owner.graveyard.filter((k) => k !== c.card);
            c.owner.library.push(c.card);
            this.say(`  ${from}: ${c.card.name} goes to the bottom of the library`);
          }
          break;
        }
        case "sacrifice": {
          const p = this.bf.filter((q) => (e.what === "Creature" ? this.isCreature(q) : q.card.m.types.includes(e.what)) && !this.isCommander(q))
            .sort((a, b) => this.permValue(a) - this.permValue(b))[0];
          if (p) this.sacrificePerm(p, from);
          break;
        }
        case "discover": this.cascade({ uid: -1, name: from, m: { ...blankModel(from, null), mv: e.n + 1 } }, false, e.n); break;
        case "extraTurn": this.table.extraTurns.set(this, (this.table.extraTurns.get(this) ?? 0) + 1); this.say(`  ${from}: an extra turn after this one`); break;
        case "fog": this.table.fogged = true; this.say(`  ${from}: combat damage is prevented this turn`); break;
        case "wipe": this.wipe(e, from); break;
        case "counter": break; // only as an answer (tryCounter)
        case "drain":
        case "faceDamage": {
          if (this.table.solo) break;
          const n = this.amount(e.n, from);
          const who = e.k === "faceDamage" && e.who === "defender" ? (this.combatTarget ? [this.combatTarget] : []) : e.k === "drain" && e.target ? this.drainTarget(n) : this.opps;
          if (!who.length || !n) break;
          for (const q of who) q.loseLife(n, this, e.k === "drain" ? "drain" : "burn");
          this.say(`  ${from}: ${who.length > 1 ? "each opponent loses" : `${who[0].name} loses`} ${n} life`);
          break;
        }
        case "steal": this.steal(e.all && !this.table.solo ? 99 : e.n, e.what, e.until, !!e.give, from, !!e.all); break;
        case "copyOpp": this.copyOpp(e.n, e.what, from); break;
        case "fetch": this.fetch(e.n, e.filter, e.dest, e.tapped, from); break;
        case "tutor": this.tutor(e.filter, e.dest, x, from); break;
        case "draw": this.draw(this.amount(e.n, from), `  ${from} draws`); break;
        case "treasure": this.treasure(this.amount(e.n, from), !!e.tapped, from); break;
        case "lander": for (let i = 0; i < e.n; i++) this.token("Lander"); this.say(`  ${from}: Lander token`); break;
        case "gold": { const n = this.amount(e.n, from); for (let i = 0; i < n; i++) this.token("Gold"); this.say(`  ${from}: Gold token`); break; }
        case "mana": { const n = this.amount(e.n, from); for (let i = 0; i < n; i++) this.pool.push({ slot: ANY, label: from }); this.say(`  ${from}: adds ${n} mana of any color`); break; }
        case "token": {
          const n = this.amount(e.n, from);
          if (!n) break;
          for (let i = 0; i < n; i++) {
            const t = this.token("creature", e.type, e.power, e.toughness, e.kw);
            t.tapped = !!e.tapped;
            this.ev("tokens");
            if (e.attacking && this.combatAttackers) this.combatAttackers.push(t);
            this.creatureEntered(t);
          }
          this.say(`  ${from}: ${n} ${e.power}/${e.toughness} ${e.type} token${n > 1 ? "s" : ""}`);
          break;
        }
        case "landFromHand": {
          const l = this.hand.filter((c) => c.m.land).sort((a, b) => this.landScore(b.m.land!) - this.landScore(a.m.land!))[0];
          if (l) {
            this.hand = this.hand.filter((c) => c !== l);
            this.say(`  ${from}: puts ${l.name} onto the battlefield`);
            this.putLand(l, l.m.land!, false);
          }
          break;
        }
        case "bounceLand": {
          const own = this.lands().filter((p) => p.card.name !== from || this.lands().length === 1);
          const back = own.sort((a, b) => Number(b.tapped) - Number(a.tapped) || this.landScore(a.asLand!) - this.landScore(b.asLand!))[0];
          if (back) {
            this.bf = this.bf.filter((p) => p !== back);
            this.hand.push(back.card);
            this.say(`  ${from}: returns ${back.card.name} to hand`);
          }
          break;
        }
        case "surveil": {
          // With a way to play lands from the graveyard, lands go there (they're still playable); the rest stay on top.
          const top = this.library.slice(0, e.n);
          const binned = this.statics().fromGraveyard ? top.filter((c) => c.m.land) : [];
          if (!binned.length) { this.say(`  ${from}: surveil ${e.n}, keeps ${top.map((c) => c.name).join(", ") || "nothing"} on top`); break; }
          this.library = this.library.filter((c) => !binned.includes(c));
          this.graveyard.push(...binned);
          this.say(`  ${from}: surveil ${e.n}, puts ${binned.map((c) => c.name).join(", ")} into the graveyard`);
          this.toYard(binned);
          break;
        }
        case "mill": {
          const milled = this.library.splice(0, e.n);
          this.graveyard.push(...milled);
          if (milled.length) this.say(`  ${from}: mills ${milled.map((c) => c.name).join(", ")}`);
          this.toYard(milled);
          this.milledCreatures(milled);
          break;
        }
        case "putBack": {
          const back: string[] = [];
          for (let i = 0; i < e.n; i++) {
            const w = this.worstInHand();
            if (!w) break;
            this.hand = this.hand.filter((c) => c !== w);
            this.library.unshift(w);
            back.push(w.name);
          }
          if (back.length) this.say(`  ${from}: puts ${back.join(", ")} back on top`);
          break;
        }
        case "landsFromGraveyard": {
          const ls = this.graveyard.filter((c) => c.m.land);
          this.graveyard = this.graveyard.filter((c) => !c.m.land);
          if (ls.length) this.say(`  ${from}: returns ${ls.map((c) => c.name).join(", ")} to the battlefield${e.tapped ? " tapped" : ""}`);
          for (const c of ls) this.putLand(c, c.m.land!, e.tapped);
          break;
        }
        case "sacLand": {
          const l = this.lands().sort((a, b) => Number(b.tapped) - Number(a.tapped) || this.landScore(a.asLand!) - this.landScore(b.asLand!))[0];
          if (l) {
            this.say(`  Sacrifice ${l.card.name}`);
            this.sacrificePerm(l, from);
          }
          break;
        }
        case "discard": {
          const worst = this.worstInHand();
          if (worst) {
            this.hand = this.hand.filter((c) => c !== worst);
            this.graveyard.push(worst);
            this.say(`  Discard ${worst.name}`);
            this.toYard([worst]);
          }
          break;
        }
      }
    }
  }

  private token(kind: "Treasure" | "Gold" | "Lander" | "creature", type = "", power = 0, toughness = 0, kw?: string[]): Perm {
    const m = kind === "Treasure" ? TREASURE : kind === "Gold" ? GOLD : kind === "Lander" ? LANDER : { ...blankModel(`${type} token`, null), types: ["Creature"], subtypes: [type], power, toughness, ...(kw?.length ? { kw } : {}) };
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, owner: this, tapped: false, sick: true, token: kind, power, toughness };
    this.bf.push(p);
    return p;
  }

  private treasure(n: number, tapped: boolean, from: string) {
    const total = n + this.statics().extraTreasure;
    for (let i = 0; i < total; i++) this.token("Treasure").tapped = tapped;
    this.say(`  ${from}: ${total} Treasure${total > 1 ? "s" : ""}${tapped ? " (tapped)" : ""}`);
  }

  private matchesLand(c: GameCard, f: LandFilter): LandModel | null {
    const l = c.m.land;
    if (!l) return null;
    if (f.basic && !l.basic) return null;
    if (f.types.length && !f.types.some((t) => l.types.includes(t))) return null;
    return l;
  }

  /** How much a land would help: colours the hand wants that we can't make yet count most. */
  private landScore(l: LandModel): number {
    // A colour we have no source of matters most; each source we already have counts for less.
    const src = this.everythingUntapped();
    const need = this.handNeeds();
    let s = 0;
    for (const c of new Set(l.colors)) {
      if (!this.colorsWanted.includes(c)) continue;
      const k = src.filter((x) => x.ability.out.some((slot) => slot.includes(c)) && !x.floating && x.label !== "Treasure" && x.label !== "Gold").length;
      const n = need.get(c) ?? 0;
      s += (k === 0 ? 6 + 2 * n : (n * 2) / (1 + k)) + 0.5;
    }
    if (l.fetch) s += 1;
    return s;
  }

  private fetch(n: number, f: LandFilter, dest: "battlefield" | "hand" | "split", tapped: boolean, from: string) {
    const got: string[] = [];
    for (let i = 0; i < n; i++) {
      const opts = this.library.filter((c) => this.matchesLand(c, f));
      if (!opts.length) break;
      const pick = opts.sort((a, b) => this.landScore(b.m.land!) - this.landScore(a.m.land!))[0];
      this.library = this.library.filter((c) => c !== pick);
      const toHand = dest === "hand" || (dest === "split" && i === 1);
      if (toHand) {
        this.hand.push(pick);
        got.push(`${pick.name} to hand`);
      } else {
        got.push(`${pick.name}${tapped ? " (tapped)" : ""}`);
        this.putLand(pick, pick.m.land!, tapped, true);
      }
    }
    this.shuffle();
    this.say(`  ${from} fetches ${got.join(", ") || "nothing (none left)"}`);
  }

  /** A tutor that would find something (Sliver Overlord with Slivers left in the library). */
  private canFind(effects: Effect[]): boolean {
    return effects.every((e) => e.k !== "tutor" || this.library.some((c) => this.tutorFits(c, e.filter, 99)));
  }
  private tutorFits(c: GameCard, f: CardFilter, x: number): boolean {
    const m = c.m;
    if (m.types.includes("Land")) return false;
    if (f.types.length && !f.types.some((t) => m.types.includes(t))) return false;
    if (f.subtype && !m.subtypes.includes(f.subtype) && !m.subtypes.includes("Shapeshifter")) return false;
    if (f.color && !m.colors.includes(f.color)) return false;
    const max = f.maxMv === "X" ? x : f.maxMv;
    return !(max != null && m.mv > max);
  }

  private tutor(f: CardFilter, dest: "hand" | "battlefield", x: number, from: string) {
    const ok = (c: GameCard) => {
      const m = c.m;
      if (m.types.includes("Land")) return false;
      if (f.types.length && !f.types.some((t) => m.types.includes(t))) return false;
      if (f.subtype && !m.subtypes.includes(f.subtype) && !m.subtypes.includes("Shapeshifter")) return false;
      if (f.color && !m.colors.includes(f.color)) return false;
      const max = f.maxMv === "X" ? x : f.maxMv;
      if (max != null && m.mv > max) return false;
      return true;
    };
    const opts = this.library.filter(ok);
    if (!opts.length) { this.say(`  ${from} finds nothing`); return; }
    const next = potential(this.everythingUntapped()) + 1;
    const rank = (c: GameCard) => {
      const now = dest === "battlefield" || !!pay(this.sources(), this.costOf(c), c.m.types.includes("Creature"));
      const soon = now || c.m.mv <= next;
      return (this.scores[c.name] ?? 0) + this.boardGain(c.m) + (c.m.role === "ramp" && this.turn <= 6 ? 4 : 0) + (now ? 5 : soon ? 2 : -3) + c.m.mv * 0.3;
    };
    const pick = opts.sort((a, b) => rank(b) - rank(a))[0];
    this.library = this.library.filter((c) => c !== pick);
    this.shuffle();
    this.say(`  ${from} finds ${pick.name}${dest === "battlefield" ? " (onto the battlefield)" : ""}`);
    if (dest === "hand") this.hand.push(pick);
    else this.enter(pick);
  }

  // ---------- lands ----------
  private landOptions(): { card: GameCard; land: LandModel; from: "hand" | "graveyard" | "top"; mdfc: boolean }[] {
    const s = this.statics();
    const out: { card: GameCard; land: LandModel; from: "hand" | "graveyard" | "top"; mdfc: boolean }[] = [];
    for (const c of this.hand) {
      if (c.m.land) out.push({ card: c, land: c.m.land, from: "hand", mdfc: false });
      else if (c.m.backLand) out.push({ card: c, land: c.m.backLand, from: "hand", mdfc: true });
    }
    const yardTypes = this.bf.flatMap((p) => p.card.m.yardLandTypes ?? []);
    for (const c of this.graveyard) if (c.m.land && (s.fromGraveyard || c.m.land.types.some((t) => yardTypes.includes(t)))) out.push({ card: c, land: c.m.land, from: "graveyard", mdfc: false });
    if (s.fromTop && this.library[0]?.m.land) out.push({ card: this.library[0], land: this.library[0].m.land, from: "top", mdfc: false });
    return out;
  }

  private entersTapped(l: LandModel): "no" | "yes" | "pay" {
    if (this.statics().untapped) return "no";
    const t = l.tapped;
    switch (t.k) {
      case "no": return "no";
      case "yes": return "yes";
      case "payLife": return "pay";
      case "unlessType": return this.lands().some((p) => this.landTypes(p).some((x) => t.types.includes(x))) ? "no" : "yes";
      case "unlessLands": return this.lands().length >= t.n ? "no" : "yes";
      case "unlessFewLands": return this.lands().length <= t.n ? "no" : "yes";
    }
  }

  /** Mana spent this turn if we cast greedily from what's castable (a cheap estimate for comparing land drops). */
  private spendEstimate(extra: Source | null): number {
    let src = [...this.sources(), ...(extra ? [extra] : [])];
    const cards = [...this.hand.map((c) => ({ c, cmd: false })), ...this.command.map((c) => ({ c, cmd: true }))]
      .filter(({ c }) => !c.m.hold && !c.m.types.includes("Land") && !c.m.cost.x)
      .sort((a, b) => this.value(b.c, b.cmd) - this.value(a.c, a.cmd));
    let spent = 0;
    for (const { c, cmd } of cards) {
      const cost = this.costOf(c, cmd);
      const p = pay(src, cost, c.m.types.includes("Creature"));
      if (!p) continue;
      const used = new Set(p.used.map((s) => s.id));
      src = [...src.filter((s) => !used.has(s.id)), ...p.leftover.map((slot, k) => ({ id: `e${spent}:${k}`, label: "left", ability: { cost: 0, out: [slot] }, keep: -1, floating: true }))];
      spent += this.value(c, cmd);
    }
    return spent;
  }

  private landSource(l: LandModel, chosen?: Color[]): Source | null {
    if (!l.ability) return null;
    return { id: "new", label: "new land", ability: chosen ? { ...l.ability, out: [chosen] } : l.ability, keep: 0 };
  }

  private pathwayFace(l: LandModel): Color[] | undefined {
    if (!l.choose) return undefined;
    const have = colorsOf(this.sources());
    const need = this.handNeeds();
    return [...l.choose].sort((a, b) => {
      const s = (f: Color[]) => f.reduce((n, c) => n + (need.get(c) ?? 0) * (have.has(c) ? 1 : 3) + (this.colorsWanted.includes(c) ? 1 : 0), 0);
      return s(b) - s(a);
    })[0];
  }

  private playLand(): boolean {
    const opts = this.landOptions();
    if (!opts.length) return false;
    const base = this.spendEstimate(null);
    const scored = opts.flatMap((o) => {
      const face = this.pathwayFace(o.land);
      const t = this.entersTapped(o.land);
      // A fetch land counts as the land it finds (untapped only if the fetched land comes in untapped).
      const f = o.land.fetch && !o.land.fetch.cost.generic && !o.land.fetch.cost.pips.length ? o.land.fetch : null;
      const found = f ? this.library.filter((c) => this.matchesLand(c, f.filter)).sort((a, b) => this.landScore(b.m.land!) - this.landScore(a.m.land!))[0] : null;
      const src = f ? (found && !f.tapped ? this.landSource(found.m.land!) : null) : this.landSource(o.land, face);
      const variants: { untapped: boolean; life: number }[] = t === "pay" && (this.table.solo || this.life > (o.land.tapped as { life: number }).life + 2) ? [{ untapped: true, life: (o.land.tapped as { life: number }).life }, { untapped: false, life: 0 }] : [{ untapped: t === "no" && !(f && f.tapped), life: 0 }];
      return variants.map((v) => {
        const gain = (v.untapped && src ? this.spendEstimate(src) : base) - base;
        return { ...o, ...v, face, gain, score: gain * 10 + this.landScore(o.land) - v.life * 0.5 + (v.untapped ? 0 : 1.5) + (o.from !== "hand" ? 3 : 0) - (o.mdfc ? 6 : 0) };
      });
    });
    // An MDFC only goes down as a land when there's nothing else, or its spell side is stuck.
    const plain = scored.filter((s) => !s.mdfc);
    const pool = plain.length ? plain : scored;
    const best = pool.sort((a, b) => b.score - a.score)[0];
    const others = [...new Set(pool.filter((s) => s.card !== best.card).map((s) => s.card.name))];
    if (best.from === "hand") this.hand = this.hand.filter((c) => c !== best.card);
    if (best.from === "graveyard") this.graveyard = this.graveyard.filter((c) => c !== best.card);
    if (best.from === "top") this.library.shift();
    this.landsPlayed++;
    const notes = [
      best.from !== "hand" ? `from ${best.from === "top" ? "the top of the library" : "the graveyard"}` : "",
      best.mdfc ? "land face" : "",
      best.life ? `paid ${best.life} life` : best.untapped || best.land.fetch ? "" : "tapped",
      best.face ? `as ${best.face.join("")}` : "",
    ].filter(Boolean);
    this.say(`Land: ${best.card.name}${notes.length ? ` (${notes.join(", ")})` : ""}${others.length ? `; other choices: ${others.join(", ")}` : ""}`);
    this.life -= best.life;
    this.putLand(best.card, best.land, !best.untapped, false, best.face);
    return true;
  }

  private putLand(card: GameCard, land: LandModel, tapped: boolean, fetched = false, face?: Color[]) {
    const p: Perm = { uid: card.uid, card, owner: this, tapped, sick: false, power: 0, toughness: 0, asLand: land, chosen: face ?? this.pathwayFace(land) };
    if (fetched) p.tapped = tapped;
    this.bf.push(p);
    this.ev("lands");
    if (card.m.land === land && card.m.etb.length) this.resolve(card.m.etb, card.name, 0, p);
    this.landfall(p);
    if (!this.table.solo) this.table.emit("enters", this, { m: card.m, perm: p, land: true });
    if (land.bounce) this.resolve([{ k: "bounceLand" }], card.name);
    // Fetch lands: crack now (thins the deck, triggers landfall again).
    const f = land.fetch;
    // (At a table, not with the life it would cost us the game.)
    if (f && (f.onEnter || (!f.cost.generic && !f.cost.pips.length)) && (this.table.solo || this.life > f.life + 2)) this.crack(p);
  }

  /** Cards just put into our graveyard: land cards among them trigger The Gitrog Monster. */
  private toYard(cards: GameCard[]) {
    if (!cards.some((c) => c.m.land)) return;
    for (const p of [...this.bf]) if (p.card.m.landToYard?.length && !p.token) this.resolve(p.card.m.landToYard, `${p.card.name} (land to graveyard)`);
  }

  private crack(p: Perm) {
    const f = p.asLand!.fetch!;
    this.life -= f.life;
    this.say(`  Crack ${p.card.name}${f.life ? ` (pay ${f.life} life)` : ""}`);
    this.sacrificePerm(p, p.card.name);
    this.fetch(f.n, f.filter, "battlefield", f.tapped, p.card.name);
  }

  /** Sacrifice one of our permanents: it dies (to its owner's graveyard), and "whenever a player sacrifices" happens. */
  sacrificePerm(p: Perm, from: string) {
    const m = p.card.m;
    const land = !!p.asLand;
    this.removePerm(p, "sacrifice", from, this, false);
    this.table.emit("sacrificed", this, { m, perm: p, land });
  }

  private landfall(p: Perm) {
    // Ancient Greenwarden: each one makes our land triggers happen once more.
    const times = 1 + this.bf.filter((q) => q.card.m.landTriggersTwice && !q.token).length;
    const types = this.landTypes(p);
    for (let i = 0; i < times; i++) {
      for (const q of [...this.bf]) {
        if (q.token && q.token !== "stolen") continue;
        if (q.card.m.landfall.length) { this.ev("landfall"); this.resolve(q.card.m.landfall, `${q.card.name} (landfall)`, 0, q); }
        for (const t of q.card.m.landfallIf ?? []) if (t.types.some((x) => types.includes(x))) { this.ev("landfall"); this.resolve(t.effects, `${q.card.name} (${t.types.join("/")})`, 0, q); }
      }
    }
    // Bloodghast: back from the graveyard.
    for (const c of this.graveyard.filter((k) => k.m.graveyardLandfall)) {
      this.graveyard = this.graveyard.filter((k) => k !== c);
      this.say(`  ${c.name} returns from the graveyard (landfall)`);
      this.enter(c);
    }
  }

  // ---------- abilities with spare mana ----------
  private activate(eot: boolean, prepareOnly = false): boolean {
    for (const p of [...this.bf]) {
      // Fetch lands with a mana cost (Panorama, Blighted Woodland).
      const f = p.asLand?.fetch;
      if (f && !prepareOnly && !f.onEnter && (f.cost.generic || f.cost.pips.length) && !p.tapped) {
        const others = this.sources().filter((s) => s.id !== String(p.uid));
        const pm = pay(others, f.cost);
        if (pm && this.library.some((c) => this.matchesLand(c, f.filter))) {
          this.say(`Activate ${p.card.name} for ${costText(f.cost)}`);
          this.spend(pm, f.cost);
          this.crack(p);
          return true;
        }
      }
      if (p.asLand && !p.card.m.activated.some((a) => a.effects.some((e) => e.k === "prepare"))) continue;
      for (const a of p.card.m.activated) {
        // Prepare: worth it for one creature (a land, Tomekeeper) or two or more (Codie, Ravenous Codex's WUBRG).
        const prep = a.effects.find((e) => e.k === "prepare");
        if (prepareOnly && !prep) continue;
        if (prep && (eot || this.unprepared().length < (prep.k === "prepare" && prep.who === "all" ? 2 : 1))) continue;
        if (a.level) {
          if ((p.level ?? 1) >= a.level || eot) continue;
          const pm = pay(this.sources(), a.cost);
          if (!pm) continue;
          this.say(`Level up ${p.card.name} to ${a.level} for ${costText(a.cost)}`);
          this.spend(pm, a.cost);
          p.level = a.level;
          return true;
        }
        if (a.tap && (p.tapped || (this.isCreature(p) && p.sick))) continue;
        if (a.sacCreature && !this.bf.some((q) => q.token === "creature")) continue;
        const draws = a.effects.some((e) => e.k === "draw");
        const fetchesLand = a.effects.some((e) => e.k === "fetch");
        if (draws && a.sacSelf && p.card.m.mana) continue; // Mind Stone: keep the rock
        if (!eot && a.sacSelf && this.isCreature(p)) continue; // creatures sacrifice themselves at end of turn
        if (fetchesLand && !this.library.some((c) => c.m.land)) continue;
        const fills = a.effects.every((e) => e.k === "mill" || e.k === "surveil");
        if (fills && (!eot || !this.statics().fromGraveyard)) continue;
        const tutors = a.effects.some((e) => e.k === "tutor");
        if (tutors && !this.canFind(a.effects)) continue;
        if (tutors && !eot) continue; // tutor with what's left at end of turn
        const pm = pay(this.sources().filter((s) => !(a.tap && s.id === String(p.uid))), a.cost);
        if (!pm) continue;
        const what = a.label.includes(": ") ? a.label.split(": ").slice(1).join(": ") : a.label;
        this.say(`Activate ${p.card.name}${costValue(a.cost) ? ` for ${costText(a.cost)}` : ""}: ${what}`);
        this.spend(pm, a.cost);
        if (a.tap) p.tapped = true;
        if (a.sacSelf) this.sacrificePerm(p, p.card.name);
        if (a.sacCreature) {
          const t = this.bf.find((q) => q.token === "creature")!;
          this.say(`  Sacrifice ${t.card.name}`);
          this.sacrificePerm(t, p.card.name);
        }
        this.resolve(a.effects, p.card.name);
        return true;
      }
    }
    return false;
  }

  // ---------- phases ----------
  private main(label: string) {
    let guard = 0;
    while (guard++ < 60) {
      if (this.landsPlayed < 1 + this.statics().extraLands && this.playLand()) continue;
      if (label === "main 1" && this.activate(false, true)) continue;
      if (label === "main 1" && this.useLoyalty()) continue;
      const s = this.chooseSpell("main");
      if (s) {
        this.cast(s.card, s.fromCommand, s.cost, s.x, s.others);
        this.table.sweep("spell");
        if (!this.alive || this.table.over) break;
        continue;
      }
      if (this.tutorMain()) continue;
      if (label === "main 1" && this.equip()) continue;
      if (label === "main 2" && this.activate(false)) continue;
      break;
    }
    this.pool = [];
  }

  /** One attacker against its blockers: who dies and how much gets through to the player. With `apply`,
   *  damage is marked, life lost and lifelink gained; otherwise it's a forecast for planning. */
  private fight(a: Perm, blockers: Perm[], apply: boolean): { aDies: boolean; bDie: Perm[]; through: number } {
    const atk = this.ctl(a);
    const marks = new Map<Perm, number>([[a, a.damage ?? 0], ...blockers.map((b) => [b, b.damage ?? 0] as [Perm, number])]);
    const touched = new Set<Perm>();
    const dead = new Set<Perm>();
    const tough = (p: Perm) => this.toughnessOf(p);
    const isDead = (p: Perm) => !this.kw(p, "Indestructible") && (marks.get(p)! >= tough(p) || touched.has(p));
    const gains = new Map<Perm, number>();
    const prevented = new Map<Perm, number>();
    const mult = (p: Perm) => (this.ctl(p).bf.some((q) => q.attachedTo === p.uid && q.card.m.doubleDamage) ? 2 : 1);
    const shielded = (p: Perm) => this.ctl(p).bf.some((q) => q !== p && q.card.m.preventOthers && !q.token);
    const hit = (p: Perm, d: number, dt: boolean) => {
      if (d <= 0) return;
      if (shielded(p)) { prevented.set(p, (prevented.get(p) ?? 0) + d); return; }
      marks.set(p, marks.get(p)! + d);
      if (dt) touched.add(p);
    };
    let through = 0;
    const strikes = (p: Perm, step: 1 | 2) => (step === 1 ? this.kw(p, "First Strike") || this.has(p, "Double Strike") : !this.kw(p, "First Strike") || this.has(p, "Double Strike"));
    for (const step of [1, 2] as const) {
      if (!dead.has(a) && strikes(a, step)) {
        let left = this.powerOf(a) * mult(a);
        const dt = this.kw(a, "Deathtouch");
        const alive = blockers.filter((b) => !dead.has(b));
        let dealt = 0;
        if (!blockers.length) { through += left; dealt += left; left = 0; }
        for (const b of alive) {
          if (left <= 0) break;
          const need = shielded(b) ? left : dt ? 1 : Math.max(0, tough(b) - marks.get(b)!);
          const give = Math.min(left, need);
          hit(b, give, dt);
          left -= give;
          dealt += give;
        }
        if (left > 0 && blockers.length) {
          if (this.kw(a, "Trample")) through += left;
          else if (alive[0]) hit(alive[0], left, false);
          dealt += left;
        }
        if (this.has(a, "Lifelink")) gains.set(a, (gains.get(a) ?? 0) + dealt);
      }
      for (const b of blockers) {
        if (dead.has(b) || !strikes(b, step)) continue;
        const d = this.powerOf(b) * mult(b);
        hit(a, d, this.kw(b, "Deathtouch"));
        if (d > 0 && this.has(b, "Lifelink")) gains.set(b, (gains.get(b) ?? 0) + d);
      }
      for (const p of [a, ...blockers]) if (isDead(p)) dead.add(p);
    }
    if (apply) {
      for (const [p, d] of prevented) { p.power += d; p.toughness += d; this.ctl(p).say(`  ${p.card.name}: ${d} damage prevented, +${d}/+${d} instead`); }
      for (const [p, d] of marks) {
        const dealt = d - (p.damage ?? 0);
        p.damage = d;
        if (dealt > 0 && p.card.m.damaged?.length) { const c = this.ctl(p); c.lastDamage = dealt; c.resolve(p.card.m.damaged, `${p.card.name} (dealt ${dealt} damage)`, 0, p); }
      }
      for (const p of touched) p.deathtouched = true;
      for (const [p, n] of gains) if (n > 0) this.ctl(p).gainLife(n, `${p.card.name} (lifelink)`);
      void atk;
    }
    return { aDies: dead.has(a), bDie: blockers.filter((b) => dead.has(b)), through };
  }

  /** How this player blocks `attackers` (controlled by `atk`): free blocks first, then trades the seat's policy
   *  allows, then chump blocks while the rest would be lethal. */
  planBlocks(attackers: Perm[], atk: Player, blockers?: Perm[]): Map<Perm, Perm[]> {
    const plan = new Map<Perm, Perm[]>();
    const free = blockers ? [...blockers] : this.creatures().filter((p) => !p.tapped);
    const dmg = (a: Perm) => atk.powerOf(a) * (atk.has(a, "Double Strike") ? 2 : 1);
    const order = [...attackers].sort((x, y) => atk.permValue(y) - atk.permValue(x));
    const take = (a: Perm, b: Perm) => { plan.set(a, [b]); free.splice(free.indexOf(b), 1); };
    const options = (a: Perm) => free.filter((b) => this.canBlock(b, a));
    // Free blocks: the blocker lives (and kills the attacker, or at least stops it).
    for (const kills of [true, false]) {
      for (const a of order) {
        if (plan.has(a)) continue;
        const ok = options(a).map((b) => ({ b, r: atk.fight(a, [b], false) })).filter((x) => !x.r.bDie.length && (!kills || x.r.aDies))
          .sort((x, y) => this.permValue(x.b) - this.permValue(y.b));
        if (ok[0]) take(a, ok[0].b);
      }
    }
    // Trades: both die, and ours is worth no more than theirs.
    if (this.policy.blocks === "trade") {
      for (const a of order) {
        if (plan.has(a)) continue;
        const ok = options(a).map((b) => ({ b, r: atk.fight(a, [b], false) })).filter((x) => x.r.aDies && this.permValue(x.b) <= atk.permValue(a))
          .sort((x, y) => this.permValue(x.b) - this.permValue(y.b));
        if (ok[0]) take(a, ok[0].b);
      }
    }
    // A blocker that pays off for being hit (Hornet Nest) blocks the biggest attacker it can.
    for (const b of [...free].filter((x) => x.card.m.damaged?.length)) {
      const a = attackers.filter((x) => !plan.has(x) && this.canBlock(b, x)).sort((x, y) => dmg(y) - dmg(x))[0];
      if (a) take(a, b);
    }
    // Chump blocks while what's unblocked would kill us (life, or 21 commander damage).
    const lethal = () => {
      const open = attackers.filter((a) => !plan.has(a));
      if (open.reduce((n, a) => n + dmg(a), 0) >= this.life) return true;
      return open.some((a) => atk.isCommander(a) && (this.commanderDamage.get(`${a.owner.seat}:${a.card.name}`) ?? 0) + dmg(a) >= 21);
    };
    while (lethal()) {
      const a = attackers.filter((x) => !plan.has(x) && options(x).length).sort((x, y) => dmg(y) - dmg(x))[0];
      if (!a) break;
      const b = options(a).sort((x, y) => this.permValue(x) - this.permValue(y))[0];
      take(a, b);
    }
    return plan;
  }

  /** Combat at a table: hold back what's needed against the biggest attack coming back, pick the player to
   *  attack (a kill if there is one; otherwise damage, threat and low life by the seat's weights), leave out
   *  attackers that would die for nothing, then blocks and damage. */
  private tableCombat() {
    const opps = this.opps;
    if (!opps.length) return;
    const ready = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana);
    if (!ready.length) return;
    const vigil = (p: Perm) => this.kw(p, "Vigilance");
    let attackers = [...ready];
    const home = this.creatures().filter((p) => !p.tapped && !ready.includes(p));
    // Alora: one attacker can't be blocked (it comes back to hand at the end step): the best one that isn't a commander.
    const sneak = this.bf.some((p) => p.card.m.attackUnblockable && !p.token) ? [...ready].sort((x, y) => Number(this.isCommander(x)) - Number(this.isCommander(y)) || this.powerOf(y) - this.powerOf(x))[0] : undefined;
    if (sneak) sneak.unblockable = true;
    // Propaganda: attacking that player costs {N} per attacker, so only as many as the mana allows.
    const taxOf = (q: Player) => q.bf.reduce((n, p) => n + (p.token ? 0 : p.card.m.attackTax ?? 0), 0);
    const afford = (q: Player, atk: Perm[]) => {
      const tax = taxOf(q);
      if (!tax) return atk;
      const n = Math.floor(potential(this.sources()) / tax);
      return [...atk].sort((x, y) => this.powerOf(y) - this.powerOf(x)).slice(0, n);
    };
    const plan = (q: Player, atk: Perm[]) => {
      const blocks = q.planBlocks(atk, this);
      let through = 0, lost = 0, killed = 0, cmd = 0;
      for (const a of atk) {
        const r = this.fight(a, blocks.get(a) ?? [], false);
        through += r.through;
        if (r.aDies) lost += this.permValue(a);
        for (const b of r.bDie) killed += q.permValue(b);
        for (const b of blocks.get(a) ?? []) if (b.card.m.damaged?.length) lost += this.powerOf(a) * 1.5;
        if (this.isCommander(a) && !(blocks.get(a)?.length)) cmd = Math.max(cmd, (q.commanderDamage.get(`${this.seat}:${a.card.name}`) ?? 0) + r.through);
      }
      const lethal = through >= q.life || cmd >= 21;
      return { blocks, through, lost, killed, lethal };
    };
    let best: { q: Player; score: number; atk: Perm[]; lethal: boolean } | null = null;
    // A kill with everything: take it when the others can't kill us back next turn.
    for (const q of opps) {
      if (taxOf(q) && afford(q, ready).length < ready.length) continue;
      if (!plan(q, ready).lethal) continue;
      const back = Math.max(0, ...opps.filter((x) => x !== q).map((x) => x.swingAt(this, [...home, ...ready.filter(vigil)])));
      if (back < this.life) { best = { q, score: 1000, atk: ready, lethal: true }; break; }
    }
    if (!best) {
      // Hold back a creature only when the blocks we'd really make with it cut what the biggest attack coming
      // back would do to us below the risk we take.
      const risk = Math.max(1, this.life * (1 - this.policy.keepBack));
      const danger = (blockers: Perm[]) => Math.max(0, ...opps.map((q) => this.incoming(q, blockers)));
      let now = danger([...home, ...attackers.filter(vigil)]);
      while (now >= risk) {
        const opts = attackers.filter((p) => !vigil(p)).map((p) => ({ p, d: danger([...home, p, ...attackers.filter(vigil)]) })).sort((x, y) => x.d - y.d);
        if (!opts.length || opts[0].d >= now) break;
        attackers = attackers.filter((p) => p !== opts[0].p);
        home.push(opts[0].p);
        now = opts[0].d;
      }
      if (!attackers.length) { this.say(`No attack: holding back ${summarize(home.map((p) => p.card.name))}`); return; }
      for (const q of opps) {
        let atk = afford(q, attackers);
        if (!atk.length) continue;
        let r = plan(q, atk);
        if (!r.lethal) {
          // Leave out attackers that would die without taking anything with them.
          const bad = atk.filter((a) => { const b = r.blocks.get(a); if (!b?.length) return false; const f = this.fight(a, b, false); return f.aDies && !f.bDie.length; });
          if (bad.length) { atk = atk.filter((a) => !bad.includes(a)); r = plan(q, atk); }
        }
        if (!atk.length) continue;
        const score = r.lethal ? 1000 + (40 - q.life) : r.through + this.policy.threat * this.threat(q) * 0.5 + this.policy.lowLife * (40 - q.life) / 5 + r.killed - r.lost;
        if (!r.lethal && r.through === 0 && r.killed <= r.lost) continue;
        if (!best || score > best.score) best = { q, score, atk, lethal: r.lethal };
      }
    }
    if (!best) { if (sneak) sneak.unblockable = false; return; }
    if (best.lethal) for (const p of best.atk) { const i = home.indexOf(p); if (i >= 0) home.splice(i, 1); }
    const q = best.q;
    if (sneak && !best.atk.includes(sneak)) sneak.unblockable = false;
    const tax = taxOf(q) * best.atk.length;
    if (tax) {
      const pm = pay(this.sources(), { generic: tax, pips: [], x: 0 });
      if (pm) { this.spend(pm, { generic: tax, pips: [], x: 0 }); this.say(`Pay {${tax}} to attack ${q.name} (attack tax)`); }
    }
    this.combatTarget = q;
    this.combatAttackers = [...best.atk];
    for (const p of best.atk) if (!vigil(p)) p.tapped = true;
    this.say(`Attack ${q.name} (life ${q.life}) with ${summarize(best.atk.map((p) => p.card.name))}${best.lethal ? " — lethal" : ""}${home.length ? `; holding back ${summarize(home.map((p) => p.card.name))}` : ""}`);
    for (const p of best.atk) if (p.card.m.attack.length) this.resolve(p.card.m.attack, `${p.card.name} attacks`, 0, p);
    for (const e of [...this.bf]) {
      const carrier = best.atk.find((a) => a.uid === e.attachedTo);
      if (e.card.m.equippedAttack?.length && carrier) this.resolve(e.card.m.equippedAttack, `${carrier.card.name} (with ${e.card.name})`);
    }
    for (const p of [...this.bf]) if (p.card.m.attackYou.length && !p.token) this.resolve(p.card.m.attackYou, `${p.card.name} (you attack)`);
    for (const p of [...this.bf]) {
      if (!p.card.m.allyAttacks?.length || p.token) continue;
      const types = p.card.m.allyAttacksTypes;
      for (const a of best.atk) if (!types || types.some((t) => a.card.m.subtypes.includes(t) || a.card.m.subtypes.includes("Shapeshifter"))) this.resolve(p.card.m.allyAttacks, `${p.card.name} (${a.card.name} attacks)`, 0, p);
    }
    if (sneak && best.atk.includes(sneak)) {
      sneak.bounceAtEnd = true;
      this.say(`  ${sneak.card.name} can't be blocked this turn (it returns to hand at the end step)`);
    }
    this.table.emit("attacked", this, { victim: q });
    const attackers2 = this.combatAttackers.filter((p) => this.bf.includes(p));
    this.combatAttackers = undefined;
    if (!q.alive) { this.combatTarget = undefined; return; }
    const blocks = q.planBlocks(attackers2, this);
    const blocked = [...blocks.entries()].map(([a, bs]) => `${bs.map((b) => b.card.name).join(" + ")} blocks ${a.card.name}`);
    if (blocked.length) this.say(`  ${q.name}: ${blocked.join("; ")}`);
    if (this.table.fogged || q.tryFog(this, attackers2, blocks)) {
      this.say(`  No combat damage (fog)`);
      this.combatTarget = undefined;
      return;
    }
    // Unblocked attackers may go at a planeswalker instead, when the player isn't dying to this attack anyway.
    const atWalker = new Map<Perm, Perm>();
    const open = attackers2.filter((a) => !(blocks.get(a)?.length));
    const toPlayer = open.reduce((n, a) => n + this.fight(a, [], false).through, 0);
    if (toPlayer < q.life) {
      for (const w of q.bf.filter((p) => p.card.m.loyaltyAbilities?.length && (p.loyalty ?? 0) > 0).sort((x, y) => q.permValue(y) - q.permValue(x))) {
        if (q.permValue(w) < 4) continue;
        let need = w.loyalty!;
        for (const a of open.filter((x) => !atWalker.has(x) && !this.isCommander(x)).sort((x, y) => this.powerOf(y) - this.powerOf(x))) {
          if (need <= 0) break;
          atWalker.set(a, w);
          need -= this.fight(a, [], false).through;
        }
      }
    }
    let total = 0;
    let anyHit = false;
    for (const a of attackers2) {
      const r = this.fight(a, blocks.get(a) ?? [], true);
      const dmg = r.through;
      if (dmg <= 0) continue;
      const w = atWalker.get(a);
      if (w) {
        w.loyalty = (w.loyalty ?? 0) - dmg;
        this.say(`  ${a.card.name} hits ${w.card.name} for ${dmg} (loyalty ${Math.max(0, w.loyalty)})`);
        continue;
      }
      total += dmg;
      anyHit = true;
      q.loseLife(dmg, this, "combat");
      if (this.isCommander(a)) {
        const k = `${this.seat}:${a.card.name}`;
        q.commanderDamage.set(k, (q.commanderDamage.get(k) ?? 0) + dmg);
      }
      if (a.card.m.combatDamage.length) this.resolve(a.card.m.combatDamage, `${a.card.name} hits`, 0, a);
    }
    this.damage += total;
    this.say(`  ${total} damage to ${q.name} (life ${q.life})`);
    if (anyHit) for (const p of [...this.bf]) if (p.card.m.damageYou.length && !p.token) this.resolve(p.card.m.damageYou, `${p.card.name} (creatures hit)`);
    this.table.sweep("combat");
    this.combatTarget = undefined;
  }

  private combat() {
    if (!this.table.solo) { this.tableCombat(); return; }
    const attackers = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana);
    if (!attackers.length) return;
    const dmg = attackers.reduce((n, p) => n + this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), 0);
    for (const p of attackers) p.tapped = true;
    this.damage += dmg;
    this.say(`Attack with ${summarize(attackers.map((p) => p.card.name))} for ${dmg}`);
    // Lifelink: each creature's damage is its own life gain.
    for (const p of attackers) if (this.has(p, "Lifelink")) this.gainLife(this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), `${p.card.name} (lifelink)`);
    for (const p of attackers) if (p.card.m.attack.length) this.resolve(p.card.m.attack, `${p.card.name} attacks`, 0, p);
    for (const e of [...this.bf]) {
      const carrier = attackers.find((a) => a.uid === e.attachedTo);
      if (e.card.m.equippedAttack?.length && carrier) this.resolve(e.card.m.equippedAttack, `${carrier.card.name} (with ${e.card.name})`);
    }
    for (const p of [...this.bf]) if (p.card.m.attackYou.length && !p.token) this.resolve(p.card.m.attackYou, `${p.card.name} (you attack)`);
    for (const p of attackers) if (p.card.m.combatDamage.length) this.resolve(p.card.m.combatDamage, `${p.card.name} hits`, 0, p);
    for (const p of [...this.bf]) if (p.card.m.damageYou.length && !p.token) this.resolve(p.card.m.damageYou, `${p.card.name} (creatures hit)`);
  }

  private endOfTurn() {
    const back = this.bf.filter((p) => p.borrowed);
    if (back.length) {
      if (this.table.solo) this.bf = this.bf.filter((p) => !p.borrowed);
      else for (const p of back) { const to = p.borrowed!.alive ? p.borrowed! : p.owner; p.borrowed = undefined; if (to.alive) this.moveTo(p, to); else this.bf = this.bf.filter((q) => q !== p); }
      this.say(`${summarize(back.map((p) => p.card.name))} ${back.length > 1 ? "go" : "goes"} back to ${back.length > 1 ? "their owners" : "its owner"}`);
    }
    for (const p of [...this.bf]) if (p.card.m.endStep.length && !p.token) this.resolve(p.card.m.endStep, `${p.card.name} (end step)`, 0, p);
    for (const p of this.bf.filter((q) => q.card.m.sacAtEnd && !q.token)) { this.say(`${p.card.name} is sacrificed (end step)`); this.sacrificePerm(p, p.card.name); }
    for (const p of this.bf.filter((q) => q.bounceAtEnd)) { p.bounceAtEnd = false; this.say(`${p.card.name} returns to hand (end step)`); this.removePerm(p, "bounce", p.card.name, this, false); }
    if (this.delayedReturn.length) {
      const back = this.delayedReturn;
      this.delayedReturn = [];
      this.say(`${summarize(back.map((c) => c.name))} come${back.length > 1 ? "" : "s"} back`);
      for (const c of back) this.enter(c);
    }
    while (this.hand.length > 7 && !this.statics().noMaxHand) {
      const w = this.worstInHand()!;
      this.hand = this.hand.filter((c) => c !== w);
      this.graveyard.push(w);
      this.say(`Discard to hand size: ${w.name}`);
      this.toYard([w]);
    }
    // Alone: the opponents' turns happen here, so instants and abilities use the mana left untapped now.
    // At a table that happens just before our next turn (instantWindow).
    if (this.table.solo) this.instantWindow("(on an opponent's turn)");
  }

  /** Instants and abilities with the mana left untapped, on someone else's turn. */
  instantWindow(label: string) {
    let guard = 0;
    while (guard++ < 20 && this.alive) {
      const s = this.chooseSpell("eot");
      if (s) { this.say(label); this.cast(s.card, s.fromCommand, s.cost, s.x, s.others); this.table.sweep("spell"); continue; }
      if (this.activate(true)) continue;
      break;
    }
    this.pool = [];
  }

  /** Why a card is still in hand: held, can't be cast (Codie), or its cost; for an adventure/omen card, its spell half's. */
  private heldWhy(c: GameCard): string {
    const m = c.m;
    if (m.alt && (this.statics().noPermanents || this.held(m))) return (this.held(m.alt) ? m.alt.hold : null) ?? costText(this.costOf({ uid: c.uid, name: m.alt.name, m: m.alt }));
    if (!this.table.solo && m.spell.some((e) => e.k === "fog")) return "fog, kept for an attack";
    if (this.held(m)) return m.hold!;
    if (!this.table.solo && interactive(m) && !m.types.includes("Creature") && pay(this.everythingUntapped(), this.costOf(c))) return "nothing worth hitting";
    if (this.statics().noPermanents && !m.types.includes("Instant") && !m.types.includes("Sorcery")) return "a permanent spell, and Codie is out";
    return costText(this.costOf(c));
  }

  private worstInHand(): GameCard | undefined {
    const landsInHand = this.hand.filter((c) => c.m.land).length;
    const lands = this.lands().length;
    return [...this.hand].sort((a, b) => badness(b) - badness(a))[0];
    function badness(c: GameCard) {
      if (c.m.land) return lands + landsInHand >= 7 ? 5 + landsInHand : -5;
      return (c.m.hold ? 4 : 0) + c.m.mv * 0.5;
    }
  }

  // ---------- mulligan ----------
  /** Colours a land in the opening hand can give us: its own, a pathway's faces, or what it fetches. */
  private landColors(l: LandModel): Color[] {
    const out = new Set<Color>(l.colors);
    for (const face of l.choose ?? []) for (const c of face) out.add(c);
    if (l.fetch) {
      const types = l.fetch.filter.types.length ? l.fetch.filter.types : BASIC_TYPES;
      const lib = this.library.filter((c) => c.m.land && (!l.fetch!.filter.basic || c.m.land.basic) && types.some((t) => c.m.land!.types.includes(t)));
      for (const c of lib) for (const k of c.m.land!.colors) out.add(k);
    }
    return [...out].filter((c) => c !== "C");
  }

  /** Spells the hand could cast by turn 3 with the colours its own lands (and cheap rocks) make. */
  private earlyPlays(hand: GameCard[]): { plays: GameCard[]; colors: Set<Color> } {
    const colors = new Set<Color>();
    for (const c of hand) {
      const l = c.m.land ?? c.m.backLand;
      if (l) for (const k of this.landColors(l)) colors.add(k);
    }
    const lands = hand.filter((c) => c.m.land || c.m.backLand).length;
    const castable = (c: GameCard) => !c.m.land && !c.m.hold && c.m.mv <= Math.min(3, lands + 1) && c.m.cost.pips.every((pip) => pip.some((k) => k === "C" || colors.has(k)));
    // A rock or dork we can cast adds its colours for the rest.
    for (const c of hand) if (castable(c) && c.m.mana && c.m.mv <= 2) for (const slot of c.m.mana.out) for (const k of slot) if (k !== "C") colors.add(k);
    const plays = [...hand, ...this.command].filter((c) => castable(c));
    return { plays, colors };
  }

  /** Lands first (3 to 5, or 2 with cheap ramp), then the colours: a hand that can't cast anything early,
   *  or makes only one of a deck's colours with nothing to fix it, goes back on the first, free mulligan. */
  private keepable(hand: GameCard[], mulligans: number): { keep: boolean; why: string } {
    const lands = hand.filter((c) => c.m.land || c.m.backLand).length;
    const { plays, colors } = this.earlyPlays(hand);
    const cheapRamp = plays.filter((c) => c.m.role === "ramp" && c.m.mv <= 2).length;
    if (mulligans >= 3) return { keep: true, why: "" };
    let ok = (lands >= 3 && lands <= 5) || (lands === 2 && (cheapRamp >= 1 || mulligans >= 1)) || (lands === 6 && mulligans >= 2);
    if (!ok) return { keep: false, why: `${lands} land${lands === 1 ? "" : "s"}` };
    if (mulligans >= 1) return { keep: true, why: "" };
    const wanted = this.colorsWanted.filter((c) => c !== "C");
    const have = wanted.filter((c) => colors.has(c));
    ok = plays.length >= 1 && (wanted.length < 2 || have.length >= 2 || plays.length >= 2);
    if (ok) return { keep: true, why: "" };
    const missing = wanted.filter((c) => !colors.has(c)).join("");
    return { keep: false, why: plays.length ? `only ${have.join("") || "colourless"} mana (no ${missing})` : `nothing castable by turn 3${missing ? ` (no ${missing})` : ""}` };
  }

  private mulligan(): { mulligans: number; opening: string[]; bottomed: string[]; why: string[] } {
    let mulligans = 0;
    const why: string[] = [];
    let opening: string[] = [];
    for (;;) {
      this.library.push(...this.hand);
      this.hand = [];
      this.shuffle();
      this.hand = this.library.splice(0, 7);
      if (!opening.length) opening = this.hand.map((c) => c.name);
      const k = this.keepable(this.hand, mulligans);
      if (k.keep) break;
      why.push(`${k.why}: ${this.hand.map((c) => c.name).join(", ")}`);
      mulligans++;
    }
    // The first mulligan is free in multiplayer (CR 103.5c); then one card to the bottom per mulligan.
    const bottom = Math.max(0, mulligans - 1);
    const bottomed: string[] = [];
    for (let i = 0; i < bottom; i++) {
      const lands = this.hand.filter((c) => c.m.land).length;
      const pick = [...this.hand].sort((a, b) => {
        const bad = (c: GameCard) => (c.m.land ? (lands > 3 ? 1 : -10) : c.m.mv + (c.m.hold ? 5 : 0) - (c.m.role === "ramp" ? 3 : 0));
        return bad(b) - bad(a);
      })[0];
      this.hand = this.hand.filter((c) => c !== pick);
      this.library.push(pick);
      bottomed.push(pick.name);
    }
    return { mulligans, opening, bottomed, why };
  }

  // ---------- a whole game ----------
  private mull: { mulligans: number; opening: string[]; bottomed: string[]; why: string[] } = { mulligans: 0, opening: [], bottomed: [], why: [] };
  private kept: string[] = [];
  private finalHand: { name: string; why: string }[] = [];
  private damageBefore = 0;
  private landStats = { played: 0, allowed: 1 };

  /** The opening hand: mulligans for us, the top seven cards for a fixed opponent. */
  setup() {
    if (this.fixed) {
      this.hand = this.library.splice(0, 7);
      this.mull = { mulligans: 0, opening: this.hand.map((c) => c.name), bottomed: [], why: [] };
    } else this.mull = this.mulligan();
    this.kept = this.hand.map((c) => c.name);
  }

  /** What a turn record counts from: reset as our turn starts (at a table, the round's other turns count too). */
  resetTurnStats() {
    this.spent = 0;
    this.gained = 0;
    this.events = {};
    this.damageBefore = this.damage;
  }

  /** One turn: untap, upkeep, draw, main phase, combat, main phase, end step. */
  takeTurn(turn: number) {
    this.turn = turn;
    this.landsPlayed = 0;
    this.castThisTurn = [];
    this.creatureEntersCount.clear();
    for (const p of this.bf) { p.tapped = false; p.sick = false; }
    for (const p of [...this.bf]) if (p.card.m.upkeep.length && !p.token) this.resolve(p.card.m.upkeep, `${p.card.name} (upkeep)`, 0, p);
    // Multiplayer: the first player draws on turn 1 too (CR 103.8).
    this.draw(1);
    this.table.sweep();
    if (!this.alive) return;
    if (this.statics().fromTop && this.library[0]) this.say(`Top of library (revealed): ${this.library[0].name}`);
    this.main("main 1");
    if (!this.alive) return;
    this.combat();
    if (!this.alive) return;
    this.main("main 2");
    const allowed = 1 + this.statics().extraLands;
    const played = this.landsPlayed;
    this.landStats = { played, allowed };
    if (played < allowed && !this.landOptions().length) this.say(`Missed land drop${allowed > 1 ? "s" : ""} (${played}/${allowed})`);
    const held = this.hand.filter((c) => !c.m.land && !c.m.backLand).map((c) => ({ name: c.name, why: this.heldWhy(c) }));
    this.finalHand = held;
    const stuck = held.map((h) => `${h.name} (${h.why})`);
    const cmd = this.command.map((c) => `${c.name} ${costText(this.costOf(c, true))}`);
    this.endOfTurn();
    if (stuck.length || cmd.length) this.say(`Not cast: ${[...stuck, ...cmd.map((c) => `${c} in command zone`)].join(", ")}`);
  }

  /** Our turn's record, taken at the end of our turn. */
  record(): TurnLog {
    this.checkZones();
    const untapped = this.everythingUntapped();
    const mana = potential(untapped);
    const unaffordable = this.unaffordable(untapped, mana);
    if (unaffordable.length) this.say(`Can't afford with next turn's ${mana} mana: ${unaffordable.map((u) => `${u.name} ${u.cost}${u.why === "colors" ? " (colours)" : ""}`).join(", ")}`);
    return {
      turn: this.turn, lines: this.table.log, lands: this.lands().length, mana, spent: this.spent, gained: this.gained, cast: this.castThisTurn,
      landPlayed: this.landStats.played, landAllowed: this.landStats.allowed, damage: this.damage - this.damageBefore, hand: this.hand.length,
      board: this.snapshot(), unaffordable, events: { ...this.events, spells: this.castThisTurn.length }, life: this.life,
    };
  }

  /** The end of the round at a table: what happened on the other turns counts toward our record too. */
  finishRecord(t: TurnLog) {
    t.spent = this.spent;
    t.gained = this.gained;
    t.events = { ...this.events, spells: t.events.spells };
    t.damage = this.damage - this.damageBefore;
    t.life = this.life;
    t.table = this.table.players.slice(1).map((q) => ({
      name: q.name, life: q.life, alive: q.alive, mana: q.alive ? potential(q.everythingUntapped()) : 0,
      power: q.alive ? q.creatures().reduce((n, p) => n + q.powerOf(p), 0) : 0,
    }));
  }

  /** Creatures that took lethal damage (or deathtouch) die. */
  sba(by: Player) {
    for (const p of [...this.bf]) if (p.loyalty != null && p.loyalty <= 0 && p.card.m.loyaltyAbilities) this.removePerm(p, "sacrifice", p.card.name, this, false);
    for (const p of [...this.bf]) {
      if (!this.isCreature(p)) continue;
      const lethal = (p.damage ?? 0) >= this.toughnessOf(p) || p.deathtouched || this.toughnessOf(p) <= 0;
      if (lethal && !(this.kw(p, "Indestructible") && this.toughnessOf(p) > 0)) {
        if (this.toughnessOf(p) > 0 && !p.deathtouched && this.tryRegen(p, "lethal damage")) continue;
        if (p.deathtouched && this.tryRegen(p, "deathtouch")) continue;
        if (this.saveBySac(p, "dying")) continue;
        by.removePerm(p, "damage", "combat", by);
      }
    }
  }
  /** Damage wears off at the end of each turn. */
  cleanup() { for (const p of this.bf) { p.damage = 0; p.deathtouched = false; p.tempPower = 0; p.tempToughness = 0; p.usedLoyalty = false; p.unblockable = false; } }

  result(turns: TurnLog[]): GameResult {
    const out: GameResult = {
      seed: this.seed, mulligans: this.mull.mulligans, mulliganWhy: this.mull.why, opening: this.mull.opening, kept: this.kept, bottomed: this.mull.bottomed,
      turns, commanderTurn: this.commanderTurn, damage: this.damage, life: this.life, unmodelled: this.unmodelled, finalHand: this.finalHand, oracleOnly: this.oracleOnly,
    };
    if (this.table.solo) return out;
    const t = this.table;
    const others = t.players.slice(1);
    const meOut = t.out.findIndex((o) => o.p === this);
    const won = this.alive && others.every((q) => !q.alive);
    const place = won ? 1 : meOut >= 0 ? t.players.length - meOut : 1 + others.filter((q) => q.alive && q.life > this.life).length;
    out.table = {
      opponents: others.map((q) => q.name),
      seat: t.before + 1,
      result: won ? "won" : this.alive ? "unfinished" : "lost",
      endTurn: t.endTurn ?? turns.length,
      place,
      ...(meOut >= 0 ? { died: { turn: t.out[meOut].turn, by: t.out[meOut].by, how: t.out[meOut].how } } : {}),
      out: t.out.filter((o) => o.p !== this).map((o) => ({ name: o.p.name, turn: o.turn, by: o.by, how: o.how })),
      hurt: this.hurt, dealt: this.dealt, taken: this.taken,
    };
    return out;
  }

  /** Spells in hand that these sources can't pay for (an adventure/omen card counts if neither half can be paid). */
  private unaffordable(src: Source[], mana: number): TurnLog["unaffordable"] {
    const out: TurnLog["unaffordable"] = [];
    for (const c of this.hand) {
      if (c.m.land || this.held(c.m)) continue;
      const halves = [c.m, c.m.alt].filter((m): m is Model => !!m && !this.held(m))
        .filter((m) => m.types.includes("Instant") || m.types.includes("Sorcery") || !this.statics().noPermanents);
      if (!halves.length) continue;
      const costs = halves.map((m) => {
        const cost = this.costOf({ uid: c.uid, name: m.name, m });
        return { m, cost: cost.x ? { ...cost, generic: cost.generic + cost.x, x: 0 } : cost }; // X spells: at X = 1
      });
      if (costs.some(({ m, cost }) => pay(src, cost, m.types.includes("Creature")))) continue;
      const cheapest = costs.sort((a, b) => costValue(a.cost) - costValue(b.cost))[0];
      out.push({ name: c.name, cost: costText(cheapest.cost), why: costValue(cheapest.cost) > mana ? "mana" : "colors" });
    }
    return out;
  }

  /** Nonland permanents we control, for the engine checks. */
  private snapshot(): BoardItem[] {
    return this.bf.filter((p) => !p.asLand).map((p) => ({
      name: p.card.name, kind: p.token === "stolen" || p.owner !== this ? "stolen" : p.token ? "token" : "card", subtypes: p.card.m.subtypes,
      creature: this.isCreature(p), power: this.isCreature(p) ? this.powerOf(p) : 0, tags: this.tagCache(p.card.m),
    }));
  }
  private tags = new Map<Model, string[]>();
  private tagCache(m: Model) {
    if (!this.tags.has(m)) this.tags.set(m, tagsOf(m));
    return this.tags.get(m)!;
  }

  /** Every card is in exactly one zone (a guard against the simulator losing or copying cards). */
  private checkZones() {
    if (!this.alive) return;
    // At a table our cards can be on anyone's battlefield (stolen, exchanged).
    const bfs = this.table.solo ? this.bf : this.table.players.flatMap((q) => q.bf).filter((p) => p.owner === this);
    const ids = [...this.library, ...this.hand, ...this.graveyard, ...this.exile, ...this.command, ...this.given, ...bfs.filter((p) => !p.token).map((p) => p.card)].map((c) => c.uid);
    if (new Set(ids).size !== ids.length || ids.length !== this.total) throw new Error(`zones out of step on turn ${this.turn} (seed ${this.seed}): ${ids.length} cards, ${new Set(ids).size} distinct, expected ${this.total}`);
  }

  /** Mana sources as they'd be after an untap (for "mana next turn"). */
  private everythingUntapped(): Source[] {
    const saved = this.bf.map((p) => [p.tapped, p.sick] as const);
    for (const p of this.bf) { p.tapped = false; p.sick = false; }
    const pool = this.pool;
    this.pool = [];
    const s = this.sources();
    this.bf.forEach((p, i) => { p.tapped = saved[i][0]; p.sick = saved[i][1]; });
    this.pool = pool;
    return s;
  }
}

function summarize(names: string[]): string {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].map(([k, v]) => (v > 1 ? `${v}x ${k}` : k)).join(", ");
}

/** The seats of a game and its turn order. Alone (`solo`) it's a goldfish game: one seat, nobody to hit. */
export class Table {
  players: Player[] = [];
  log: string[] = [];
  turn = 0;
  over = false;
  endTurn?: number;
  active?: Player;
  fogged = false; // combat damage is prevented this turn
  ticks = 0; // logged actions so far (a cache key: nothing changes between two)
  extraTurns = new Map<Player, number>();
  before = 0; // how many opponents take their turn before ours (our seat - 1)
  out: { p: Player; turn: number; by: string; how: string }[] = [];
  readonly solo: boolean;
  constructor(solo: boolean) { this.solo = solo; }

  /** Tell every seat what happened, for their triggers on other players. */
  emit(on: string, actor: Player, data: { m?: Model; perm?: Perm; land?: boolean; victim?: Player }) {
    for (const q of this.players) if (q.alive) q.fireTableTriggers(on, actor, data);
  }

  /** The other seats, in turn order after the caster, get one chance each to counter a spell. */
  counter(caster: Player, card: GameCard): boolean {
    const n = this.players.length;
    for (let i = 1; i < n; i++) {
      const q = this.players[(caster.seat + i) % n];
      if (q.alive && q.tryCounter(caster, card)) return true;
    }
    return false;
  }

  /** State checks: creatures with lethal damage die, then players at 0 life, with 21 commander damage, or who
   *  drew from an empty library are out. */
  sweep(_why = "") {
    if (this.solo) return;
    const by = this.active ?? this.players[0];
    for (const q of this.players) if (q.alive) q.sba(by);
    for (const q of this.players) {
      if (!q.alive) continue;
      const cmd = [...q.commanderDamage.values()].some((v) => v >= 21);
      if (q.life > 0 && !q.decked && !cmd) continue;
      const how = q.decked ? "drew from an empty library" : cmd ? "commander damage" : q.lastHit?.how ?? "life";
      this.eliminate(q, q.decked ? "" : q.lastHit?.by ?? "", how);
    }
  }

  private eliminate(q: Player, by: string, how: string) {
    q.alive = false;
    this.out.push({ p: q, turn: this.turn, by, how });
    this.log.push(`${q.seat === 0 ? "You are" : `${q.name} is`} out (${how}${by ? `, by ${by}` : ""})`);
    // What it owns leaves the game; what it controlled of other players' goes back to them.
    for (const r of this.players) if (r !== q) r.bf = r.bf.filter((p) => p.owner !== q);
    for (const p of q.bf) if (p.owner !== q && p.owner.alive) { p.borrowed = undefined; p.owner.bf.push(p); }
    q.bf = [];
    if (!this.players[0].alive || this.players.filter((p) => p.alive).length <= 1) { this.over = true; this.endTurn ??= this.turn; }
  }

  /** Play up to `turns` rounds. Our record for each round is taken at the end of our turn (the board for the
   *  engine checks) and finished at the end of the round. Once the game is over, the last board carries on. */
  play(turns: number): GameResult {
    const me = this.players[0];
    for (const p of this.players) p.setup();
    const logs: TurnLog[] = [];
    for (this.turn = 1; this.turn <= turns; this.turn++) {
      this.log = [];
      if (this.over) {
        const last = logs[logs.length - 1];
        logs.push({ ...last, turn: this.turn, lines: [], spent: 0, gained: 0, cast: [], landPlayed: 0, landAllowed: 0, damage: 0, events: {}, unaffordable: [], board: me.alive ? last.board : [], over: true });
        continue;
      }
      me.resetTurnStats();
      let rec: TurnLog | null = null;
      let prev = this.players.filter((p) => p.alive).slice(-1)[0];
      // The seats before ours take their first turn before ours; after that a round is our turn, then the rest.
      const early = this.players.slice(this.players.length - this.before);
      if (this.turn === 1) for (const p of early) { if (!this.over) { this.seatTurn(p, 1, prev, me); prev = p; } }
      for (const p of this.players) {
        if (!p.alive || this.over) continue;
        this.seatTurn(p, early.includes(p) ? this.turn + 1 : this.turn, prev, me);
        if (p === me) rec = me.record();
        prev = p;
      }
      if (!this.solo && me.alive && !this.over) {
        this.active = me;
        me.instantWindow(`(end of ${prev.name}'s turn)`);
        this.sweep();
      }
      if (rec) {
        if (!this.solo) me.finishRecord(rec);
        logs.push(rec);
      }
    }
    return me.result(logs);
  }

  /** One seat's turn, and any extra turns it took. */
  private seatTurn(p: Player, turn: number, prev: Player, me: Player) {
    this.active = p;
    if (!this.solo && p !== me) {
      p.instantWindow(`(end of ${prev.seat === 0 ? "your" : `${prev.name}'s`} turn)`);
      this.sweep();
      if (this.over) return;
      this.log.push(`— ${p.name}'s turn (life ${p.life}) —`);
    }
    for (let k = 0; k < 6 && p.alive && !this.over; k++) {
      if (k) this.log.push(`— ${p === me ? "Your" : `${p.name}'s`} extra turn —`);
      this.fogged = false;
      p.takeTurn(turn);
      this.sweep();
      for (const q of this.players) q.cleanup();
      const extra = this.extraTurns.get(p) ?? 0;
      if (!extra) break;
      this.extraTurns.set(p, extra - 1);
    }
  }
}

/** A goldfish game: our deck alone. */
export class Game {
  private table = new Table(true);
  constructor(deck: Deck, cards: Cards, seed: number, scripts: Record<string, string> = {}) {
    this.table.players.push(new Player(deck, cards, seed, scripts, { table: this.table }));
  }
  play(turns = 6): GameResult { return this.table.play(turns); }
}

/** A fixed opponent as a seat: its library in the spec's order, padded to 99 with its basics. */
function opponentSeat(o: OpponentSpec, cards: Cards, scripts: Record<string, string>, table: Table, seat: number): Player {
  const library = [...o.library];
  const pad = o.pad?.length ? o.pad : ["Wastes"];
  for (let i = 0; library.length < 99; i++) library.push(pad[i % pad.length]);
  const deck = { id: o.id ?? o.name, name: o.name, colors: o.colors, status: "complete", commanderNames: [o.commander], commanders: [{ name: o.commander, count: 1 }], categories: [] } as unknown as Deck;
  // A fixed seed: its own shuffles (fetches, tutors) are the same every game until the game itself differs.
  return new Player(deck, cards, 7919 * seat, scripts, { table, seat, policy: o.policy, fixed: library });
}

/** One game at a table: our deck in the first seat, then the fixed opponents in order. */
export function playTable(deck: Deck, cards: Cards, seed: number, scripts: Record<string, string>, opponents: OpponentSpec[], turns = 12, seat: number | "rotate" = 1): GameResult {
  const table = new Table(false);
  // Our seat in the turn order (1 = first): fixed, or rotating with the seed so every seat gets the same share.
  const n = opponents.length + 1;
  table.before = (seat === "rotate" ? (seed - 1) % n : Math.min(n, Math.max(1, seat)) - 1);
  table.players.push(new Player(deck, cards, seed, scripts, { table }));
  opponents.forEach((o, i) => table.players.push(opponentSeat(o, cards, scripts, table, i + 1)));
  return table.play(turns);
}

/** Play `games` goldfish games of a deck, each from its own seed. */
export function goldfish(deck: Deck, cards: Cards, games = 10, opts: GoldfishOptions = {}): GameResult[] {
  const out: GameResult[] = [];
  const base = opts.seed ?? 1;
  for (let i = 0; i < games; i++) out.push(new Game(deck, cards, base + i, opts.scripts).play(opts.turns ?? 6));
  return out;
}

/** Play `games` games at the table with the fixed opponents. */
export function atTable(deck: Deck, cards: Cards, opponents: OpponentSpec[], games = 10, opts: GoldfishOptions = {}): GameResult[] {
  const out: GameResult[] = [];
  const base = opts.seed ?? 1;
  for (let i = 0; i < games; i++) out.push(playTable(deck, cards, base + i, opts.scripts ?? {}, opponents, opts.turns ?? 12, opts.seat ?? "rotate"));
  return out;
}
