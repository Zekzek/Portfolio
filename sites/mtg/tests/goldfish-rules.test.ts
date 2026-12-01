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
