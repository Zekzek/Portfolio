// What cards really do at a table, card by card, from their Forge scripts. A card can look fully read and still do
// nothing (a filter term the rules don't know matches nothing), so these check the result, not the reading.
import { beforeEach, describe, expect, it } from "vitest";
import { Player, Table, UNREAD } from "../src/lib/goldfish/engine";
import { READ_TERMS, readsAmount, readsTerm, unreadTerms } from "../src/lib/goldfish/filters";
import { forgeModel } from "../src/lib/goldfish/forge";
import { stuckCards } from "../src/lib/goldfish/report";
import { model } from "../src/lib/goldfish/tagger";
import type { Card, Cards, Deck } from "../src/lib/types";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cards: Cards = {
  Mountain: { name: "Mountain", type_line: "Basic Land — Mountain", oracle_text: "({T}: Add {R}.)", produced_mana: ["R"], cmc: 0 } as Card,
};
const deck = { id: "t", name: "Test", colors: "R", status: "complete", commanderNames: [], commanders: [], categories: [{ name: "All", cards: [{ name: "Mountain", count: 99 }] }] } as unknown as Deck;
let uid = 1000;

/** A card from its script ("Types:", "PT:", abilities...); the name and cost don't matter here. */
function read(name: string, types: string, lines: string[], oracle = "") {
  const pt = /^(\d+)\/(\d+) /.exec(types);
  const t = types.replace(/^\d+\/\d+ /, "");
  const card = { name, type_line: t, oracle_text: oracle, mana_cost: "{1}", cmc: 1, ...(pt ? { power: pt[1], toughness: pt[2] } : {}) } as Card;
  const script = [`Name:${name}`, "ManaCost:1", `Types:${t.replace(" — ", " ")}`, ...(pt ? [`PT:${pt[1]}/${pt[2]}`] : []), ...lines].join("\n");
  return { uid: ++uid, name, m: forgeModel(script, model(card)) };
}
let t: any, me: any, a: any, b: any, c: any;
beforeEach(() => {
  t = new Table(false);
  [me, a, b, c] = ["Me", "A", "B", "C"].map((name, seat) => {
    const p: any = new Player({ ...deck, name } as Deck, cards, seat + 1, {}, { table: t, seat });
    t.players.push(p);
    return p;
  });
  t.active = me;
  UNREAD.clear();
});
const put = (p: any, card: any) => { p.enter(card); const x = p.bf[p.bf.length - 1]; x.sick = false; return x; };
const tok = (p: any, type: string, pw: number, tg: number, kw?: string[]) => { const x = p.token("creature", type, pw, tg, kw); x.sick = false; return x; };
const lands = (p: any, n: number) => { for (let i = 0; i < n; i++) { const card = { uid: ++uid, name: "Mountain", m: model(cards.Mountain) }; p.putLand(card, card.m.land, false); } };
const destroy = (p: any, x: any) => p.removePerm(x, "destroy", "test", me, false);
/** Who each attack goes at, as the player's whole combat is played. */
function attacks(p: any): { who: any; at: any }[] {
  const out: { who: any; at: any }[] = [];
  const fire = t.fire.bind(t);
  t.fire = (ev: any) => { if (ev.kind === "attacks") out.push({ who: ev.attacker, at: ev.defender }); return fire(ev); };
  t.active = p;
  p.combatNo = 1;
  p.tableCombat();
  t.fire = fire;
  return out;
}
const GOAD_ALL = "S:Mode$ Continuous | Affected$ Tribble | Goad$ True | Description$ Tribbles are goaded.";

describe("filters: the rules and the list of what they read agree", () => {
  it("every term listed as read is one the rules read", () => {
    const host = tok(me, "Bear", 2, 2), x = tok(a, "Bear", 2, 2);
    const terms = [...READ_TERMS, "cmcLE3", "powerGE2", "toughnessEQ1", "withFlying", "withoutFlying", "namedHare Apparent", "ChosenModeKhans", "nonLand", "nonBlack", "Red", "Insect"];
    for (const term of terms) {
      expect(readsTerm(term), term).toBe(true);
      // Alone, so an earlier term can't end the check first.
      me.valid(`Card.${term}`, { perm: x, ctl: a }, host, me);
      expect([...UNREAD], term).toEqual([]);
    }
  });

  it("a term neither knows is reported by both", () => {
    const x = tok(a, "Bear", 2, 2);
    expect(unreadTerms("Creature.YouCtrl+greatestPower,Player.Opponent")).toEqual(["greatestPower"]);
    expect(me.valid("Creature.greatestPower", { perm: x, ctl: a }, x, me)).toBe(false);
    expect([...UNREAD]).toEqual(["greatestPower"]);
    expect(unreadTerms("Creature.powerLTY+OppCtrl")).toEqual(["powerLTY"]);
    expect(unreadTerms("Creature.powerLTY+OppCtrl", true)).toEqual([]);
    expect(unreadTerms("Player.EnchantedBy")).toEqual([]);
    expect(readsAmount("Count$Valid Creature.YouCtrl/Plus.1")).toBe(true);
    expect([readsAmount("Count$Valid Creature.greatestPower"), readsAmount("Count$Domain"), readsAmount(undefined)]).toEqual([false, false, false]);
  });

  it("a card that uses one is listed as not fully simulated, wherever it's used", () => {
    const gap = (types: string, ...lines: string[]) => read("X", types, lines).m.ignored.length;
    expect(gap("Enchantment", "S:Mode$ Continuous | Affected$ Creature.greatestPower | AddPower$ 1 | Description$ Big.")).toBe(1);
    expect(gap("Enchantment", "S:Mode$ Continuous | Affected$ Creature | AddPower$ X | Description$ Domain.", "SVar:X:Count$Domain")).toBe(1);
    expect(gap("Enchantment", "T:Mode$ Attacks | ValidCard$ Creature.greatestPower | Execute$ D | TriggerDescription$ Draw.", "SVar:D:DB$ Draw | NumCards$ 1")).toBe(1);
    // Cast at a table even though a goldfish holds it, so its gap has to show.
    expect(gap("Sorcery", "A:SP$ Goad | ValidTgts$ Creature.greatestPower | SpellDescription$ Goad.")).toBe(1);
    expect(gap("Enchantment", "S:Mode$ Continuous | Affected$ Creature.YouCtrl | AddPower$ 1 | Description$ Fine.")).toBe(0);
  });
});

describe("creatures, Equipment and Auras", () => {
  it("Coat of Arms counts each creature's own type, on every battlefield", () => {
    const x = tok(me, "Tribble", 1, 1), lone = tok(me, "Bear", 2, 2);
    tok(a, "Tribble", 1, 1); tok(b, "Tribble", 1, 1);
    const coat = put(me, read("Coat of Arms", "Artifact", ["S:Mode$ Continuous | Affected$ Creature | AddPower$ AffectedX | AddToughness$ AffectedX | Description$ Each creature.", "SVar:AffectedX:Count$Valid Creature.sharesCreatureTypeWith+Other"]));
    expect(coat.card.m.ignored).toEqual([]);
    expect([me.powerOf(x), me.toughnessOf(x), me.powerOf(lone)]).toEqual([3, 3, 2]);
    tok(c, "Tribble", 1, 1);
    expect(me.powerOf(x)).toBe(4);
  });

  const CLAMP = ["K:Equip:1", "S:Mode$ Continuous | AffectedDefined$ Equipped | Affected$ Creature | AddPower$ 1 | AddToughness$ -1 | Description$ +1/-1.",
    "T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Card.EquippedBy | Execute$ D | TriggerDescription$ Draw two.", "SVar:D:DB$ Draw | NumCards$ 2"];
  it("Skullclamp draws when the equipped creature dies, however it dies, then comes off", () => {
    const clamp = put(me, read("Skullclamp", "Artifact — Equipment", CLAMP));
    for (const die of [(x: any) => destroy(me, x), (x: any) => me.sacrificePerm(x, "test")]) {
      const x = tok(me, "Bear", 3, 3);
      clamp.attachedTo = x.uid;
      const hand = me.hand.length;
      die(x);
      expect([me.hand.length - hand, clamp.attachedTo]).toEqual([2, undefined]);
    }
    const x = tok(me, "Bear", 3, 3);
    clamp.attachedTo = x.uid;
    const hand = me.hand.length;
    me.removePerm(x, "exile", "test", a, false);
    expect([me.hand.length - hand, clamp.attachedTo]).toEqual([0, undefined]); // exiled isn't dying
  });

  it("puts Skullclamp on a token it kills, paying each time", () => {
    put(me, read("Skullclamp", "Artifact — Equipment", CLAMP));
    lands(me, 2);
    for (let i = 0; i < 3; i++) tok(me, "Tribble", 1, 1);
    while (me.equip());
    expect([me.hand.length, me.bf.filter((x: any) => x.token).length]).toEqual([4, 1]);
  });

  it("an Aura that goads goes on an opponent's creature, and leaves with it", () => {
    const bear = tok(a, "Bear", 2, 2);
    const aura = put(me, read("Shiny Impetus", "Enchantment — Aura", ["K:Enchant:Creature", "S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | AddPower$ 2 | AddToughness$ 2 | Goad$ True | Description$ +2/+2.",
      "T:Mode$ Attacks | ValidCard$ Card.AttachedBy | Execute$ T | TriggerDescription$ Treasure.", "SVar:T:DB$ Token | TokenScript$ c_a_treasure_sac | TokenOwner$ You"]));
    expect([a.powerOf(bear), a.goaders(bear)]).toEqual([4, [me]]);
    t.fire({ kind: "attacks", attacker: bear, ctl: a, defender: b });
    expect(me.bf.filter((x: any) => x.token === "Treasure").length).toBe(1);
    destroy(a, bear);
    expect([me.bf.includes(aura), me.graveyard.map((x: any) => x.name)]).toEqual([false, ["Shiny Impetus"]]);
  });

  it("isn't cast with nothing to enchant; a Curse goes on a player", () => {
    const impetus = read("Impetus", "Enchantment — Aura", ["K:Enchant:Creature", "S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | AddPower$ 2 | Goad$ True | Description$ x"]);
    expect(me.held(impetus.m)).toBe(true);
    tok(a, "Bear", 2, 2);
    expect(me.held(impetus.m)).toBe(false);
    const curse = put(me, read("Curse of Opulence", "Enchantment — Aura Curse", ["K:Enchant:Player", "T:Mode$ AttackersDeclared | AttackedTarget$ Player.EnchantedBy | Execute$ G | TriggerDescription$ Gold.", "SVar:G:DB$ Token | TokenScript$ c_a_gold_sac"]));
    for (const q of [a, b, c]) t.fire({ kind: "declared", attackers: [], ctl: q === a ? b : a, defender: q });
    expect([[a, b, c].includes(curse.onPlayer), me.bf.filter((x: any) => x.token === "Gold").length]).toEqual([true, 1]);
  });

  it("Bloodthirsty Blade goes on an opponent's creature and goads it", () => {
    const small = tok(a, "Bear", 2, 2), big = tok(b, "Wurm", 5, 5);
    const blade = put(me, read("Bloodthirsty Blade", "Artifact — Equipment", ["S:Mode$ Continuous | AffectedDefined$ Equipped | Affected$ Creature | AddPower$ 2 | Goad$ True | Description$ +2/+0.",
      "A:AB$ Attach | Cost$ 1 | ValidTgts$ Creature.OppCtrl | IsCurse$ True | SorcerySpeed$ True | SpellDescription$ Attach."], "Attach Bloodthirsty Blade to target creature an opponent controls."));
    expect(me.held(blade.card.m)).toBe(false);
    lands(me, 1);
    expect(me.equip()).toBe(true);
    expect([b.powerOf(big), b.goaders(big), a.goaders(small)]).toEqual([7, [me], []]);
    expect(me.equip()).toBe(false);
  });

  it("token keywords work: haste, lifelink, double strike", () => {
    const x = me.token("creature", "Warrior", 2, 1, ["Haste", "Lifelink", "Double Strike", "Trample"]);
    expect(["Haste", "Lifelink", "Double Strike", "Trample"].map((k) => me.kw(x, k))).toEqual([true, true, true, true]);
    expect(me.kw(me.token("creature", "Warrior", 2, 1, ["Trample"]), "Haste")).toBe(false);
  });

  it("Outpost Siege has only the mode that was chosen", () => {
    const siege = put(me, read("Outpost Siege", "Enchantment", ["K:ETBReplacement:Other:SiegeChoice", "SVar:SiegeChoice:DB$ GenericChoice | Choices$ Khans,Dragons | SetChosenMode$ True | AILogic$ Khans",
      "S:Mode$ Continuous | AffectedDefined$ Self | Affected$ Card.ChosenModeKhans | AddTrigger$ K | Description$ Khans", "S:Mode$ Continuous | AffectedDefined$ Self | Affected$ Card.ChosenModeDragons | AddTrigger$ D | Description$ Dragons",
      "SVar:K:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ You | Execute$ E | TriggerDescription$ K", "SVar:D:Mode$ ChangesZone | Origin$ Battlefield | ValidCard$ Creature.YouCtrl | Execute$ E | TriggerDescription$ D", "SVar:E:DB$ Draw | NumCards$ 1"]));
    expect(me.grantedTriggers(siege).map((x: any) => x.label)).toEqual(["K"]);
  });

  it("Door of Destinies counts its charge counters", () => {
    const door = put(me, read("Door", "Artifact", ["T:Mode$ SpellCast | ValidCard$ Card | Execute$ P | TriggerDescription$ x", "SVar:P:DB$ PutCounter | Defined$ Self | CounterType$ CHARGE | CounterNum$ 1",
      "S:Mode$ Continuous | Affected$ Creature.YouCtrl | AddPower$ X | Description$ y", "SVar:X:Count$CardCounters.CHARGE"]));
    const x = tok(me, "Bear", 2, 2);
    expect([door.card.m.ignored, me.powerOf(x)]).toEqual([[], 2]);
    for (let i = 0; i < 2; i++) me.resolve(door.card.m.triggers[0].effects, "Door", 0, door);
    expect([me.powerOf(x), door.power]).toEqual([4, 0]);
  });
});

describe("damage", () => {
  const PRANK = ["T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature.Other | Execute$ D | TriggerDescription$ Ping.", "SVar:D:DB$ DealDamage | ValidTgts$ Player,Planeswalker | NumDmg$ 1"];
  const lost = () => [a, b, c].reduce((n: number, q: any) => n + 40 - q.life, 0);
  const DUO = ["R:Event$ DamageDone | ActiveZones$ Battlefield | ValidSource$ Card,Emblem | ValidTarget$ Opponent | ReplaceWith$ Dbl | Description$ Double.", "SVar:Dbl:DB$ ReplaceEffect | VarName$ DamageAmount | VarValue$ X", "SVar:X:ReplaceCount$DamageAmount/Twice"];

  it("a trigger that can only hit players does (Spiteful Prankster)", () => {
    put(me, read("Spiteful Prankster", "3/2 Creature — Devil", PRANK));
    destroy(a, tok(a, "Bear", 2, 2));
    expect(lost()).toBe(1);
  });

  it("Fiendish Duo doubles all damage to our opponents once, not to us, and not life loss", () => {
    const duo = put(me, read("Fiendish Duo", "5/5 Creature — Devil", DUO));
    expect(duo.card.m.ignored).toEqual([]);
    a.loseLife(3, me, "burn");
    b.loseLife(3, a, "burn"); // another opponent's damage, too
    c.loseLife(3, me, "drain");
    me.loseLife(3, a, "burn");
    expect([a.life, b.life, c.life, me.life]).toEqual([34, 34, 37, 37]);
    const bear = tok(me, "Bear", 2, 2);
    me.combatNo = 1;
    me.attackWith(a, [bear], [], false, undefined, 0);
    expect(a.life).toBe(30);
  });

  it("Chain Reaction counts every creature; Outnumber only ours", () => {
    tok(me, "Bear", 2, 2); tok(a, "Bear", 2, 2); tok(b, "Bear", 2, 2);
    expect([me.amount("Count$Valid Creature", "x"), me.amount("Count$Valid Creature.YouCtrl", "x"), me.amount("Count$Valid Creature.OppCtrl", "x")]).toEqual([3, 1, 2]);
    expect(me.amount("Count$PlayerCountOpponents$Amount", "x")).toBe(3);
  });

  it("Vengeful Ancestor: a goaded attacker hurts its own controller", () => {
    put(me, read("Vengeful Ancestor", "3/4 Creature — Spirit", [GOAD_ALL, "T:Mode$ Attacks | ValidCard$ Creature.IsGoaded | Execute$ D | TriggerDescription$ 1 damage.", "SVar:D:DB$ DealDamage | Defined$ TriggeredAttackerController | NumDmg$ 1"]));
    const x = tok(a, "Tribble", 1, 1), y = tok(b, "Bear", 2, 2);
    t.fire({ kind: "attacks", attacker: x, ctl: a, defender: b });
    t.fire({ kind: "attacks", attacker: y, ctl: b, defender: c });
    expect([a.life, b.life, me.life]).toEqual([39, 40, 40]);
  });

  it("Kraul Harpooner fights a flier it kills, and only a flier", () => {
    const script = ["K:Reach", "T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ P | TriggerDescription$ Fight.", "SVar:P:DB$ Pump | Defined$ Self | NumAtt$ +X | SubAbility$ F",
      "SVar:F:DB$ Fight | Defined$ Self | ValidTgts$ Creature.withFlying+YouDontCtrl | TargetMin$ 0 | TargetMax$ 1", "SVar:X:Count$ValidGraveyard Creature.YouOwn"];
    const walker = tok(a, "Bear", 1, 1), flier = tok(a, "Bird", 1, 2, ["Flying"]), ours = tok(me, "Bird", 1, 2, ["Flying"]);
    const h = put(me, read("Kraul Harpooner", "3/2 Creature — Insect", script));
    expect([h.card.m.ignored, a.bf.includes(flier), a.bf.includes(walker), me.bf.includes(ours), me.bf.includes(h)]).toEqual([[], false, true, true, true]);
  });
});

describe("attacking", () => {
  const CRAWL = ["S:Mode$ AttackRestrict | MaxAttackers$ 2 | ValidDefender$ You | Description$ Two."];

  it("Crawlspace limits attacks at its controller only", () => {
    put(me, read("Crawlspace", "Artifact", CRAWL));
    expect([me.attackRoom(), a.attackRoom(), t.limit("maxAttackers")]).toEqual([2, Infinity, null]);
    put(b, read("Goader", "Enchantment", [GOAD_ALL]));
    c.life = 0; c.alive = false;
    // Goaded by B: they attack us (only two can), so the others stay home rather than attack nobody.
    const xs = Array.from({ length: 5 }, () => tok(a, "Tribble", 1, 1));
    const hits = attacks(a);
    expect(hits.filter((h) => h.at === me).length).toBe(2);
    expect(hits.length).toBe(5); // the rest can't attack us, so they attack B
    expect(new Set(hits.map((h) => h.who)).size).toBe(xs.length);
  });

  it("goaded creatures attack someone else while they can", () => {
    put(me, read("Goader", "Enchantment", [GOAD_ALL]));
    for (let i = 0; i < 4; i++) tok(a, "Tribble", 1, 1);
    const hits = attacks(a);
    expect([hits.length, hits.some((h) => h.at === me)]).toEqual([4, false]);
  });

  it("Rite of the Raging Storm: each player gets a Rager that attacks, but not us, and is sacrificed", () => {
    put(me, read("Rite", "Enchantment", ["S:Mode$ CantAttack | ValidCard$ Creature.namedLightning Rager | Target$ You,Planeswalker.YouCtrl | Description$ Not you.",
      "T:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ Player | Execute$ T | TriggerDescription$ Rager.", "SVar:T:DB$ Token | TokenScript$ lightning_rager | TokenOwner$ TriggeredPlayer"]));
    t.fire({ kind: "phase", phase: "Upkeep", player: a });
    const r = a.bf.find((x: any) => x.token);
    expect([r.card.name, a.powerOf(r), a.kw(r, "Haste"), a.kw(r, "Trample"), me.bf.filter((x: any) => x.token).length]).toEqual(["Lightning Rager", 5, true, true, 0]);
    me.life = 5; // the target anyone else would pick
    const hits = attacks(a);
    expect([hits.length, hits[0]?.at === me, r.sacEnd]).toEqual([1, false, true]);
  });

  it("Goblin Spymaster gives the Goblin to that opponent, and their creatures must attack", () => {
    put(me, read("Goblin Spymaster", "2/1 Creature — Goblin", ["T:Mode$ Phase | Phase$ End of Turn | ValidPlayer$ Opponent | Execute$ T | TriggerDescription$ Goblin.", "SVar:T:DB$ Token | TokenScript$ r_1_1_goblin_all_attack | TokenOwner$ TriggeredPlayer"]));
    const bear = tok(a, "Bear", 2, 2);
    expect(a.mustAttack(bear)).toBe(false);
    t.fire({ kind: "phase", phase: "End of Turn", player: a });
    expect([me, a, b].map((p: any) => p.bf.filter((x: any) => x.card.name === "Goblin token").length)).toEqual([0, 1, 0]);
    expect([a.mustAttack(bear), b.mustAttack(tok(b, "Bear", 2, 2))]).toEqual([true, false]);
  });

  it("Fumiko makes opponents' creatures attack; War's Toll makes them all attack together", () => {
    const f = put(me, read("Fumiko", "3/2 Creature — Human", ["S:Mode$ MustAttack | ValidCreature$ Creature.OppCtrl | Description$ Must."]));
    expect([a.mustAttack(tok(a, "Bear", 2, 2)), me.mustAttack(f)]).toEqual([true, false]);
    destroy(me, f);
    put(me, read("Toll", "Enchantment", ["S:Mode$ AttackRequirement | ValidCard$ Creature.OppCtrl | ValidAttacker$ Creature.OppCtrl | Description$ All.", GOAD_ALL]));
    tok(b, "Tribble", 1, 1); tok(b, "Wall", 1, 8); tok(b, "Wall", 1, 8);
    expect(attacks(b).length).toBe(3);
  });

  it("melee: +1/+1 for each opponent attacked this combat, once for each melee", () => {
    put(me, read("Glory", "Enchantment", ["S:Mode$ Continuous | Affected$ Creature.YouCtrl | AddKeyword$ Melee | Description$ Melee."]));
    const own = put(me, read("Titania", "3/3 Creature — Human", ["K:Melee"])), x = tok(me, "Bear", 2, 2);
    expect(own.card.m.melee).toBe(true);
    me.combatNo = 1;
    me.attackedNow = 2;
    me.attackWith(a, [x, own], [], false, undefined, 0);
    expect([me.powerOf(x), me.powerOf(own)]).toEqual([4, 7]);
    me.cleanup();
    expect([me.powerOf(x), me.powerOf(own)]).toEqual([2, 3]);
  });

  it("Roar of Resistance is paid for only when it's worth it, and not for creatures attacking us", () => {
    const script = ["T:Mode$ AttackersDeclared | Execute$ P | TriggerDescription$ +2/+0.", "SVar:P:AB$ PumpAll | Cost$ 1 R | ValidCards$ Creature.attacking Opponent,Creature.attacking Valid Planeswalker.OppCtrl | NumAtt$ +2"];
    put(me, read("Roar", "Enchantment", script));
    const xs = [tok(a, "Bear", 2, 2), tok(a, "Bear", 2, 2)];
    const declare = (at: any) => { for (const x of xs) { x.attacking = true; x.attackedThisTurn = [at]; } t.fire({ kind: "declared", attackers: xs, ctl: a, defender: at }); };
    declare(b);
    expect(a.powerOf(xs[0])).toBe(2); // no mana
    lands(me, 4);
    declare(me);
    expect(a.powerOf(xs[0])).toBe(2);
    declare(b);
    expect([a.powerOf(xs[0]), a.powerOf(xs[1]), me.lands().filter((l: any) => l.tapped).length]).toEqual([4, 4, 2]);
  });

  it("Ellie gives whoever attacks one of our opponents a Zombie that's attacking too", () => {
    put(me, read("Ellie", "2/1 Creature — Human", ["T:Mode$ AttackersDeclaredOneTarget | AttackedTarget$ Opponent | Execute$ T | TriggerDescription$ Zombie.", "SVar:T:DB$ Token | TokenScript$ cordyceps_infected | TokenOwner$ TriggeredAttackingPlayer | TokenTapped$ True | TokenAttacking$ TriggeredAttackedTarget"]));
    me.bf[0].tapped = true; // so she doesn't block
    a.combatNo = 1;
    a.attackWith(b, [tok(a, "Bear", 2, 2)], [], false, undefined, 0);
    a.attackWith(me, [tok(a, "Bear", 2, 2)], [], false, undefined, 0);
    const z = (p: any) => p.bf.filter((x: any) => x.card.name === "Cordyceps Infected");
    expect([z(a).length, z(me).length, z(a)[0].tapped, b.life, me.life]).toEqual([1, 0, true, 37, 38]);
  });
});

describe("goad", () => {
  it("Disrupt Decorum goads every creature we don't control, until our next turn", () => {
    const xs = [tok(a, "Bear", 2, 2), tok(b, "Bear", 2, 2)], mine = tok(me, "Bear", 2, 2);
    const s = read("Disrupt Decorum", "Sorcery", ["A:SP$ Goad | Defined$ Valid Creature.YouDontCtrl | SpellDescription$ Goad all."]);
    me.resolve(s.m.spell, "Disrupt Decorum");
    expect([a.goaders(xs[0]), b.goaders(xs[1]), me.goaders(mine)]).toEqual([[me], [me], []]);
  });

  it("Grenzo goads a creature of the player who was hit", () => {
    const g = put(me, read("Grenzo", "2/2 Creature — Goblin", ["T:Mode$ DamageDone | ValidSource$ Creature.YouCtrl | ValidTarget$ Player | CombatDamage$ True | Execute$ C | TriggerDescription$ Choose one.", "SVar:C:DB$ Charm | Choices$ G,E",
      "SVar:G:DB$ Goad | ValidTgts$ Creature | TargetsWithDefinedController$ TriggeredTarget | SpellDescription$ Goad.", "SVar:E:DB$ Dig | Defined$ TriggeredTarget | DigNum$ 1 | DestinationZone$ Exile | SpellDescription$ Exile."]));
    const hit = tok(a, "Bear", 2, 2), bigger = tok(b, "Wurm", 9, 9);
    t.fire({ kind: "damage", source: g, ctl: me, target: { player: a }, amount: 2, combat: true });
    expect([a.goaders(hit), b.goaders(bigger)]).toEqual([[me], []]);
    expect(g.card.m.ignored.length).toBeGreaterThan(0); // the exile mode isn't simulated, and it says so
  });

  it("Kang and the creature he picks are goaded while we have him, and goaded attacks grow ours", () => {
    const x = tok(a, "Wurm", 5, 5);
    const k = put(me, read("Kang", "4/4 Creature — Klingon", ["T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ G | TriggerDescription$ Goad.",
      "SVar:G:DB$ Effect | ValidTgts$ Creature.OppCtrl | StaticAbilities$ S | RememberObjects$ Targeted & Self | Duration$ AsLongAsControl", "SVar:S:Mode$ Continuous | Affected$ Card.IsRemembered | Goad$ True",
      "T:Mode$ AttackersDeclared | ValidAttackers$ Creature.IsGoaded | Execute$ P | TriggerDescription$ Counter.", "SVar:P:DB$ PutCounter | ValidTgts$ Creature.YouCtrl | CounterType$ P1P1 | CounterNum$ 1"]));
    expect([a.goaders(x), me.goaders(k)]).toEqual([[me], [me]]);
    t.fire({ kind: "declared", attackers: [x], ctl: a, defender: b });
    expect(me.powerOf(k)).toBe(5);
    destroy(me, k);
    expect(a.goaders(x)).toEqual([]);
  });

  it("Puppet Master's target can't block this turn", () => {
    const pm = put(me, read("Puppet Master", "2/4 Creature — Human", ["T:Mode$ AttackersDeclared | AttackingPlayer$ You | Execute$ G | TriggerDescription$ Goad.", "SVar:G:DB$ Goad | ValidTgts$ Creature.OppCtrl | SubAbility$ P", "SVar:P:DB$ Pump | Defined$ Targeted | KW$ HIDDEN CARDNAME can't block. | IsCurse$ True"]));
    const x = tok(a, "Bear", 2, 2), other = tok(b, "Bear", 1, 1);
    t.fire({ kind: "declared", attackers: [pm], ctl: me, defender: a });
    expect([a.goaders(x), a.canBlock(x, pm), b.canBlock(other, pm)]).toEqual([[me], false, true]);
    a.cleanup();
    expect(a.canBlock(x, pm)).toBe(true);
  });
});

describe("spells", () => {
  it("chooses the mode that does the most, and is cast at a table (Abrade)", () => {
    const abrade = read("Abrade", "Instant", ["A:SP$ Charm | Choices$ D,A", "SVar:D:DB$ DealDamage | ValidTgts$ Creature | NumDmg$ 3 | SpellDescription$ 3 damage.", "SVar:A:DB$ Destroy | ValidTgts$ Artifact | SpellDescription$ Destroy artifact."], "Choose one —");
    expect([abrade.m.ignored, me.held(abrade.m), me.interactionScore(abrade.m) < 0]).toEqual([[], false, true]);
    const rock = put(a, read("Rock", "Artifact", ["A:AB$ Mana | Cost$ T | Produced$ C | Amount$ 2"]));
    me.resolve(abrade.m.spell, "Abrade");
    expect(a.bf.includes(rock)).toBe(false);
    const bear = tok(a, "Wurm", 5, 3);
    expect(me.interactionScore(abrade.m)).toBeGreaterThan(0);
    me.resolve(abrade.m.spell, "Abrade");
    expect(a.bf.includes(bear)).toBe(false);
  });

  it("a mode that isn't simulated is listed (Untimely Malfunction)", () => {
    const s = read("Untimely Malfunction", "Instant", ["A:SP$ Charm | Choices$ D,C", "SVar:D:DB$ Destroy | ValidTgts$ Artifact | SpellDescription$ Destroy.", "SVar:C:DB$ ChangeTargets | TargetType$ SpellAbility | SpellDescription$ Change the target."], "Choose one —");
    expect([s.m.ignored, me.held(s.m)]).toEqual([["Change the target."], false]);
  });

  it("World at War: what attacked untaps, and there's a real second combat after the second main phase", () => {
    const s = read("World at War", "Sorcery", ["A:SP$ AddPhase | ExtraPhase$ Combat | FollowedBy$ Main2 | ExtraPhaseDelayedTriggerExecute$ U | SpellDescription$ Extra combat.", "SVar:U:DB$ UntapAll | ValidCards$ Creature.attackedThisTurn"]);
    expect(s.m.spell.map((e) => e.k)).toEqual(["untap", "extraCombat"]);
    lands(me, 1);
    const bear = tok(me, "Bear", 3, 3);
    me.hand = [s];
    me.library = me.library.slice(0, 30);
    let combats = 0;
    const tc = me.tableCombat.bind(me);
    me.tableCombat = () => { combats++; tc(); };
    me.takeTurn?.();
    if (!combats) t.seatTurn(me, 2, c, me);
    expect(combats).toBe(2);
    expect([a, b, c].reduce((n: number, q: any) => n + 40 - q.life, 0)).toBe(6);
    expect(me.bf.includes(bear)).toBe(true);
  });

  it("the first two creatures each turn make Treasures (Rose Room Treasurer)", () => {
    put(me, read("Treasurer", "1/1 Creature — Ogre", ["T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Creature.YouCtrl+Other | Execute$ T | TriggerDescription$ Treasure.",
      "SVar:T:DB$ Token | TokenScript$ c_a_treasure_sac | ConditionCheckSVar$ R | ConditionSVarCompare$ LE2", "SVar:R:Count$ResolvedThisTurn"]));
    for (let i = 0; i < 4; i++) tok(me, "Tribble", 1, 1);
    expect(me.bf.filter((x: any) => x.token === "Treasure").length).toBe(2);
  });
});

describe("conditions, limits and keywords", () => {
  it("Wayward Swordtooth can't attack or block without the city's blessing, then keeps it", () => {
    const s = put(me, read("Wayward Swordtooth", "5/5 Creature — Dinosaur", ["K:Ascend", "S:Mode$ CantAttack,CantBlock | ValidCard$ Card.Self | CheckSVar$ X | Description$ Not yet.", "SVar:X:Count$Blessing.0.1"]));
    const x = tok(a, "Bear", 2, 2);
    expect([s.card.m.ignored, me.cantAttack(s), me.canBlock(s, x)]).toEqual([[], true, false]);
    lands(me, 9);
    expect([me.cantAttack(s), me.canBlock(s, x)]).toEqual([false, true]);
    for (const l of me.lands()) destroy(me, l);
    expect(me.cantAttack(s)).toBe(false);
  });

  it("a once-each-turn trigger happens once, and again next turn", () => {
    put(me, read("Banditry", "Enchantment", ["T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature.OppCtrl | ActivationLimit$ 1 | Execute$ T | TriggerDescription$ Treasure.", "SVar:T:DB$ Token | TokenScript$ c_a_treasure_sac"]));
    const made = () => me.bf.filter((x: any) => x.token === "Treasure").length;
    for (let i = 0; i < 3; i++) destroy(a, tok(a, "Bear", 1, 1));
    expect(made()).toBe(1);
    for (const p of t.players) p.cleanup(); // an opponent's turn ends
    destroy(a, tok(a, "Bear", 1, 1));
    expect(made()).toBe(2);
  });

  it("checks metalcraft, the second card drawn, and conditions on an amount", () => {
    const gain = (...params: string[]) => put(me, read("G", "Enchantment", [`T:Mode$ ${params.join(" | ")} | Execute$ G | TriggerDescription$ Gain 1.`, "SVar:G:DB$ GainLife | LifeAmount$ 1", "SVar:X:Count$Valid Creature.YouCtrl"]));
    const upkeep = () => t.fire({ kind: "phase", phase: "Upkeep", player: me });
    const fair = gain("Phase", "Phase$ Upkeep", "ValidPlayer$ You", "Metalcraft$ True");
    upkeep();
    for (let i = 0; i < 3; i++) put(me, read("Rock", "Artifact", []));
    expect(me.life).toBe(40);
    upkeep();
    expect(me.life).toBe(41);
    destroy(me, fair);
    const second = gain("Drawn", "ValidCard$ Card.YouCtrl", "Number$ 2");
    for (const want of [41, 42, 42]) { me.draw(1); expect(me.life).toBe(want); }
    destroy(me, second);
    expect(gain("Phase", "Phase$ Upkeep", "ValidPlayer$ You", "CheckSVar$ X", "SVarCompare$ GE1").card.m.ignored).toEqual([]);
    upkeep();
    expect(me.life).toBe(42);
    tok(me, "Bear", 1, 1);
    upkeep();
    expect(me.life).toBe(43);
  });

  it("lists a condition it can't check, on triggers and statics", () => {
    const gaps = (...lines: string[]) => read("X", "Enchantment", lines).m.ignored.length;
    expect(gaps("T:Mode$ Phase | Phase$ Upkeep | CheckSVar$ X | Execute$ D | TriggerDescription$ Draw.", "SVar:D:DB$ Draw | NumCards$ 1", "SVar:X:Count$Domain")).toBe(1);
    expect(gaps("T:Mode$ Phase | Phase$ Upkeep | Delirium$ True | Execute$ D | TriggerDescription$ Draw.", "SVar:D:DB$ Draw | NumCards$ 1")).toBe(1);
    expect(gaps("S:Mode$ CantAttack | ValidCard$ Creature | CheckSVar$ X | Description$ No.", "SVar:X:Count$Domain")).toBe(1);
  });

  it("lists keywords it doesn't play without calling the card unread", () => {
    const m = read("Ninja", "3/2 Creature — Ninja", ["K:Flying", "K:Morph:R R", "K:Splice:Arcane:1", "K:Ninjutsu:U", "K:Protection:Card.Blue:blue"]).m;
    expect([m.ignored, m.minor]).toEqual([[], ["Morph", "Splice"]]);
    expect(read("Bird", "1/1 Creature — Bird", ["K:Flying"]).m.minor).toBe(undefined);
    expect(read("Clone", "0/0 Creature — Shapeshifter", ["K:ETBReplacement:Copy:DBCopy:Optional"]).m.ignored.length).toBe(1);
  });
});

describe("combat keywords", () => {
  const grant = (kw: string) => put(me, read(`Gives ${kw}`, "Enchantment", [`S:Mode$ Continuous | Affected$ Creature.YouCtrl | AddKeyword$ ${kw} | Description$ ${kw}.`]));
  const swing = (p: any, at: any, xs: any[]) => { p.combatNo = 1; p.attackersNow = xs.length; p.attackWith(at, xs, [], false, undefined, 0); };

  it("battle cry: each other attacker gets +1/+0, for each one", () => {
    const h = put(me, read("Hero", "3/4 Creature — Human", ["K:Battle cry"])), k = put(me, read("Paladin", "3/1 Creature — Human", ["K:Battle cry"])), x = tok(me, "Bear", 2, 2);
    expect(h.card.m.minor).toBe(undefined);
    swing(me, a, [h, k, x]);
    expect([me.powerOf(h), me.powerOf(k), me.powerOf(x), a.life]).toEqual([4, 4, 4, 28]);
  });

  it("exalted counts every source, on lands too, but only for one attacking alone", () => {
    const x = tok(me, "Bear", 2, 2), y = tok(me, "Bear", 2, 2);
    put(me, read("Champion", "0/1 Creature — Goblin", ["K:Exalted"]));
    const war = { ...read("Cathedral of War", "Land", ["K:Exalted", "A:AB$ Mana | Cost$ T | Produced$ C"]) };
    me.putLand(war, war.m.land, false);
    swing(me, a, [x, y]);
    expect([me.powerOf(x), a.life]).toEqual([2, 36]);
    x.tapped = false;
    swing(me, b, [x]);
    expect([me.powerOf(x), me.toughnessOf(x), b.life]).toEqual([4, 4, 36]);
    me.attackersNow = 2; // alone at C, but not the only attacker
    me.attackWith(c, [y], [], false, undefined, 0);
    expect(me.powerOf(y)).toBe(2);
  });

  it("prowess: +1/+1 for a noncreature spell, not for a creature", () => {
    const s = put(me, read("Swiftspear", "1/2 Creature — Human", ["K:Haste", "K:Prowess"]));
    const bolt = read("Draw", "Sorcery", ["A:SP$ Draw | NumCards$ 1"]), bear = read("Bear", "2/2 Creature — Bear", []);
    me.hand = [bolt, bear];
    me.cast(bear, false, { generic: 0, pips: [], x: 0 }, 0, [], true);
    expect(me.powerOf(s)).toBe(1);
    me.cast(bolt, false, { generic: 0, pips: [], x: 0 }, 0, [], true);
    expect([me.powerOf(s), me.toughnessOf(s)]).toEqual([2, 3]);
  });

  it("flanking shrinks blockers without it; bushido grows both fighters", () => {
    const x = tok(me, "Knight", 2, 2), b1 = tok(a, "Bear", 2, 2), b2 = tok(a, "Bear", 2, 2);
    grant("Flanking");
    b2.tempKw = ["Flanking"];
    me.blockBoosts([x], new Map([[x, [b1, b2]]]), a, false);
    expect([a.toughnessOf(b1), a.toughnessOf(b2), me.powerOf(x)]).toEqual([1, 2, 2]);
    const f = put(me, read("Fumiko", "3/2 Creature — Human", ["S:Mode$ Continuous | AffectedDefined$ Self | AddKeyword$ Bushido:X | Description$ x", "SVar:X:Count$Valid Creature.attacking"]));
    expect(f.card.m.ignored).toEqual([]);
    for (const z of [f, x]) z.attacking = true;
    me.blockBoosts([f], new Map([[f, [b2]]]), a, false);
    expect([me.powerOf(f), me.toughnessOf(f), a.powerOf(b2)]).toEqual([5, 4, 2]);
  });

  it("provoke makes a creature it beats block, even a tapped one, but not one that would beat it", () => {
    grant("Provoke");
    const x = tok(me, "Sliver", 4, 4), weak = tok(a, "Elf", 3, 2), strong = tok(a, "Wurm", 6, 6);
    weak.tapped = strong.tapped = true;
    const blocks = new Map<any, any[]>();
    a.permValue = (p: any) => (p === weak ? 9 : 5);
    me.blockBoosts([x], blocks, a, false);
    expect([blocks.get(x), weak.tapped, strong.tapped]).toEqual([[weak], false, true]);
    const none = new Map<any, any[]>();
    me.blockBoosts([x], none, a, true); // already lethal: nothing to gain
    expect(none.size).toBe(0);
  });

  it("fear: only artifact and black creatures block it", () => {
    const d = put(me, read("Dread", "6/6 Creature — Elemental", ["K:Fear"]));
    const green = tok(a, "Bear", 2, 2), black = tok(a, "Rat", 1, 1), metal = put(a, read("Golem", "3/3 Artifact Creature — Golem", []));
    black.card.m = { ...black.card.m, colors: ["B"] };
    expect([green, black, metal].map((x) => a.canBlock(x, d))).toEqual([false, true, true]);
  });

  it("Ghostly Possession: no combat damage to it or from it", () => {
    const x = tok(a, "Wurm", 6, 6), y = tok(me, "Bear", 2, 2);
    const aura = put(me, read("Possession", "Enchantment — Aura", ["K:Enchant:Creature", "SVar:AttachAILogic:Curse", "S:Mode$ Continuous | AffectedDefined$ Enchanted | AddKeyword$ Prevent all combat damage that would be dealt to and dealt by CARDNAME. | Description$ x"]));
    expect([aura.card.m.ignored, aura.attachedTo]).toEqual([[], x.uid]);
    expect(a.fight(x, [], false).through).toBe(0);
    expect(a.fight(x, [y], false)).toMatchObject({ aDies: false, bDie: [] });
  });
});

describe("protection and ward", () => {
  const color = (x: any, col: string) => { x.card.m = { ...x.card.m, colors: [col] }; return x; };

  it("protection from a color: can't be blocked, damaged or targeted by it", () => {
    const champ = put(me, read("Champion", "1/1 Creature — Human", ["K:Protection from black", "K:Protection from red"]));
    const red = color(tok(a, "Goblin", 5, 5), "R"), white = color(tok(a, "Knight", 5, 5), "W");
    expect([a.canBlock(red, champ), a.canBlock(white, champ)]).toEqual([false, true]);
    expect([a.fight(red, [champ], false).bDie.length, a.fight(white, [champ], false).bDie.length]).toEqual([0, 1]);
    const bolt = { ...read("Bolt", "Instant", ["A:SP$ DealDamage | ValidTgts$ Creature | NumDmg$ 3"]).m, colors: ["R"] as any[] };
    a.asking = bolt;
    expect(a.bestTarget(bolt.spell[0])).toBe(null);
    a.asking = { ...bolt, colors: ["W"] };
    expect(a.bestTarget(bolt.spell[0]).perm).toBe(champ);
    expect(a.interactionScore(bolt)).toBeLessThan(0);
  });

  it("protection from a type, from a chosen color, and from a red board wipe", () => {
    const g = put(me, read("Greensleeves", "3/3 Creature — Sorcerer", ["K:Protection:Planeswalker", "K:Protection:Wizard"]));
    const wiz = tok(a, "Wizard", 2, 2), bear = tok(a, "Bear", 2, 2);
    expect([a.canBlock(wiz, g), a.canBlock(bear, g)]).toEqual([false, true]);
    const champ = put(me, read("Champion", "1/1 Creature — Human", ["K:Protection from red"])), other = tok(me, "Bear", 1, 1);
    const act = read("Blasphemous Act", "Sorcery", ["A:SP$ DamageAll | NumDmg$ 13 | ValidCards$ Creature"]);
    act.m.colors = ["R"];
    a.hand = [act];
    a.cast(act, false, { generic: 0, pips: [], x: 0 }, 0, [], true);
    expect([me.bf.includes(champ), me.bf.includes(other)]).toEqual([true, false]);
  });

  it("Equipment can give protection; red Equipment can't go on it", () => {
    const x = tok(me, "Bear", 2, 2);
    const sword = put(me, read("Sword", "Artifact — Equipment", ["K:Equip:2", "S:Mode$ Continuous | AffectedDefined$ Equipped | AddPower$ 2 | AddKeyword$ Protection from red & Protection from green | Description$ x"]));
    expect(sword.card.m.ignored).toEqual([]);
    sword.attachedTo = x.uid;
    t.ticks++;
    expect(a.canBlock(color(tok(a, "Goblin", 1, 1), "R"), x)).toBe(false);
    const red = put(me, read("Axe", "Artifact — Equipment", ["K:Equip:0"]));
    red.card.m = { ...red.card.m, colors: ["R"] };
    expect(me.protectedFrom(x, { m: red.card.m, perm: red })).toBe(true);
  });

  it("ward is paid, or counters what targeted it; we don't start what we can't pay for", () => {
    const w = put(a, read("Campus Composer", "3/4 Creature — Bard", ["K:Ward:2"]));
    const kill = read("Kill", "Sorcery", ["A:SP$ Destroy | ValidTgts$ Creature.OppCtrl"]);
    expect(me.interactionScore(kill.m)).toBeLessThan(0);
    lands(me, 3); // one for the spell, two for ward
    expect(me.interactionScore(kill.m)).toBeGreaterThan(0);
    me.resolve(kill.m.spell, "Kill");
    expect([a.bf.includes(w), me.lands().filter((l: any) => l.tapped).length]).toEqual([false, 2]);
    const life = put(a, read("Amalia", "2/2 Creature — Vampire", ["K:Ward:PayLife<3>"]));
    me.resolve(kill.m.spell, "Kill");
    expect([a.bf.includes(life), me.life]).toEqual([false, 37]);
    const third = put(a, read("Composer", "3/4 Creature — Bard", ["K:Ward:2"]));
    expect(me.payWard(third, "Kill")).toBe(false); // nothing left to pay with
    expect(a.payWard(third, "our own")).toBe(true);
  });
});

describe("token copies", () => {
  it("copies the best creature with its abilities, never our own legend", () => {
    const etb = ["T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ D | TriggerDescription$ Draw.", "SVar:D:DB$ Draw | NumCards$ 1"];
    put(me, read("Legend", "9/9 Legendary Creature — God", []));
    put(me, read("Drawer", "2/2 Creature — Elf", etb));
    const s = read("Counterpart", "Instant", ["A:SP$ CopyPermanent | ValidTgts$ Creature.YouCtrl | SpellDescription$ Copy."]);
    const hand = me.hand.length;
    me.resolve(s.m.spell, "Counterpart");
    const copy = me.bf[me.bf.length - 1];
    expect([s.m.ignored, copy.card.name, copy.token, me.powerOf(copy), me.hand.length - hand]).toEqual([[], "Drawer", "creature", 2, 1]);
  });

  it("changes what the copy says to (Croaking Counterpart), and can copy theirs", () => {
    const big = tok(a, "Wurm", 6, 6);
    const s = read("Croaking", "Sorcery", ["A:SP$ CopyPermanent | ValidTgts$ Creature.nonFrog | SetPower$ 1 | SetToughness$ 1 | SetCreatureTypes$ Frog | SpellDescription$ Frog."]);
    me.resolve(s.m.spell, "Croaking");
    const frog = me.bf[me.bf.length - 1];
    expect([me.powerOf(frog), me.toughnessOf(frog), me.typed(frog.card.m, "Frog", { perm: frog }), me.typed(frog.card.m, "Wurm", { perm: frog }), a.powerOf(big)]).toEqual([1, 1, true, false, 6]);
    destroy(a, big);
    expect(me.castable({ ...s }, false)).toBe(null); // only a Frog left: nothing to copy
  });
});

describe("other ways to cast a card", () => {
  const ways = (p: any) => p.otherWays().map((x: any) => `${x.name}:${x.way}${x.times ?? ""}`);
  const cost0 = { generic: 0, pips: [], x: 0 };
  /** Cast it that way, paying for it. */
  const castAs = (p: any, name: string, way: string, times?: number) => {
    const card = p.otherWays().find((x: any) => x.name === name && x.way === way && (times == null || x.times === times));
    const how = card && p.castable(card, false);
    if (!how) return null;
    p.cast(card, false, how.cost, how.x, []);
    return how.cost;
  };
  const tapped = () => me.lands().filter((l: any) => l.tapped).length;

  it("offspring costs more and makes a 1/1 copy that works", () => {
    const script = ["K:Offspring:2", "T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Creature.Other+YouCtrl | Execute$ D | TriggerDescription$ Ping.", "SVar:D:DB$ DealDamage | Defined$ Player.Opponent | NumDmg$ 1"];
    me.hand = [read("Instigator", "1/3 Creature — Lizard", script)];
    lands(me, 2);
    expect(castAs(me, "Instigator", "offspring")).toBe(null); // {1} + {2}
    lands(me, 1);
    expect(me.chooseSpell("main").card.way).toBe("offspring"); // worth the extra mana when we have it
    castAs(me, "Instigator", "offspring");
    const all = me.bf.filter((x: any) => x.card.name === "Instigator");
    expect([tapped(), all.length, all.map((x: any) => me.powerOf(x)), all.map((x: any) => me.toughnessOf(x)), me.hand.length]).toEqual([3, 2, [1, 1], [3, 1], 0]);
    const life = a.life;
    tok(me, "Bear", 1, 1);
    expect(life - a.life).toBe(2); // both of them see it
  });

  it("kicker makes five copies instead of one; strive copies more creatures, with haste, until the end step", () => {
    const rite = ["K:Kicker:5", "A:SP$ CopyPermanent | ValidTgts$ Creature | NumCopies$ X | SpellDescription$ Copy.", "SVar:X:Count$Kicked.5.1"];
    const bear = tok(me, "Bear", 2, 2);
    for (const [way, want] of [[null, 1], ["kicker", 5]] as const) {
      const r = read("Rite", "Sorcery", rite);
      expect(r.m.ignored).toEqual([]);
      me.hand = [r];
      const before = me.bf.length;
      if (way) { lands(me, 6); expect(castAs(me, "Rite", way)).toMatchObject({ generic: 6 }); } else me.cast(r, false, cost0, 0, [], true);
      expect(me.bf.filter((x: any) => !x.asLand).length - before).toBe(want);
      for (const x of me.bf.filter((x: any) => x.token && x !== bear)) destroy(me, x);
      for (const l of me.lands()) l.tapped = false;
    }
    tok(me, "Elf", 1, 1);
    me.hand = [read("Twinflame", "Sorcery", ["K:Strive:2", "A:SP$ CopyPermanent | ValidTgts$ Creature.YouCtrl | TargetMax$ M | AddKeywords$ Haste | AtEOT$ Exile | SpellDescription$ Copy.", "SVar:M:Count$Valid Creature.YouCtrl"])];
    castAs(me, "Twinflame", "strive", 1);
    const copies = me.bf.filter((x: any) => x.exileAtEnd);
    expect([copies.map((x: any) => x.card.name).sort(), copies.every((x: any) => me.kw(x, "Haste"))]).toEqual([["Bear token", "Elf token"], true]);
    me.endStep?.();
    for (const x of copies) if (me.bf.includes(x)) me.removePerm(x, "exile", "end", me, false, true);
    expect(me.bf.filter((x: any) => x.exileAtEnd).length).toBe(0);
  });

  it("overload hits everything, hexproof or not, and nothing of ours", () => {
    const rock = (p: any, ...k: string[]) => put(p, read("Rock", "Artifact", k));
    const mine = rock(me), theirs = [rock(a), rock(a, "K:Hexproof"), rock(b)];
    me.hand = [read("Vandalblast", "Sorcery", ["A:SP$ Destroy | ValidTgts$ Artifact.YouDontCtrl | SpellDescription$ Destroy.", "K:Overload:4"])];
    lands(me, 4);
    me.policy = { ...me.policy, removalMin: 0 };
    for (const r of theirs) r.card.m = { ...r.card.m, mana: { cost: 0, out: [["C"], ["C"], ["C"]] } };
    expect(castAs(me, "Vandalblast", "overload")).toMatchObject({ generic: 4 });
    expect([me.bf.includes(mine), a.bf.length, b.bf.length, me.graveyard.map((x: any) => x.name)]).toEqual([true, 0, 0, ["Vandalblast"]]);
  });

  it("flashback casts from the graveyard once, then it's exiled", () => {
    me.graveyard = [read("Think Twice", "Instant", ["K:Flashback:3", "A:SP$ Draw | SpellDescription$ Draw a card."], "Draw a card.")];
    expect(castAs(me, "Think Twice", "flashback")).toBe(null);
    lands(me, 3);
    castAs(me, "Think Twice", "flashback");
    expect([me.hand.length, me.graveyard.length, me.exile.map((x: any) => x.name), ways(me), tapped()]).toEqual([1, 0, ["Think Twice"], [], 3]);
  });

  it("unearth: back with haste, then exiled at the end step or if it would leave", () => {
    const script = ["K:Unearth:2"];
    me.graveyard = [read("Sentinel", "4/3 Artifact Creature — Insect", script), read("Other", "4/3 Creature — Insect", script)];
    lands(me, 4);
    castAs(me, "Sentinel", "unearth");
    castAs(me, "Other", "unearth");
    const [x, y] = ["Sentinel", "Other"].map((n) => me.bf.find((p: any) => p.card.name === n));
    expect([me.kw(x, "Haste"), x.exileAtEnd, x.enteredFrom, me.castThisTurn]).toEqual([true, true, "Graveyard", []]); // not cast
    destroy(me, y);
    expect([me.exile.map((p: any) => p.name), me.graveyard]).toEqual([["Other"], []]);
  });

  it("disturb casts the back face, and it's exiled instead of dying", () => {
    const script = ["K:Disturb:1", "AlternateMode:DoubleFaced", "", "ALTERNATE", "", "Name:Ghost", "ManaCost:no cost", "Types:Creature Spirit", "PT:1/1", "K:Flying"];
    me.graveyard = [read("Veteran", "2/2 Creature — Human", script)];
    lands(me, 1);
    castAs(me, "Veteran", "disturb");
    const g = me.bf.find((p: any) => p.card.name === "Ghost");
    expect([me.powerOf(g), me.kw(g, "Flying"), me.graveyard.length]).toEqual([1, true, 0]);
    destroy(me, g);
    expect([me.exile.map((p: any) => p.name), me.graveyard.length]).toEqual([["Veteran"], 0]);
  });

  it("evoke and warp are only for when the full cost is too much", () => {
    const draw = ["T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ D | TriggerDescription$ Draw.", "SVar:D:DB$ Draw | NumCards$ 2"];
    const mk = (name: string, kw: string, extra: string[] = []) => { const x = read(name, "2/2 Creature — Elemental", [kw, ...extra]); x.m.cost = { generic: 5, pips: [], x: 0 }; return x; };
    me.hand = [mk("Mulldrifter", "K:Evoke:2", draw), mk("Harmonizer", "K:Warp:2")];
    lands(me, 5);
    expect(ways(me)).toEqual([]);
    me.bf = me.bf.slice(0, 4);
    expect(ways(me)).toEqual(["Mulldrifter:evoke", "Harmonizer:warp"]);
    castAs(me, "Mulldrifter", "evoke");
    expect([me.graveyard.map((x: any) => x.name), me.hand.length]).toEqual([["Mulldrifter"], 3]);
    castAs(me, "Harmonizer", "warp");
    const h = me.bf.find((p: any) => p.card.name === "Harmonizer");
    expect([h.exileAtEnd, h.warped]).toEqual([true, true]);
    me.removePerm(h, "exile", "end step", me, false, true);
    expect([me.warped.map((x: any) => x.name), me.exile.map((x: any) => x.name)]).toEqual([["Harmonizer"], ["Harmonizer"]]);
    for (const l of me.lands()) l.tapped = false;
    lands(me, 1);
    const again = me.chooseSpell("main");
    expect(again.card.name).toBe("Harmonizer"); // cast from exile, for its full cost
    me.cast(again.card, false, again.cost, 0, []);
    expect([me.warped.length, me.exile.length, me.bf.some((p: any) => p.card.name === "Harmonizer")]).toEqual([0, 0, true]);
  });

  it("warped, then exiled by someone else: not castable", () => {
    me.hand = [read("H", "2/2 Creature — Elf", [])];
    const h = put(me, me.hand.pop());
    h.exileAtEnd = h.warped = true;
    me.removePerm(h, "exile", "Swords", a, false);
    expect(me.warped).toEqual([]);
  });

  it("convoke taps creatures that aren't attacking; improvise taps artifacts", () => {
    const ranks = read("Ranks", "Sorcery", ["K:Convoke", "A:SP$ Draw | NumCards$ 1"]);
    ranks.m.cost = { generic: 2, pips: [], x: 0 };
    const x = tok(me, "Bear", 2, 2), y = tok(me, "Bear", 2, 2);
    me.hand = [ranks];
    me.phaseNow = "main 1";
    expect(me.castable(ranks, false)).toBe(null); // they could attack
    me.phaseNow = "main 2";
    const how = me.castable(ranks, false);
    me.cast(ranks, false, how.cost, 0, []);
    expect([x.tapped, y.tapped]).toEqual([true, true]);
    const whir = read("Whir", "Instant", ["K:Improvise", "A:SP$ Draw | NumCards$ 1"], "Draw a card."), plain = read("Plain", "Sorcery", ["A:SP$ Draw | NumCards$ 1"]);
    const rock = put(me, read("Trinket", "Artifact", []));
    expect([!!me.castable(whir, false), !!me.castable(plain, false)]).toEqual([true, false]);
    put(me, read("Statuary", "Artifact", ["S:Mode$ Continuous | Affected$ Card.nonArtifact+YouCtrl | AffectedZone$ Stack | AddKeyword$ Improvise | Description$ x"]));
    expect(!!me.castable(plain, false)).toBe(true);
    expect(rock.tapped).toBe(false);
  });

  it("rebound: exiled when cast from hand, then cast once more, free, next upkeep", () => {
    const r = read("Surge", "Sorcery", ["K:Rebound", "A:SP$ GainLife | LifeAmount$ 2"]);
    me.hand = [r];
    me.cast(r, false, cost0, 0, [], true);
    expect([me.life, me.exile.length, me.rebounding.length, me.graveyard.length]).toEqual([42, 1, 1, 0]);
    me.library = me.library.slice(0, 20);
    t.seatTurn(me, 2, c, me);
    expect([me.life, me.exile.length, me.rebounding.length, me.graveyard.map((x: any) => x.name)]).toEqual([44, 0, 0, ["Surge"]]);
  });

  it("World at War's rebound: the extra combat comes after the second main phase", () => {
    const s = read("World at War", "Sorcery", ["K:Rebound", "A:SP$ AddPhase | ExtraPhase$ Combat | FollowedBy$ Main2 | ExtraPhaseDelayedTriggerExecute$ U | SpellDescription$ Extra combat.", "SVar:U:DB$ UntapAll | ValidCards$ Creature.attackedThisTurn"]);
    tok(me, "Bear", 3, 3);
    me.exile = [s];
    me.rebounding = [s];
    me.library = me.library.slice(0, 20);
    const order: string[] = [];
    const main = me.main.bind(me), fight = me.tableCombat.bind(me);
    me.main = (l: string) => { order.push(l); main(l); };
    me.tableCombat = () => { order.push("combat"); fight(); };
    t.seatTurn(me, 2, c, me);
    expect(order).toEqual(["main 1", "combat", "main 2", "combat", "main 2"]);
    expect([a, b, c].reduce((n: number, q: any) => n + 40 - q.life, 0)).toBe(6);
  });

  it("ninjutsu swaps an unblocked attacker for a better Ninja, which hits", () => {
    const ninja = read("Avenger", "6/5 Creature — Ninja", ["K:Ninjutsu:2"]);
    me.hand = [ninja];
    const small = put(me, read("Rat", "1/1 Creature — Rat", []));
    lands(me, 2);
    me.combatNo = 1;
    me.attackWith(a, [small], [], false, undefined, 0);
    const n = me.bf.find((p: any) => p.card === ninja);
    expect([a.life, n?.tapped, me.hand.map((x: any) => x.name), tapped()]).toEqual([34, true, ["Rat"], 2]);
    // Not for a blocked attacker, or one that's as good.
    me.hand = [read("Weak", "2/2 Creature — Ninja", ["K:Ninjutsu:0"])];
    n.tapped = false;
    me.attackWith(b, [n], [], false, undefined, 0);
    expect(me.hand.length).toBe(1);
  });

  it("reconfigure: attached when that's worth more, and not a creature meanwhile", () => {
    const blades = put(me, read("Lizard Blades", "1/1 Artifact Creature — Equipment Lizard", ["K:Double Strike", "K:Reconfigure:2", "S:Mode$ Continuous | AffectedDefined$ Equipped | Affected$ Creature | AddKeyword$ Double Strike | Description$ x"]));
    lands(me, 2);
    tok(me, "Elf", 1, 1);
    expect(me.reconfigure()).toBe(false); // not for an extra 1
    const big = tok(me, "Wurm", 5, 5);
    expect(me.equip()).toBe(true);
    expect([me.isCreature(blades), me.kw(big, "Double Strike")]).toEqual([false, true]);
    destroy(me, big);
    expect([me.isCreature(blades), me.bf.includes(blades)]).toEqual([true, true]);
  });

  it("flash: creatures wait for the end of the turn before ours, and Quick Sliver lets others", () => {
    const sky = read("Skylasher", "2/2 Creature — Insect", ["K:Flash"]), bear = read("Bear", "2/2 Creature — Sliver", []);
    lands(me, 2);
    me.hand = [sky];
    expect([me.chooseSpell("main"), me.chooseSpell("eot")?.card.name]).toEqual([null, "Skylasher"]);
    me.hand = [bear];
    expect([me.chooseSpell("main")?.card.name, me.chooseSpell("eot")]).toEqual(["Bear", null]);
    put(a, read("Quick Sliver", "1/1 Creature — Sliver", ["S:Mode$ CastWithFlash | ValidCard$ Sliver | ValidSA$ Spell | Caster$ Player | Description$ Any player."]));
    expect(me.chooseSpell("eot")?.card.name).toBe("Bear");
  });

  it("cycling trades a cheap card late in the game; X counters are added as it enters", () => {
    const f = read("Faeries", "1/1 Creature — Faerie", ["K:Cycling:2"]);
    me.hand = [f];
    lands(me, 2);
    me.turn = 3;
    expect(me.cycle()).toBe(false);
    me.turn = 8;
    expect(me.cycle()).toBe(true);
    expect([me.hand.length, me.graveyard.map((x: any) => x.name), tapped()]).toEqual([1, ["Faeries"], 2]);
    const serpent = read("Serpent", "2/1 Creature — Serpent", ["K:etbCounter:P1P0:X", "SVar:X:Count$xPaid"]);
    expect(serpent.m.minor).toBe(undefined);
    me.hand = [serpent];
    me.cast(serpent, false, cost0, 4, [], true);
    const s = me.bf.find((p: any) => p.card === serpent);
    expect([me.powerOf(s), me.toughnessOf(s)]).toEqual([6, 1]);
  });
});

describe("reports", () => {
  it("can be written with an Aura stuck in hand for want of a creature", () => {
    const aura = read("Impetus", "Enchantment — Aura", ["K:Enchant:Creature", "S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | AddPower$ 2 | Goad$ True | Description$ x"]);
    const game = { turns: [], finalHand: [{ name: "Impetus", why: me.heldWhy(aura) }, { name: "Bear", why: "{1}{G}" }] };
    expect(stuckCards([game] as any)).toEqual([{ label: "Impetus (nothing to put it on)", n: 1 }, { label: "Bear (couldn't afford {1}{G})", n: 1 }]);
  });
});

describe("board wipes", () => {
  const wrath = () => read("Wrath", "Sorcery", ["A:SP$ DestroyAll | ValidCards$ Creature"]);
  const deluge = () => read("Toxic Deluge", "Sorcery", ["A:SP$ PumpAll | Cost$ 2 B PayLife<X> | ValidCards$ Creature | NumAtt$ -X | NumDef$ -X", "SVar:X:Count$xPaid"]);
  const value = (p: any, card = wrath()) => p.wipeValue(card.m.spell[0]);

  it("counts our share of what the opponents lose, and all of what we lose", () => {
    const x = tok(a, "Bear", 4, 4), worth = a.permValue(x) * me.ownerWeight(a);
    expect(value(me)).toBeCloseTo(worth / 3);
    for (const q of [b, c]) { q.life = 0; q.alive = false; }
    expect(value(me)).toBeCloseTo(a.permValue(x) * me.ownerWeight(a)); // one opponent left: all of it
    const mine = tok(me, "Bear", 4, 4);
    expect(value(me)).toBeCloseTo(a.permValue(x) * me.ownerWeight(a) - 1.3 * me.permValue(mine));
  });

  it("isn't cast for early small creatures spread over the table, but is for a real threat", () => {
    for (const q of [a, b, c]) { tok(q, "Elf", 1, 1); tok(q, "Bear", 2, 2); }
    expect(me.interactionScore(wrath().m)).toBeLessThan(0);
    for (let i = 0; i < 4; i++) tok(a, "Wurm", 6, 6);
    expect(me.interactionScore(wrath().m)).toBeGreaterThan(0);
  });

  it("the bonus for facing lethal only counts if it saves us", () => {
    const big = tok(a, "Wurm", 9, 9);
    me.life = 8;
    const saved = value(me);
    me.life = 30;
    expect(saved - value(me)).toBeCloseTo(10);
    me.life = 8;
    const safe = tok(b, "God", 9, 9);
    safe.tempKw = ["Indestructible"];
    expect(value(me)).toBeLessThan(saved); // B still kills us, so no bonus
    expect([a.bf.includes(big), b.bf.includes(safe)]).toEqual([true, true]); // only weighed, not cast
  });

  it("life is worth more the less we have: smaller X, and not cast when it's too much", () => {
    expect(me.lifeCost(3)).toBeCloseTo(36 / 37);
    me.life = 13;
    expect(me.lifeCost(3)).toBeCloseTo(3.6);
    me.life = 40;
    for (let i = 0; i < 6; i++) tok(a, "Wurm", 5, 5);
    const e = deluge().m.spell[0];
    expect(me.shrinkX(e)).toBe(5);
    const rich = me.interactionScore(deluge().m);
    me.life = 18;
    a.creatures().forEach((x: any) => { x.sick = true; });
    expect(me.lifeCost(5)).toBeGreaterThan(4);
    expect(rich).toBeGreaterThan(0);
  });

  it("the fixed opponents keep the rules they had", () => {
    const x = tok(a, "Bear", 4, 4);
    me.fixed = true;
    expect(value(me)).toBeCloseTo(a.permValue(x) * me.ownerWeight(a));
    me.life = 13;
    expect(me.lifeCost(3)).toBeCloseTo(0.9);
  });
});

describe("graveyard keywords", () => {
  const ZASK = ["S:Mode$ Continuous | Affected$ Land.YouOwn,Insect.YouOwn | MayPlay$ True | AffectedZone$ Graveyard | Description$ Play lands and Insects from the graveyard."];
  const lib = (n: number) => { me.library = me.library.slice(0, n); };

  it("dredge replaces a draw, when the graveyard is useful and the library can spare it", () => {
    const imp = read("Stinkweed Imp", "1/2 Creature — Imp", ["K:Dredge:5"]);
    expect([imp.m.dredge, imp.m.minor]).toEqual([5, undefined]);
    me.graveyard = [imp];
    lib(60);
    me.draw(1);
    expect([me.hand.includes(imp), me.library.length]).toEqual([false, 59]); // nothing to use a graveyard for
    put(me, read("Zask", "5/5 Creature — Insect", ZASK));
    me.hand = [];
    const drawn = me.drawnThisTurn;
    me.draw(1);
    expect([me.hand, me.library.length, me.graveyard.length, me.drawnThisTurn - drawn]).toEqual([[imp], 54, 5, 0]); // not a draw
    me.hand = [];
    me.graveyard = [imp];
    lib(24);
    me.draw(2);
    expect([me.hand.includes(imp), me.library.length, me.drawnThisTurn - drawn]).toEqual([false, 22, 2]);
  });

  it("retrace: cast from the graveyard by discarding a spare land, again and again", () => {
    const worm = read("Worm Harvest", "Sorcery", ["K:Retrace", "A:SP$ Token | TokenAmount$ X | TokenScript$ bg_1_1_worm | TokenOwner$ You", "SVar:X:Count$ValidGraveyard Land.YouOwn"]);
    const land = () => ({ uid: ++uid, name: "Mountain", m: model(cards.Mountain) });
    expect([worm.m.ignored, worm.m.minor]).toEqual([[], undefined]);
    me.graveyard = [worm, land()];
    lands(me, 6);
    const way = () => me.otherWays().find((x: any) => x.way === "retrace");
    expect(way()).toBe(undefined); // no land to discard
    me.hand = [land(), land()];
    for (const want of [2, 3]) {
      const card = way(), how = me.castable(card, false), before = me.bf.filter((x: any) => x.token).length;
      me.cast(card, false, how.cost, 0, []);
      // The discarded land counts: it's in the graveyard before the spell resolves.
      expect(me.bf.filter((x: any) => x.token).length - before).toBe(want);
      expect(me.graveyard.includes(worm)).toBe(true);
    }
    expect(me.hand.length).toBe(0);
  });

  it("an X/X token is as big as it says, and isn't made for nothing", () => {
    const g = read("Formless Genesis", "Kindred Sorcery — Shapeshifter", ["K:Changeling", "A:SP$ Token | TokenScript$ c_x_x_shapeshifter_changeling_deathtouch | TokenPower$ X | TokenToughness$ X", "SVar:X:Count$ValidGraveyard Land.YouOwn"]);
    expect(g.m.ignored).toEqual([]);
    lands(me, 1);
    expect(me.castable(g, false)).toBe(null);
    me.graveyard = [1, 2, 3].map(() => ({ uid: ++uid, name: "Mountain", m: model(cards.Mountain) }));
    expect(!!me.castable(g, false)).toBe(true);
    me.resolve(g.m.spell, "Formless Genesis");
    const x = me.bf.find((p: any) => p.token);
    expect([me.powerOf(x), me.toughnessOf(x), me.kw(x, "Deathtouch"), me.typed(x.card.m, "Insect", { perm: x })]).toEqual([3, 3, true, true]);
  });

  it("recover: pay when our creature dies to get it back, or it's exiled", () => {
    const g = read("Grim Harvest", "Instant", ["K:Recover:2", "A:SP$ ChangeZone | Origin$ Graveyard | Destination$ Hand | ValidTgts$ Creature.YouOwn"]);
    me.graveyard = [g];
    destroy(a, tok(a, "Bear", 1, 1)); // not ours
    destroy(me, put(me, read("Rock", "Artifact", []))); // not a creature
    expect(me.graveyard.includes(g)).toBe(true);
    lands(me, 2);
    destroy(me, tok(me, "Bear", 1, 1));
    expect([me.hand, me.lands().every((l: any) => l.tapped)]).toEqual([[g], true]);
    me.hand = [];
    me.graveyard.push(g);
    me.removePerm(tok(me, "Bear", 1, 1), "exile", "test", a, false); // exiled isn't dying
    expect(me.graveyard.includes(g)).toBe(true);
    destroy(me, tok(me, "Bear", 1, 1)); // nothing left to pay with
    expect([me.hand, me.exile, me.graveyard.includes(g)]).toEqual([[], [g], false]);
  });

  it("Golgari Grave-Troll enters with its counters, and regenerating costs one", () => {
    const bear = () => read("Bear", "2/2 Creature — Bear", []);
    const troll = read("Golgari Grave-Troll", "0/0 Creature — Troll", ["K:etbCounter:P1P1:X:no Condition:x", "A:AB$ Regenerate | Cost$ 1 SubCounter<1/P1P1> | SpellDescription$ Regenerate.", "K:Dredge:6", "SVar:X:Count$ValidGraveyard Creature.YouCtrl"]);
    expect([troll.m.ignored, troll.m.minor]).toEqual([[], undefined]);
    me.graveyard = [bear(), bear(), read("Rock", "Artifact", [])];
    const x = put(me, troll);
    expect([me.powerOf(x), me.toughnessOf(x)]).toEqual([2, 2]);
    lands(me, 2);
    expect([me.tryRegen(x, "test"), me.powerOf(x), me.toughnessOf(x)]).toEqual([true, 1, 1]);
    expect(me.tryRegen(x, "test")).toBe(false); // its last counter would kill it
  });
});

describe("what's listed as missing", () => {
  it("cards it never casts, and a Class's third level", () => {
    const t1 = read("Teferi's Protection", "Instant", ["A:SP$ Effect | StaticAbilities$ S | SubAbility$ P | SpellDescription$ Your life total can't change.", "SVar:P:DB$ Pump | Defined$ You | KW$ Protection from everything", "SVar:S:Mode$ CantChangeLife | ValidPlayer$ You"], "Your life total can't change.");
    expect(t1.m.ignored.length).toBeGreaterThan(0);
    const cls = read("Druid Class", "Enchantment — Class", ["K:Class:2:2 G:AddStaticAbility$ S", "SVar:S:Mode$ Continuous | Affected$ You | AdjustLandPlays$ 1 | Description$ x", "K:Class:3:4 G:AddTrigger$ T", "SVar:T:Mode$ ClassLevelGained | TriggerDescription$ When this Class becomes level 3, a land becomes a creature."]);
    expect(cls.m.ignored).toEqual(["Level 3: When this Class becomes level 3, a land becomes a creature."]);
  });

  it("a card in hand always has a reason", () => {
    const aura = read("Impetus", "Enchantment — Aura", ["K:Enchant:Creature", "S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | AddPower$ 2 | Goad$ True | Description$ x"]);
    expect(me.heldWhy(aura)).toBe("nothing to put it on");
  });
});

it("Treasures stop at 200 on a board, so ones that multiply each combat can't hang a game", () => {
  me.treasure(5000, false, "The Reaver Cleaver");
  me.treasure(1, false, "Strike It Rich");
  expect(me.bf.filter((p: any) => p.token === "Treasure").length).toBe(200);
  a.treasure(2, false, "Strike It Rich");
  expect(a.bf.filter((p: any) => p.token === "Treasure").length).toBe(2);
});

// Vren, the Relentless (its Forge script, as cached).
const VREN = ["K:Ward:2",
  "R:Event$ Moved | ActiveZones$ Battlefield | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature.OppCtrl | ReplaceWith$ DBExile | Description$ If a creature an opponent controls would die, exile it instead.",
  "SVar:DBExile:DB$ ChangeZone | Hidden$ True | Origin$ All | Destination$ Exile | Defined$ ReplacedCard",
  "T:Mode$ Phase | Phase$ End of Turn | TriggerZones$ Battlefield | Execute$ TrigToken | TriggerDescription$ At the beginning of each end step, create X Rats.",
  "SVar:TrigToken:DB$ Token | TokenAmount$ X | TokenScript$ b_1_1_rat_relentless | TokenOwner$ You",
  "SVar:X:Count$ThisTurnEntered_Exile_from_Battlefield_Creature.OppCtrl"];
const vren = () => { const v = read("Vren, the Relentless", "3/4 Legendary Creature — Rat Rogue", VREN); v.m = { ...v.m, mv: 4 }; return v; };
const rats = (p: any) => p.bf.filter((x: any) => x.token && x.card.m.subtypes.includes("Rat"));
/** The end step of p's turn, everyone's triggers included. */
const endStep = (p: any) => { t.active = p; p.endOfTurn(); };

describe("Vren, the Relentless", () => {
  it("is read in full", () => {
    expect(vren().m.ignored).toEqual([]);
    expect(vren().m.diesToExile).toBe("Creature.OppCtrl");
  });

  it("an opponent's creature that would die is exiled instead, and its dies triggers don't happen", () => {
    put(me, vren());
    const bear = put(a, read("Bear", "2/2 Creature — Bear", []));
    const artist = put(a, read("Artist", "0/1 Creature — Vampire", ["T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature | Execute$ D | TriggerDescription$ Drain.", "SVar:D:DB$ LoseLife | Defined$ Player.Opponent | LifeAmount$ 1"]));
    void artist;
    destroy(a, bear);
    expect([a.exile.map((c: any) => c.name), a.graveyard.length, me.life]).toEqual([["Bear"], 0, 40]);
    // Sacrificed or killed by damage: the same.
    const ox = put(a, read("Ox", "2/4 Creature — Ox", []));
    a.sacrificePerm(ox, "test");
    expect(a.exile.map((c: any) => c.name)).toEqual(["Bear", "Ox"]);
    // Ours die as usual.
    const mine = put(me, read("Mine", "1/1 Creature — Human", []));
    destroy(me, mine);
    expect(me.graveyard.map((c: any) => c.name)).toEqual(["Mine"]);
  });

  it("makes a Rat at each end step, anyone's, for each creature exiled from an opponent this turn, tokens included", () => {
    put(me, vren());
    destroy(a, put(a, read("Bear", "2/2 Creature — Bear", [])));
    a.removePerm(tok(b, "Soldier", 1, 1), "exile", "Swords", me);
    destroy(me, put(me, read("Mine", "1/1 Creature — Human", []))); // ours don't count
    a.removePerm(put(c, read("Elf", "1/1 Creature — Elf", [])), "bounce", "Unsummon", me); // bounced isn't exiled
    endStep(b);
    expect(rats(me).length).toBe(2);
    // Each gets +1/+1 for each other Rat we control, Vren included: 1 + (1 other token + Vren).
    expect(rats(me).map((x: any) => [me.powerOf(x), me.toughnessOf(x)])).toEqual([[3, 3], [3, 3]]);
  });

  it("counts this turn only, and needs Vren on the battlefield as the end step begins", () => {
    const v = put(me, vren());
    destroy(a, put(a, read("Bear", "2/2 Creature — Bear", [])));
    me.takeTurn(2); // a new turn: last turn's exiles are gone
    const before = rats(me).length;
    destroy(a, put(a, read("Bear", "2/2 Creature — Bear", [])));
    me.removePerm(v, "bounce", "test", me, false);
    endStep(a);
    expect(rats(me).length).toBe(before);
  });

  it("a Rat's toughness counts the other Rats, against a damage wipe and in combat", () => {
    put(me, vren());
    for (let i = 0; i < 3; i++) destroy(a, put(a, read("Bear", "2/2 Creature — Bear", [])));
    endStep(a);
    expect(rats(me).map((x: any) => me.toughnessOf(x))).toEqual([4, 4, 4]); // 1 + 2 other tokens + Vren
    a.wipe({ k: "wipe", how: "damage", n: 3, types: ["Creature"] }, "Anger of the Gods");
    expect(rats(me).length).toBe(3);
  });
});

const MALICE = ["A:SP$ Animate | ValidTgts$ Creature | Triggers$ DiesTrigger | SpellDescription$ Until end of turn, target creature gains \"When this creature dies, return it.\"",
  "SVar:DiesTrigger:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Card.Self | Execute$ TrigChangeZone | TriggerDescription$ When this creature dies, return it.",
  "SVar:TrigChangeZone:DB$ ChangeZone | Origin$ Graveyard | Destination$ Battlefield | Tapped$ True | Defined$ TriggeredNewCardLKICopy | WithCountersType$ P1P1"];
const GHOSTFORM = ["K:Enchant:Creature.YouCtrl,Planeswalker.YouCtrl:creature or planeswalker you control",
  "T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard,Exile | ValidCard$ Card.AttachedBy | Execute$ TrigReturn | TriggerDescription$ When enchanted permanent dies or is put into exile, return that card to the battlefield under your control.",
  "SVar:TrigReturn:DB$ ChangeZone | Defined$ TriggeredNewCardLKICopy | Destination$ Battlefield | GainControl$ True"];
/** Undying Malice at its real cost, {B}. */
const malice = () => { const c = read("Undying Malice", "Instant", MALICE); c.m = { ...c.m, cost: { generic: 0, pips: [["B"]], x: 0 }, mv: 1 }; return c; };
const swamps = (p: any, n: number) => { for (let i = 0; i < n; i++) { const card = { uid: ++uid, name: "Swamp", m: model({ name: "Swamp", type_line: "Basic Land — Swamp", oracle_text: "({T}: Add {B}.)", produced_mana: ["B"], cmc: 0 } as Card) }; p.putLand(card, card.m.land, false); } };
/** Vren on our battlefield as our commander. */
const commanderVren = () => { const v = vren(); me.commanderTurn[v.name] = 1; return put(me, v); };
const vrenNow = () => me.bf.find((x: any) => x.card.name === "Vren, the Relentless");
const DAMNATION = { k: "wipe", how: "destroy", types: ["Creature"] };

describe("saving a creature from dying", () => {
  it("Undying Malice is read as a save, kept in hand until it's needed", () => {
    const m = read("Undying Malice", "Instant", MALICE).m;
    expect([m.spell, m.ignored, !!m.hold]).toEqual([[{ k: "diesReturn", tapped: true, counter: true }], [], true]);
    const g = read("Kaya's Ghostform", "Enchantment — Aura", GHOSTFORM).m;
    expect([g.returnsAttached, g.ignored]).toEqual([{ exile: true }, []]);
  });

  it("cast on Vren in response to a wipe: Vren comes back from the graveyard, not the command zone, and the wiped creatures still become Rats", () => {
    const v = commanderVren();
    me.hand.push(malice());
    swamps(me, 1);
    for (let i = 0; i < 3; i++) put(a, read("Bear", "2/2 Creature — Bear", []));
    b.wipe(DAMNATION, "Damnation");
    const back = vrenNow();
    expect(back && back !== v).toBe(true);
    expect([back.tapped, back.power, back.toughness, me.command.length, me.hand.length]).toEqual([true, 4, 5, 0, 0]);
    expect([a.exile.length, a.graveyard.length]).toEqual([3, 0]); // all exiled, though Vren died with them
    endStep(b);
    expect(rats(me).length).toBe(3);
  });

  it("without a save, or mana for it, Vren goes to the command zone and the wipe's creatures just die", () => {
    commanderVren();
    me.hand.push(malice()); // no black mana
    lands(me, 2);
    put(a, read("Bear", "2/2 Creature — Bear", []));
    b.wipe(DAMNATION, "Damnation");
    expect([vrenNow(), me.command.map((c: any) => c.name), me.hand.length]).toEqual([undefined, ["Vren, the Relentless"], 1]);
    endStep(b);
    expect(rats(me).length).toBe(0);
  });

  it("isn't spent on a creature that doesn't matter", () => {
    put(me, read("Mine", "1/1 Creature — Human", []));
    me.hand.push(malice());
    swamps(me, 1);
    b.wipe(DAMNATION, "Damnation");
    expect(me.hand.length).toBe(1);
  });

  it("is cast against targeted removal too, but not against exile", () => {
    commanderVren();
    me.hand.push(malice());
    swamps(me, 1);
    lands(a, 4); // for Vren's ward, twice
    a.removal({ k: "removal", how: "exile", target: { types: ["Creature"] } }, "Swords to Plowshares");
    expect([vrenNow(), me.hand.length, me.command.length]).toEqual([undefined, 1, 1]);
    commanderVren();
    me.command = [];
    a.removal({ k: "removal", how: "destroy", target: { types: ["Creature"] } }, "Murder");
    expect([!!vrenNow(), me.hand.length, me.command.length]).toEqual([true, 0, 0]);
  });

  it("Kaya's Ghostform brings its creature back when it dies or is exiled, under our control", () => {
    const v = commanderVren();
    const g = put(me, read("Kaya's Ghostform", "Enchantment — Aura", GHOSTFORM));
    g.attachedTo = v.uid;
    a.removePerm(v, "exile", "Swords to Plowshares", a);
    const back = vrenNow();
    expect([!!back, back?.tapped, me.command.length, me.bf.includes(g)]).toEqual([true, false, 0, false]);
  });
});

/** A creature with a mana value. */
const crit = (p: any, name: string, pw: number, tg: number, mv: number, type = "Bear") => { const c = read(name, `${pw}/${tg} Creature — ${type}`, []); c.m = { ...c.m, mv }; return put(p, c); };
const EXTINCTION = ["A:SP$ ChooseEvenOdd | SubAbility$ DBExile | SpellDescription$ Choose odd or even. Exile each creature with mana value of the chosen quality.",
  "SVar:DBExile:DB$ ChangeZoneAll | ChangeType$ Creature.cmcChosenEvenOdd | Origin$ Battlefield | Destination$ Exile"];
const DOMINANCE = ["A:SP$ ChooseType | Defined$ You | Type$ Creature | SubAbility$ DBDestroyOther | SpellDescription$ Choose a creature type. Destroy all creatures that aren't of the chosen type.",
  "SVar:DBDestroyOther:DB$ DestroyAll | ValidCards$ Creature.IsNotChosenType | Zone$ Battlefield"];

describe("Vren's wipes", () => {
  it("Extinction Event chooses the parity that spares Vren (4) and the Rats (0) when the opponents' creatures are odd", () => {
    const m = read("Extinction Event", "Sorcery", EXTINCTION).m;
    expect([m.spell, m.ignored]).toEqual([[{ k: "wipe", how: "exile", types: ["Creature"], parity: true }], []]);
    commanderVren();
    tok(me, "Rat", 1, 1);
    crit(a, "Ox", 3, 3, 3); crit(a, "Elf", 1, 1, 1); crit(b, "Drake", 2, 2, 5); crit(b, "Giant", 6, 6, 6);
    me.resolve(m.spell, "Extinction Event");
    expect([!!vrenNow(), rats(me).length, a.creatures().length, b.creatures().map((p: any) => p.card.name)]).toEqual([true, 1, 0, ["Giant"]]);
    endStep(me);
    expect(rats(me).length).toBe(4);
  });

  it("Kindred Dominance names Rat with Vren out: everything else dies, which Vren exiles", () => {
    const m = read("Kindred Dominance", "Sorcery", DOMINANCE).m;
    expect(m.spell).toEqual([{ k: "wipe", how: "destroy", types: ["Creature"], exceptType: true }]);
    commanderVren();
    tok(me, "Rat", 1, 1);
    crit(a, "Ox", 3, 3, 3); crit(b, "Squirrel", 1, 1, 1, "Squirrel");
    me.resolve(m.spell, "Kindred Dominance");
    expect([!!vrenNow(), rats(me).length, a.creatures().length, b.creatures().length, a.exile.length + b.exile.length]).toEqual([true, 1, 0, 0, 2]);
  });

  it("a wipe that kills Vren is worth much more with a save for it, and one that spares it more still", () => {
    commanderVren();
    for (const q of [a, b, c]) { crit(q, "Ox", 3, 3, 3); crit(q, "Elf", 1, 1, 1); }
    const damnation = { ...read("Damnation", "Sorcery", ["A:SP$ DestroyAll | ValidCards$ Creature | SpellDescription$ Destroy all creatures."]).m };
    const bare = me.interactionScore(damnation);
    me.hand.push(malice());
    swamps(me, 5);
    const saved = me.interactionScore(damnation);
    expect(saved).toBeGreaterThan(bare + 20);
    expect(saved).toBeGreaterThan(0);
  });

  it("Toxic Deluge keeps X below Vren's toughness unless Vren can be saved", () => {
    commanderVren();
    for (const q of [a, b, c]) { crit(q, "Ox", 3, 3, 3); crit(q, "Wall", 0, 4, 2); crit(q, "Troll", 5, 5, 5); }
    const deluge = { k: "wipe", how: "shrink", n: "X", types: ["Creature"] };
    expect(me.shrinkX(deluge)).toBe(3);
    me.hand.push(malice());
    swamps(me, 5);
    expect(me.shrinkX(deluge)).toBeGreaterThanOrEqual(5);
  });

  it("an instant removal spell is cast before an opponent's end step, so its Rat comes at that end step", () => {
    commanderVren();
    me.hand.push(read("Exile It", "Instant", ["A:SP$ ChangeZone | ValidTgts$ Creature | Origin$ Battlefield | Destination$ Exile | SpellDescription$ Exile target creature."]));
    lands(me, 2);
    crit(a, "Troll", 5, 5, 5);
    endStep(a);
    expect([me.hand.length, a.creatures().length, rats(me).length]).toEqual([0, 0, 1]);
  });
});

const PESTILENCE = ["T:Mode$ Phase | Phase$ End of Turn | TriggerZones$ Battlefield | IsPresent$ Creature | PresentCompare$ EQ0 | Execute$ TrigSac | TriggerDescription$ At the beginning of the end step, if no creatures are on the battlefield, sacrifice CARDNAME.",
  "SVar:TrigSac:DB$ Sacrifice",
  "A:AB$ DamageAll | Cost$ B | NumDmg$ 1 | ValidCards$ Creature | ValidPlayers$ Player | SpellDescription$ CARDNAME deals 1 damage to each creature and each player."];
const CRYPT_RATS = ["A:AB$ DamageAll | Cost$ X | XColor$ Black | NumDmg$ X | ValidCards$ Creature | ValidPlayers$ Player | SpellDescription$ CARDNAME deals X damage to each creature and each player.", "SVar:X:Count$xPaid"];

describe("Pestilence and Crypt Rats", () => {
  it("are read in full", () => {
    const p = read("Pestilence", "Enchantment", PESTILENCE).m;
    expect([p.damageAll, p.sacIfNoCreatures, p.ignored, p.hold ?? null]).toEqual([{ cost: { generic: 0, pips: [["B"]], x: 0 }, n: 1 }, true, [], null]);
    expect(read("Crypt Rats", "1/1 Creature — Rat", CRYPT_RATS).m.damageAll).toEqual({ perX: true });
  });

  it("deal as much as kills the opponents' creatures while Vren (toughness 4) lives, and everyone takes it", () => {
    commanderVren();
    put(me, read("Pestilence", "Enchantment", PESTILENCE));
    swamps(me, 6);
    for (const q of [a, b, c]) { crit(q, "Ox", 3, 3, 3); crit(q, "Elf", 1, 1, 1); crit(q, "Troll", 5, 5, 5); }
    expect(me.damageAll()).toBe(true);
    expect([!!vrenNow(), me.life, a.life, a.creatures().map((p: any) => p.card.name)]).toEqual([true, 37, 37, ["Troll"]]);
    endStep(a);
    expect(rats(me).length).toBe(6);
  });

  it("go bigger when Vren can be saved, and Crypt Rats pays only in black", () => {
    commanderVren();
    put(me, read("Crypt Rats", "1/1 Creature — Rat", CRYPT_RATS));
    me.hand.push(malice());
    swamps(me, 7);
    lands(me, 5); // red: no use to Crypt Rats
    for (const q of [a, b, c]) { crit(q, "Ox", 3, 3, 3); crit(q, "Troll", 5, 5, 5); }
    expect(me.damageAll()).toBe(true);
    expect([a.creatures().length, me.life]).toEqual([0, 35]); // 5 damage with 6 of the 7 Swamps, one left for the save
    expect([!!vrenNow(), me.hand.length]).toEqual([true, 0]);
  });

  it("Pestilence is sacrificed at an end step with no creatures anywhere", () => {
    const p = put(me, read("Pestilence", "Enchantment", PESTILENCE));
    endStep(a);
    expect(me.bf.includes(p)).toBe(false);
  });
});

it("Vren doesn't count an opponent's commander, which goes to the command zone instead of exile", () => {
  put(me, vren());
  const g = read("Glissa", "3/3 Legendary Creature — Phyrexian Zombie Elf", []);
  a.commanderTurn[g.name] = 1;
  destroy(a, put(a, g));
  endStep(a);
  expect([a.command.length, rats(me).length]).toEqual([1, 0]);
});

const GRAVE_PACT = ["T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature.YouCtrl | TriggerZones$ Battlefield | Execute$ TrigSac | TriggerDescription$ Whenever a creature you control dies, each other player sacrifices a creature.",
  "SVar:TrigSac:DB$ Sacrifice | Defined$ Player.Other | SacValid$ Creature"];
const END_HUNT = ["A:SP$ ChooseCard | ValidTgts$ Opponent | Choices$ Creature.TargetedPlayerCtrl+cmcEQX,Planeswalker.TargetedPlayerCtrl+cmcEQX | Mandatory$ True | SubAbility$ DBExile | SpellDescription$ Target opponent exiles a creature or planeswalker they control with the greatest mana value.",
  "SVar:DBExile:DB$ ChangeZone | Defined$ ChosenCard | Origin$ Battlefield | Destination$ Exile", "SVar:X:Count$Valid Creature.TargetedPlayerCtrl,Planeswalker.TargetedPlayerCtrl$GreatestCardManaCost"];
const BETRAYAL = ["A:SP$ ChooseCard | ValidTgts$ Opponent | Mandatory$ True | Choices$ Creature.TargetedPlayerCtrl | SubAbility$ DBChangeZoneAll | SpellDescription$ Target opponent exiles a creature they control and their graveyard.",
  "SVar:DBChangeZoneAll:DB$ ChangeZoneAll | Origin$ Battlefield,Graveyard | Destination$ Exile | DefinedPlayer$ Targeted | ChangeType$ Card.ChosenCard,Card.TargetedPlayerOwn+inZoneGraveyard"];
const PLANAR = ["A:SP$ ChangeZone | ValidTgts$ Artifact,Creature | Origin$ Battlefield | Destination$ Exile | RememberTargets$ True | SubAbility$ DBReturn | SpellDescription$ Exile target artifact or creature, then return it.",
  "SVar:DBReturn:DB$ ChangeZone | Defined$ Remembered | Origin$ Exile | Destination$ Battlefield | WithCountersType$ P1P1 | WithCountersAmount$ 1 | SubAbility$ DBCleanup", "SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True"];
const HIDE = ["A:SP$ ChangeZone | ValidTgts$ Artifact,Creature | TargetMin$ X | TargetMax$ X | Origin$ Battlefield | Destination$ Exile | RememberChanged$ True | SubAbility$ DBDelTrig | SpellDescription$ Exile X targets. Return them at the beginning of the next end step.",
  "SVar:DBDelTrig:DB$ DelayedTrigger | Mode$ Phase | Phase$ End of Turn | Execute$ TrigReturn | RememberObjects$ RememberedLKI | SubAbility$ DBCleanup",
  "SVar:TrigReturn:DB$ ChangeZone | Origin$ Exile | Destination$ Battlefield | Defined$ DelayTriggerRememberedLKI", "SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True", "SVar:X:Count$xPaid"];
const SWINE = ["A:SP$ ChangeZone | ValidTgts$ Creature | TargetMin$ X | TargetMax$ X | Origin$ Battlefield | Destination$ Exile | RememberLKI$ True | SubAbility$ DBToken | SpellDescription$ Exile X target creatures. Each controller creates a 2/2 Boar for each.",
  "SVar:DBToken:DB$ RepeatEach | UseImprinted$ True | DefinedCards$ DirectRemembered | RepeatSubAbility$ TokenBoar | SubAbility$ DBCleanup", "SVar:TokenBoar:DB$ Token | TokenScript$ g_2_2_boar | TokenOwner$ ImprintedController",
  "SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True", "SVar:X:Count$xPaid"];

describe("the rest of Vren's removal", () => {
  it("Grave Pact: when our creature dies, each other player sacrifices their least valuable creature, which Vren exiles", () => {
    expect(read("Grave Pact", "Enchantment", GRAVE_PACT).m.ignored).toEqual([]);
    put(me, vren());
    put(me, read("Grave Pact", "Enchantment", GRAVE_PACT));
    for (const q of [a, b, c]) { crit(q, "Troll", 5, 5, 5); crit(q, "Elf", 1, 1, 1); }
    destroy(me, tok(me, "Rat", 1, 1)); // a token dies too
    expect([a, b, c].map((q) => q.creatures().map((p: any) => p.card.name))).toEqual([["Troll"], ["Troll"], ["Troll"]]);
    expect([a.exile.length, a.graveyard.length]).toEqual([1, 0]);
    me.removePerm(tok(me, "Rat", 1, 1), "exile", "test", me, false); // exiled isn't dying
    expect(a.creatures().length).toBe(1);
  });

  it("End of the Hunt takes the greatest mana value (the opponent picks among ties); Strategic Betrayal any creature and the graveyard", () => {
    const hunt = read("End of the Hunt", "Sorcery", END_HUNT).m;
    expect([hunt.spell, hunt.ignored]).toEqual([[{ k: "edict", target: true, exile: true, greatest: true }], []]);
    crit(a, "Troll", 5, 5, 5); crit(a, "Ogre", 2, 2, 5); crit(a, "Dragon", 6, 6, 4); crit(b, "Elf", 1, 1, 1);
    me.resolve(hunt.spell, "End of the Hunt");
    expect(a.creatures().map((p: any) => p.card.name).sort()).toEqual(["Dragon", "Troll"]); // the weaker 5
    const betrayal = read("Strategic Betrayal", "Sorcery", BETRAYAL).m;
    expect([betrayal.spell, betrayal.ignored]).toEqual([[{ k: "edict", target: true, exile: true, graveyard: true }], []]);
    b.graveyard.push(read("Old", "Sorcery", []));
    me.resolve(betrayal.spell, "Strategic Betrayal");
    expect([a.creatures().length + b.creatures().length]).toEqual([2]);
  });

  it("Planar Incision exiles and returns the creature now: a Rat for Vren, and the creature is back with a counter", () => {
    put(me, vren());
    const m = read("Planar Incision", "Instant", PLANAR).m;
    expect([m.spell, m.ignored]).toEqual([[{ k: "removal", how: "exile", target: { types: ["Artifact", "Creature"] }, back: "now", counter: true }], []]);
    crit(a, "Troll", 5, 5, 5);
    me.resolve(m.spell, "Planar Incision");
    const troll = a.creatures()[0];
    expect([troll?.card.name, troll?.power, a.exile.length]).toEqual(["Troll", 6, 0]);
    endStep(a);
    expect(rats(me).length).toBe(1);
  });

  it("Hide on the Ceiling exiles X until the end step, which still counts them for Vren", () => {
    put(me, vren());
    const m = read("Hide on the Ceiling", "Instant", HIDE).m;
    expect([m.spell, m.ignored]).toEqual([[{ k: "removal", how: "exile", target: { types: ["Artifact", "Creature"] }, back: "end", targets: "X" }], []]);
    crit(a, "Troll", 5, 5, 5); crit(b, "Ox", 3, 3, 3); crit(c, "Elf", 1, 1, 1);
    me.resolve(m.spell, "Hide on the Ceiling", 2);
    expect(a.creatures().length + b.creatures().length + c.creatures().length).toBe(1);
    endStep(a);
    expect([rats(me).length, a.creatures().length + b.creatures().length + c.creatures().length]).toEqual([2, 3]);
  });

  it("Curse of the Swine exiles X and gives each controller a 2/2 Boar; X is no more than the targets", () => {
    const m = read("Curse of the Swine", "Sorcery", SWINE).m;
    expect(m.spell).toEqual([{ k: "removal", how: "exile", target: { types: ["Creature"] }, targets: "X", token: { power: 2, toughness: 2, type: "Boar" } }]);
    crit(a, "Troll", 5, 5, 5); crit(b, "Ox", 3, 3, 3);
    lands(me, 9);
    const card = read("Curse of the Swine", "Sorcery", SWINE);
    card.m = { ...card.m, cost: { generic: 0, pips: [], x: 1 } };
    expect(me.castable(card, false).x).toBe(2);
    me.resolve(m.spell, "Curse of the Swine", 2);
    expect([a.creatures().map((p: any) => p.card.name), b.creatures().map((p: any) => p.card.name)]).toEqual([["Boar token"], ["Boar token"]]);
  });

  it("Eaten Alive and Bogslither's Embrace cost their extra mana", () => {
    const eaten = read("Eaten Alive", "Sorcery", ["K:AlternateAdditionalCost:Sac<1/Creature>:3 B", "A:SP$ ChangeZone | ValidTgts$ Creature,Planeswalker | Origin$ Battlefield | Destination$ Exile | SpellDescription$ Exile target creature or planeswalker."]).m;
    expect([eaten.cost, eaten.minor ?? []]).toEqual([{ generic: 4, pips: [["B"]], x: 0 }, []]); // {1} here (the test's cost) + {3}{B}
  });
});

const MIRROR = ["T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Creature.wasCast | Execute$ TrigExile | TriggerZones$ Battlefield | TriggerDescription$ Whenever a creature enters, if it was cast, exile it, then return all other permanent cards exiled with CARDNAME.",
  "SVar:TrigExile:DB$ ChangeZone | Origin$ Battlefield | Destination$ Exile | Defined$ TriggeredCardLKICopy | Imprint$ True | SubAbility$ TrigReturn",
  "SVar:TrigReturn:DB$ ChangeZoneAll | Origin$ Exile | Destination$ Battlefield | ChangeType$ Permanent.ExiledWithSource+!IsImprinted | SubAbility$ DBCleanup",
  "T:Mode$ ChangesZone | Origin$ Battlefield | ValidCard$ Card.Self | Destination$ Any | Execute$ DBCleanup | Static$ True", "SVar:DBCleanup:DB$ Cleanup | ClearImprinted$ True"];
/** p casts a creature spell (it enters from the stack). */
const castCreature = (p: any, name: string, pw: number, tg: number) => { const card = read(name, `${pw}/${tg} Creature — Beast`, []); p.castingFrom = "Hand"; p.enter(card); return card; };

describe("Mirror of Life Trapping and Leyline of Anticipation", () => {
  it("Mirror exiles each creature cast, anyone's, and returns the one it held: a Rat each time with Vren", () => {
    const mm = read("Mirror of Life Trapping", "Artifact", MIRROR).m;
    expect([mm.mirror, mm.ignored, (mm.triggers ?? []).filter((x: any) => x.effects.length)]).toEqual([true, [], []]); // only Forge's clean-up is left
    put(me, vren());
    put(me, read("Mirror of Life Trapping", "Artifact", MIRROR));
    castCreature(a, "Troll", 5, 5);
    expect([a.creatures().length, a.exile.map((c: any) => c.name)]).toEqual([0, ["Troll"]]);
    castCreature(b, "Ox", 3, 3);
    expect([a.creatures().map((p: any) => p.card.name), b.creatures().length]).toEqual([["Troll"], 0]); // back, not cast: it stays
    endStep(b);
    expect(rats(me).length).toBe(2);
  });

  it("our creature spells wait while a Mirror is out, and our Mirror waits for our commander", () => {
    lands(me, 6);
    const mirror = read("Mirror of Life Trapping", "Artifact", MIRROR);
    me.commanderTurn["Vren, the Relentless"] = null;
    expect(me.castable(mirror, false)).toBe(null);
    put(me, Object.assign(vren(), {})); me.commanderTurn["Vren, the Relentless"] = 1;
    expect(me.castable(mirror, false)).not.toBe(null);
    put(me, mirror);
    expect(me.castable(read("Bear", "2/2 Creature — Bear", []), false)).toBe(null);
  });

  it("Leyline of Anticipation begins the game on the battlefield from the opening hand", () => {
    const ley = read("Leyline of Anticipation", "Enchantment", ["K:MayEffectFromOpeningHand:FromHand", "SVar:FromHand:DB$ ChangeZone | Defined$ Self | Origin$ Hand | Destination$ Battlefield | SpellDescription$ Begin with it.", "S:Mode$ CastWithFlash | ValidCard$ Card | ValidSA$ Spell | Caster$ You | Description$ You may cast spells as though they had flash."]);
    expect([ley.m.leyline, ley.m.ignored, ley.m.minor]).toEqual([true, [], undefined]);
    me.library.unshift(ley);
    me.mulligan = () => ({ mulligans: 0, opening: [], bottomed: [], why: [] });
    me.hand = me.library.splice(0, 7);
    me.setup();
    expect([me.bf.some((p: any) => p.card === ley), me.hand.includes(ley)]).toEqual([true, false]);
    expect(me.hasFlash(read("Sorcery", "Sorcery", []))).toBe(true);
  });
});

it("Curse of the Swine chooses its targets before any Boar exists", () => {
  crit(a, "Troll", 5, 5, 5); crit(b, "Ox", 3, 3, 3);
  me.resolve(read("Curse of the Swine", "Sorcery", SWINE).m.spell, "Curse of the Swine", 4);
  expect([a.creatures().map((p: any) => p.card.name), b.creatures().map((p: any) => p.card.name)]).toEqual([["Boar token"], ["Boar token"]]);
});

it("protective Equipment goes on our commander, moving to it when it arrives", () => {
  const boots = put(me, read("Swiftfoot Boots", "Artifact — Equipment", ["K:Equip:1", "S:Mode$ Continuous | AffectedDefined$ Equipped | Affected$ Creature | AddKeyword$ Haste & Hexproof | Description$ Equipped creature has hexproof and haste."]));
  lands(me, 3);
  const rat = tok(me, "Rat", 3, 3);
  expect(me.equip()).toBe(true);
  expect(boots.attachedTo).toBe(rat.uid);
  const v = commanderVren();
  expect(me.equip()).toBe(true);
  expect(boots.attachedTo).toBe(v.uid);
  expect(me.equip()).toBe(false); // stays
});

it("Cannibalize exiles one of two creatures a player controls, and the other gets two +1/+1 counters", () => {
  const m = read("Cannibalize", "Sorcery", ["A:SP$ TargetOnly | ValidTgts$ Creature | TargetMin$ 2 | TargetMax$ 2 | TargetUnique$ True | TargetsWithSameController$ True | SubAbility$ DBChoose | IsCurse$ True | SpellDescription$ Choose two.",
    "SVar:DBChoose:DB$ ChooseCard | DefinedCards$ Targeted | Mandatory$ True | Amount$ 1 | SubAbility$ ExileChosen", "SVar:ExileChosen:DB$ ChangeZone | Defined$ ChosenCard | Origin$ Battlefield | Destination$ Exile | SubAbility$ DBPutCounter",
    "SVar:DBPutCounter:DB$ PutCounter | Defined$ Targeted.!ChosenCard | CounterType$ P1P1 | CounterNum$ 2"]).m;
  expect(m.ignored).toEqual([]);
  crit(a, "Dragon", 6, 6, 6); // alone: can't be one of the two
  crit(b, "Troll", 5, 5, 5); const elf = crit(b, "Elf", 1, 1, 1);
  me.resolve(m.spell, "Cannibalize");
  expect([a.creatures().length, b.creatures().map((p: any) => p.card.name), elf.power]).toEqual([1, ["Elf"], 3]);
});

const GNAWER = ["S:Mode$ Continuous | Affected$ Rat | AddKeyword$ Fear | Description$ All Rats have fear.",
  "A:AB$ Token | Cost$ T Sac<1/Rat> | TokenAmount$ X | TokenScript$ b_1_1_rat | TokenOwner$ You | SpellDescription$ Create X 1/1 black Rat creature tokens, where X is the number of Rats you control.",
  "SVar:X:Count$Valid Rat.YouCtrl", "SVar:AIPreference:SacCost$Creature.Rat+token,Creature.Rat+cmcLE3"];

describe("Rat makers", () => {
  it("Marrow-Gnawer sacrifices a Rat token for one per Rat left, and only when that's a gain", () => {
    const g = read("Marrow-Gnawer", "2/3 Legendary Creature — Rat Rogue", GNAWER);
    expect(g.m.ignored).toEqual([]);
    const gp = put(me, g); gp.sick = false;
    tok(me, "Rat", 1, 1); // Gnawer + 1 Rat: sacrificing it makes 1: no gain
    expect(me.activate(true)).toBe(false);
    tok(me, "Rat", 1, 1); tok(me, "Rat", 1, 1); // 4 Rats: sacrifice one, 3 left, make 3
    expect(me.activate(true)).toBe(true);
    expect([me.creatures().filter((p: any) => me.typed(p.card.m, "Rat", { perm: p })).length, gp.tapped]).toEqual([6, true]);
  });

  it("Piper of the Swarm taps for a Rat: a 1/3 does more that way than attacking", () => {
    const piper = read("Piper of the Swarm", "1/3 Creature — Human Warlock", ["A:AB$ Token | Cost$ 1 B T | TokenScript$ b_1_1_rat | TokenOwner$ You | SpellDescription$ Create a 1/1 black Rat creature token."]);
    expect(piper.m.activated.map((a: any) => a.effects[0].k)).toEqual(["token"]);
    const bear = read("Bear Cub", "2/2 Creature — Bear", ["A:AB$ Token | Cost$ 1 B T | TokenScript$ b_1_1_rat | TokenOwner$ You | SpellDescription$ Create a 1/1 black Rat creature token."]);
    expect(bear.m.activated).toEqual([]); // a 2-power creature attacks instead
  });
});

const SLY = ["A:AB$ Effect | Cost$ U T | ValidTgts$ Creature.OppCtrl | TgtPrompt$ Select target creature an opponent controls | RememberObjects$ Targeted | ExileOnMoved$ Battlefield | StaticAbilities$ Unblockable | Duration$ UntilYourNextTurn | SubAbility$ DBGoad | SpellDescription$ Target creature can't be blocked this turn.",
  "SVar:Unblockable:Mode$ CantBlockBy | ValidAttacker$ Card.IsRemembered | Description$ This creature can't be blocked until your next turn.",
  "SVar:DBGoad:DB$ Goad | Defined$ Targeted | SpellDescription$ Goad that creature."];
const BIDENT = ["T:Mode$ DamageDone | ValidSource$ Creature.YouCtrl | ValidTarget$ Player | CombatDamage$ True | OptionalDecider$ You | TriggerZones$ Battlefield | Execute$ TrigDraw | TriggerDescription$ Draw.", "SVar:TrigDraw:DB$ Draw",
  "A:AB$ Effect | Cost$ 1 U T | StaticAbilities$ MustAttack | SpellDescription$ Creatures your opponents control attack this turn if able.",
  "SVar:MustAttack:Mode$ MustAttack | ValidCreature$ Creature.OppCtrl | Description$ Creatures your opponents control attack this turn if able."];
const islands = (p: any, n: number) => { for (let i = 0; i < n; i++) { const card = { uid: ++uid, name: "Island", m: model({ name: "Island", type_line: "Basic Land — Island", oracle_text: "({T}: Add {U}.)", produced_mana: ["U"], cmc: 0 } as Card) }; p.putLand(card, card.m.land, false); } };

describe("goad and forced attacks (Vren)", () => {
  it("Sly Instigator goads an opponent's creature, which can't be blocked until our next turn", () => {
    const sly = put(me, read("Sly Instigator", "2/4 Creature — Human Wizard", SLY)); sly.sick = false;
    expect([sly.card.m.ignored, sly.card.m.activated.length]).toEqual([[], 1]);
    const troll = crit(a, "Troll", 5, 5, 5);
    me.resolve(sly.card.m.activated[0].effects, "Sly Instigator", 0, sly);
    expect([a.goaders(troll), troll.unblockableBy]).toEqual([[me], me]);
    expect(me.events.goaded).toBe(1);
    // It attacks someone else, and their wall can't stop it.
    const wall = crit(b, "Wall", 0, 0, 8); wall.card.m.canAttack = false;
    c.life = 100; me.life = 100; // b is the one to hit
    const hits = attacks(a);
    expect([hits.length, hits[0]?.at === me, b.life, me.events.forcedAttacks]).toEqual([1, false, 35, 1]);
    // Both end as our next turn begins.
    me.takeTurn(2);
    expect([a.goaders(troll), troll.unblockableBy]).toEqual([[], undefined]);
  });

  it("Sly Instigator is used with spare mana on the biggest creature it can goad", () => {
    const sly = put(me, read("Sly Instigator", "2/4 Creature — Human Wizard", SLY)); sly.sick = false;
    islands(me, 1);
    crit(a, "Elf", 1, 1, 1); const wurm = crit(b, "Wurm", 6, 8, 8); crit(c, "Ox", 3, 3, 3);
    me.activate(true);
    expect([b.goaders(wurm), sly.tapped]).toEqual([[me], true]);
  });

  it("Bident of Thassa makes an opponent's creatures attack on their turn, when that's safe for us", () => {
    const bident = put(me, read("Bident of Thassa", "Legendary Enchantment Artifact", BIDENT));
    expect([bident.card.m.ignored, bident.card.m.forceAttack]).toEqual([[], { generic: 1, pips: [["U"]], x: 0 }]);
    islands(me, 2);
    const bear = crit(a, "Bear", 2, 2, 2);
    me.forceAttackOn(a);
    expect([t.forced.get(a), bident.tapped, a.mustAttack(bear), b.mustAttack(crit(b, "Ox", 3, 3, 3))]).toEqual([me, true, true, false]);
    expect(me.events.forcedTurns).toBe(1);
    const hits = attacks(a);
    expect([hits.length, me.events.forcedAttacks]).toEqual([1, 1]);
  });

  it("Bident stays unused when the forced attack could hurt us badly", () => {
    put(me, read("Bident of Thassa", "Legendary Enchantment Artifact", BIDENT));
    islands(me, 2);
    me.life = 20;
    crit(a, "Dragon", 6, 6, 6);
    me.forceAttackOn(a);
    expect(t.forced.has(a)).toBe(false);
  });

  it("a creature dying in a fight between two opponents is counted for us", () => {
    put(me, read("Goader", "Enchantment", [GOAD_ALL]));
    tok(a, "Tribble", 2, 2);
    const blocker = crit(b, "Ox", 3, 3, 3); blocker.card.m.canAttack = false;
    c.life = 100; me.life = 100;
    attacks(a);
    expect([a.creatures().length, me.events.oppCombatKills, me.events.forcedCombatKills]).toEqual([0, 1, 1]); // the Tribble was goaded by us
  });
});

it("Sly Instigator's goad is used even on a small creature: the ability costs no card", () => {
  const sly = put(me, read("Sly Instigator", "2/4 Creature — Human Wizard", SLY)); sly.sick = false;
  islands(me, 1);
  const elf = crit(a, "Elf", 1, 1, 1);
  me.activate(true);
  expect(a.goaders(elf)).toEqual([me]);
});

it("a fight between two opponents that nobody forced is counted, but not as one we forced", () => {
  const ogre = crit(a, "Ogre", 3, 3, 3), ox = crit(b, "Ox", 3, 3, 3), elf = crit(a, "Elf", 1, 1, 1);
  t.combat = { att: a, def: b, forcedBy: new Set() }; // A attacks B on its own
  a.removePerm(ogre, "damage", "combat", b, false);
  b.removePerm(ox, "damage", "combat", a, false);
  t.combat = { att: a, def: b, forcedBy: new Set([me]) }; // an attack we forced
  a.removePerm(elf, "damage", "combat", b, false);
  t.combat = undefined;
  a.removePerm(crit(a, "Bear", 2, 2, 2), "damage", "burn", b, false); // not in combat
  expect([me.events.oppCombatKills, me.events.forcedCombatKills, a.events.oppCombatKills ?? 0, c.events.oppCombatKills]).toEqual([3, 1, 0, 3]);
});

// The goad, gift and Treasure package of the vren_goad list, from each card's Forge script.
const TROLL = ["# TODO: Improve AI logic. Currently AI will sacrifice even if Troll can't attack at all.","K:Haste","K:Trample","T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ TripleGoat | TriggerDescription$ When CARDNAME enters, target opponent creates three 0/1 white Goat creature tokens.","SVar:TripleGoat:DB$ Token | TokenAmount$ 3 | TokenScript$ w_0_1_goat | ValidTgts$ Opponent | TokenOwner$ Targeted","T:Mode$ Phase | Phase$ BeginCombat | ValidPlayer$ You | Execute$ TrigTap | TriggerZones$ Battlefield | TriggerDescription$ At the beginning of combat on your turn, any opponent may sacrifice a creature. If a player does, tap CARDNAME, you gain 3 life, and you draw a card.","SVar:TrigTap:DB$ Tap | Defined$ Self | UnlessCost$ Sac<1/Creature> | UnlessPayer$ Player.Opponent | UnlessSwitched$ True | UnlessResolveSubs$ WhenPaid | SubAbility$ DBGainLife","SVar:DBGainLife:DB$ GainLife | LifeAmount$ 3 | SubAbility$ DBDraw","SVar:DBDraw:DB$ Draw | Defined$ You"];
const EYE = ["K:Enchant:Creature","SVar:AttachAILogic:Pump","S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | SetColor$ Black | AddType$ Dragon | RemoveCreatureTypes$ True | SetPower$ 4 | SetToughness$ 2 | AddKeyword$ Flying & Deathtouch | Goad$ True | Description$ Enchanted creature is a black Dragon with base power and toughness 4/2, has flying and deathtouch, and is goaded. (It attacks each combat if able and attacks a player other than you if able.)","T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Card.Self | Execute$ TrigChangeZone | TriggerDescription$ When CARDNAME is put into a graveyard from the battlefield, return it to its owner's hand.","SVar:TrigChangeZone:DB$ ChangeZone | Origin$ Graveyard | Destination$ Hand | Defined$ TriggeredNewCardLKICopy"];
const HOUR = ["K:Strive:1 U","A:SP$ ChangeZone | ValidTgts$ Creature | TargetMin$ 0 | TargetMax$ X | Origin$ Battlefield | Destination$ Exile | RememberLKI$ True | SubAbility$ DBRepeat | SpellDescription$ Exile any number of target creatures. For each creature exiled this way, its controller creates a 4/4 blue Sphinx creature token with flying.","SVar:DBRepeat:DB$ RepeatEach | DefinedCards$ DirectRemembered | UseImprinted$ True | RepeatSubAbility$ DBToken | SubAbility$ DBCleanup | ChangeZoneTable$ True","SVar:DBToken:DB$ Token | TokenScript$ u_4_4_sphinx_flying | TokenOwner$ ImprintedController","SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True","SVar:X:Count$Valid Creature","AI:RemoveDeck:All"];
const PLAGUE = ["A:SP$ Repeat | RepeatSubAbility$ DBResetCheck | RepeatCheckSVar$ NumPlayerGiveup | RepeatSVarCompare$ LTTotalPlayer | SubAbility$ DBRepeatToken | StackDescription$ REP you_{p:You} | SpellDescription$ Starting with you, each player may pay any amount of life. Repeat this process until no one pays life. Each player creates a 1/1 black Rat creature token for each 1 life they paid this way.","SVar:DBResetCheck:DB$ StoreSVar | SVar$ NumPlayerGiveup | Type$ Number | Expression$ 0 | SubAbility$ DBRepeatChoice","SVar:DBRepeatChoice:DB$ RepeatEach | StartingWith$ You | RepeatSubAbility$ DBChoice | RepeatPlayers$ Player","SVar:DBChoice:DB$ ChooseNumber | Defined$ Remembered | Max$ LifeTotal | AILogic$ Vermin | ListTitle$ amount of life to pay | SubAbility$ DBCheckPaid","SVar:DBCheckPaid:DB$ StoreSVar | SVar$ NumPlayerGiveup | Type$ CountSVar | Expression$ NumPlayerGiveup/Plus.1 | ConditionCheckSVar$ X | ConditionSVarCompare$ EQ0 | SubAbility$ DBStore","SVar:DBStore:DB$ StoreSVar | SVar$ EachPlayer | Type$ AdditiveForEach | Expression$ X | ConditionCheckSVar$ X | UnlessCost$ PayLife<X> | UnlessPayer$ Remembered | UnlessSwitched$ True | UnlessResolveSubs$ WhenNotPaid | SubAbility$ DBGiveUp | SpellDescription$ Pay the chosen amount of life.","SVar:DBGiveUp:DB$ StoreSVar | SVar$ NumPlayerGiveup | Type$ CountSVar | Expression$ NumPlayerGiveup/Plus.1 | ConditionCheckSVar$ X | ConditionSVarCompare$ GE1","SVar:DBRepeatToken:DB$ RepeatEach | ChangeZoneTable$ True | RepeatSubAbility$ DBToken | RepeatPlayers$ Player | SubAbility$ DBFinalReset","SVar:DBToken:DB$ Token | TokenAmount$ LifePaidAmount | TokenScript$ b_1_1_rat | TokenOwner$ Remembered | StackDescription$ None","SVar:DBFinalReset:DB$ StoreSVar | SVar$ NumPlayerGiveup | Type$ Number | Expression$ 0 | SubAbility$ DBResetEach","SVar:DBResetEach:DB$ RepeatEach | RepeatSubAbility$ DBCleanup | RepeatPlayers$ Player","SVar:DBCleanup:DB$ StoreSVar | SVar$ EachPlayer | Type$ Number | Expression$ 0","SVar:NumPlayerGiveup:Number$0","SVar:TotalPlayer:PlayerCountPlayers$Amount","SVar:LifeTotal:PlayerCountRemembered$LifeTotal","SVar:LifePaidAmount:PlayerCountRemembered$SVarAmount","SVar:X:Count$ChosenNumber","AI:RemoveDeck:Random"];
const KANG = ["K:Chapter:3:DBTap,DBTap,DBPump","SVar:DBTap:DB$ Tap | ValidTgts$ Creature.OppCtrl | TgtPrompt$ For each opponent, select up to one target creature that player controls | TargetMin$ 0 | TargetMax$ OneEach | TargetsForEachPlayer$ True | SubAbility$ DBGoad | SpellDescription$ For each opponent, tap up to one target creature that player controls. Goad those creatures. Until your next turn, whenever any of those creatures deals combat damage to a player, draw a card.","SVar:DBGoad:DB$ Goad | Defined$ Targeted | SubAbility$ DBEffect","SVar:DBEffect:DB$ Effect | Triggers$ DamageTrigger | RememberObjects$ Targeted | Duration$ UntilYourNextTurn","SVar:DamageTrigger:Mode$ DamageDone | ValidSource$ Card.IsRemembered | ValidTarget$ Player | Execute$ TrigDraw | CombatDamage$ True | TriggerDescription$ Until your next turn, whenever any of those creatures deals combat damage to a player, draw a card.","SVar:TrigDraw:DB$ Draw","SVar:DBPump:DB$ Pump | ValidTgts$ Creature.YouCtrl | NumAtt$ +X | NumDef$ +X | ValidTgtsDesc$ creature you control | SubAbility$ DBUnblockable | SpellDescription$ Target creature you control gets +1/+1 until end of turn for each card in your hand and can't be blocked this turn.","SVar:DBUnblockable:DB$ Effect | RememberObjects$ Targeted | ExileOnMoved$ Battlefield | StaticAbilities$ Unblockable","SVar:Unblockable:Mode$ CantBlockBy | ValidAttacker$ Card.IsRemembered | Description$ This creature can't be blocked this turn.","SVar:OneEach:PlayerCountOpponents$Amount","SVar:X:Count$ValidHand Card.YouOwn"];
const CATAPULT = ["A:AB$ DealDamage | Cost$ 1 T | NumDmg$ 1 | ValidTgts$ Any | SubAbility$ SquirrelToken | SpellDescription$ CARDNAME deals 1 damage to any target. That permanent's controller or that player creates a 1/1 green Squirrel creature token.","SVar:SquirrelToken:DB$ Token | TokenScript$ g_1_1_squirrel | TokenOwner$ TargetedOrController","AI:RemoveDeck:All"];
const MAEVE = ["A:AB$ Goad | Cost$ 2 U | ValidTgts$ Creature | SubAbility$ DBEffect | SpellDescription$ Goad target creature.","SVar:DBEffect:DB$ Effect | Triggers$ TrigAttacks | RememberObjects$ Targeted | SpellDescription$ Whenever that creature attacks one of your opponents this turn, you draw a card. (A goaded creature attacks each combat if able and attacks a player other than you if able, until your next turn.)","SVar:TrigAttacks:Mode$ Attacks | ValidCard$ Creature.IsRemembered | Attacked$ Opponent | TriggerZones$ Battlefield | Execute$ TrigDraw | TriggerDescription$ Whenever that creature attacks one of your opponents this turn, you draw a card. (A goaded creature attacks each combat if able and attacks a player other than you if able, until your next turn.)","SVar:TrigDraw:DB$ Draw"];
const IMPETUS = ["K:Enchant:Creature","SVar:AttachAILogic:Pump","S:Mode$ Continuous | AffectedDefined$ Enchanted | Affected$ Creature | AddPower$ 1 | AddToughness$ 1 | Goad$ True | Description$ Enchanted creature gets +1/+1 and is goaded. (It attacks each combat if able and attacks a player other than you if able.)","T:Mode$ Attacks | ValidCard$ Creature.EnchantedBy | Execute$ TrigDraw | TriggerDescription$ Whenever enchanted creature attacks, you draw a card and lose 1 life.","SVar:TrigDraw:DB$ Draw | SubAbility$ DBLoseLife","SVar:DBLoseLife:DB$ LoseLife | Defined$ You | LifeAmount$ 1"];
const SCREWDRIVER = ["A:AB$ Mana | Cost$ T | Produced$ Any | SpellDescription$ Add one mana of any color.","A:AB$ Tap | Cost$ 1 T | ValidTgts$ Artifact | SpellDescription$ Tap target artifact.","A:AB$ Surveil | Cost$ 2 T | Amount$ 1 | SpellDescription$ Surveil 1. (Look at the top card of your library. You may put that card into your graveyard.)","A:AB$ Goad | Cost$ 3 T | ValidTgts$ Creature | SpellDescription$ Goad target creature. (Until your next turn, it attacks each combat if able and attacks a player other than you if able.)"];
const SWINDLE = ["A:SP$ Counter | TargetType$ Spell | TgtPrompt$ Select target spell | ValidTgts$ Card | RememberCounteredCMC$ True | SubAbility$ DBTreasureTokens | SpellDescription$ Counter target spell. Create X Treasure tokens, where X is that spell's mana value. (They're artifacts with \"{T}, Sacrifice this token: Add one mana of any color.\")","SVar:DBTreasureTokens:DB$ Token | TokenAmount$ X | TokenScript$ c_a_treasure_sac | TokenOwner$ You | SubAbility$ DBCleanup","SVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True","SVar:X:Count$RememberedNumber"];
const FYOD = ["A:SP$ Pump | ValidTgts$ Creature | NumAtt$ +2 | SubAbility$ DBAnimate | SpellDescription$ Until end of turn, target creature gets +2/+0 and gains \"When this creature dies, return it to the battlefield tapped under its owner's control and you create a Treasure token.\" (It's an artifact with \"{T}, Sacrifice this token: Add one mana of any color.\")","SVar:DBAnimate:DB$ Animate | Triggers$ TrigChangeZone | Defined$ ParentTarget","SVar:TrigChangeZone:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Card.Self | Execute$ TrigChangeZone2 | TriggerController$ TriggeredCardController | TriggerDescription$ When this creature dies, return it to the battlefield tapped under its owner's control and you create a Treasure token. (It's an artifact with \"{T}, Sacrifice this token: Add one mana of any color.\")","SVar:TrigChangeZone2:DB$ ChangeZone | Origin$ Graveyard | Destination$ Battlefield | Tapped$ True | Defined$ TriggeredNewCardLKICopy | SubAbility$ DBToken","SVar:DBToken:DB$ Token | TokenScript$ c_a_treasure_sac | TokenOwner$ You","SVar:PlayMain1:TRUE"];
const DISPUTE = ["A:SP$ Draw | Cost$ 1 B Sac<1/Artifact;Creature/artifact or creature> | NumCards$ 2 | SubAbility$ DBToken | StackDescription$ SpellDescription | SpellDescription$ Draw two cards and create a Treasure token. (It's an artifact with \"{T}, Sacrifice this token: Add one mana of any color.\")","SVar:DBToken:DB$ Token | TokenScript$ c_a_treasure_sac | TokenOwner$ You"];
const PLUNDERER = ["T:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Creature.Other+YouCtrl | TriggerZones$ Battlefield | Execute$ TrigToken | TriggerDescription$ Whenever another creature you control dies, create a Treasure token. (It's an artifact with \"{T}, Sacrifice this token: Add one mana of any color.\")","SVar:TrigToken:DB$ Token | TokenScript$ c_a_treasure_sac | TokenOwner$ You"];
const STRIX = ["A:SP$ Counter | TargetType$ Spell | TgtPrompt$ Select target artifact, creature, or planeswalker spell | ValidTgts$ Artifact,Creature,Planeswalker | SubAbility$ DBToken | SpellDescription$ Counter target artifact, creature, or planeswalker spell.","SVar:DBToken:DB$ Token | TokenOwner$ TargetedController | TokenScript$ u_2_2_bird_flying | SpellDescription$ Its controller creates a 2/2 blue Bird creature token with flying."];
const PACKAGE: [string, string, string[]][] = [["Clackbridge Troll", "8/8 Creature — Troll", TROLL], ["Eye of Nidhogg", "Legendary Enchantment — Aura", EYE], ["Hour of Need", "Instant", HOUR],
  ["Plague of Vermin", "Sorcery", PLAGUE], ["Kang Dynasty", "Enchantment — Saga", KANG], ["Acorn Catapult", "Artifact", CATAPULT], ["Maeve, Insidious Singer", "3/4 Legendary Creature — Siren", MAEVE],
  ["Coercive Impetus", "Enchantment — Aura", IMPETUS], ["Laser Screwdriver", "Artifact", SCREWDRIVER], ["Spell Swindle", "Instant", SWINDLE], ["Fake Your Own Death", "Instant", FYOD],
  ["Deadly Dispute", "Instant", DISPUTE], ["Pitiless Plunderer", "1/4 Creature — Human Pirate", PLUNDERER], ["Strix Serenade", "Instant", STRIX]];
const pkg = (name: string) => { const [n, ty, l] = PACKAGE.find((x) => x[0] === name)!; return read(n, ty, l); };
const treasures = (p: any) => p.bf.filter((x: any) => x.token === "Treasure").length;

describe("goad, gifts and Treasure (vren_goad)", () => {
  it("every card of the package is read in full", () => {
    expect(PACKAGE.map(([n]) => [n, pkg(n).m.ignored])).toEqual(PACKAGE.map(([n]) => [n, []]));
  });

  it("Clackbridge Troll gives its three Goats to the opponent with the least power", () => {
    crit(a, "Ogre", 3, 3, 3); crit(c, "Ox", 4, 4, 4);
    put(me, pkg("Clackbridge Troll"));
    expect([a.creatures().length, b.creatures().map((x: any) => `${b.powerOf(x)}/${b.toughnessOf(x)}`), c.creatures().length]).toEqual([1, ["0/1", "0/1", "0/1"], 1]);
  });

  it("Clackbridge Troll: at our beginning of combat an opponent gives up a cheap creature to tap it, and we gain 3 and draw", () => {
    put(me, vren());
    crit(a, "Ogre", 3, 3, 3); crit(c, "Ox", 4, 4, 4);
    const troll = put(me, pkg("Clackbridge Troll")); // the Goats go to B
    a.life = 10; // the lowest life, but nothing cheap to give
    t.fire({ kind: "phase", phase: "BeginCombat", player: a }); // not on another player's turn
    expect(troll.tapped).toBe(false);
    const hand = me.hand.length;
    t.fire({ kind: "phase", phase: "BeginCombat", player: me });
    expect([b.creatures().length, troll.tapped, me.life, me.hand.length - hand]).toEqual([2, true, 43, 1]);
    expect(t.left.filter((x: any) => x.to === "Exile" && x.ctl === b).length).toBe(1); // Vren exiled the Goat: a Rat at the end step
  });

  it("Clackbridge Troll attacks when no opponent has a creature cheap enough to give up", () => {
    const troll = put(me, pkg("Clackbridge Troll"));
    for (const q of [a, b, c]) q.bf = q.bf.filter((x: any) => !x.token);
    crit(a, "Ogre", 3, 3, 3);
    t.fire({ kind: "phase", phase: "BeginCombat", player: me });
    expect([troll.tapped, me.life]).toEqual([false, 40]);
  });

  it("Eye of Nidhogg makes an opponent's creature a goaded 4/2 flying Dragon, and returns to our hand when Vren exiles it", () => {
    put(me, vren());
    const ox = crit(a, "Ox", 3, 3, 3);
    const eye = put(me, pkg("Eye of Nidhogg"));
    expect([eye.attachedTo, a.goaders(ox), a.powerOf(ox), a.toughnessOf(ox), a.kw(ox, "Flying")]).toEqual([ox.uid, [me], 4, 2, true]);
    a.removePerm(ox, "destroy", "test", me, false);
    expect([a.exile.map((x: any) => x.name), me.hand.map((x: any) => x.name), me.graveyard.length, me.bf.includes(eye)]).toEqual([["Ox"], ["Eye of Nidhogg"], 0, false]);
  });

  it("Hour of Need exiles each creature worth more than the 4/4 flying Sphinx it gives, paying strive for each beyond the first", () => {
    crit(a, "Dragon", 7, 7, 7); crit(b, "Titan", 6, 6, 6); const elf = crit(c, "Elf", 1, 1, 1);
    const hour = pkg("Hour of Need");
    me.hand.push(hour);
    islands(me, 5);
    expect(me.otherWays().filter((x: any) => x.name === "Hour of Need").map((x: any) => x.times)).toEqual([1]); // two worth it: one strive
    const card = me.otherWays().find((x: any) => x.name === "Hour of Need");
    const how = me.castable(card, false);
    me.cast(card, false, how.cost, how.x, []);
    expect([a.exile.map((x: any) => x.name), b.exile.map((x: any) => x.name), c.bf.includes(elf)]).toEqual([["Dragon"], ["Titan"], true]);
    expect([a, b].map((q) => q.creatures().map((x: any) => `${q.powerOf(x)}/${q.toughnessOf(x)} ${q.kw(x, "Flying") ? "flying" : ""}`))).toEqual([["4/4 flying"], ["4/4 flying"]]);
    expect(me.lands().filter((l: any) => l.tapped).length).toBe(3); // {1} as written here, plus {1}{U} of strive
  });

  it("Plague of Vermin: we pay up to 10 life keeping 20, each opponent matches what it can spare above 20, and everyone gets that many Rats", () => {
    a.life = 40; b.life = 25; c.life = 12;
    me.resolve(pkg("Plague of Vermin").m.spell, "Plague of Vermin");
    expect([me.life, a.life, b.life, c.life]).toEqual([30, 30, 20, 12]);
    expect([me, a, b, c].map((p) => p.creatures().filter((x: any) => x.card.m.subtypes.includes("Rat")).length)).toEqual([10, 10, 5, 0]);
  });

  it("Plague of Vermin waits while we have little life to spare", () => {
    const plague = pkg("Plague of Vermin");
    swamps(me, 2);
    me.life = 24; // only 4 to spare above 20
    expect(me.castable(plague, false)).toBeNull();
    me.life = 40;
    expect(me.castable(plague, false)).not.toBeNull();
  });

  it("Kang Dynasty is cast whenever an opponent has a creature, taps and goads one of each opponent's, and draws us a card when one hits", () => {
    const kang = pkg("Kang Dynasty");
    expect(me.interactionScore(kang.m)).toBeLessThan(0);
    const ogre = crit(a, "Ogre", 3, 3, 3), bear = crit(a, "Bear", 2, 2, 2), elf = crit(b, "Elf", 1, 1, 1);
    expect(me.interactionScore(kang.m)).toBeGreaterThanOrEqual(0);
    put(me, kang);
    expect([ogre.tapped, a.goaders(ogre), bear.tapped, elf.tapped, b.goaders(elf)]).toEqual([true, [me], false, true, [me]]);
    ogre.tapped = false; // A's untap step
    const hand = me.hand.length;
    const hits = attacks(a);
    expect(hits.find((x) => x.who === ogre)?.at === me).toBe(false);
    expect(me.hand.length - hand).toBe(1);
    // Chapter II, after our next draw: the same again (the draws from chapter I end as that turn begins).
    me.takeTurn(2);
    expect([me.bf.find((x: any) => x.card.name === "Kang Dynasty")?.lore, ogre.goadDraw, elf.goadDraw]).toEqual([2, me, me]);
    me.bf = me.bf.filter((x: any) => x.card.name !== "Kang Dynasty");
    me.takeTurn(3);
    expect([ogre.goadDraw, elf.goadDraw, a.goaders(ogre)]).toEqual([undefined, undefined, []]);
  });

  it("Acorn Catapult is cast with nothing to target, and kills a 1-toughness creature worth more than the Squirrel it gives", () => {
    const cat = pkg("Acorn Catapult");
    expect(cat.m.hold).toBeNull();
    const p = put(me, cat);
    lands(me, 1);
    const sq = tok(a, "Squirrel", 1, 1);
    me.activate(false);
    expect([p.tapped, a.bf.includes(sq)]).toEqual([false, true]); // a Squirrel for a Squirrel: not worth it
    const elf = crit(b, "Elf", 1, 1, 1);
    me.activate(false);
    expect([p.tapped, b.bf.includes(elf), b.creatures().map((x: any) => x.card.name)]).toEqual([true, false, ["Squirrel token"]]);
  });

  it("Acorn Catapult isn't fired with nothing worth hitting, at a creature or a player", () => {
    const p = put(me, pkg("Acorn Catapult"));
    lands(me, 1);
    me.activate(false);
    expect([p.tapped, a.life, a.creatures().length]).toEqual([false, 40, 0]);
  });

  it("Acorn Catapult with Vren out: an opponent's lone Squirrel is worth shooting, since it becomes our Rat", () => {
    put(me, vren());
    const p = put(me, pkg("Acorn Catapult"));
    lands(me, 1);
    const sq = tok(a, "Squirrel", 1, 1);
    me.activate(false);
    expect([p.tapped, a.bf.includes(sq), a.exile.length + t.left.filter((x: any) => x.to === "Exile").length > 0]).toEqual([true, false, true]);
    endStep(me);
    expect(rats(me).length).toBe(1);
  });

  it("Maeve is cast with nothing to target, and goads an opponent's biggest attacker as their turn begins; we draw when it attacks someone else", () => {
    const maeve = pkg("Maeve, Insidious Singer");
    expect(maeve.m.hold).toBeNull();
    put(me, maeve);
    islands(me, 3);
    const ogre = crit(a, "Ogre", 3, 3, 3);
    crit(a, "Elf", 1, 1, 1);
    me.activate(false);
    expect(a.goaders(ogre)).toEqual([]); // not on our own turn
    me.beforeTurnOf(a);
    expect([a.goaders(ogre), ogre.attackDraw, me.events.goaded]).toEqual([[me], me, 1]);
    const hand = me.hand.length;
    const hits = attacks(a);
    expect(hits.find((x) => x.who === ogre)?.at === me).toBe(false);
    expect(me.hand.length - hand).toBe(1);
  });

  it("Coercive Impetus goes on an opponent's creature, goads it, and draws us a card each time it attacks", () => {
    const ox = crit(a, "Ox", 3, 3, 3);
    const aura = put(me, pkg("Coercive Impetus"));
    expect([aura.attachedTo, a.goaders(ox), a.powerOf(ox)]).toEqual([ox.uid, [me], 4]);
    const hand = me.hand.length;
    t.fire({ kind: "attacks", attacker: ox, ctl: a, defender: b });
    expect(me.hand.length - hand).toBe(1);
  });

  it("Laser Screwdriver makes mana, and its goad mode is used on an opponent's creature with spare mana", () => {
    const ls = put(me, pkg("Laser Screwdriver"));
    expect(ls.card.m.mana).toBeTruthy();
    lands(me, 3);
    const wurm = crit(b, "Wurm", 6, 6, 6);
    me.activate(true);
    expect([b.goaders(wurm), ls.tapped]).toEqual([[me], true]);
  });

  it("Laser Screwdriver's goad waits for the spells: in the first main phase it gets only the mana they leave", () => {
    const ls = put(me, pkg("Laser Screwdriver"));
    lands(me, 3);
    const wurm = crit(b, "Wurm", 6, 6, 6);
    const ogre = read("Ogre", "3/3 Creature — Ogre", []); ogre.m = { ...ogre.m, cost: { generic: 3, pips: [], x: 0 }, mv: 3 };
    me.hand.push(ogre);
    me.main("main 1");
    expect([me.bf.some((x: any) => x.card.name === "Ogre"), b.goaders(wurm), ls.tapped]).toEqual([true, [], false]);
    lands(me, 3);
    me.main("main 1");
    expect([b.goaders(wurm), ls.tapped]).toEqual([[me], true]);
  });

  it("Spell Swindle counters a spell worth stopping and makes Treasures equal to its mana value", () => {
    me.hand.push(pkg("Spell Swindle"));
    lands(me, 1);
    const bomb = read("Bomb", "8/8 Creature — Dragon", ["K:Flying"]); bomb.m = { ...bomb.m, mv: 6 };
    expect(me.tryCounter(a, bomb)).toBe(true);
    expect(treasures(me)).toBe(6);
  });

  it("Strix Serenade counters only artifact, creature and planeswalker spells, and the caster gets a 2/2 flying Bird", () => {
    me.hand.push(pkg("Strix Serenade"));
    lands(me, 2);
    crit(me, "Wurm", 6, 6, 6); crit(me, "Hydra", 5, 5, 5);
    const wipe = read("Wipe", "Sorcery", ["A:SP$ DestroyAll | ValidCards$ Creature | SpellDescription$ Destroy all creatures."]); wipe.m = { ...wipe.m, mv: 4 };
    expect(me.tryCounter(a, wipe)).toBe(false);
    const bomb = read("Bomb", "8/8 Creature — Dragon", ["K:Flying"]); bomb.m = { ...bomb.m, mv: 6 };
    expect(me.tryCounter(a, bomb)).toBe(true);
    expect(a.creatures().map((x: any) => `${a.powerOf(x)}/${a.toughnessOf(x)} ${a.kw(x, "Flying") ? "flying" : ""}`)).toEqual(["2/2 flying"]);
    // The wipe was worth countering: a counterspell for any spell takes it.
    me.hand.push(read("Counterspell", "Instant", ["A:SP$ Counter | TargetType$ Spell | ValidTgts$ Card | SpellDescription$ Counter target spell."]));
    expect(me.tryCounter(a, wipe)).toBe(true);
  });

  it("Fake Your Own Death returns our creature tapped when it dies, with a Treasure", () => {
    const bear = crit(me, "Bear", 2, 2, 2);
    me.resolve(pkg("Fake Your Own Death").m.spell, "Fake Your Own Death");
    destroy(me, bear);
    expect([me.creatures().map((x: any) => [x.card.name, x.tapped]), treasures(me)]).toEqual([[["Bear", true]], 1]);
  });

  it("Deadly Dispute sacrifices a Treasure or a token, never something valuable, then draws two and makes a Treasure", () => {
    const dd = read("Deadly Dispute", "Instant", DISPUTE, "As an additional cost to cast this spell, sacrifice an artifact or creature.\nDraw two cards and create a Treasure token.");
    lands(me, 2);
    crit(me, "Wurm", 6, 6, 6);
    expect(me.castable(dd, false)).toBeNull(); // only the Wurm to give
    me.treasure(1, false, "test");
    expect(me.castable(dd, false)).not.toBeNull();
    const hand = me.hand.length;
    me.resolve(dd.m.spell, "Deadly Dispute");
    expect([me.hand.length - hand, treasures(me), me.creatures().length]).toEqual([2, 1, 1]);
  });

  it("Pitiless Plunderer makes a Treasure when another creature of ours dies", () => {
    put(me, pkg("Pitiless Plunderer"));
    destroy(me, tok(me, "Rat", 1, 1));
    expect(treasures(me)).toBe(1);
  });
});
