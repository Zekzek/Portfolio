// Card models read from Forge's rules scripts (https://github.com/Card-Forge/forge, GPL-3.0;
// cached by MTG/DeckSite/tools/forge_scripts.py). A script spells out each ability's cost, what it does and
// when it triggers, so this is exact where the oracle-text reader had to guess. Whatever isn't recognised is
// listed in `ignored`, and anything the script doesn't cover falls back to the oracle-text model.
import { ANY, costValue, type Color, type Cost, type ManaAbility } from "./mana.ts";
import { BASIC_TYPES, type Activated, type Amount, type CardFilter, type Effect, type EntersTapped, type LandFilter, type LandModel, type Model, type Opp, type Pump, type Reducer } from "./tagger.ts";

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
export function forgeCost(text: string | undefined): { mana: Cost; tap: boolean; sacSelf: boolean; sacLand: boolean; sacCreature: boolean; discard: number; life: number } {
  const mana: Cost = { generic: 0, pips: [], x: 0 };
  const out = { mana, tap: false, sacSelf: false, sacLand: false, sacCreature: false, discard: 0, life: 0 };
  for (const tok of (text ?? "").split(" ").filter(Boolean)) {
    if (tok === "T") out.tap = true;
    else if (/^\d+$/.test(tok)) mana.generic += Number(tok);
    else if (tok === "X") mana.x++;
    else if (/^Sac<1\/(CARDNAME|NICKNAME)/.test(tok)) out.sacSelf = true;
    else if (/^Sac<1\/Land/.test(tok)) out.sacLand = true;
    else if (/^Sac<1\/Creature/.test(tok)) out.sacCreature = true;
    else if (/^Discard<(\d+)/.test(tok)) out.discard += Number(/^Discard<(\d+)/.exec(tok)![1]);
    else if (/^PayLife<(\d+)>/.test(tok)) out.life += Number(/^PayLife<(\d+)>/.exec(tok)![1]);
    else if (/^[WUBRGC]+$/.test(tok) || /^[WUBRG]P$/.test(tok) || /^2[WUBRG]$/.test(tok)) {
      // "G" one pip, "BG" one hybrid pip, "GP" Phyrexian, "2W" two-or-white.
      const colors = tok.replace(/^2/, "").replace(/P$/, "").split("") as Color[];
      mana.pips.push(colors);
    }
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
    const [base, ...props] = p.split(/[.+]/);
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
function amount(v: string | undefined, face: Face, fallback = 1): Amount {
  if (v == null || v === "") return fallback;
  if (/^\d+$/.test(v)) return Number(v);
  const sv = face.svars[v];
  if (sv && /^Count\$(Valid|ValidHand|ValidGraveyard) /.test(sv)) return sv;
  if (sv && /^TriggerCount\$DamageAmount/.test(sv)) return "power";
  if (sv && /^Number\$(\d+)/.test(sv)) return Number(/^Number\$(\d+)/.exec(sv)![1]);
  return `?${v}`;
}

/** "c_a_treasure_sac", "g_1_1_insect", "w_1_1_tribble_noblock" -> what the engine makes. */
function token(script: string, n: Amount, tapped: boolean): Effect | null {
  if (/treasure/.test(script)) return { k: "treasure", n, tapped };
  if (/gold/.test(script)) return { k: "gold", n };
  if (/lander/.test(script)) return { k: "lander", n: typeof n === "number" ? n : 1 };
  if (/heartwood/.test(script)) return { k: "rock", n, name: "Heartwood", out: [["R", "G"]] }; // Soul Tether's artifact: {T}: add R or G
  const m = /^[wubrgc]+_(\d+)_(\d+)_(?:[a-z]+_)*?([a-z]+)(?:_|$)/.exec(script);
  if (m) {
    // The creature type is the first word after the P/T that isn't a keyword or ability tag.
    const words = script.split("_").slice(3).filter((w) => !["flying", "deathtouch", "haste", "noblock", "vigilance", "trample", "lifelink", "reach", "menace", "sac", "a", "e"].includes(w));
    const type = (words[0] ?? "creature").replace(/^./, (c) => c.toUpperCase());
    return { k: "token", n, power: Number(m[1]), toughness: Number(m[2]), type, tapped };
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

const HARMLESS = new Set(["Cleanup", "GainLife", "LoseLife", "ChooseType", "ChooseColor", "StoreSVar", "Reveal", "RearrangeTopOfLibrary", "Scry", "Shuffle"]);

function step(p: Params, face: Face, seen: Set<string>): Read {
  const out: Read = { effects: [], ignored: [], hold: null };
  const api = p.$api;
  const desc = (p.SpellDescription ?? p.StackDescription ?? api ?? "").replace(/CARDNAME|NICKNAME/g, "~");
  const targetsOthers = p.ValidTgts && !/^(You|Player\.You|Creature\.YouCtrl|Land\.YouCtrl|Card\.YouOwn)/.test(p.ValidTgts);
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
      // A copy of something across the table; copies of our own things aren't simulated.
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
      if (origin === "Stack" && dest === "Library") break; // Green Sun's Zenith shuffles itself back in
      if (targetsOthers && origin === "Battlefield") { out.hold = "needs an opponent's permanent to target"; break; }
      out.ignored.push(desc);
      break;
    }
    case "ChangeZoneAll":
      if (p.Origin === "Graveyard" && p.Destination === "Battlefield" && /^Land/.test(p.ChangeType ?? "")) out.effects.push({ k: "landsFromGraveyard", tapped: p.Tapped === "True" });
      else out.ignored.push(desc);
      break;
    case "Token": {
      const t = token(p.TokenScript ?? "", amount(p.TokenAmount, face), p.TokenTapped === "True");
      if (t) out.effects.push(t);
      else if (!/food|clue|blood/.test(p.TokenScript ?? "")) out.ignored.push(desc);
      break;
    }
    case "Draw": out.effects.push({ k: "draw", n: amount(p.NumCards, face) }); break;
    case "Mill": out.effects.push({ k: "mill", n: Number(amount(p.NumCards, face)) || 1 }); break;
    case "Surveil": out.effects.push({ k: "surveil", n: Number(p.Amount ?? 1) || 1 }); break;
    case "Discard": if (p.Defined === "You" || !p.Defined) out.effects.push({ k: "discard", n: Number(p.NumCards ?? 1) }); break;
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
      if (e && face.svars[e] && !seen.has(e)) { seen.add(e); const r = chain(params(face.svars[e]), face, seen); out.effects.push(...r.effects); out.ignored.push(...r.ignored); }
      break;
    }
    case "Sacrifice":
      if (p.Defined === "Self" && p.RememberSacrificed) break; // "sacrifice it. When you do, ..." (bounce-fetch lands)
      // "Sacrifice ~ unless you sacrifice a land" (The Gitrog Monster): we keep it and give up a land.
      if (p.UnlessPayer === "You" && /^Sac<1\/Land>$/.test(p.UnlessCost ?? "")) { out.effects.push({ k: "sacLand" }); break; }
      out.ignored.push(desc);
      break;
    case "Counter": out.hold = "counterspell: nothing to counter"; break;
    case "Fog": out.hold = "fog: nobody is attacking"; break;
    case "DestroyAll":
    case "DamageAll":
      out.hold = "board wipe: only hits our own creatures";
      break;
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
          out.effects.push({ k: "steal", n, what, until: p.LoseControl ? "eot" : "permanent" });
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
      }
      if (targetsOthers || api === "GainControl") { out.hold = "needs an opponent's permanent to target"; break; }
      if (api === "Tap" && p.ETB) break;
      out.ignored.push(desc);
      break;
    case "DealDamage":
      if (p.Defined === "You") break; // pain lands and talismans
      if (targetsOthers) { out.hold = "needs an opponent's permanent to target"; break; }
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
  const self = t.ValidCard === "Card.Self";
  switch (t.Mode) {
    case "ChangesZone":
      if (t.Destination !== "Battlefield") return null;
      if (self) return "etb";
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
      if (t.ValidSource === "Creature.EquippedBy") return "equippedAttack"; // nothing blocks, so it hits whenever it attacks
      return null;
    case "DamageDoneOnce":
      return t.CombatDamage === "True" && /Creature\.YouCtrl/.test(t.ValidSource ?? "") ? "damageYou" : null;
    case "SpellCast":
    case "SpellCastOrCopy":
      return /Instant,Sorcery/.test(t.ValidCard ?? "") && (t.ValidActivatingPlayer ?? "You") === "You" ? "magecraft" : null;
  }
  return null;
}

function pumpOf(s: Params): Pump | null {
  const power = Number(s.AddPower);
  if (!power || !s.Affected || s.AffectedDefined) return null;
  // "Sliver.YouCtrl", "Creature.Sliver+YouCtrl", "Tribble", "Creature.ChosenType+Other+YouCtrl"
  // "Creature.YouCtrl,Planeswalker.YouCtrl" (Sorin): the creature part is what matters here.
  const alt = s.Affected.split(",").find((a) => /^Creature/.test(a)) ?? s.Affected.split(",")[0];
  const parts = alt.split(/[.+]/);
  const type = parts.find((p) => !["Creature", "YouCtrl", "Other", "attacking", "token", "nonToken"].includes(p)) ?? "Creature";
  return { affected: type, power, other: parts.includes("Other") };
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
  const kw = face.keywords;
  m.haste = kw.includes("Haste");
  m.cascade = kw.includes("Cascade");
  m.delve = kw.includes("Delve");
  m.doubleStrike = kw.includes("Double Strike");
  m.lifelink = kw.includes("Lifelink");
  if (kw.includes("Defender")) m.canAttack = false;
  if (kw.includes("Changeling") && !m.subtypes.includes("Shapeshifter")) m.subtypes = [...m.subtypes, "Shapeshifter"];
  for (const k of kw) {
    // "This creature enters prepared."
    const er = /^ETBReplacement:\w+:(\w+)/.exec(k);
    if (er && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[er[1]] ?? "")) m.entersPrepared = true;
  }
  // "This creature enters prepared" written as a replacement (Emeritus of Woe).
  for (const r of face.replacements) {
    if (r.Event === "Moved" && r.ValidCard === "Card.Self" && r.Destination === "Battlefield" && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) m.entersPrepared = true;
  }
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
        m.ignored.push(...r.ignored);
      }
      if (later.length) m.ignored.push(`Saga chapters II+ (${later.join(", ")})`);
    }
    const eq = /^Equip:(.+)$/.exec(k);
    if (eq) m.equip = forgeCost(eq[1].split(":")[0]).mana;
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
      // An extra cost of sacrificing a creature (Ritual of the Machine) isn't paid here; hold it.
      if (c.sacCreature) m.hold ??= "needs a creature to sacrifice (not simulated)";
      m.spell.push(...r.effects);
      m.ignored.push(...r.ignored);
      m.hold ??= r.hold;
      continue;
    }
    if (a.$kind === "AB") {
      const c = forgeCost(a.Cost);
      const r = chain(a, face);
      const useful = r.effects.some((e) => e.k === "fetch" || e.k === "tutor" || e.k === "draw" || e.k === "mill" || e.k === "surveil" || e.k === "prepare");
      // A cost of tapping other creatures (Harmonized Trio) isn't simulated: leave those abilities out.
      if (/tapXType/.test(a.Cost ?? "")) { m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~")); continue; }
      if (useful && !r.hold) m.activated.push({ label: (a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"), cost: c.mana, tap: c.tap, sacSelf: c.sacSelf, sacCreature: c.sacCreature, effects: r.effects });
      else m.ignored.push((a.SpellDescription ?? a.$api ?? "").replace(/CARDNAME/g, "~"));
    }
  }
  m.mana = mergeMana(mana);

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
    const slot = triggerSlot(t);
    const desc = (t.TriggerDescription ?? t.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (!slot) { m.ignored.push(desc); continue; }
    const r = chain(params(face.svars[t.Execute ?? ""] ?? ""), face);
    // "Becomes prepared if two or more creatures died this turn": a trigger condition the simulator can't check.
    // (Only "if it isn't prepared" is safe to drop: preparing a prepared creature does nothing.)
    const condition = Object.keys(t).some((k) => /^(IsPresent|CheckSVar|Condition)/.test(k)) && !/IsPrepared/.test(t.CheckSVar ?? "");
    if (condition && r.effects.some((e) => e.k === "prepare")) { r.effects = r.effects.filter((e) => e.k !== "prepare"); r.ignored.push(desc); }
    (m[slot] as Effect[]).push(...r.effects);
    if (r.ignored.length || !r.effects.length) m.ignored.push(desc);
    if (slot === "creatureEnters" && /ResolvedThisTurn/.test(JSON.stringify(face.svars))) m.creatureEntersLimit = 2;
  }

  for (const s of face.statics) {
    const desc = (s.Description ?? s.Mode ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (s.Mode === "Continuous") {
      if (s.AdjustLandPlays && s.Affected === "You") { m.extraLands += Number(s.AdjustLandPlays); continue; }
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
          if (t.Mode === "Attacks" || (t.Mode === "DamageDone" && t.CombatDamage === "True")) m.equippedAttack!.push(...chain(params(face.svars[t.Execute ?? ""] ?? ""), face).effects);
          else m.ignored.push(desc);
        }
        if (s.AddKeyword) m.equipKeywords = s.AddKeyword.split(" & ");
        if (!s.AddPower && !s.AddTrigger && !s.AddKeyword) m.ignored.push(desc);
        else if (s.AddKeyword && !/Double Strike|Haste|Lifelink/.test(s.AddKeyword)) m.ignored.push(desc);
        continue;
      }
      if (s.CharacteristicDefining === "True" && s.SetPower && /^Count\$Valid /.test(face.svars[s.SetPower] ?? "")) { m.powerFrom = face.svars[s.SetPower]; continue; }
      if (s.AffectedDefined === "Self" && s.AddPower && /^Count\$Valid /.test(face.svars[s.AddPower] ?? "")) { m.powerFrom = `+${face.svars[s.AddPower]}`; continue; }
      const pump = pumpOf(s) ?? (s.AddKeyword && /Double Strike|Haste|Lifelink/.test(s.AddKeyword) && s.Affected && !s.AffectedDefined ? { ...pumpOf({ ...s, AddPower: "0.0001" })!, power: 0 } : null);
      if (pump) {
        if (pump.affected === "ChosenType") pump.affected = opts.chosenType ?? "ChosenType";
        if (s.AddKeyword) pump.keywords = s.AddKeyword.split(" & ");
        m.pumps!.push(pump);
        if (s.Goad || s.AddTrigger || (s.AddKeyword && !/^(Double Strike|Haste|Lifelink)( & (Double Strike|Haste|Lifelink))*$/.test(s.AddKeyword))) m.ignored.push(desc);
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
    m.ignored.push(desc);
  }

  for (const r of face.replacements) {
    const desc = (r.Description ?? r.Event ?? "").replace(/CARDNAME|NICKNAME/g, "~");
    if (r.Event === "Moved" && /^Land\.YouCtrl/.test(r.ValidCard ?? "") && /Untap/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) { m.landsUntapped = true; continue; }
    if (r.Event === "CreateToken" && r.ValidToken === "Treasure") { m.extraTreasure = true; continue; }
    if (r.Event === "Moved" && /AlterAttribute.*Attributes\$ Prepared/.test(face.svars[r.ReplaceWith ?? ""] ?? "")) continue; // enters prepared (above)
    m.ignored.push(desc);
  }

  // Charms, and spells the script describes in ways not read here: use what the oracle reader made of them.
  const sp = face.abilities.find((a) => a.$kind === "SP");
  const theft = [...m.spell, ...m.etb].some((e) => e.k === "steal" || e.k === "copyOpp");
  if (sp && !theft && (sp.$api === "Charm" || (!m.spell.length && !m.hold && base.spell.length))) {
    m.spell = base.spell;
    m.hold = base.hold;
    m.notes!.push("spell read from its oracle text");
  }
  // Keep the oracle reader's reasons for holding cards it understood better (charms, auras on opponents' creatures,
  // instants that only react).
  if (!m.hold && base.hold && !theft) m.hold = base.hold;
  if (theft && m.hold === "needs an opponent's permanent to target") m.hold = null;
  if (!m.hold && m.types.includes("Instant") && !m.spell.length) m.hold = "reactive instant";
  if (m.hold) m.ignored = [];
  if (face.abilities.some((a) => a.$api === "ManaReflected")) m.notes!.push("its mana is any colour (it really depends on what lands are around)");
  return finishForge(m);
}

function finishForge(m: Model): Model {
  m.ignored = [...new Set(m.ignored.filter((l) => l && l.length > 2))];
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
