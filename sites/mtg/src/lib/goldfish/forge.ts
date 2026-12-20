// Card models read from Forge's rules scripts (https://github.com/Card-Forge/forge, GPL-3.0;
// cached by MTG/DeckSite/tools/forge_scripts.py). A script spells out each ability's cost, what it does and
// when it triggers, so this is exact where the oracle-text reader had to guess. Whatever isn't recognised is
// listed in `ignored`, and anything the script doesn't cover falls back to the oracle-text model.
import { ANY, costValue, type Color, type Cost, type ManaAbility } from "./mana.ts";
import { playsKeyword, readsAmount, uncheckedConditions, unreadTerms } from "./filters.ts";
import { BASIC_TYPES, combatKeywords, interactive, type Activated, type Amount, type CardFilter, type Effect, type EntersTapped, type GenStatic, type GenTrigger, type LandFilter, type LandModel, type Model, type Opp, type Pump, type Reducer, type TableTrigger, type TargetSpec, type Way } from "./tagger.ts";

type Params = Record<string, string>;

interface Face {
  name: string;
  manaCost: string;
  types: string[];
  keywords: string[];
  abilities: Params[];
  triggers: Params[];
  statics: Params[];
  replacements: Params[];
  svars: Record<string, string>;
  loyalty?: string;
  pt?: string;
}

const COLORS: Color[] = ["W", "U", "B", "R", "G"];
const TYPE_COLOR: Record<string, Color> = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };

/** "AB$ Mana | Cost$ T | Produced$ C" -> { $kind: "AB", $api: "Mana", Cost: "T", Produced: "C" } */
export function params(text: string): Params {
  const out: Params = {};
  for (const part of text.split(" | ")) {
    const i = part.indexOf("$");
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === "AB" || key === "SP" || key === "DB" || key === "ST") {
      out.$kind = key;
      out.$api = value;
    } else out[key] = value;
  }
  return out;
}

export function parseScript(text: string): { faces: Face[]; mode: string | null } {
  const faces: Face[] = [];
  let mode: string | null = null;
  for (const block of text.split(/^ALTERNATE\s*$/m)) {
    const f: Face = { name: "", manaCost: "", types: [], keywords: [], abilities: [], triggers: [], statics: [], replacements: [], svars: {} };
    for (const raw of block.split("\n")) {
      const line = raw.trim();
      const i = line.indexOf(":");
      if (i < 0) continue;
      const key = line.slice(0, i);
      const value = line.slice(i + 1);
      switch (key) {
        case "Name": f.name = value; break;
        case "Loyalty": f.loyalty = value; break;
        case "PT": f.pt = value; break;
        case "ManaCost": f.manaCost = value; break;
        case "Types": f.types = value.split(" "); break;
        case "K": f.keywords.push(value); break;
        case "A": f.abilities.push(params(value)); break;
        case "T": f.triggers.push(params(value)); break;
        case "S": f.statics.push(params(value)); break;
        case "R": f.replacements.push(params(value)); break;
        case "SVar": {
          const j = value.indexOf(":");
          f.svars[value.slice(0, j)] = value.slice(j + 1);
          break;
        }
        case "AlternateMode": mode = value; break;
      }
    }
    if (f.name) faces.push(f);
  }
  return { faces, mode };
}

/** A Forge cost ("2 G T Sac<1/CARDNAME> PayLife<1>") split into mana and the rest. */
export function forgeCost(text: string | undefined): { mana: Cost; tap: boolean; sacSelf: boolean; sacLand: boolean; sacCreature: boolean; sacTreasure: boolean; discard: number; life: number; other: boolean } {
  const mana: Cost = { generic: 0, pips: [], x: 0 };
  // other: a cost the simulator can't pay (sacrifice three Treasures, exert, tap untapped creatures...).
  const out = { mana, tap: false, sacSelf: false, sacLand: false, sacCreature: false, sacTreasure: false, discard: 0, life: 0, other: false };
  for (const tok of (text ?? "").split(" ").filter(Boolean)) {
    if (tok === "T") out.tap = true;
    else if (/^\d+$/.test(tok)) mana.generic += Number(tok);
    else if (tok === "X") mana.x++;
    else if (/^Sac<1\/(CARDNAME|NICKNAME)/.test(tok)) out.sacSelf = true;
    else if (/^Sac<1\/Land/.test(tok)) out.sacLand = true;
    else if (/^Sac<1\/Creature/.test(tok)) out.sacCreature = true;
    else if (/^Sac<1\/Treasure>$/.test(tok)) out.sacTreasure = true;
    else if (/^Discard<(\d+)/.test(tok)) out.discard += Number(/^Discard<(\d+)/.exec(tok)![1]);
    else if (/^PayLife<(\d+)>/.test(tok)) out.life += Number(/^PayLife<(\d+)>/.exec(tok)![1]);
    else if (/^[WUBRGC]+$/.test(tok) || /^[WUBRG]P$/.test(tok) || /^2[WUBRG]$/.test(tok)) {
      // "G" one pip, "BG" one hybrid pip, "GP" Phyrexian, "2W" two-or-white.
      const colors = tok.replace(/^2/, "").replace(/P$/, "").split("") as Color[];
      mana.pips.push(colors);
    } else if (!/^(Untap|Q|AddCounter<|SubCounter<)/.test(tok)) out.other = true;
  }
  return out;
}

const manaCostOf = (text: string): Cost => forgeCost(text === "no cost" ? "" : text).mana;

/** "Land.Basic", "Swamp,Forest", "Forest.Basic,Plains.Basic" -> a land filter (null if it isn't about lands). */
function landFilter(changeType: string): LandFilter | null {
  const parts = changeType.split(",");
  const types: string[] = [];
  let basic = false;
  let land = false;
  for (const p of parts) {
    let [base, ...props] = p.split(/[.+]/);
    // "Card.Forest" (Wood Elves): a card with that land type.
    if (base === "Card" && props.some((x) => (BASIC_TYPES as readonly string[]).includes(x))) { base = props.find((x) => (BASIC_TYPES as readonly string[]).includes(x))!; props = props.filter((x) => x !== base); }
    if ((BASIC_TYPES as readonly string[]).includes(base)) { types.push(base); land = true; }
    else if (base === "Land") land = true;
    else return null;
    if (props.includes("Basic")) basic = true;
  }
  return land ? { basic, types } : null;
}

function cardFilter(changeType: string): CardFilter {
  const f: CardFilter = { types: [] };
  for (const p of changeType.split(",")) {
    const [base, ...props] = p.split(/[.+]/);
    if (["Creature", "Artifact", "Enchantment", "Instant", "Sorcery", "Planeswalker"].includes(base)) f.types.push(base);
    else if (base !== "Card" && base !== "Permanent") f.subtype = base;
    for (const pr of props) {
      const c = ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, Color>)[pr];
      if (c) f.color = c;
      const mv = /^cmcLE(X|\d+)$/.exec(pr);
      if (mv) f.maxMv = mv[1] === "X" ? "X" : Number(mv[1]);
    }
  }
  return f;
}

/** A number, or an SVar that resolves to one or to a count the engine works out. */
/** The amounts in these effects, and the filters of steps run as written, that the rules can't work out. */
function unreadIn(effects: Effect[], face: Face): string[] {
  let chose = false;
  return effects.flatMap((e) => {
    if (e.k === "forge") {
      if (e.api === "Pump" && e.p.Defined === "You") return ["what it gives you"];
      if (/^(Targeted|ParentTarget)/.test(e.p.Defined ?? "") && !e.p.ValidTgts && !chose) {
        return e.p.RemoveCreatureTypes && e.p.Power == null ? [] : ["its target"]; // losing its creature types changes nothing here
      }
      chose ||= !!e.p.ValidTgts;
    }
    if (e.k === "modes") return e.modes.flatMap((m) => unreadIn(m, face));
    if (e.k === "forge") {
      const all = /^Valid (.+)$/.exec(e.p.Defined ?? "")?.[1];
      return [...unreadTerms(e.p.ValidTgts), ...unreadTerms(all), ...unreadTerms(e.p.ValidCards)];
    }
    if (e.k === "token" && typeof e.pt === "string" && !readsAmount(e.pt)) return [e.pt];
    if (!("n" in e) || typeof e.n !== "string") return [];
    if (e.n.startsWith("Count$")) return readsAmount(e.n.replace(/^Count\$(?=PlayerCount)/, "")) ? [] : [e.n];
    // "X" chosen as it's cast is the engine's to choose; another unread amount counts as 1.
    return e.n.startsWith("?") && !/xPaid|ChosenNumber/.test(face.svars[e.n.slice(1)] ?? "xPaid") ? [e.n] : [];
  });
}
/** Filter terms in a trigger or static ability the rules don't read. */
function unreadParams(p: Params): string[] {
  return ["ValidCard", "ValidCards", "ValidSource", "ValidTarget", "ValidPlayer", "ValidActivatingPlayer", "ValidAttackers", "ValidAttacker", "ValidBlocker",
    "ValidCreature", "AttackingPlayer", "AttackedTarget", "Attacked", "IsPresent"].flatMap((k) => unreadTerms(p[k])).concat(unreadTerms(p.Affected, true));
}

function amount(v: string | undefined, face: Face, fallback = 1): Amount {
  if (v == null || v === "") return fallback;
  if (/^\d+$/.test(v)) return Number(v);
  const sv = face.svars[v];
  if (sv && /^Count\$(Valid|ValidHand|ValidGraveyard) /.test(sv)) return sv;
  if (sv && /^Count\$Kicked\.\d+\.\d+$/.test(sv)) return sv as Amount;
  if (sv && /^TriggerCount\$DamageAmount/.test(sv)) return "power";
  if (sv && /LifeTotal\/HalfUp/.test(sv)) return "halfLife";
  if (sv && /^Number\$(\d+)/.test(sv)) return Number(/^Number\$(\d+)/.exec(sv)![1]);
  if (sv && /^PlayerCount(Opponents\$Amount|PropertyYou\$OpponentsAttackedThisTurn)$/.test(sv)) return `Count$${sv}` as Amount;
  if (sv && /^Count\$ThisTurnEntered_/.test(sv) && readsAmount(sv)) return sv; // what left the battlefield this turn (Vren)
  return `?${v}`;
}

/** Token scripts with abilities their names don't tell: the lines of Forge's token script that matter. */
const TOKEN_LINES: Record<string, string[]> = {
  // Vren, the Relentless's Rats.
  b_1_1_rat_relentless: ["S:Mode$ Continuous | Affected$ Card.Self | AddPower$ X | AddToughness$ X | Description$ This token gets +1/+1 for each other Rat you control.", "SVar:X:Count$Valid Rat.YouCtrl+Other"],
};

/** "c_a_treasure_sac", "g_1_1_insect", "w_1_1_tribble_noblock" -> what the engine makes, with the static abilities
 *  of the tokens listed in TOKEN_LINES. */
function token(script: string, n: Amount, tapped: boolean): Effect | null {
  const t = tokenOf(script, n, tapped);
  const lines = TOKEN_LINES[script];
  if (t?.k === "token" && lines) t.statics = genericStatics(parseScript([`Name:${t.type}`, `Types:Creature ${t.type}`, ...lines].join("\n")).faces[0]);
  return t;
}
function tokenOf(script: string, n: Amount, tapped: boolean): Effect | null {
  if (script === "lightning_rager") return { k: "token", n, power: 5, toughness: 1, type: "Elemental", name: "Lightning Rager", kw: ["Trample", "Haste"], sacEnd: true, tapped };
  if (script === "cordyceps_infected") return { k: "token", n, power: 1, toughness: 1, type: "Fungus", name: "Cordyceps Infected", tapped };
  if (/treasure/.test(script)) return { k: "treasure", n, tapped };
  if (/gold/.test(script)) return { k: "gold", n };
  if (/lander/.test(script)) return { k: "lander", n: typeof n === "number" ? n : 1 };
  if (/heartwood/.test(script)) return { k: "rock", n, name: "Heartwood", out: [["R", "G"]] }; // Soul Tether's artifact: {T}: add R or G
  const m = /^[wubrgc]+_(\d+)_(\d+)_(?:[a-z]+_)*?([a-z]+)(?:_|$)/.exec(script);
  if (m) {
    // The creature type is the first word after the P/T that isn't a keyword or ability tag.
    const words = script.split("_").slice(3).filter((w) => !["flying", "deathtouch", "haste", "noblock", "vigilance", "trample", "lifelink", "reach", "menace", "sac", "a", "e"].includes(w));
    const type = (words[0] ?? "creature").replace(/^./, (c) => c.toUpperCase());
    const kw = combatKeywords(script.split("_").slice(3).map((w) => w.replace(/^./, (c) => c.toUpperCase())));
    return { k: "token", n, power: Number(m[1]), toughness: Number(m[2]), type, tapped, ...(kw.length ? { kw } : {}), ...(/_all_attack$/.test(script) ? { allAttack: true } : {}), ...(script.split("_").includes("noblock") ? { cantBlock: true } : {}), ...(script.split("_").includes("changeling") ? { allTypes: true } : {}) };
  }
  return null;
}

interface Read { effects: Effect[]; ignored: string[]; hold: string | null }

/** Follow an ability and its SubAbility chain, turning each step into effects. */
function chain(start: Params, face: Face, seen = new Set<string>()): Read {
  const out: Read = { effects: [], ignored: [], hold: null };
  let p: Params | null = start;
  let guard = 0;
  while (p && guard++ < 20) {
    const r = step(p, face, seen);
    out.effects.push(...r.effects);
    out.ignored.push(...r.ignored);
    out.hold ??= r.hold;
    const next: string | undefined = p.SubAbility;
    if (!next || seen.has(next) || !face.svars[next]) break;
    seen.add(next);
    p = params(face.svars[next]);
  }
  return out;
}

/** Which of an opponent's mana pieces a target spec could be: "Permanent" either, "Artifact" a rock, "Creature" a dork. */
function oppKinds(valid: string): Opp[] {
  valid = valid.replace(/non(Artifact|Creature)/g, "");
  if (!valid || /YouCtrl|YouOwn/.test(valid)) return [];
  const out: Opp[] = [];
  if (/Permanent|Artifact/.test(valid)) out.push("rock");
  if (/Permanent|Creature/.test(valid)) out.push("dork");
  return out;
}

const HARMLESS = new Set(["Cleanup", "GainLife", "LoseLife", "ChooseType", "ChooseEvenOdd", "ChooseColor", "StoreSVar", "Reveal", "RearrangeTopOfLibrary", "Scry", "Shuffle"]);

/** "Any", "Creature.nonBlack", "Artifact,Creature", "Player,Planeswalker", "Permanent.nonLand+Other" -> what a removal spell can hit. */
export function targetSpec(valid: string): TargetSpec {
  const t: TargetSpec = { types: [], not: [] };
  for (const alt of valid.split(",")) {
    const [base, ...props] = alt.split(/[.+]/);
    if (base === "Any") { t.types.push("Creature", "Planeswalker"); t.players = true; continue; }
    if (base === "Player" || base === "Opponent") { t.players = true; continue; }
    t.types.push(base === "Card" ? "Permanent" : base);
    for (const pr of props) {
      if (pr === "OppCtrl") t.opp = true;
      const n = /^non(\w+)$/.exec(pr);
      if (n) t.not!.push(n[1]);
    }
  }
  if (!t.types.length) t.permanents = false;
  if (!t.not!.length) delete t.not;
  return t;
}

/** A step's follow-up, without walking into it: Beast Within's token for the target's controller, Swords' life. */
function peek(p: Params, face: Face): Params {
  return p.SubAbility && face.svars[p.SubAbility] ? params(face.svars[p.SubAbility]) : {};
}

function step(p: Params, face: Face, seen: Set<string>): Read {
  const out: Read = { effects: [], ignored: [], hold: null };
  const api = p.$api;
  const desc = (p.SpellDescription ?? p.StackDescription ?? api ?? "").replace(/CARDNAME|NICKNAME/g, "~");
  const targetsOthers = p.ValidTgts && !/^(You|Player\.You|Creature\.YouCtrl|Land\.YouCtrl|Card\.YouOwn)/.test(p.ValidTgts);
  // Life loss and damage for every opponent, or for the player being attacked (only matters at a table).
  if (api === "LoseLife" && /Opponent/.test(p.Defined ?? "")) { out.effects.push({ k: "drain", n: amount(p.LifeAmount, face) }); return out; }
  if (api === "LoseLife" && /TriggeredDefend|TriggeredTarget/.test(p.Defined ?? "")) { out.effects.push({ k: "faceDamage", n: amount(p.LifeAmount, face), who: "defender" }); return out; }
  if (api === "LoseLife" && /^(Player|Opponent)/.test(p.ValidTgts ?? "")) { out.effects.push({ k: "drain", n: amount(p.LifeAmount, face), target: true }); return out; }
  // Counters: +1/+1 or loyalty on itself, or +1/+1 on each of our creatures. (Conditional ones, like Grist's, aren't.)
  if (api === "PutCounter" && /^(Self|Card\.Self)$/.test(p.Defined ?? "") && /^(P1P1|LOYALTY)$/.test(p.CounterType ?? "")) {
    if (!Object.keys(p).some((k) => /^Condition/.test(k))) out.effects.push({ k: "counters", n: amount(p.CounterNum, face), who: "self", ...(p.CounterType === "LOYALTY" ? { loyalty: true } : {}) });
    return out;
  }
  if (api === "PutCounter" && /^(Self|Card\.Self)$/.test(p.Defined ?? "") && p.CounterType && !Object.keys(p).some((k) => /^Condition/.test(k))) {
    out.effects.push({ k: "counters", n: amount(p.CounterNum, face), who: "self", type: p.CounterType });
    return out;
  }
  if (api === "PutCounter" && p.CounterType === "P1P1" && p.ValidTgts === "Creature.YouCtrl" && !Object.keys(p).some((k) => /^Condition/.test(k))) {
    out.effects.push({ k: "counters", n: amount(p.CounterNum, face), who: "best" });
    return out;
  }
  // "Choose two target creatures controlled by the same player. Exile one of those creatures and put two +1/+1
  // counters on the other." (Cannibalize)
  if (api === "TargetOnly" && p.ValidTgts === "Creature" && p.TargetMin === "2" && p.TargetMax === "2" && p.TargetsWithSameController === "True" && p.SubAbility) {
    const choose = params(face.svars[p.SubAbility] ?? "");
    const ex = params(face.svars[choose.SubAbility ?? ""] ?? "");
    const put = params(face.svars[ex.SubAbility ?? ""] ?? "");
    if (choose.$api === "ChooseCard" && ex.$api === "ChangeZone" && ex.Destination === "Exile" && put.$api === "PutCounter" && put.CounterType === "P1P1" && !put.SubAbility) {
      for (const s of [p.SubAbility, choose.SubAbility, ex.SubAbility]) if (s) seen.add(s);
      out.hold = "needs an opponent's permanent to target";
      out.effects.push({ k: "removal", how: "exile", target: targetSpec("Creature.OppCtrl"), pair: Number(put.CounterNum ?? 1) || 1 });
      return out;
    }
  }
  // "Each other player sacrifices a creature" (Grave Pact, Dictate of Erebos).
  if (api === "Sacrifice" && /^Player\.(Other|Opponent)$/.test(p.Defined ?? "") && p.SacValid === "Creature" && !p.Amount) { out.effects.push({ k: "edict" }); return out; }
  // "Target opponent exiles a creature they control [with the greatest mana value]" (End of the Hunt), "...and their
  // graveyard" (Strategic Betrayal): they choose which.
  if (api === "ChooseCard" && p.ValidTgts === "Opponent" && /^Creature\.TargetedPlayerCtrl(\+cmcEQX)?(,Planeswalker\.TargetedPlayerCtrl(\+cmcEQX)?)?$/.test(p.Choices ?? "") && p.SubAbility) {
    const sub = params(face.svars[p.SubAbility] ?? "");
    const greatest = /cmcEQX/.test(p.Choices!) && /GreatestCardManaCost/.test(face.svars.X ?? "");
    const one = sub.$api === "ChangeZone" && sub.Defined === "ChosenCard" && sub.Destination === "Exile" && !sub.SubAbility;
    const andYard = sub.$api === "ChangeZoneAll" && sub.Destination === "Exile" && /^Card\.ChosenCard,Card\.TargetedPlayerOwn\+inZoneGraveyard$/.test(sub.ChangeType ?? "") && !sub.SubAbility;
    if ((one || andYard) && (greatest || !/cmcEQX/.test(p.Choices!))) {
      seen.add(p.SubAbility);
      out.effects.push({ k: "edict", target: true, exile: true, ...(greatest ? { greatest } : {}), ...(andYard ? { graveyard: true } : {}) });
      return out;
    }
  }
  if (api === "DealDamage" && p.Defined === "TriggeredAttackerController") { out.effects.push({ k: "faceDamage", n: amount(p.NumDmg, face), who: "attacker" }); return out; }
  // "Until your next turn, target creature an opponent controls can't be blocked. Goad that creature." (Sly Instigator)
  if (api === "Effect" && p.ValidTgts && p.RememberObjects === "Targeted" && p.Duration === "UntilYourNextTurn" && p.SubAbility) {
    const st = (p.StaticAbilities ?? "").split(",").map((k) => params(face.svars[k] ?? ""));
    const sub = params(face.svars[p.SubAbility] ?? "");
    if (st.length === 1 && st[0].Mode === "CantBlockBy" && st[0].ValidAttacker === "Card.IsRemembered" && !st[0].ValidBlocker && sub.$api === "Goad" && sub.Defined === "Targeted" && !sub.SubAbility) {
      seen.add(p.SubAbility);
      out.hold = "needs an opponent's permanent to target";
      out.effects.push({ k: "forge", api: "Goad", p: { $api: "Goad", ValidTgts: p.ValidTgts, Unblockable: "True" }, svars: face.svars });
      return out;
    }
  }
  if (api === "Effect" && p.ValidTgts && /Self/.test(p.RememberObjects ?? "") && (p.StaticAbilities ?? "").split(",").some((k) => /Goad\$ True/.test(face.svars[k] ?? ""))) {
    out.effects.push({ k: "forge", api: "GoadWhile", p, svars: face.svars });
    return out;
  }
  if (api === "PumpAll" && /^\+?\d+$/.test(p.NumAtt ?? "") && !/^-/.test(p.NumDef ?? "")) {
    out.effects.push({ k: "forge", api: "PumpAll", p, svars: face.svars, ...(p.Cost && p.$kind === "AB" && !/(^| )T( |$)/.test(p.Cost) ? { cost: forgeCost(p.Cost).mana } : {}) });
    return out;
  }
  if (api === "PutCounterAll" && /^Creature\.YouCtrl/.test(p.ValidCards ?? "") && p.CounterType === "P1P1") { out.effects.push({ k: "counters", n: amount(p.CounterNum, face), who: "all" }); return out; }
  if (api === "Pump") {
    const att = p.NumAtt ?? "", def = p.NumDef ?? "";
    if (p.IsCurse && /^-\d+$/.test(def) && p.ValidTgts) { out.effects.push({ k: "removal", how: "damage", n: -Number(def), target: targetSpec(p.ValidTgts) }); return out; }
    if (att === "Double" && /YouCtrl/.test(p.ValidTgts ?? "")) { out.effects.push({ k: "pump", n: "double", who: "best" }); return out; }
    if (/^\+\d+$/.test(att) && !p.KW && (p.Defined === "Self" || !p.Defined && !p.ValidTgts)) { out.effects.push({ k: "pump", n: Number(att), who: "self", ...(/^\+\d+$/.test(def) ? { toughness: Number(def) } : {}) }); return out; }
    out.effects.push({ k: "forge", api: "Pump", p, svars: face.svars });
    return out;
  }
  if (api === "Animate" || api === "Attach" || api === "Fight" || api === "TapAll") { out.effects.push({ k: "forge", api: api!, p, svars: face.svars }); return out; }
  if (api === "Untap" && /^Land\.YouCtrl/.test(p.ValidTgts ?? "")) { out.effects.push({ k: "mana", n: 1 }); return out; }
  // "Starting with you, each player may pay any amount of life. Repeat this process until no one pays life. Each player
  // creates a 1/1 Rat for each 1 life they paid this way." (Plague of Vermin)
  if (api === "Repeat" && p.RepeatSubAbility && p.SubAbility) {
    const all = Object.values(face.svars).join("\n");
    const each = params(face.svars[p.SubAbility] ?? "");
    const tok = params(face.svars[each.RepeatSubAbility ?? ""] ?? "");
    const auction = /\bChooseNumber\b.*\bMax\$ LifeTotal\b/.test(all) && /UnlessCost\$ PayLife<X>/.test(all) && face.svars.LifeTotal === "PlayerCountRemembered$LifeTotal";
    const t = auction && each.$api === "RepeatEach" && each.RepeatPlayers === "Player" && tok.$api === "Token" && tok.TokenOwner === "Remembered" && /SVarAmount$/.test(face.svars[tok.TokenAmount ?? ""] ?? "") ? tokenOf(tok.TokenScript ?? "", 1, false) : null;
    if (t?.k === "token") {
      for (const k of Object.keys(face.svars)) seen.add(k);
      out.effects.push({ k: "lifeAuction", token: { power: t.power, toughness: t.toughness, type: t.type } });
      return out;
    }
  }
  if (api === "Repeat" && p.RepeatSubAbility && face.svars[p.RepeatSubAbility] && !seen.has(p.RepeatSubAbility)) {
    seen.add(p.RepeatSubAbility);
    const r = chain(params(face.svars[p.RepeatSubAbility]), face, seen);
    out.effects.push(...r.effects);
    out.ignored.push(...r.ignored);
    return out;
  }
  if (api === "DealDamage" && /TriggeredDefender|Player\.Opponent|^Opponent/.test(p.Defined ?? "")) {
    out.effects.push({ k: "faceDamage", n: amount(p.NumDmg, face), who: /TriggeredDefender/.test(p.Defined!) ? "defender" : "each" });
    return out;
  }
  // "Target opponent creates three 0/1 Goats" (Clackbridge Troll): a gift, to the opponent it suits best.
  if (api === "Token" && p.TokenOwner === "Targeted" && /^(Player\.)?Opponent$/.test(p.ValidTgts ?? "") && !Object.keys(p).some((k) => /^Condition/.test(k))) {
    const t = token(p.TokenScript ?? "", amount(p.TokenAmount, face), p.TokenTapped === "True");
    if (t?.k === "token") { out.effects.push({ ...t, to: "opponent" }); return out; }
  }
  // "For each opponent, tap up to one target creature that player controls. Goad those creatures. Until your next
  // turn, whenever any of those creatures deals combat damage to a player, draw a card." (Kang Dynasty)
  if (api === "Tap" && /OppCtrl/.test(p.ValidTgts ?? "") && p.SubAbility) {
    const sub = params(face.svars[p.SubAbility] ?? "");
    const fx = sub.SubAbility ? params(face.svars[sub.SubAbility] ?? "") : {};
    const trig = params(face.svars[fx.Triggers ?? ""] ?? "");
    const draws = fx.$api === "Effect" && fx.RememberObjects === "Targeted" && fx.Duration === "UntilYourNextTurn" && !fx.SubAbility && !fx.StaticAbilities
      && trig.Mode === "DamageDone" && trig.ValidSource === "Card.IsRemembered" && trig.ValidTarget === "Player" && trig.CombatDamage === "True" && /^DB\$ Draw\b/.test(face.svars[trig.Execute ?? ""] ?? "");
    if (sub.$api === "Goad" && sub.Defined === "Targeted" && (!sub.SubAbility || draws)) {
      seen.add(p.SubAbility);
      if (sub.SubAbility) seen.add(sub.SubAbility);
      out.hold = "needs an opponent's permanent to target";
      out.effects.push({ k: "forge", api: "Goad", p: { $api: "Goad", ValidTgts: p.ValidTgts!, Tap: "True", ...(p.TargetsForEachPlayer === "True" ? { PerPlayer: "True" } : p.TargetMax ? { TargetMax: p.TargetMax } : {}), ...(draws ? { DrawOnDamage: "True" } : {}) }, svars: face.svars });
      return out;
    }
  }
  // "Goad target creature. Whenever that creature attacks one of your opponents this turn, you draw a card." (Maeve,
  // Insidious Singer): worth doing on the turn of the creature's controller, before they attack.
  if (api === "Goad" && p.ValidTgts && p.SubAbility) {
    const fx = params(face.svars[p.SubAbility] ?? "");
    const trig = params(face.svars[fx.Triggers ?? ""] ?? "");
    if (fx.$api === "Effect" && fx.RememberObjects === "Targeted" && !fx.Duration && !fx.SubAbility && !fx.StaticAbilities && trig.Mode === "Attacks" && trig.ValidCard === "Creature.IsRemembered" && trig.Attacked === "Opponent" && /^DB\$ Draw\b/.test(face.svars[trig.Execute ?? ""] ?? "")) {
      seen.add(p.SubAbility);
      const { SubAbility: _, ...rest } = p;
      out.hold = "needs an opponent's permanent to target";
      out.effects.push({ k: "forge", api: "Goad", p: { ...rest, AttackDraw: "True" }, svars: face.svars });
      return out;
    }
  }
  // "Any opponent may sacrifice a creature. If a player does, tap ~, [you gain 3 life, and you draw a card]"
  // (Clackbridge Troll): an opponent's choice, then what follows.
  if (api === "Tap" && /^(Self|Card\.Self)$/.test(p.Defined ?? "") && /^Sac<1\/Creature>$/.test(p.UnlessCost ?? "") && p.UnlessPayer === "Player.Opponent" && p.UnlessSwitched === "True" && p.UnlessResolveSubs === "WhenPaid") {
    const then = p.SubAbility && face.svars[p.SubAbility] ? chain(params(face.svars[p.SubAbility]), face, seen) : { effects: [], ignored: [], hold: null };
    if (p.SubAbility) seen.add(p.SubAbility);
    out.effects.push({ k: "oppMaySac", then: then.effects });
    out.ignored.push(...then.ignored);
    return out;
  }
  // "When ~ is put into a graveyard from the battlefield, return it to its owner's hand" (Eye of Nidhogg).
  if (api === "ChangeZone" && p.Origin === "Graveyard" && p.Destination === "Hand" && /^Triggered(NewCardLKICopy|Card)$/.test(p.Defined ?? "") && !p.SubAbility) {
    out.effects.push({ k: "forge", api: "ToHand", p, svars: face.svars });
    return out;
  }
  // Steps that help someone else (the countered spell's controller, the exiled creature's owner) aren't ours.
  const forOthers = [p.TokenOwner, p.Defined, p.DefinedPlayer].some((v) => v && /Targeted|Opponent|Remembered(Controller|Owner)|ChosenPlayer/.test(v));
  if (forOthers && !["Counter", "GainControl", "Destroy", "ExchangeControl", "CopyPermanent"].includes(api ?? "")) return out;
  if (api === "DestroyAll" && /powerEQ20/.test(p.ConditionPresent ?? "")) { out.effects.push({ k: "wipeAt20" }); return out; }
  switch (api) {
    case "GainLife":
      out.effects.push({ k: "gainLife", n: amount(p.LifeAmount, face) });
      break;
    case "Explore": out.effects.push({ k: "explore" }); break;
    case "ExchangeControl": {
      const what = oppKinds(p.ValidTgts ?? p.TargetsWithSharedTypes ?? "");
      if (what.length) out.effects.push({ k: "steal", n: 1, what, until: "permanent", give: true });
      else out.ignored.push(desc);
      break;
    }
    case "CopyPermanent": {
      // Token copies of a creature: ours (Twinflame, Cackling Counterpart), or any (Rite of Replication).
      const of = /^Creature(?:\.(YouCtrl|non[A-Z]\w+))?$/.exec(p.ValidTgts ?? "");
      if (of && !p.Defined) {
        out.effects.push({
          k: "copyCreature", n: amount(p.NumCopies, face), ...(of[1] === "YouCtrl" ? { own: true } : of[1] ? { not: of[1].slice(3) } : {}),
          ...(/^\d+$/.test(p.SetPower ?? "") ? { power: Number(p.SetPower) } : {}), ...(/^\d+$/.test(p.SetToughness ?? "") ? { toughness: Number(p.SetToughness) } : {}),
          ...(p.SetCreatureTypes ? { type: p.SetCreatureTypes } : {}), ...(/Haste/.test(p.AddKeywords ?? "") ? { haste: true } : {}), ...(p.AtEOT === "Exile" ? { exileEnd: true } : {}),
        });
        break;
      }
      // A copy of something across the table.
      const valid = /TargetedPlayerCtrl/.test(p.Defined ?? "") ? p.Defined! : p.ValidTgts ?? "";
      const what = oppKinds(valid);
      if (what.length) out.effects.push({ k: "copyOpp", n: 1, what });
      else out.ignored.push(desc);
      break;
    }
    case "Mana":
      out.effects.push({ k: "mana", n: amount(p.Amount, face) });
      break;
    case "AlterAttribute": {
      // Prepare. Conditional ones ("if three or more creature cards are in your graveyard") and ones with a cost
      // beyond mana (Emeritus of Ideation exiles eight cards) aren't simulated.
      const conditional = Object.keys(p).some((k) => /^Condition/.test(k)) || /ExileFromGrave/.test(p.Cost ?? "");
      if (!/Prepared/.test(p.Attributes ?? "") || p.Activate === "False" || conditional) { out.ignored.push(desc); break; }
      out.effects.push({ k: "prepare", who: /^Valid /.test(p.Defined ?? "") ? "all" : p.ValidTgts ? "one" : "self" });
      break;
    }
    case "ChangeZone": {
      const origin = p.Origin ?? "";
      const dest = p.Destination ?? "";
      const ct = p.ChangeType ?? "";
      if (origin === "Library" && / & /.test(ct)) out.ignored.push(desc); // one of each (Conflux): only one is found
      // Flicker: exile our own creature(s), then return them now (Ephemerate) or at the next end step (Eerie Interlude).
      if (origin === "Battlefield" && dest === "Exile" && /Creature[^,]*YouCtrl/.test(p.ValidTgts ?? "") && p.SubAbility && face.svars[p.SubAbility]) {
        const sub = params(face.svars[p.SubAbility]);
        const now = sub.$api === "ChangeZone" && sub.Destination === "Battlefield";
        const delayed = sub.$api === "DelayedTrigger";
        if (now || delayed) {
          const max = p.TargetMax ?? "1";
          out.effects.push({ k: "flicker", n: /^\d+$/.test(max) ? Number(max) : 99, delayed });
          // The return and clean-up steps are part of the flicker.
          for (let s: string | undefined = p.SubAbility; s && face.svars[s] && !seen.has(s); s = params(face.svars[s]).SubAbility) seen.add(s);
          return out;
        }
      }
      // A card of ours back from the graveyard (Spring-Leaf Avenger, Titania, Eternal Witness; Nissa's -5 from hand too).
      if (/Graveyard/.test(origin) && (dest === "Hand" || dest === "Battlefield") && /YouCtrl|YouOwn/.test(p.ValidTgts ?? ct)) {
        const spec = (p.ValidTgts ?? ct).split(",").map((x) => x.split(/[.+]/)[0]);
        const n = Number(p.WithCountersAmount ?? 0);
        out.effects.push({ k: "regrow", types: spec.map((x) => (x === "Card" ? "Permanent" : x)), dest: dest === "Hand" ? "hand" : "battlefield", ...(/Hand/.test(origin) ? { fromHand: true } : {}), ...(/cmcLEX/.test(ct) ? { maxMv: "lands" as const } : {}), ...(n ? { counters: n } : {}) });
        break;
      }
      // A Saga's last chapter: exile it and return it transformed (Fable of the Mirror-Breaker).
      if (origin === "Battlefield" && dest === "Exile" && !p.ValidTgts && /Transformed\$ True/.test(face.svars[p.SubAbility ?? ""] ?? "")) {
        out.effects.push({ k: "transform" });
        if (p.SubAbility) seen.add(p.SubAbility);
        return out;
      }
      // The card that died goes to the bottom of the library (Zask).
      if (origin === "Graveyard" && dest === "Library" && /^Triggered/.test(p.Defined ?? "") && p.LibraryPosition === "-1") { out.effects.push({ k: "tuck" }); break; }
      if (origin === "Library" && dest === "Battlefield" && p.GainControl === "True" && /Opponent/.test(p.ValidTgts ?? "") && ct === "Artifact") {
        out.effects.push({ k: "steal", n: 1, what: ["rock"], until: "permanent" });
        break;
      }
      if (origin === "Library" && dest === "Library" && p.RememberChanged) {
        // Cultivate, Kodama's Reach: one to the battlefield, the other to the hand.
        const lf = landFilter(ct);
        const sub = p.SubAbility ? params(face.svars[p.SubAbility] ?? "") : {};
        if (lf) {
          out.effects.push({ k: "fetch", n: Number(p.ChangeNum ?? 1), filter: lf, dest: "split", tapped: sub.Tapped === "True" });
          // Skip the follow-up steps that move the remembered cards.
          let s = p.SubAbility;
          while (s && face.svars[s] && /IsRemembered|Cleanup/.test(face.svars[s])) { seen.add(s); s = params(face.svars[s]).SubAbility; }
          return out;
        }
      }
      if (origin === "Library" && (dest === "Battlefield" || dest === "Hand")) {
        const lf = landFilter(ct);
        if (lf) out.effects.push({ k: "fetch", n: Number(p.ChangeNum ?? 1), filter: lf, dest: dest === "Battlefield" ? "battlefield" : "hand", tapped: p.Tapped === "True" });
        else out.effects.push({ k: "tutor", filter: cardFilter(ct), dest: dest === "Battlefield" ? "battlefield" : "hand" });
        break;
      }
      if (origin === "Hand" && dest === "Battlefield" && /^Land/.test(ct)) { out.effects.push({ k: "landFromHand" }); break; }
      if (origin === "Hand" && dest === "Library" && /^\d+$/.test(p.ChangeNum ?? "")) { out.effects.push({ k: "putBack", n: Number(p.ChangeNum) }); break; }
      if (origin === "Battlefield" && dest === "Hand" && /^Land\.YouCtrl/.test(ct)) { out.effects.push({ k: "bounceLand" }); break; }
      if (origin === "Stack") break; // the spell shuffles or exiles itself (Green Sun's Zenith, Temporal Trespass)
      if (targetsOthers && origin === "Battlefield") {
        out.hold = "needs an opponent's permanent to target";
        // Exiled and returned (Planar Incision now, Hide on the Ceiling at the next end step); X targets (Hide on the
        // Ceiling, Curse of the Swine), each with a token for its controller (Curse of the Swine's Boar).
        if (dest === "Exile" && p.SubAbility) {
          const sub = params(face.svars[p.SubAbility] ?? "");
          const now = sub.$api === "ChangeZone" && sub.Origin === "Exile" && sub.Destination === "Battlefield" && /^Remembered/.test(sub.Defined ?? "");
          const end = sub.$api === "DelayedTrigger" && sub.Mode === "Phase" && sub.Phase === "End of Turn" && /Origin\$ Exile.*Destination\$ Battlefield/.test(face.svars[sub.Execute ?? ""] ?? "");
          const each = sub.$api === "RepeatEach" ? tokenOf(params(face.svars[sub.RepeatSubAbility ?? ""] ?? "").TokenScript ?? "", 1, false) : null;
          const x = p.TargetMin === "X" && p.TargetMax === "X";
          // "Exile any number of target creatures" (Hour of Need, with strive paying for each beyond the first).
          const any = p.TargetMin === "0" && p.TargetMax === "X" && face.svars.X === "Count$Valid Creature";
          if (now || end || (each?.k === "token" && (x || any))) {
            out.effects.push({ k: "removal", how: "exile", target: targetSpec(p.ValidTgts!), ...(now ? { back: "now" as const, ...(sub.WithCountersType === "P1P1" ? { counter: true } : {}) } : end ? { back: "end" as const } : {}),
              ...(x ? { targets: "X" as const } : any ? { targets: "any" as const } : {}), ...(each?.k === "token" ? { token: { power: each.power, toughness: each.toughness, type: each.type, ...(each.kw ? { kw: each.kw } : {}) } } : {}) });
            for (let s: string | undefined = p.SubAbility; s && face.svars[s] && !seen.has(s); s = params(face.svars[s]).SubAbility) seen.add(s);
            break;
          }
        }
        if (dest === "Exile" || dest === "Hand" || dest === "Library") {
          const sub = peek(p, face);
          out.effects.push({ k: "removal", how: dest === "Hand" ? "bounce" : "exile", target: targetSpec(p.ValidTgts!), ...(sub.$api === "GainLife" && /Targeted/.test(sub.Defined ?? "") ? { lifeForPower: true } : {}), ...(p.Duration === "UntilHostLeavesPlay" ? { until: true } : {}) });
        }
        break;
      }
      if (origin === "Graveyard" && dest === "Battlefield" && (p.ValidTgts || /Targeted/.test(p.Defined ?? ""))) { out.effects.push({ k: "forge", api: "Reanimate", p, svars: face.svars }); break; }
      if (origin === "Battlefield" && dest === "Hand" && /YouCtrl/.test(p.ValidTgts ?? "")) { out.effects.push({ k: "forge", api: "BounceOwn", p, svars: face.svars }); break; }
      out.ignored.push(desc);
      break;
    }
    case "ChangeZoneAll":
      if (p.Origin === "Graveyard" && p.Destination === "Battlefield" && /^Land/.test(p.ChangeType ?? "")) out.effects.push({ k: "landsFromGraveyard", tapped: p.Tapped === "True" });
      // "Exile each creature [with mana value of the chosen quality]" (Extinction Event).
      else if (p.Origin === "Battlefield" && p.Destination === "Exile" && /^Creature(\.cmcChosenEvenOdd)?$/.test(p.ChangeType ?? "")) {
        out.hold = "board wipe: only hits our own creatures";
        out.effects.push({ k: "wipe", how: "exile", types: ["Creature"], ...(/ChosenEvenOdd/.test(p.ChangeType!) ? { parity: true as const } : {}) });
      }
      else out.ignored.push(desc);
      break;
    case "Token": {
      // Hit the Mother Lode's leftover Treasures. ("The first or second time this turn" is the trigger's own limit.)
      const nth = p.ConditionCheckSVar && /^Count\$ResolvedThisTurn/.test(face.svars[p.ConditionCheckSVar] ?? "") && /^L[ET]\d+$/.test(p.ConditionSVarCompare ?? "");
      if (!nth && Object.keys(p).some((k) => /^Condition/.test(k))) break;
      // "An X/X token": its size is worked out as it's made.
      const sized = /^[wubrgc]+_x_x_/.test(p.TokenScript ?? "") && !!p.TokenPower && p.TokenPower === p.TokenToughness;
      const t = token(sized ? p.TokenScript.replace("_x_x_", "_0_0_") : p.TokenScript ?? "", amount(p.TokenAmount, face), p.TokenTapped === "True");
      if (sized && t?.k === "token") t.pt = amount(p.TokenPower, face);
      if (t && t.k === "token" && p.TokenAttacking) t.attacking = true;
      // "That player creates ...": whose turn it is, or who's attacking.
      if (t && t.k === "token" && p.TokenOwner === "TriggeredPlayer") t.to = "player";
      if (t && t.k === "token" && p.TokenOwner === "TriggeredAttackingPlayer") t.to = "attacker";
      if (t && t.k === "token" && p.TokenOwner === "Player") t.each = true;
      if (t) out.effects.push(t);
      else if (!/food|clue|blood/.test(p.TokenScript ?? "")) out.ignored.push(desc);
      break;
    }
    case "Draw": out.effects.push({ k: "draw", n: amount(p.NumCards, face) }); break;
    case "Discover": out.effects.push({ k: "discover", n: Number(p.Num ?? 0) || 0 }); break;
    case "Dig": {
      const sub = peek(p, face);
      const mayPlay = sub.$api === "Effect" && (sub.StaticAbilities ?? "").split(",").some((k) => /MayPlay\$ True/.test(face.svars[k] ?? ""));
      // Only one of them, of one kind (Chiss-Goria): played as exiling one card.
      const limited = mayPlay && (sub.StaticAbilities ?? "").split(",").some((k) => /MayPlayLimit\$/.test(face.svars[k] ?? ""));
      if (limited) out.ignored.push(desc);
      if (p.DestinationZone === "Exile" && mayPlay && (!p.Defined || p.Defined === "You")) out.effects.push({ k: "impulse", n: limited ? 1 : Number(p.DigNum ?? 1) || 1 });
      else out.ignored.push(desc);
      break;
    }
    case "Effect": {
      // Part of "you may play it this turn" (above), or an extra land drop (Sword of Forge and Frontier).
      const st = (p.StaticAbilities ?? "").split(",").map((k) => face.svars[k] ?? "");
      if (st.some((x) => /AdjustLandPlays\$ 1/.test(x))) out.effects.push({ k: "extraLandDrop" });
      else if (!st.some((x) => /MayPlay\$ True|CantBlockBy/.test(x))) out.ignored.push(desc);
      break;
    }
    case "UntapAll":
      if (p.ValidCards === "Creature.attackedThisTurn") out.effects.push({ k: "untap", who: "attacked" });
      else if (/^Creature\.YouCtrl/.test(p.ValidCards ?? "")) out.effects.push({ k: "untap", who: /StrictlyOther|Other/.test(p.ValidCards!) ? "others" : "all" });
      else out.ignored.push(desc);
      break;
    case "Untap":
      if (/^(Equipped|Self)$/.test(p.Defined ?? "")) out.effects.push({ k: "untap", who: "self" });
      else out.ignored.push(desc);
      break;
    case "AddPhase":
      if (p.ExtraPhase === "Combat") {
        if (/UntapAll.*attackedThisTurn/.test(face.svars[p.ExtraPhaseDelayedTriggerExecute ?? ""] ?? "")) out.effects.push({ k: "untap", who: "attacked" });
        out.effects.push({ k: "extraCombat" });
      }
      else out.ignored.push(desc);
      break;
    case "AddTurn": if (!p.Defined || p.Defined === "You") out.effects.push({ k: "extraTurn" }); else out.ignored.push(desc); break;
    case "Mill": out.effects.push({ k: "mill", n: Number(amount(p.NumCards, face)) || 1 }); break;
    case "Surveil": out.effects.push({ k: "surveil", n: Number(p.Amount ?? 1) || 1 }); break;
    case "Discard":
      if (p.Optional && p.RememberDiscarded && (p.Defined === "You" || !p.Defined)) {
        out.effects.push({ k: "loot", n: Number(p.NumCards ?? 1) });
        if (p.SubAbility) seen.add(p.SubAbility); // the draw is part of the loot
        const sub = peek(p, face);
        if (sub.SubAbility) seen.add(sub.SubAbility);
        return out;
      }
      if (p.Defined === "You" || !p.Defined) out.effects.push({ k: "discard", n: Number(p.NumCards ?? 1) });
      break;
    case "GenericChoice": {
      // Pick Treasure when it's offered (Tireless Provisioner), else the first choice.
      const choices = (p.Choices ?? "").split(",");
      const pick = choices.find((c) => /Treasure/i.test(c)) ?? choices[0];
      if (pick && face.svars[pick] && !seen.has(pick)) { seen.add(pick); const r = chain(params(face.svars[pick]), face, seen); out.effects.push(...r.effects); out.ignored.push(...r.ignored); }
      break;
    }
    case "Branch": {
      // Take the usual branch (the "false" side: Scute Swarm with fewer than six lands).
      const b = p.FalseSubAbility ?? p.TrueSubAbility;
      if (b && face.svars[b] && !seen.has(b)) { seen.add(b); const r = chain(params(face.svars[b]), face, seen); out.effects.push(...r.effects); out.ignored.push(...r.ignored); }
      break;
    }
    case "ImmediateTrigger": {
      const e = p.Execute;
      // "You may sacrifice a creature. When you do, ..." (Grist's -2)
      if (/^Sac<1\/Creature>$/.test(p.UnlessCost ?? "") && p.UnlessSwitched) out.effects.push({ k: "sacrifice", what: "Creature" });
      if (e && face.svars[e] && !seen.has(e)) { seen.add(e); const r = chain(params(face.svars[e]), face, seen); out.effects.push(...r.effects); out.ignored.push(...r.ignored); }
      break;
    }
    case "Sacrifice":
      if (p.Defined === "Self" && p.RememberSacrificed) break; // "sacrifice it. When you do, ..." (bounce-fetch lands)
      // "Sacrifice ~ unless you sacrifice a land" (The Gitrog Monster): we keep it and give up a land.
      if (p.UnlessPayer === "You" && /^Sac<1\/Land>$/.test(p.UnlessCost ?? "")) { out.effects.push({ k: "sacLand" }); break; }
      out.ignored.push(desc);
      break;
    case "Counter": {
      out.hold = "counterspell: nothing to counter";
      if (p.TargetType === "Spell" || !p.TargetType) {
        const v = p.ValidTgts ?? "Card";
        const unless = /^\d+$/.test(p.UnlessCost ?? "") ? Number(p.UnlessCost) : undefined;
        // "Counter target artifact, creature, or planeswalker spell" (Strix Serenade).
        const list = v.split(",");
        const types = list.length > 1 && list.every((t) => /^(Artifact|Creature|Planeswalker|Enchantment|Instant|Sorcery|Battle)$/.test(t)) ? list : undefined;
        // "Its controller creates a 2/2 Bird" (Strix Serenade); "create X Treasures, where X is that spell's mana value" (Spell Swindle).
        const sub = peek(p, face);
        const g = sub.$api === "Token" && /^Targeted(Controller|Owner)$/.test(sub.TokenOwner ?? "") ? tokenOf(sub.TokenScript ?? "", 1, false) : null;
        const gift = g?.k === "token" ? g : null;
        const treasures = p.RememberCounteredCMC === "True" && sub.$api === "Token" && /treasure/.test(sub.TokenScript ?? "") && (!sub.TokenOwner || sub.TokenOwner === "You") && face.svars[sub.TokenAmount ?? ""] === "Count$RememberedNumber";
        if ((gift || treasures) && p.SubAbility) seen.add(p.SubAbility);
        out.effects.push({ k: "counter", what: /nonCreature/.test(v) ? "noncreature" : /^Creature/.test(v) ? "creature" : "any", ...(unless ? { unless } : {}), ...(types ? { types } : {}), ...(gift ? { gift: { power: gift.power, toughness: gift.toughness, type: gift.type, ...(gift.kw ? { kw: gift.kw } : {}) } } : {}), ...(treasures ? { treasures: true } : {}) });
      }
      break;
    }
    case "Fog": out.hold = "fog: nobody is attacking"; out.effects.push({ k: "fog" }); break;
    case "DestroyAll":
    case "DamageAll":
      out.hold = "board wipe: only hits our own creatures";
      // "Destroy all creatures that aren't of the chosen type" (Kindred Dominance): the type is chosen as it resolves.
      if (p.ValidCards === "Creature.IsNotChosenType") out.effects.push({ k: "wipe", how: "destroy", types: ["Creature"], exceptType: true });
      else if (/^Creature/.test(p.ValidCards ?? "")) out.effects.push(api === "DestroyAll" ? { k: "wipe", how: "destroy", types: ["Creature"], ...(p.NoRegen ? { noRegen: true } : {}) } : { k: "wipe", how: "damage", n: amount(p.NumDmg, face), types: ["Creature"], ...(/^Player$/.test(p.ValidPlayers ?? "") ? { players: true } : {}) });
      else if (/^(Permanent\.nonLand|Card\.nonLand)/.test(p.ValidCards ?? "")) out.effects.push({ k: "wipe", how: "destroy", types: ["Permanent"] });
      break;
    case "PumpAll": {
      // "All creatures get -X/-X" (Toxic Deluge): a wipe that spares what's bigger.
      const def = p.NumDef ?? "";
      if (/^-/.test(def) && /^Creature/.test(p.ValidCards ?? "")) {
        out.hold = "board wipe: only hits our own creatures";
        const n = def.slice(1);
        out.effects.push({ k: "wipe", how: "shrink", n: /^\d+$/.test(n) ? Number(n) : "X", types: ["Creature"] });
      } else out.ignored.push(desc);
      break;
    }
    case "Destroy":
    case "GainControl":
    case "Goad":
    case "Tap":
    case "Charm":
    case "Bounce":
      if (api === "GainControl") {
        const what = oppKinds(p.ValidTgts ?? p.AllValid ?? p.Choices ?? "");
        // Mob Rule's "power 4 or greater" finds nothing early on.
        if (/powerGE4/.test(p.AllValid ?? "")) break;
        if (what.length) {
          const n = p.AllValid || p.TargetsForEachPlayer ? 3 : 1; // all creatures, or one from each of three opponents
          out.effects.push({ k: "steal", n, what, until: p.LoseControl ? "eot" : "permanent", ...(p.AllValid ? { all: true } : {}) });
          break;
        }
      }
      if (api === "Charm") {
        // Take the mode that steals, if there is one; otherwise the oracle reader handles the charm.
        for (const c of (p.Choices ?? "").split(",")) {
          if (!face.svars[c] || seen.has(c)) continue;
          const r = chain(params(face.svars[c]), face, new Set(seen));
          if (r.effects.some((e) => e.k === "steal" || e.k === "copyOpp" || e.k === "prepare")) { out.effects.push(...r.effects); break; }
        }
        if (out.effects.length) break;
        const modes: Effect[][] = [];
        for (const c of (p.Choices ?? "").split(",")) {
          if (!face.svars[c] || seen.has(c)) continue;
          const mode = params(face.svars[c]);
          const r = chain(mode, face, new Set(seen));
          if (r.effects.length) { modes.push(r.effects); if (r.hold) out.hold = r.hold; out.ignored.push(...r.ignored); }
          else out.ignored.push((mode.SpellDescription ?? mode.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
        }
        if (modes.length) { out.effects.push({ k: "modes", pick: Number(p.CharmNum) || 1, modes }); break; }
      }
      if (targetsOthers || api === "GainControl") {
        out.hold = "needs an opponent's permanent to target";
        if (api === "Goad" || api === "Tap") out.effects.push({ k: "forge", api, p, svars: face.svars });
        if (api === "Destroy" && targetsOthers) {
          const sub = peek(p, face);
          const t = sub.$api === "Token" && /Targeted/.test(sub.TokenOwner ?? "") ? token(sub.TokenScript ?? "", 1, false) : null;
          out.effects.push({ k: "removal", how: "destroy", target: targetSpec(p.ValidTgts!), ...(t && t.k === "token" ? { token: { power: t.power, toughness: t.toughness, type: t.type } } : {}) });
        }
        break;
      }
      if (api === "Tap" && p.ETB) break;
      if (api === "Goad" || api === "Tap") { out.effects.push({ k: "forge", api, p, svars: face.svars }); break; }
      out.ignored.push(desc);
      break;
    case "DealDamage":
      if (p.Defined === "You") break; // pain lands and talismans
      if (targetsOthers) {
        out.hold = "needs an opponent's permanent to target";
        // "That permanent's controller or that player creates a 1/1 Squirrel" (Acorn Catapult).
        const sub = peek(p, face);
        const g = sub.$api === "Token" && /^Targeted(OrController|Controller)$/.test(sub.TokenOwner ?? "") && !sub.SubAbility ? tokenOf(sub.TokenScript ?? "", 1, false) : null;
        const gift = g?.k === "token" ? g : null;
        if (gift && p.SubAbility) seen.add(p.SubAbility);
        out.effects.push({ k: "removal", how: "damage", n: amount(p.NumDmg, face), target: targetSpec(p.ValidTgts!), ...(gift ? { token: { power: gift.power, toughness: gift.toughness, type: gift.type, ...(gift.kw ? { kw: gift.kw } : {}) } } : {}) });
        break;
      }
      out.ignored.push(desc);
      break;
    default:
      if (!HARMLESS.has(api ?? "")) out.ignored.push(desc);
  }
  return out;
}

/** One mana ability. */
function manaAbility(p: Params, face: Face): ManaAbility | null {
  const c = forgeCost(p.Cost);
  if (!c.tap && !c.sacSelf) return null;
  const n = Number(p.Amount ?? 1) || 1;
  let out: Color[][];
  if (p.$api === "ManaReflected") out = [ANY]; // Exotic Orchard, Fellwar Stone, Reflecting Pool: any colour (approximation)
  else {
    const prod = (p.Produced ?? "").trim();
    if (/^Combo /.test(prod)) {
      const rest = prod.slice(6).trim();
      const colors = /ColorIdentity|Any/.test(rest) ? ANY : (rest.split(" ") as Color[]);
      out = Array.from({ length: n }, () => colors);
    } else if (prod === "Any") out = Array.from({ length: n }, () => ANY);
    else if (prod.includes(" ")) out = prod.split(" ").map((x) => [x as Color]);
    else out = Array.from({ length: n }, () => [prod as Color]);
  }
  const a: ManaAbility = { cost: c.mana.generic, ...(c.mana.pips.length ? { costPips: c.mana.pips } : {}), out };
  if (c.sacSelf) a.sac = true;
  if (/Spell\.Creature/.test(p.RestrictValid ?? "")) a.onlyCreature = true;
  void face;
  return a;
}

const needsInput = (a: ManaAbility) => a.cost > 0 || !!a.costPips?.length;

/** Several mana abilities as one: free single-mana ones merge; a filter becomes the alternative mode. */
function mergeMana(list: ManaAbility[]): ManaAbility | null {
  if (!list.length) return null;
  const creature = list.filter((a) => a.onlyCreature && !needsInput(a));
  const normal = list.filter((a) => !a.onlyCreature);
  const free = normal.filter((a) => !needsInput(a));
  const paid = normal.filter(needsInput);
  const bestPaid = paid.reduce<ManaAbility | null>((best, a) => (!best || a.out.length - a.cost > best.out.length - best.cost ? a : best), null);
  let base: ManaAbility | null = null;
  if (free.length) {
    const big = free.reduce((b, a) => (a.out.length > b.out.length ? a : b));
    base = big.out.length > 1 ? big : { cost: 0, out: [[...new Set(free.flatMap((a) => a.out.flat()))]], ...(free.some((a) => a.sac) ? { sac: true } : {}) };
    if (bestPaid && bestPaid.out.length <= 1 && base.out.length === 1) base = { ...base, out: [[...new Set([...base.out[0], ...bestPaid.out.flat()])]] };
    else if (bestPaid) base = { ...base, alt: bestPaid };
  } else if (bestPaid) base = bestPaid;
  if (creature.length) {
    if (!base) return { ...creature[0], onlyCreature: true };
    base = { ...base, creatureOnly: [ANY] };
  }
  return base;
}

function entersTapped(face: Face): EntersTapped {
  for (const r of face.replacements) {
    if (r.Event !== "Moved" || r.ValidCard !== "Card.Self" || r.Destination !== "Battlefield") continue;
    const sv = params(face.svars[r.ReplaceWith ?? ""] ?? "");
    if (sv.$api !== "Tap") continue;
    const life = /PayLife<(\d+)>/.exec(sv.UnlessCost ?? "");
    if (life) return { k: "payLife", life: Number(life[1]) };
    if (sv.ConditionCheckSVar && /PlayerCountOpponents/.test(face.svars[sv.ConditionCheckSVar] ?? "")) return { k: "no" };
    if (sv.ConditionPresent) {
      const cmp = sv.ConditionCompare ?? "GE1";
      if (/^Land\.YouCtrl$/.test(sv.ConditionPresent)) {
        const m = /^(LT|GT)(\d+)$/.exec(cmp);
        if (m?.[1] === "LT") return { k: "unlessLands", n: Number(m[2]) };
        if (m?.[1] === "GT") return { k: "unlessFewLands", n: Number(m[2]) };
      }
      if (cmp === "EQ0") return { k: "unlessType", types: sv.ConditionPresent.split(",").map((t) => t.split(".")[0]) };
    }
    return { k: "yes" };
  }
  if (face.keywords.some((k) => /enters the battlefield tapped|ETBTapped/.test(k))) return { k: "yes" };
  return { k: "no" };
}

function landModel(face: Face, produced: Color[]): LandModel {
  const types = face.types.filter((t) => (BASIC_TYPES as readonly string[]).includes(t));
  const mana = face.abilities.filter((a) => a.$api === "Mana" || a.$api === "ManaReflected").map((a) => manaAbility(a, face)).filter((a): a is ManaAbility => !!a);
  for (const t of types) if (!mana.some((a) => a.out.flat().includes(TYPE_COLOR[t]))) mana.push({ cost: 0, out: [[TYPE_COLOR[t]]] });
  const ability = mergeMana(mana);
  const all = ability ? [ability, ...(ability.alt ? [ability.alt] : [])].flatMap((a) => [...a.out.flat(), ...(a.creatureOnly?.flat() ?? [])]) : [];
  const model: LandModel = {
    ability,
    colors: [...new Set([...all, ...produced])],
    tapped: entersTapped(face),
    types,
    basic: face.types.includes("Basic"),
  };
  // Fetches: an ability that sacrifices it, or "when it enters, sacrifice it; when you do, search".
  for (const a of face.abilities) {
    if (a.$api !== "ChangeZone" || a.Origin !== "Library" || a.Destination !== "Battlefield") continue;
    const c = forgeCost(a.Cost);
    const lf = landFilter(a.ChangeType ?? "");
    if (c.sacSelf && lf) model.fetch = { filter: lf, tapped: a.Tapped === "True", cost: c.mana, onEnter: false, n: Number(a.ChangeNum ?? 1), life: c.life };
  }
  for (const t of face.triggers) {
    if (t.Mode !== "ChangesZone" || t.ValidCard !== "Card.Self" || t.Destination !== "Battlefield") continue;
    const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
    const f = r.effects.find((e) => e.k === "fetch");
    if (f && f.k === "fetch") model.fetch = { filter: f.filter, tapped: f.tapped, cost: { generic: 0, pips: [], x: 0 }, onEnter: true, n: f.n, life: 0 };
    if (r.effects.some((e) => e.k === "bounceLand")) model.bounce = true;
  }
  return model;
}

/** Where a trigger goes in the model, or null when the simulator has no such moment. */
function triggerSlot(t: Params): keyof Model | null {
  const self = t.ValidCard === "Card.Self" || (t.Mode === "Attacks" && t.ValidCard === "Creature.Self");
  switch (t.Mode) {
    case "ChangesZone":
      if (t.Destination !== "Battlefield") return null;
      if (self) return t.Origin === "Graveyard" || t.Origin === "Exile" ? null : "etb"; // "enters from a graveyard" isn't a cast
      if (/^Land\.YouCtrl/.test(t.ValidCard ?? "")) return "landfall";
      if (/^Creature\.(YouCtrl\+Other|Other\+YouCtrl)/.test(t.ValidCard ?? "")) return "creatureEnters";
      // Ajani's Welcome ("a creature you control"), Soul Warden ("another creature": ours are the ones entering here).
      if (/^Creature\.(YouCtrl|Other)$/.test(t.ValidCard ?? "")) return "creatureEnters";
      return null;
    case "Phase":
      if (t.ValidPlayer !== "You") return null;
      if (t.Phase === "Upkeep") return "upkeep";
      if (t.Phase === "End of Turn") return "endStep";
      return null;
    case "Attacks":
      if (self) return "attack";
      if (t.ValidCard === "Card.EquippedBy") return "equippedAttack";
      return null;
    case "AttackersDeclared":
    case "AttackersDeclaredOneTarget":
      if (t.AttackingPlayer === "You" || /YouCtrl/.test(t.ValidAttackers ?? "") || /EnchantedBy/.test(t.AttackedTarget ?? "")) return "attackYou";
      return null;
    case "DamageDone":
      if (t.CombatDamage !== "True" || !/Player/.test(t.ValidTarget ?? "")) return null;
      if (t.ValidSource === "Card.Self") return "combatDamage";
      if (t.ValidSource === "Creature.EquippedBy") return "equippedHit";
      return null;
    case "DamageDoneOnce":
      return t.CombatDamage === "True" && /Creature\.YouCtrl/.test(t.ValidSource ?? "") ? "damageYou" : null;
    case "SpellCast":
    case "SpellCastOrCopy":
      return /Instant,Sorcery/.test(t.ValidCard ?? "") && (t.ValidActivatingPlayer ?? "You") === "You" ? "magecraft" : null;
  }
  return null;
}

/** A trigger on what other players do (or any player): spells cast, creatures dying or entering, cards drawn,
 *  being attacked or dealt damage. Null for triggers on our own actions (those have their own slots). */
function tableTrigger(t: Params, face: Face): TableTrigger | null {
  const relation = (v: string | undefined): TableTrigger["who"] | null => {
    if (!v) return null;
    if (/Opponent|OppCtrl|OppOwn/.test(v)) return "opponent";
    if (/YouCtrl|YouOwn|^You$/.test(v)) return "you";
    return "any";
  };
  const typesOf = (v: string) => [...new Set(v.split(",").map((x) => x.split(/[.+]/)[0]).filter((x) => x !== "Card" && x !== "Permanent"))];
  let on: TableTrigger["on"] | null = null;
  let who: TableTrigger["who"] | null = null;
  let types: string[] = [];
  const vc = t.ValidCard ?? "";
  switch (t.Mode) {
    case "SpellCast":
    case "SpellCastOrCopy":
      if (!/Opponent|^Player$/.test(t.ValidActivatingPlayer ?? "")) return null;
      on = "cast"; who = relation(t.ValidActivatingPlayer) ?? "any"; types = typesOf(vc);
      break;
    case "ChangesZone":
      if (vc === "Card.Self" || /Card\.Self,/.test(vc)) return null;
      if (/attacking|blocking|IsGoaded/.test(vc)) return null; // a condition on how it died, not simulated
      if (t.Origin === "Battlefield" && t.Destination === "Graveyard" && /Creature|Permanent|Card|Land|^[A-Z][a-z]+\./.test(vc)) { on = "dies"; who = relation(vc) ?? "any"; types = typesOf(vc); break; }
      if (t.Destination === "Battlefield" && /OppCtrl/.test(vc)) { on = "enters"; who = "opponent"; types = typesOf(vc); break; }
      return null;
    case "Sacrificed":
      on = "sacrificed"; who = relation(t.ValidPlayer) ?? "any"; types = typesOf(vc);
      break;
    case "Drawn":
      if (!/OppOwn|OppCtrl/.test(vc)) return null;
      on = "draw"; who = "opponent";
      break;
    case "AttackersDeclared":
    case "AttackersDeclaredOneTarget":
      if (!/^You$|Player\.You/.test(t.AttackedTarget ?? "")) return null;
      on = "attacked"; who = "opponent";
      break;
    case "DamageDone":
    case "DamageDoneOnce":
      if (!/^You$/.test(t.ValidTarget ?? "")) return null;
      on = "damaged"; who = "opponent";
      break;
    default:
      return null;
  }
  const exec = params(face.svars[t.Execute ?? ""] ?? "");
  const r = chain(exec, face);
  const unlessText = exec.UnlessCost && /Triggered|Opponent/.test(exec.UnlessPayer ?? "") ? exec.UnlessCost : undefined;
  return {
    on, who: who!, ...(types.length ? { types } : {}), ...(/Other/.test(vc) ? { other: true } : {}), ...(/nonToken|!token/.test(vc) ? { nontoken: true } : {}),
    ...(unlessText ? { unless: forgeCost(unlessText).mana } : {}),
    effects: r.effects, label: (t.TriggerDescription ?? t.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~"),
  };
}

/** A card's triggers as written, for the engine's event bus. Left out: the ones the engine treats as rules of
 *  their own (a fetch land's sacrifice, Ball Lightning's end step, Alora's unblockable attacker, Bloodghast's return,
 *  Colossal Grave-Reaver, Codie copying prepared spells, Oblivion Ring giving back, Essence Sliver). */
function genericTriggers(face: Face): GenTrigger[] {
  return face.triggers.map((t) => compileTrigger(t, face)).filter((t): t is GenTrigger => !!t);
}

function compileTrigger(t: Params, face: Face): GenTrigger | null {
  const all = Object.values(face.svars).join(" ");
  {
    const ex = params(face.svars[t.Execute ?? ""] ?? "");
    const vc = t.ValidCard ?? "";
    if (t.Mode === "Phase" && t.Phase === "End of Turn" && ex.$api === "Sacrifice" && (ex.SacValid === "Self" || ex.Defined === "Self")) return null;
    if (noCreaturesSac(t, face)) return null; // Player.endOfTurn
    if (/AttackersDeclared/.test(t.Mode ?? "") && t.AttackingPlayer === "You" && /CantBlockBy/.test(all) && /Creature\.attacking/.test(face.svars[t.Execute ?? ""] ?? "")) return null;
    if (t.TriggerZones === "Graveyard" && ex.$api === "ChangeZone" && ex.Origin === "Graveyard" && ex.Destination === "Battlefield") return null;
    if (t.Mode === "ChangesZoneAll" && t.Origin === "Library" && t.Destination === "Graveyard" && /^Creature\.YouOwn/.test(t.ValidCards ?? "")) return null;
    if (t.Mode === "SpellCast" && /prepared/i.test(vc) && /CopySpellAbility/.test(face.svars[t.Execute ?? ""] ?? "")) return null;
    if (/ExiledWith/.test(face.svars[t.Execute ?? ""] ?? "")) return null;
    if (t.Mode === "DamageDealtOnce" && /inZoneBattlefield/.test(t.ValidSource ?? "") && ex.$api === "GainLife") return null;
    const r = chain(ex, face);
    // A land's own "when it enters, sacrifice it / return a land" is how it fetches or bounces (landModel).
    if (face.types.includes("Land") && vc === "Card.Self" && r.effects.some((e) => e.k === "fetch" || e.k === "bounceLand")) return null;
    // "TriggerCount$DamageAmount" (read as "power") is the damage this trigger is about.
    let effects = r.effects.map((e) => ("n" in e && e.n === "power" ? { ...e, n: "damage" } as Effect : e));
    // "Becomes prepared if two or more creatures died this turn": a condition we can't check; leave the prepare out.
    const cond = Object.keys(t).some((k) => /^(CheckSVar|Condition)/.test(k)) && !/IsPrepared/.test(t.CheckSVar ?? "");
    if (cond) effects = effects.filter((e) => e.k !== "prepare");
    const lim = /ResolvedThisTurn/.test(face.svars[t.CheckSVar ?? ""] ?? "") && /^LT(\d+)$/.exec(t.SVarCompare ?? "");
    return {
      mode: t.Mode ?? "", p: t, effects, svars: face.svars,
      label: (t.TriggerDescription ?? t.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~"),
      ...(t.ActivationLimit || t.FirstTime ? { limit: Number(t.ActivationLimit) || 1 } : lim ? { limit: Number(lim[1]) } : /ResolvedThisTurn/.test(all) && t.Mode === "ChangesZone" && vc !== "Card.Self" ? { limit: 2 } : {}),
    };
  }
}

/** Trigger modes the engine's event bus matches, and static modes and Continuous parameters it applies. */
const RUN_TRIGGERS = new Set(["ChangesZone", "ChangesZoneAll", "Phase", "Attacks", "AttackersDeclared", "AttackersDeclaredOneTarget",
  "DamageDone", "DamageDoneOnce", "DamageDealtOnce", "SpellCast", "SpellCastOrCopy", "Sacrificed", "LifeGained", "Drawn"]);
const RUN_STATICS = new Set(["MustAttack", "AttackRequirement", "Continuous", "CantAttack", "CantBlock", "CantBlockBy", "ReduceCost", "RaiseCost"]);
const RUN_CONTINUOUS = new Set(["AddPower", "AddToughness", "AddKeyword", "AddTrigger", "AddStaticAbility", "AddAbility", "AddAllCreatureTypes", "Goad", "SetPower", "SetToughness"]);

/** What of a card's triggers and statics the interpreter can't run. `oldGaps`: statics the slot readers left out
 *  (some, like extra land drops or Panharmonicon, are rules of their own that the slot reader handles). */
/** Mirror of Life Trapping's trigger. */
function mirrorTrigger(t: Params, face: Face): boolean {
  const ex = face.svars[t.Execute ?? ""] ?? "";
  const sub = params(face.svars[params(ex).SubAbility ?? ""] ?? "");
  return t.Mode === "ChangesZone" && t.Destination === "Battlefield" && t.ValidCard === "Creature.wasCast" && /^DB\$ ChangeZone\b.*Destination\$ Exile.*Imprint\$ True/.test(ex)
    && sub.$api === "ChangeZoneAll" && sub.Origin === "Exile" && sub.Destination === "Battlefield" && /ExiledWithSource/.test(sub.ChangeType ?? "");
}

/** "At the beginning of the end step, if no creatures are on the battlefield, sacrifice ~" (Pestilence). */
function noCreaturesSac(t: Params, face: Face): boolean {
  const ex = params(face.svars[t.Execute ?? ""] ?? "");
  return t.Mode === "Phase" && t.Phase === "End of Turn" && t.IsPresent === "Creature" && t.PresentCompare === "EQ0" && ex.$api === "Sacrifice" && !ex.Defined && !ex.SacValid;
}

/** "When this creature dies, return it to the battlefield [tapped] [with a +1/+1 counter]", granted by an Animate. */
function diesReturn(p: Params, face: Face): Effect | null {
  const t = params(face.svars[p.Triggers ?? ""] ?? "");
  if (t.Mode !== "ChangesZone" || t.Origin !== "Battlefield" || t.Destination !== "Graveyard" || t.ValidCard !== "Card.Self") return null;
  const x = face.svars[t.Execute ?? ""] ?? "";
  if (!/^DB\$ ChangeZone\b/.test(x) || !/Destination\$ Battlefield/.test(x)) return null;
  const sub = params(face.svars[params(x).SubAbility ?? ""] ?? "");
  const treasure = sub.$api === "Token" && /treasure/.test(sub.TokenScript ?? "") && (!sub.TokenOwner || sub.TokenOwner === "You") && !sub.SubAbility;
  return { k: "diesReturn", tapped: /Tapped\$ True/.test(x), counter: /WithCountersType\$ P1P1/.test(x), ...(treasure ? { treasure: true } : {}) };
}

/** An Aura's "when enchanted permanent dies (or is put into exile), return that card to the battlefield" (Kaya's Ghostform). */
function attachedReturn(t: Params, face: Face): boolean {
  return t.Mode === "ChangesZone" && t.Origin === "Battlefield" && /Graveyard/.test(t.Destination ?? "") && /^Card\.(AttachedBy|EnchantedBy)$/.test(t.ValidCard ?? "")
    && /^DB\$ ChangeZone\b.*Defined\$ TriggeredNewCardLKICopy.*Destination\$ Battlefield/.test(face.svars[t.Execute ?? ""] ?? "");
}

function interpreterGaps(face: Face, oldGaps: Set<string>): string[] {
  const out: string[] = [];
  for (const t of face.triggers) {
    if (attachedReturn(t, face) || mirrorTrigger(t, face)) continue; // Player.removePerm, Player.mirrorTrap
    if (/^DB\$ Cleanup\b/.test(face.svars[t.Execute ?? ""] ?? "") && !params(face.svars[t.Execute ?? ""] ?? "").SubAbility) continue; // only Forge's bookkeeping
    const c = compileTrigger(t, face);
    // Cards exiled by the card itself aren't followed (Valakut Exploration's damage at the end step).
    if (!c && t.Mode === "Phase" && /ExiledWithSource/.test(face.svars[t.Execute ?? ""] ?? "")) out.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
    if (!c) continue; // a rule the engine has its own handling for
    if (uncheckedConditions(t, face.svars).length) { out.push(c.label); continue; }
    const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
    if (!RUN_TRIGGERS.has(t.Mode ?? "") || r.ignored.length || !c.effects.length || unreadParams(t).length || unreadIn(c.effects, face).length) out.push(c.label);
  }
  for (const st of face.statics) {
    const desc = (st.Description ?? st.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    const g = compileStatic(st, face);
    // The rules apply it as written (the slot readers' version isn't used), so every part has to be one they read.
    if (g && RUN_STATICS.has(g.mode.split(",")[0])) {
      const counts = [st.AddPower, st.AddToughness].map((v) => (v ?? "").replace(/^[+-]/, "")).filter((v) => /^[A-Za-z]/.test(v));
      const kws = (st.AddKeyword ?? "").split(" & ").filter(Boolean);
      // A condition the rules can't work out is never true, so "can't attack unless ..." would never apply.
      if ([st.CheckSVar, st.CheckSecondSVar].some((v) => v && !readsAmount(face.svars[v]) && !/^-?\d+$/.test(v))) { out.push(desc); continue; }
      const granted = (g.grantTriggers ?? []).some((t) => !t.effects.length || unreadParams(t.p).length || unreadIn(t.effects, face).length);
      if (unreadParams(st).length || counts.some((v) => !readsAmount(face.svars[v])) || granted || kws.some((k) => !playsKeyword(k))) { out.push(desc); continue; }
    }
    if (!oldGaps.has(desc)) continue;
    if (!g || !RUN_STATICS.has(g.mode.split(",")[0])) { out.push(desc); continue; }
    if (g.mode === "Continuous") {
      const keys = Object.keys(st).filter((k) => /^(Add|Set|Remove|Gain|Lose)/.test(k) && k !== "AddHiddenKeyword");
      const kws = (st.AddKeyword ?? "").split(" & ").filter(Boolean);
      // Base power and toughness are applied as plain numbers only (Eye of Nidhogg's 4/2, not Daxos's devotion).
      const unsetNum = (k: string) => /^Set(Power|Toughness)$/.test(k) && (!/^\d+$/.test(st[k] ?? "") || !!st.ExcludeZone || !!st.CharacteristicDefining);
      if (keys.some((k) => !RUN_CONTINUOUS.has(k) || unsetNum(k)) || (st.AddAbility && !g.grantMana && !g.grantRegen) || kws.some((k) => !playsKeyword(k))) out.push(desc);
    }
  }
  return out;
}

/** A card's static abilities on the battlefield, as written. Left to the engine's own rules: the ones about players
 *  or other zones (extra land drops, playing from the graveyard or library, hand size, cascade on the stack) and
 *  Tavern Brawler's commanders. */
function genericStatics(face: Face): GenStatic[] {
  const out: GenStatic[] = [];
  for (const s of face.statics) {
    const g = compileStatic(s, face);
    if (g) out.push(g);
  }
  return out;
}

function compileStatic(s: Params, face: Face, depth = 0): GenStatic | null {
  if (s.AffectedZone && s.AffectedZone !== "Battlefield" && !s.AddAllCreatureTypes) return null;
  if (s.Affected === "You" || s.Affected === "Player" || s.Affected === "Opponent") return null;
  if (s.Mode === "Continuous" && (s.MayPlay || s.AdjustLandPlays || s.SetMaxHandSize)) return null;
  if (s.AddTrigger && /IsCommander/.test(s.Affected ?? "")) return null;
  const g: GenStatic = { mode: s.Mode ?? "", p: s, svars: face.svars, label: (s.Description ?? s.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~") };
  for (const name of (s.AddTrigger ?? "").split(" & ").filter(Boolean)) {
    const t = face.svars[name] ? compileTrigger(params(face.svars[name]), face) : null;
    if (t) (g.grantTriggers ??= []).push(t);
  }
  if (depth < 2) for (const name of (s.AddStaticAbility ?? "").split(" & ").filter(Boolean)) {
    const st = face.svars[name] ? compileStatic(params(face.svars[name]), face, depth + 1) : null;
    if (st) (g.grantStatics ??= []).push(st);
  }
  for (const name of (s.AddAbility ?? "").split(" & ").filter(Boolean)) {
    const ab = params(face.svars[name] ?? "");
    if (ab.$api === "Mana" && /Any|Combo/.test(ab.Produced ?? "") && /(^| )T( |$)/.test(ab.Cost ?? "")) g.grantMana = true;
    if (ab.$api === "Regenerate") g.grantRegen = forgeCost(ab.Cost).mana;
  }
  return g;
}

/** "Creature.Sliver+YouCtrl", "Sliver", "Card.Sliver" -> "Sliver" (or "Creature"). */
function affectedType(aff: string): string | null {
  const parts = aff.split(",")[0].split(/[.+]/);
  return parts.find((p) => !["Creature", "Card", "Permanent", "YouCtrl", "Other"].includes(p)) ?? (parts[0] === "Creature" ? "Creature" : null);
}

function pumpOf(s: Params): Pump | null {
  const power = Number(s.AddPower);
  if (!power || !s.Affected || s.AffectedDefined) return null;
  // "Sliver.YouCtrl", "Creature.Sliver+YouCtrl", "Tribble", "Creature.ChosenType+Other+YouCtrl"
  // "Creature.YouCtrl,Planeswalker.YouCtrl" (Sorin): the creature part is what matters here.
  const alt = s.Affected.split(",").find((a) => /^Creature/.test(a)) ?? s.Affected.split(",")[0];
  const parts = alt.split(/[.+]/);
  const COLOR: Record<string, Color> = { White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" };
  const type = parts.find((p) => !["Creature", "YouCtrl", "Other", "attacking", "token", "nonToken"].includes(p) && !COLOR[p]) ?? "Creature";
  const color = parts.map((p) => COLOR[p]).find(Boolean);
  const tough = Number(s.AddToughness);
  return { affected: type, power, other: parts.includes("Other"), ...(tough ? { toughness: tough } : {}), ...(color ? { color } : {}) };
}

/** Build a card's model from its Forge script, starting from the oracle-text model for anything the script leaves out.
 *  `scriptOf` looks up another card's script: a prepare card's spell face is often "CopyFaceFrom:Reanimate". */
export function forgeModel(script: string, base: Model, produced: Color[] = [], opts: { chosenType?: string; scriptOf?: (name: string) => string | undefined } = {}): Model {
  const m = forgeFace(script, base, produced, opts);
  const { faces, mode } = parseScript(script);
  // Prepare cards: the second face is the spell, cast only as a copy while the creature is prepared.
  if (mode === "Prepare") {
    const altText = script.split(/^ALTERNATE\s*$/m)[1] ?? "";
    const from = /^CopyFaceFrom:(.+?)\s*$/m.exec(altText)?.[1];
    const faceText = from ? opts.scriptOf?.(from)?.split(/^ALTERNATE\s*$/m)[0] : altText;
    const f = faceText ? parseScript(faceText).faces[0] : undefined;
    if (f) {
      const cost = manaCostOf(f.manaCost);
      const prepBase: Model = {
        ...base, name: f.name, types: f.types.filter((t) => t === "Instant" || t === "Sorcery"), subtypes: [], power: 0, toughness: 0,
        colors: [...new Set(cost.pips.flat())].filter((c) => c !== "C") as Color[], mv: costValue(cost), backLand: null,
      };
      delete prepBase.alt;
      delete prepBase.prepare;
      delete prepBase.entersPrepared;
      m.prepare = forgeFace(faceText!, prepBase, produced, opts);
    } else m.ignored.push(`prepare spell${from ? ` (${from})` : ""} not found`);
  }
  // Double-faced cards (Fable): the back face, for when it transforms.
  if (mode === "DoubleFaced" && faces[1]) {
    const f = faces[1];
    const [pw, tg] = (f.pt ?? "0/0").split("/").map((x) => Number(x) || 0);
    const subs = f.types.filter((t) => !["Legendary", "Creature", "Artifact", "Enchantment", "Land", "Planeswalker", "Saga", "Basic", "Snow"].includes(t));
    const backBase: Model = { ...base, name: f.name, types: f.types.filter((t) => ["Creature", "Artifact", "Enchantment", "Land", "Planeswalker"].includes(t)), subtypes: subs, power: pw, toughness: tg, backLand: null };
    delete backBase.alt;
    m.back = forgeFace(script.split(/^ALTERNATE\s*$/m)[1], backBase, produced, opts);
  }
  // Adventure and omen cards: the second face is an instant or sorcery cast from hand instead of the permanent.
  if ((mode === "Adventure" || mode === "Omen") && faces[1]) {
    const f = faces[1];
    const cost = manaCostOf(f.manaCost);
    const altBase: Model = {
      ...base, name: f.name, types: f.types.filter((t) => t === "Instant" || t === "Sorcery"), subtypes: [], power: 0, toughness: 0,
      colors: [...new Set(cost.pips.flat())].filter((c) => c !== "C") as Color[], mv: costValue(cost), backLand: null,
    };
    delete altBase.alt;
    m.alt = forgeFace(script.split(/^ALTERNATE\s*$/m)[1], altBase, produced, opts);
    m.altKind = mode === "Adventure" ? "adventure" : "omen";
  }
  return m;
}

function forgeFace(script: string, base: Model, produced: Color[] = [], opts: { chosenType?: string } = {}): Model {
  const { faces, mode } = parseScript(script);
  const face = faces[0];
  if (!face) return base;
  const m: Model = {
    ...base,
    cost: manaCostOf(face.manaCost),
    land: null, backLand: null, mana: null,
    etb: [], spell: [], landfall: [], attack: [], attackYou: [], combatDamage: [], damageYou: [], creatureEnters: [], magecraft: [], upkeep: [], endStep: [],
    activated: [], extraLands: 0, landsFromGraveyard: false, landsFromTop: false, landsUntapped: false, reducers: [],
    noPermanents: false, extraTreasure: false, bigTreasure: false, cascade: false, haste: false, canAttack: true,
    hold: null, ignored: [], source: "forge", equippedAttack: [], pumps: [], notes: [],
  };
  delete m.grantsCascade;
  delete m.affinity;
  delete m.manaCascade;
  delete m.creatureEntersLimit;
  m.generic = true;
  m.staticFx = {};
  m.triggers = genericTriggers(face);
  m.statics = genericStatics(face);
  const kw = face.keywords;
  m.haste = kw.includes("Haste");
  m.cascade = kw.includes("Cascade");
  m.delve = kw.includes("Delve");
  m.doubleStrike = kw.includes("Double Strike");
  m.lifelink = kw.includes("Lifelink");
  m.kw = combatKeywords(kw);
  if (face.loyalty && /^\d+$/.test(face.loyalty)) m.loyalty = Number(face.loyalty);
  if (kw.some((k) => /^Buyback:Sac<1\/Land>/.test(k))) m.buybackSacLand = true;
  if (kw.includes("Defender")) m.canAttack = false;
  m.allTypes = kw.includes("Changeling") || undefined;
  for (const k of kw) {
    // "This creature enters prepared."
    const er = /^ETBReplacement:\w+:(\w+)/.exec(k);
    if (er && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[er[1]] ?? "")) m.entersPrepared = true;
  }
  // "This creature enters prepared" written as a replacement (Emeritus of Woe).
  for (const r of face.replacements) {
    if (r.Event === "Moved" && r.ValidCard === "Card.Self" && r.Destination === "Battlefield" && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) m.entersPrepared = true;
  }
  m.kws = kw;
  m.legendary = face.types.includes("Legendary") || undefined;
  m.flash = kw.includes("Flash") || undefined;
  m.convoke = kw.includes("Convoke") || undefined;
  m.improvise = kw.includes("Improvise") || undefined;
  m.rebound = kw.includes("Rebound") || undefined;
  m.dredge = Number(/^Dredge:(\d+)$/.exec(kw.find((k) => k.startsWith("Dredge:")) ?? "")?.[1]) || undefined;
  m.recover = undefined;
  const counters = kw.map((k) => /^etbCounter:P1P1:(\w+)/.exec(k)?.[1]).find(Boolean);
  m.etbCounters = counters && (/^\d+$/.test(counters) || readsAmount(face.svars[counters])) ? { n: counters, svars: face.svars } : undefined;
  m.etbXPower = kw.includes("etbCounter:P1P0:X") || undefined;
  const costOfKw = (name: string) => { const k = kw.find((x) => x.startsWith(`${name}:`)); return k ? forgeCost(k.slice(name.length + 1).split(":")[0]) : undefined; };
  m.cycling = costOfKw("Cycling")?.mana;
  m.recover = costOfKw("Recover")?.mana;
  m.ninjutsu = costOfKw("Ninjutsu")?.mana;
  m.reconfigure = costOfKw("Reconfigure")?.mana;
  const ward = costOfKw("Ward");
  m.ward = ward ? (ward.life ? { life: ward.life } : { mana: ward.mana }) : undefined;
  const ways = (["Offspring", "Kicker", "Strive", "Overload", "Evoke", "Warp", "Flashback", "Unearth", "Disturb"] as const).flatMap((name) => {
    const c = costOfKw(name);
    return c && !c.other ? [{ way: name.toLowerCase() as Way, cost: c.mana, ...(["Offspring", "Kicker", "Strive"].includes(name) ? { extra: true } : {}) }] : [];
  });
  if (kw.includes("Retrace")) ways.push({ way: "retrace", cost: m.cost });
  m.ways = ways.length ? ways : undefined;
  m.melee = kw.includes("Melee") || undefined;
  // "As an additional cost, sacrifice a creature or pay {3}{B}" (Eaten Alive), "blight 1 or pay {3}" (Bogslither's
  // Embrace): the mana is paid (the other choice isn't simulated, and is never cheaper here than it looks).
  const altExtra = kw.map((k) => /^AlternateAdditionalCost:[^:]+:([^:]+)$/.exec(k)?.[1]).find(Boolean);
  const altMana = altExtra ? forgeCost(altExtra) : undefined;
  const paysAlt = !!altMana && !altMana.other && !altMana.tap && costValue(altMana.mana) > 0;
  if (paysAlt) m.cost = { generic: m.cost.generic + altMana!.mana.generic, pips: [...m.cost.pips, ...altMana!.mana.pips], x: m.cost.x };
  const minor = [...new Set(kw.filter((k) => !playsKeyword(k) && !(m.etbCounters && k.startsWith("etbCounter:P1P1:")) && !(paysAlt && k.startsWith("AlternateAdditionalCost:"))).map((k) => k.split(":")[0].trim()))];
  if (minor.length) m.minor = minor;
  if (kw.some((k) => /^ETBReplacement:Copy:/.test(k))) m.ignored.push("enters as a copy of something");
  m.ascend = kw.includes("Ascend") || undefined;
  const enchants = kw.map((k) => /^Enchant:(Creature|Player)/.exec(k)?.[1]).find(Boolean);
  if (enchants) {
    m.aura = enchants === "Player" ? "player" : "creature";
    if (m.aura === "player" || face.svars.AttachAILogic === "Curse" || face.statics.some((s) => s.Goad === "True" || /Cant(Attack|Block)/.test(s.Mode ?? ""))) m.auraOpp = true;
  }
  const choice = Object.values(face.svars).map((v) => params(v)).find((p) => p.$api === "GenericChoice" && p.SetChosenMode);
  if (choice) m.chosenMode = (choice.Choices ?? "").split(",").find((c) => c === choice.AILogic) ?? (choice.Choices ?? "").split(",")[0];
  for (const k of kw) {
    const aff = /^Affinity:(\w+)/.exec(k);
    if (aff) m.affinity = aff[1].replace(/s$/, "").replace(/^Artifact$/, "artifact");
    // A Saga's chapter I happens as it enters; later chapters come after we stop counting a deck's start, so they're noted.
    const ch = /^Chapter:\d+:(.+)$/.exec(k);
    if (ch) {
      const [first, ...later] = ch[1].split(",");
      if (face.svars[first]) {
        const r = chain(params(face.svars[first]), face);
        m.etb.push(...r.effects);
        (m.staticFx!.etb ??= []).push(...r.effects);
        m.ignored.push(...r.ignored);
      }
      for (const c of later) {
        const r = face.svars[c] ? chain(params(face.svars[c]), face) : { effects: [], ignored: [c] };
        (m.chapters ??= []).push(r.effects);
        m.ignored.push(...r.ignored);
      }
    }
    const eq = /^Equip:(.+)$/.exec(k);
    if (eq) m.equip = forgeCost(eq[1].split(":")[0]).mana;
    const level3 = /^Class:3:[^:]+:\w+\$ (\w+)/.exec(k);
    if (level3) { const t = params(face.svars[level3[1]] ?? ""); m.ignored.push(`Level 3: ${(t.TriggerDescription ?? t.Description ?? level3[1]).replace(/CARDNAME|NICKNAME/g, "~")}`); }
    // Class level 2: "Class:2:2 G:AddStaticAbility$ SLandPlay"
    const cl = /^Class:2:([^:]+):AddStaticAbility\$ (\w+)/.exec(k);
    if (cl) {
      const st = params(face.svars[cl[2]] ?? "");
      if (st.AdjustLandPlays) m.activated.push({ label: `Level 2: ${st.Description ?? "an additional land each turn"}`, cost: forgeCost(cl[1]).mana, tap: false, sacSelf: false, effects: [], level: 2 });
      else m.ignored.push(`Level 2+: ${st.Description ?? cl[2]}`);
    }
  }

  if (face.types.includes("Land")) {
    m.land = landModel(face, produced);
    // A pathway: two land faces; pick one as it's played.
    if (mode === "Modal" && faces[1]?.types.includes("Land")) {
      const back = landModel(faces[1], produced);
      const front = m.land.ability?.out.flat() ?? [];
      const other = back.ability?.out.flat() ?? [];
      m.land.choose = [front, other];
      m.land.ability = { cost: 0, out: [[...new Set([...front, ...other])]] };
      m.land.colors = [...new Set([...front, ...other])];
    }
    m.role = "land";
    for (const t of face.triggers) {
      if (t.Mode !== "ChangesZone" || t.ValidCard !== "Card.Self" || t.Destination !== "Battlefield") continue;
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      if (r.effects.length && r.effects.every((e) => e.k === "gainLife")) m.etb.push(...r.effects);
    }
    for (const a of face.abilities) {
      if (["Mana", "ManaReflected", "ChangeZone"].includes(a.$api ?? "")) continue;
      // Skycoach Waypoint, Hexhaven Dueling Arena: "{3},{T}: target creature becomes prepared".
      const r = a.$kind === "AB" ? chain(a, face) : null;
      const c = forgeCost(a.Cost);
      if (r && r.effects.some((e) => e.k === "prepare") && !/attacked/i.test(a.ValidTgts ?? "")) m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: c.sacSelf, effects: r.effects });
      else m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"));
    }
    return finishForge(m);
  }
  if (mode === "Modal" && faces[1]?.types.includes("Land") && !face.types.includes("Land")) m.backLand = landModel(faces[1], produced);

  // Abilities: mana, spells, and activated ones worth using with spare mana.
  const mana: ManaAbility[] = [];
  for (const a of face.abilities) {
    if (a.$api === "Mana" || a.$api === "ManaReflected") {
      const ab = manaAbility(a, face);
      if (ab) mana.push(ab);
      if (a.SubAbility && /DelayedTrigger/.test(face.svars[a.SubAbility] ?? "") && /DigUntil/.test(Object.values(face.svars).join(" "))) m.manaCascade = true;
      continue;
    }
    if (a.$kind === "SP") {
      const c = forgeCost(a.Cost);
      const r = chain(a, face);
      if (c.discard) m.spell.push({ k: "discard", n: c.discard });
      if (c.sacLand) m.spell.push({ k: "sacLand" });
      const sacOf = /(?:^| )Sac<1\/([A-Za-z]+(?:;[A-Za-z]+)+)(?:\/[^>]*)?>/.exec(a.Cost ?? "");
      if (sacOf) m.spell.push({ k: "sacrifice", what: sacOf[1].split(";").join(","), cost: true });
      // An extra cost of sacrificing a creature (Ritual of the Machine) isn't paid here; hold it.
      if (c.sacCreature) m.hold ??= "needs a creature to sacrifice (not simulated)";
      m.spell.push(...r.effects);
      m.ignored.push(...r.ignored);
      m.hold ??= r.hold;
      continue;
    }
    if (a.$kind === "AB" && a.Planeswalker === "True") {
      // Loyalty abilities: "AddCounter<1/LOYALTY>" is +1, "SubCounter<2/LOYALTY>" is -2.
      const add = /AddCounter<(\d+)\/LOYALTY>/.exec(a.Cost ?? ""), sub = /SubCounter<(\d+)\/LOYALTY>/.exec(a.Cost ?? "");
      const r = chain(a, face);
      (m.loyaltyAbilities ??= []).push({ cost: add ? Number(add[1]) : sub ? -Number(sub[1]) : 0, effects: r.effects, label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~") });
      if (r.ignored.length) m.ignored.push(...r.ignored);
      continue;
    }
    // "Sacrifice a creature: ~ gets +N/+N until end of turn" (Nantuko Husk): a sacrifice outlet.
    if (a.$kind === "AB" && a.$api === "Pump" && /^Sac<1\/Creature>$/.test(a.Cost ?? "") && a.Defined === "Self") {
      m.sacOutlet = { power: Number((a.NumAtt ?? "0").replace("+", "")) || 0, toughness: Number((a.NumDef ?? "0").replace("+", "")) || 0 };
      continue;
    }
    if (a.$kind === "AB") {
      const c = forgeCost(a.Cost);
      const r = chain(a, face);
      if (a.$api === "Attach" && a.IsCurse && /OppCtrl|YouDontCtrl/.test(a.ValidTgts ?? "")) { m.curseEquip = c.mana; continue; }
      if (a.$api === "Regenerate" && !a.ValidTgts) { (m.regen ??= []).push({ cost: c.mana, ...(/SubCounter<1\/P1P1>/.test(a.Cost ?? "") ? { counter: true } : {}) }); continue; }
      // "{B}: ~ deals 1 damage to each creature and each player" (Pestilence); "{X}: ~ deals X damage to each creature
      // and each player. Spend only black mana on X." (Crypt Rats). Player.damageAll.
      if (a.$api === "DamageAll" && a.ValidCards === "Creature" && a.ValidPlayers === "Player" && !a.SubAbility) {
        if (a.NumDmg === "X" && a.Cost === "X" && a.XColor === "Black") { m.damageAll = { perX: true }; continue; }
        if (/^\d+$/.test(a.NumDmg ?? "") && !c.tap && !c.other && !c.sacSelf && costValue(c.mana) > 0) { m.damageAll = { cost: c.mana, n: Number(a.NumDmg) }; continue; }
      }
      // "Sacrifice a Rat" (Marrow-Gnawer): a creature of one type, as the script's AI hint confirms.
      let sacType: string | undefined;
      const st = /^Sac<1\/([A-Z][a-z]+)>$/.exec((a.Cost ?? "").split(" ").find((k) => k.startsWith("Sac<")) ?? "");
      if (c.other && st && new RegExp(`SacCost\\$Creature\\.${st[1]}\\b`).test(face.svars.AIPreference ?? "") && forgeCost((a.Cost ?? "").split(" ").filter((k) => !k.startsWith("Sac<")).join(" ")).other === false) {
        sacType = st[1];
        c.other = false;
        c.sacCreature = true;
      }
      if (c.other) { m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~")); continue; }
      // "Creatures your opponents control attack this turn if able" (Bident of Thassa): used on an opponent's turn.
      if (a.$api === "Effect" && !a.SubAbility && !a.Duration && !a.ValidTgts && !c.discard && !c.life && !c.sacSelf && !c.sacCreature) {
        const st = (a.StaticAbilities ?? "").split(",").map((k) => params(face.svars[k] ?? ""));
        if (st.length === 1 && st[0].Mode === "MustAttack" && st[0].ValidCreature === "Creature.OppCtrl" && !st[0].MustAttack) { m.forceAttack = c.mana; continue; }
      }
      if ((a.$api === "Pump" || a.$api === "Animate") && !c.discard && !c.life) {
        const fx = chain(a, face).effects;
        const makesCreature = a.$api !== "Animate" || (!a.ValidTgts && (a.Power != null || /Creature/.test(a.Types ?? "")));
        if (!makesCreature) { m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~")); continue; }
        if (fx.some((e) => e.k === "forge" || e.k === "pump")) {
          m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: c.sacSelf, sacCreature: c.sacCreature, effects: fx, use: a.$api === "Animate" ? "main" : "combat" });
          continue;
        }
      }
      if (!c.discard && !c.life && !/tapXType/.test(a.Cost ?? "") && r.effects.some((e) => e.k === "forge" && ["Fight", "Goad", "Reanimate", "Tap", "TapAll"].includes(e.api))) {
        m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: c.sacSelf, sacCreature: c.sacCreature, effects: r.effects, use: "interact" });
        continue;
      }
      // "{1}, {T}: ~ deals 1 damage to any target" (Acorn Catapult): removal that costs no card, used when worth it.
      if (!c.discard && !c.life && !c.sacSelf && !c.sacCreature && !c.sacTreasure && r.effects.length && r.effects.every((e) => e.k === "removal" && !e.all && !e.targets)) {
        m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME|NICKNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: false, sacCreature: false, effects: r.effects, use: "interact" });
        continue;
      }
      const tapsWell = (e: Effect) => e.k === "token" && ((m.power ?? 0) <= 1 || (typeof e.n === "string" && !!sacType));
      const useful = r.effects.some((e) => e.k === "fetch" || e.k === "tutor" || e.k === "draw" || e.k === "mill" || e.k === "surveil" || e.k === "prepare" || e.k === "impulse" || (e.k === "token" && !c.sacSelf && (!c.tap || !face.types.includes("Creature") || tapsWell(e))));
      // A cost of tapping other creatures (Harmonized Trio) isn't simulated: leave those abilities out.
      if (/tapXType/.test(a.Cost ?? "")) { m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~")); continue; }
      if (useful && !r.hold) m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: c.sacSelf, sacCreature: c.sacCreature, ...(sacType ? { sacType } : {}), ...(c.sacTreasure ? { sacTreasure: true } : {}), effects: r.effects });
      else m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"));
    }
  }
  m.mana = mergeMana(mana);
  const gapsBefore = m.ignored.length; // what the slot readers below leave out is recomputed from the interpreter's view

  for (const t of face.triggers) {
    if (t.Mode === "ChangesZone" && t.ValidCard === "Card.Self" && t.Origin === "Battlefield" && t.Destination === "Graveyard") {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.dies ??= []).push(...r.effects);
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    if (t.Metalcraft) { m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~")); continue; }
    if (t.Mode === "LifeGained" && t.ValidPlayer === "You") {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.lifeGained ??= []).push(...r.effects);
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    // Pious Evangel: "whenever ~ or another creature you control enters".
    if (t.Mode === "ChangesZone" && t.Destination === "Battlefield" && t.ValidCard === "Card.Self,Creature.Other+YouCtrl") {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      m.etb.push(...r.effects);
      m.creatureEnters.push(...r.effects);
      continue;
    }
    // Codie, Ravenous Codex: "whenever you cast a prepared spell, copy it".
    if (t.Mode === "SpellCast" && /prepared/i.test(t.ValidCard ?? "") && /CopySpellAbility/.test(face.svars[t.Execute ?? ""] ?? "")) {
      m.copyPrepared = true;
      continue;
    }
    // Prism Ring, Staff of the Sun Magus, Tablet of the Guilds: whenever you cast a spell of a colour.
    if ((t.Mode === "SpellCast" || t.Mode === "SpellCastOrCopy") && !/Instant,Sorcery/.test(t.ValidCard ?? "") && (!t.ValidActivatingPlayer || t.ValidActivatingPlayer === "You")) {
      const col = /^Card\.(White|Blue|Black|Red|Green)$/.exec(t.ValidCard ?? "");
      const chosen = /^Card\.(AnyChosenColor|ChosenColor)$/.test(t.ValidCard ?? "");
      if (/^Creature(\.ChosenType)?$/.test(t.ValidCard ?? "")) {
        const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
        (m.castTriggers ??= []).push({ creature: true, ...(/ChosenType/.test(t.ValidCard!) ? { subtype: opts.chosenType ?? "chosen" } : {}), effects: r.effects });
        if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
        continue;
      }
      if (col || chosen || t.ValidCard === "Card") {
        const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
        const color = col ? ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, Color>)[col[1]] : chosen ? "chosen" as const : undefined;
        (m.castTriggers ??= []).push({ color, effects: r.effects });
        if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
        continue;
      }
    }
    // The Gitrog Monster: "whenever one or more land cards are put into your graveyard from anywhere".
    if (t.Mode === "ChangesZoneAll" && t.Destination === "Graveyard" && /^Land\.YouOwn/.test(t.ValidCards ?? "")) {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.landToYard ??= []).push(...r.effects);
      continue;
    }
    // Leaving the battlefield (Thragtusk's Beast; Oblivion Ring gives back what it exiled).
    if (t.Mode === "ChangesZone" && t.ValidCard === "Card.Self" && t.Origin === "Battlefield" && t.Destination !== "Battlefield") {
      const sv = face.svars[t.Execute ?? ""] ?? "";
      if (/ExiledWith/.test(sv)) { m.holdsExiled = true; continue; }
      const r = chain(params(sv), face);
      (m.leaves ??= []).push(...r.effects);
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    // "At the beginning of the end step, sacrifice ~" (Ball Lightning).
    if (t.Mode === "Phase" && t.Phase === "End of Turn" && (!t.ValidPlayer || t.ValidPlayer === "You")) {
      const ex = params(face.svars[t.Execute ?? ""] ?? "");
      if (ex.$api === "Sacrifice" && (ex.SacValid === "Self" || ex.Defined === "Self")) { m.sacAtEnd = true; continue; }
    }
    // "Whenever you attack, up to one target attacking creature can't be blocked this turn" (Alora).
    if ((t.Mode === "AttackersDeclared" || t.Mode === "AttackersDeclaredOneTarget") && t.AttackingPlayer === "You" && /CantBlockBy/.test(Object.values(face.svars).join(" ")) && /Creature\.attacking/.test(face.svars[t.Execute ?? ""] ?? "")) {
      m.attackUnblockable = true;
      continue;
    }
    // "Whenever ~ or another creature you control dies" (Zulaport Cutthroat): its own death and the others'.
    if (t.Mode === "ChangesZone" && t.Origin === "Battlefield" && t.Destination === "Graveyard" && /^Card\.Self,Creature\.(Other\+YouCtrl|YouCtrl\+Other)$/.test(t.ValidCard ?? "")) {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.dies ??= []).push(...r.effects);
      (m.tableTriggers ??= []).push({ on: "dies", who: "you", types: ["Creature"], other: true, effects: r.effects, label: (t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~") });
      continue;
    }
    if (t.Mode === "DamageDealtOnce" && /^(\w+)\.inZoneBattlefield$/.test(t.ValidSource ?? "") && /GainLife/.test(face.svars[t.Execute ?? ""] ?? "")) {
      m.grantLifelink = /^(\w+)\./.exec(t.ValidSource!)![1];
      continue;
    }
    // Whenever ~ is dealt damage (Hornet Nest).
    if ((t.Mode === "DamageDone" || t.Mode === "DamageDoneOnce") && t.ValidTarget === "Card.Self") {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.damaged ??= []).push(...r.effects.map((e) => ("n" in e && e.n === "power" ? { ...e, n: "damage" } as Effect : e)));
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    // Landfall from the graveyard: Bloodghast returns.
    if (t.Mode === "ChangesZone" && t.Destination === "Battlefield" && /^Land\.YouCtrl/.test(t.ValidCard ?? "") && t.TriggerZones === "Graveyard") {
      const ex = params(face.svars[t.Execute ?? ""] ?? "");
      if (ex.$api === "ChangeZone" && ex.Origin === "Graveyard" && ex.Destination === "Battlefield") { m.graveyardLandfall = true; continue; }
    }
    // Whenever a Forest (a land of a type) you control enters (Titania, Nature's Force).
    const typed = t.Mode === "ChangesZone" && t.Destination === "Battlefield" && /^(Plains|Island|Swamp|Mountain|Forest)\.YouCtrl$/.exec(t.ValidCard ?? "");
    if (typed) {
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.landfallIf ??= []).push({ types: [typed[1]], effects: r.effects });
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    // Creature cards milled: one onto the battlefield (Colossal Grave-Reaver).
    if (t.Mode === "ChangesZoneAll" && t.Origin === "Library" && t.Destination === "Graveyard" && /^Creature\.YouOwn/.test(t.ValidCards ?? "")) { m.reanimateMilled = true; continue; }
    // Whenever a creature you control (of some types) attacks (Hellrider, Fumulus).
    const ally = t.Mode === "Attacks" && /^((Creature|[A-Z][a-z]+)\.YouCtrl,?)+$/.test(t.ValidCard ?? "");
    if (ally) {
      const types = (t.ValidCard ?? "").split(",").map((x) => x.split(".")[0]).filter((x) => x !== "Creature");
      if (types.length) m.allyAttacksTypes = types;
      const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
      (m.allyAttacks ??= []).push(...r.effects);
      if (r.ignored.length || !r.effects.length) m.ignored.push((t.TriggerDescription ?? "").replace(/CARDNAME|NICKNAME/g, "~"));
      continue;
    }
    const tt = tableTrigger(t, face);
    if (tt) { (m.tableTriggers ??= []).push(tt); continue; }
    const slot = triggerSlot(t);
    const desc = (t.TriggerDescription ?? t.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (!slot) { m.ignored.push(desc); continue; }
    const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
    // "Becomes prepared if two or more creatures died this turn": a trigger condition the simulator can't check.
    // (Only "if it isn't prepared" is safe to drop: preparing a prepared creature does nothing.)
    const condition = Object.keys(t).some((k) => /^(IsPresent|CheckSVar|Condition)/.test(k)) && !/IsPrepared/.test(t.CheckSVar ?? "");
    if (condition && r.effects.some((e) => e.k === "prepare")) { r.effects = r.effects.filter((e) => e.k !== "prepare"); r.ignored.push(desc); }
    // "If you control five or more lands" (Scute Mob): checked when it triggers.
    if (t.IsPresent && /^(GE|LE|EQ|GT|LT)\d+$/.test(t.PresentCompare ?? "GE1") && r.effects.length) r.effects = [{ k: "if", count: `Count$Valid ${t.IsPresent}`, cmp: t.PresentCompare ?? "GE1", then: r.effects }];
    if (t.FirstAttack || t.FirstCombat) r.effects = r.effects.map((e) => (e.k === "untap" || e.k === "extraCombat" ? { ...e, first: true } : e));
    if (!m[slot]) (m as unknown as Record<string, Effect[]>)[slot] = [];
    (m[slot] as Effect[]).push(...(slot === "equippedHit" ? r.effects.map((e) => ("n" in e && e.n === "power" ? { ...e, n: "damage" } as Effect : e)) : r.effects));
    if (r.ignored.length || !r.effects.length) m.ignored.push(desc);
    if (slot === "creatureEnters" && /ResolvedThisTurn/.test(JSON.stringify(face.svars))) m.creatureEntersLimit = 2;
  }

  for (const s of face.statics) {
    const desc = (s.Description ?? s.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (s.Mode === "Continuous" && s.AddKeyword === "Improvise") { m.grantImprovise = true; continue; }
    if (s.Mode === "CastWithFlash") continue; // (Player.hasFlash)
    if (s.Mode === "Continuous" && s.Affected === "Land.YouCtrl" && /^(AllBasicLandType|Plains & Island & Swamp & Mountain & Forest)$/.test(s.AddType ?? "")) { m.landsEveryType = true; continue; }
    if (s.Mode === "Continuous" && s.Goad === "True" && s.Affected) {
      m.goad = { affected: affectedType(s.Affected.replace(/powerLT\w+/, "")) || "Creature", ...(/OppCtrl/.test(s.Affected) ? { oppOnly: true } : {}), ...(/powerLT/.test(s.Affected) ? { powerBelow: true } : {}) };
      if (!s.AddPower) continue;
    }
    if (s.Mode === "Continuous" && s.AddTrigger && /IsCommander/.test(s.Affected ?? "") && /Mode\$ Phase \| Phase\$ Upkeep/.test(face.svars[s.AddTrigger] ?? "")) { m.commanderImpulse = true; continue; }
    if (s.Mode === "OptionalAttackCost" && /^Exert/.test(s.Cost ?? "") && s.Trigger && face.svars[s.Trigger]) { m.exert = chain(params(face.svars[s.Trigger]), face).effects; continue; }
    if (s.Mode === "Continuous" && (s.AddAbility || s.AddTrigger || s.AddStaticAbility || /^[A-Z]\w*$/.test(s.AddPower ?? "")) && s.Affected && !s.AffectedDefined) {
      const type = affectedType(s.Affected);
      const ab = s.AddAbility ? params(face.svars[s.AddAbility] ?? "") : null;
      const tr = s.AddTrigger ? params(face.svars[s.AddTrigger] ?? "") : null;
      const st = s.AddStaticAbility ? params(face.svars[s.AddStaticAbility] ?? "") : null;
      const per = s.AddPower && face.svars[s.AddPower] ? /^(Count\$Valid \w+)(\/Minus\.1)?$/.exec(face.svars[s.AddPower]) : null;
      if (type && ab?.$api === "Mana" && /Any/.test(ab.Produced ?? "") && /(^| )T( |$)/.test(ab.Cost ?? "")) { (m.grantMana ??= []).push(type); continue; }
      if (type && ab?.$api === "Regenerate") { (m.regen ??= []).push({ affected: type, cost: forgeCost(ab.Cost).mana }); continue; }
      if (type && (tr?.Mode === "DamageDoneOnce" || tr?.Mode === "DamageDone") && tr.ValidTarget === "Card.Self") {
        const r = chain(params(face.svars[tr.Execute ?? ""] ?? ""), face);
        (m.grantDamaged ??= []).push({ affected: type, effects: r.effects.map((e) => ("n" in e && e.n === "power" ? { ...e, n: "damage" } as Effect : e)) });
        continue;
      }
      if (type && tr?.Mode === "ChangesZone" && tr.Destination === "Battlefield" && tr.ValidCard === "Card.Self") {
        const r = chain(params(face.svars[tr.Execute ?? ""] ?? ""), face);
        (m.grantEtb ??= []).push({ affected: type, effects: r.effects });
        if (r.ignored.length || !r.effects.length) m.ignored.push(desc);
        continue;
      }
      if (type && st && st.AffectedDefined === "Self" && /^\d+$/.test(st.AddPower ?? "")) {
        const land = /^(\w+)\.YouCtrl$/.exec(st.IsPresent ?? "")?.[1];
        (m.pumps ??= []).push({ affected: type, power: Number(st.AddPower), toughness: Number(st.AddToughness ?? 0), other: false, ...(land ? { ifControl: land } : {}) });
        continue;
      }
      if (type && per) { (m.pumps ??= []).push({ affected: type, power: 0, other: false, perCount: per[1] }); continue; }
    }
    if (s.Mode === "Continuous") {
      if (s.Affected === "You" && s.SetMaxHandSize === "Unlimited") { m.noMaxHand = true; continue; }
      if (s.AffectedDefined === "Self" && s.AddKeyword === "Haste" && /LowestLifeTotal/.test(face.svars[s.CheckSVar ?? ""] ?? "") && /^LE(\d+)$/.test(s.SVarCompare ?? "")) { m.hasteIfOppLife = Number(/^LE(\d+)$/.exec(s.SVarCompare!)![1]); continue; }
      if (/^Land\.YouCtrl$/.test(s.Affected ?? "") && s.AddAbility && /Produced\$ Any/.test(face.svars[s.AddAbility] ?? "")) { m.landsAnyColor = true; continue; }
      if (s.AdjustLandPlays && s.Affected === "You") { m.extraLands += Number(s.AdjustLandPlays); continue; }
      // Insect spells from the graveyard (Zask), Forests from the graveyard (Titania).
      if (s.MayPlay === "True" && s.AffectedZone === "Graveyard") {
        const parts = (s.Affected ?? "").split(",").map((x) => x.split(".")[0]);
        const crit = parts.filter((x) => /^[A-Z][a-z]+$/.test(x) && !["Land", "Card", "Permanent", "Creature", "Instant", "Sorcery", ...BASIC_TYPES].includes(x));
        if (crit.length) m.castFromYard = crit;
        const basics = parts.filter((x) => (BASIC_TYPES as readonly string[]).includes(x));
        if (basics.length && !parts.includes("Land")) { m.yardLandTypes = basics; continue; }
        if (crit.length && parts.includes("Land")) { m.landsFromGraveyard = true; continue; }
      }
      if (s.MayPlay === "True" && s.AffectedZone === "Graveyard" && /(^|,)Land[.,]|^Land$/.test(s.Affected ?? "")) {
        m.landsFromGraveyard = true;
        if (/Insect|Creature/.test(s.Affected ?? "")) m.ignored.push(desc);
        continue;
      }
      if (s.MayPlay === "True" && /TopLibrary/.test(s.Affected ?? "") && /^Land/.test(s.Affected ?? "")) { m.landsFromTop = true; continue; }
      if (/TopLibrary/.test(s.Affected ?? "") && s.MayLookAt) continue;
      if (/Treasure/.test(s.Affected ?? "") && s.AddAbility && /Amount\$ 2/.test(face.svars[s.AddAbility] ?? "")) { m.bigTreasure = true; continue; }
      if (s.AddKeyword === "Cascade" && s.AffectedZone === "Stack") { m.grantsCascade = (s.Affected ?? "").split(/[.+]/)[1] ?? "Sliver"; continue; }
      if (s.AffectedDefined === "Equipped") {
        if (s.AddPower) m.equipPower = Number(s.AddPower) || 0;
        if (s.AddTrigger && face.svars[s.AddTrigger]) {
          // Attack and combat-damage triggers come to the same thing here: nothing blocks.
          const t = params(face.svars[s.AddTrigger]);
          const fx = chain(params(face.svars[t.Execute ?? ""] ?? ""), face).effects;
          if (t.Mode === "Attacks") m.equippedAttack!.push(...fx);
          else if (t.Mode === "DamageDone" && t.CombatDamage === "True") {
            const hit = fx.map((e) => ("n" in e && e.n === "power" ? { ...e, n: "damage" } as Effect : e));
            (m.equippedHit ??= []).push(...hit);
          }
          else m.ignored.push(desc);
        }
        if (s.AddKeyword) m.equipKeywords = s.AddKeyword.split(" & ");
        if (!s.AddPower && !s.AddTrigger && !s.AddKeyword) m.ignored.push(desc);
        else if (s.AddKeyword && !s.AddKeyword.split(" & ").every((k) => /^(Double Strike|Haste|Lifelink|Trample|Deathtouch|Flying|First Strike|Vigilance|Menace|Indestructible|Hexproof|Reach)$/.test(k))) m.ignored.push(desc);
        continue;
      }
      if (s.CharacteristicDefining === "True" && s.SetPower && /^Count\$Valid /.test(face.svars[s.SetPower] ?? "")) { m.powerFrom = face.svars[s.SetPower]; continue; }
      if (s.AffectedDefined === "Self" && s.AddPower && /^Count\$Valid /.test(face.svars[s.AddPower] ?? "")) { m.powerFrom = `+${face.svars[s.AddPower]}`; continue; }
      const KW = /^(Double Strike|Haste|Lifelink|Flying|First Strike|Trample|Menace|Vigilance|Deathtouch|Reach|Indestructible|Hexproof|Shroud|Poisonous:\d+)$/;
      const pump = pumpOf(s) ?? (s.AddKeyword && s.AddKeyword.split(" & ").some((k) => KW.test(k)) && s.Affected && !s.AffectedDefined ? { ...pumpOf({ ...s, AddPower: "0.0001" })!, power: 0 } : null);
      if (pump) {
        if (pump.affected === "ChosenType") pump.affected = opts.chosenType ?? "ChosenType";
        if (s.AddKeyword) pump.keywords = s.AddKeyword.split(" & ");
        m.pumps!.push(pump);
        if (s.AddTrigger || (s.AddKeyword && !s.AddKeyword.split(" & ").every((k) => KW.test(k)))) m.ignored.push(desc);
        continue;
      }
      m.ignored.push(desc);
      continue;
    }
    if (s.Mode === "ReduceCost" && (s.Activator ?? "You") === "You" && (s.Type ?? "Spell") === "Spell" && s.ValidCard !== "Card.Self" && !s.ValidSpell && !s.ValidTarget && (s.IgnoreGeneric || /^\d+$/.test(s.Amount ?? "1"))) {
      const valid = s.ValidCard ?? "";
      const red: Reducer = { amount: s.IgnoreGeneric ? 0 : Number(s.Amount ?? 1), creature: /^Creature/.test(valid) };
      if (/ChosenType/.test(valid)) red.subtype = opts.chosenType ?? "chosen";
      const c = /\.(White|Blue|Black|Red|Green)/.exec(valid);
      if (c) red.color = ({ White: "W", Blue: "U", Black: "B", Red: "R", Green: "G" } as Record<string, Color>)[c[1]];
      if (s.Color && /W U B R G/.test(s.Color)) red.colored = true;
      m.reducers.push(red);
      continue;
    }
    if (s.Mode === "CantBeCast" && s.ValidCard === "Permanent" && s.Caster === "You") { m.noPermanents = true; continue; }
    if (/CantAttack/.test(s.Mode ?? "") && s.ValidCard === "Card.Self" && !s.Target) { m.canAttack = false; continue; }
    if (s.Mode === "CantAttack" && s.ValidCard === "Card.Self" && /attackedBySourceThisTurn/.test(s.Target ?? "")) { m.noRepeatTarget = true; continue; }
    if (s.Mode === "CantBlock" && s.ValidCard === "Card.Self") { m.cantBlock = true; continue; }
    if (s.Mode === "AttackRestrict" && s.ValidDefender === "You" && /^\d+$/.test(s.MaxAttackers ?? "")) { m.maxAttackersAtYou = Number(s.MaxAttackers); continue; }
    if (s.Mode === "AttackRestrict" && !s.ValidDefender && /^\d+$/.test(s.MaxAttackers ?? "")) { m.maxAttackers = Number(s.MaxAttackers); continue; }
    if (s.Mode === "BlockRestrict" && /^\d+$/.test(s.MaxBlockers ?? "")) { m.maxBlockers = Number(s.MaxBlockers); continue; }
    if (s.Mode === "Continuous" && s.AffectedDefined === "Self" && s.AddKeyword === "Haste" && /LowestLifeTotal/.test(face.svars[s.CheckSVar ?? ""] ?? "") && /^LE(\d+)$/.test(s.SVarCompare ?? "")) { m.hasteIfOppLife = Number(/^LE(\d+)$/.exec(s.SVarCompare!)![1]); continue; }
    if (s.Mode === "CantAttackUnless" && s.Target === "You" && /^\d+$/.test(s.Cost ?? "")) { m.attackTax = Number(s.Cost); continue; }
    const ev = s.Mode === "CantBlockBy" && /^Creature\.(\w+)$/.exec(s.ValidAttacker ?? "");
    if (ev && s.ValidBlocker === `Creature.non${ev[1]}`) { m.evasion = ev[1]; continue; }

    if (s.Mode === "Panharmonicon" && /Land/.test(s.ValidCause ?? "")) { m.landTriggersTwice = true; continue; }
    if (s.Mode === "ReduceCost" && s.ValidCard === "Card.Self" && /^Count\$Valid /.test(face.svars[s.Amount ?? ""] ?? "")) { m.selfReduce = face.svars[s.Amount!]; continue; }
    if (s.Mode === "RaiseCost" && s.Activator === "Opponent" && (s.Type ?? "Spell") === "Spell" && !s.ValidCard && /^\d+$/.test(s.Amount ?? "1")) { m.taxOpp = Number(s.Amount ?? 1); continue; }
    m.ignored.push(desc);
  }

  const gapsStatics = m.ignored.length;
  for (const r of face.replacements) {
    const desc = (r.Description ?? r.Event ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (r.Event === "Moved" && /^Land\.YouCtrl/.test(r.ValidCard ?? "") && /Untap/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) { m.landsUntapped = true; continue; }
    if (r.Event === "DamageDone" && r.ValidTarget === "Opponent" && !r.IsCombat && /^Card(,Emblem)?$/.test(r.ValidSource ?? "Card") && /Twice/.test(face.svars.X ?? "")) { m.doubleToOpp = true; continue; }
    if (r.Event === "CreateToken" && r.ValidToken === "Treasure") { m.extraTreasure = true; continue; }
    if (r.Event === "Counter" && r.ValidCard === "Card.Self" && r.Layer === "CantHappen") { m.uncounterable = true; continue; }
    if (r.Event === "Counter" && /^Spell\.(\w+)$/.test(r.ValidSA ?? "") && r.Layer === "CantHappen") { m.protectsType = /^Spell\.(\w+)$/.exec(r.ValidSA!)![1]; continue; }
    if (r.Event === "DamageDone" && r.ValidSource === "Creature.EquippedBy" && r.IsCombat && /Twice/.test(face.svars[face.svars[r.ReplaceWith ?? ""] ? "X" : ""] ?? "")) { m.doubleDamage = true; continue; }
    if (r.Event === "DamageDone" && r.ValidTarget === "Creature.EquippedBy") continue; // the Flail's downside, left out
    if (r.Event === "DamageDone" && /^Creature\.YouCtrl\+Other$/.test(r.ValidTarget ?? "") && r.PreventionEffect) { m.preventOthers = true; continue; }
    if (r.Event === "Moved" && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) continue; // enters prepared (above)
    // "If a creature an opponent controls would die, exile it instead" (Vren).
    if (r.Event === "Moved" && r.Origin === "Battlefield" && r.Destination === "Graveyard" && /^Creature/.test(r.ValidCard ?? "") && !unreadTerms(r.ValidCard).length
      && /^DB\$ ChangeZone\b.*Destination\$ Exile/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) { m.diesToExile = r.ValidCard; continue; }
    m.ignored.push(desc);
  }

  // Charms, and spells the script describes in ways not read here: use what the oracle reader made of them.
  const sp = face.abilities.find((a) => a.$kind === "SP");
  const theft = [...m.spell, ...m.etb].some((e) => e.k === "steal" || e.k === "copyOpp");
  if (sp && !theft && ((sp.$api === "Charm" && !m.spell.some((e) => e.k === "modes")) || (!m.spell.length && !m.hold && base.spell.length))) {
    m.spell = base.spell;
    m.hold = base.hold;
    m.notes!.push("spell read from its oracle text");
  }
  // Keep the oracle reader's reasons for holding cards it understood better (charms, auras on opponents' creatures,
  // instants that only react).
  if (!m.hold && base.hold && !theft) m.hold = base.hold;
  if (theft && m.hold === "needs an opponent's permanent to target") m.hold = null;
  if (!m.hold && m.types.includes("Instant") && !m.spell.length) m.hold = "reactive instant";
  // "Until end of turn, target creature gains 'When this creature dies, return it to the battlefield'" (Undying Malice,
  // Feign Death, Supernatural Stamina, Malakir Rebirth): kept for our creature, cast in response to what would kill it
  // (Player.trySave). Supernatural Stamina's +2/+0 is left out.
  const ret = m.spell.map((e) => (e.k === "forge" && e.api === "Animate" ? diesReturn(e.p, face) : null)).find(Boolean);
  if (ret && m.types.includes("Instant")) {
    m.spell = [ret, ...m.spell.filter((e) => e.k !== "forge")];
    m.hold = "kept to save a creature of ours from dying";
  }
  // A permanent with Pestilence's ability is cast whatever the oracle reader thought; using it is Player.damageAll.
  if (m.damageAll && !m.types.includes("Instant") && !m.types.includes("Sorcery")) m.hold = null;
  if (face.triggers.some((t) => noCreaturesSac(t, face))) m.sacIfNoCreatures = true;
  // Mirror of Life Trapping (Player.mirrorTrap).
  const mirror = face.triggers.find((t) => mirrorTrigger(t, face));
  if (mirror) { m.mirror = true; m.triggers = m.triggers?.filter((t) => !(t.mode === mirror.Mode && t.p.Execute === mirror.Execute)); }
  // "If ~ is in your opening hand, you may begin the game with it on the battlefield" (Leyline of Anticipation).
  if (kw.some((k) => /^MayEffectFromOpeningHand:(\w+)$/.test(k) && /^DB\$ ChangeZone \| Defined\$ Self \| Origin\$ Hand \| Destination\$ Battlefield/.test(face.svars[k.split(":")[1]] ?? ""))) {
    m.leyline = true;
    if (m.minor) { m.minor = m.minor.filter((k) => k !== "MayEffectFromOpeningHand"); if (!m.minor.length) m.minor = undefined; }
  }
  // Kaya's Ghostform: "when enchanted permanent dies or is put into exile, return that card to the battlefield".
  const ghost = face.triggers.find((t) => attachedReturn(t, face));
  if (ghost) {
    m.returnsAttached = { exile: /Exile/.test(ghost.Destination ?? "") };
    m.triggers = m.triggers?.filter((t) => !(t.mode === ghost.Mode && t.p.Execute === ghost.Execute));
  }
  // Triggers and statics are run by the interpreter: list what it can't run, not what the slot readers didn't read.
  m.ignored = [...m.ignored.slice(0, gapsBefore), ...interpreterGaps(face, new Set(m.ignored.slice(gapsBefore, gapsStatics))), ...m.ignored.slice(gapsStatics)];
  // Copies of our own creatures are cast when there's one to copy (Player.castable).
  if (m.spell.some((e) => e.k === "copyCreature")) m.hold = null;
  if (m.curseEquip) m.hold = null;
  if (m.aura && m.generic) m.hold = null; // cast when there's something to put it on (Player.held)
  // A permanent that only targets with its activated abilities (Maeve's goad, Acorn Catapult) is cast anyway: the
  // abilities wait for something to target.
  if (m.hold === "needs an opponent's permanent to target" && !m.types.includes("Instant") && !m.types.includes("Sorcery") && !m.aura && m.activated.some((a) => a.use === "interact") && !interactive(m)) m.hold = null;
  for (const es of [m.spell, ...m.activated.map((a) => a.effects), ...(m.loyaltyAbilities ?? []).map((a) => a.effects)]) {
    const un = unreadIn(es, face);
    if (un.length) m.ignored.push(`part of its effect (not read: ${[...new Set(un)].join(", ")})`);
  }
  if (face.abilities.some((a) => a.$api === "ManaReflected")) m.notes!.push("its mana is any colour (it really depends on what lands are around)");
  return finishForge(m);
}

function finishForge(m: Model): Model {
  // An effect without text is only known by its script name ("RepeatEach"): say so in words, unless the rest does.
  const worded = m.ignored.filter((l) => l && l.length > 2 && !/^[A-Z][A-Za-z]+$/.test(l));
  m.ignored = [...new Set(worded.length || !m.ignored.some((l) => l && l.length > 2) ? worded : ["part of its effect"])];
  if (m.role !== "land") {
    const all = [...m.etb, ...m.spell, ...m.landfall, ...m.attack, ...m.attackYou, ...m.combatDamage, ...m.damageYou, ...(m.equippedAttack ?? [])];
    const ramp = !!m.mana || m.extraLands > 0 || m.landsUntapped || m.reducers.length > 0 ||
      all.some((e) => (e.k === "fetch" && e.dest !== "hand") || (e.k === "steal" && e.until === "permanent") || e.k === "copyOpp" || e.k === "treasure" || e.k === "gold" || e.k === "mana" || e.k === "lander" || e.k === "landsFromGraveyard") ||
      m.activated.some((a) => a.effects.some((e) => e.k === "fetch" && e.dest !== "hand") || a.level);
    const draw = [...m.etb, ...m.spell].some((e) => e.k === "draw" || e.k === "fetch" || e.k === "tutor");
    m.role = ramp ? "ramp" : draw ? "draw" : "other";
  }
  return m;
}

export { COLORS };
