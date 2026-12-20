// Goldfish card models: what a card does for the first few turns of a game with nobody else playing,
// read from its oracle text. Anything not understood is kept in `ignored` so the log can say so.
import type { Card } from "../types.ts";
import { ANY, parseCost, type Color, type Cost, type ManaAbility } from "./mana.ts";

export const BASIC_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"] as const;
const TYPE_COLOR: Record<string, Color> = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };

/** Which lands a search can find. */
export interface LandFilter {
  basic: boolean; // only basic lands
  types: string[]; // any of these basic land types (empty = any land)
}

/** Which nonland cards a tutor can find. */
export interface CardFilter {
  types: string[]; // card types, any of them ("Creature", "Artifact"...); empty = any card
  subtype?: string; // "Sliver"
  color?: Color;
  maxMv?: number | "X";
}

/** A number, or one worked out in the game: "hand+1", or a Forge count such as "Count$Valid Land.YouCtrl". */
export type Amount = number | string;

/** A static +N/+0 for some of our creatures (Sliver lords, Koloth's Tribbles). */
export interface Pump {
  affected: string; power: number; other: boolean; keywords?: string[]; toughness?: number; color?: Color;
  perCount?: string; // +1/+1 for each of these on the battlefield, less one for itself (Sliver Legion: "Count$Valid Sliver")
  ifControl?: string; // only while we control a land of this type (Sedge Sliver: Swamp)
}

export type Effect =
  | { k: "fetch"; n: number; filter: LandFilter; dest: "battlefield" | "hand" | "split"; tapped: boolean }
  | { k: "tutor"; filter: CardFilter; dest: "hand" | "battlefield" }
  | { k: "draw"; n: Amount }
  | { k: "treasure"; n: Amount; tapped?: boolean }
  | { k: "gold"; n: Amount }
  | { k: "mana"; n: Amount } // add mana of any colour (floating)
  | { k: "token"; n: Amount; power: number; toughness: number; type: string; tapped?: boolean; attacking?: boolean; kw?: string[]; each?: boolean; cantBlock?: boolean; allTypes?: boolean; to?: "player" | "attacker" | "opponent"; name?: string; sacEnd?: boolean; allAttack?: boolean; pt?: Amount; statics?: GenStatic[] } // each: every player gets them (Koloth); allTypes: changeling
  | { k: "diesReturn"; tapped: boolean; counter: boolean; treasure?: boolean } // our creature gains "when this dies, return it" until end of turn (Undying Malice); treasure: and we create a Treasure (Fake Your Own Death)
  // "Any opponent may sacrifice a creature. If a player does, tap ~ and [then]" (Clackbridge Troll).
  | { k: "oppMaySac"; then: Effect[] }
  // "Starting with you, each player may pay any amount of life, until no one pays; each creates a token for each
  // life paid" (Plague of Vermin).
  | { k: "lifeAuction"; token: { power: number; toughness: number; type: string } }
  | { k: "landFromHand" }
  | { k: "bounceLand" }
  | { k: "mill"; n: number }
  | { k: "gainLife"; n: Amount }
  | { k: "explore" } // the creature it's on explores
  | { k: "wipeAt20" } // Amalia: destroy all other creatures if its power is exactly 20
  // Theft, early in a game: what's assumed to be across the table is a mana rock and a mana dork per opponent.
  | { k: "steal"; n: number; what: Opp[]; until: "eot" | "permanent"; give?: boolean; all?: boolean }
  | { k: "copyOpp"; n: number; what: Opp[] } // a token copy of an opponent's mana rock or dork
  | { k: "surveil"; n: number } // look at the top n; lands go to the graveyard when we can play them from there
  | { k: "discard"; n: number }
  | { k: "sacLand" }
  | { k: "lander"; n: number }
  | { k: "landsFromGraveyard"; tapped: boolean }
  | { k: "putBack"; n: number } // put cards from hand back on top (Brainstorm)
  // Prepare (Secrets of Strixhaven): this creature, one of ours (the best one that isn't), or all of ours become prepared.
  | { k: "prepare"; who: "self" | "one" | "all" }
  // Exile up to n of our creatures and return them (now, or at the next end step): "enters" abilities happen again.
  | { k: "flicker"; n: number; delayed: boolean }
  | { k: "rock"; n: Amount; name: string; out: Color[][] } // a mana rock token that stays (Heartwood: {T}: add R or G)
  // Interaction, used only at a table (a goldfish game holds these cards): one target permanent (or player, for
  // damage to "any target"), every creature, a spell on the stack, or each opponent's life.
  | { k: "removal"; how: "destroy" | "exile" | "bounce" | "damage"; n?: Amount; target: TargetSpec; token?: { power: number; toughness: number; type: string; kw?: string[] }; lifeForPower?: boolean; until?: boolean; noRegen?: boolean; all?: boolean; back?: "now" | "end"; counter?: boolean; targets?: "X" | "any"; pair?: number } // until: exiled until the source leaves; all: overloaded; back: returned to the battlefield under its owner's control now (Planar Incision, with a +1/+1 counter) or at the next end step (Hide on the Ceiling); targets: X of them, or any number (Hour of Need: one, plus one more for each strive paid); pair: two of one player's creatures, the other gets this many +1/+1 counters (Cannibalize)
  | { k: "wipe"; how: "destroy" | "shrink" | "damage" | "bounce" | "exile"; n?: Amount; types: string[]; noRegen?: boolean; parity?: true | "odd" | "even"; exceptType?: true | string; players?: boolean; deathtouch?: boolean } // shrink: -X/-X, X chosen (Toxic Deluge); parity: only mana values odd or even, chosen (Extinction Event); exceptType: all but a creature type, chosen (Kindred Dominance); players: each player is dealt the damage too
  // types: only spells of these types (Strix Serenade); gift: a token its controller creates; treasures: we create
  // Treasures equal to its mana value (Spell Swindle).
  | { k: "counter"; what: "any" | "noncreature" | "creature"; unless?: number; types?: string[]; gift?: { power: number; toughness: number; type: string; kw?: string[] }; treasures?: boolean }
  | { k: "drain"; n: Amount; target?: boolean } // each opponent (or one target player) loses n life
  | { k: "counters"; n: Amount; who: "self" | "all" | "best"; loyalty?: boolean; type?: string } // +1/+1 (or loyalty) counters on it, or on each of our creatures
  | { k: "pump"; n: number | "double"; who: "self" | "best"; toughness?: number } // +N/+0 (or double power) until end of turn
  | { k: "regrow"; types: string[]; dest: "hand" | "battlefield"; fromHand?: boolean; maxMv?: "lands"; counters?: number } // a card of ours back from the graveyard
  | { k: "if"; count: string; cmp: string; then: Effect[] } // only if a count compares ("Count$Valid Land.YouCtrl", "GE5")
  | { k: "tuck" } // the card that triggered this goes to the bottom of its owner's library (Zask)
  | { k: "sacrifice"; what: string; cost?: boolean } // sacrifice one of our permanents of this type, or of these types ("Artifact,Creature"): the least valuable; cost: the spell's extra cost (Deadly Dispute), so it needs one
  | { k: "edict"; target?: boolean; exile?: boolean; greatest?: boolean; graveyard?: boolean } // each opponent (or one, targeted) sacrifices a creature of their choice, or exiles one (of the greatest mana value), and their graveyard
  | { k: "fog" } // prevent all combat damage this turn
  | { k: "discover"; n: number } // exile until a nonland card with mana value n or less; cast it free
  | { k: "extraTurn" } // take an extra turn after this one
  | { k: "impulse"; n: number } // exile the top n cards; we may play them this turn
  | { k: "extraLandDrop" } // an additional land this turn
  | { k: "loot"; n: number } // discard up to n cards we don't want, then draw that many (Fable chapter II)
  | { k: "transform" } // a Saga becomes its back face (Fable: Reflection of Kiki-Jiki)
  | { k: "untap"; who: "all" | "others" | "self" | "attacked"; first?: boolean } // untap our creatures (all, all but this one, or this one)
  | { k: "extraCombat"; first?: boolean } // an additional combat phase after this one (first: only from the first combat)
  // A step of a Forge script run as written by the engine's own handler for its type (Pump, Animate, Attach, Fight,
  // Goad, Tap, TapAll, Reanimate, BounceOwn), with its parameters and the card's SVars.
  | { k: "forge"; api: string; p: Record<string, string>; svars: Record<string, string>; cost?: Cost } // cost: paid as it happens, if it's worth it
  // Token copies of the best creature it allows: any, or only ours. Each a different one when it's paid for more
  // than once (strive).
  | { k: "copyCreature"; n: Amount; own?: boolean; power?: number; toughness?: number; type?: string; haste?: boolean; exileEnd?: boolean; not?: string }
  | { k: "modes"; pick: number; modes: Effect[][] } // "choose one": the best ones when it happens
  | { k: "faceDamage"; n: Amount; who: "defender" | "each" | "attacker" }; // damage to the player being attacked (Hellrider), or to each opponent

/** What a removal spell can hit. */
export interface TargetSpec {
  types: string[]; // "Creature", "Artifact", "Enchantment", "Land", "Planeswalker", "Permanent"
  players?: boolean; // can hit a player instead ("any target", "target player or planeswalker")
  permanents?: boolean; // false: players only
  not?: string[]; // "Black", "Land", "Creature"
  opp?: boolean; // an opponent's only
}

/** A trigger exactly as the card's Forge script writes it: the event (Mode) and its filters (ValidCard, Origin,
 *  Destination, ValidPlayer, ...), matched by the engine against what happens in the game. `effects` is what it does. */
export interface GenTrigger {
  mode: string;
  p: Record<string, string>;
  effects: Effect[];
  label: string;
  limit?: number; // at most this many times each turn ("the first or second time each turn")
  svars: Record<string, string>; // the card's SVars, for conditions (IsPresent, CheckSVar)
}

/** A static ability exactly as the card's Forge script writes it (Mode, Affected, AddPower, AddKeyword, conditions...),
 *  applied by the engine to whatever it reaches. Granted abilities are read ahead: triggers (AddTrigger), static
 *  abilities (AddStaticAbility), and the mana and regeneration abilities it gives (AddAbility). */
export interface GenStatic {
  mode: string;
  p: Record<string, string>;
  svars: Record<string, string>;
  label: string;
  grantTriggers?: GenTrigger[];
  grantStatics?: GenStatic[];
  grantMana?: boolean; // "{T}: Add one mana of any color" (Gemhide Sliver)
  grantRegen?: Cost; // "{B}: Regenerate this permanent" (Sedge Sliver)
}

/** A trigger on something another player (or any player) does: "whenever an opponent casts a spell",
 *  "whenever a creature dies", "whenever an opponent draws a card". */
export interface TableTrigger {
  on: "cast" | "dies" | "enters" | "draw" | "attacked" | "damaged" | "sacrificed";
  who: "you" | "opponent" | "any"; // whose spell / creature / draw
  types?: string[]; // card types it cares about ("Creature", "Land"); empty = any
  other?: boolean; // not this card itself
  nontoken?: boolean;
  unless?: Cost; // the triggering player can pay this to stop it (Rhystic Study, Smothering Tithe)
  effects: Effect[];
  label: string;
}

/** What's assumed to be on an opponent's side early on, for theft and copy effects. */
export type Opp = "rock" | "dork";

export type EntersTapped =
  | { k: "no" }
  | { k: "yes" }
  | { k: "unlessType"; types: string[] }
  | { k: "unlessLands"; n: number } // unless you control n or more other lands
  | { k: "unlessFewLands"; n: number } // unless you control n or fewer other lands
  | { k: "payLife"; life: number }; // shock lands, MDFC lands

export interface LandModel {
  ability: ManaAbility | null; // its mana ability, if any
  colors: Color[]; // everything it can make
  choose?: Color[][]; // pathways: pick one face as it's played
  tapped: EntersTapped;
  types: string[]; // basic land types it has
  basic: boolean;
  fetch?: { filter: LandFilter; tapped: boolean; cost: Cost; onEnter: boolean; n: number; life: number };
  bounce?: boolean; // karoo: returns a land when it enters
}

/** An ability used with spare mana (sorcery speed, our turn). */
export interface Activated {
  label: string;
  cost: Cost;
  tap: boolean;
  sacSelf: boolean;
  effects: Effect[];
  sacCreature?: boolean; // costs sacrificing a creature (Perilous Forays)
  sacType?: string; // the creature it sacrifices is of this type (Marrow-Gnawer: a Rat)
  sacTreasure?: boolean; // costs sacrificing a Treasure (Professional Face-Breaker)
  level?: number; // a Class level this unlocks
  use?: "combat" | "main" | "interact"; // a pump to use in combat (Zask's deathtouch), an Animate before combat (Firdoch Core),
  // or an ability aimed at the table (fight, goad, reanimate) used when it's worth it, like an interaction spell
}

export interface Reducer {
  amount: number; // generic mana off
  colored?: boolean; // Morophon: takes off one pip of each colour
  creature?: boolean;
  subtype?: string; // "chosen" = the deck's most common creature type
  color?: Color;
}

/** Another way to cast a card (or, for unearth, to use it). `extra`: paid on top of its cost, not instead of it. */
export type Way = "offspring" | "kicker" | "strive" | "overload" | "evoke" | "warp" | "flashback" | "unearth" | "disturb" | "retrace";
export interface OtherCost { way: Way; cost: Cost; extra?: boolean }

export interface Model {
  name: string;
  cost: Cost;
  mv: number;
  types: string[]; // front face card types
  kws?: string[]; // its keyword lines as written ("Flanking", "Protection:Wizard", "Bushido:1")
  legendary?: boolean;
  ways?: OtherCost[]; // other ways to cast it
  flash?: boolean;
  convoke?: boolean;
  improvise?: boolean;
  grantImprovise?: boolean; // Inspiring Statuary: our nonartifact spells have improvise
  rebound?: boolean;
  cycling?: Cost;
  ninjutsu?: Cost;
  reconfigure?: Cost; // an Equipment that's a creature while it isn't attached
  ward?: { mana?: Cost; life?: number };
  dredge?: number;
  returnsAttached?: { exile: boolean }; // an Aura: the creature it's on comes back when it dies (or is exiled) (Kaya's Ghostform)
  damageAll?: { cost?: Cost; n?: number; perX?: boolean }; // "{B}: 1 damage to each creature and each player" (Pestilence), or {X} in black mana for X (Crypt Rats)
  sacIfNoCreatures?: boolean; // sacrificed at an end step when no creatures are on the battlefield (Pestilence)
  forceAttack?: Cost; // "{1}{U},{T}: creatures your opponents control attack this turn if able" (Bident of Thassa): Player.forceAttackOn
  mirror?: boolean; // "whenever a creature enters, if it was cast, exile it, then return the others exiled with ~" (Mirror of Life Trapping)
  leyline?: boolean; // begins the game on the battlefield from the opening hand (Leyline of Anticipation)
  diesToExile?: string; // a creature matching this that would die is exiled instead (Vren: "Creature.OppCtrl")
  recover?: Cost;
  etbCounters?: { n: string; svars: Record<string, string> }; // enters with this many +1/+1 counters (Golgari Grave-Troll)
  etbXPower?: boolean; // enters with X +1/+0 counters (Lightning Serpent)
  minor?: string[]; // keywords that aren't simulated (ninjutsu, rebound): listed, but the card can still be rated
  aura?: "creature" | "player"; // an Aura, and what it enchants
  auraOpp?: boolean; // ...an opponent or their creature (a curse, or one that goads)
  curseEquip?: Cost; // an Equipment that goes on an opponent's creature (Bloodthirsty Blade)
  chosenMode?: string; // "as ~ enters, choose Khans or Dragons": the one we choose
  melee?: boolean;
  ascend?: boolean;
  maxAttackersAtYou?: number; // Crawlspace: at most this many creatures can attack us each combat
  doubleToOpp?: boolean; // Fiendish Duo: damage to our opponents is doubled
  allAttack?: boolean; // Goblin Spymaster's Goblin: its controller's creatures must attack
  dead?: boolean; // a blank for testing cards (rate.ts): discarded first, never searched for or returned
  subtypes: string[];
  allTypes?: boolean; // changeling: every creature type, in every zone (even a noncreature card: Nameless Inversion)
  colors: Color[];
  power: number;
  toughness: number;
  land: LandModel | null; // the front face is a land
  backLand: LandModel | null; // modal double-faced card whose back is a land
  mana: ManaAbility | null; // a nonland permanent's mana ability
  etb: Effect[];
  spell: Effect[]; // what an instant or sorcery does
  landfall: Effect[];
  attack: Effect[]; // this creature attacks
  attackYou: Effect[]; // you attack (or the player it enchants is attacked)
  combatDamage: Effect[]; // this creature deals combat damage to a player
  damageYou: Effect[]; // one or more of your creatures deal combat damage to a player
  creatureEnters: Effect[];
  creatureEntersLimit?: number;
  magecraft: Effect[];
  upkeep: Effect[];
  endStep: Effect[];
  activated: Activated[];
  extraLands: number;
  landsFromGraveyard: boolean;
  landsFromTop: boolean;
  landsEveryType?: boolean; // our lands are every basic land type (Dryad of the Ilysian Grove)
  landsUntapped: boolean;
  reducers: Reducer[];
  affinity?: string; // "artifact", "Sliver"
  noPermanents: boolean; // Codie
  manaCascade?: boolean; // Codie: using its mana gives the next spell an instant/sorcery cascade
  extraTreasure: boolean; // Xorn
  bigTreasure: boolean; // Treasures make two mana (Goldspan Dragon, Alchemist's Talent level 2)
  cascade: boolean;
  grantsCascade?: string; // "Sliver" spells you cast have cascade
  haste: boolean;
  canAttack: boolean;
  hold: string | null; // why it isn't cast in a goldfish game
  ignored: string[]; // text the simulator doesn't model
  role: "land" | "ramp" | "draw" | "other";
  source?: "forge" | "oracle"; // where the model was read from
  equip?: Cost; // Equipment: its equip cost
  equipPower?: number; // what the equipped creature gets
  equippedAttack?: Effect[]; // "whenever equipped creature attacks"
  pumps?: Pump[];
  powerFrom?: string; // power worked out in the game (Lumra: lands you control)
  delve?: boolean;
  dies?: Effect[]; // when it dies (Yavimaya Elder, Viridian Emissary)
  lifeGained?: Effect[]; // whenever you gain life (Amalia)
  castTriggers?: { color?: Color | "chosen"; creature?: boolean; subtype?: string; effects: Effect[] }[]; // whenever you cast a (white, chosen-colour, creature, chosen-type) spell
  lifelink?: boolean;
  landToYard?: Effect[]; // whenever land cards are put into your graveyard (The Gitrog Monster)
  // An adventure or omen card's instant/sorcery half, cast instead of the permanent (then exiled, or shuffled back).
  alt?: Model;
  altKind?: "adventure" | "omen";
  prepare?: Model; // a prepare creature's spell: cast as a copy while the creature is prepared
  entersPrepared?: boolean;
  copyPrepared?: boolean; // Codie, Ravenous Codex: copies each prepared spell we cast
  doubleStrike?: boolean;
  equipKeywords?: string[]; // keywords the equipped creature gets
  notes?: string[]; // approximations made when reading it
  idle?: boolean; // does nothing in a goldfish game (set by the engine)
  // At a table:
  kw?: string[]; // combat keywords: Flying, Reach, Trample, Menace, Vigilance, Deathtouch, First Strike, Indestructible, Hexproof, Shroud
  leaves?: Effect[]; // when it leaves the battlefield (Thragtusk)
  allyAttacks?: Effect[]; // whenever a creature you control attacks (Hellrider)
  uncounterable?: boolean;
  taxOpp?: number; // opponents' spells cost this much more (Grand Arbiter Augustin IV)
  selfReduce?: string; // costs {1} less for each of these on the battlefield (Blasphemous Act: "Count$Valid Creature")
  holdsExiled?: boolean; // returns what it exiled when it leaves (Oblivion Ring)
  tableTriggers?: TableTrigger[];
  allyAttacksTypes?: string[]; // allyAttacks only for these creature types (Fumulus: Insects)
  loyalty?: number; // a planeswalker's starting loyalty
  loyaltyAbilities?: { cost: number; effects: Effect[]; label: string }[]; // +N / -N
  damaged?: Effect[]; // whenever it's dealt damage ("damage" is the amount; Hornet Nest)
  landfallIf?: { types: string[]; effects: Effect[] }[]; // whenever a land of a type enters (Titania: a Forest)
  landTriggersTwice?: boolean; // lands entering trigger our abilities an additional time (Ancient Greenwarden)
  graveyardLandfall?: boolean; // landfall: returns from the graveyard to the battlefield (Bloodghast)
  reanimateMilled?: boolean; // creature cards milled: one of them onto the battlefield (Colossal Grave-Reaver)
  castFromYard?: string[]; // creature types we may cast from our graveyard (Zask: Insects)
  yardLandTypes?: string[]; // lands of these types playable from the graveyard (Titania: Forests)
  sacOutlet?: { power: number; toughness: number }; // "Sacrifice a creature: ~ gets +N/+N" (Nantuko Husk)
  preventOthers?: boolean; // damage to our other creatures becomes +1/+1 counters (Vigor)
  cantBlock?: boolean;
  buybackSacLand?: boolean; // Buyback: sacrifice a land (Constant Mists)
  // Read from a Forge script: its triggers run through the engine's event bus (generic), not the slots above, which
  // then only describe the card (tags, values, choices). staticFx: slot effects that come from keywords or static
  // abilities rather than triggers (a Saga's chapter I, an Equipment's granted trigger), still run from the slots.
  generic?: boolean;
  triggers?: GenTrigger[];
  staticFx?: { etb?: Effect[]; equippedAttack?: Effect[]; equippedHit?: Effect[] };
  statics?: GenStatic[]; // its static abilities on the battlefield, applied by the engine (lords, Equipment, costs, can't block)
  sacAtEnd?: boolean; // sacrificed at the beginning of the end step (Ball Lightning)
  landsAnyColor?: boolean; // our lands tap for any colour (Chromatic Lantern)
  attackUnblockable?: boolean; // whenever we attack, one attacker can't be blocked and returns to hand at the end step (Alora)
  attackTax?: number; // creatures attacking us cost their controller this much each (Propaganda)
  evasion?: string; // our creatures of this type can only be blocked by creatures of this type (Shifting Sliver)
  noMaxHand?: boolean;
  doubleDamage?: boolean; // Equipment: the equipped creature deals double combat damage (Inquisitor's Flail)
  grantMana?: string[]; // our creatures of these types tap for one mana of any colour (Gemhide Sliver)
  grantEtb?: { affected: string; effects: Effect[] }[]; // our creatures of a type get "when this enters, ..." (Constricting Sliver)
  regen?: { affected?: string; cost: Cost; counter?: boolean }[]; // counter: also removes a +1/+1 counter; "{B}: Regenerate" for itself, or for our creatures of a type (Sedge Sliver)
  goad?: { affected: string; oppOnly?: boolean; powerBelow?: boolean }; // creatures it goads (Koloth: Tribbles; Baeloth: opponents' smaller ones)
  exert?: Effect[]; // may be exerted as it attacks, for this (Combat Celebrant)
  noRepeatTarget?: boolean; // can't attack a player it already attacked this turn (Port Razer)
  commanderImpulse?: boolean; // our commanders exile the top card at upkeep, get +X/+0, and we may play it (Tavern Brawler)
  chapters?: Effect[][]; // a Saga's chapters II and on, one per turn (chapter I is its etb)
  back?: Model; // a double-faced card's back face (what a Saga transforms into)
  equippedHit?: Effect[]; // Equipment: whenever the equipped creature deals combat damage to a player ("damage" = how much)
  protectsType?: string; // our spells of this type can't be countered (Root Sliver)
  maxAttackers?: number; // no more than this many creatures attack each combat (Silent Arbiter)
  maxBlockers?: number;
  grantLifelink?: string; // creatures of this type gain life for the damage they deal (Essence Sliver)
  grantDamaged?: { affected: string; effects: Effect[] }[]; // our creatures of a type get "whenever this is dealt damage" (Spiteful Sliver)
  hasteIfOppLife?: number; // has haste while an opponent is at this much life or less (Bloodghast)
}

const KEYWORDS = ["Flying", "Reach", "Trample", "Menace", "Vigilance", "Deathtouch", "First Strike", "Double Strike", "Indestructible", "Hexproof", "Shroud", "Lifelink", "Haste", "Defender"];
/** The combat keywords among a card's keywords. */
export function combatKeywords(kws: string[]): string[] {
  return KEYWORDS.filter((k) => kws.some((x) => x.toLowerCase() === k.toLowerCase() || x.split(":")[0].toLowerCase() === k.toLowerCase()));
}

/** Effects that only do something to other players (removal, wipes, counters, drains). */
export function interactive(m: Model): boolean {
  const all = [...m.spell, ...m.etb];
  return all.some((e) => (e.k === "modes" && e.modes.some((x) => interactive({ ...m, spell: x, etb: [] }))) || e.k === "removal" || (e.k === "edict" && !!e.target) || e.k === "wipe" || e.k === "counter" || e.k === "drain" || e.k === "faceDamage" || (e.k === "forge" && ["Fight", "Tap", "TapAll", "Goad", "Reanimate"].includes(e.api)));
}

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const num = (w: string) => NUM[w.toLowerCase()] ?? (Number(w) || 1);

/** Oracle text with reminder text removed and the card's own name as "~". */
export function cleanText(card: Card, text = card.oracle_text ?? ""): string {
  let t = text.replace(/\s*\([^)]*\)/g, "");
  const names = card.name.split(" // ");
  for (const n of names) {
    t = t.split(n).join("~");
    const short = n.split(",")[0];
    if (short.length > 3 && short !== n) t = t.split(short).join("~");
  }
  return t.replace(/\bthis (creature|land|artifact|enchantment|Class|equipment|card|permanent|token|Saga|spell)\b/gi, "~");
}

function landFilter(desc: string): LandFilter | null {
  const d = desc.toLowerCase();
  const types = BASIC_TYPES.filter((t) => d.includes(t.toLowerCase()));
  if (!types.length && !/\bland\b/.test(d)) return null;
  return { basic: /\bbasic\b/.test(d), types: [...types] };
}

function cardFilter(desc: string): CardFilter {
  const f: CardFilter = { types: [] };
  for (const t of ["Creature", "Artifact", "Enchantment", "Instant", "Sorcery", "Planeswalker"])
    if (new RegExp(`\\b${t}\\b`, "i").test(desc)) f.types.push(t);
  const colors: Record<string, Color> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };
  for (const [w, c] of Object.entries(colors)) if (new RegExp(`\\b${w}\\b`, "i").test(desc)) f.color = c;
  const sub = /\b([A-Z][a-z]+) card/.exec(desc);
  if (sub && !f.types.length && !colors[sub[1].toLowerCase()]) f.subtype = sub[1];
  const mv = /mana value (X|\d+) or less/.exec(desc);
  if (mv) f.maxMv = mv[1] === "X" ? "X" : Number(mv[1]);
  return f;
}

/** "Search your library for ..." as a land fetch or a tutor. */
function search(text: string): Effect | null {
  const m = /search your library for (up to )?(a|an|one|two|three) (.+?) cards?\b(.*?)(?:then shuffle|$)/i.exec(text);
  if (!m) return null;
  const n = num(m[2]);
  const rest = m[4];
  const lf = landFilter(m[3].replace(/ with a basic land type/, " Plains Island Swamp Mountain Forest"));
  if (lf) {
    if (/one onto the battlefield tapped and the other into your hand/.test(rest))
      return { k: "fetch", n, filter: lf, dest: "split", tapped: true };
    const bf = /onto the battlefield/.test(rest);
    return { k: "fetch", n, filter: lf, dest: bf ? "battlefield" : "hand", tapped: bf && /onto the battlefield tapped/.test(rest) };
  }
  if (/for a white card, a blue card/.test(text)) return null; // Conflux
  return { k: "tutor", filter: cardFilter(m[3] + " card" + rest.split(",")[0]), dest: /onto the battlefield/.test(rest) ? "battlefield" : "hand" };
}

/** Effects in a piece of text, plus what was left over. */
export function effects(text: string): { effects: Effect[]; rest: string } {
  // Matched text is blanked out (not cut) so positions stay put and effects keep the card's order.
  const found: { at: number; e: Effect }[] = [];
  let rest = text;
  const take = (re: RegExp, f: (m: RegExpExecArray) => Effect | null) => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(rest))) {
      const e = f(m);
      if (e) found.push({ at: m.index, e });
      rest = rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
      re.lastIndex = 0;
      if (!re.global) break;
    }
  };
  const out: Effect[] = [];
  take(/search your library for [^.]*?(?:then shuffle[^.]*|\.)/gi, (m) => search(m[0]));
  take(/As an additional cost to cast ~, discard a card\./g, () => ({ k: "discard", n: 1 }));
  take(/As an additional cost to cast ~, sacrifice a land\./g, () => ({ k: "sacLand" }));
  take(/create (a|one|two|three|four|X|\d+) (tapped )?Treasure tokens?/gi, (m) => ({ k: "treasure", n: m[1] === "X" ? 1 : num(m[1]), tapped: !!m[2] }));
  take(/create that many tapped Treasure tokens/gi, () => ({ k: "treasure", n: 1, tapped: true }));
  take(/create a Food token or a Treasure token/gi, () => ({ k: "treasure", n: 1 }));
  take(/create (a|one|two) Lander tokens?/gi, (m) => ({ k: "lander", n: num(m[1]) }));
  take(/create (a|one|two) Gold tokens?/gi, (m) => ({ k: "gold", n: num(m[1]) }));
  take(/draw cards equal to the number of cards in your hand plus one/gi, () => ({ k: "draw", n: "hand+1" }));
  take(/draw that many cards plus one/gi, () => ({ k: "draw", n: 1 }));
  take(/draw three cards, then put two cards from your hand on top of your library in any order/gi, () => ({ k: "draw", n: 1 }));
  take(/\bdraw (a|one|two|three|four) cards?/gi, (m) => ({ k: "draw", n: num(m[1]) }));
  take(/add one mana of any color/gi, () => ({ k: "mana", n: 1 }));
  take(/[Cc]reate (a|one|two|three|four|\d+) (tapped )?(\d+)\/(\d+) [a-z ]*?([A-Z][a-z]+) (?:[A-Z][a-z]+ )?(?:artifact )?creature tokens?(?![^.]*for each)/g,
    (m) => ({ k: "token", n: num(m[1]), power: Number(m[3]), toughness: Number(m[4]), type: m[5], tapped: !!m[2] }));
  take(/you may put a land card from your hand onto the battlefield/gi, () => ({ k: "landFromHand" }));
  take(/return all land cards from your graveyard to the battlefield( tapped)?/gi, (m) => ({ k: "landsFromGraveyard", tapped: !!m[1] }));
  take(/return a land you control to its owner's hand/gi, () => ({ k: "bounceLand" }));
  take(/\bmill (a|one|two|three|four|\d+) cards?/gi, (m) => ({ k: "mill", n: num(m[1]) }));
  out.push(...found.sort((a, b) => a.at - b.at).map((f) => f.e));
  return { effects: out, rest };
}

/** "{T}: Add {C}{C}." -> the ability; null when the line isn't a mana ability. */
function manaLine(line: string): ManaAbility | null {
  const m = /^((?:\{[^}]+\}(?:, )?)*)\{T\}(?:, Pay \d+ life)?: Add ([^.]+)\./.exec(line.trim());
  if (!m) return null;
  const cost = parseCost(m[1]);
  return { cost: cost.generic, ...(cost.pips.length ? { costPips: cost.pips } : {}), out: addSlots(m[2]) };
}

function addSlots(add: string): Color[][] {
  if (/two mana of any one color/.test(add)) return [ANY, ANY];
  if (/one mana of any (color|type)/.test(add)) return [ANY];
  // "{U}{U}, {U}{R}, or {R}{R}": choices of the same size -> that many mana, each any of their colours.
  const choices = add.split(/,? or |, /).map((c) => [...c.matchAll(/\{([WUBRGC])\}/g)].map((x) => x[1] as Color)).filter((c) => c.length);
  if (choices.length > 1) {
    const colors = [...new Set(choices.flat())];
    return Array.from({ length: Math.max(...choices.map((c) => c.length)) }, () => colors);
  }
  return (choices[0] ?? []).map((s) => [s]);
}

const needsInput = (a: ManaAbility) => a.cost > 0 || !!a.costPips?.length;

/** Collapse several mana abilities into one: free single-mana abilities merge into "one of these colours";
 *  an ability that needs mana put in (a filter) becomes the alternative. */
function mergeMana(abilities: ManaAbility[]): ManaAbility | null {
  if (!abilities.length) return null;
  const free = abilities.filter((a) => !needsInput(a));
  const paid = abilities.filter(needsInput);
  const bestPaid = paid.reduce<ManaAbility | null>((best, a) => (!best || a.out.length - a.cost > best.out.length - best.cost ? a : best), null);
  if (!free.length) return bestPaid;
  const big = free.find((a) => a.out.length > 1);
  const base: ManaAbility = big ?? { cost: 0, out: [[...new Set(free.flatMap((a) => a.out.flat()))]] };
  // A filter that only turns one mana into one other (Prismatic Lens) just widens the colours.
  if (bestPaid && bestPaid.out.length <= 1) return { ...base, out: base.out.length === 1 ? [[...new Set([...base.out[0], ...bestPaid.out.flat()])]] : base.out };
  return bestPaid ? { ...base, alt: bestPaid } : base;
}

function landModel(card: Card, text: string, typeLine: string, produced: Color[]): LandModel {
  const types = BASIC_TYPES.filter((t) => new RegExp(`\\b${t}\\b`).test(typeLine.split("—")[1] ?? ""));
  const lines = text.split("\n");
  const abilities = lines.map(manaLine).filter((a): a is ManaAbility => !!a);
  // Basic land types give mana abilities even when the text is only reminder text.
  for (const t of types) if (!abilities.some((a) => a.out.flat().includes(TYPE_COLOR[t]))) abilities.push({ cost: 0, out: [[TYPE_COLOR[t]]] });
  let ability = mergeMana(abilities);
  if (ability && /any color|any type/.test(text) && ability.out.length === 1) ability = { ...ability, out: [ANY] };
  const model: LandModel = {
    ability,
    colors: [...new Set([...(ability ? [ability, ...(ability.alt ? [ability.alt] : [])].flatMap((a) => a.out.flat()) : []), ...produced])],
    tapped: { k: "no" },
    types: [...types],
    basic: /\bBasic\b/.test(typeLine),
  };
  // Restricted mana.
  if (/Spend this mana only to cast a creature spell\./.test(text)) {
    if (/\{T\}: Add \{C\}/.test(text)) model.ability = { cost: 0, out: [["C"]], creatureOnly: [ANY] };
    else model.ability = { cost: 0, out: [ANY], onlyCreature: true };
  }
  if (/Spend this mana only to cast a creature spell of the chosen type/.test(text)) model.ability = { cost: 0, out: [["C"]], creatureOnly: [ANY] };
  // Pathways: two faces, each a land of its own colour.
  if (/^Land \/\/ Land$/.test(card.type_line ?? "")) {
    const faces = (card.oracle_text ?? "").split("\n//\n").map((f) => addSlots(/Add ([^.]+)\./.exec(f)?.[1] ?? "").flat());
    model.choose = faces;
    model.ability = { cost: 0, out: [[...new Set(faces.flat())]] };
  }
  if (/^~ enters tapped\.$/m.test(text) || /enters tapped\.$/m.test(text) && !/unless|If you don't/.test(text)) model.tapped = { k: "yes" };
  let m: RegExpExecArray | null;
  if ((m = /enters tapped unless you control (?:a |an )?([A-Z][a-z]+)(?: or (?:a |an )?([A-Z][a-z]+))?/.exec(text)))
    model.tapped = { k: "unlessType", types: [m[1], m[2]].filter(Boolean) as string[] };
  if ((m = /enters tapped unless you control (two|three) or more other lands/.exec(text))) model.tapped = { k: "unlessLands", n: num(m[1]) };
  if ((m = /enters tapped unless you control (two|three) or fewer other lands/.exec(text))) model.tapped = { k: "unlessFewLands", n: num(m[1]) };
  if ((m = /you may pay (\d) life\. If you don't, it enters tapped/.exec(text))) model.tapped = { k: "payLife", life: Number(m[1]) };
  if (/enters tapped unless you have two or more opponents/.test(text)) model.tapped = { k: "no" };
  // Fetches: sacrifice it (on entering, or as an ability) to find a land.
  const fetch = /(?:When ~ enters, sacrifice it\. When you do, |^((?:\{[^}]+\})*)(?:, )?\{T\}, (?:Pay (\d) life, )?Sacrifice ~: )([Ss]earch your library[^\n]*)/m.exec(text);
  if (fetch) {
    const e = search(fetch[3]);
    if (e?.k === "fetch")
      model.fetch = { filter: e.filter, tapped: e.tapped, cost: parseCost(fetch[1] ?? ""), onEnter: fetch[0].startsWith("When"), n: e.n, life: Number(fetch[2] ?? 0) };
  }
  if (/When ~ enters, return a land you control to its owner's hand/.test(text)) model.bounce = true;
  return model;
}

const FRONT = (s: string | undefined) => (s ?? "").split(" // ")[0];

/** Read a card. `deckTypes` is the deck's most common creature type (for "choose a creature type"). */
export function model(card: Card, opts: { chosenType?: string } = {}): Model {
  const typeLine = FRONT(card.type_line);
  const [supers, subs = ""] = typeLine.split(" — ");
  const types = ["Land", "Creature", "Artifact", "Enchantment", "Planeswalker", "Instant", "Sorcery", "Battle"].filter((t) => supers.includes(t));
  const faces = (card.oracle_text ?? "").split("\n//\n");
  const text = cleanText(card, faces[0]);
  const produced = (card.produced_mana ?? []) as Color[];
  const kw = card.keywords ?? [];
  const m: Model = {
    name: card.name,
    cost: parseCost(card.mana_cost?.split(" // ")[0]),
    mv: card.cmc ?? 0,
    types,
    subtypes: subs.split(" ").filter(Boolean),
    ...(/^Changeling\b/m.test(card.oracle_text ?? "") ? { allTypes: true } : {}),
    colors: (card.colors ?? []) as Color[],
    power: Number(/\d+/.exec(card.power ?? "")?.[0] ?? 0),
    toughness: Number(/\d+/.exec(card.toughness ?? "")?.[0] ?? 0),
    land: null,
    backLand: null,
    mana: null,
    etb: [], spell: [], landfall: [], attack: [], attackYou: [], combatDamage: [], damageYou: [], creatureEnters: [], magecraft: [], upkeep: [], endStep: [],
    activated: [],
    extraLands: 0,
    landsFromGraveyard: false,
    landsFromTop: false,
    landsUntapped: false,
    reducers: [],
    noPermanents: false,
    extraTreasure: false,
    bigTreasure: false,
    cascade: kw.includes("Cascade"),
    haste: kw.includes("Haste"),
    canAttack: !kw.includes("Defender"),
    hold: null,
    ignored: [],
    role: "other",
    kw: combatKeywords(kw),
  };
  if (types.includes("Land")) {
    m.land = landModel(card, text, typeLine, produced);
    m.role = "land";
    if (m.land.fetch && !m.land.fetch.onEnter) { /* fetch handled as a land action */ }
    const other = text.split("\n").filter((l) => !manaLine(l) && !/enters tapped|Sacrifice ~: Search|sacrifice it\. When you do|you may pay \d life|Spend this mana|^\(|return a land you control/.test(l) && l.trim());
    m.ignored.push(...other);
    return finish(m);
  }
  if (faces.length > 1 && /Land/.test((card.type_line ?? "").split(" // ")[1] ?? "")) {
    const back = cleanText(card, faces[1]);
    m.backLand = landModel(card, back, (card.type_line ?? "").split(" // ")[1], produced);
  }
  if (m.mv === 0 && card.cmc == null) m.mv = m.cost.generic + m.cost.pips.length;

  // A Class: only level 1 is in play at first; level 2's land drop is an ability to buy.
  const levelAt = text.search(/^(?:\{[^}]+\})+: Level 2$/m);
  const body = levelAt >= 0 ? text.slice(0, levelAt) : text;
  if (levelAt >= 0) {
    const lv = /^((?:\{[^}]+\})+): Level 2\n([^\n]+)/.exec(text.slice(levelAt));
    if (lv && /additional land/.test(lv[2])) m.activated.push({ label: `Level 2: ${lv[2]}`, cost: parseCost(lv[1]), tap: false, sacSelf: false, effects: [], level: 2 });
    else if (lv) m.ignored.push(`Level 2+: ${lv[2]}`);
  }
  // Split the text into abilities and read each.
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let r: RegExpExecArray | null;
    const mana = manaLine(line);
    if (mana && !types.includes("Instant") && !types.includes("Sorcery")) {
      m.mana = mergeMana([...(m.mana ? [m.mana] : []), mana]);
      if (/When you next cast a spell this turn, exile cards from the top of your library until you exile an instant or sorcery card with lesser mana value/.test(line)) m.manaCascade = true;
      continue;
    }
    if (/^You may play (an|two) additional lands? on each of your turns\.$/.test(line)) { m.extraLands = num(/play (an|two)/.exec(line)![1]); continue; }
    if (/^You may play lands from your graveyard\.$/.test(line)) { m.landsFromGraveyard = true; continue; }
    if (/^You may play lands and cast [^.]+ from your graveyard\.$/.test(line)) { m.landsFromGraveyard = true; m.ignored.push(line); continue; }
    if (/^You may play lands from the top of your library\.$/.test(line)) { m.landsFromTop = true; continue; }
    if (/^Play with the top card of your library revealed\.$/.test(line)) continue;
    if (/^Lands you control enter untapped\.$/.test(line)) { m.landsUntapped = true; continue; }
    if (/^You can't cast permanent spells\.$/.test(line)) { m.noPermanents = true; continue; }
    if (/^If you would create one or more Treasure tokens, instead create those tokens plus an additional Treasure token\.$/.test(line)) { m.extraTreasure = true; continue; }
    if (/^Treasures you control have "\{T\}, Sacrifice (?:~|this artifact): Add two mana of any one color\."$/.test(line)) { m.bigTreasure = true; continue; }
    if ((r = /^([A-Z][a-z]+) spells you cast have cascade\.$/.exec(line))) { m.grantsCascade = r[1]; continue; }
    if ((r = /^Affinity for ([A-Za-z]+?)s?$/.exec(line))) { m.affinity = r[1].replace(/^artifact$/i, "artifact"); continue; }
    if ((r = /^(White|Blue|Black|Red|Green) creature spells you cast cost \{(\d)\} less to cast\.$/.exec(line))) {
      m.reducers.push({ amount: Number(r[2]), creature: true, color: ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as const)[r[1] as "White"] });
      continue;
    }
    if ((r = /^Creature spells of the chosen type cost \{(\d)\} less to cast\.$/.exec(line))) {
      m.reducers.push({ amount: Number(r[1]), creature: true, subtype: opts.chosenType ?? "chosen" });
      continue;
    }
    if (/^Spells of the chosen type you cast cost \{W\}\{U\}\{B\}\{R\}\{G\} less to cast\./.test(line)) {
      m.reducers.push({ amount: 0, colored: true, subtype: opts.chosenType ?? "chosen" });
      continue;
    }
    if (/^As ~ enters, choose a creature type\.$/.test(line)) continue;
    if (/can't attack|can't attack or block unless/.test(line) && !/can't attack a player it has already attacked/.test(line)) m.canAttack = false;
    if ((r = /^Landfall — Whenever a land you control enters, (.+)$/.exec(line))) { read(m, r[1], m.landfall, line); continue; }
    if ((r = /^When ~ enters, (.+)$/.exec(line))) { read(m, r[1], m.etb, line); continue; }
    if ((r = /^Whenever ~ attacks(?: or [^,]+)?, (.+)$/.exec(line))) { read(m, r[1], m.attack, line); continue; }
    if ((r = /^Whenever (?:you attack(?: a player)?|enchanted player is attacked), (.+)$/.exec(line))) { read(m, r[1], m.attackYou, line); continue; }
    if ((r = /^Whenever ~ deals combat damage to a player(?: or [a-z]+)?, (.+)$/.exec(line))) { read(m, r[1], m.combatDamage, line); continue; }
    if ((r = /^Whenever one or more creatures you control deal combat damage to a player, (.+)$/.exec(line))) { read(m, r[1], m.damageYou, line); continue; }
    if ((r = /^(?:Alliance — )?Whenever another creature you control enters, (.+)$/.exec(line))) {
      if (/first or second time/.test(r[1])) m.creatureEntersLimit = 2;
      read(m, r[1].replace(/ if this is the first or second time[^.]*\./, "."), m.creatureEnters, line);
      continue;
    }
    if ((r = /^Magecraft — Whenever you cast or copy an instant or sorcery spell, (.+)$/.exec(line))) { read(m, r[1], m.magecraft, line); continue; }
    if ((r = /^At the beginning of your upkeep, (.+)$/.exec(line))) { read(m, r[1], m.upkeep, line); continue; }
    if ((r = /^At the beginning of your end step, (.+)$/.exec(line))) { read(m, r[1].replace(/each player creates/, "create"), m.endStep, line); continue; }
    // Activated abilities worth using with spare mana: "{1}{G}, Sacrifice ~: Search ...", "{3}: Search ...", Class levels.
    if ((r = /^((?:\{[^}]+\})*)(?:, )?(\{T\}, )?(Sacrifice ~|Sacrifice a creature)?: (.+)$/.exec(line)) && /^(Search your library|Draw a card)/.test(r[4])) {
      const e = effects(r[4]);
      if (e.effects.length) {
        m.activated.push({ label: line, cost: parseCost(r[1]), tap: !!r[2], sacSelf: r[3] === "Sacrifice ~", sacCreature: r[3] === "Sacrifice a creature", effects: e.effects });
        continue;
      }
    }
    if (types.includes("Instant") || types.includes("Sorcery")) { read(m, line, m.spell, line); continue; }
    if (isKeywords(line, kw)) continue;
    m.ignored.push(line);
  }
  holdReason(m, text);
  return finish(m);
}

/** "Flying, trample" or "Ward—Pay 3 life.": keywords the card already lists. */
function isKeywords(line: string, kw: string[]): boolean {
  if (/^Choose a Background$/.test(line)) return true;
  const known = kw.map((k) => k.toLowerCase());
  const words = line.replace(/[—.].*$/, "").split(/,\s*/).map((w) => w.trim().toLowerCase());
  return words.every((w) => known.some((k) => w === k || w.startsWith(k + " ")));
}

function read(m: Model, text: string, into: Effect[], line: string) {
  const r = effects(text);
  into.push(...r.effects);
  const left = r.rest.replace(/[\s.,;]|you may|then shuffle|\bthen\b|reveal (it|that card|those cards)|put (it|that card) into your hand|and you gain \d life/gi, "");
  if (left.length > 3) m.ignored.push(line);
}

/** Cards that do nothing useful against an empty table. */
function holdReason(m: Model, text: string) {
  const first = text.split("\n").find((l) => l.trim()) ?? "";
  if (/\bCounter target\b/.test(text)) m.hold = "counterspell: nothing to counter";
  else if (/^(Destroy|Exile) all|deals \d+ damage to each creature|each creature\b.*(-\d|destroy)/m.test(text) && !m.types.includes("Land")) m.hold = "board wipe: only hits our own creatures";
  else if (/^Prevent all combat damage/.test(first) || /Prevent all combat damage that would be dealt this turn/.test(text)) m.hold = "fog: nobody is attacking";
  else if (/\b(Destroy|Exile) target\b|Gain control of target|gain control of a creature|target opponent's library|Return target [^.]*(opponent|you don't control)|deals? \d+ damage to (any target|target creature)|Goad target|is goaded/.test(first))
    m.hold = "needs an opponent's permanent to target";
  else if ((m.types.includes("Instant")) && !m.spell.length) m.hold = "reactive instant";
  if (m.hold) m.ignored = [];
}

function finish(m: Model): Model {
  if (m.role !== "land") {
    const ramp = !!m.mana || m.extraLands > 0 || m.landsUntapped ||
      [...m.etb, ...m.spell, ...m.landfall, ...m.attack, ...m.attackYou, ...m.combatDamage, ...m.damageYou].some((e) => (e.k === "fetch" && e.dest !== "hand") || e.k === "treasure" || e.k === "lander" || e.k === "gold" || e.k === "mana") ||
      m.activated.some((a) => a.effects.some((e) => e.k === "fetch" && e.dest !== "hand") || a.level) || m.reducers.length > 0;
    const draw = [...m.etb, ...m.spell].some((e) => e.k === "draw" || e.k === "fetch" || e.k === "tutor");
    m.role = ramp ? "ramp" : draw ? "draw" : "other";
  }
  return m;
}
