// Goldfish games: a table of players, each a set of plain heuristics: keep a sensible hand, play the land that
// does the most, ramp early, spend the mana, attack. Alone (a goldfish game) nothing is blocked, countered or
// removed. At a table (playTable) the other seats are fixed opponents (MTG/Goldfish/opponents): the same cards in
// the same order every game, deciding by the same rules every time, so their play changes only when the game does.
// Every choice with alternatives is written to the turn log, so the log can be checked by hand.
import type { Cards, Deck } from "../types.ts";
import { ANY, colorsOf, costText, costValue, maxX, pay, potential, type Color, type Cost, type ManaAbility, type Source } from "./mana.ts";
import { BASIC_TYPES, interactive, model, type Opp, type Activated, type Amount, type CardFilter, type Effect, type GenStatic, type GenTrigger, type LandFilter, type LandModel, type Model, type TargetSpec, type Way } from "./tagger.ts";
import { CARD_TYPES, readsAmount } from "./filters.ts";
import { forgeModel } from "./forge.ts";

// of: the card whose adventure/omen half this is; prepFrom: the prepared creature (its uid) whose spell copy this is
export // way: cast another way (flashback, offspring...), of the card `base`; times: how often strive is paid.
interface GameCard { uid: number; name: string; m: Model; of?: GameCard; prepFrom?: number; way?: Way; base?: GameCard; times?: number }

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
  attacking?: boolean; // in the combat going on
  tempKw?: string[]; // keywords until end of turn ("gains deathtouch until end of turn")
  anim?: { power: number; toughness: number; types: string[]; keywords: string[]; eot: boolean }; // Animate (Firdoch Core)
  goadedBy?: Player; // goaded by an effect, until that player's next turn
  unblockableBy?: Player; // can't be blocked until that player's next turn (Sly Instigator)
  goadDraw?: Player; // that player draws when it deals combat damage to a player, until their next turn (Kang Dynasty)
  attackDraw?: Player; // that player draws when it attacks one of their opponents this turn (Maeve, Insidious Singer)
  blocking?: boolean;
  castFrom?: string; // the zone its spell was cast from ("Hand", "Graveyard", "Command", "Exile")
  enteredFrom?: string; // the zone it entered the battlefield from
  exerted?: boolean; // doesn't untap during our next untap step (Combat Celebrant)
  lore?: number; // a Saga's chapter so far
  attackedThisTurn?: Player[];
  usedImpulse?: boolean; // its "exile the top card" ability this turn
  bounceAtEnd?: boolean; // back to its owner's hand at the end step (Alora)
  asLand?: LandModel; // a land (or an MDFC played as its land face)
  chosen?: Color[]; // a pathway's face
  level?: number;
  attachedTo?: number; // an Equipment or Aura: the creature it's on (on any battlefield)
  front?: GameCard; // the card itself, while this shows its other face
  exileIfLeaves?: boolean; // unearthed, or cast with disturb
  exileAtEnd?: boolean; // exiled at the next end step (unearth, warp, Twinflame's copies)
  warped?: boolean; // ...and castable from exile later
  onPlayer?: Player; // a Curse: the player it's on
  goadWhile?: Perm; // goaded for as long as its controller has this (Kang)
  sacEnd?: boolean; // a token sacrificed at its controller's end step (Lightning Rager)
  marks?: Record<string, number>; // counters that aren't +1/+1 or loyalty (Door of Destinies' charge)
  prepared?: boolean; // a prepare creature whose spell can be cast as a copy
  flickering?: boolean; // exiled to return (Planar Incision): a commander isn't moved to the command zone
  shield?: { tapped: boolean; counter: boolean; from: string; treasure?: boolean }[];
  mirrored?: { card: GameCard; owner: Player }[]; // Mirror of Life Trapping: the card it holds // "when this dies, return it" until end of turn (Undying Malice)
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

/** Something that happened in the game, as Forge's trigger modes see it. Every action announces one (Table.fire),
 *  and every trigger written in a card's script is matched against it by its own filters. */
type GameEvent =
  | { kind: "zone"; perm?: Perm; card: GameCard; ctl: Player; from: string; to: string } // ChangesZone
  | { kind: "zoneAll"; cards: GameCard[]; owner: Player; from: string; to: string } // ChangesZoneAll
  | { kind: "phase"; phase: string; player: Player } // Phase
  | { kind: "attacks"; attacker: Perm; ctl: Player; defender?: Player } // Attacks
  | { kind: "declared"; attackers: Perm[]; ctl: Player; defender?: Player } // AttackersDeclared
  | { kind: "damage"; source?: Perm; ctl?: Player; target: Thing; amount: number; combat: boolean } // DamageDone
  | { kind: "damageOnce"; sources: Perm[]; ctl: Player; target: Thing; amount: number; combat: boolean } // DamageDoneOnce
  | { kind: "cast"; m: Model; card: GameCard; caster: Player } // SpellCast
  | { kind: "sac"; perm: Perm; ctl: Player } // Sacrificed
  | { kind: "life"; player: Player; amount: number } // LifeGained
  | { kind: "draw"; player: Player; card: GameCard }; // Drawn

/** What a "Valid..." filter is checked against: a permanent, a card in some zone, a spell, or a player.
 *  `ghost` is the opponent a goldfish game attacks (no seat, but still "a player" and "an opponent"). */
interface Thing { perm?: Perm; card?: GameCard; m?: Model; ctl?: Player; owner?: Player; player?: Player; ghost?: boolean }
/** A static ability in play (on `h`, controlled by `c`) that reaches some permanent. */
interface StaticHit { h: Perm; c: Player; s: GenStatic }

// Subtypes that aren't creature types, so changeling and "every creature type" don't give them.
const OTHER_SUBTYPES = new Set(["Plains", "Island", "Swamp", "Mountain", "Forest", "Desert", "Gate", "Cave", "Locus", "Lair", "Mine", "Tower", "Sphere", "Town", "Planet",
  "Equipment", "Vehicle", "Spacecraft", "Fortification", "Contraption", "Treasure", "Food", "Clue", "Blood", "Gold", "Map", "Powerstone", "Junk", "Lander",
  "Aura", "Saga", "Class", "Curse", "Shrine", "Cartouche", "Background", "Role", "Rune", "Case", "Room", "Adventure", "Arcane", "Lesson", "Trap", "Omen"]);
const COLOR_WORD: Record<string, Color> = { White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" };

/** Filter terms the rules met and couldn't read (for tests and checks). */
export const UNREAD = new Set<string>();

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
  allTypes?: boolean; // every creature type (changeling, Maskwood Nexus)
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
  if (m.equip || m.pumps?.length || m.doubleStrike || m.etbCounters) return false;
  if (m.types.includes("Creature") && m.canAttack && (m.power > 0 || m.powerFrom)) return false;
  return !m.ignored.length || IDLE_TEXT.test(text);
}

/** Seeded random numbers (mulberry32), so a game can be replayed. */
/** "At the beginning of each end step, create X tokens, where X is what was exiled this turn" (Vren). */
function exileEngine(t: GenTrigger): boolean {
  return t.mode === "Phase" && t.p.Phase === "End of Turn" && !t.p.ValidPlayer && t.effects.some((e) => e.k === "token" && typeof e.n === "string" && /^Count\$ThisTurnEntered_Exile_/.test(e.n));
}

/** Two costs paid together. */
function addCost(a: Cost, b: Cost): Cost { return { generic: a.generic + b.generic, pips: [...a.pips, ...b.pips], x: a.x + b.x }; }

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

const MAX_TREASURES = 200; // on one player's board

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
  chosenTypeName?: string; // the deck's main creature type ("choose a creature type")
  private castingFrom?: string;
  private saving?: Perm; // the creature a "when this dies, return it" instant is cast for (trySave) // the zone of the permanent spell resolving now
  playable: GameCard[] = []; // exiled cards we may play this turn (Tavern Brawler, Professional Face-Breaker)
  combatNo = 1; // which combat phase of the turn this is
  bonusLands = 0; // additional land drops this turn (Sword of Forge and Frontier)
  poison = 0;
  trigCard?: { card: GameCard; owner: Player }; // the card a table trigger is about (Zask: the Insect that died)
  trigPerm?: Perm; // the permanent a trigger is about ("attach it to that creature")
  trigPlayer?: Player; // the player a trigger is about: whose turn it is, who was dealt damage, who drew
  trigCtl?: Player; // who's attacking, for an attack trigger
  private lastTarget?: Perm; // what this effect's earlier step targeted ("goad target creature. It can't block")
  private phaseNow = "";
  private asking?: Model; // the card that's targeting or dealing damage, for protection
  private scoring = false; // weighing a spell we haven't paid for yet
  private kicked = false; // the spell resolving was kicked
  private strives = 0; // extra targets paid for with strive
  private enterX = 0; // X, for the permanent entering
  private warped: GameCard[] = []; // in exile, castable (warp)
  private rebounding: GameCard[] = []; // in exile, cast free next upkeep
  private lateCombats = 0; // extra combats due after the second main phase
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
  drawnThisTurn = 0;
  spellsCast = new Set<string>(); // every spell we cast this game, on anyone's turn (fogs and counterspells too)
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
    this.chosenTypeName = chosenType;
    const models = new Map<string, Model>();
    const make = (name: string): GameCard => {
      if (!models.has(name)) {
        const card = cards[name];
        const base = card ? model(card, { chosenType }) : blankModel(name, null);
        const script = scripts[name];
        const m: Model = card && script ? forgeModel(script, base, (card.produced_mana ?? []) as Color[], { chosenType, scriptOf: (n) => scripts[n] }) : { ...base, source: "oracle" };
        // A board wipe would only kill our own creatures. (Pestilence's ability has its own rules: Player.damageAll.)
        if (!m.hold && !m.damageAll && card && !m.types.includes("Creature") && /(?:All|each) creatures? get -|Destroy all (?:creatures|nonland)|damage to each creature/.test(card.oracle_text ?? "")) m.hold = "board wipe";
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
    if (m.aura) return !this.auraTarget(m);
    if (m.curseEquip) return this.table.solo || !this.opps.some((q) => q.creatures().length);
    if (!m.hold) return false;
    if (this.table.solo) return true;
    return !interactive(m) || m.spell.some((e) => e.k === "counter");
  }
  /** What an Aura goes on: a curse on an opponent or their best creature, anything else on our best creature. */
  private auraTarget(m: Model): { perm?: Perm; player?: Player } | null {
    if (m.auraOpp) {
      if (this.table.solo) return null;
      if (m.aura === "player") { const q = [...this.opps].sort((a, b) => this.threat(b) - this.threat(a))[0]; return q ? { player: q } : null; }
      const t = this.opps.flatMap((q) => q.creatures().filter((x) => q.permValue(x) >= 2 && !this.kw(x, "Hexproof") && !this.kw(x, "Shroud") && !this.protectedFrom(x, { m }))).sort((a, b) => this.ctl(b).permValue(b) - this.ctl(a).permValue(a))[0];
      return t ? { perm: t } : null;
    }
    const t = this.bestOwn(this.bf);
    return t ? { perm: t } : null;
  }
  private shuffle() {
    const a = this.library;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
  }
  private draw(n = 1, why = "") {
    const got: GameCard[] = [];
    for (let i = 0; i < n; i++) {
      if (this.dredge()) continue;
      if (!this.library.length) { if (!this.table.solo) this.decked = true; break; }
      const c = this.library.shift()!;
      this.hand.push(c);
      got.push(c);
    }
    if (got.length) this.say(`${why || "Draw"}: ${got.map((c) => c.name).join(", ")}`);
    if (!this.table.solo) for (let i = 0; i < got.length; i++) this.table.emit("draw", this, {});
    for (const c of got) { this.drawnThisTurn++; this.table.fire({ kind: "draw", player: this, card: c }); }
  }
  /** Dredge instead of drawing, when cards in the graveyard are worth having (Zask) and the library can spare them. */
  private dredge(): boolean {
    const c = this.graveyard.filter((x) => x.m.dredge && this.library.length >= x.m.dredge + 20).sort((a, b) => b.m.dredge! - a.m.dredge!)[0];
    if (!c || !(this.statics().fromGraveyard || this.bf.some((p) => p.card.m.castFromYard?.length || p.card.m.reanimateMilled))) return false;
    this.graveyard = this.graveyard.filter((x) => x !== c);
    this.hand.push(c);
    this.say(`Dredge ${c.m.dredge}: ${c.name} back to hand`);
    this.resolve([{ k: "mill", n: c.m.dredge! }], `${c.name} (dredge)`);
    return true;
  }
  /** Recover: when a creature of ours dies, pay to return this card to hand, or it's exiled. */
  private recover() {
    for (const c of this.graveyard.filter((x) => x.m.recover)) {
      const pm = pay(this.sources(), c.m.recover!);
      this.graveyard = this.graveyard.filter((x) => x !== c);
      if (pm) {
        this.spend(pm, c.m.recover!);
        this.hand.push(c);
        this.say(`  Recover ${c.name} for ${costText(c.m.recover!)}: back to hand`);
      } else {
        this.exile.push(c);
        this.say(`  ${c.name} is exiled (recover not paid)`);
      }
    }
  }
  private onBattlefield(pred: (m: Model) => boolean) { return this.bf.filter((p) => pred(p.card.m)); }
  private isCreature(p: Perm) { if (p.attachedTo != null && p.card.m.reconfigure) return false; return !!p.anim?.types.includes("Creature") || p.token === "creature" || (p.card.m.types.includes("Creature") && !p.asLand); }
  private artifacts() { return this.bf.filter((p) => p.card.m.types.includes("Artifact") || p.token === "Treasure" || p.token === "Gold").length; }
  private lands() { return this.bf.filter((p) => p.asLand); }
  private landTypes(p: Perm): string[] {
    if (this.onBattlefield((m) => !!m.landsEveryType).length) return [...BASIC_TYPES];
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
        const bonus = !ability.cost && !ability.costPips && ability.out.length ? this.landBonus(p, ability.out[0]) : [];
        if (bonus.length) ability = { ...ability, out: [...ability.out, ...bonus] };
        const keep = a.cost ? 1.5 : ability.out[0].length >= 5 ? 2 : ability.out[0].length > 1 ? 1 : 0;
        out.push({ id: String(p.uid), label: p.card.name, ability, keep });
      } else if (p.token === "Treasure" || p.token === "Gold") {
        out.push({ id: String(p.uid), label: p.token, ability: big ? { ...p.card.m.mana!, out: [ANY, ANY] } : p.card.m.mana!, keep: 10 });
      } else if (p.card.m.mana && !(this.isCreature(p) && p.sick && !this.has(p, "Haste"))) {
        out.push({ id: String(p.uid), label: p.card.name, ability: p.card.m.mana, keep: p.card.m.mana.cost ? 3 : 0.5 });
      }
    }
    const grant = this.bf.flatMap((p) => (p.token || p.card.m.generic ? [] : p.card.m.grantMana ?? []));
    const generic = this.liveStatics().some((e) => e.s.grantMana);
    if (grant.length || generic) {
      for (const p of this.bf) {
        if (p.tapped || p.asLand || !this.isCreature(p) || p.card.m.mana || (p.sick && !this.has(p, "Haste"))) continue;
        const old = grant.some((t) => this.typed(p.card.m, t, { perm: p }));
        if (old || (generic && this.staticsOn(p).some((e) => e.s.grantMana))) out.push({ id: String(p.uid), label: p.card.name, ability: { cost: 0, out: [ANY] }, keep: 4 });
      }
    }
    this.pool.forEach((f, i) => out.push({ id: `pool:${i}`, label: `floating (${f.label})`, ability: { cost: 0, out: [f.slot] }, keep: -1, floating: true }));
    return out;
  }

  /** What a card costs right now: commander tax, cost reducers, affinity. */
  costOf(c: GameCard, fromCommand = false): Cost {
    const m = c.m;
    const way = c.way ? m.ways?.find((w) => w.way === c.way) : undefined;
    const printed = way && !way.extra ? way.cost : m.cost;
    const cost: Cost = { generic: printed.generic, pips: [...printed.pips], x: printed.x };
    if (way?.extra) for (let i = 0; i < (c.times ?? 1); i++) { cost.generic += way.cost.generic; cost.pips.push(...way.cost.pips); }
    if (fromCommand) cost.generic += 2 * (this.casts[c.name] ?? 0);
    const creature = m.types.includes("Creature");
    for (const p of this.bf) {
      if (p.card.m.generic) continue; // read as written (below)
      for (const r of p.card.m.reducers) {
        if (r.creature && !creature) continue;
        if (r.color && !m.colors.includes(r.color)) continue;
        if (r.subtype && !this.typed(m, r.subtype)) continue;
        if (r.colored) cost.pips = cost.pips.filter((pip, i, all) => !(pip.length === 1 && all.findIndex((q) => q.length === 1 && q[0] === pip[0]) === i));
        else cost.generic = Math.max(0, cost.generic - r.amount);
      }
    }
    if (m.affinity) {
      const n = m.affinity.toLowerCase() === "artifact" ? this.artifacts() : this.bf.filter((p) => this.isCreature(p) && this.typed(p.card.m, m.affinity!, { perm: p })).length;
      cost.generic = Math.max(0, cost.generic - n);
    }
    // Delve: exile cards from the graveyard to pay generic mana.
    if (m.delve) cost.generic = Math.max(0, cost.generic - this.graveyard.length);
    // "Costs {1} less for each creature on the battlefield" (everyone's, at a table).
    if (m.selfReduce && !m.generic) cost.generic = Math.max(0, cost.generic - (this.table.solo ? this.count(m.selfReduce, m.name) : this.table.players.filter((q) => q.alive).reduce((n, q) => n + q.count(m.selfReduce!, m.name), 0)));
    // Opponents' taxes (Grand Arbiter Augustin IV).
    if (!this.table.solo) for (const q of this.opps) for (const p of q.bf) if (p.card.m.taxOpp && !p.token && !p.card.m.generic) cost.generic += p.card.m.taxOpp;
    // Cost statics as written: ours and other players' (ReduceCost, RaiseCost), and the spell's own ("costs {1} less
    // for each creature on the battlefield").
    const spell: Thing = { m, card: c, ctl: this, owner: this };
    const own: StaticHit[] = m.generic ? (m.statics ?? []).filter((s) => s.mode === "ReduceCost" && s.p.ValidCard === "Card.Self").map((s) => ({ h: undefined as unknown as Perm, c: this, s })) : [];
    for (const e of [...this.liveStatics().filter((x) => x.s.mode === "ReduceCost" || x.s.mode === "RaiseCost"), ...own]) {
      const P = e.s.p;
      if ((P.Type && P.Type !== "Spell") || P.ValidSpell || P.ValidTarget) continue;
      const who = P.Activator ?? "You";
      if (who === "You" ? e.c !== this : who === "Opponent" ? e.c === this : false) continue;
      const self = own.includes(e);
      if (!self && P.ValidCard === "Card.Self") continue;
      if (!self && !e.c.valid(P.ValidCard ?? "Card", spell, e.h, e.c)) continue;
      if (!e.c.condOk(e)) continue;
      const n = P.Amount ? (/^\d+$/.test(P.Amount) ? Number(P.Amount) : e.c.svarValue(P.Amount, e)) : 1;
      if (e.s.mode === "RaiseCost") { cost.generic += n; continue; }
      if (P.Color) {
        // Morophon: one pip of each of these colours off.
        for (const col of P.Color.split(" ")) { const i = cost.pips.findIndex((pip) => pip.length === 1 && pip[0] === col); if (i >= 0) cost.pips.splice(i, 1); }
        if (P.IgnoreGeneric) continue;
      }
      if (!P.IgnoreGeneric || !P.Color) cost.generic = Math.max(0, cost.generic - n);
    }
    return cost;
  }

  private spend(payment: { used: Source[]; leftover: Color[][] }, cost: Cost) {
    const used = new Set(payment.used.map((s) => s.id));
    if (this.bf.some((p) => used.has(String(p.uid)) && p.card.m.manaCascade)) this.pendingCascade = true;
    const poolUsed = new Set(payment.used.filter((s) => s.floating).map((s) => Number(s.id.slice(5))));
    this.pool = this.pool.filter((_, i) => !poolUsed.has(i));
    for (const p of [...this.bf]) {
      if (!used.has(String(p.uid))) continue;
      if (p.token === "Treasure" || p.token === "Gold") { this.bf = this.bf.filter((q) => q !== p); this.table.emit("sacrificed", this, { m: p.card.m, perm: p }); this.table.fire({ kind: "sac", perm: p, ctl: this }); }
      else p.tapped = true;
    }
    for (const slot of payment.leftover) this.pool.push({ slot, label: "left over" });
    this.spent += costValue(cost);
    return payment.used.filter((s) => !s.floating).map((s) => s.label);
  }

  // ---------- casting ----------
  /** Our mana for a spell: for convoke and improvise, also creatures (that aren't about to attack) and artifacts to tap. */
  private sourcesFor(c: GameCard): Source[] {
    const out = this.sources();
    const improvise = c.m.improvise || (!c.m.types.includes("Artifact") && this.bf.some((p) => p.card.m.grantImprovise));
    if (!c.m.convoke && !improvise) return out;
    const have = new Set(out.map((s) => s.id));
    for (const p of this.bf) {
      if (p.tapped || p.asLand || have.has(String(p.uid)) || p.token === "Treasure" || p.token === "Gold") continue;
      const canAttack = this.phaseNow !== "main 2" && this.attacksNextTurn(p) && (!p.sick || this.has(p, "Haste"));
      if (c.m.convoke && this.isCreature(p) && !canAttack) out.push({ id: String(p.uid), label: `${p.card.name} (convoke)`, ability: { cost: 0, out: [p.card.m.colors.length ? [...p.card.m.colors] : ["C"]] }, keep: 5 });
      else if (improvise && p.card.m.types.includes("Artifact") && !(this.isCreature(p) && canAttack)) out.push({ id: String(p.uid), label: `${p.card.name} (improvise)`, ability: { cost: 0, out: [["C"]] }, keep: 4 });
    }
    return out;
  }
  /** Can it be cast when an instant could (flash, or Quick Sliver and the like)? */
  private hasFlash(c: GameCard): boolean {
    return !!c.m.flash || this.liveStatics().some((e) => e.s.mode === "CastWithFlash" && (e.s.p.Caster !== "You" || e.c === this)
      && /^(Spell)?$/.test(e.s.p.ValidSA ?? "") && e.c.valid(e.s.p.ValidCard ?? "Card", { m: c.m, card: c, ctl: this, owner: this }, e.h, e.c) && e.c.condOk(e));
  }
  /** The other ways a card can be cast now: from hand (offspring, overload, warp...) or the graveyard (flashback...). */
  private otherWays(): GameCard[] {
    const out: GameCard[] = [];
    const as = (c: GameCard, way: Way, m = c.m, times?: number) => out.push({ uid: c.uid, name: c.name, m, way, base: c, ...(times ? { times } : {}) });
    for (const c of this.hand) for (const w of c.m.ways ?? []) {
      if (w.way === "offspring" || w.way === "kicker") as(c, w.way);
      else if (w.way === "strive") {
        // Copies of our creatures (Twinflame): one for each other creature; removal (Hour of Need): one for each other worth hitting.
        const rm = c.m.spell.find((e) => e.k === "removal" && e.targets === "any");
        const most = rm && rm.k === "removal" ? (this.table.solo ? 0 : this.opps.reduce((k, q) => k + q.bf.filter((p) => this.matches(p, rm.target) && this.worthHitting(rm, p)).length, 0)) : this.creatures().filter((p) => !p.card.m.legendary).length;
        for (let n = 1; n < Math.min(6, most); n++) as(c, w.way, c.m, n);
      }
      else if (w.way === "overload") as(c, w.way, { ...c.m, spell: c.m.spell.map((e) => (e.k === "removal" ? { ...e, all: true } : e)) });
      // Evoke and warp are for when we can't pay for it yet.
      else if ((w.way === "evoke" || w.way === "warp") && !pay(this.sources(), this.costOf(c), true)) as(c, w.way);
    }
    for (const c of this.graveyard) for (const w of c.m.ways ?? []) {
      // Retrace: discarding a land we can spare.
      if (w.way === "retrace" && !this.spareLand()) continue;
      if (w.way === "retrace" || w.way === "flashback" || w.way === "unearth" || (w.way === "disturb" && c.m.back)) as(c, w.way);
    }
    return out;
  }

  /** A land in hand to discard: one we won't miss. */
  private spareLand(): GameCard | undefined {
    const inHand = this.hand.filter((c) => c.m.land);
    if (inHand.length < (this.lands().length >= 6 ? 1 : 2)) return undefined;
    return [...inHand].sort((a, b) => this.landScore(a.m.land!) - this.landScore(b.m.land!))[0];
  }

  /** A castable card with the cost it would be paid at (X chosen). */
  private castable(c: GameCard, fromCommand: boolean): { cost: Cost; x: number } | null {
    const m = c.m;
    if (this.held(m) || m.types.includes("Land")) return null;
    const permanent = !m.types.includes("Instant") && !m.types.includes("Sorcery");
    if (permanent && this.statics().noPermanents && c.way !== "unearth") return null;
    if (m.spell.some((e) => e.k === "copyCreature" && !this.copyTargets(e).length)) return null;
    // Tokens for each land in the graveyard, with none there (Worm Harvest, Formless Genesis).
    if (m.spell.length && m.spell.every((e) => e.k === "token" && [e.n, e.pt].some((n) => typeof n === "string" && n.startsWith("Count$Valid") && !this.amount(n, m.name)))) return null;
    if (m.spell.some((e) => e.k === "flicker") && !this.flickerTargets(1).length) return null;
    // An extra cost of sacrificing an artifact or creature (Deadly Dispute): a Treasure, a token, something cheap.
    const sac = m.spell.find((e) => e.k === "sacrifice" && e.cost);
    if (sac && sac.k === "sacrifice") { const q = this.sacFodder(sac.what); if (!q || this.permValue(q) > 3) return null; }
    if (m.spell.some((e) => e.k === "lifeAuction") && this.auctionPay() < 5) return null;
    if (!this.table.solo && !this.fixed && m.types.includes("Creature") && this.table.players.some((q) => q.alive && q.bf.some((p) => p.card.m.mirror && !p.token))) return null;
    if (!this.table.solo && !this.fixed && m.mirror && Object.keys(this.commanderTurn).length && !this.bf.some((p) => this.isCommander(p) && p.owner === this)) return null;
    // At a table: removal, wipes and theft only when there's something worth it (creatures are cast regardless).
    if (!this.table.solo && !m.types.includes("Creature")) {
      if (interactive(m) && this.interactionScore(m) < 0) return null;
      const theft = [...m.spell, ...m.etb].find((e) => e.k === "steal" || e.k === "copyOpp");
      if (theft && (theft.k === "steal" || theft.k === "copyOpp") && !this.theftTargets(theft.what, theft.k === "steal" ? theft.until : "permanent").length) return null;
    }
    const cost = this.costOf(c, fromCommand);
    const src = this.sourcesFor(c);
    const creature = m.types.includes("Creature");
    if (cost.x) {
      let x = maxX(src, cost, creature);
      // X targets (Hide on the Ceiling, Curse of the Swine): no more than there are.
      const xr = m.spell.find((e) => e.k === "removal" && e.targets === "X");
      if (xr && xr.k === "removal" && !this.table.solo) x = Math.min(x, this.opps.reduce((k, q) => k + q.bf.filter((p) => this.matches(p, xr.target) && q.isCreature(p)).length, 0));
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
    const way = c.way ? m.ways?.find((w) => w.way === c.way) : undefined;
    if (way) {
      const paid = costValue(way.cost);
      if (way.extra) v += (paid + (c.way === "strive" ? 1 : 0.5)) * (c.times ?? 1);
      else if (c.way === "evoke" || c.way === "warp") v = Math.min(v, paid) * 0.5;
      else if (c.way !== "overload") v = Math.min(v, paid) * 0.9;
    }
    const copy = m.spell.find((e) => e.k === "copyCreature");
    if (copy && copy.k === "copyCreature") v += this.copyTargets(copy).slice(0, 1 + (c.way === "strive" ? c.times ?? 1 : 0)).reduce((n, p) => n + (copy.power != null ? 1 : this.permValue(p)), 0) * 0.5;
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
      // Exiled cards we may play this turn.
      ...[...this.playable, ...this.warped].filter((c) => !c.m.land && this.exile.includes(c)).map((c) => ({ card: c, fromCommand: false })),
      ...this.otherWays().map((c) => ({ card: c, fromCommand: false })),
      // A prepared creature's spell, cast as a copy (Codie, Ravenous Codex copies it again).
      ...this.bf.filter((p) => p.prepared && p.card.m.prepare).map((p) => ({ card: { uid: p.uid, name: p.card.m.prepare!.name, m: p.card.m.prepare!, prepFrom: p.uid }, fromCommand: false })),
    ]
      .filter((o) => (mode === "eot" ? (o.card.m.types.includes("Instant") || this.hasFlash(o.card)) && (o.card as GameCard).way !== "unearth" : !o.card.m.types.includes("Instant") || o.card.m.role !== "draw"))
      // At a table a creature with flash waits for the end of the turn before ours: the same mana, and safer.
      .filter((o) => mode === "eot" || this.table.solo || !o.card.m.flash || !o.card.m.types.includes("Creature") || !!o.card.m.statics?.length || o.fromCommand)
      .filter((o) => this.canGive(o.card))
      // A spell that adds a combat waits until we've attacked.
      .filter((o) => !o.card.m.spell.some((e) => e.k === "extraCombat") || (this.phaseNow === "main 2" && this.creatures().some((p) => p.attackedThisTurn?.length)))
      .map((o) => ({ ...o, how: this.castable(o.card, o.fromCommand) }))
      .filter((o) => o.how);
    if (!cands.length) return null;
    // A seat that holds up counterspells keeps the mana for its cheapest one (a board wipe goes anyway).
    const reserve = mode === "main" && !this.table.solo ? this.reserveCost() : null;
    let best: { i: number; score: number } | null = null;
    for (let i = 0; i < cands.length; i++) {
      const a = cands[i];
      const src = this.sourcesFor(a.card);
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
    const real = card.base ?? card; // the card itself, for another way of casting it
    let fromHand = false;
    let fromYard = false;
    let paid: string[] = [];
    if (card.way === "unearth") {
      const pm = pay(this.sources(), cost);
      if (!pm) throw new Error(`can't unearth ${card.name}`);
      this.spend(pm, cost);
      this.graveyard = this.graveyard.filter((c) => c !== real);
      this.say(`Unearth ${card.name} for ${costText(cost)}`);
      this.spellsCast.add(card.name);
      this.enter(real, false, "Graveyard");
      const p = this.bf.find((q) => q.card === real);
      if (p) { p.tempKw = [...(p.tempKw ?? []), "Haste"]; p.exileIfLeaves = p.exileAtEnd = true; }
      return;
    }
    if (!free) {
      const p = pay(this.sourcesFor(card), cost, card.m.types.includes("Creature"));
      if (!p) throw new Error(`can't pay for ${card.name}`);
      paid = this.spend(p, cost);
    }
    if (card.way === "retrace") {
      const land = this.spareLand();
      if (!land) throw new Error(`no land to discard for ${card.name}`);
      this.hand = this.hand.filter((c) => c !== land);
      this.graveyard.push(land);
      paid.push(`discarding ${land.name}`);
      this.toYard([land], "Hand");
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
      fromHand = this.hand.includes(card.of ?? real);
      this.hand = this.hand.filter((c) => c !== (card.of ?? real));
      if (this.graveyard.includes(real)) { this.graveyard = this.graveyard.filter((c) => c !== real); fromYard = true; }
      if ([this.playable, this.warped, this.rebounding].some((l) => l.includes(real)) && this.exile.includes(real)) {
        this.exile = this.exile.filter((c) => c !== real);
        this.playable = this.playable.filter((c) => c !== real);
        this.warped = this.warped.filter((c) => c !== real);
        this.rebounding = this.rebounding.filter((c) => c !== real);
      }
    }
    this.castThisTurn.push(card.name);
    this.spellsCast.add((card.of ?? card).name);
    this.castingFrom = fromCommand ? "Command" : fromYard ? "Graveyard" : "Hand";
    const how = free ? "free" : `${costText(cost)}${x ? ` (X=${x})` : ""} with ${paid.join(", ") || "floating mana"}`;
    this.say(`Cast ${card.name}${card.way ? ` (${card.way}${card.times && card.times > 1 ? ` x${card.times}` : ""})` : ""}${fromYard ? " (from the graveyard)" : ""}${card.prepFrom != null ? ` (prepared, from ${this.bf.find((q) => q.uid === card.prepFrom)?.card.name ?? "?"})` : ""}${fromCommand ? " (commander)" : ""}${card.m.idle ? " (no effect in a goldfish)" : ""} for ${how}${others.length ? `; also castable: ${[...new Set(others)].join(", ")}` : ""}`);
    if (card.m.ignored.length || card.m.minor) this.unmodelled[card.name] = [...card.m.ignored, ...(card.m.minor ? [`keywords: ${card.m.minor.join(", ")}`] : [])];
    const m = card.m;
    // Cascade.
    const cascadeType = this.statics().cascadeType;
    if (m.cascade || (cascadeType && this.typed(m, cascadeType))) this.cascade(card);
    if (this.pendingCascade && !free) {
      this.pendingCascade = false;
      this.cascade(card, true);
    }
    this.table.fire({ kind: "cast", m, card, caster: this });
    if (!m.types.includes("Creature")) for (const p of this.creatures()) { const n = this.kwCount(p, "Prowess"); if (n) { this.boost(p, n, n); this.say(`  ${p.card.name} (prowess): +${n}/+${n}`); } }
    for (const p of [...this.bf]) for (const ct of p.card.m.generic ? [] : p.card.m.castTriggers ?? []) {
      if (p.token) continue;
      const color = ct.color === "chosen" ? this.chosenColor : ct.color;
      if (color && !m.colors.includes(color)) continue;
      if (ct.creature && !m.types.includes("Creature")) continue;
      if (ct.subtype && !this.typed(m, ct.subtype)) continue;
      this.resolve(ct.effects, `${p.card.name} (spell cast)`, 0, p);
    }
    // At a table: other players' "whenever an opponent casts" triggers, then their chance to counter it.
    if (!this.table.solo) {
      this.table.emit("cast", this, { m });
      const protectedType = this.bf.some((q) => q.card.m.protectsType && this.typed(m, q.card.m.protectsType));
      if (!m.uncounterable && !protectedType && this.table.counter(this, card)) {
        if (fromCommand) this.command.push(card);
        else if (card.way === "flashback" || card.way === "disturb") this.exile.push(real);
        else if (card.prepFrom == null) this.graveyard.push(card.of ?? real);
        return;
      }
    }
    const before = [this.asking, this.kicked, this.strives] as const;
    [this.asking, this.kicked, this.strives] = [m, card.way === "kicker", card.way === "strive" ? card.times ?? 1 : 0];
    if (m.types.includes("Instant") || m.types.includes("Sorcery")) {
      for (const p of this.bf) if (p.card.m.magecraft.length && !p.card.m.generic) this.resolve(p.card.m.magecraft, p.card.name);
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
      } else if (card.way === "flashback") this.exile.push(real);
      else if (m.rebound && fromHand) {
        this.exile.push(real);
        this.rebounding.push(real);
        this.say(`  ${card.name} is exiled, to cast again next upkeep (rebound)`);
      } else this.graveyard.push(real);
    } else if (card.way === "disturb" && m.back) {
      this.enter({ uid: real.uid, name: m.back.name, m: m.back }, false, "Stack");
      const p = this.bf.find((q) => q.uid === real.uid);
      if (p) { p.front = real; p.exileIfLeaves = true; }
    } else {
      this.enterX = x;
      this.enter(real);
      this.enterX = 0;
      const p = this.bf.find((q) => q.card === real);
      if (p && card.way === "evoke") { this.say(`  ${card.name} is sacrificed (evoke)`); this.sacrificePerm(p, card.name); }
      if (p && card.way === "warp") p.exileAtEnd = p.warped = true;
      if (card.way === "offspring") this.copyToken(real.m, real.name, { power: 1, toughness: 1 });
    }
    [this.asking, this.kicked, this.strives] = before;
  }

  /** The creatures a copy could be of, best first. A second legendary creature of ours would just be lost. */
  private copyTargets(e: Extract<Effect, { k: "copyCreature" }>): Perm[] {
    const worth = (p: Perm) => this.ctl(p).permValue(p) + (p.card.m.triggers ?? []).filter((t) => t.p.ValidCard === "Card.Self" && t.p.Destination === "Battlefield").length * 2;
    const from = e.own || this.table.solo ? [this as Player] : this.table.players.filter((q) => q.alive);
    return from.flatMap((q) => q.creatures().filter((p) => !(q === this ? p.card.m.legendary : this.kw(p, "Hexproof")) && !this.kw(p, "Shroud") && this.canTarget(p) && !(e.not && this.typed(p.card.m, e.not, { perm: p }))))
      .sort((a, b) => worth(b) - worth(a));
  }
  /** A token that's a copy of a creature, with what the copy changes. */
  private copyToken(of: Model, name: string, o: { power?: number; toughness?: number; type?: string; haste?: boolean; exileEnd?: boolean } = {}): Perm {
    const m: Model = { ...of, power: o.power ?? of.power, toughness: o.toughness ?? of.toughness, ...(o.type ? { subtypes: [o.type], allTypes: undefined } : {}) };
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name, m }, owner: this, tapped: false, sick: true, token: "creature", power: m.power, toughness: m.toughness,
      ...(o.haste ? { tempKw: ["Haste"] } : {}), ...(o.exileEnd ? { exileAtEnd: true } : {}) };
    this.bf.push(p);
    this.table.ticks++;
    this.say(`  A token copy of ${name}${o.power != null ? ` (${m.power}/${m.toughness})` : ""}`);
    this.resolve(this.fx(m, "etb"), name, 0, p);
    this.table.fire({ kind: "zone", perm: p, card: p.card, ctl: this, from: "None", to: "Battlefield" });
    this.creatureEntered(p);
    if (!this.table.solo) this.table.emit("enters", this, { m, perm: p });
    return p;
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

  private enter(card: GameCard, tapped = false, origin = "Stack", owner: Player = this) {
    const m = card.m;
    const castFrom = origin === "Stack" ? this.castingFrom : undefined;
    this.castingFrom = undefined;
    const p: Perm = { uid: card.uid, card, owner, tapped, sick: true, power: m.power, toughness: m.toughness, ...(m.loyalty ? { loyalty: m.loyalty } : {}), ...(m.chapters ? { lore: 1 } : {}), enteredFrom: origin === "Stack" ? castFrom ?? "Hand" : origin, ...(castFrom ? { castFrom } : {}) };
    if (m.etbXPower) p.power += this.enterX;
    if (m.etbCounters) {
      const n = this.svarValue(m.etbCounters.n, { h: p, s: { svars: m.etbCounters.svars } });
      p.power += n;
      p.toughness += n;
    }
    this.bf.push(p);
    this.table.ticks++;
    if (m.aura) {
      const on = this.auraTarget(m);
      if (!on) { this.say(`  ${card.name}: nothing to enchant`); this.removePerm(p, "sacrifice", card.name, this, false); return; }
      p.attachedTo = on.perm?.uid;
      p.onPlayer = on.player;
      this.table.ticks++;
      this.say(`  ${card.name} enchants ${on.player?.name ?? on.perm!.card.name}`);
    }
    if (m.entersPrepared) this.setPrepared(p, "enters prepared");
    this.resolve(this.fx(m, "etb"), card.name, 0, p);
    this.table.fire({ kind: "zone", perm: p, card, ctl: this, from: origin, to: "Battlefield" });
    for (const q of [...this.bf]) for (const g of q.token || q.card.m.generic ? [] : q.card.m.grantEtb ?? []) {
      if (this.typed(m, g.affected, { perm: p }) || (g.affected === "Creature" && this.isCreature(p))) this.resolve(g.effects, `${card.name} (from ${q.card.name})`, 0, p);
    }
    if (this.isCreature(p)) this.creatureEntered(p);
    if (!this.table.solo) this.table.emit("enters", this, { m, perm: p });
    if (castFrom && this.isCreature(p) && this.bf.includes(p)) for (const q of this.table.players) for (const mp of q.bf.filter((x) => x.card.m.mirror && !x.token)) if (this.bf.includes(p)) q.mirrorTrap(mp, p);
  }

  /** Bident of Thassa, as q's turn begins: make q's creatures attack when what they could do to us is small, and
   *  some would stay home otherwise. They still choose whom to attack (not us, if they'd rather hit someone else). */
  /** As another player's turn begins: force their attack (Bident of Thassa), goad one of their attackers (Maeve). */
  beforeTurnOf(q: Player) {
    this.forceAttackOn(q);
    this.goadOnTurnOf(q);
  }
  /** "Goad target creature. Whenever that creature attacks one of your opponents this turn, you draw a card" (Maeve,
   *  Insidious Singer): on the turn of the creature's controller, before combat, on their biggest attacker. Once a
   *  turn for each such ability, with whatever mana we left up. */
  goadOnTurnOf(q: Player) {
    if (this.fixed || this.table.solo || !q.alive) return;
    for (const p of [...this.bf]) for (const a of p.card.m.activated) {
      if (!a.effects.some((e) => e.k === "forge" && e.api === "Goad" && e.p.AttackDraw === "True")) continue;
      if (a.tap && (p.tapped || (this.isCreature(p) && p.sick))) continue;
      const t = q.creatures().filter((x) => q.attacksNextTurn(x) && !q.cantAttack(x) && !x.tapped && !x.attackDraw && !this.kw(x, "Hexproof") && !this.kw(x, "Shroud")).sort((x, y) => q.powerOf(y) - q.powerOf(x))[0];
      if (!t) return;
      const pm = pay(this.sources().filter((s) => !(a.tap && s.id === String(p.uid))), a.cost);
      if (!pm) continue;
      this.spend(pm, a.cost);
      if (a.tap) p.tapped = true;
      this.table.ticks++;
      this.say(`  Activate ${p.card.name} for ${costText(a.cost)}: goads ${t.card.name} (${q.name}); we draw when it attacks one of our opponents this turn`);
      if (!this.payWard(t, p.card.name)) continue;
      t.goadedBy = this;
      t.attackDraw = this;
      this.ev("goaded");
    }
  }
  forceAttackOn(q: Player) {
    if (this.fixed || this.table.solo || this.table.forced.has(q)) return;
    const b = this.bf.find((p) => p.card.m.forceAttack && !p.tapped);
    if (!b) return;
    const able = q.creatures().filter((p) => q.attacksNextTurn(p) && !q.cantAttack(p));
    if (!able.length) return;
    const blockers = this.creatures().filter((p) => !p.tapped);
    const worst = this.incoming(q, blockers);
    if (worst >= this.life * 0.25) return;
    const pm = pay(this.sources().filter((s) => s.id !== String(b.uid)), b.card.m.forceAttack!);
    if (!pm) return;
    this.spend(pm, b.card.m.forceAttack!);
    b.tapped = true;
    this.table.forced.set(q, this);
    this.table.ticks++;
    this.say(`  Activate ${b.card.name}: ${q.name}'s creatures attack this turn if able (${able.length} of them)`);
    this.ev("forcedTurns");
  }

  /** Mirror of Life Trapping: a creature that entered as it was cast is exiled, and what the Mirror held comes back
   *  (not cast, so it stays). A commander goes to the command zone instead, so the Mirror keeps nothing. */
  mirrorTrap(mirror: Perm, p: Perm) {
    const c = this.table.players.find((q) => q.bf.includes(p));
    if (!c) return;
    c.removePerm(p, "exile", mirror.card.name, this, false);
    const card = p.front ?? p.card;
    const held = mirror.mirrored ?? [];
    mirror.mirrored = !p.token && p.owner.exile.includes(card) ? [{ card, owner: p.owner }] : [];
    for (const r of held) {
      if (!r.owner.alive || !r.owner.exile.includes(r.card)) continue;
      r.owner.exile = r.owner.exile.filter((k) => k !== r.card);
      this.say(`  ${r.card.name} returns from ${mirror.card.name} (${r.owner.name})`);
      r.owner.enter(r.card, false, "Exile");
    }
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
      if (q === p || !q.card.m.creatureEnters.length || q.card.m.generic) continue;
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
    if (n === "halfLife") return this.combatTarget ? Math.ceil(Math.max(0, this.combatTarget.life) / 2) : 0;
    if (n === "power") {
      const p = this.bf.find((q) => q.card.name === from.replace(/ (hits|attacks|\(.*\))$/, ""));
      return p ? this.powerOf(p) : 1;
    }
    if (n.startsWith("Count$")) return this.count(n, from);
    this.say(`  (${from}: amount "${n.slice(1)}" isn't simulated; using 1)`);
    return 1;
  }

  /** "Count$Valid Creature.namedHare Apparent+YouCtrl+Other", "Count$Valid Land.YouCtrl", "Count$ValidGraveyard Creature.YouOwn" */
  private count(expr: string, from: string, own = false): number {
    const left = this.leftThisTurn(expr);
    if (left != null) return left;
    const kick = /^Count\$Kicked\.(\d+)\.(\d+)$/.exec(expr);
    if (kick) return Number(this.kicked ? kick[1] : kick[2]);
    if (expr === "Count$PlayerCountOpponents$Amount") return this.table.solo ? 3 : this.opps.length;
    if (expr === "Count$PlayerCountPropertyYou$OpponentsAttackedThisTurn") return this.attackedPlayers();
    const m = /^Count\$(Valid|ValidHand|ValidGraveyard) ([^/]+)(?:\/Plus\.(\d+))?/.exec(expr);
    if (!m) return 1;
    const plus = Number(m[3] ?? 0);
    const spec = m[2];
    const match = (name: string, mm: Model, perm?: Perm) => spec.split(",").some((alt) => {
      const named = /named([^+]+)/.exec(alt)?.[1];
      const [base, ...props] = alt.replace(/named[^+]+/, "").split(/[.+]/).filter(Boolean);
      if (base === "Land" ? !mm.land : base !== "Card" && base !== "Permanent" && !mm.types.includes(base) && !this.typed(mm, base, { perm })) return false;
      if (named && name !== named) return false;
      void props;
      return true;
    });
    if (m[1] === "ValidHand") return this.hand.filter((c) => match(c.name, c.m)).length + plus;
    if (m[1] === "ValidGraveyard") return this.graveyard.filter((c) => match(c.name, c.m)).length + plus;
    // Everyone's permanents, unless it says whose ("Count$Valid Creature" is every creature: Chain Reaction).
    const whose = own || /YouCtrl|YouOwn/.test(spec) ? [this] : /OppCtrl|YouDontCtrl/.test(spec) ? this.opps : this.table.players.filter((q) => q.alive);
    const shares = /sharesCreatureTypeWith TriggeredCard/.test(spec);
    let n = whose.flatMap((q) => q.bf).filter((p) => match(p.card.name, p.asLand ? { ...p.card.m, land: p.asLand } : p.card.m, p)
      && (!/\.token|\+token/.test(spec) || !!p.token) && (!shares || (!!this.trigPerm && this.shareType(p, this.trigPerm)))).length;
    // "Other" leaves out the card itself.
    if (/\+Other/.test(spec) && this.bf.some((p) => p.card.name === from)) n -= 1;
    return Math.max(0, n) + plus;
  }

  /** "Count$ThisTurnEntered_Exile_from_Battlefield_Creature.OppCtrl": what left the battlefield for that zone this turn,
   *  judged as it was as it left (whose it was, tokens too). */
  private leftThisTurn(expr: string): number | null {
    const r = /^Count\$ThisTurnEntered_(\w+)_from_Battlefield_(.+)$/.exec(expr);
    if (!r) return null;
    return this.table.left.filter((x) => x.to === r[1] && this.valid(r[2], { perm: x.perm, ctl: x.ctl, owner: x.perm.owner }, undefined, this)).length;
  }

  /** Ascend: with ten permanents we get the city's blessing, and keep it. */
  private blessing = false;
  private blessed(): boolean {
    if (!this.blessing && this.bf.length >= 10 && this.bf.some((p) => p.card.m.ascend)) this.blessing = true;
    return this.blessing;
  }
  /** A keyword's lines on a permanent, printed, granted and until end of turn ("Flanking", "Bushido:1"), with who gives it. */
  private kwLines(p: Perm, name: string): { line: string; h: Perm; c: Player; svars: Record<string, string> }[] {
    const is = (k: string) => k === name || k.startsWith(`${name}:`) || k.startsWith(`${name} `);
    const c = this.ctl(p);
    const out = [...(p.card.m.kws ?? []), ...(p.tempKw ?? [])].filter(is).map((line) => ({ line, h: p, c, svars: {} as Record<string, string> }));
    for (const e of this.staticsOn(p)) for (const line of (e.s.p.AddKeyword ?? "").split(" & ")) if (is(line)) out.push({ line, h: e.h, c: e.c, svars: e.s.svars });
    return out;
  }
  private kwCount(p: Perm, name: string): number { return this.kwLines(p, name).length; }
  private bushido(p: Perm): number {
    return this.kwLines(p, "Bushido").reduce((n, k) => n + this.stepNum(k.line.split(":")[1], k, k.h), 0);
  }
  /** Protection: can't be damaged, enchanted or equipped, blocked or targeted by this. */
  private protectedFrom(p: Perm, by: { m: Model; perm?: Perm }): boolean {
    if (!p.card.m.kws?.length && !p.tempKw?.length && !this.staticsOn(p).some((e) => /Protection/.test(e.s.p.AddKeyword ?? ""))) return false;
    return this.kwLines(p, "Protection").some(({ line, h, c }) => {
      const from = /^Protection from (\w+)$/.exec(line)?.[1];
      if (from === "everything") return true;
      const color = from && COLOR_WORD[from[0].toUpperCase() + from.slice(1)];
      if (color) return by.m.colors.includes(color);
      const spec = /^Protection:([^:]+)/.exec(line)?.[1];
      return !!spec && c.valid(spec, by.perm ? { perm: by.perm, ctl: this.ctl(by.perm) } : { m: by.m, ctl: this, owner: this }, h, c);
    });
  }
  /** Can what we're casting or using target this? (Protection, and a ward we couldn't pay.) */
  private canTarget(p: Perm): boolean {
    if (this.asking && this.protectedFrom(p, { m: this.asking })) return false;
    const ward = p.card.m.ward;
    if (!ward || this.ctl(p) === this) return true;
    if (ward.life) return this.life > ward.life + 8;
    return potential(this.sources()) >= costValue(ward.mana!) + (this.scoring && this.asking ? costValue(this.asking.cost) : 0);
  }
  /** Pay ward for targeting an opponent's permanent, or what targeted it is countered. */
  private payWard(p: Perm, from: string): boolean {
    const ward = p.card.m.ward;
    if (!ward || this.ctl(p) === this) return true;
    if (ward.life && this.life > ward.life) {
      this.say(`  ${from}: pays ${ward.life} life for ${p.card.name}'s ward`);
      this.loseLife(ward.life, this, "life paid");
      return true;
    }
    const pm = ward.mana && pay(this.sources(), ward.mana);
    if (pm) { this.spend(pm, ward.mana!); this.say(`  ${from}: pays ${costText(ward.mana!)} for ${p.card.name}'s ward`); return true; }
    this.say(`  ${p.card.name}'s ward counters ${from}`);
    return false;
  }

  /** How many opponents we've attacked this turn. */
  private attackedPlayers(): number { return new Set(this.bf.flatMap((x) => x.attackedThisTurn ?? []).filter((q) => q !== this)).size; }
  /** Do two creatures share a creature type? */
  private shareType(a: Perm, b: Perm): boolean {
    if (!this.isCreature(a) || !this.isCreature(b)) return false;
    const types = (x: Perm) => x.card.m.subtypes.filter((t) => !OTHER_SUBTYPES.has(t));
    const [everyA, everyB] = [this.everyType(a.card.m, { perm: a }), this.everyType(b.card.m, { perm: b })];
    if (everyA || everyB) return (everyA || types(a).length > 0) && (everyB || types(b).length > 0);
    return types(a).some((t) => types(b).includes(t));
  }

  /** Whose battlefield a permanent is on (its controller). */
  ctl(p: Perm): Player {
    if (this.bf.includes(p)) return this;
    return this.table.players.find((q) => q.bf.includes(p)) ?? this;
  }
  private pumpHits(pump: { affected: string; color?: Color }, m: Model): boolean {
    if (pump.color && !m.colors.includes(pump.color)) return false;
    return pump.affected === "Creature" || m.subtypes.includes(pump.affected) || !!m.allTypes;
  }

  /** A creature's power right now: printed or counted, plus lords and Equipment (its controller's). */
  private powerOf(p: Perm): number {
    const m = p.card.m;
    const c = this.ctl(p);
    let pw = (p.anim ? p.anim.power : p.power) + (p.tempPower ?? 0);
    if (m.powerFrom) pw = m.powerFrom.startsWith("+") ? p.power + c.count(m.powerFrom.slice(1), m.name) : c.count(m.powerFrom, m.name);
    for (const q of c.bf) {
      if (q.card.m.generic) continue; // its statics are read as written (staticPT)
      for (const pump of q.card.m.pumps ?? []) {
        if (pump.other && q === p) continue;
        if (this.pumpHits(pump, m) && this.pumpLive(pump, c)) pw += pump.power + this.perCount(pump);
      }
      if (q.attachedTo === p.uid) pw += q.card.m.equipPower ?? 0;
    }
    const st = this.staticPT(p);
    return pw + st.power + (st.setPower != null && !p.anim ? st.setPower - m.power : 0);
  }

  /** Sliver Legion: +1/+1 for each other one on the battlefield (everyone's). */
  private perCount(pump: { perCount?: string }): number {
    if (!pump.perCount) return 0;
    const type = /^Count\$Valid (\w+)$/.exec(pump.perCount)?.[1];
    let n = 0;
    for (const q of this.table.players) {
      if (!q.alive) continue;
      if (!type) { n += q.count(pump.perCount, "", true); continue; }
      for (const p of q.bf) if (!p.asLand && this.typed(p.card.m, type, { perm: p })) n++;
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
    let t = (p.anim ? p.anim.toughness : p.toughness) + (p.tempToughness ?? 0);
    for (const q of this.ctl(p).bf) for (const pump of q.card.m.generic ? [] : q.card.m.pumps ?? []) {
      if (pump.other && q === p) continue;
      if ((pump.toughness || pump.perCount) && this.pumpHits(pump, m) && this.pumpLive(pump, this.ctl(p))) t += (pump.toughness ?? 0) + this.perCount(pump);
    }
    const st = this.staticPT(p);
    return t + st.toughness + (st.setToughness != null && !p.anim ? st.setToughness - m.toughness : 0);
  }

  /** Haste or double strike: printed, from a lord (Thrumming Hivepool), or from Equipment. */
  private has(p: Perm, kw: "Haste" | "Double Strike" | "Lifelink"): boolean {
    const m = p.card.m;
    if (kw === "Haste" ? m.haste || !!p.borrowed : kw === "Lifelink" ? m.lifelink : m.doubleStrike) return true;
    if (kw === "Lifelink" && this.ctl(p).bf.some((q) => q.card.m.grantLifelink && this.typed(m, q.card.m.grantLifelink, { perm: p }))) return true;
    if (kw === "Haste" && !m.generic && m.hasteIfOppLife != null && this.ctl(p).opps.some((q) => q.life <= m.hasteIfOppLife!)) return true;
    if (this.staticKeywords(p).includes(kw) || p.tempKw?.includes(kw) || p.anim?.keywords.includes(kw)) return true;
    return this.ctl(p).bf.some((q) => !q.card.m.generic && (
      (q.attachedTo === p.uid && q.card.m.equipKeywords?.includes(kw)) ||
      (q.card.m.pumps ?? []).some((pump) => pump.keywords?.includes(kw) && this.pumpHits(pump, m))));
  }

  /** A combat keyword: printed, or from a lord or Equipment. */
  private kw(p: Perm, k: string): boolean {
    if (k === "Double Strike" || k === "Haste" || k === "Lifelink") return this.has(p, k);
    if (p.card.m.kw?.includes(k)) return true;
    const m = p.card.m;
    if (this.staticKeywords(p).includes(k) || p.tempKw?.includes(k) || p.anim?.keywords.includes(k)) return true;
    return this.ctl(p).bf.some((q) => !q.card.m.generic && ((q.attachedTo === p.uid && q.card.m.equipKeywords?.includes(k)) || (q.card.m.pumps ?? []).some((pump) => pump.keywords?.includes(k) && this.pumpHits(pump, m))));
  }

  /** Reconfigure: attach an Equipment creature when what it gives beats attacking with it (Lizard Blades' double strike). */
  private reconfigure(): boolean {
    for (const e of this.bf) {
      const cost = e.card.m.reconfigure;
      if (!cost || e.attachedTo != null || e.tapped) continue;
      const gives = (e.card.m.statics ?? []).filter((x) => x.p.AffectedDefined === "Equipped");
      const kws = gives.map((x) => x.p.AddKeyword ?? "").join(" & "), power = gives.reduce((n, x) => n + (Number(x.p.AddPower) || 0), 0);
      const canHit = (p: Perm) => !p.sick || this.has(p, "Haste");
      const best = this.creatures().filter((p) => p !== e && p.card.m.canAttack && !p.card.m.mana && !p.tapped && !this.protectedFrom(p, { m: e.card.m, perm: e })).map((p) => {
        const now = canHit(p) ? this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1) : 0;
        const then = canHit(p) || /Haste/.test(kws) ? (this.powerOf(p) + power) * (/Double Strike/.test(kws) || this.has(p, "Double Strike") ? 2 : 1) : 0;
        return { p, gain: then - now };
      }).sort((a, b) => b.gain - a.gain)[0];
      if (!best || best.gain <= (canHit(e) ? this.powerOf(e) : 0) + 1) continue;
      const pm = pay(this.sources(), cost);
      if (!pm) continue;
      this.spend(pm, cost);
      e.attachedTo = best.p.uid;
      this.table.ticks++;
      this.say(`Reconfigure ${e.card.name} onto ${best.p.card.name} for ${costText(cost)}`);
      return true;
    }
    return false;
  }
  /** The toughness an Equipment takes away, when the creature dying draws us cards (Skullclamp: -1). */
  private deathDraw(e: Perm): number {
    const draws = e.card.m.triggers?.some((t) => /EquippedBy/.test(t.p.ValidCard ?? "") && t.p.Destination === "Graveyard" && t.effects.some((x) => x.k === "draw"));
    return draws ? Math.min(0, ...(e.card.m.statics ?? []).map((x) => Number(x.p.AddToughness) || 0)) : 0;
  }
  /** Put an unattached Equipment on the best creature that can attack this turn. */
  private equip(): boolean {
    const able = (p: Perm) => this.isCreature(p) && p.card.m.canAttack && !p.card.m.mana && !p.tapped;
    if (this.reconfigure()) return true;
    const ready = this.bf.filter((p) => able(p) && (!p.sick || this.has(p, "Haste")));
    const carrying = (c: Perm) => this.bf.filter((q) => q.attachedTo === c.uid).length;
    for (const e of this.bf) {
      if (e.card.m.curseEquip) {
        // Bloodthirsty Blade: on the opponent's creature that hits the others hardest.
        if (e.attachedTo != null || this.table.solo) continue;
        const to = this.opps.flatMap((q) => q.creatures().filter((x) => q.attacksNextTurn(x) && !this.kw(x, "Hexproof") && !this.kw(x, "Shroud"))).sort((a, b) => this.ctl(b).powerOf(b) - this.ctl(a).powerOf(a))[0];
        const pm = to && pay(this.sources(), e.card.m.curseEquip);
        if (!to || !pm) continue;
        this.spend(pm, e.card.m.curseEquip);
        e.attachedTo = to.uid;
        this.table.ticks++;
        this.say(`Attach ${e.card.name} to ${to.card.name} (${this.ctl(to).name}) for ${costText(e.card.m.curseEquip)}`);
        this.ev("goaded"); // Bloodthirsty Blade
        return true;
      }
      const cost = e.card.m.equip;
      if (!cost) continue;
      // Skullclamp: a creature it kills is two cards, so it goes on a 1-toughness token while there are some to spare.
      const clamp = this.deathDraw(e);
      const fodder = clamp && this.library.length > 15 && this.hand.length < 8
        ? this.bf.filter((p) => p.token === "creature" && !p.card.m.generic && this.toughnessOf(p) + clamp <= 0 && p.uid !== e.attachedTo && !this.kw(p, "Shroud")).sort((a, b) => Number(b.tapped) - Number(a.tapped) || this.permValue(a) - this.permValue(b))[0] : undefined;
      if (fodder) {
        const pm = pay(this.sources(), cost);
        if (!pm) continue;
        this.spend(pm, cost);
        e.attachedTo = fodder.uid;
        this.table.ticks++;
        this.say(`Equip ${e.card.name} to ${fodder.card.name} for ${costText(cost)}`);
        this.table.sweep("equip");
        return true;
      }
      // Equipment that protects (Swiftfoot Boots, Darksteel Plate) belongs on our commander (Vren), when it's out.
      const guards = e.card.m.equipKeywords?.some((k) => k === "Hexproof" || k === "Indestructible" || k === "Shroud");
      const cmd = guards && !this.fixed && !this.table.solo ? this.bf.find((p) => this.isCommander(p) && p.owner === this && this.isCreature(p) && !this.protectedFrom(p, { m: e.card.m, perm: e })) : undefined;
      if (cmd && e.attachedTo !== cmd.uid) {
        const pm = pay(this.sources(), cost);
        if (pm) {
          this.spend(pm, cost);
          e.attachedTo = cmd.uid;
          this.table.ticks++;
          this.say(`Equip ${e.card.name} to ${cmd.card.name} for ${costText(cost)}`);
          return true;
        }
      }
      if (cmd) continue;
      if (e.attachedTo != null && this.bf.some((p) => p.uid === e.attachedTo)) continue;
      // Haste-giving Equipment (Lightning Greaves) goes on a creature that just arrived; the rest on one that can attack.
      const hasty = e.card.m.equipKeywords?.includes("Haste");
      const fresh = this.bf.filter((p) => able(p) && p.sick && !this.has(p, "Haste"));
      const pool = (hasty && fresh.length ? fresh : ready).filter((p) => !this.protectedFrom(p, { m: e.card.m, perm: e }));
      if (!pool.length) continue;
      const target = [...pool].sort((a, b) => carrying(a) - carrying(b) || this.powerOf(b) - this.powerOf(a))[0];
      const pm = pay(this.sources(), cost);
      if (!pm) continue;
      this.spend(pm, cost);
      e.attachedTo = target.uid;
      this.table.ticks++;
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
    for (const q of [...this.bf]) if (q.card.m.lifeGained?.length && !q.token && !q.card.m.generic && this.bf.includes(q)) this.resolve(q.card.m.lifeGained, `${q.card.name} (life gained)`, 0, q);
    this.table.fire({ kind: "life", player: this, amount: n });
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
        this.resolve(this.fx(m, "etb"), m.name, 0, p);
        this.table.fire({ kind: "zone", perm: p, card: p.card, ctl: this, from: "None", to: "Battlefield" });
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
    const tags = p.token && !m.generic ? [] : this.tagCache(m);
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

  private matches(p: Perm, t: TargetSpec, untargeted = false): boolean {
    const m = p.card.m;
    const types = p.asLand ? ["Land"] : this.isCreature(p) ? [...new Set([...m.types, "Creature"])] : m.types;
    if (t.permanents === false) return false;
    if (!t.types.includes("Permanent") && !t.types.some((x) => types.includes(x))) return false;
    if (t.types.includes("Permanent") && types.includes("Land") && t.not?.includes("Land")) return false;
    for (const n of t.not ?? []) {
      const color = ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, Color>)[n];
      if (color ? m.colors.includes(color) : types.includes(n)) return false;
    }
    return untargeted || (!this.kw(p, "Hexproof") && !this.kw(p, "Shroud") && this.canTarget(p));
  }

  /** The best thing for a removal effect to hit: an opponent's permanent, or (damage) a player's face. */
  private bestTarget(e: Extract<Effect, { k: "removal" }>): { perm?: Perm; player?: Player; value: number } | null {
    let best: { perm?: Perm; player?: Player; value: number } | null = null;
    const n = e.n == null ? 0 : this.amount(e.n, "removal");
    for (const q of this.opps) {
      const w = this.ownerWeight(q);
      if (e.pair && q.creatures().filter((p) => this.matches(p, e.target)).length < 2) continue;
      for (const p of q.bf) {
        if (!this.matches(p, e.target)) continue;
        if ((e.how === "destroy" || e.how === "damage") && this.kw(p, "Indestructible")) continue;
        if (e.how === "damage" && (!this.isCreature(p) || n < this.toughnessOf(p) - (p.damage ?? 0))) continue;
        let v = this.permValue(p) * w;
        if (e.how === "bounce") v *= p.token ? 1 : 0.4;
        if (e.token) v -= this.tokenCost(e.token);
        if (!best || v > best.value) best = { perm: p, value: v };
      }
      if (e.target.players && e.how === "damage") {
        const v = q.life <= n ? 100 : this.policy.burnFace ? n * (0.5 + this.policy.lowLife * (40 - q.life) / 40) : -1;
        if (v > 0 && (!best || v > best.value)) best = { player: q, value: v };
      }
    }
    return best;
  }

  /** How good a board wipe is for us right now: what it takes from the others minus what it takes from us.
   *  With several opponents left, what one of them loses helps the others as much as us, so we count our share of
   *  it. (The fixed opponents keep their own simpler rules, so they stay the same from one version to the next.) */
  private wipeValue(e: Extract<Effect, { k: "wipe" }>, x?: number, cost?: Cost): number {
    if (this.wipeChoices(e).length > 1) return this.wipeValue(this.bestChoice(e, x, cost), x, cost);
    if (!this.fixed) {
      const share = 1 / Math.max(1, this.opps.length);
      const dies = (p: Perm) => this.wipeHits(p, e, x);
      const exile = e.how === "exile";
      // Ours that come back (an Aura, or a save we can still pay for) cost us little.
      const back = (p: Perm) => this.isCreature(p) && this.covered(p, cost, exile);
      let v = 0;
      for (const p of this.bf) if (dies(p)) v -= back(p) ? 1 : 1.3 * this.permValue(p);
      let exiled = 0;
      for (const q of this.opps) for (const p of q.bf) {
        if (!dies(p)) continue;
        v += this.permValue(p) * this.ownerWeight(q) * share;
        if (q.isCreature(p) && (exile || (e.how !== "bounce" && this.table.diesToExile(p, q)))) exiled++;
      }
      v += this.exileGain(exiled, (h) => !dies(h) || back(h));
      if (e.players && e.how === "damage") v -= this.lifeCost(this.amount(e.n ?? 0, "wipe"));
      // Facing lethal next round: worth a lot more, when it would really save us.
      const life = this.life - (e.how === "shrink" ? x ?? 0 : 0);
      const left = this.creatures().filter((p) => !dies(p));
      if (this.opps.some((q) => q.swingAt(this, this.creatures()) >= this.life) && this.opps.every((q) => q.swingAt(this, left, dies) < life)) v += 10;
      return v;
    }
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
    if (typeof e.parity === "string" && (p.card.m.mv % 2 === 1) !== (e.parity === "odd")) return false;
    if (typeof e.exceptType === "string" && this.typed(p.card.m, e.exceptType, { perm: p })) return false;
    if (e.how === "exile") return true;
    if (e.how === "shrink") return this.toughnessOf(p) <= (x ?? 0);
    if (e.how === "damage" && this.asking && this.protectedFrom(p, { m: this.asking })) return false;
    if (e.how === "damage") return (e.deathtouch && this.amount(e.n ?? 0, "wipe") > 0 ? true : this.toughnessOf(p) <= this.amount(e.n ?? 0, "wipe")) && !this.kw(p, "Indestructible");
    return e.how === "bounce" || !this.kw(p, "Indestructible");
  }
  /** The ways a wipe with a choice can go: odd or even (Extinction Event), the creature type it spares (Kindred Dominance). */
  private wipeChoices(e: Extract<Effect, { k: "wipe" }>): Extract<Effect, { k: "wipe" }>[] {
    if (e.parity === true) return [{ ...e, parity: "odd" }, { ...e, parity: "even" }];
    if (e.exceptType === true) {
      const types = new Set<string>();
      for (const q of this.table.players) if (q.alive) for (const p of q.creatures()) for (const t of p.card.m.subtypes) types.add(t);
      return types.size ? [...types].sort().map((t) => ({ ...e, exceptType: t })) : [{ ...e, exceptType: undefined }];
    }
    return [e];
  }
  /** The choice that does the most for us. */
  private bestChoice(e: Extract<Effect, { k: "wipe" }>, x?: number, cost?: Cost): Extract<Effect, { k: "wipe" }> {
    let best = { e, v: -Infinity };
    for (const c of this.wipeChoices(e)) { const v = this.wipeValue(c, x, cost); if (v > best.v) best = { e: c, v }; }
    return best.e;
  }

  /** What n more of the opponents' creatures exiled before the next end step are worth to us: a Rat each from Vren,
   *  each as big as all our Rats, and every Rat token already there grows by n. Only with an end step still to come
   *  this turn, and a permanent making them that's still there (`survives`). Nothing for the fixed opponents. */
  private exileGain(n: number, survives: (p: Perm) => boolean = () => true): number {
    if (this.fixed || this.table.solo || n <= 0 || this.table.endStepDone) return 0;
    const engines = this.bf.filter((p) => survives(p) && (p.card.m.triggers ?? []).some(exileEngine)).length;
    if (!engines) return 0;
    const coming = this.table.left.filter((x) => x.to === "Exile" && x.ctl !== this && x.ctl.isCreature(x.perm)).length * engines;
    const rat = (p: Perm) => survives(p) && this.typed(p.card.m, "Rat", { perm: p });
    const rats = this.creatures().filter(rat).length + coming;
    const growing = this.creatures().filter((p) => rat(p) && p.token && p.card.m.statics?.length).length + coming;
    const k = n * engines;
    // Power and toughness both grow; half of it, since a board of tokens is easy to answer.
    return 0.7 * (k * (rats + k) + growing * k);
  }

  /** What paying X life is worth to us: a point matters more the less we'd have left. */
  private lifeCost(x: number): number { return this.fixed ? x * 0.3 : (x * 12) / Math.max(1, this.life - x); }
  /** Toxic Deluge's X: the size that does the most for the life it costs (keeping at least 10). */
  private shrinkX(e: Extract<Effect, { k: "wipe" }>): number {
    let best = { x: 0, v: -Infinity };
    for (let x = 1; x <= Math.min(this.life - 10, 15); x++) {
      const v = this.wipeValue(e, x) - this.lifeCost(x);
      if (v > best.v) best = { x, v };
    }
    return best.x;
  }

  /** What an interaction card is worth now, above the seat's threshold (negative: not worth casting). */
  interactionScore(m: Model): number {
    const before = [this.asking, this.scoring] as const;
    [this.asking, this.scoring] = [m, true];
    const v = this.scoreInteraction(m);
    [this.asking, this.scoring] = before;
    return v;
  }
  private scoreInteraction(m: Model): number {
    let best = -Infinity;
    for (const e of [...m.spell, ...m.etb]) {
      if (e.k === "removal" && e.all) best = Math.max(best, this.allTargets(e).reduce((n, p) => n + this.permValue(p) * this.ownerWeight(this.ctl(p)) * (e.how === "bounce" ? 0.5 : 1), 0) - this.policy.removalMin * 1.5);
      else if (e.k === "removal") {
        const t = this.bestTarget(e);
        const many = e.targets === "X" ? Math.max(1, Math.min(this.opps.reduce((k, q) => k + q.bf.filter((p) => this.matches(p, e.target) && q.isCreature(p)).length, 0), potential(this.sources()) - costValue(m.cost))) : 1;
        const rat = t?.perm && e.how !== "bounce" && this.ctl(t.perm).isCreature(t.perm) && (e.how === "exile" || this.table.diesToExile(t.perm, this.ctl(t.perm))) ? this.exileGain(many) : 0;
        best = Math.max(best, t ? t.value * (e.back ? 0.1 : 1) + rat - this.policy.removalMin : -1);
      }
      else if (e.k === "edict" && e.target) { const t = this.edictTarget(e); best = Math.max(best, t ? t.value + (e.exile || this.table.diesToExile(t.q.edictPick(e)!, t.q) ? this.exileGain(1) : 0) - this.policy.removalMin : -1); }
      else if (e.k === "wipe") best = Math.max(best, (e.how === "shrink" ? this.wipeValue(e, this.shrinkX(e), m.cost) - (this.fixed ? 0 : this.lifeCost(this.shrinkX(e))) : this.wipeValue(e, undefined, m.cost)) - this.policy.wipeAt);
      else if (e.k === "drain" || (e.k === "faceDamage" && e.who === "each")) best = Math.max(best, this.amount(e.n, m.name) * this.opps.length - 1);
      else if (e.k === "modes") best = Math.max(best, ...e.modes.map((x) => this.interactionScore({ ...m, spell: x, etb: [] })));
      else if (e.k === "forge" && e.api === "Fight") { const mine = this.bestOwn(this.bf); best = Math.max(best, mine ? Math.max(0, ...this.opps.flatMap((q) => q.creatures().filter((x) => this.powerOf(mine) >= q.toughnessOf(x)).map((x) => q.permValue(x)))) - this.policy.removalMin : -1); }
      else if (e.k === "forge" && (e.api === "Tap" || e.api === "TapAll")) best = Math.max(best, -1);
      else if (e.k === "forge" && e.api === "Goad" && e.p.PerPlayer === "True") best = Math.max(best, this.opps.some((q) => q.creatures().length) ? 0 : -1);
      else if (e.k === "forge" && e.api === "Goad") best = Math.max(best, this.opps.reduce((n, q) => n + q.creatures().reduce((k, x) => k + q.powerOf(x), 0), 0) * 0.3 - this.policy.removalMin);
      else if (e.k === "forge" && e.api === "Reanimate") best = Math.max(best, Math.max(0, ...this.table.players.flatMap((q) => q.graveyard.filter((c) => c.m.types.includes("Creature")).map((c) => c.m.mv + c.m.power))) - this.policy.removalMin);
    }
    return best;
  }

  /** The creature this player gives up to an edict: their least valuable one (of the greatest mana value, if asked). */
  edictPick(e: Extract<Effect, { k: "edict" }>): Perm | undefined {
    let pool = this.creatures();
    if (e.greatest && pool.length) { const top = Math.max(...pool.map((p) => p.card.m.mv)); pool = pool.filter((p) => p.card.m.mv === top); }
    return [...pool].sort((a, b) => this.permValue(a) - this.permValue(b))[0];
  }
  /** Which opponent a targeted edict is best aimed at, and what it's worth. */
  private edictTarget(e: Extract<Effect, { k: "edict" }>): { q: Player; value: number } | null {
    let best: { q: Player; value: number } | null = null;
    for (const q of this.opps) {
      const p = q.edictPick(e);
      if (!p) continue;
      const v = this.permValue(p) * this.ownerWeight(q) + (e.graveyard ? q.graveyard.length * 0.1 : 0);
      if (!best || v > best.value) best = { q, value: v };
    }
    return best;
  }

  /** The biggest attack q could make at `target` next turn, after `blockers` each stop one attacker. */
  swingAt(target: Player, blockers: Perm[], without?: (p: Perm) => boolean): number {
    const atk = this.creatures().filter((p) => this.attacksNextTurn(p) && !without?.(p)).map((p) => ({ p, dmg: this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1) })).sort((a, b) => b.dmg - a.dmg);
    const free = [...blockers];
    let total = 0, hits = 0;
    for (const a of atk) {
      const i = free.findIndex((b) => target.canBlock(b, a.p));
      if (i >= 0 && !this.kw(a.p, "Trample")) { free.splice(i, 1); continue; }
      total += a.dmg;
      if (++hits >= target.attackRoom()) break;
    }
    return target.takes(total);
  }
  /** How many creatures can attack us in one combat (Crawlspace). */
  attackRoom(): number { return Math.min(Infinity, ...this.bf.map((p) => (p.token ? Infinity : p.card.m.maxAttackersAtYou ?? Infinity))); }
  /** "~ can't attack you" (Rite of the Raging Storm's Lightning Rager and the player who has the Rite). */
  private cantAttackPlayer(p: Perm, q: Player): boolean {
    return this.liveStatics().some((e) => e.c === q && e.s.mode.split(",").includes("CantAttack") && (e.s.p.Target ?? "").split(",").includes("You")
      && !!e.s.p.ValidCard && e.c.valid(e.s.p.ValidCard, { perm: p, ctl: this }, e.h, e.c) && e.c.condOk(e));
  }
  /** Goaded, or made to attack (Fumiko, Goblin Spymaster's Goblins). */
  private mustAttack(p: Perm): boolean {
    if (this.goaders(p).length || this.bf.some((x) => x.card.m.allAttack) || this.table.forced.has(this)) return true;
    return this.liveStatics().some((e) => e.s.mode === "MustAttack" && e.c.valid(e.s.p.ValidCreature ?? e.s.p.ValidCard ?? "Card.Self", { perm: p, ctl: this }, e.h, e.c) && e.c.condOk(e));
  }

  /** What q's creatures would do to us next turn if they all attacked us, after the blocks we'd make with `blockers`. */
  private incoming(q: Player, blockers: Perm[]): number {
    let atk = q.creatures().filter((p) => q.attacksNextTurn(p));
    if (!atk.length) return 0;
    const room = this.attackRoom();
    if (atk.length > room) atk = atk.sort((a, b) => q.powerOf(b) - q.powerOf(a)).slice(0, room);
    const plan = this.planBlocks(atk, q, blockers);
    return this.takes(atk.reduce((n, a) => n + q.fight(a, plan.get(a) ?? [], false).through, 0));
  }

  /** "~ can't attack" and the like from a static ability (an Arrest on it, a Pacifism), read as written. */
  private cantAttack(p: Perm): boolean {
    for (const e of this.liveStatics()) {
      if (!e.s.mode.split(",").includes("CantAttack") || e.s.p.Target) continue;
      const ok = e.s.p.ValidCard ? e.c.valid(e.s.p.ValidCard, { perm: p }, e.h, e.c) : false;
      if (ok && e.c.condOk(e)) return true;
    }
    return false;
  }

  canBlock(b: Perm, a: Perm): boolean {
    if ((b.card.m.cantBlock && !b.card.m.generic) || a.unblockable || a.unblockableBy?.alive || b.tempKw?.some((k) => /can't block/.test(k))) return false;
    const ac = this.ctl(a);
    // Statics: "~ can't block", "Slivers can't be blocked except by Slivers".
    for (const e of this.liveStatics()) {
      const modes = e.s.mode.split(",");
      if (modes.includes("CantBlock") && e.c.valid(e.s.p.ValidCard ?? "Creature", { perm: b }, e.h, e.c) && e.c.condOk(e)) return false;
      if (modes.includes("CantBlockBy") && (!e.s.p.ValidAttacker || e.c.valid(e.s.p.ValidAttacker, { perm: a }, e.h, e.c)) && (!e.s.p.ValidBlocker || e.c.valid(e.s.p.ValidBlocker, { perm: b }, e.h, e.c)) && e.c.condOk(e)) return false;
    }
    for (const q of ac.bf) {
      if (q.card.m.generic) continue;
      const t = q.card.m.evasion;
      if (t && this.typed(a.card.m, t, { perm: a }) && !this.typed(b.card.m, t, { perm: b })) return false;
    }
    if (this.protectedFrom(a, { m: b.card.m, perm: b })) return false;
    if (this.kwCount(a, "Fear") && !b.card.m.types.includes("Artifact") && !b.card.m.colors.includes("B")) return false;
    if (this.kw(a, "Flying") && !this.kw(b, "Flying") && !this.kw(b, "Reach")) return false;
    return !this.kw(a, "Menace");
  }

  /** Permanents of other players that theft could take: "rock" an artifact, "dork" a creature. */
  private theftTargets(what: Opp[], until: "eot" | "permanent"): Perm[] {
    const out: { p: Perm; v: number }[] = [];
    for (const q of this.opps) for (const p of q.bf) {
      if (p.asLand || this.kw(p, "Hexproof") || this.kw(p, "Shroud") || !this.canTarget(p)) continue;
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
    this.table.ticks++;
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
      if (!all && !this.payWard(p, from)) return;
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
  /** Damage to us after anything that doubles it (Fiendish Duo, across the table). */
  takes(n: number): number {
    for (const q of this.opps) for (const p of q.bf) if (p.card.m.doubleToOpp && !p.token) n *= 2;
    return n;
  }
  /** Lose life. Combat damage has been through takes() already; other damage ("burn") goes through it here. */
  loseLife(n: number, by: Player, how: string) {
    if (n <= 0 || !this.alive) return;
    if (how === "burn") n = this.takes(n);
    this.table.ticks++;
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
  removePerm(p: Perm, how: "destroy" | "exile" | "bounce" | "damage" | "sacrifice", from: string, by: Player = this, note = true, warpOut = false) {
    const c = this.ctl(p);
    if (!c.bf.includes(p)) return;
    const wasCreature = c.isCreature(p);
    const fight = this.table.combat;
    if (wasCreature && how === "damage" && fight) for (const r of this.table.players) if (r.alive && r !== fight.att && r !== fight.def) { r.ev("oppCombatKills"); if (fight.forcedBy.has(r)) r.ev("forcedCombatKills"); }
    // "If a creature an opponent controls would die, exile it instead" (Vren): it never dies, so no dies triggers.
    const instead = wasCreature && (how === "destroy" || how === "damage" || how === "sacrifice") ? this.table.diesToExile(p, c) : undefined;
    this.table.ticks++;
    c.bf = c.bf.filter((q) => q !== p);
    if (instead) how = "exile";
    const died = how === "destroy" || how === "damage" || how === "sacrifice";
    const creature = wasCreature;
    const verb = { destroy: "destroys", damage: "kills", exile: "exiles", bounce: "returns", sacrifice: "sacrifices" }[how];
    if (instead) this.say(`  ${p.card.name}${c !== this ? ` (${c.name})` : ""} would die: exiled instead (${instead.card.name})`);
    else if (how !== "sacrifice") this.say(`  ${from} ${verb} ${p.card.name}${c !== this ? ` (${c.name})` : ""}`);
    if (note && p.owner === c) c.noteHurt(p.card.name, by, { destroy: "destroyed", damage: "killed", exile: "exiled", bounce: "bounced", sacrifice: "died" }[how]);
    // Comes back: "when this dies, return it" (Undying Malice), or an Aura that returns it when it dies or is exiled
    // (Kaya's Ghostform). A commander goes to the graveyard (or exile) for it, not the command zone.
    const ghost = p.token || p.exileIfLeaves ? undefined : this.table.players.flatMap((q) => q.bf.filter((a) => a.attachedTo === p.uid && a.card.m.returnsAttached && (died || (how === "exile" && a.card.m.returnsAttached.exile))).map((a) => ({ a, q })))[0];
    const shield = died && !p.token && !p.exileIfLeaves ? p.shield?.[0] : undefined;
    const back = shield ? { to: p.owner, tapped: shield.tapped, counter: shield.counter, from: shield.from, treasure: !!shield.treasure } : ghost ? { to: ghost.q, tapped: false, counter: false, from: ghost.a.card.name, treasure: false } : undefined;
    // A commander that would leave for the graveyard, exile or a hand goes to the command zone instead (a replacement: it
    // was never exiled, so Vren doesn't count it).
    const toCommand = !p.token && c.isCommander(p) && !back && !p.flickering;
    this.table.left.push({ perm: p, ctl: c, to: toCommand ? "Command" : died ? "Graveyard" : how === "exile" ? "Exile" : "Hand" });
    if (!p.token) {
      const o = p.owner;
      const card = p.front ?? p.card;
      if (toCommand) { o.command.push(card); this.say(`  ${p.card.name} goes to the command zone`); }
      else if (how === "exile" || p.exileIfLeaves) { o.exile.push(card); if (p.warped && how === "exile" && warpOut) o.warped.push(card); }
      else if (how === "bounce") o.hand.push(card);
      else { o.graveyard.push(card); o.toYard([card], "Battlefield"); }
    }
    if (p.exiled?.length) {
      for (const x of p.exiled) {
        x.owner.exile = x.owner.exile.filter((k) => k !== x.card);
        this.say(`  ${x.card.name} returns (${p.card.name} left)`);
        x.owner.enter(x.card);
      }
    }
    if (died && !p.token && p.card.m.dies?.length && !p.card.m.generic) c.resolve(p.card.m.dies, `${p.card.name} dies`, 0, p);
    if (!p.token && p.card.m.leaves?.length && !p.card.m.generic) c.resolve(p.card.m.leaves, `${p.card.name} leaves`, 0, p);
    this.table.fire({ kind: "zone", perm: p, card: p.card, ctl: c, from: "Battlefield", to: died ? "Graveyard" : how === "exile" ? "Exile" : "Hand" });
    for (const q of this.table.players) for (const a of [...q.bf]) {
      if (a.attachedTo !== p.uid) continue;
      a.attachedTo = undefined;
      if (a.card.m.aura) q.removePerm(a, "sacrifice", a.card.name, q, false);
    }
    if (died && creature && !p.exileIfLeaves && !(!p.token && c.isCommander(p))) p.owner.recover();
    if (died) {
      c.trigCard = p.token ? undefined : { card: p.card, owner: p.owner };
      this.table.emit("dies", c, { m: p.card.m, perm: p, land: !!p.asLand });
      c.trigCard = undefined;
    }
    if (back && back.to.alive) {
      const card = p.front ?? p.card;
      const o = p.owner;
      if (!o.graveyard.includes(card) && !o.exile.includes(card)) return; // already gone elsewhere
      o.graveyard = o.graveyard.filter((k) => k !== card);
      o.exile = o.exile.filter((k) => k !== card);
      this.say(`  ${p.card.name} returns to the battlefield${back.tapped ? " tapped" : ""}${back.counter ? " with a +1/+1 counter" : ""} (${back.from})`);
      back.to.enter(card, back.tapped, died ? "Graveyard" : "Exile", o);
      const n = back.to.bf.find((q) => q.card === card);
      if (n && back.counter) { n.power++; n.toughness++; }
      if (back.treasure) c.treasure(1, false, back.from); // "and you create a Treasure": whoever cast the save
      back.to.ev("saved");
    }
    void creature;
  }

  /** In response to something that would kill a creature of ours worth keeping (the commander above all): cast a
   *  "when this dies, return it" instant on it (Undying Malice), if one is in hand and affordable. An Aura that
   *  returns it already covers it. Exile isn't covered by these. True if the creature will come back. */
  trySave(p: Perm, why: string, exile = false): boolean {
    if (this.table.solo || this.fixed || p.token || p.exileIfLeaves || !this.bf.includes(p)) return false;
    if (this.bf.some((a) => a.attachedTo === p.uid && a.card.m.returnsAttached && (!exile || a.card.m.returnsAttached.exile))) return true;
    if (exile) return false;
    if (p.shield?.length) return true;
    if (!this.isCommander(p) && this.permValue(p) < 8) return false;
    const pick = this.saveCard();
    if (!pick) return false;
    this.saving = p;
    this.say(`(in response to ${why})`);
    this.cast(pick, false, this.costOf(pick), 0, []);
    this.saving = undefined;
    return !!p.shield?.length;
  }
  /** The cheapest "when this dies, return it" instant in hand that we can pay for now, on top of `also`. */
  private saveCard(also?: Cost): GameCard | undefined {
    return this.hand.filter((c) => c.m.spell.some((e) => e.k === "diesReturn") && pay(this.sources(), also ? addCost(this.costOf(c), also) : this.costOf(c)))
      .sort((a, b) => costValue(this.costOf(a)) - costValue(this.costOf(b)))[0];
  }
  /** Would this creature of ours come back if it died now (an Aura or a shield on it, or a save in hand we could
   *  still pay for after `also`)? */
  private covered(p: Perm, also?: Cost, exile = false): boolean {
    if (this.bf.some((a) => a.attachedTo === p.uid && a.card.m.returnsAttached && (!exile || a.card.m.returnsAttached.exile))) return true;
    if (exile || p.token) return false;
    return !!p.shield?.length || !!this.saveCard(also);
  }

  /** What a token we give away for a removal spell costs us (Pongify's Ape, Hour of Need's 4/4 flying Sphinx). */
  private tokenCost(t: { power: number; toughness: number; kw?: string[] }): number {
    if (t.power <= 1 && t.toughness <= 1) return 1.5;
    return 3 + Math.max(0, t.power - 3) * 1.5 + (t.kw?.includes("Flying") ? 1 : 0);
  }
  /** One target of "any number of target creatures": worth more than the token its controller gets for it. */
  private worthHitting(e: Extract<Effect, { k: "removal" }>, p: Perm): boolean {
    const q = this.ctl(p);
    if (q === this || !q.isCreature(p) || this.kw(p, "Hexproof") || this.kw(p, "Shroud")) return false;
    const gain = e.how === "exile" || this.table.diesToExile(p, q) ? this.exileGain(1) : 0;
    return this.permValue(p) * this.ownerWeight(q) - (e.token ? this.tokenCost(e.token) : 0) + gain > 0;
  }
  /** What a sacrifice of one of these types ("Artifact,Creature") gives up: our least valuable one, never the commander. */
  private sacFodder(what: string): Perm | undefined {
    const types = what.split(",");
    return this.bf.filter((q) => types.some((t) => (t === "Creature" ? this.isCreature(q) : q.card.m.types.includes(t) || (t === "Artifact" && (q.token === "Treasure" || q.token === "Gold")))) && !this.isCommander(q))
      .sort((a, b) => this.permValue(a) - this.permValue(b))[0];
  }
  /** How much life we pay into Plague of Vermin: up to 10, keeping 20 (or twice the power across the table, if
   *  that's more). The opponents match it, so more only floods the table with Rats while our life is what Boros
   *  Blitz is after. */
  private auctionPay(): number {
    const power = this.opps.reduce((n, q) => n + q.creatures().reduce((k, x) => k + q.powerOf(x), 0), 0);
    return Math.max(0, Math.min(10, this.life - Math.max(20, power * 2)));
  }

  /** What an overloaded spell hits: everything it could have targeted, without targeting it. */
  private allTargets(e: Extract<Effect, { k: "removal" }>): Perm[] {
    return this.opps.flatMap((q) => q.bf.filter((p) => this.matches(p, e.target, true) && !(e.how === "destroy" && this.kw(p, "Indestructible"))));
  }
  private removal(e: Extract<Effect, { k: "removal" }>, from: string, src?: Perm, x = 0) {
    if (this.table.solo) return;
    // X targets (Hide on the Ceiling, Curse of the Swine): the best X, one at a time.
    if (e.targets === "X" || e.targets === "any") {
      // Targets are chosen as it's cast: the tokens it gives (Curse of the Swine's Boars) come after, so none is hit.
      // Any number (Hour of Need): one, and one more for each strive paid, each only if it's worth its token.
      const victims: Player[] = [];
      const one = { ...e, targets: undefined, token: undefined };
      const n = e.targets === "any" ? 1 + this.strives : x;
      for (let i = 0; i < n; i++) {
        const t = this.bestTarget(one);
        if (!t?.perm) break;
        if (e.targets === "any" && !this.worthHitting(e, t.perm)) break;
        const q = this.ctl(t.perm);
        if (!this.removalOne(one, from, src)) break;
        victims.push(q);
      }
      if (e.token) for (const q of victims) {
        const tk = q.token("creature", e.token.type, e.token.power, e.token.toughness, e.token.kw);
        q.say(`  ${q.name} gets a ${e.token.power}/${e.token.toughness} ${e.token.type} token`);
        q.creatureEntered(tk);
      }
      return;
    }
    this.removalOne(e, from, src);
  }
  /** One target's worth of removal; false if there was nothing to hit. */
  private removalOne(e: Extract<Effect, { k: "removal" }>, from: string, src?: Perm): boolean {
    if (e.all) {
      const hit = this.allTargets(e);
      if (!hit.length) this.say(`  ${from}: nothing to hit`);
      for (const p of hit) {
        if (e.how === "destroy" && this.ctl(p).tryRegen(p, from)) continue;
        this.removePerm(p, e.how, from);
      }
      return hit.length > 0;
    }
    const n = e.n == null ? 0 : this.amount(e.n, from);
    // It's happening anyway, so damage that can hit a player does when there's nothing better (Spiteful Prankster).
    const face = e.how === "damage" && e.target.players && n > 0 ? this.drainTarget(n)[0] : undefined;
    const t = this.bestTarget(e) ?? (face ? { player: face, perm: undefined } : null);
    if (!t) { this.say(`  ${from}: nothing to hit`); return false; }
    if (t.player) {
      this.say(`  ${from}: ${t.player.takes(n)} damage to ${t.player.name}`);
      t.player.loseLife(n, this, "burn");
      return true;
    }
    const p = t.perm!;
    if (!this.payWard(p, from)) return false;
    const victim = this.ctl(p);
    const power = victim.powerOf(p);
    if (victim !== this && (e.how === "destroy" || e.how === "damage") && !e.noRegen && victim.tryRegen(p, from)) return true;
    if (victim !== this && victim.saveBySac(p, `in response to ${from}`)) return true;
    if (e.how !== "bounce") victim.trySave(p, from, e.how === "exile");
    if (e.how === "exile" && src && (src.card.m.holdsExiled || e.until) && !p.token) {
      // Oblivion Ring: removed into the ring, back when it leaves.
      this.removePerm(p, "exile", from);
      // (A commander goes to the command zone instead, and isn't held.)
      if (p.owner.exile.includes(p.card)) (src.exiled ??= []).push({ card: p.card, owner: p.owner });
    } else if (e.back && !p.token) {
      // Exiled and returned: a commander is let go to exile for it.
      p.flickering = true;
      this.removePerm(p, "exile", from);
      const card = p.front ?? p.card;
      if (p.owner.exile.includes(card)) {
        if (e.back === "end") { this.table.returnAtEnd.push({ card, owner: p.owner }); this.say(`  (${card.name} returns at the next end step)`); }
        else {
          p.owner.exile = p.owner.exile.filter((k) => k !== card);
          p.owner.enter(card);
          const n = p.owner.bf.find((q) => q.card === card);
          if (n && e.counter) { n.power++; n.toughness++; }
          this.say(`  ${card.name} returns to the battlefield${e.counter ? " with a +1/+1 counter" : ""}`);
        }
      }
    } else this.removePerm(p, e.how, from);
    if (e.lifeForPower) victim.gainLife(power, `${victim.name} (${p.card.name}'s power)`);
    if (e.pair) {
      const other = victim.creatures().filter((x) => this.matches(x, e.target)).sort((a, b) => victim.permValue(a) - victim.permValue(b))[0];
      if (other) { other.power += e.pair; other.toughness += e.pair; this.table.ticks++; this.say(`  ${other.card.name} (${victim.name}) gets ${e.pair} +1/+1 counters`); }
    }
    if (e.token) {
      const tk = victim.token("creature", e.token.type, e.token.power, e.token.toughness, e.token.kw);
      victim.say(`  ${victim.name} gets a ${e.token.power}/${e.token.toughness} ${e.token.type} token`);
      victim.creatureEntered(tk);
    }
    return true;
  }

  private wipe(e: Extract<Effect, { k: "wipe" }>, from: string) {
    if (this.table.solo) return;
    let x: number | undefined;
    if (e.how === "shrink") {
      x = this.shrinkX(e);
      this.loseLife(x, this, "life paid");
      this.say(`  ${from}: X = ${x} (pays ${x} life)`);
    }
    // Odd or even, or the creature type it spares: whichever does the most for us.
    if (this.wipeChoices(e).length > 1) {
      e = this.bestChoice(e, x);
      this.say(`  ${from}: chooses ${typeof e.parity === "string" ? e.parity : `${e.exceptType}`}`);
    }
    if (e.players && e.how === "damage") {
      const n = this.amount(e.n ?? 0, from);
      for (const q of this.table.players.filter((r) => r.alive)) q.loseLife(n, this, "burn");
    }
    // All at once: a "would die, exile it instead" permanent (Vren) still applies to the rest, so it goes last.
    const hit = this.table.players.filter((q) => q.alive).flatMap((q) => q.bf.filter((p) => this.wipeHits(p, e, x)))
      .sort((a, b) => Number(!!a.card.m.diesToExile) - Number(!!b.card.m.diesToExile));
    this.say(`  ${from}: ${hit.length} creature${hit.length === 1 ? "" : "s"} ${e.how === "bounce" ? "returned" : e.how === "exile" ? "exiled" : "die"}`);
    if (e.how !== "bounce") for (const p of hit) this.ctl(p).trySave(p, from, e.how === "exile");
    for (const p of hit) {
      if ((e.how === "destroy" || e.how === "damage") && !e.noRegen && this.ctl(p).tryRegen(p, from)) continue;
      if (e.how !== "bounce" && this.ctl(p).saveBySac(p, `in response to ${from}`)) continue;
      if (this.ctl(p).seat === 0 && p.owner.seat === 0 && this.seat !== 0) this.table.players[0].noteHurt(p.card.name, this, "wiped");
      this.removePerm(p, e.how === "bounce" ? "bounce" : e.how === "exile" ? "exile" : "sacrifice", from, this, false);
    }
  }

  /** Mana to keep up through the other turns: a fog when the attacks coming could hurt, else (a control seat) a counterspell. */
  private reserveCost(): Cost | null {
    // Our commander out and a save in hand: keep its mana up (the cheapest).
    if (!this.fixed && this.bf.some((p) => this.isCommander(p) && p.owner === this && this.isCreature(p))) {
      const save = this.hand.filter((c) => c.m.spell.some((e) => e.k === "diesReturn")).map((c) => this.costOf(c)).sort((a, b) => costValue(a) - costValue(b))[0];
      if (save) return save;
    }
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
    const fits = (e: Effect) => e.k === "counter" && (!e.types || e.types.some((t) => m.types.includes(t))) && (e.what === "any" || (e.what === "creature" ? m.types.includes("Creature") : !m.types.includes("Creature")));
    const options = this.hand.filter((c) => c.m.spell.some(fits))
      .map((c) => ({ c, cost: this.costOf(c), e: c.m.spell.find(fits) as Extract<Effect, { k: "counter" }> }))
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
      this.spellsCast.add(o.c.name);
      this.graveyard.push(o.c);
      this.say(`  ${o.c.name} counters ${card.name}${caster.seat === 0 ? "" : ` (${caster.name})`}`);
      caster.noteHurt(card.name, this, "countered");
      this.ev("countered");
      if (o.e.treasures && m.mv) this.treasure(m.mv, false, o.c.name);
      if (o.e.gift) {
        const g = o.e.gift;
        caster.creatureEntered(caster.token("creature", g.type, g.power, g.toughness, g.kw));
        this.say(`  ${caster.seat === 0 ? "We get" : `${caster.name} gets`} a ${g.power}/${g.toughness} ${g.type} token`);
      }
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
      for (const t of p.card.m.generic ? [] : p.card.m.tableTriggers ?? []) {
        if (t.on !== on) continue;
        if (t.who === "you" ? actor !== this : t.who === "opponent" ? actor === this : false) continue;
        if (on === "damaged" && data.victim !== this) continue;
        if (on === "attacked" && data.victim !== this) continue;
        const m = data.m;
        if (t.types?.length && m && !t.types.some((x) => (x === "Land" ? !!data.land || !!m.land : m.types.includes(x) || this.typed(m, x, { perm: data.perm, ctl: actor })))) continue;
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
      if (m.dead) return false;
      const types = m.land ? ["Land", ...m.types] : m.types;
      const ok = e.types.some((t) => (t === "Permanent" ? !types.includes("Instant") && !types.includes("Sorcery") : types.includes(t) || this.typed(m, t)));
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
    return this.graveyard.filter((c) => !c.m.land && types.some((t) => this.typed(c.m, t)));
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
  private abilityValue(effects: Effect[], src?: Perm): number {
    let v = 0;
    for (const e of effects) {
      switch (e.k) {
        case "token": v += (e.power + e.toughness * 0.5) * (typeof e.n === "number" ? e.n : 1); break;
        case "modes": { const best = Math.max(-Infinity, ...e.modes.map((m) => this.abilityValue(m, src))); if (best === -Infinity) return best; v += best; break; }
        case "forge": {
          if (e.api === "Goad" || (e.api === "Pump" && e.p.IsCurse)) {
            const to = this.goadTargets(e, src)[0];
            if (!to) return -Infinity;
            v += e.api === "Goad" ? this.ctl(to).powerOf(to) * 0.5 : 0.3;
          } else v += 0.5;
          break;
        }
        case "drain": { const n = this.amount(e.n, src?.card.name ?? ""); v += this.opps.some((q) => q.life <= n) ? 100 : n * (e.target ? 1 : this.opps.length); break; }
        case "removal": { if (this.table.solo) return -Infinity; const t = this.bestTarget(e); if (!t) return -Infinity; v += t.value; break; }
        case "sacrifice": { const q = this.sacFodder(e.what); if (!q) return -Infinity; v -= this.permValue(q); break; }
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
    const fits = (t?: string) => !t || t === "Creature" || this.typed(p.card.m, t, { perm: p });
    const abs = [...(p.card.m.regen ?? []).filter((r) => !r.affected), ...this.bf.filter((q) => !q.token && !q.card.m.generic).flatMap((q) => (q.card.m.regen ?? []).filter((r) => r.affected && fits(r.affected))),
      ...this.staticsOn(p).filter((e) => e.s.grantRegen).map((e) => ({ cost: e.s.grantRegen! }))]
      .sort((a, b) => costValue(a.cost) - costValue(b.cost));
    for (const r of abs) {
      const counter = "counter" in r && r.counter;
      if (counter && (p.toughness <= 1 || p.power <= p.card.m.power)) continue; // no counter to spare
      const pm = pay(this.sources().filter((s) => s.id !== String(p.uid)), r.cost);
      if (!pm) continue;
      if (counter) { p.power -= 1; p.toughness -= 1; this.table.ticks++; }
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
        const impulse = a.effects.some((e) => e.k === "impulse");
        if ((!a.effects.some((e) => e.k === "tutor") && !impulse) || a.level || !this.canFind(a.effects)) continue;
        if (impulse && (p.usedImpulse || !this.library.length)) continue;
        if (a.sacTreasure) {
          const t = this.bf.find((q) => q.token === "Treasure" || q.token === "Gold");
          if (!t) continue;
          p.usedImpulse = true;
          this.say(`Activate ${p.card.name}: sacrifice a Treasure, ${a.label.split(". ")[0].toLowerCase()}`);
          this.bf = this.bf.filter((q) => q !== t);
          this.table.emit("sacrificed", this, { m: t.card.m, perm: t });
          this.resolve(a.effects, p.card.name, 0, p);
          return true;
        }
        if (impulse) p.usedImpulse = true;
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
    const of = (t: string) => mine.filter((p) => t === "Creature" || this.typed(p.card.m, t, { perm: p })).length
      + (m.types.includes("Creature") && (t === "Creature" || this.typed(m, t)) ? 1 : 0);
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
      this.spellsCast.add(c.name);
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
    const before = [this.lastTarget, this.asking] as const;
    this.lastTarget = undefined;
    if (src) this.asking = src.card.m;
    this.resolveAll(effects, from, x, src);
    [this.lastTarget, this.asking] = before;
  }
  private resolveAll(effects: Effect[], from: string, x: number, src?: Perm) {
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
        case "removal": this.removal(e, from, src, x); break;
        case "copyCreature": {
          const ts = this.copyTargets(e).slice(0, 1 + this.strives);
          if (!ts.length) this.say(`  ${from}: nothing to copy`);
          const n = this.amount(e.n, from);
          for (const t of ts) {
            if (!this.payWard(t, from)) continue;
            // Five copies of a legendary creature: only one stays.
            for (let k = t.card.m.legendary ? 1 : n; k > 0; k--) this.copyToken(t.card.m, t.card.name, e);
          }
          break;
        }
        case "modes": {
          const best = e.modes.map((m) => ({ m, v: this.abilityValue(m, src) })).filter((o) => o.v > -Infinity).sort((a, b) => b.v - a.v).slice(0, e.pick);
          if (!best.length) this.say(`  ${from}: no mode does anything`);
          for (const o of best) this.resolve(o.m, from, x, src);
          break;
        }
        case "counters": {
          const n = this.amount(e.n, from);
          if (e.type) {
            if (src && this.bf.includes(src)) { (src.marks ??= {})[e.type] = (src.marks[e.type] ?? 0) + n; this.table.ticks++; this.say(`  ${from}: ${e.type.toLowerCase()} counter (${src.marks[e.type]})`); }
            break;
          }
          const ps = e.who === "best" ? [this.bestOwn(this.bf)].filter((p): p is Perm => !!p) : e.who === "all" ? this.creatures() : src && this.bf.includes(src) ? [src] : [];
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
        case "edict": {
          // They choose: their least valuable creature (among those of the greatest mana value, if it says so).
          const victims = e.target ? [this.edictTarget(e)?.q].filter((q): q is Player => !!q) : this.opps;
          if (!victims.length) { this.say(`  ${from}: no creature to take`); break; }
          for (const q of victims) {
            const p = q.edictPick(e);
            if (p) {
              if (e.exile) { q.say(`  ${from}: ${q.name} exiles ${p.card.name}`); q.removePerm(p, "exile", from, this, false); }
              else { q.say(`  ${from}: ${q.name} sacrifices ${p.card.name}`); q.sacrificePerm(p, from); }
            }
            if (e.graveyard && q.graveyard.length) { q.say(`  ${from}: ${q.name} exiles their graveyard (${q.graveyard.length})`); q.exile.push(...q.graveyard); q.graveyard = []; }
          }
          break;
        }
        case "sacrifice": {
          const p = this.sacFodder(e.what);
          if (p) this.sacrificePerm(p, from);
          break;
        }
        case "discover": this.cascade({ uid: -1, name: from, m: { ...blankModel(from, null), mv: e.n + 1 } }, false, e.n); break;
        case "impulse": {
          const got = this.library.splice(0, e.n);
          this.exile.push(...got);
          this.playable.push(...got);
          if (got.length) this.say(`  ${from}: exiles ${got.map((c) => c.name).join(", ")} (may play this turn)`);
          break;
        }
        case "extraLandDrop": this.bonusLands++; break;
        case "transform": {
          const back = src?.card.m.back;
          if (!src || !back || !this.bf.includes(src)) break;
          src.front ??= src.card;
          src.card = { ...src.card, m: back, name: back.name };
          src.power = back.power;
          src.toughness = back.toughness;
          src.lore = undefined;
          this.say(`  ${from}: transforms into ${back.name}`);
          break;
        }
        case "loot": {
          // Discard what we don't want (spare lands, spells far beyond our mana), then draw as many.
          const next = potential(this.everythingUntapped()) + 1;
          const lands = this.lands().length;
          const spare = this.hand.filter((c) => (c.m.land ? lands + this.hand.filter((k) => k.m.land).length > 6 : c.m.mv > next + 2 || !!this.held(c.m)))
            .sort((a, b) => Number(!!b.m.dead) - Number(!!a.m.dead) || b.m.mv - a.m.mv).slice(0, e.n);
          if (!spare.length) { this.say(`  ${from}: keeps the hand`); break; }
          this.hand = this.hand.filter((c) => !spare.includes(c));
          this.graveyard.push(...spare);
          this.say(`  ${from}: discards ${spare.map((c) => c.name).join(", ")}`);
          this.toYard(spare, "Hand");
          this.draw(spare.length, `  ${from} draws`);
          break;
        }
        case "untap": {
          if (e.first && this.combatNo > 1) break;
          const ps = e.who === "self" ? (src && this.bf.includes(src) ? [src] : []) : this.creatures().filter((p) => (e.who === "attacked" ? !!p.attackedThisTurn?.length : e.who === "all" || p !== src));
          for (const p of ps) p.tapped = false;
          if (ps.length) this.say(`  ${from}: untaps ${e.who === "self" ? ps[0].card.name : `${ps.length} creature${ps.length === 1 ? "" : "s"}`}`);
          break;
        }
        case "extraCombat":
          if (e.first && this.combatNo > 1) break;
          if (this.combatNo + this.table.extraCombats >= 4) break;
          // Before combat (World at War's rebound), it's still the one after the second main phase.
          if (this.phaseNow === "upkeep") { this.lateCombats++; this.say(`  ${from}: an additional combat after the second main phase`); break; }
          this.table.extraCombats++;
          this.say(`  ${from}: an additional combat after this one`);
          break;
        case "extraTurn": this.table.extraTurns.set(this, (this.table.extraTurns.get(this) ?? 0) + 1); this.say(`  ${from}: an extra turn after this one`); break;
        case "forge": this.runForge(e, from, src); break;
        case "fog": this.table.fogged = true; this.say(`  ${from}: combat damage is prevented this turn`); break;
        case "wipe": this.wipe(e, from); break;
        case "counter": break; // only as an answer (tryCounter)
        case "drain":
        case "faceDamage": {
          if (this.table.solo) break;
          const n = this.amount(e.n, from);
          const who = e.k === "faceDamage" && e.who === "attacker" ? (this.trigCtl ? [this.trigCtl] : []) : e.k === "faceDamage" && e.who === "defender" ? (this.combatTarget ? [this.combatTarget] : []) : e.k === "drain" && e.target ? this.drainTarget(n) : this.opps;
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
          if (e.pt != null) { const pt = this.amount(e.pt, from); this.resolve([{ ...e, n, power: pt, toughness: pt, pt: undefined }], from, x, src); break; }
          // "That player creates ..." (Goblin Spymaster, Rite of the Raging Storm), "that attacking player ..." (Ellie).
          // "Target opponent creates ..." (Clackbridge Troll's Goats): the opponent with the least power on the battlefield.
          if (e.to === "opponent") {
            const q = [...this.opps].sort((a, b) => a.creatures().reduce((n, x) => n + a.powerOf(x), 0) - b.creatures().reduce((n, x) => n + b.powerOf(x), 0) || b.life - a.life)[0];
            if (q) { this.say(`  ${from}: ${q.name} gets ${n} ${e.power}/${e.toughness} ${e.type} token${n > 1 ? "s" : ""}`); q.resolve([{ ...e, to: undefined }], from); }
            break;
          }
          if (e.to) {
            const to = e.to === "player" ? this.trigPlayer : this.trigCtl;
            if (to && to !== this) { to.resolve([{ ...e, to: undefined }], from); break; }
            if (!to) break;
          }
          // "Each player creates ..." (Koloth): every player at the table gets them.
          if (e.each && !this.table.solo) {
            for (const q of this.opps) {
              for (let i = 0; i < n; i++) { const t = q.token("creature", e.type, e.power, e.toughness, e.kw, e.allTypes); if (e.cantBlock) t.card.m = { ...t.card.m, cantBlock: true }; q.creatureEntered(t); }
            }
            this.say(`  ${from}: each opponent gets ${n} ${e.power}/${e.toughness} ${e.type} token${n > 1 ? "s" : ""} too`);
          }
          for (let i = 0; i < n; i++) {
            const t = this.token("creature", e.type, e.power, e.toughness, e.kw, e.allTypes);
            if (e.cantBlock) t.card.m = { ...t.card.m, cantBlock: true };
            if (e.allAttack) t.card.m = { ...t.card.m, allAttack: true };
            if (e.name) t.card = { ...t.card, name: e.name };
            if (e.sacEnd) t.sacEnd = true;
            if (e.statics?.length) t.card.m = { ...t.card.m, generic: true, statics: e.statics }; // Vren's Rats: +1/+1 for each other Rat
            t.tapped = !!e.tapped;
            this.ev("tokens");
            if (e.attacking && this.combatAttackers) { this.combatAttackers.push(t); t.attacking = true; if (this.combatTarget) t.attackedThisTurn = [this.combatTarget]; }
            this.creatureEntered(t);
          }
          this.say(`  ${from}: ${n} ${e.power}/${e.toughness} ${e.type} token${n > 1 ? "s" : ""}`);
          break;
        }
        case "oppMaySac": {
          // An opponent gives up a creature to stop it when one is cheap to lose (power 1 or less, a token first): the
          // one with the lowest life, since it's the likeliest to be attacked.
          if (this.table.solo || !src || !this.bf.includes(src) || src.tapped) break;
          const pick = [...this.opps].sort((a, b) => a.life - b.life)
            .map((q) => ({ q, c: q.creatures().filter((x) => q.powerOf(x) <= 1 && !q.isCommander(x)).sort((a, b) => Number(!!b.token) - Number(!!a.token) || q.permValue(a) - q.permValue(b))[0] }))
            .find((x) => x.c);
          if (!pick) { this.say(`  ${from}: no opponent sacrifices a creature`); break; }
          this.say(`  ${from}: ${pick.q.name} sacrifices ${pick.c.card.name}; ${src.card.name} is tapped`);
          pick.q.sacrificePerm(pick.c, from);
          src.tapped = true;
          this.resolve(e.then, from, 0, src);
          break;
        }
        case "lifeAuction": {
          // We pay first; each opponent pays as much as we did, keeping 20 life. Nobody pays in the next round, so it ends.
          const ours = this.auctionPay();
          const paid = new Map<Player, number>([[this, ours]]);
          for (const q of this.opps) paid.set(q, Math.min(ours, Math.max(0, q.life - 20)));
          for (const [q, n] of paid) {
            if (!n) continue;
            q.loseLife(n, this, "life paid");
            for (let i = 0; i < n; i++) q.creatureEntered(q.token("creature", e.token.type, e.token.power, e.token.toughness));
          }
          this.say(`  ${from}: ${[...paid].map(([q, n]) => `${q === this ? "we" : q.name} pay${q === this ? "" : "s"} ${n} life`).join(", ")}; each gets that many ${e.token.power}/${e.token.toughness} ${e.token.type} tokens`);
          break;
        }
        case "diesReturn": {
          // On the creature it was cast to save, or else our best one.
          const p = this.saving && this.bf.includes(this.saving) ? this.saving : this.bestOwn(this.creatures().filter((q) => !q.token));
          if (!p) { this.say(`  ${from}: no creature of ours to put it on`); break; }
          (p.shield ??= []).push({ tapped: e.tapped, counter: e.counter, from, ...(e.treasure ? { treasure: true } : {}) });
          this.say(`  ${from}: ${p.card.name} will return if it dies this turn`);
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
            this.toYard([worst], "Hand");
          }
          break;
        }
      }
    }
  }

  private token(kind: "Treasure" | "Gold" | "Lander" | "creature", type = "", power = 0, toughness = 0, kw?: string[], allTypes?: boolean): Perm {
    const m = kind === "Treasure" ? TREASURE : kind === "Gold" ? GOLD : kind === "Lander" ? LANDER : { ...blankModel(`${type} token`, null), types: ["Creature"], subtypes: [type], power, toughness, ...(kw?.length ? { kw, haste: kw.includes("Haste"), lifelink: kw.includes("Lifelink"), doubleStrike: kw.includes("Double Strike") } : {}), ...(allTypes ? { allTypes } : {}) };
    const p: Perm = { uid: ++this.uid + 100000, card: { uid: this.uid, name: m.name, m }, owner: this, tapped: false, sick: true, token: kind, power, toughness };
    this.bf.push(p);
    this.table.ticks++;
    this.table.fire({ kind: "zone", perm: p, card: p.card, ctl: this, from: "None", to: "Battlefield" });
    return p;
  }

  private treasure(n: number, tapped: boolean, from: string) {
    const want = n + this.statics().extraTreasure;
    // Treasures that make the next hit bigger (The Reaver Cleaver and Storm-Kiln Artist) multiply each combat, and
    // past this many they only slow the game down.
    const total = Math.min(want, Math.max(0, MAX_TREASURES - this.bf.filter((p) => p.token === "Treasure").length));
    for (let i = 0; i < total; i++) this.token("Treasure").tapped = tapped;
    this.say(`  ${from}: ${total} Treasure${total === 1 ? "" : "s"}${tapped ? " (tapped)" : ""}${total < want ? ` (of ${want}: stopped at ${MAX_TREASURES})` : ""}`);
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
    if (m.dead || m.types.includes("Land")) return false;
    if (f.types.length && !f.types.some((t) => m.types.includes(t))) return false;
    if (f.subtype && !this.typed(m, f.subtype)) return false;
    if (f.color && !m.colors.includes(f.color)) return false;
    const max = f.maxMv === "X" ? x : f.maxMv;
    return !(max != null && m.mv > max);
  }

  private tutor(f: CardFilter, dest: "hand" | "battlefield", x: number, from: string) {
    const ok = (c: GameCard) => {
      const m = c.m;
      if (m.dead || m.types.includes("Land")) return false;
      if (f.types.length && !f.types.some((t) => m.types.includes(t))) return false;
      if (f.subtype && !this.typed(m, f.subtype)) return false;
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
  private landOptions(): { card: GameCard; land: LandModel; from: "hand" | "graveyard" | "top" | "exile"; mdfc: boolean }[] {
    const s = this.statics();
    const out: { card: GameCard; land: LandModel; from: "hand" | "graveyard" | "top" | "exile"; mdfc: boolean }[] = [];
    for (const c of this.playable) if (c.m.land && this.exile.includes(c)) out.push({ card: c, land: c.m.land, from: "exile", mdfc: false });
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
    if (best.from === "exile") { this.exile = this.exile.filter((c) => c !== best.card); this.playable = this.playable.filter((c) => c !== best.card); }
    this.landsPlayed++;
    const notes = [
      best.from !== "hand" ? `from ${best.from === "top" ? "the top of the library" : best.from === "exile" ? "exile" : "the graveyard"}` : "",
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
    this.table.ticks++;
    this.ev("lands");
    if (card.m.land === land && this.fx(card.m, "etb").length) this.resolve(this.fx(card.m, "etb"), card.name, 0, p);
    this.table.fire({ kind: "zone", perm: p, card, ctl: this, from: fetched ? "Library" : "Hand", to: "Battlefield" });
    this.landfall(p);
    if (!this.table.solo) this.table.emit("enters", this, { m: card.m, perm: p, land: true });
    if (land.bounce) this.resolve([{ k: "bounceLand" }], card.name);
    // Fetch lands: crack now (thins the deck, triggers landfall again).
    const f = land.fetch;
    // (At a table, not with the life it would cost us the game.)
    if (f && (f.onEnter || (!f.cost.generic && !f.cost.pips.length)) && (this.table.solo || this.life > f.life + 2)) this.crack(p);
  }

  /** Cards just put into our graveyard: land cards among them trigger The Gitrog Monster. */
  private toYard(cards: GameCard[], from = "Library") {
    if (cards.length) this.table.fire({ kind: "zoneAll", cards, owner: this, from, to: "Graveyard" });
    if (!cards.some((c) => c.m.land)) return;
    for (const p of [...this.bf]) if (p.card.m.landToYard?.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.landToYard, `${p.card.name} (land to graveyard)`);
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
    this.table.fire({ kind: "sac", perm: p, ctl: this });
  }

  private landfall(p: Perm) {
    // Ancient Greenwarden: each one makes our land triggers happen once more.
    const times = 1 + this.bf.filter((q) => q.card.m.landTriggersTwice && !q.token).length;
    const types = this.landTypes(p);
    for (let i = 0; i < times; i++) {
      for (const q of [...this.bf]) {
        if (q.token && q.token !== "stolen") continue;
        if (q.card.m.generic) continue; // through the event bus (putLand)
        if (q.card.m.landfall.length) { this.ev("landfall"); this.resolve(q.card.m.landfall, `${q.card.name} (landfall)`, 0, q); }
        for (const t of q.card.m.landfallIf ?? []) if (t.types.some((x) => types.includes(x))) { this.ev("landfall"); this.resolve(t.effects, `${q.card.name} (${t.types.join("/")})`, 0, q); }
      }
    }
    // Bloodghast: back from the graveyard.
    for (const c of this.graveyard.filter((k) => k.m.graveyardLandfall)) {
      this.graveyard = this.graveyard.filter((k) => k !== c);
      this.say(`  ${c.name} returns from the graveyard (landfall)`);
      this.enter(c, false, "Graveyard");
    }
  }

  // ---------- abilities with spare mana ----------
  /** Pestilence and Crypt Rats: d damage to each creature and each player, in black mana, with d whatever does the
   *  most for us (below Vren's toughness unless it can be saved; any damage is lethal from a deathtouch source). */
  private damageAll(): boolean {
    if (this.table.solo || this.fixed) return false;
    for (const p of [...this.bf]) {
      const d = p.card.m.damageAll;
      if (!d || !this.bf.includes(p)) continue;
      const unit: Cost = d.perX ? { generic: 0, pips: [["B"]], x: 0 } : d.cost!;
      const times = (k: number): Cost => ({ generic: unit.generic * k, pips: Array.from({ length: k }, () => unit.pips).flat(), x: 0 });
      const per = d.perX ? 1 : d.n ?? 1;
      const deathtouch = this.kw(p, "Deathtouch");
      let best = { k: 0, v: 0 };
      for (let k = 1; k <= 10 && pay(this.sources(), times(k)); k++) {
        const v = this.wipeValue({ k: "wipe", how: "damage", n: k * per, types: ["Creature"], players: true, ...(deathtouch ? { deathtouch } : {}) }, undefined, times(k)) - this.policy.wipeAt;
        if (v > best.v) best = { k, v };
      }
      if (!best.k) continue;
      const cost = times(best.k);
      const pm = pay(this.sources(), cost)!;
      this.spend(pm, cost);
      const n = best.k * per;
      this.say(`Activate ${p.card.name} for ${costText(cost)}: ${n} damage to each creature and each player`);
      this.wipe({ k: "wipe", how: "damage", n, types: ["Creature"], players: true, ...(deathtouch ? { deathtouch } : {}) }, p.card.name);
      this.table.sweep("ability");
      return true;
    }
    return false;
  }

  // prepareOnly: only prepare abilities (main 1, before spells); "goad": only goad abilities (main 1, after spells).
  private activate(eot: boolean, prepareOnly: boolean | "goad" = false): boolean {
    if (!prepareOnly && this.damageAll()) return true;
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
        // A goad lasts until our next turn: before combat, while the creature with the ability is untapped (Sly
        // Instigator), with the mana our spells left.
        const goads = a.use === "interact" && a.effects.some((e) => e.k === "forge" && e.api === "Goad");
        if (a.effects.some((e) => e.k === "forge" && e.api === "Goad" && e.p.AttackDraw === "True")) continue; // on their turns (goadOnTurnOf)
        if (prepareOnly === true && !prep) continue;
        if (prepareOnly === "goad" && !goads) continue;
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
        const fodder = (q: Perm) => q.token === "creature" && (!a.sacType || this.typed(q.card.m, a.sacType, { perm: q }));
        if (a.sacCreature && !this.bf.some(fodder)) continue;
        // Marrow-Gnawer: only when it makes more Rats than it costs.
        if (a.sacType) { const tk = a.effects.find((e) => e.k === "token"); if (tk && tk.k === "token" && this.amount(tk.n, p.card.name) - 1 < 2) continue; }
        const draws = a.effects.some((e) => e.k === "draw");
        const fetchesLand = a.effects.some((e) => e.k === "fetch");
        if (draws && a.sacSelf && p.card.m.mana) continue; // Mind Stone: keep the rock
        if (!eot && a.sacSelf && this.isCreature(p)) continue; // creatures sacrifice themselves at end of turn
        if (fetchesLand && !this.library.some((c) => c.m.land)) continue;
        const fills = a.effects.every((e) => e.k === "mill" || e.k === "surveil");
        if (fills && (!eot || !this.statics().fromGraveyard)) continue;
        if (a.use === "interact") {
          // A goad ability (Sly Instigator) or a pinger (Acorn Catapult) costs no card: worth using whenever there's
          // something worth goading or hitting.
          const bar = !a.sacSelf && a.effects.some((e) => (e.k === "forge" && e.api === "Goad") || e.k === "removal") ? -this.policy.removalMin + 0.01 : 0;
          if (this.table.solo || this.interactionScore({ ...p.card.m, spell: a.effects, etb: [] }) < bar) continue;
          // A pinger needs something worth hitting: "nothing to hit" scores above its lowered bar.
          if (a.effects.some((e) => e.k === "removal") && !a.effects.some((e) => e.k === "removal" && this.bestTarget(e)?.perm)) continue;
        }
        else if (a.use) continue; // combat tricks and animating have their own moments
        const tutors = a.effects.some((e) => e.k === "tutor");
        if (tutors && !this.canFind(a.effects)) continue;
        if (a.sacTreasure || a.effects.some((e) => e.k === "impulse")) continue; // in the main phase (tutorMain)
        if (tutors && !eot) continue; // tutor with what's left at end of turn
        const pm = pay(this.sources().filter((s) => !(a.tap && s.id === String(p.uid))), a.cost);
        if (!pm) continue;
        const what = a.label.includes(": ") ? a.label.split(": ").slice(1).join(": ") : a.label;
        this.say(`Activate ${p.card.name}${costValue(a.cost) ? ` for ${costText(a.cost)}` : ""}: ${what}`);
        this.spend(pm, a.cost);
        if (a.tap) p.tapped = true;
        if (a.sacSelf) this.sacrificePerm(p, p.card.name);
        if (a.sacCreature) {
          const t = this.bf.filter(fodder).sort((x, y) => this.permValue(x) - this.permValue(y))[0];
          this.say(`  Sacrifice ${t.card.name}`);
          this.sacrificePerm(t, p.card.name);
        }
        this.resolve(a.effects, p.card.name, 0, p);
        return true;
      }
    }
    return false;
  }

  // ---------- phases ----------
  private main(label: string) {
    this.phaseNow = label;
    let guard = 0;
    while (guard++ < 60) {
      if (this.landsPlayed < 1 + this.statics().extraLands + this.bonusLands && this.playLand()) continue;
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
      if (label === "main 1" && this.activate(false, "goad")) continue;
      if (label === "main 1" && this.animateForCombat()) continue;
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
    // Ghostly Possession: no combat damage to it or from it.
    const still = (p: Perm) => this.kwCount(p, "Prevent all combat damage") > 0;
    const quiet = new Set([a, ...blockers].filter(still));
    const hit = (p: Perm, d: number, dt: boolean, by: Perm) => {
      if (d <= 0 || quiet.has(p) || quiet.has(by) || this.protectedFrom(p, { m: by.card.m, perm: by })) return;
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
        if (quiet.has(a)) left = 0;
        if (!blockers.length) { through += left; dealt += left; left = 0; }
        for (const b of alive) {
          if (left <= 0) break;
          const need = shielded(b) ? left : dt ? 1 : Math.max(0, tough(b) - marks.get(b)!);
          const give = Math.min(left, need);
          hit(b, give, dt, a);
          left -= give;
          dealt += give;
        }
        if (left > 0 && blockers.length) {
          if (this.kw(a, "Trample")) through += left;
          else if (alive[0]) hit(alive[0], left, false, a);
          dealt += left;
        }
        if (this.has(a, "Lifelink")) gains.set(a, (gains.get(a) ?? 0) + dealt);
      }
      for (const b of blockers) {
        if (dead.has(b) || !strikes(b, step)) continue;
        const d = this.powerOf(b) * mult(b);
        hit(a, d, this.kw(b, "Deathtouch"), b);
        if (d > 0 && !quiet.has(a) && !quiet.has(b) && !this.protectedFrom(a, { m: b.card.m, perm: b }) && this.has(b, "Lifelink")) gains.set(b, (gains.get(b) ?? 0) + d);
      }
      for (const p of [a, ...blockers]) if (isDead(p)) dead.add(p);
    }
    if (apply) {
      for (const [p, d] of prevented) { p.power += d; p.toughness += d; this.ctl(p).say(`  ${p.card.name}: ${d} damage prevented, +${d}/+${d} instead`); }
      for (const [p, d] of marks) {
        const dealt = d - (p.damage ?? 0);
        p.damage = d;
        if (dealt <= 0) continue;
        const c = this.ctl(p);
        const granted = c.bf.filter((q) => !q.token && !q.card.m.generic).flatMap((q) => (q.card.m.grantDamaged ?? []).filter((g) => this.typed(p.card.m, g.affected, { perm: p })).map((g) => g.effects));
        this.table.fire({ kind: "damage", target: { perm: p }, amount: dealt, combat: true });
        this.table.fire({ kind: "damageOnce", sources: [], ctl: c, target: { perm: p }, amount: dealt, combat: true });
        for (const fx of [p.card.m.generic ? [] : p.card.m.damaged ?? [], ...granted]) if (fx.length) { c.lastDamage = dealt; c.resolve(fx, `${p.card.name} (dealt ${dealt} damage)`, 0, p); }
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
      if (this.takes(open.reduce((n, a) => n + dmg(a), 0)) >= this.life) return true;
      return open.some((a) => atk.isCommander(a) && (this.commanderDamage.get(`${a.owner.seat}:${a.card.name}`) ?? 0) + this.takes(dmg(a)) >= 21);
    };
    while (lethal()) {
      const a = attackers.filter((x) => !plan.has(x) && options(x).length).sort((x, y) => dmg(y) - dmg(x))[0];
      if (!a) break;
      const b = options(a).sort((x, y) => this.permValue(x) - this.permValue(y))[0];
      take(a, b);
    }
    // Silent Arbiter: only one block, the one that stops the most.
    const maxBlk = this.table.limit("maxBlockers");
    if (maxBlk != null && plan.size > maxBlk) {
      const keep = [...plan.entries()].sort((x, y) => dmg(y[0]) - dmg(x[0])).slice(0, maxBlk);
      plan.clear();
      for (const [a, bs] of keep) plan.set(a, bs);
    }
    return plan;
  }

  /** Combat at a table: hold back what's needed against the biggest attack coming back, pick the player to
   *  attack (a kill if there is one; otherwise damage, threat and low life by the seat's weights), leave out
   *  attackers that would die for nothing, then blocks and damage. */
  private tableCombat() {
    const opps = this.opps;
    if (!opps.length) return;
    const ready = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana && !this.cantAttack(p));
    if (!ready.length) return;
    const vigil = (p: Perm) => this.kw(p, "Vigilance");
    let attackers = ready.filter((p) => !this.goaders(p).length);
    const home = this.creatures().filter((p) => !p.tapped && !ready.includes(p));
    if (!attackers.length && ready.length) attackers = [];
    // Alora: one attacker can't be blocked (it comes back to hand at the end step): the best one that isn't a commander.
    const sneak = this.bf.some((p) => p.card.m.attackUnblockable && !p.token) ? [...ready].sort((x, y) => Number(this.isCommander(x)) - Number(this.isCommander(y)) || this.powerOf(y) - this.powerOf(x))[0] : undefined;
    if (sneak) sneak.unblockable = true;
    // Propaganda: attacking that player costs {N} per attacker, so only as many as the mana allows.
    const taxOf = (q: Player) => q.bf.reduce((n, p) => n + (p.token ? 0 : p.card.m.attackTax ?? 0), 0);
    const afford = (q: Player, all: Perm[]) => {
      let atk = all.filter((p) => !this.cantAttackPlayer(p, q));
      if (atk.length > q.attackRoom()) atk = [...atk].sort((x, y) => this.powerOf(y) - this.powerOf(x)).slice(0, q.attackRoom());
      const tax = taxOf(q);
      if (!tax) return atk;
      const n = Math.floor(potential(this.sources()) / tax);
      return [...atk].sort((x, y) => this.powerOf(y) - this.powerOf(x)).slice(0, n);
    };
    const plan = (q: Player, atk: Perm[]) => {
      const blocks = q.planBlocks(atk, this);
      let through = 0, lost = 0, killed = 0, cmd = 0;
      for (const a of atk) {
        const f = this.fight(a, blocks.get(a) ?? [], false);
        const r = { ...f, through: q.takes(f.through) };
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
      if (taxOf(q) && potential(this.sources()) < taxOf(q) * Math.min(ready.length, q.attackRoom())) continue;
      if (ready.some((p) => p.card.m.noRepeatTarget && p.attackedThisTurn?.includes(q))) continue;
      // Goaded creatures can't join an attack on whoever goaded them (unless there's nobody else).
      const withQ = afford(q, ready.filter((p) => { const gs = this.goaders(p); return !gs.includes(q) || opps.every((x) => gs.includes(x)); }));
      if (!withQ.length || !plan(q, withQ).lethal) continue;
      const back = Math.max(0, ...opps.filter((x) => x !== q).map((x) => x.swingAt(this, [...home, ...withQ.filter(vigil)])));
      if (back < this.life) { best = { q, score: 1000, atk: withQ, lethal: true }; break; }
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
      if (!attackers.length && !ready.some((p) => p.sacEnd || p.card.m.sacAtEnd || this.mustAttack(p))) { this.say(`No attack: holding back ${summarize(home.map((p) => p.card.name))}`); return; }
      for (const q of opps) {
        let atk = afford(q, attackers).filter((p) => !(p.card.m.noRepeatTarget && p.attackedThisTurn?.includes(q)));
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
    // Goaded creatures (Koloth's Tribbles, Baeloth) must attack, and a player other than whoever goaded them if they
    // can; others may only have to attack someone (Fumiko). One with nobody it can attack stays home.
    const able = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !this.cantAttack(p));
    const forced = able.filter((p) => this.mustAttack(p));
    // One that's sacrificed at the end of the turn anyway (Lightning Rager) has nothing to lose: it attacks someone.
    const fleeting = able.filter((p) => p.sacEnd || (p.card.m.sacAtEnd && !p.token));
    if (!best && !forced.length && !fleeting.length) { if (sneak) sneak.unblockable = false; return; }
    const groups = new Map<Player, Perm[]>();
    if (best) {
      if (best.lethal) for (const p of best.atk) { const i = home.indexOf(p); if (i >= 0) home.splice(i, 1); }
      groups.set(best.q, [...best.atk]);
    }
    const send = (p: Perm) => {
      if ([...groups.values()].some((g) => g.includes(p))) return;
      const gs = this.goaders(p);
      const open = opps.filter((q) => !this.cantAttackPlayer(p, q) && (groups.get(q)?.length ?? 0) < q.attackRoom() && !(p.card.m.noRepeatTarget && p.attackedThisTurn?.includes(q)));
      const allowed = open.filter((q) => !gs.includes(q));
      const pool = allowed.length ? allowed : open;
      if (!pool.length) return;
      const q = best && pool.includes(best.q) ? best.q : pool.map((x) => ({ x, v: x.takes(this.fight(p, x.planBlocks([p], this).get(p) ?? [], false).through) * 2 + this.policy.lowLife * (40 - x.life) / 5 })).sort((a, b) => b.v - a.v)[0].x;
      groups.set(q, [...(groups.get(q) ?? []), p]);
      const i = home.indexOf(p);
      if (i >= 0) home.splice(i, 1);
    };
    for (const p of [...forced, ...fleeting]) send(p);
    // War's Toll: if one of our creatures attacks, they all do.
    if (groups.size) for (const p of able) if (this.liveStatics().some((e) => e.s.mode === "AttackRequirement" && e.c.valid(e.s.p.ValidCard, { perm: p, ctl: this }, e.h, e.c) && e.c.condOk(e))) send(p);
    if (sneak && !(best && best.atk.includes(sneak))) sneak.unblockable = false;
    const maxAtk = this.table.limit("maxAttackers");
    if (maxAtk != null) {
      const keep = [...groups.entries()].flatMap(([q, atk]) => atk.map((p) => ({ q, p }))).sort((a, b) => this.powerOf(b.p) - this.powerOf(a.p)).slice(0, maxAtk);
      groups.clear();
      for (const { q, p } of keep) groups.set(q, [...(groups.get(q) ?? []), p]);
    }
    this.attackedNow = groups.size;
    this.attackersNow = [...groups.values()].reduce((n, g) => n + g.length, 0);
    // Attacks forced by another player (goad, Bident): counted for that player.
    const forcers = (atk: Perm[]) => {
      const by = new Set<Player>();
      for (const p of atk) for (const r of [...this.goaders(p), ...(this.table.forced.has(this) ? [this.table.forced.get(this)!] : [])]) if (r !== this) { by.add(r); r.ev("forcedAttacks"); }
      return by;
    };
    for (const [q, atk] of groups) {
      if (!q.alive || !this.alive) continue;
      this.table.combat = { att: this, def: q, forcedBy: forcers(atk) };
      this.attackWith(q, atk, home, !!best && best.q === q && best.lethal, sneak, taxOf(q));
      this.table.combat = undefined;
    }
  }

  // ---------- rules: filters and triggers ----------
  /** Does a Forge filter ("Creature.Sliver+YouCtrl+Other", "Card.Self,Creature.Other+YouCtrl", "Player.Opponent",
   *  "Land.Basic", "Creature.cmcLE3") hold for this thing, seen from `host` (the card the ability is on) and `you`
   *  (its controller)? Unknown properties don't match, so a trigger we can't read doesn't fire. */
  valid(expr: string | undefined, x: Thing, host: Perm | undefined, you: Player): boolean {
    if (!expr) return true;
    return expr.split(",").some((alt) => this.validOne(alt.trim(), x, host, you));
  }
  private validOne(alt: string, x: Thing, host: Perm | undefined, you: Player): boolean {
    const [base, ...props] = alt.split(/[.+]/).filter(Boolean);
    if (x.player || x.ghost) {
      const opp = x.ghost || x.player !== you;
      if (base === "You") return !opp;
      if (base === "Opponent") return opp;
      if (base === "Player" || base === "Any") return props.every((pr) => (pr === "You" ? !opp : pr === "Opponent" || pr === "Opp" ? opp : pr === "Other" ? opp : pr === "EnchantedBy" ? !!x.player && host?.onPlayer === x.player : pr === "IsTriggered" || pr === "Active"));
      return false;
    }
    if (base === "You" || base === "Opponent" || base === "Player") return false;
    const perm = x.perm;
    const m = x.m ?? perm?.card.m ?? x.card?.m;
    if (!m) return false;
    const ctl = x.ctl ?? (perm ? this.ctl(perm) : x.owner);
    const owner = x.owner ?? perm?.owner;
    const types = perm ? (perm.asLand ? ["Land", ...m.types] : this.isCreature(perm) ? [...new Set([...m.types, "Creature"])] : m.types) : m.land ? ["Land", ...m.types] : m.types;
    const isSelf = !!host && ((perm && perm === host) || (!!x.card && x.card.uid === host.card.uid));
    const sub = (t: string) => this.typed(m, t, { perm, ctl });
    const has = (t: string) => types.includes(t) || sub(t) || (t === "Land" && !!m.land);
    const power = () => (perm ? this.ctl(perm).powerOf(perm) : m.power);
    const cmp = (v: number, op: string, n: number) => ({ LE: v <= n, GE: v >= n, EQ: v === n, LT: v < n, GT: v > n, NE: v !== n }[op] ?? false);
    if (base !== "Card" && base !== "Spell" && base !== "Any") {
      if (base === "Permanent") { if (types.includes("Instant") || types.includes("Sorcery")) return false; }
      else if (!has(base)) return false;
    }
    for (const pr of props) {
      let r: RegExpExecArray | null;
      if (pr === "Self") { if (!isSelf) return false; continue; }
      if (pr === "Other" || pr === "StrictlyOther") { if (isSelf) return false; continue; }
      if (pr === "YouCtrl") { if (ctl !== you) return false; continue; }
      if (pr === "OppCtrl" || pr === "YouDontCtrl") { if (!ctl || ctl === you) return false; continue; }
      if (pr === "YouDontOwn") { if (!owner || owner === you) return false; continue; }
      if (pr === "attackedThisTurn") { if (!perm?.attackedThisTurn?.length) return false; continue; }
      if (pr === "attacking Opponent") { const d = perm?.attackedThisTurn?.[perm.attackedThisTurn.length - 1]; if (!perm?.attacking || !d || d === you) return false; continue; }
      if (pr === "attacking Valid Planeswalker") return false; // who attacks a planeswalker is settled later
      if (pr === "hasABasicLandType") { if (!(perm?.asLand ?? m.land)?.types.some((t) => (BASIC_TYPES as readonly string[]).includes(t))) return false; continue; }
      if (pr === "sharesCreatureTypeWith" || pr === "sharesCreatureTypeWith TriggeredCard") {
        const other = pr === "sharesCreatureTypeWith" ? host : this.trigPerm;
        if (!perm || !other || !this.shareType(perm, other)) return false;
        continue;
      }
      if ((r = /^named(.+)$/.exec(pr))) { if ((perm?.card.name ?? x.card?.name ?? m.name) !== r[1]) return false; continue; }
      if ((r = /^ChosenMode(\w+)$/.exec(pr))) { if (m.chosenMode !== r[1]) return false; continue; }
      if ((r = /^(with|without)([A-Z].*)$/.exec(pr))) { if ((perm ? this.kw(perm, r[2]) : (m.kw ?? []).includes(r[2])) !== (r[1] === "with")) return false; continue; }
      if (pr === "YouOwn") { if (owner !== you) return false; continue; }
      if (pr === "OppOwn") { if (!owner || owner === you) return false; continue; }
      if (pr === "nonToken" || pr === "!token") { if (perm?.token) return false; continue; }
      if (pr === "token") { if (!perm?.token) return false; continue; }
      if (pr === "attacking") { if (!perm?.attacking) return false; continue; }
      if (pr === "inZoneBattlefield") { if (!perm) return false; continue; }
      if (pr === "tapped" || pr === "untapped") { if (!perm || perm.tapped !== (pr === "tapped")) return false; continue; }
      if (pr === "Basic") { if (!m.land?.basic) return false; continue; }
      if (pr === "IsCommander") { if (!(perm ? this.isCommander(perm) : Object.prototype.hasOwnProperty.call((owner ?? you).commanderTurn, m.name))) return false; continue; }
      if (pr === "EquippedBy" || pr === "EnchantedBy" || pr === "AttachedBy") { if (!host || !perm || host.attachedTo !== perm.uid) return false; continue; }
      if (pr === "ChosenType") { if (!this.chosenTypeName || !sub(this.chosenTypeName)) return false; continue; }
      if (pr === "ChosenColor" || pr === "AnyChosenColor") { if (!this.chosenColors().some((c) => m.colors.includes(c))) return false; continue; }
      if (pr === "wasCast") { if (!perm?.castFrom) return false; continue; }
      if (pr === "wasCastFromYourHandByYou") { if (perm?.castFrom !== "Hand" || ctl !== you) return false; continue; }
      if (pr === "wasCastFromYourGraveyardByYou" || pr === "wasCastFromGraveyard") { if (perm?.castFrom !== "Graveyard") return false; continue; }
      if (pr === "ThisTurnEnteredFrom_Graveyard") { if (perm?.enteredFrom !== "Graveyard") return false; continue; }
      if (pr === "IsGoaded") { if (!perm || !(ctl ?? this).goaders(perm).length) return false; continue; }
      if (pr === "blocking") { if (!perm?.blocking) return false; continue; }
      if (COLOR_WORD[pr]) { if (!m.colors.includes(COLOR_WORD[pr])) return false; continue; }
      if ((r = /^non(\w+)$/.exec(pr))) { const w = r[1]; if (COLOR_WORD[w] ? m.colors.includes(COLOR_WORD[w]) : w === "Token" ? !!perm?.token : has(w)) return false; continue; }
      if ((r = /^cmc(LE|GE|EQ|LT|GT)(\d+)$/.exec(pr))) { if (!cmp(m.mv, r[1], Number(r[2]))) return false; continue; }
      if ((r = /^power(LE|GE|EQ|LT|GT)(\d+)$/.exec(pr))) { if (!cmp(power(), r[1], Number(r[2]))) return false; continue; }
      if ((r = /^toughness(LE|GE|EQ|LT|GT)(\d+)$/.exec(pr))) { if (!cmp(perm ? this.ctl(perm).toughnessOf(perm) : m.toughness, r[1], Number(r[2]))) return false; continue; }
      if (/^[A-Z][a-z]+$/.test(pr) && !CARD_TYPES.has(pr)) { if (!sub(pr)) return false; continue; }
      if (CARD_TYPES.has(pr)) { if (!types.includes(pr)) return false; continue; }
      UNREAD.add(pr);
      return false; // a property we don't read (filters.ts must say so too)
    }
    return true;
  }

  /** Does a trigger (as written in its script) fire for this event, on this permanent of ours? */
  private trigMatches(t: GenTrigger, ev: GameEvent, host: Perm): boolean {
    const P = t.p;
    const me = this;
    const zoneOk = (spec: string | undefined, z: string) => !spec || spec === "Any" || spec.split(",").includes(z);
    const player = (pl: Player | undefined): Thing => (pl ? { player: pl } : { ghost: true });
    switch (t.mode) {
      case "ChangesZone":
        if (ev.kind !== "zone" || !zoneOk(P.Origin, ev.from) || !zoneOk(P.Destination, ev.to)) return false;
        if (!this.valid(P.ValidCard ?? "Card", { perm: ev.perm, card: ev.card, ctl: ev.ctl, owner: ev.perm?.owner ?? ev.ctl }, host, me)) return false;
        break;
      case "ChangesZoneAll":
        if (ev.kind !== "zoneAll" || !zoneOk(P.Origin, ev.from) || !zoneOk(P.Destination, ev.to)) return false;
        if (!ev.cards.some((c) => this.valid(P.ValidCards ?? "Card", { card: c, owner: ev.owner, ctl: ev.owner }, host, me))) return false;
        break;
      case "Phase":
        if (ev.kind !== "phase" || P.Phase !== ev.phase) return false;
        if (P.ValidPlayer && !this.valid(P.ValidPlayer, player(ev.player), host, me)) return false;
        break;
      case "Attacks":
        if (ev.kind !== "attacks" || !this.valid(P.ValidCard ?? "Creature", { perm: ev.attacker, ctl: ev.ctl }, host, me)) return false;
        if (P.Attacked && !this.valid(P.Attacked, player(ev.defender), host, me)) return false;
        if ((P.FirstAttack || P.FirstCombat) && ev.ctl.combatNo > 1) return false;
        break;
      case "AttackersDeclared":
      case "AttackersDeclaredOneTarget":
        if (ev.kind !== "declared") return false;
        if (P.AttackingPlayer && !this.valid(P.AttackingPlayer, player(ev.ctl), host, me)) return false;
        if (P.AttackedTarget && !this.valid(P.AttackedTarget, player(ev.defender), host, me)) return false;
        if (P.ValidAttackers && !ev.attackers.some((a) => this.valid(P.ValidAttackers, { perm: a, ctl: ev.ctl }, host, me))) return false;
        break;
      case "DamageDone":
        if (ev.kind !== "damage" || (P.CombatDamage && (P.CombatDamage === "True") !== ev.combat)) return false;
        if (P.ValidSource && !(ev.source && this.valid(P.ValidSource, { perm: ev.source, ctl: ev.ctl }, host, me))) return false;
        if (!this.valid(P.ValidTarget ?? "Any", ev.target, host, me)) return false;
        break;
      case "DamageDoneOnce":
      case "DamageDealtOnce":
        if (ev.kind !== "damageOnce" || (P.CombatDamage && (P.CombatDamage === "True") !== ev.combat)) return false;
        if (P.ValidSource && !ev.sources.some((s) => this.valid(P.ValidSource, { perm: s, ctl: ev.ctl }, host, me))) return false;
        if (!this.valid(P.ValidTarget ?? "Any", ev.target, host, me)) return false;
        break;
      case "SpellCast":
      case "SpellCastOrCopy":
        if (ev.kind !== "cast" || !this.valid(P.ValidCard ?? "Card", { m: ev.m, card: ev.card, ctl: ev.caster, owner: ev.caster }, host, me)) return false;
        if (P.ValidActivatingPlayer && !this.valid(P.ValidActivatingPlayer, { player: ev.caster }, host, me)) return false;
        break;
      case "Sacrificed":
        if (ev.kind !== "sac" || !this.valid(P.ValidCard ?? "Card", { perm: ev.perm, ctl: ev.ctl }, host, me)) return false;
        if (P.ValidPlayer && !this.valid(P.ValidPlayer, { player: ev.ctl }, host, me)) return false;
        break;
      case "LifeGained":
        if (ev.kind !== "life" || !this.valid(P.ValidPlayer ?? "Player", { player: ev.player }, host, me)) return false;
        break;
      case "Drawn":
        if (ev.kind !== "draw" || !this.valid(P.ValidCard ?? "Card", { card: ev.card, owner: ev.player, ctl: ev.player }, host, me)) return false;
        break;
      default:
        return false;
    }
    if (P.Metalcraft === "True" && this.artifacts() < 3) return false;
    if (P.Number && ev.kind === "draw" && ev.player.drawnThisTurn !== Number(P.Number)) return false;
    const nth = /^(LE|GE|EQ|LT|GT)(\d+)$/.exec(P.ActivatorThisTurnCast ?? "");
    if (nth && ev.kind === "cast") {
      const n = ev.caster.castThisTurn.length, want = Number(nth[2]);
      if (!({ LE: n <= want, GE: n >= want, EQ: n === want, LT: n < want, GT: n > want }[nth[1] as "GE"])) return false;
    }
    if (P.CheckSVar && readsAmount(t.svars[P.CheckSVar])) {
      const c = /^(LE|GE|EQ|LT|GT|NE)(-?\d+)$/.exec(P.SVarCompare ?? "GE1");
      const n = this.svarValue(P.CheckSVar, { h: host, s: { svars: t.svars } }), want = Number(c?.[2] ?? 1);
      if (c && !({ LE: n <= want, GE: n >= want, EQ: n === want, LT: n < want, GT: n > want, NE: n !== want }[c[1] as "GE"])) return false;
    }
    // "If you control five or more lands" (IsPresent), checked as it triggers.
    if (P.IsPresent) {
      const n = this.table.players.filter((q) => q.alive).reduce((k, q) => k + q.bf.filter((x) => this.valid(P.IsPresent, { perm: x }, host, me)).length, 0);
      const c = /^(LE|GE|EQ|LT|GT)(\d+)$/.exec(P.PresentCompare ?? "GE1");
      const want = Number(c?.[2] ?? 1);
      if (!({ LE: n <= want, GE: n >= want, EQ: n === want, LT: n < want, GT: n > want }[(c?.[1] ?? "GE") as "GE"])) return false;
    }
    return true;
  }

  /** Our triggers on this event (and on a permanent of ours that just left, which still sees its own leaving). */
  runTriggers(ev: GameEvent, gone: Perm[] = []) {
    for (const host of [...this.bf, ...gone]) {
      const own = host.card.m.triggers ?? [];
      const ts = this.bf.includes(host) ? [...own, ...this.grantedTriggers(host)] : own;
      if (!ts.length) continue;
      if (!gone.includes(host) && !this.bf.includes(host)) continue;
      for (const t of ts) {
        if (t.p.TriggerZones && t.p.TriggerZones !== "Battlefield") continue;
        if (!this.trigMatches(t, ev, host)) continue;
        // Ancient Greenwarden: a land entering makes our triggers happen once more for each.
        const landIn = ev.kind === "zone" && ev.to === "Battlefield" && !!ev.perm?.asLand && ev.ctl === this;
        const times = landIn ? 1 + this.bf.filter((q) => q.card.m.landTriggersTwice && !q.token).length : 1;
        for (let i = 0; i < times; i++) {
          if (t.limit) {
            const k = `${host.uid}:${t.label}`;
            const n = this.trigCount.get(k) ?? 0;
            if (n >= t.limit) break;
            this.trigCount.set(k, n + 1);
          }
          if (landIn && /Land/.test(t.p.ValidCard ?? "")) this.ev("landfall");
          this.resolveTrigger(t, ev, host);
        }
      }
    }
  }
  private trigCount = new Map<string, number>(); // per turn: "the first or second time each turn"

  private resolveTrigger(t: GenTrigger, ev: GameEvent, host: Perm) {
    if (!t.effects.length) return;
    if (ev.kind === "damage" || ev.kind === "damageOnce" || ev.kind === "life") this.lastDamage = ev.amount;
    const before = this.trigCard;
    const beforePerm = this.trigPerm;
    const beforeWho = [this.trigPlayer, this.trigCtl] as const;
    this.trigPlayer = ev.kind === "phase" || ev.kind === "draw" || ev.kind === "life" ? ev.player : ev.kind === "damage" || ev.kind === "damageOnce" ? ev.target.player : undefined;
    this.trigCtl = ev.kind === "attacks" || ev.kind === "declared" ? ev.ctl : undefined;
    this.trigPerm = ev.kind === "zone" ? ev.perm : ev.kind === "attacks" ? ev.attacker : ev.kind === "sac" ? ev.perm : ev.kind === "damage" ? ev.source ?? ev.target.perm : undefined;
    if (ev.kind === "zone" && ev.from === "Battlefield" && ev.perm && !ev.perm.token) this.trigCard = { card: ev.card, owner: ev.perm.owner };
    const P = t.p;
    const why = ev.kind === "zone" && ev.to === "Battlefield" ? (ev.perm?.asLand && /Land/.test(P.ValidCard ?? "") ? " (landfall)" : "")
      : ev.kind === "zone" && ev.from === "Battlefield" ? (P.ValidCard === "Card.Self" ? (ev.to === "Graveyard" ? " dies" : " leaves") : " (a permanent left)")
      : ev.kind === "phase" ? ` (${ev.phase === "End of Turn" ? "end step" : ev.phase.toLowerCase()})`
      : ev.kind === "attacks" ? (P.ValidCard === "Card.Self" || P.ValidCard === "Creature.Self" ? " attacks" : ` (${ev.attacker.card.name} attacks)`)
      : ev.kind === "declared" ? " (you attack)"
      : ev.kind === "damage" ? (P.ValidSource === "Card.Self" ? " hits" : P.ValidTarget === "Card.Self" ? ` (dealt ${ev.amount} damage)` : " (damage)")
      : ev.kind === "damageOnce" ? " (creatures hit)"
      : ev.kind === "cast" ? (ev.caster === this ? " (spell cast)" : ` (${ev.caster.name} cast a spell)`)
      : ev.kind === "life" ? " (life gained)" : ev.kind === "sac" ? " (sacrifice)" : ev.kind === "draw" ? ` (${ev.player.name} drew)` : "";
    this.resolve(t.effects, `${host.card.name}${why}`, 0, host);
    this.trigCard = before;
    this.trigPerm = beforePerm;
    [this.trigPlayer, this.trigCtl] = beforeWho;
  }

  // ---------- rules: static abilities ----------
  /** Every static ability in play, on every battlefield (read from scripts). */
  liveStatics(): StaticHit[] {
    const t = this.table;
    if (t.liveCache && t.liveCache.tick === t.ticks) return t.liveCache.list;
    const list: StaticHit[] = [];
    for (const c of t.players) {
      if (!c.alive) continue;
      for (const h of c.bf) if (h.card.m.generic) for (const s of h.card.m.statics ?? []) list.push({ h, c, s });
    }
    t.liveCache = { tick: t.ticks, list, types: list.filter((e) => e.s.p.AddAllCreatureTypes === "True") };
    return list;
  }

  /** Does this card or permanent have a subtype? Printed, by changeling, or because something makes our creatures
   *  every creature type (Maskwood Nexus). `ctl`: who controls it, or owns the card (us, unless given). */
  typed(m: Model, t: string, x: { perm?: Perm; ctl?: Player } = {}): boolean {
    return m.subtypes.includes(t) || (!CARD_TYPES.has(t) && !OTHER_SUBTYPES.has(t) && this.everyType(m, x));
  }
  /** Is it every creature type? */
  everyType(m: Model, x: { perm?: Perm; ctl?: Player } = {}): boolean {
    if (m.allTypes) return true;
    const t = this.table;
    if (t.typing) return false; // which creatures it reaches can't depend on their types
    const all = this.liveStatics() && t.liveCache!.types;
    if (!all.length || !(x.perm ? this.isCreature(x.perm) : m.types.includes("Creature"))) return false;
    const ctl = x.ctl ?? (x.perm ? this.ctl(x.perm) : this);
    t.typing = true;
    try {
      return all.some((e) => {
        const to = e.s.p.Affected;
        if (!to || !e.c.condOk(e)) return false;
        if (x.perm) return e.c.valid(to, { perm: x.perm, m, ctl }, e.h, e.c);
        // Elsewhere ("creature spells you control and creature cards you own").
        return e.s.p.AffectedZone === "All" && e.c.valid(to.replace(/YouCtrl/g, "YouOwn"), { m, ctl, owner: ctl }, e.h, e.c);
      });
    } finally { t.typing = false; }
  }

  /** The continuous static abilities reaching a permanent now: lords, Equipment, and what those grant it (Sedge
   *  Sliver's "+1/+1 while you control a Swamp"), each with its conditions checked. */
  staticsOn(p: Perm): StaticHit[] {
    const t = this.table;
    const hit = t.onCache.get(p);
    if (hit && hit.tick === t.ticks) return hit.list;
    if (t.computing.has(p)) return []; // a static that depends on this permanent's own characteristics
    t.computing.add(p);
    const pc = this.ctl(p);
    const list: StaticHit[] = [];
    for (const e of this.liveStatics()) {
      if (e.s.mode !== "Continuous" || !e.c.affects(e, p, pc)) continue;
      list.push(e);
      for (const g of e.s.grantStatics ?? []) { const ge = { h: p, c: pc, s: g }; if (pc.affects(ge, p, pc)) list.push(ge); }
    }
    t.computing.delete(p);
    t.onCache.set(p, { tick: t.ticks, list });
    return list;
  }

  /** Does this static ability (ours, on e.h) reach permanent p, and do its conditions hold? */
  affects(e: StaticHit, p: Perm, pc: Player): boolean {
    const P = e.s.p;
    if (P.AffectedDefined) {
      if (/ChosenMode/.test(P.Affected ?? "") && !this.valid(P.Affected, { perm: p, ctl: pc }, e.h, this)) return false;
      if (P.AffectedDefined === "Self") { if (e.h !== p) return false; }
      else if (/^(Equipped|Enchanted|Attached)/.test(P.AffectedDefined)) { if (e.h.attachedTo !== p.uid) return false; }
      else return false;
    } else if (P.Affected) {
      if (!this.valid(this.withSvars(P.Affected, e), { perm: p, ctl: pc }, e.h, this)) return false;
    } else return false;
    return this.condOk(e);
  }

  /** "powerLTY" with Y an SVar (Baeloth: "less than Baeloth's power"): the number put in. */
  private withSvars(expr: string, e: StaticHit): string {
    return expr.replace(/(power|toughness|cmc)(LT|LE|GT|GE|EQ)([A-Za-z]\w*)/g, (_, a, op, name) => `${a}${op}${this.svarValue(name, e)}`);
  }

  /** A static's conditions: "if you control a Swamp" (IsPresent), "as long as an opponent has 10 or less life"
   *  (CheckSVar), "during your turn". One we can't read doesn't hold. */
  condOk(e: StaticHit): boolean {
    const P = e.s.p;
    const cmp = (v: number, spec: string | undefined) => {
      const c = /^(LE|GE|EQ|LT|GT|NE)(-?\d+)$/.exec(spec ?? "GE1");
      const n = Number(c?.[2] ?? 1);
      return ({ LE: v <= n, GE: v >= n, EQ: v === n, LT: v < n, GT: v > n, NE: v !== n }[(c?.[1] ?? "GE") as "GE"]);
    };
    if (P.IsPresent) {
      const n = this.table.players.filter((q) => q.alive).reduce((k, q) => k + q.bf.filter((x) => this.valid(P.IsPresent, { perm: x }, e.h, this)).length, 0);
      if (!cmp(n, P.PresentCompare)) return false;
    }
    if (P.CheckSVar && !cmp(this.svarValue(P.CheckSVar, e), P.SVarCompare)) return false;
    if (P.CheckSecondSVar && !cmp(this.svarValue(P.CheckSecondSVar, e), P.SecondSVarCompare)) return false;
    if (P.PlayerTurn === "True" && this.table.active !== this) return false;
    if (P.Condition) {
      if (P.Condition === "PlayerTurn") { if (this.table.active !== this) return false; }
      else if (P.Condition === "NotPlayerTurn") { if (this.table.active === this) return false; }
      else return false;
    }
    return true;
  }

  /** A number an SVar names: "Count$Valid Sliver/Minus.1", "Count$CardPower", "PlayerCountOpponents$LowestLifeTotal". */
  svarValue(name: string, e: { h?: Perm; s: { svars: Record<string, string> } }): number {
    if (/^-?\d+$/.test(name)) return Number(name);
    const raw = e.s.svars[name];
    if (!raw) return 0;
    const [expr, ...mods] = raw.split("/");
    let v = 0;
    let r: RegExpExecArray | null;
    if ((r = /^Count\$Valid (.+)$/.exec(expr))) v = this.table.players.filter((q) => q.alive).reduce((k, q) => k + q.bf.filter((x) => this.valid(r![1], { perm: x }, e.h, this)).length, 0);
    else if ((r = /^Count\$ValidGraveyard (.+)$/.exec(expr))) v = this.graveyard.filter((c) => this.valid(r![1], { card: c, owner: this, ctl: this }, e.h, this)).length;
    else if ((r = /^Count\$ValidHand (.+)$/.exec(expr))) v = this.hand.filter((c) => this.valid(r![1], { card: c, owner: this, ctl: this }, e.h, this)).length;
    else if (expr === "Count$CardPower") v = e.h ? this.ctl(e.h).powerOf(e.h) : 0;
    else if (/^Count\$ThisTurnEntered_/.test(expr)) v = this.leftThisTurn(expr) ?? 0;
    else if (expr === "Count$CardToughness") v = e.h ? this.ctl(e.h).toughnessOf(e.h) : 0;
    else if (expr === "Count$YourLifeTotal") v = this.life;
    else if (expr === "PlayerCountOpponents$LowestLifeTotal") v = Math.min(...this.opps.map((q) => q.life), 999);
    else if ((r = /^Number\$(-?\d+)$/.exec(expr))) v = Number(r[1]);
    else if (expr === "Count$CardsInYourHand") v = this.hand.length;
    else if ((r = /^Count\$Blessing\.(\d+)\.(\d+)$/.exec(expr))) v = Number(this.blessed() ? r[1] : r[2]);
    else if (expr === "Count$AttackersDeclared") v = this.bf.filter((x) => x.attackedThisTurn?.length).length;
    else if (expr === "PlayerCountOpponents$Amount") v = this.opps.length;
    else if (expr === "PlayerCountPropertyYou$OpponentsAttackedThisTurn") v = this.attackedPlayers();
    else if ((r = /^Count\$CardCounters\.(\w+)$/.exec(expr))) v = r[1] === "P1P1" ? Math.max(0, (e.h?.power ?? 0) - (e.h?.card.m.power ?? 0)) : e.h?.marks?.[r[1]] ?? 0;
    for (const mod of mods) {
      if ((r = /^Minus\.(\d+)$/.exec(mod))) v -= Number(r[1]);
      else if ((r = /^Plus\.(\d+)$/.exec(mod))) v += Number(r[1]);
      else if ((r = /^Times\.(\d+)$/.exec(mod))) v *= Number(r[1]);
      else if (mod === "Twice") v *= 2;
      else if (mod === "HalfUp") v = Math.ceil(v / 2);
      else if (mod === "HalfDown") v = Math.floor(v / 2);
    }
    return v;
  }

  /** +N/+N from statics ("X" SVars counted). */
  private staticPT(p: Perm): { power: number; toughness: number; setPower?: number; setToughness?: number } {
    let power = 0, toughness = 0;
    let setPower: number | undefined, setToughness: number | undefined;
    for (const e of this.staticsOn(p)) {
      // "Base power and toughness 4/2" (Eye of Nidhogg): replaces the printed numbers; counters and pumps still count.
      // (Not a card's own P/T rule, like Grist's off the battlefield: those are read elsewhere.)
      const sets = !e.s.p.ExcludeZone && !e.s.p.CharacteristicDefining;
      if (sets && /^\d+$/.test(e.s.p.SetPower ?? "")) setPower = Number(e.s.p.SetPower);
      if (sets && /^\d+$/.test(e.s.p.SetToughness ?? "")) setToughness = Number(e.s.p.SetToughness);
      const each = (v?: string) => {
        const key = `${p.uid}:${v}:${e.h.uid}`;
        const hit = this.table.eachCache.get(key);
        if (hit && hit.tick === this.table.ticks) return hit.n;
        const n = e.c.svarValue(v!.replace(/^\+/, ""), { h: p, s: e.s });
        this.table.eachCache.set(key, { tick: this.table.ticks, n });
        return n;
      };
      if (/^\+?Affected/.test(e.s.p.AddPower ?? "") || /^\+?Affected/.test(e.s.p.AddToughness ?? "")) {
        if (e.s.p.AddPower) power += each(e.s.p.AddPower);
        if (e.s.p.AddToughness) toughness += each(e.s.p.AddToughness);
        continue;
      }
      if (e.s.p.AddPower) power += /^[+-]?\d+$/.test(e.s.p.AddPower) ? Number(e.s.p.AddPower) : e.c.svarValue(e.s.p.AddPower.replace(/^\+/, ""), e);
      if (e.s.p.AddToughness) toughness += /^[+-]?\d+$/.test(e.s.p.AddToughness) ? Number(e.s.p.AddToughness) : e.c.svarValue(e.s.p.AddToughness.replace(/^\+/, ""), e);
    }
    return { power, toughness, ...(setPower != null ? { setPower } : {}), ...(setToughness != null ? { setToughness } : {}) };
  }
  /** Keywords from statics ("Flying & Haste", "Poisonous:1"). */
  private staticKeywords(p: Perm): string[] {
    return this.staticsOn(p).flatMap((e) => (e.s.p.AddKeyword ?? "").split(" & ").filter(Boolean));
  }
  /** Triggers a static gives this permanent (Constricting Sliver's, an Equipment's). */
  private grantedTriggers(p: Perm): GenTrigger[] {
    return this.staticsOn(p).flatMap((e) => e.s.grantTriggers ?? []);
  }

  // ---------- rules: effects run as written ----------
  /** A number a script step names: "3", "+2", "-X" (an SVar), "Double" (of the target's power). */
  private stepNum(v: string | undefined, e: { svars: Record<string, string> }, src?: Perm): number {
    if (!v) return 0;
    const m = /^([+-]?)(\d+|[A-Za-z]\w*)$/.exec(v);
    if (!m) return 0;
    const n = /^\d+$/.test(m[2]) ? Number(m[2]) : this.svarValue(m[2], { h: src, s: { svars: e.svars } });
    return m[1] === "-" ? -n : n;
  }
  /** "Self", "Targeted", "TriggeredCard", "Equipped": the permanents a step's Defined$ names. */
  private definedPerms(def: string | undefined, src: Perm | undefined, target?: Perm): Perm[] {
    const d = def ?? "Self";
    if (/^(Self|Card\.Self)$/.test(d)) return src && this.ctl(src).bf.includes(src) ? [src] : [];
    if (/^(Targeted|ParentTarget)/.test(d)) { const t = target ?? this.lastTarget; return t && this.ctl(t).bf.includes(t) ? [t] : []; }
    if (/^Triggered(Card|Attacker|Object)/.test(d)) return this.trigPerm && this.ctl(this.trigPerm).bf.includes(this.trigPerm) ? [this.trigPerm] : [];
    if (/^(Equipped|Enchanted|Attached)/.test(d)) { const c = src ? this.bf.find((q) => q.uid === src.attachedTo) : undefined; return c ? [c] : []; }
    return [];
  }
  /** Permanents on any battlefield a step's filter allows, from `src`'s point of view (with hexproof and shroud). */
  private candidates(valid: string, src: Perm | undefined): Perm[] {
    const out: Perm[] = [];
    for (const q of this.table.players) if (q.alive) for (const x of q.bf) {
      if (!this.valid(valid, { perm: x }, src, this)) continue;
      if (q !== this && (this.kw(x, "Hexproof") || this.kw(x, "Shroud"))) continue;
      if (q === this && this.kw(x, "Shroud")) continue;
      if (!this.canTarget(x)) continue;
      out.push(x);
    }
    return out;
  }
  /** Every permanent a filter allows, without targeting (so hexproof doesn't matter). */
  private candidatesAll(valid: string, src: Perm | undefined): Perm[] {
    return this.table.players.filter((q) => q.alive).flatMap((q) => q.bf.filter((x) => this.valid(valid, { perm: x }, src, this)));
  }
  /** Our best attacker now (for pumps and fights): untapped, able to attack, biggest. */
  private bestOwn(list: Perm[]): Perm | undefined {
    return list.filter((x) => this.ctl(x) === this && this.isCreature(x)).sort((a, b) => Number(a.tapped) - Number(b.tapped) || this.powerOf(b) - this.powerOf(a))[0];
  }

  /** Opponents' creatures a goad (or "can't block") could pick, best first. */
  private goadTargets(e: Extract<Effect, { k: "forge" }>, src?: Perm): Perm[] {
    const hit = e.p.TargetsWithDefinedController === "TriggeredTarget";
    return this.candidates(e.p.ValidTgts ?? "Creature.OppCtrl", src).filter((x) => this.ctl(x) !== this && this.isCreature(x) && (!hit || this.ctl(x) === this.trigPlayer))
      .sort((a, b) => Number(this.ctl(a).goaders(a).includes(this)) - Number(this.ctl(b).goaders(b).includes(this)) || this.ctl(b).powerOf(b) - this.ctl(a).powerOf(a));
  }

  /** Run one Forge step by its type, choosing targets the way a player would. */
  private runForge(e: Extract<Effect, { k: "forge" }>, from: string, src?: Perm): void {
    const P = e.p;
    switch (e.api) {
      case "Pump": {
        const att = P.NumAtt === "Double" ? null : this.stepNum(P.NumAtt, e, src);
        const def = this.stepNum(P.NumDef, e, src);
        const kws = (P.KW ?? "").split(" & ").filter(Boolean);
        const curse = !!P.IsCurse || (att ?? 0) < 0 || def < 0;
        let targets: Perm[];
        if (P.ValidTgts) {
          const c = this.candidates(P.ValidTgts, src);
          const pick = curse
            ? c.filter((x) => this.ctl(x) !== this && this.isCreature(x)).sort((a, b) => (def < 0 && this.toughnessOf(b) <= -def ? 1 : 0) - (def < 0 && this.toughnessOf(a) <= -def ? 1 : 0) || this.ctl(b).permValue(b) - this.ctl(a).permValue(a))[0]
            : (this.combatPick && c.includes(this.combatPick) ? this.combatPick : this.bestOwn(c));
          targets = pick ? [pick] : [];
          this.lastTarget = pick;
        } else targets = this.definedPerms(P.Defined, src);
        for (const t of targets) {
          const c = this.ctl(t);
          const a = att == null ? c.powerOf(t) : att;
          if (P.Duration === "Permanent") { t.power += a; t.toughness += def; }
          else { t.tempPower = (t.tempPower ?? 0) + a; t.tempToughness = (t.tempToughness ?? 0) + def; }
          if (kws.length) t.tempKw = [...(t.tempKw ?? []), ...kws];
          this.say(`  ${from}: ${t.card.name} ${a || def ? `${a >= 0 ? "+" : ""}${a}/${def >= 0 ? "+" : ""}${def}` : ""}${kws.length ? `${a || def ? ", " : ""}gains ${kws.join(", ")}` : ""}${P.Duration === "Permanent" ? "" : " until end of turn"}`);
        }
        break;
      }
      case "Animate": {
        const targets = P.ValidTgts ? [this.bestOwn(this.candidates(P.ValidTgts, src)) ?? this.candidates(P.ValidTgts, src)[0]].filter(Boolean) as Perm[] : this.definedPerms(P.Defined, src);
        const types = (P.Types ?? "").split(",").filter(Boolean);
        // Only becoming a creature (or a new size) matters here; "gains all creature types" doesn't.
        if (P.Power == null && !types.includes("Creature") && !P.Keywords) break;
        for (const t of targets) {
          const pw = P.Power != null ? this.stepNum(P.Power, e, src) : t.power;
          const tg = P.Toughness != null ? this.stepNum(P.Toughness, e, src) : t.toughness;
          t.anim = { power: pw, toughness: tg, types: this.isCreature(t) && !types.includes("Creature") ? ["Creature", ...types] : types, keywords: (P.Keywords ?? "").split(" & ").filter(Boolean), eot: P.Duration !== "Permanent" };
          this.table.ticks++;
          this.say(`  ${from}: ${t.card.name} becomes a ${pw}/${tg} ${t.anim.types.join(" ")}${t.anim.eot ? " until end of turn" : ""}`);
        }
        break;
      }
      case "Attach": {
        // "Attach ~ to that creature" (Ronin Warclub), "to target creature you control".
        const eq = src && this.bf.includes(src) && !P.IsCurse ? src : undefined;
        const to = P.Defined ? this.definedPerms(P.Defined, src)[0] : P.ValidTgts ? this.bestOwn(this.candidates(P.ValidTgts, src)) : undefined;
        if (!eq || !to || !this.isCreature(to)) break;
        eq.attachedTo = to.uid;
        this.table.ticks++;
        this.say(`  ${from}: attached to ${to.card.name}`);
        break;
      }
      case "Fight": {
        // Our creature (itself, or our best) fights the opponent's creature it does best against.
        const mine = this.definedPerms(P.Defined, src).filter((x) => this.isCreature(x))[0] ?? this.bestOwn(this.bf);
        if (!mine) break;
        const theirs = this.candidates(P.ValidTgts ?? "Creature.OppCtrl", src).filter((x) => this.ctl(x) !== this && this.isCreature(x))
          .map((x) => ({ x, kills: this.powerOf(mine) >= this.toughnessOf(x) || this.kw(mine, "Deathtouch"), dies: this.ctl(x).powerOf(x) >= this.toughnessOf(mine) || this.ctl(x).kw(x, "Deathtouch") }))
          .filter((o) => o.kills && !this.protectedFrom(o.x, { m: mine.card.m, perm: mine })).sort((a, b) => Number(a.dies) - Number(b.dies) || this.ctl(b.x).permValue(b.x) - this.ctl(a.x).permValue(a.x))[0];
        if (!theirs) { this.say(`  ${from}: nothing worth fighting`); break; }
        if (!this.payWard(theirs.x, from)) break;
        const t = theirs.x;
        const tc = this.ctl(t);
        this.say(`  ${from}: ${mine.card.name} fights ${t.card.name} (${tc.name})`);
        t.damage = (t.damage ?? 0) + this.powerOf(mine);
        if (this.kw(mine, "Deathtouch")) t.deathtouched = true;
        mine.damage = (mine.damage ?? 0) + tc.powerOf(t);
        if (tc.kw(t, "Deathtouch")) mine.deathtouched = true;
        this.table.sweep("fight");
        break;
      }
      case "Goad": {
        const max = P.TargetMax ? Math.max(1, this.stepNum(P.TargetMax, e, src)) : 1;
        let all = /^Valid /.test(P.Defined ?? "") ? this.candidates(P.Defined!.slice(6), src) : P.ValidTgts ? this.goadTargets(e, src).slice(0, max) : [];
        // "For each opponent, ... up to one target creature that player controls" (Kang Dynasty): each one's best.
        if (P.PerPlayer === "True") { const ts = this.goadTargets(e, src); all = this.opps.map((q) => ts.find((x) => this.ctl(x) === q)).filter((x): x is Perm => !!x); }
        this.lastTarget = all[0];
        const theirs = all.filter((x) => this.ctl(x) !== this && this.isCreature(x) && (!P.ValidTgts || this.payWard(x, from)));
        for (const x of theirs) {
          x.goadedBy = this;
          if (P.Unblockable === "True") x.unblockableBy = this;
          if (P.Tap === "True") x.tapped = true;
          if (P.DrawOnDamage === "True") x.goadDraw = this;
          if (P.AttackDraw === "True") x.attackDraw = this;
        }
        if (theirs.length) this.say(`  ${from}: ${P.Tap === "True" ? "taps and " : ""}goads ${summarize(theirs.map((x) => x.card.name))}${P.Unblockable === "True" ? " (it can't be blocked until our next turn)" : ""}${P.DrawOnDamage === "True" ? " (we draw when one deals combat damage to a player, until our next turn)" : ""}`);
        this.ev("goaded", theirs.length);
        break;
      }
      case "ToHand": {
        const card = src ? src.front ?? src.card : this.trigCard?.card;
        const o = src?.owner ?? this.trigCard?.owner;
        if (!card || !o || !o.graveyard.includes(card)) break;
        o.graveyard = o.graveyard.filter((k) => k !== card);
        o.hand.push(card);
        this.say(`  ${from}: ${card.name} returns to ${o === this ? "our" : `${o.name}'s`} hand`);
        break;
      }
      case "GoadWhile": {
        const t = this.goadTargets(e, src)[0];
        if (!src || !this.bf.includes(src)) break;
        for (const x of [src, ...(t ? [t] : [])]) x.goadWhile = src;
        if (t) this.ev("goaded");
        this.say(`  ${from}: ${src.card.name}${t ? ` and ${t.card.name}` : ""} goaded while we have it`);
        break;
      }
      case "PumpAll": {
        const n = this.stepNum(P.NumAtt, e, src), d = this.stepNum(P.NumDef, e, src);
        const ps = this.candidatesAll(P.ValidCards ?? "Creature.YouCtrl", src).filter((x) => this.isCreature(x));
        if (!ps.length) break;
        if (e.cost) {
          const pm = n * ps.length >= 4 ? pay(this.sources(), e.cost) : null;
          if (!pm) break;
          this.spend(pm, e.cost);
        }
        for (const x of ps) { x.tempPower = (x.tempPower ?? 0) + n; x.tempToughness = (x.tempToughness ?? 0) + d; }
        this.table.ticks++;
        this.say(`  ${from}${e.cost ? ` (pays ${costText(e.cost)})` : ""}: +${n}/+${d} for ${summarize(ps.map((x) => x.card.name))}`);
        break;
      }
      case "Tap":
      case "TapAll": {
        // Tap the opponents' creature that matters most now: a blocker on our turn, an attacker on theirs.
        const valid = e.api === "TapAll" ? P.ValidCards ?? "Creature" : P.ValidTgts ?? "Creature.OppCtrl";
        let c = this.candidates(valid, src).filter((x) => this.ctl(x) !== this && !x.tapped);
        if (e.api === "TapAll" && P.ValidTgts === "Player") {
          // "Tap all creatures target player controls": the opponent with the most untapped power.
          const by = this.opps.map((q) => ({ q, n: c.filter((x) => this.ctl(x) === q).reduce((n, x) => n + q.powerOf(x), 0) })).sort((a, b) => b.n - a.n)[0];
          c = by ? c.filter((x) => this.ctl(x) === by.q) : [];
        }
        const ts = e.api === "TapAll" ? c : c.sort((a, b) => this.ctl(b).permValue(b) - this.ctl(a).permValue(a)).slice(0, 1);
        for (const x of ts) x.tapped = true;
        if (ts.length) this.say(`  ${from}: taps ${summarize(ts.map((x) => x.card.name))}`);
        break;
      }
      case "Reanimate": {
        // The best creature card in any graveyard it allows, onto the battlefield under our control.
        const valid = P.ValidTgts ?? P.ChangeType ?? "Creature";
        const opts = this.table.players.filter((q) => q.alive).flatMap((q) => q.graveyard.filter((c) => this.valid(valid, { card: c, owner: q, ctl: q }, src, this)).map((c) => ({ c, q })));
        const pick = opts.sort((a, b) => b.c.m.mv + b.c.m.power - (a.c.m.mv + a.c.m.power))[0];
        if (!pick) { this.say(`  ${from}: nothing to return`); break; }
        pick.q.graveyard = pick.q.graveyard.filter((c) => c !== pick.c);
        this.say(`  ${from}: returns ${pick.c.name}${pick.q !== this ? ` from ${pick.q.name}'s graveyard` : ""} to the battlefield`);
        this.enter(pick.c, P.Tapped === "True", "Graveyard", pick.q);
        if (P.WithCountersAmount) { const x = this.bf.find((q) => q.card === pick.c); if (x) { x.power += Number(P.WithCountersAmount) || 0; x.toughness += Number(P.WithCountersAmount) || 0; } }
        break;
      }
      case "BounceOwn": {
        // Return one of ours worth playing again (something that does a lot as it enters), else nothing.
        const c = this.candidates(P.ValidTgts!, src).filter((x) => this.ctl(x) === this && !x.token && x !== src && !this.isCommander(x));
        const pick = c.map((x) => ({ x, v: (x.card.m.triggers ?? []).filter((t) => t.mode === "ChangesZone" && t.p.ValidCard === "Card.Self" && t.p.Destination === "Battlefield").length + (x.card.m.entersPrepared ? 1 : 0) }))
          .filter((o) => o.v > 0).sort((a, b) => b.v - a.v)[0];
        if (!pick) break;
        this.removePerm(pick.x, "bounce", from, this, false);
        break;
      }
    }
  }

  /** In the main phase before combat: animate a permanent that can then attack (Firdoch Core), with spare mana. */
  private animateForCombat(): boolean {
    if (this.table.solo && this.turn < 2) return false;
    for (const p of this.bf) {
      if (this.isCreature(p) || p.sick || p.tapped) continue;
      for (const a of p.card.m.activated) {
        if (a.use !== "main" || a.tap || p.usedImpulse) continue;
        if (!a.effects.some((e) => e.k === "forge" && e.api === "Animate" && !e.p.ValidTgts && (e.p.Power != null || /Creature/.test(e.p.Types ?? "")))) continue;
        const pm = pay(this.sources().filter((x) => x.id !== String(p.uid)), a.cost);
        if (!pm) continue;
        const reserve = this.table.solo ? null : this.reserveCost();
        if (reserve) { const used = new Set(pm.used.map((x) => x.id)); if (!pay(this.sources().filter((x) => !used.has(x.id) && x.id !== String(p.uid)), reserve)) continue; }
        p.usedImpulse = true;
        this.say(`Activate ${p.card.name} for ${costText(a.cost)}: ${a.label.split(". ")[0]}`);
        this.spend(pm, a.cost);
        this.resolve(a.effects, p.card.name, 0, p);
        return true;
      }
    }
    return false;
  }

  /** After blocks: a pump ability that turns a block around (our attacker kills its blocker or lives), or adds
   *  the damage for a kill (Zask's +1/+0 and deathtouch, Firewake Sliver, Battlefly Swarm). Spare mana only. */
  private combatPick?: Perm;
  private combatTricks(attackers: Perm[], blocks: Map<Perm, Perm[]>, q: Player) {
    for (let k = 0; k < 4; k++) {
      let best: { p: Perm; a: Activated; target: Perm; gain: number } | null = null;
      for (const p of this.bf) for (const a of p.card.m.activated) {
        if (a.use !== "combat" || (a.tap && (p.tapped || (this.isCreature(p) && p.sick)))) continue;
        if (!pay(this.sources().filter((x) => x.id !== String(p.uid)), a.cost)) continue;
        const fx = a.effects.find((e) => e.k === "forge" && e.api === "Pump") as Extract<Effect, { k: "forge" }> | undefined;
        const self = a.effects.find((e) => e.k === "pump" && e.who === "self");
        for (const t of attackers) {
          if (!this.bf.includes(t)) continue;
          if (fx && fx.p.ValidTgts && !this.valid(fx.p.ValidTgts, { perm: t }, p, this)) continue;
          if (fx && !fx.p.ValidTgts && t !== p) continue;
          if (!fx && (!self || t !== p)) continue;
          if (a.sacSelf && t === p) continue;
          const bl = blocks.get(t) ?? [];
          const before = this.fight(t, bl, false);
          const save = { pw: t.tempPower, tg: t.tempToughness, kw: t.tempKw };
          const att = fx ? (fx.p.NumAtt === "Double" ? this.powerOf(t) : this.stepNum(fx.p.NumAtt, fx, p)) : self && self.k === "pump" && typeof self.n === "number" ? self.n : 0;
          const def = fx ? this.stepNum(fx.p.NumDef, fx, p) : self && self.k === "pump" ? self.toughness ?? 0 : 0;
          t.tempPower = (t.tempPower ?? 0) + att; t.tempToughness = (t.tempToughness ?? 0) + def;
          if (fx?.p.KW) t.tempKw = [...(t.tempKw ?? []), ...fx.p.KW.split(" & ")];
          this.table.ticks++;
          const after = this.fight(t, bl, false);
          t.tempPower = save.pw; t.tempToughness = save.tg; t.tempKw = save.kw;
          this.table.ticks++;
          let gain = 0;
          if (before.aDies && !after.aDies) gain += this.permValue(t);
          for (const b of after.bDie) if (!before.bDie.includes(b)) gain += q.permValue(b);
          const extra = after.through - before.through;
          if (extra > 0 && !bl.length) gain += extra * (q.life <= after.through + attackers.filter((x) => x !== t && !(blocks.get(x)?.length)).reduce((n, x) => n + this.fight(x, [], false).through, 0) ? 5 : 0.3);
          if (a.sacSelf) gain -= this.permValue(p);
          if (gain > 1 && (!best || gain > best.gain)) best = { p, a, target: t, gain };
        }
      }
      if (!best) return;
      const pm = pay(this.sources().filter((x) => x.id !== String(best!.p.uid)), best.a.cost)!;
      this.say(`  Activate ${best.p.card.name}${costValue(best.a.cost) ? ` for ${costText(best.a.cost)}` : ""} on ${best.target.card.name}`);
      this.spend(pm, best.a.cost);
      if (best.a.tap) best.p.tapped = true;
      this.combatPick = best.target;
      if (best.a.sacSelf) this.sacrificePerm(best.p, best.p.card.name);
      this.resolve(best.a.effects, best.p.card.name, 0, best.p);
      this.combatPick = undefined;
    }
  }

  /** A slot's effects, run by the old way: for a card read from a script only what isn't a trigger (staticFx). */
  private fx(m: Model, k: "etb" | "equippedAttack" | "equippedHit"): Effect[] {
    if (m.generic) return m.staticFx?.[k] ?? [];
    return (m[k] as Effect[] | undefined) ?? [];
  }

  /** The colours "choose a colour" picks: the deck's most common (Prism Ring), and the next (Tablet of the Guilds). */
  chosenColors(): Color[] {
    const n = new Map<Color, number>();
    for (const c of [...this.library, ...this.hand, ...this.graveyard, ...this.bf.map((p) => p.card)]) if (!c.m.land) for (const k of c.m.colors) n.set(k, (n.get(k) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k);
  }

  /** Mana doublers (Zendikar Resurgent, Vernal Bloom, Nissa): extra mana when a land of ours taps, read from their
   *  "TapsForMana" triggers as part of the land's ability. */
  private landBonus(p: Perm, slot: Color[]): Color[][] {
    const out: Color[][] = [];
    for (const q of this.table.players) {
      if (!q.alive) continue;
      for (const s of q.bf) for (const t of s.card.m.triggers ?? []) {
        if (t.mode !== "TapsForMana") continue;
        if (t.p.Activator === "You" && q !== this) continue;
        const valid = t.p.ValidCard ?? "Land";
        const types = this.landTypes(p);
        if (!valid.split(",").some((v) => v === "Land" || types.includes(v.split(".")[0]))) continue;
        // "Add an additional {G}" (Vernal Bloom, Nissa), or one more of what the land made (Zendikar Resurgent).
        const prod = /Produced\$ ([WUBRGC])\b/.exec(t.svars[t.p.Execute ?? ""] ?? "")?.[1] as Color | undefined;
        out.push(prod ? [prod] : slot);
      }
    }
    return out;
  }

  /** Poisonous N (Virulent Sliver), from a lord. */
  private poisonous(p: Perm): number {
    let n = 0;
    const m = p.card.m;
    for (const q of this.ctl(p).bf) for (const pump of q.card.m.generic ? [] : q.card.m.pumps ?? []) for (const k of pump.keywords ?? []) {
      const r = /^Poisonous:(\d+)$/.exec(k);
      if (r && this.pumpHits(pump, m)) n += Number(r[1]);
    }
    for (const k of this.staticKeywords(p)) { const r = /^Poisonous:(\d+)$/.exec(k); if (r) n += Number(r[1]); }
    return n;
  }

  /** Creatures that goaded this one: the players controlling the goad effects that reach it. */
  private goaders(p: Perm): Player[] {
    const out: Player[] = [];
    for (const g of this.table.players) {
      if (!g.alive) continue;
      for (const s of g.bf) {
        const gd = s.card.m.goad;
        if (!gd || s.token || s.card.m.generic) continue;
        if (gd.oppOnly && g === this) continue;
        if (gd.affected !== "Creature" && !this.typed(p.card.m, gd.affected, { perm: p })) continue;
        if (gd.powerBelow && !(this.powerOf(p) < g.powerOf(s))) continue;
        if (!out.includes(g)) out.push(g);
      }
    }
    for (const e of this.staticsOn(p)) if (e.s.p.Goad === "True" && !out.includes(e.c)) out.push(e.c);
    if (p.goadedBy?.alive && !out.includes(p.goadedBy)) out.push(p.goadedBy);
    if (p.goadWhile) { const g = this.table.players.find((q) => q.alive && q.bf.includes(p.goadWhile!)); if (g && !out.includes(g)) out.push(g); }
    return out;
  }

  private attackedNow = 1; // opponents attacked this combat, for melee
  private attackersNow = 0; // creatures attacking this combat, for exalted
  /** One attack at one player: taxes, attack triggers, blocks, a fog, planeswalkers, damage. */
  private attackWith(q: Player, atk: Perm[], home: Perm[], lethal: boolean, sneak: Perm | undefined, taxEach: number) {
    const vigil = (p: Perm) => this.kw(p, "Vigilance");
    const tax = taxEach * atk.length;
    if (tax) {
      const pm = pay(this.sources(), { generic: tax, pips: [], x: 0 });
      if (pm) { this.spend(pm, { generic: tax, pips: [], x: 0 }); this.say(`Pay {${tax}} to attack ${q.name} (attack tax)`); }
    }
    this.combatTarget = q;
    this.combatAttackers = [...atk];
    for (const p of atk) { if (!vigil(p)) p.tapped = true; (p.attackedThisTurn ??= []).push(q); }
    const held = home.filter((p) => !p.tapped);
    this.say(`Attack ${q.name} (life ${q.life}) with ${summarize(atk.map((p) => p.card.name))}${lethal ? " — lethal" : ""}${held.length ? `; holding back ${summarize(held.map((p) => p.card.name))}` : ""}${this.combatNo > 1 ? " (extra combat)" : ""}`);
    // Exert (Combat Celebrant), in the first combat: it won't untap next turn.
    for (const p of atk) if (p.card.m.exert?.length && this.combatNo === 1 && !p.exerted) { p.exerted = true; this.say(`  ${p.card.name} is exerted`); this.resolve(p.card.m.exert, `${p.card.name} (exerted)`, 0, p); }
    for (const p of atk) p.attacking = true;
    // Melee: +1/+1 for each opponent attacked this combat, once for each melee it has.
    const brawling = atk.map((p) => ({ p, n: (Number(!!p.card.m.melee) + this.staticKeywords(p).filter((k) => k === "Melee").length) * this.attackedNow })).filter((x) => x.n);
    for (const { p, n } of brawling) { p.tempPower = (p.tempPower ?? 0) + n; p.tempToughness = (p.tempToughness ?? 0) + n; }
    if (brawling.length) { this.table.ticks++; this.say(`  Melee: ${summarize(brawling.map((x) => `${x.p.card.name} +${x.n}/+${x.n}`))}`); }
    this.attackBoosts(atk);
    for (const p of atk) if (p.card.m.attack.length && !p.card.m.generic) this.resolve(p.card.m.attack, `${p.card.name} attacks`, 0, p);
    for (const e of [...this.bf]) {
      const carrier = atk.find((a) => a.uid === e.attachedTo);
      if (carrier && this.fx(e.card.m, "equippedAttack").length) this.resolve(this.fx(e.card.m, "equippedAttack"), `${carrier.card.name} (with ${e.card.name})`, 0, carrier);
    }
    for (const a of atk) this.table.fire({ kind: "attacks", attacker: a, ctl: this, defender: q });
    for (const a of atk) if (a.attackDraw?.alive && a.attackDraw !== q) a.attackDraw.draw(1, `  ${a.card.name} attacks ${q.name} (goaded by ${a.attackDraw.name}): ${a.attackDraw.name} draws`);
    this.table.fire({ kind: "declared", attackers: atk, ctl: this, defender: q });
    for (const p of [...this.bf]) if (p.card.m.attackYou.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.attackYou, `${p.card.name} (you attack)`);
    for (const p of [...this.bf]) {
      if (!p.card.m.allyAttacks?.length || p.token || p.card.m.generic) continue;
      const types = p.card.m.allyAttacksTypes;
      for (const a of atk) if (!types || types.some((t) => this.typed(a.card.m, t, { perm: a }))) this.resolve(p.card.m.allyAttacks, `${p.card.name} (${a.card.name} attacks)`, 0, p);
    }
    if (sneak && atk.includes(sneak)) {
      sneak.bounceAtEnd = true;
      this.say(`  ${sneak.card.name} can't be blocked this turn (it returns to hand at the end step)`);
    }
    this.table.emit("attacked", this, { victim: q });
    const attackers2 = this.combatAttackers.filter((p) => this.bf.includes(p));
    this.combatAttackers = undefined;
    if (!q.alive) { this.combatTarget = undefined; return; }
    const blocks = q.planBlocks(attackers2, this);
    this.blockBoosts(attackers2, blocks, q, lethal);
    this.ninjutsu(attackers2, blocks, q);
    for (const bs of blocks.values()) for (const b of bs) b.blocking = true;
    const blocked = [...blocks.entries()].map(([a, bs]) => `${bs.map((b) => b.card.name).join(" + ")} blocks ${a.card.name}`);
    if (blocked.length) this.say(`  ${q.name}: ${blocked.join("; ")}`);
    this.combatTricks(attackers2, blocks, q);
    if (this.table.fogged || q.tryFog(this, attackers2, blocks)) {
      this.say(`  No combat damage (fog)`);
      this.combatTarget = undefined;
      return;
    }
    // Unblocked attackers may go at a planeswalker instead, when the player isn't dying to this attack anyway.
    const atWalker = new Map<Perm, Perm>();
    const open = attackers2.filter((a) => !(blocks.get(a)?.length));
    const toPlayer = q.takes(open.reduce((n, a) => n + this.fight(a, [], false).through, 0));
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
    const hitters: Perm[] = [];
    for (const a of attackers2) {
      const r = this.fight(a, blocks.get(a) ?? [], true);
      const w = atWalker.get(a);
      const dmg = w ? r.through : q.takes(r.through);
      if (dmg <= 0) continue;
      if (w) {
        w.loyalty = (w.loyalty ?? 0) - dmg;
        this.say(`  ${a.card.name} hits ${w.card.name} for ${dmg} (loyalty ${Math.max(0, w.loyalty)})`);
        continue;
      }
      total += dmg;
      anyHit = true;
      q.loseLife(dmg, this, "combat");
      if (a.goadDraw?.alive) a.goadDraw.draw(1, `  ${a.card.name} hit ${q.name} (goaded by ${a.goadDraw.name}): ${a.goadDraw.name} draws`);
      if (this.isCommander(a)) {
        const k = `${this.seat}:${a.card.name}`;
        q.commanderDamage.set(k, (q.commanderDamage.get(k) ?? 0) + dmg);
      }
      const poison = this.poisonous(a);
      if (poison) { q.poison += poison; this.say(`  ${a.card.name}: ${poison} poison counter${poison > 1 ? "s" : ""} on ${q.name} (${q.poison})`); }
      if (a.card.m.combatDamage.length && !a.card.m.generic) this.resolve(a.card.m.combatDamage, `${a.card.name} hits`, 0, a);
      for (const e of [...this.bf]) if (e.attachedTo === a.uid && this.fx(e.card.m, "equippedHit").length) { this.lastDamage = dmg; this.resolve(this.fx(e.card.m, "equippedHit"), `${a.card.name} (with ${e.card.name})`, 0, a); }
      this.lastDamage = dmg;
      this.table.fire({ kind: "damage", source: a, ctl: this, target: { player: q }, amount: dmg, combat: true });
      hitters.push(a);
    }
    if (hitters.length) this.table.fire({ kind: "damageOnce", sources: hitters, ctl: this, target: { player: q }, amount: total, combat: true });
    for (const p of attackers2) p.attacking = false;
    for (const bs of blocks.values()) for (const b of bs) b.blocking = false;
    this.damage += total;
    this.say(`  ${total} damage to ${q.name} (life ${q.life})`);
    if (anyHit) for (const p of [...this.bf]) if (p.card.m.damageYou.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.damageYou, `${p.card.name} (creatures hit)`);
    this.table.sweep("combat");
    this.combatTarget = undefined;
  }

  private boost(p: Perm, power: number, toughness: number) {
    p.tempPower = (p.tempPower ?? 0) + power;
    p.tempToughness = (p.tempToughness ?? 0) + toughness;
    this.table.ticks++;
  }
  /** As attackers are declared: battle cry (each other attacker +1/+0), and exalted for one attacking alone. */
  private attackBoosts(atk: Perm[]) {
    for (const p of atk) for (let i = this.kwCount(p, "Battle cry"); i > 0; i--) {
      const others = atk.filter((x) => x !== p);
      for (const x of others) this.boost(x, 1, 0);
      if (others.length) this.say(`  ${p.card.name} (battle cry): +1/+0 for ${summarize(others.map((x) => x.card.name))}`);
    }
    const n = atk.length === 1 && this.attackersNow <= 1 ? this.bf.reduce((k, p) => k + this.kwCount(p, "Exalted"), 0) : 0;
    if (n) { this.boost(atk[0], n, n); this.say(`  Exalted: ${atk[0].card.name} +${n}/+${n}`); }
  }
  /** After blocks: provoke (a creature of theirs it beats has to block it), then flanking and bushido. */
  private blockBoosts(attackers: Perm[], blocks: Map<Perm, Perm[]>, q: Player, lethal: boolean) {
    for (const a of lethal ? [] : attackers) {
      if (blocks.get(a)?.length || !this.kwCount(a, "Provoke")) continue;
      const busy = new Set([...blocks.values()].flat());
      const b = q.creatures().filter((x) => !busy.has(x) && !this.kw(x, "Hexproof") && !this.kw(x, "Shroud") && q.canBlock(x, a) && !this.protectedFrom(x, { m: a.card.m, perm: a }))
        .map((x) => ({ x, r: this.fight(a, [x], false) })).filter((o) => o.r.bDie.length && !o.r.aDies && q.permValue(o.x) > this.powerOf(a)).sort((x, y) => q.permValue(y.x) - q.permValue(x.x))[0]?.x;
      if (!b) continue;
      b.tapped = false;
      blocks.set(a, [b]);
      this.say(`  ${a.card.name} provokes ${b.card.name}`);
    }
    for (const [a, bs] of blocks) {
      if (!bs.length) continue;
      const flank = this.kwCount(a, "Flanking");
      for (const b of bs) if (flank && !this.kwCount(b, "Flanking")) { this.boost(b, -flank, -flank); this.say(`  Flanking: ${b.card.name} -${flank}/-${flank}`); }
      for (const p of [a, ...bs]) { const n = this.bushido(p); if (n) { this.boost(p, n, n); this.say(`  Bushido: ${p.card.name} +${n}/+${n}`); } }
    }
  }
  /** Ninjutsu: swap an unblocked attacker for a better Ninja from hand. */
  private ninjutsu(attackers: Perm[], blocks: Map<Perm, Perm[]>, q: Player) {
    for (const c of [...this.hand]) {
      const cost = c.m.ninjutsu;
      const pm = cost && pay(this.sources(), cost);
      if (!cost || !pm) continue;
      const worth = c.m.power + ((c.m.triggers ?? []).some((t) => t.mode === "DamageDone" && t.p.ValidSource === "Card.Self") ? 3 : 0);
      const back = attackers.filter((a) => !blocks.get(a)?.length && !this.isCommander(a) && !a.borrowed && a.owner === this)
        .map((a) => ({ a, v: this.powerOf(a) + (a.token && a.card.m.generic ? 2 : 0) })).sort((x, y) => x.v - y.v)[0];
      if (!back || worth - back.v < 2) continue;
      this.spend(pm, cost);
      this.say(`  Ninjutsu ${c.name} for ${costText(cost)}, returning ${back.a.card.name}`);
      this.removePerm(back.a, "bounce", c.name, this, false);
      this.hand = this.hand.filter((x) => x !== c);
      this.spellsCast.add(c.name); // used, though it isn't cast
      this.enter(c, true, "Hand");
      const ninja = this.bf.find((p) => p.card === c);
      if (!ninja) continue;
      ninja.attacking = true;
      ninja.attackedThisTurn = [q];
      attackers.splice(attackers.indexOf(back.a), 1, ninja);
    }
  }

  private combat() {
    this.phaseNow = "combat";
    if (!this.table.solo) {
      this.table.fire({ kind: "phase", phase: "BeginCombat", player: this });
      this.tableCombat();
      return;
    }
    const attackers = this.bf.filter((p) => this.isCreature(p) && !p.tapped && (!p.sick || this.has(p, "Haste")) && p.card.m.canAttack && this.powerOf(p) > 0 && !p.card.m.mana);
    if (!attackers.length) return;
    const dmg = attackers.reduce((n, p) => n + this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), 0);
    for (const p of attackers) p.tapped = true;
    this.damage += dmg;
    this.say(`Attack with ${summarize(attackers.map((p) => p.card.name))} for ${dmg}`);
    // Lifelink: each creature's damage is its own life gain.
    for (const p of attackers) if (this.has(p, "Lifelink")) this.gainLife(this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1), `${p.card.name} (lifelink)`);
    for (const p of attackers) p.attacking = true;
    for (const p of attackers) if (p.card.m.attack.length && !p.card.m.generic) this.resolve(p.card.m.attack, `${p.card.name} attacks`, 0, p);
    for (const e of [...this.bf]) {
      const carrier = attackers.find((a) => a.uid === e.attachedTo);
      if (carrier && this.fx(e.card.m, "equippedAttack").length) this.resolve(this.fx(e.card.m, "equippedAttack"), `${carrier.card.name} (with ${e.card.name})`, 0, carrier);
      // Alone, nothing blocks: what Equipment does on a hit happens whenever the creature attacks.
      if (carrier && this.fx(e.card.m, "equippedHit").length) { this.lastDamage = this.powerOf(carrier) * (this.has(carrier, "Double Strike") ? 2 : 1); this.resolve(this.fx(e.card.m, "equippedHit"), `${carrier.card.name} (with ${e.card.name})`, 0, carrier); }
    }
    for (const a of attackers) this.table.fire({ kind: "attacks", attacker: a, ctl: this });
    this.table.fire({ kind: "declared", attackers, ctl: this });
    for (const p of [...this.bf]) if (p.card.m.attackYou.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.attackYou, `${p.card.name} (you attack)`);
    for (const p of attackers) if (p.card.m.combatDamage.length && !p.card.m.generic) this.resolve(p.card.m.combatDamage, `${p.card.name} hits`, 0, p);
    for (const p of attackers) {
      const d = this.powerOf(p) * (this.has(p, "Double Strike") ? 2 : 1);
      this.lastDamage = d;
      this.table.fire({ kind: "damage", source: p, ctl: this, target: { ghost: true }, amount: d, combat: true });
    }
    this.table.fire({ kind: "damageOnce", sources: attackers, ctl: this, target: { ghost: true }, amount: dmg, combat: true });
    for (const p of [...this.bf]) if (p.card.m.damageYou.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.damageYou, `${p.card.name} (creatures hit)`);
    for (const p of attackers) p.attacking = false;
  }

  private endOfTurn() {
    if (this.playable.length) this.playable = [];
    const back = this.bf.filter((p) => p.borrowed);
    if (back.length) {
      if (this.table.solo) this.bf = this.bf.filter((p) => !p.borrowed);
      else for (const p of back) { const to = p.borrowed!.alive ? p.borrowed! : p.owner; p.borrowed = undefined; if (to.alive) this.moveTo(p, to); else this.bf = this.bf.filter((q) => q !== p); }
      this.say(`${summarize(back.map((p) => p.card.name))} ${back.length > 1 ? "go" : "goes"} back to ${back.length > 1 ? "their owners" : "its owner"}`);
    }
    // Instants that pay off at this end step (removal and wipes, with Vren out) are cast before it begins.
    if (!this.table.solo) for (const q of this.table.players) if (q !== this && q.alive && !this.table.over && q.endStepPayoff()) { q.instantWindow(`(before ${this.seat === 0 ? "your" : `${this.name}'s`} end step)`); this.table.active = this; }
    for (const p of [...this.bf]) if (p.card.m.endStep.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.endStep, `${p.card.name} (end step)`, 0, p);
    this.table.fire({ kind: "phase", phase: "End of Turn", player: this });
    this.table.endStepDone = true;
    // Exiled until the next end step (Hide on the Ceiling): back now, after the end step's triggers began.
    if (this.table.returnAtEnd.length) {
      const back = this.table.returnAtEnd;
      this.table.returnAtEnd = [];
      for (const r of back) {
        if (!r.owner.alive || !r.owner.exile.includes(r.card)) continue;
        r.owner.exile = r.owner.exile.filter((k) => k !== r.card);
        this.say(`${r.card.name} returns to the battlefield (${r.owner.name})`);
        r.owner.enter(r.card);
      }
    }
    // Pestilence: sacrificed at an end step with no creatures on the battlefield.
    if (!this.table.solo && !this.table.players.some((q) => q.alive && q.creatures().length))
      for (const q of this.table.players) for (const p of q.bf.filter((x) => x.card.m.sacIfNoCreatures && !x.token)) { q.say(`${p.card.name} is sacrificed (no creatures on the battlefield)`); q.sacrificePerm(p, p.card.name); }
    for (const p of this.bf.filter((q) => q.exileAtEnd)) { this.say(`${p.card.name} is exiled (end step)`); this.removePerm(p, "exile", p.card.name, this, false, true); }
    for (const p of this.bf.filter((q) => q.sacEnd)) { this.say(`${p.card.name} is sacrificed (end step)`); this.sacrificePerm(p, p.card.name); }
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
      this.toYard([w], "Hand");
    }
    // Alone: the opponents' turns happen here, so instants and abilities use the mana left untapped now.
    // At a table that happens just before our next turn (instantWindow).
    if (this.table.solo) this.instantWindow("(on an opponent's turn)");
  }

  /** A permanent of ours that pays off at every end step for what happened that turn (Vren). */
  endStepPayoff(): boolean { return !this.fixed && this.bf.some((p) => (p.card.m.triggers ?? []).some(exileEngine)); }

  /** Instants and abilities with the mana left untapped, on someone else's turn. */
  instantWindow(label: string) {
    let guard = 0;
    while (guard++ < 20 && this.alive) {
      const s = this.chooseSpell("eot");
      if (s) { this.say(label); this.cast(s.card, s.fromCommand, s.cost, s.x, s.others); this.table.sweep("spell"); continue; }
      if (this.activate(true)) continue;
      if (this.cycle()) continue;
      break;
    }
    this.pool = [];
  }

  /** Cycle a cheap card late in the game, when a new card is worth more. */
  private cycle(): boolean {
    if (this.turn < 6 || this.library.length < 10) return false;
    for (const c of this.hand) {
      const cost = c.m.cycling;
      const pm = cost && c.m.mv <= 3 && pay(this.sources(), cost);
      if (!cost || !pm) continue;
      this.spend(pm, cost);
      this.hand = this.hand.filter((x) => x !== c);
      this.graveyard.push(c);
      this.say(`Cycle ${c.name} for ${costText(cost)}`);
      this.toYard([c], "Hand");
      this.draw(1);
      return true;
    }
    return false;
  }

  /** Why a card is still in hand: held, can't be cast (Codie), or its cost; for an adventure/omen card, its spell half's. */
  private heldWhy(c: GameCard): string {
    const m = c.m;
    if (m.alt && (this.statics().noPermanents || this.held(m))) return (this.held(m.alt) ? m.alt.hold : null) ?? costText(this.costOf({ uid: c.uid, name: m.alt.name, m: m.alt }));
    if (!this.table.solo && m.spell.some((e) => e.k === "fog")) return "fog, kept for an attack";
    if (this.held(m)) return m.hold ?? "nothing to put it on";
    const sac = m.spell.find((e) => e.k === "sacrifice" && e.cost);
    if (sac && sac.k === "sacrifice") { const q = this.sacFodder(sac.what); if (!q || this.permValue(q) > 3) return "nothing cheap to sacrifice"; }
    if (m.spell.some((e) => e.k === "lifeAuction") && this.auctionPay() < 5) return "not enough life to spare";
    if (!this.table.solo && interactive(m) && !m.types.includes("Creature") && pay(this.everythingUntapped(), this.costOf(c))) return "nothing worth hitting";
    if (this.statics().noPermanents && !m.types.includes("Instant") && !m.types.includes("Sorcery")) return "a permanent spell, and Codie is out";
    if (!this.table.solo && !this.fixed && m.types.includes("Creature") && this.table.players.some((q) => q.alive && q.bf.some((p) => p.card.m.mirror && !p.token))) return "a creature, and Mirror of Life Trapping would exile it";
    if (!this.table.solo && !this.fixed && m.mirror && !this.bf.some((p) => this.isCommander(p) && p.owner === this)) return "waits for our commander, which it would exile";
    return costText(this.costOf(c));
  }

  private worstInHand(): GameCard | undefined {
    const landsInHand = this.hand.filter((c) => c.m.land).length;
    const lands = this.lands().length;
    return [...this.hand].sort((a, b) => badness(b) - badness(a))[0];
    function badness(c: GameCard) {
      if (c.m.dead) return Infinity;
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
    for (const c of this.hand.filter((x) => x.m.leyline)) {
      this.hand = this.hand.filter((x) => x !== c);
      this.say(`${c.name} begins the game on the battlefield`);
      this.enter(c, false, "Hand");
    }
  }

  /** The cards already placed before the first draw: kept in hand, or put on the bottom by mulligans. */
  openingSeen(): string[] { return [...this.kept, ...this.mull.bottomed]; }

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
    this.table.left = []; // "this turn" starts now
    this.table.endStepDone = false;
    this.landsPlayed = 0;
    this.castThisTurn = [];
    this.creatureEntersCount.clear();
    this.bonusLands = 0;
    for (const q of this.table.players) for (const x of q.bf) { if (x.goadedBy === this) x.goadedBy = undefined; if (x.unblockableBy === this) x.unblockableBy = undefined; if (x.goadDraw === this) x.goadDraw = undefined; }
    for (const p of this.bf) {
      if (p.exerted) { p.exerted = false; p.sick = false; this.say(`${p.card.name} stays tapped (exerted)`); continue; }
      p.tapped = false;
      p.sick = false;
    }
    this.trigCount.clear();
    for (const p of [...this.bf]) if (p.card.m.upkeep.length && !p.token && !p.card.m.generic) this.resolve(p.card.m.upkeep, `${p.card.name} (upkeep)`, 0, p);
    this.table.fire({ kind: "phase", phase: "Upkeep", player: this });
    this.phaseNow = "upkeep";
    this.lateCombats = 0;
    for (const c of [...this.rebounding]) {
      this.say(`${c.name} (rebound)`);
      this.cast(c, false, { generic: 0, pips: [], x: 0 }, 0, [], true);
      this.table.sweep("spell");
      if (!this.alive || this.table.over) return;
    }
    // Tavern Brawler: each of our commanders exiles the top card, gets +X/+0 (its mana value), and we may play it.
    if (this.bf.some((p) => p.card.m.commanderImpulse && !p.token)) {
      for (const p of this.bf.filter((q) => this.isCommander(q) && q.owner === this && this.isCreature(q))) {
        const c = this.library.shift();
        if (!c) break;
        this.exile.push(c);
        this.playable.push(c);
        p.tempPower = (p.tempPower ?? 0) + c.m.mv;
        this.say(`  ${p.card.name} exiles ${c.name} (+${c.m.mv}/+0; may play it this turn)`);
      }
    }
    // Multiplayer: the first player draws on turn 1 too (CR 103.8).
    this.draw(1);
    this.table.sweep();
    if (!this.alive) return;
    if (this.statics().fromTop && this.library[0]) this.say(`Top of library (revealed): ${this.library[0].name}`);
    for (const p of this.bf.filter((q) => q.lore != null && q.card.m.chapters)) {
      const ch = p.card.m.chapters!;
      p.lore! += 1;
      this.resolve(ch[p.lore! - 2] ?? [], `${p.card.name} (chapter ${["I", "II", "III", "IV", "V"][p.lore! - 1] ?? p.lore})`, 0, p);
      if (p.lore != null && p.lore! - 1 >= ch.length && this.bf.includes(p)) { this.say(`  ${p.card.name} is sacrificed (last chapter)`); this.sacrificePerm(p, p.card.name); }
    }
    this.main("main 1");
    if (!this.alive) return;
    this.combatNo = 1;
    this.table.extraCombats = 0;
    this.combat();
    for (let k = 0; k < 3 && this.table.extraCombats > 0 && this.alive && !this.table.over; k++) {
      this.table.extraCombats--;
      this.combatNo++;
      this.say("Extra combat");
      this.combat();
    }
    this.table.extraCombats = 0;
    if (!this.alive) return;
    this.main("main 2");
    if (this.lateCombats) for (const p of this.creatures()) if (p.attackedThisTurn?.length) p.tapped = false;
    this.table.extraCombats += this.lateCombats;
    this.lateCombats = 0;
    // "An additional combat phase followed by an additional main phase" (World at War, Own the Day).
    for (let k = 0; k < 3 && this.table.extraCombats > 0 && this.alive && !this.table.over; k++) {
      this.table.extraCombats--;
      this.combatNo++;
      this.say("Extra combat");
      this.combat();
      if (this.alive && !this.table.over) this.main("main 2");
    }
    this.table.extraCombats = 0;
    if (!this.alive) return;
    const allowed = 1 + this.statics().extraLands + this.bonusLands;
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
        this.trySave(p, "lethal damage");
        by.removePerm(p, "damage", "combat", by);
      }
    }
  }
  /** Damage wears off at the end of each turn. */
  cleanup() { this.drawnThisTurn = 0; this.trigCount.clear(); for (const p of this.bf) { p.damage = 0; p.deathtouched = false; p.tempPower = 0; p.tempToughness = 0; p.usedLoyalty = false; p.unblockable = false; p.attackedThisTurn = undefined; p.usedImpulse = false; p.tempKw = undefined; p.shield = undefined; if (p.anim?.eot) p.anim = undefined; } }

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
      ...(this.everyType(p.card.m, { perm: p }) ? { allTypes: true } : {}),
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
  liveCache?: { tick: number; list: StaticHit[]; types: StaticHit[] }; // types: the ones giving every creature type
  eachCache = new Map<string, { tick: number; n: number }>(); // "+1/+1 for each ..." worked out per creature (Coat of Arms)
  typing = false; // working out who's every creature type (Player.everyType)
  onCache = new Map<Perm, { tick: number; list: StaticHit[] }>();
  computing = new Set<Perm>();
  extraTurns = new Map<Player, number>();
  extraCombats = 0;
  before = 0; // how many opponents take their turn before ours (our seat - 1)
  out: { p: Player; turn: number; by: string; how: string }[] = [];
  readonly solo: boolean;
  /** What left the battlefield this turn, as it was then, and where it went ("Count$ThisTurnEntered_..."). */
  left: { perm: Perm; ctl: Player; to: "Graveyard" | "Exile" | "Hand" | "Command" }[] = [];
  forced = new Map<Player, Player>(); // whose creatures must attack this turn, and who made them (Bident of Thassa)
  combat?: { att: Player; def: Player; forcedBy: Set<Player> }; // the attack going on, and who forced some of it (goad, Bident)
  endStepDone = false; // this turn's end step has begun
  returnAtEnd: { card: GameCard; owner: Player }[] = []; // exiled until the next end step (Hide on the Ceiling)
  constructor(solo: boolean) { this.solo = solo; }

  /** The permanent whose "would die, exile it instead" applies to this creature of c's, if any (Vren). */
  diesToExile(p: Perm, c: Player): Perm | undefined {
    for (const q of this.players) {
      if (!q.alive) continue;
      const h = q.bf.find((x) => x.card.m.diesToExile && !x.token && x !== p && q.valid(x.card.m.diesToExile, { perm: p, ctl: c, owner: p.owner }, x, q));
      if (h) return h;
    }
    return undefined;
  }

  /** The tightest limit any permanent on the table sets (Silent Arbiter), or null. */
  limit(k: "maxAttackers" | "maxBlockers"): number | null {
    let n: number | null = null;
    for (const q of this.players) if (q.alive) for (const p of q.bf) { const v = p.card.m[k]; if (v != null && !p.token) n = n == null ? v : Math.min(n, v); }
    return n;
  }

  private fireDepth = 0;
  /** Something happened: every seat's permanents with a trigger written for it respond, in turn order. A permanent
   *  that just left the battlefield still sees its own leaving (Thragtusk, Zulaport Cutthroat). */
  fire(ev: GameEvent) {
    if (this.fireDepth > 6) return;
    this.fireDepth++;
    const gone = ev.kind === "zone" && ev.from === "Battlefield" ? ev.perm : undefined;
    for (const q of this.players) if (q.alive) q.runTriggers(ev, gone && ev.kind === "zone" && ev.ctl === q ? [gone] : []);
    this.fireDepth--;
  }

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
      if (q.life > 0 && !q.decked && !cmd && q.poison < 10) continue;
      const how = q.decked ? "drew from an empty library" : cmd ? "commander damage" : q.poison >= 10 ? "poison" : q.lastHit?.how ?? "life";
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
      if (!this.solo) for (const r of this.players) if (r !== p && r.alive) r.beforeTurnOf(p);
      p.takeTurn(turn);
      this.forced.clear();
      for (const q of this.players) for (const x of q.bf) x.attackDraw = undefined; // "this turn"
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
export function playTable(deck: Deck, cards: Cards, seed: number, scripts: Record<string, string>, opponents: OpponentSpec[], turns = 12, seat: number | "rotate" = 1, arrange?: (me: Player) => void): GameResult {
  const table = new Table(false);
  // Our seat in the turn order (1 = first): fixed, or rotating with the seed so every seat gets the same share.
  const n = opponents.length + 1;
  table.before = (seat === "rotate" ? (seed - 1) % n : Math.min(n, Math.max(1, seat)) - 1);
  const me = new Player(deck, cards, seed, scripts, { table });
  // For testing cards (rate.ts): change our library once the opening hand is kept.
  if (arrange) { const setup = me.setup.bind(me); me.setup = () => { setup(); arrange(me); }; }
  table.players.push(me);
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
