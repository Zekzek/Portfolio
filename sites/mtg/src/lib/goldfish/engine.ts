// Goldfish games: one player, no opponents' cards, a few turns. The player is a set of plain heuristics:
// keep a sensible hand, play the land that does the most, ramp early, spend the mana, attack an empty board.
// Every choice it makes with alternatives is written to the turn log, so the log can be checked by hand.
import type { Cards, Deck } from "../types.ts";
import { ANY, colorsOf, costText, costValue, maxX, pay, potential, type Color, type Cost, type ManaAbility, type Source } from "./mana.ts";
import { BASIC_TYPES, model, type Opp, type Amount, type CardFilter, type Effect, type LandFilter, type LandModel, type Model } from "./tagger.ts";
import { forgeModel } from "./forge.ts";

// of: the card whose adventure/omen half this is; prepFrom: the prepared creature (its uid) whose spell copy this is
export interface GameCard { uid: number; name: string; m: Model; of?: GameCard; prepFrom?: number }

interface Perm {
  uid: number;
  card: GameCard;
  tapped: boolean;
  sick: boolean;
  token?: "Treasure" | "Gold" | "Lander" | "creature" | "stolen" | "rock";
  borrowed?: boolean; // stolen until end of turn
  power: number;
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
  if (m.landfall.length) t.push("landfall");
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
}

export interface GoldfishOptions { turns?: number; seed?: number; scripts?: Record<string, string> }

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

export class Game {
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
  log: string[] = [];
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

  /** `scripts`: Forge rules scripts by card name (MTG/DeckSite/data/forge_scripts.json); cards without one are read from oracle text. */
  constructor(deck: Deck, cards: Cards, seed: number, scripts: Record<string, string> = {}) {
    this.seed = seed;
    this.random = rng(seed);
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
  private say(line: string) { this.log.push(line); }
  private ev(k: string, n = 1) { this.events[k] = (this.events[k] ?? 0) + n; }
  private shuffle() {
    const a = this.library;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
  }
  private draw(n = 1, why = "") {
    const got: string[] = [];
    for (let i = 0; i < n && this.library.length; i++) {
      const c = this.library.shift()!;
      this.hand.push(c);
      got.push(c.name);
    }
    if (got.length) this.say(`${why || "Draw"}: ${got.join(", ")}`);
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
    const big = this.statics().bigTreasure;
    for (const p of this.bf) {
      if (p.tapped) continue;
      if (p.asLand) {
        const a = p.asLand.ability;
        if (!a) continue;
        const ability = p.chosen ? { ...a, out: [p.chosen] } : a;
        const keep = a.cost ? 1.5 : ability.out[0].length >= 5 ? 2 : ability.out[0].length > 1 ? 1 : 0;
        out.push({ id: String(p.uid), label: p.card.name, ability, keep });
      } else if (p.token === "Treasure" || p.token === "Gold") {
        out.push({ id: String(p.uid), label: p.token, ability: big ? { ...p.card.m.mana!, out: [ANY, ANY] } : p.card.m.mana!, keep: 10 });
      } else if (p.card.m.mana && !(this.isCreature(p) && p.sick && !this.has(p, "Haste"))) {
        out.push({ id: String(p.uid), label: p.card.name, ability: p.card.m.mana, keep: p.card.m.mana.cost ? 3 : 0.5 });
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
    return cost;
  }

  private spend(payment: { used: Source[]; leftover: Color[][] }, cost: Cost) {
    const used = new Set(payment.used.map((s) => s.id));
    if (this.bf.some((p) => used.has(String(p.uid)) && p.card.m.manaCascade)) this.pendingCascade = true;
    const poolUsed = new Set(payment.used.filter((s) => s.floating).map((s) => Number(s.id.slice(5))));
    this.pool = this.pool.filter((_, i) => !poolUsed.has(i));
    for (const p of [...this.bf]) {
      if (!used.has(String(p.uid))) continue;
      if (p.token === "Treasure" || p.token === "Gold") this.bf = this.bf.filter((q) => q !== p);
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
    if (m.hold || m.types.includes("Land")) return null;
    const permanent = !m.types.includes("Instant") && !m.types.includes("Sorcery");
    if (permanent && this.statics().noPermanents) return null;
    if (m.spell.some((e) => e.k === "flicker") && !this.flickerTargets(1).length) return null;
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
    return v;
  }

  /** The best cast now, looking one more cast ahead so two cheap spells can beat one expensive one. */
  private chooseSpell(mode: "main" | "eot"): { card: GameCard; fromCommand: boolean; cost: Cost; x: number; others: string[] } | null {
    const cands = [
      ...this.hand.map((c) => ({ card: c, fromCommand: false })),
      // An adventure or omen card's spell half (Swift End, Coil and Catch).
      ...this.hand.filter((c) => c.m.alt).map((c) => ({ card: { uid: c.uid, name: c.m.alt!.name, m: c.m.alt!, of: c }, fromCommand: false })),
      ...this.command.map((c) => ({ card: c, fromCommand: true })),
      // A prepared creature's spell, cast as a copy (Codie, Ravenous Codex copies it again).
      ...this.bf.filter((p) => p.prepared && p.card.m.prepare).map((p) => ({ card: { uid: p.uid, name: p.card.m.prepare!.name, m: p.card.m.prepare!, prepFrom: p.uid }, fromCommand: false })),
    ]
      .filter((o) => (mode === "eot" ? o.card.m.types.includes("Instant") : !o.card.m.types.includes("Instant") || o.card.m.role !== "draw"))
      .filter((o) => this.canGive(o.card))
      .map((o) => ({ ...o, how: this.castable(o.card, o.fromCommand) }))
      .filter((o) => o.how);
    if (!cands.length) return null;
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
    const pick = cands[best!.i];
    return { card: pick.card, fromCommand: pick.fromCommand, cost: pick.how!.cost, x: pick.how!.x, others: cands.filter((_, i) => i !== best!.i).map((o) => o.card.name) };
  }

  private cast(card: GameCard, fromCommand: boolean, cost: Cost, x: number, others: string[], free = false) {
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
    }
    this.castThisTurn.push(card.name);
    const how = free ? "free" : `${costText(cost)}${x ? ` (X=${x})` : ""} with ${paid.join(", ") || "floating mana"}`;
    this.say(`Cast ${card.name}${card.prepFrom != null ? ` (prepared, from ${this.bf.find((q) => q.uid === card.prepFrom)?.card.name ?? "?"})` : ""}${fromCommand ? " (commander)" : ""}${card.m.idle ? " (no effect in a goldfish)" : ""} for ${how}${others.length ? `; also castable: ${[...new Set(others)].join(", ")}` : ""}`);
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

  private cascade(card: GameCard, spellsOnly = false) {
    const exiled: GameCard[] = [];
    while (this.library.length) {
      const c = this.library.shift()!;
      exiled.push(c);
      const kind = spellsOnly ? c.m.types.includes("Instant") || c.m.types.includes("Sorcery") : !c.m.types.includes("Land");
      if (kind && c.m.mv < card.m.mv) {
        exiled.pop();
        const permanent = !c.m.types.includes("Instant") && !c.m.types.includes("Sorcery");
        const ok = !c.m.hold && !(permanent && this.statics().noPermanents) && !c.m.cost.x;
        this.say(`  ${spellsOnly ? "Codie exiles until" : "Cascade into"} ${c.name}${ok ? "" : ` (not cast: ${c.m.hold ?? "can't"})`}`);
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
    const p: Perm = { uid: card.uid, card, tapped, sick: true, power: m.power };
    this.bf.push(p);
    if (m.entersPrepared) this.setPrepared(p, "enters prepared");
    this.resolve(m.etb, card.name);
    if (this.isCreature(p)) this.creatureEntered(p);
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

  /** A creature's power right now: printed or counted, plus lords and Equipment. */
  private powerOf(p: Perm): number {
    const m = p.card.m;
    let pw = p.power;
    if (m.powerFrom) pw = m.powerFrom.startsWith("+") ? p.power + this.count(m.powerFrom.slice(1), m.name) : this.count(m.powerFrom, m.name);
    for (const q of this.bf) {
      for (const pump of q.card.m.pumps ?? []) {
        if (pump.other && q === p) continue;
        if (pump.affected === "Creature" || m.subtypes.includes(pump.affected) || m.subtypes.includes("Shapeshifter")) pw += pump.power;
      }
      if (q.attachedTo === p.uid) pw += q.card.m.equipPower ?? 0;
    }
    return pw;
  }

  /** Haste or double strike: printed, from a lord (Thrumming Hivepool), or from Equipment. */
  private has(p: Perm, kw: "Haste" | "Double Strike" | "Lifelink"): boolean {
    const m = p.card.m;
    if (kw === "Haste" ? m.haste || p.borrowed : kw === "Lifelink" ? m.lifelink : m.doubleStrike) return true;
    return this.bf.some((q) =>
      (q.attachedTo === p.uid && q.card.m.equipKeywords?.includes(kw)) ||
      (q.card.m.pumps ?? []).some((pump) => pump.keywords?.includes(kw) && (pump.affected === "Creature" || m.subtypes.includes(pump.affected) || m.subtypes.includes("Shapeshifter"))));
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
    if (p) p.power += 1;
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
    }
  }

  /** Steal an opponent's mana rock or dork (what's assumed to be across the table early on). */
  private steal(n: number, what: Opp[], until: "eot" | "permanent", give: boolean, from: string) {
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
      if (until === "eot") { p.borrowed = true; p.sick = false; }
      this.ev(until === "eot" ? "borrow" : "steal");
      this.say(`  ${from}: ${until === "eot" ? "borrows" : "steals"} ${p.card.name}${until === "eot" ? " until end of turn" : ""}${gave}`);
    }
  }

  private copyOpp(n: number, what: Opp[], from: string) {
    for (let i = 0; i < n; i++) {
      const p = this.oppPiece(what.includes("rock") ? "rock" : "dork");
      this.ev("copy");
      this.say(`  ${from}: a token copy of ${p.card.name}`);
    }
  }

  private oppPiece(kind: Opp): Perm {
    const m = kind === "rock" ? OPP_ROCK : OPP_DORK;
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, tapped: false, sick: true, token: "stolen", power: m.power };
    this.bf.push(p);
    if (kind === "dork") this.creatureEntered(p);
    return p;
  }

  /** What we'd hand over in an exchange: a token first (a Treasure for a rock, a creature token for a dork), then
   *  our weakest creature that isn't a commander. Lands aren't offered. */
  private giveAway(what: Opp[]): { kind: Opp; name: string } | null {
    const offer = (p: Perm) => !p.asLand && !this.commanderTurn.hasOwnProperty(p.card.name) && !p.borrowed;
    const art = what.includes("rock") ? this.bf.filter((p) => offer(p) && (p.token === "Treasure" || p.token === "Gold" || p.token === "Lander" || (p.card.m.types.includes("Artifact") && !p.card.m.mana && !p.token))) : [];
    const crt = what.includes("dork") ? this.bf.filter((p) => offer(p) && this.isCreature(p) && p.token !== "stolen").sort((a, b) => Number(!!b.token) - Number(!!a.token) || this.powerOf(a) - this.powerOf(b)) : [];
    const pick = art[0] ? { p: art[0], kind: "rock" as Opp } : crt[0] ? { p: crt[0], kind: "dork" as Opp } : null;
    if (!pick) return null;
    this.bf = this.bf.filter((q) => q !== pick.p);
    for (const q of this.bf) if (q.attachedTo === pick.p.uid) q.attachedTo = undefined;
    if (!pick.p.token) this.given.push(pick.p.card);
    return { kind: pick.kind, name: pick.p.card.name };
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
            this.bf.push({ uid: ++this.uid + 100000, card: { uid: this.uid, name: e.name, m }, tapped: false, sick: true, token: "rock", power: 0 });
          }
          this.say(`  ${from}: ${n} ${e.name} token${n > 1 ? "s" : ""}`);
          break;
        }
        case "wipeAt20": {
          if (!src || this.powerOf(src) !== 20) break;
          const others = this.bf.filter((p) => p !== src && this.isCreature(p));
          this.bf = this.bf.filter((p) => !others.includes(p));
          for (const p of others) if (!p.token) this.graveyard.push(p.card);
          this.say(`  ${from}: power is exactly 20, so all other creatures are destroyed (${others.length})`);
          break;
        }
        case "steal": this.steal(e.n, e.what, e.until, !!e.give, from); break;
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
            const t = this.token("creature", e.type, e.power, e.toughness);
            t.tapped = !!e.tapped;
            this.ev("tokens");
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
            this.bf = this.bf.filter((p) => p !== l);
            this.graveyard.push(l.card);
            this.say(`  Sacrifice ${l.card.name}`);
            this.toYard([l.card]);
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

  private token(kind: "Treasure" | "Gold" | "Lander" | "creature", type = "", power = 0, toughness = 0): Perm {
    const m = kind === "Treasure" ? TREASURE : kind === "Gold" ? GOLD : kind === "Lander" ? LANDER : { ...blankModel(`${type} token`, null), types: ["Creature"], subtypes: [type], power, toughness };
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, tapped: false, sick: true, token: kind, power };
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
    const mana = potential(this.sources()) + 1;
    const rank = (c: GameCard) => (this.scores[c.name] ?? 0) * 10 + (c.m.role === "ramp" ? 5 : 0) + (dest === "hand" && c.m.mv <= mana ? 3 : 0) + c.m.mv;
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
    if (s.fromGraveyard) for (const c of this.graveyard) if (c.m.land) out.push({ card: c, land: c.m.land, from: "graveyard", mdfc: false });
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
      const variants: { untapped: boolean; life: number }[] = t === "pay" ? [{ untapped: true, life: (o.land.tapped as { life: number }).life }, { untapped: false, life: 0 }] : [{ untapped: t === "no" && !(f && f.tapped), life: 0 }];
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
    const p: Perm = { uid: card.uid, card, tapped, sick: false, power: 0, asLand: land, chosen: face ?? this.pathwayFace(land) };
    if (fetched) p.tapped = tapped;
    this.bf.push(p);
    this.ev("lands");
    if (card.m.land === land && card.m.etb.length) this.resolve(card.m.etb, card.name, 0, p);
    this.landfall(p);
    if (land.bounce) this.resolve([{ k: "bounceLand" }], card.name);
    // Fetch lands: crack now (thins the deck, triggers landfall again).
    const f = land.fetch;
    if (f && (f.onEnter || (!f.cost.generic && !f.cost.pips.length))) this.crack(p);
  }

  /** Cards just put into our graveyard: land cards among them trigger The Gitrog Monster. */
  private toYard(cards: GameCard[]) {
    if (!cards.some((c) => c.m.land)) return;
    for (const p of [...this.bf]) if (p.card.m.landToYard?.length && !p.token) this.resolve(p.card.m.landToYard, `${p.card.name} (land to graveyard)`);
  }

  private crack(p: Perm) {
    const f = p.asLand!.fetch!;
    this.bf = this.bf.filter((q) => q !== p);
    this.graveyard.push(p.card);
    this.life -= f.life;
    this.say(`  Crack ${p.card.name}${f.life ? ` (pay ${f.life} life)` : ""}`);
    this.toYard([p.card]);
    this.fetch(f.n, f.filter, "battlefield", f.tapped, p.card.name);
  }

  private landfall(p: Perm) {
    for (const q of [...this.bf]) {
      if (q.card.m.landfall.length && !q.token) this.ev("landfall");
      if (q.card.m.landfall.length && !q.token) this.resolve(q.card.m.landfall, `${q.card.name} (landfall)`);
    }
    void p;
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
        if (tutors && !eot) continue; // tutor with what's left at end of turn
        const pm = pay(this.sources().filter((s) => !(a.tap && s.id === String(p.uid))), a.cost);
        if (!pm) continue;
        const what = a.label.includes(": ") ? a.label.split(": ").slice(1).join(": ") : a.label;
        this.say(`Activate ${p.card.name}${costValue(a.cost) ? ` for ${costText(a.cost)}` : ""}: ${what}`);
        this.spend(pm, a.cost);
        if (a.tap) p.tapped = true;
        if (a.sacSelf) {
          this.bf = this.bf.filter((q) => q !== p);
          if (!p.token) this.graveyard.push(p.card);
        }
        if (a.sacCreature) {
          const t = this.bf.find((q) => q.token === "creature")!;
          this.bf = this.bf.filter((q) => q !== t);
          this.say(`  Sacrifice ${t.card.name}`);
        }
        this.resolve(a.effects, p.card.name);
        if (a.sacSelf && p.card.m.dies?.length) this.resolve(p.card.m.dies, `${p.card.name} dies`);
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
      const s = this.chooseSpell("main");
      if (s) { this.cast(s.card, s.fromCommand, s.cost, s.x, s.others); continue; }
      if (label === "main 1" && this.equip()) continue;
      if (label === "main 2" && this.activate(false)) continue;
      break;
    }
    this.pool = [];
  }

  private combat() {
    const attackers = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana);
    if (!attackers.length) return;
    const dmg = attackers.reduce((n, p) => n + this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), 0);
    for (const p of attackers) p.tapped = true;
    this.damage += dmg;
    this.say(`Attack with ${summarize(attackers.map((p) => p.card.name))} for ${dmg}`);
    // Lifelink: each creature's damage is its own life gain.
    for (const p of attackers) if (this.has(p, "Lifelink")) this.gainLife(this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), `${p.card.name} (lifelink)`);
    for (const p of attackers) if (p.card.m.attack.length) this.resolve(p.card.m.attack, `${p.card.name} attacks`);
    for (const e of [...this.bf]) {
      const carrier = attackers.find((a) => a.uid === e.attachedTo);
      if (e.card.m.equippedAttack?.length && carrier) this.resolve(e.card.m.equippedAttack, `${carrier.card.name} (with ${e.card.name})`);
    }
    for (const p of [...this.bf]) if (p.card.m.attackYou.length && !p.token) this.resolve(p.card.m.attackYou, `${p.card.name} (you attack)`);
    for (const p of attackers) if (p.card.m.combatDamage.length) this.resolve(p.card.m.combatDamage, `${p.card.name} hits`);
    for (const p of [...this.bf]) if (p.card.m.damageYou.length && !p.token) this.resolve(p.card.m.damageYou, `${p.card.name} (creatures hit)`);
  }

  private endOfTurn() {
    const back = this.bf.filter((p) => p.borrowed);
    if (back.length) {
      this.bf = this.bf.filter((p) => !p.borrowed);
      this.say(`${summarize(back.map((p) => p.card.name))} ${back.length > 1 ? "go" : "goes"} back to ${back.length > 1 ? "their owners" : "its owner"}`);
    }
    for (const p of [...this.bf]) if (p.card.m.endStep.length && !p.token) this.resolve(p.card.m.endStep, `${p.card.name} (end step)`);
    if (this.delayedReturn.length) {
      const back = this.delayedReturn;
      this.delayedReturn = [];
      this.say(`${summarize(back.map((c) => c.name))} come${back.length > 1 ? "" : "s"} back`);
      for (const c of back) this.enter(c);
    }
    while (this.hand.length > 7) {
      const w = this.worstInHand()!;
      this.hand = this.hand.filter((c) => c !== w);
      this.graveyard.push(w);
      this.say(`Discard to hand size: ${w.name}`);
      this.toYard([w]);
    }
    // Opponents' turns: instants and abilities with the mana left untapped.
    let guard = 0;
    while (guard++ < 20) {
      const s = this.chooseSpell("eot");
      if (s) { this.say("(on an opponent's turn)"); this.cast(s.card, s.fromCommand, s.cost, s.x, s.others); continue; }
      if (this.activate(true)) continue;
      break;
    }
    this.pool = [];
  }

  /** Why a card is still in hand: held, can't be cast (Codie), or its cost; for an adventure/omen card, its spell half's. */
  private heldWhy(c: GameCard): string {
    const m = c.m;
    if (m.alt && (this.statics().noPermanents || m.hold)) return m.alt.hold ?? costText(this.costOf({ uid: c.uid, name: m.alt.name, m: m.alt }));
    if (m.hold) return m.hold;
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
  play(turns = 6): GameResult {
    const turnLogs: TurnLog[] = [];
    const { mulligans, opening, bottomed, why: mulliganWhy } = this.mulligan();
    const kept = this.hand.map((c) => c.name);
    let finalHand: { name: string; why: string }[] = [];
    for (this.turn = 1; this.turn <= turns; this.turn++) {
      this.log = [];
      this.spent = 0;
      this.gained = 0;
      this.events = {};
      this.landsPlayed = 0;
      this.castThisTurn = [];
      this.creatureEntersCount.clear();
      const damageBefore = this.damage;
      for (const p of this.bf) { p.tapped = false; p.sick = false; }
      for (const p of [...this.bf]) if (p.card.m.upkeep.length && !p.token) this.resolve(p.card.m.upkeep, `${p.card.name} (upkeep)`);
      // Multiplayer: the first player draws on turn 1 too (CR 103.8).
      this.draw(1);
      if (this.statics().fromTop && this.library[0]) this.say(`Top of library (revealed): ${this.library[0].name}`);
      this.main("main 1");
      this.combat();
      this.main("main 2");
      const allowed = 1 + this.statics().extraLands;
      const played = this.landsPlayed;
      if (played < allowed && !this.landOptions().length) this.say(`Missed land drop${allowed > 1 ? "s" : ""} (${played}/${allowed})`);
      const held = this.hand.filter((c) => !c.m.land && !c.m.backLand).map((c) => ({ name: c.name, why: this.heldWhy(c) }));
      finalHand = held;
      const stuck = held.map((h) => `${h.name} (${h.why})`);
      const cmd = this.command.map((c) => `${c.name} ${costText(this.costOf(c, true))}`);
      this.endOfTurn();
      if (stuck.length || cmd.length) this.say(`Not cast: ${[...stuck, ...cmd.map((c) => `${c} in command zone`)].join(", ")}`);
      this.checkZones();
      const untapped = this.everythingUntapped();
      const mana = potential(untapped);
      const unaffordable = this.unaffordable(untapped, mana);
      if (unaffordable.length) this.say(`Can't afford with next turn's ${mana} mana: ${unaffordable.map((u) => `${u.name} ${u.cost}${u.why === "colors" ? " (colours)" : ""}`).join(", ")}`);
      turnLogs.push({
        turn: this.turn, lines: this.log, lands: this.lands().length, mana, spent: this.spent, gained: this.gained, cast: this.castThisTurn,
        landPlayed: played, landAllowed: allowed, damage: this.damage - damageBefore, hand: this.hand.length,
        board: this.snapshot(), unaffordable, events: { ...this.events, spells: this.castThisTurn.length },
      });
    }
    return {
      seed: this.seed, mulligans, mulliganWhy, opening, kept, bottomed, turns: turnLogs, commanderTurn: this.commanderTurn,
      damage: this.damage, life: this.life, unmodelled: this.unmodelled, finalHand, oracleOnly: this.oracleOnly,
    };
  }

  /** Spells in hand that these sources can't pay for (an adventure/omen card counts if neither half can be paid). */
  private unaffordable(src: Source[], mana: number): TurnLog["unaffordable"] {
    const out: TurnLog["unaffordable"] = [];
    for (const c of this.hand) {
      if (c.m.land || c.m.hold) continue;
      const halves = [c.m, c.m.alt].filter((m): m is Model => !!m && !m.hold)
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
      name: p.card.name, kind: p.token === "stolen" ? "stolen" : p.token ? "token" : "card", subtypes: p.card.m.subtypes,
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
    const ids = [...this.library, ...this.hand, ...this.graveyard, ...this.exile, ...this.command, ...this.given, ...this.bf.filter((p) => !p.token).map((p) => p.card)].map((c) => c.uid);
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

/** Play `games` goldfish games of a deck, each from its own seed. */
export function goldfish(deck: Deck, cards: Cards, games = 10, opts: GoldfishOptions = {}): GameResult[] {
  const out: GameResult[] = [];
  const base = opts.seed ?? 1;
  for (let i = 0; i < games; i++) out.push(new Game(deck, cards, base + i, opts.scripts).play(opts.turns ?? 6));
  return out;
}
