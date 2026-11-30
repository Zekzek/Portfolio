import { describe, expect, it } from "vitest";
import { ANY, parseCost, pay, potential, type ManaAbility, type Source } from "../src/lib/goldfish/mana.ts";
import { model } from "../src/lib/goldfish/tagger.ts";
import { forgeModel } from "../src/lib/goldfish/forge.ts";
import { DEFAULT_POLICY, Game, idle, Player, Table, playTable, type OpponentSpec } from "../src/lib/goldfish/engine.ts";
import { BLANK } from "../src/lib/goldfish/rate.ts";
import type { Card, Cards, Deck } from "../src/lib/types.ts";
import { measure, runEngine, staleNames, type EngineSpec } from "../src/lib/goldfish/checks.ts";
import { deckReport, engineSection } from "../src/lib/goldfish/report.ts";

const src = (label: string, ability: ManaAbility, keep = 0): Source => ({ id: label, label, ability, keep });
const basic = (c: "W" | "U" | "B" | "R" | "G") => src(c, { cost: 0, out: [[c]] });
const card = (name: string, type_line: string, oracle_text: string, extra: Partial<Card> = {}): Card => ({ name, type_line, oracle_text, ...extra });

describe("goldfish mana", () => {
  it("parses costs with hybrid and X", () => {
    expect(parseCost("{X}{2}{G}{W/U}")).toEqual({ generic: 2, pips: [["G"], ["W", "U"]], x: 1 });
  });

  it("pays coloured pips from the right sources and keeps Treasures", () => {
    const p = pay([basic("G"), basic("B"), src("T", { cost: 0, out: [ANY], sac: true }, 10)], parseCost("{1}{G}"));
    expect(p?.used.map((s) => s.label).sort()).toEqual(["B", "G"]);
  });

  it("a signet needs mana from something else", () => {
    const signet = src("Signet", { cost: 1, out: [["U"], ["B"]] });
    expect(pay([signet], parseCost("{1}"))).toBeNull();
    expect(pay([signet, basic("G")], parseCost("{U}{B}"))).not.toBeNull();
    expect(potential([signet, basic("G")])).toBe(2);
  });

  it("filter lands can't feed each other or pay their own activation", () => {
    // Twilight Mire, Skycloud Expanse, Sunscorched Divide, an any-colour rock, Ancient Ziggurat: no WUBRG.
    const mire = src("Mire", { cost: 0, out: [["C"]], alt: { cost: 0, costPips: [["B", "G"]], out: [["B", "G"], ["B", "G"]] } });
    const sky = src("Skycloud", { cost: 1, out: [["W"], ["U"]] });
    const divide = src("Divide", { cost: 1, out: [["R"], ["W"]] });
    const icon = src("Icon", { cost: 0, out: [ANY] });
    const zig = src("Ziggurat", { cost: 0, out: [ANY], onlyCreature: true });
    expect(pay([mire, sky, divide, icon, zig], parseCost("{W}{U}{B}{R}{G}"), true)).toBeNull();
    // With a Swamp as well it works: Swamp feeds one filter, the rock feeds the other.
    expect(pay([mire, sky, divide, icon, zig, basic("B")], parseCost("{W}{U}{B}{R}{G}"), true)).not.toBeNull();
  });

  it("Twilight Mire alone makes only colourless", () => {
    const mire = src("Mire", { cost: 0, out: [["C"]], alt: { cost: 0, costPips: [["B", "G"]], out: [["B", "G"], ["B", "G"]] } });
    expect(pay([mire], parseCost("{G}"))).toBeNull();
    expect(pay([mire, basic("G")], parseCost("{B}{G}"))).not.toBeNull();
  });

  it("creature-only mana pays only creature spells", () => {
    const zig = src("Ziggurat", { cost: 0, out: [ANY], onlyCreature: true });
    expect(pay([zig], parseCost("{G}"), false)).toBeNull();
    expect(pay([zig], parseCost("{G}"), true)).not.toBeNull();
  });
});

describe("goldfish card reading", () => {
  it("reads ramp spells", () => {
    const m = model(card("Cultivate", "Sorcery", "Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle."));
    expect(m.spell).toEqual([{ k: "fetch", n: 2, filter: { basic: true, types: [] }, dest: "split", tapped: true }]);
    expect(m.role).toBe("ramp");
  });

  it("reads fetch lands and shock lands", () => {
    const fetch = model(card("Verdant Catacombs", "Land", "{T}, Pay 1 life, Sacrifice this land: Search your library for a Swamp or Forest card, put it onto the battlefield, then shuffle."));
    expect(fetch.land?.fetch).toMatchObject({ filter: { basic: false, types: ["Swamp", "Forest"] }, tapped: false, life: 1 });
    const shock = model(card("Overgrown Tomb", "Land — Swamp Forest", "({T}: Add {B} or {G}.)\nAs this land enters, you may pay 2 life. If you don't, it enters tapped.", { produced_mana: ["B", "G"] }));
    expect(shock.land?.tapped).toEqual({ k: "payLife", life: 2 });
    expect(shock.land?.types).toEqual(["Swamp", "Forest"]);
  });

  it("holds removal and counterspells", () => {
    expect(model(card("Counterspell", "Instant", "Counter target spell.")).hold).toMatch(/counter/);
    expect(model(card("Swords to Plowshares", "Instant", "Exile target creature. Its controller gains life equal to its power.")).hold).toMatch(/target/);
  });

  it("keeps a Class's level 2 locked until it's bought", () => {
    const m = model(card("Druid Class", "Enchantment — Class", "(Gain the next level as a sorcery to add its ability.)\nLandfall — Whenever a land you control enters, you gain 1 life.\n{2}{G}: Level 2\nYou may play an additional land on each of your turns.\n{4}{G}: Level 3\nWhen this Class becomes level 3, target land you control becomes a creature."));
    expect(m.extraLands).toBe(0);
    expect(m.activated[0]).toMatchObject({ level: 2, cost: { generic: 2, pips: [["G"]] } });
  });
});

describe("goldfish games", () => {
  const cards: Cards = {
    Forest: card("Forest", "Basic Land — Forest", "({T}: Add {G}.)", { produced_mana: ["G"], cmc: 0 }),
    "Rampant Growth": card("Rampant Growth", "Sorcery", "Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.", { mana_cost: "{1}{G}", cmc: 2 }),
    "Grizzly Bears": card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{G}", cmc: 2, power: "2", toughness: "2", colors: ["G"] }),
  };
  const deck = {
    id: "t", name: "Test", colors: "G", status: "complete", commanderNames: [], commanders: [],
    categories: [{ name: "All", cards: [{ name: "Forest", count: 40 }, { name: "Rampant Growth", count: 30 }, { name: "Grizzly Bears", count: 29 }] }],
  } as unknown as Deck;

  it("plays the same game from the same seed, never spending more than it has", () => {
    const a = new Game(deck, cards, 7).play(6);
    const b = new Game(deck, cards, 7).play(6);
    expect(a).toEqual(b);
    for (let i = 1; i < a.turns.length; i++) {
      const t = a.turns[i];
      expect(t.landPlayed).toBeLessThanOrEqual(t.landAllowed);
      // Mana spent can't exceed last turn's mana plus this turn's land drop (no Treasures in this deck).
      expect(t.spent).toBeLessThanOrEqual(a.turns[i - 1].mana + t.landPlayed);
    }
  });
});

describe("goldfish Forge scripts", () => {
  const base = (name: string, type_line: string) => model({ name, type_line, oracle_text: "" });

  it("reads a filter land's two modes", () => {
    const m = forgeModel("Name:Twilight Mire\nManaCost:no cost\nTypes:Land\nA:AB$ Mana | Cost$ T | Produced$ C\nA:AB$ Mana | Cost$ BG T | Produced$ Combo B G | Amount$ 2", base("Twilight Mire", "Land"));
    expect(m.land?.ability).toEqual({ cost: 0, out: [["C"]], alt: { cost: 0, costPips: [["B", "G"]], out: [["B", "G"], ["B", "G"]] } });
  });

  it("reads Cultivate's split", () => {
    const script = "Name:Cultivate\nManaCost:2 G\nTypes:Sorcery\nA:SP$ ChangeZone | Origin$ Library | Destination$ Library | ChangeType$ Land.Basic | ChangeNum$ 2 | RememberChanged$ True | SubAbility$ DBChangeZone1\nSVar:DBChangeZone1:DB$ ChangeZone | Origin$ Library | Destination$ Battlefield | ChangeType$ Land.IsRemembered | Tapped$ True | SubAbility$ DBChangeZone2\nSVar:DBChangeZone2:DB$ ChangeZone | Origin$ Library | Destination$ Hand | ChangeType$ Land.IsRemembered | SubAbility$ DBCleanup\nSVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True";
    const m = forgeModel(script, base("Cultivate", "Sorcery"));
    expect(m.spell).toEqual([{ k: "fetch", n: 2, filter: { basic: true, types: [] }, dest: "split", tapped: true }]);
    expect(m.ignored).toEqual([]);
  });

  it("reads shock lands, check lands and pathways", () => {
    const shock = forgeModel("Name:Overgrown Tomb\nManaCost:no cost\nTypes:Land Swamp Forest\nR:Event$ Moved | ValidCard$ Card.Self | Destination$ Battlefield | ReplaceWith$ DBTap\nSVar:DBTap:DB$ Tap | ETB$ True | Defined$ Self | UnlessCost$ PayLife<2> | UnlessPayer$ You", base("Overgrown Tomb", "Land — Swamp Forest"));
    expect(shock.land?.tapped).toEqual({ k: "payLife", life: 2 });
    expect(shock.land?.ability?.out).toEqual([["B", "G"]]);
    const check = forgeModel("Name:Isolated Chapel\nManaCost:no cost\nTypes:Land\nR:Event$ Moved | ValidCard$ Card.Self | Destination$ Battlefield | ReplaceWith$ LandTapped\nSVar:LandTapped:DB$ Tap | Defined$ Self | ETB$ True | ConditionPresent$ Plains.YouCtrl,Swamp.YouCtrl | ConditionCompare$ EQ0\nA:AB$ Mana | Cost$ T | Produced$ Combo W B", base("Isolated Chapel", "Land"));
    expect(check.land?.tapped).toEqual({ k: "unlessType", types: ["Plains", "Swamp"] });
    const path = forgeModel("Name:Barkchannel Pathway\nManaCost:no cost\nTypes:Land\nA:AB$ Mana | Cost$ T | Produced$ G\nAlternateMode:Modal\n\nALTERNATE\n\nName:Tidechannel Pathway\nManaCost:no cost\nTypes:Land\nA:AB$ Mana | Cost$ T | Produced$ U", base("Barkchannel Pathway", "Land // Land"));
    expect(path.land?.choose).toEqual([["G"], ["U"]]);
  });

  it("reads Equipment and lords", () => {
    const axe = forgeModel("Name:Diamond Pick-Axe\nManaCost:R\nTypes:Artifact Equipment\nS:Mode$ Continuous | AffectedDefined$ Equipped | AddPower$ 1 | AddToughness$ 1 | AddTrigger$ TrigAttack\nSVar:TrigAttack:Mode$ Attacks | ValidCard$ Card.Self | Execute$ TrigToken\nSVar:TrigToken:DB$ Token | TokenScript$ c_a_treasure_sac | TokenOwner$ You\nK:Equip:2", base("Diamond Pick-Axe", "Artifact — Equipment"));
    expect(axe.equip).toEqual({ generic: 2, pips: [], x: 0 });
    expect(axe.equipPower).toBe(1);
    expect(axe.equippedAttack).toEqual([{ k: "treasure", n: 1, tapped: false }]);
    const lord = forgeModel("Name:Blade Sliver\nManaCost:2 R\nTypes:Creature Sliver\nPT:2/2\nS:Mode$ Continuous | Affected$ Creature.Sliver | AddPower$ 1", base("Blade Sliver", "Creature — Sliver"));
    expect(lord.pumps).toEqual([{ affected: "Sliver", power: 1, other: false }]);
  });
});

describe("goldfish card choices", () => {
  it("knows which cards do nothing against an empty table", () => {
    const crawl = card("Crawlspace", "Artifact", "No more than two creatures can attack you each combat.", { mana_cost: "{3}", cmc: 3 });
    expect(idle(model(crawl), crawl.oracle_text)).toBe(true);
    // An engine we just don't simulate is still worth casting early.
    const study = card("Rhystic Study", "Enchantment", "Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.", { mana_cost: "{2}{U}", cmc: 3 });
    expect(idle(model(study), study.oracle_text)).toBe(false);
    expect(idle(model(card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{G}", cmc: 2, power: "2", toughness: "2" })))).toBe(false);
  });

  it("Port Razer can attack", () => {
    const script = ["Name:Port Razer", "ManaCost:3 R R", "Types:Creature Orc Pirate", "PT:4/4",
      "S:Mode$ CantAttack | ValidCard$ Card.Self | Target$ Player.attackedBySourceThisTurn | Description$ CARDNAME can't attack a player it has already attacked this turn."].join("\n");
    expect(forgeModel(script, model(card("Port Razer", "Creature — Orc Pirate", "", { power: "4", toughness: "4" }))).canAttack).toBe(true);
  });

  it("a Saga's first chapter happens as it enters", () => {
    const script = ["Name:Test Saga", "ManaCost:2 R", "Types:Enchantment Saga", "K:Chapter:3:DBToken,DBDraw,DBDraw",
      "SVar:DBToken:DB$ Token | TokenScript$ c_a_treasure_sac", "SVar:DBDraw:DB$ Draw | NumCards$ 1"].join("\n");
    expect(forgeModel(script, model(card("Test Saga", "Enchantment — Saga", ""))).etb).toEqual([{ k: "treasure", n: 1, tapped: false }]);
  });

  it("sends back a hand whose lands can't cast its spells", () => {
    const cards: Cards = {
      Island: card("Island", "Basic Land — Island", "({T}: Add {U}.)", { produced_mana: ["U"], cmc: 0 }),
      "Grizzly Bears": card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{G}", cmc: 2, power: "2", toughness: "2", colors: ["G"] }),
    };
    // Islands and Bears only: no opening hand can cast a Bear.
    const deck = {
      id: "t", name: "Test", colors: "GU", status: "complete", commanderNames: [], commanders: [],
      categories: [{ name: "All", cards: [{ name: "Island", count: 40 }, { name: "Grizzly Bears", count: 59 }] }],
    } as unknown as Deck;
    const why = Array.from({ length: 10 }, (_, seed) => new Game(deck, cards, seed + 1).play(1)).map((g) => g.mulliganWhy[0] ?? "kept");
    // Every first hand goes back: for too few or too many lands, or for having no green.
    expect(why.every((w) => w !== "kept")).toBe(true);
    expect(why.some((w) => w.startsWith("nothing castable by turn 3 (no G)"))).toBe(true);
  });
});

describe("goldfish graveyard lands", () => {
  it("reads The Gitrog Monster, Molt Tender and surveil", () => {
    const gitrog = forgeModel(["Name:The Gitrog Monster", "ManaCost:3 B G", "Types:Legendary Creature Frog Horror", "PT:6/6",
      "T:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ You | TriggerZones$ Battlefield | Execute$ TrigUpkeep",
      "SVar:TrigUpkeep:DB$ Sacrifice | UnlessPayer$ You | UnlessCost$ Sac<1/Land>",
      "S:Mode$ Continuous | Affected$ You | AdjustLandPlays$ 1",
      "T:Mode$ ChangesZoneAll | ValidCards$ Land.YouOwn+!token | Origin$ Any | Destination$ Graveyard | TriggerZones$ Battlefield | Execute$ TrigDraw",
      "SVar:TrigDraw:DB$ Draw | Defined$ You | NumCards$ 1"].join("\n"), model(card("The Gitrog Monster", "Legendary Creature — Frog Horror", "", { power: "6", toughness: "6" })));
    expect(gitrog.upkeep).toEqual([{ k: "sacLand" }]);
    expect(gitrog.landToYard).toEqual([{ k: "draw", n: 1 }]);
    expect(gitrog.extraLands).toBe(1);
    const molt = forgeModel(["Name:Molt Tender", "ManaCost:G", "Types:Creature Insect Druid", "PT:1/1", "A:AB$ Mill | Cost$ T | SpellDescription$ Mill a card."].join("\n"), model(card("Molt Tender", "Creature — Insect Druid", "")));
    expect(molt.activated[0].effects).toEqual([{ k: "mill", n: 1 }]);
    const diviner = forgeModel(["Name:Twilight Diviner", "ManaCost:2 B", "Types:Creature Elf Cleric", "PT:3/3",
      "T:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ TrigSurveil", "SVar:TrigSurveil:DB$ Surveil | Amount$ 2"].join("\n"), model(card("Twilight Diviner", "Creature — Elf Cleric", "")));
    expect(diviner.etb).toEqual([{ k: "surveil", n: 2 }]);
  });
});

describe("goldfish lifegain, explore and theft", () => {
  const amalia = ["Name:Amalia Benavides Aguirre", "ManaCost:W B", "Types:Legendary Creature Vampire Scout", "PT:2/2",
    "T:Mode$ LifeGained | ValidPlayer$ You | TriggerZones$ Battlefield | Execute$ TrigExplore",
    "SVar:TrigExplore:DB$ Explore | SubAbility$ DBDestroyAll",
    "SVar:DBDestroyAll:DB$ DestroyAll | ValidCards$ Creature.Other | ConditionDefined$ Self | ConditionPresent$ Creature.powerEQ20"].join("\n");
  const welcome = ["Name:Ajani's Welcome", "ManaCost:W", "Types:Enchantment",
    "T:Mode$ ChangesZone | TriggerZones$ Battlefield | ValidCard$ Creature.YouCtrl | Origin$ Any | Destination$ Battlefield | Execute$ TrigGainLife",
    "SVar:TrigGainLife:DB$ GainLife | Defined$ You | LifeAmount$ 1"].join("\n");

  it("reads Amalia's explore and lifegain triggers", () => {
    expect(forgeModel(amalia, model(card("Amalia Benavides Aguirre", "Legendary Creature — Vampire Scout", "", { power: "2", toughness: "2" }))).lifeGained).toEqual([{ k: "explore" }, { k: "wipeAt20" }]);
    expect(forgeModel(welcome, model(card("Ajani's Welcome", "Enchantment", ""))).creatureEnters).toEqual([{ k: "gainLife", n: 1 }]);
  });

  it("gaining life makes Amalia explore, finding lands for the hand", () => {
    const cards: Cards = {
      Plains: card("Plains", "Basic Land — Plains", "({T}: Add {W}.)", { produced_mana: ["W"], cmc: 0 }),
      "Amalia Benavides Aguirre": card("Amalia Benavides Aguirre", "Legendary Creature — Vampire Scout", "", { mana_cost: "{W}{B}", cmc: 2, power: "2", toughness: "2", colors: ["W", "B"] }),
      "Ajani's Welcome": card("Ajani's Welcome", "Enchantment", "", { mana_cost: "{W}", cmc: 1, colors: ["W"] }),
      "Grizzly Bears": card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{W}", cmc: 2, power: "2", toughness: "2", colors: ["W"] }),
    };
    const scripts = {
      // Mono-white here, so Amalia costs {1}{W}.
      "Amalia Benavides Aguirre": amalia.replace("ManaCost:W B", "ManaCost:1 W"), "Ajani's Welcome": welcome,
      Plains: "Name:Plains\nManaCost:no cost\nTypes:Basic Land Plains\nA:AB$ Mana | Cost$ T | Produced$ W",
    };
    const deck = {
      id: "t", name: "Test", colors: "W", status: "complete", commanderNames: [], commanders: [],
      categories: [{ name: "All", cards: [{ name: "Plains", count: 45 }, { name: "Ajani's Welcome", count: 20 }, { name: "Amalia Benavides Aguirre", count: 1 }, { name: "Grizzly Bears", count: 33 }] }],
    } as unknown as Deck;
    const lines = Array.from({ length: 30 }, (_, i) => new Game(deck, cards, i + 1, scripts).play(6)).flatMap((g) => g.turns.flatMap((t) => t.lines));
    expect(lines.some((l) => /Ajani's Welcome: gain 1 life/.test(l))).toBe(true);
    expect(lines.some((l) => /Amalia Benavides Aguirre explores: Plains \(land\) to hand/.test(l))).toBe(true);
    expect(lines.some((l) => /explores: Grizzly Bears, \+1\/\+1 counter/.test(l))).toBe(true);
  });

  it("records the board and what happened, for the engine checks", () => {
    const cards: Cards = {
      Plains: card("Plains", "Basic Land — Plains", "({T}: Add {W}.)", { produced_mana: ["W"], cmc: 0 }),
      "Amalia Benavides Aguirre": card("Amalia Benavides Aguirre", "Legendary Creature — Vampire Scout", "", { mana_cost: "{W}{B}", cmc: 2, power: "2", toughness: "2", colors: ["W", "B"] }),
      "Ajani's Welcome": card("Ajani's Welcome", "Enchantment", "", { mana_cost: "{W}", cmc: 1, colors: ["W"] }),
      "Grizzly Bears": card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{W}", cmc: 2, power: "2", toughness: "2", colors: ["W"] }),
    };
    const scripts = {
      "Amalia Benavides Aguirre": amalia.replace("ManaCost:W B", "ManaCost:1 W"), "Ajani's Welcome": welcome,
      Plains: "Name:Plains\nManaCost:no cost\nTypes:Basic Land Plains\nA:AB$ Mana | Cost$ T | Produced$ W",
    };
    const deck = {
      id: "t", name: "Test", colors: "W", status: "complete", commanderNames: ["Amalia Benavides Aguirre"],
      commanders: [{ name: "Amalia Benavides Aguirre", count: 1 }],
      categories: [{ name: "Life", cards: [{ name: "Ajani's Welcome", count: 20 }] }, { name: "Bears", cards: [{ name: "Grizzly Bears", count: 30 }] }, { name: "Lands", cards: [{ name: "Plains", count: 49 }] }],
    } as unknown as Deck;
    const games = Array.from({ length: 20 }, (_, i) => new Game(deck, cards, i + 1, scripts).play(6));
    const spec: EngineSpec = { engines: [{ name: "Lifegain → explore", all: [
      { label: "Amalia", commander: true },
      { label: "lifegain", tag: "lifegain", category: "Life" },
      { label: "explored", stat: "explore", over: "turn" },
    ] }] };
    const r = runEngine(spec.engines[0], deck, games);
    expect(r.turns).toEqual([4, 5, 6]);
    // Amalia, a Welcome and a Bear arriving: some games have it all by turn 6, and never more than have each piece.
    expect(r.online[2]).toBeGreaterThan(0);
    for (let j = 0; j < 3; j++) expect(r.online[j]).toBeLessThanOrEqual(Math.min(...r.met.map((m) => m[j])));
    const g = games.find((x) => x.turns[5].events.explore)!;
    expect(g.turns[5].board.find((b) => b.name === "Ajani's Welcome")?.tags).toContain("lifegain");
    expect(measure({ label: "", stat: "explore" }, deck, g, 5)).toBeGreaterThanOrEqual(measure({ label: "", stat: "explore", over: "turn" }, deck, g, 5));
    expect(measure({ label: "", commander: true, measure: "power" }, deck, g, 5)).toBeGreaterThan(2);
    expect(measure({ label: "", any: [{ commander: false }, { commander: true }] }, deck, g, 5)).toBe(g.turns[5].board.length);
    expect(staleNames({ engines: [{ name: "x", all: [{ label: "", cards: ["Hare Apparent"], category: "Bunnies" }] }] }, deck)).toEqual(["Hare Apparent", 'category "Bunnies"']);
    expect(engineSection(deck, games, spec).join("\n")).toMatch(/\| \*\*All of these\*\* \| \*\*\d+%\*\* \| \*\*\d+%\*\* \| \*\*\d+%\*\* \|/);
  });

  it("reads an adventure card's spell half", () => {
    const rider = ["Name:Murderous Rider", "ManaCost:1 B B", "Types:Creature Zombie Knight", "PT:2/3", "K:Lifelink", "AlternateMode:Adventure", "", "ALTERNATE", "",
      "Name:Coil and Catch", "ManaCost:3 U", "Types:Instant Adventure", "A:SP$ Draw | NumCards$ 3 | SpellDescription$ Draw three cards."].join("\n");
    const m = forgeModel(rider, model(card("Murderous Rider", "Creature — Zombie Knight", "Lifelink", { power: "2", toughness: "3", mana_cost: "{1}{B}{B}", cmc: 3 })));
    expect(m.types).toContain("Creature");
    expect(m.altKind).toBe("adventure");
    expect(m.alt?.types).toEqual(["Instant"]);
    expect(m.alt?.spell).toEqual([{ k: "draw", n: 3 }]);
    expect(m.alt?.mv).toBe(4);
  });

  it("lists spells in hand next turn's mana can't pay for, by amount or by colour", () => {
    const cards: Cards = {
      Plains: card("Plains", "Basic Land — Plains", "({T}: Add {W}.)", { produced_mana: ["W"], cmc: 0 }),
      "Wind Drake": card("Wind Drake", "Creature — Drake", "Flying", { mana_cost: "{2}{U}", cmc: 3, power: "2", toughness: "2", colors: ["U"] }),
      "Big Thing": card("Big Thing", "Creature — Giant", "", { mana_cost: "{6}{W}", cmc: 7, power: "7", toughness: "7", colors: ["W"] }),
    };
    const deck = {
      id: "t", name: "Test", colors: "W", status: "complete", commanderNames: [], commanders: [],
      categories: [{ name: "All", cards: [{ name: "Plains", count: 60 }, { name: "Wind Drake", count: 20 }, { name: "Big Thing", count: 19 }] }],
    } as unknown as Deck;
    const games = Array.from({ length: 10 }, (_, i) => new Game(deck, cards, i + 1).play(6));
    const all = games.flatMap((g) => g.turns.flatMap((t) => t.unaffordable));
    expect(all.some((u) => u.name === "Wind Drake" && u.why === "colors")).toBe(true);
    expect(all.some((u) => u.name === "Big Thing" && u.why === "mana")).toBe(true);
    // A Big Thing is never listed once there's 7 mana for it.
    for (const g of games) for (const t of g.turns) if (t.mana >= 7) expect(t.unaffordable.some((u) => u.name === "Big Thing")).toBe(false);
    expect(deckReport(deck, games, 1)).toMatch(/### Can't afford at the end of turn 6/);
  });

  it("reads theft as an opponent's mana rock or dork", () => {
    const sw = forgeModel("Name:Switcheroo\nManaCost:4 U\nTypes:Sorcery\nA:SP$ ExchangeControl | ValidTgts$ Creature | TargetMin$ 2 | TargetMax$ 2", model(card("Switcheroo", "Sorcery", "Exchange control of two target creatures.")));
    expect(sw.spell).toEqual([{ k: "steal", n: 1, what: ["dork"], until: "permanent", give: true }]);
    expect(sw.hold).toBeNull();
    const greed = forgeModel("Name:Traitorous Greed\nManaCost:3 R\nTypes:Sorcery\nA:SP$ GainControl | ValidTgts$ Creature | LoseControl$ EOT | Untap$ True | AddKWs$ Haste | SubAbility$ AddMana\nSVar:AddMana:DB$ Mana | Produced$ Combo Any | Amount$ 2", model(card("Traitorous Greed", "Sorcery", "Gain control of target creature until end of turn.")));
    expect(greed.spell[0]).toEqual({ k: "steal", n: 1, what: ["dork"], until: "eot" });
  });
});

describe("goldfish prepare", () => {
  const RECALL = "Name:Ancestral Recall\nManaCost:U\nTypes:Instant\nA:SP$ Draw | NumCards$ 3 | ValidTgts$ Player | SpellDescription$ Target player draws three cards.";
  const EMERITUS = "Name:Emeritus of Ideation\nManaCost:3 U U\nTypes:Creature Human Wizard\nPT:5/5\nK:ETBReplacement:Other:DBPrepare\nSVar:DBPrepare:DB$ AlterAttribute | Attributes$ Prepared\nAlternateMode:Prepare\n\nALTERNATE\n\nCopyFaceFrom:Ancestral Recall";
  const RAVENOUS = "Name:Codie, Ravenous Codex\nManaCost:3\nTypes:Legendary Artifact Creature Book Construct\nPT:1/4\nT:Mode$ SpellCast | ValidCard$ Card.prepared | ValidActivatingPlayer$ You | Execute$ TrigCopySpell | TriggerZones$ Battlefield\nSVar:TrigCopySpell:DB$ CopySpellAbility | Defined$ TriggeredSpellAbility | MayChooseTarget$ True\nA:AB$ AlterAttribute | Cost$ W U B R G T | Defined$ Valid Creature.YouCtrl | Attributes$ Prepared";

  it("reads a prepare card's spell from the card it copies, and that it enters prepared", () => {
    const m = forgeModel(EMERITUS, model(card("Emeritus of Ideation", "Creature — Human Wizard // Instant", "This creature enters prepared.")), [], { scriptOf: (n) => (n === "Ancestral Recall" ? RECALL : undefined) });
    expect(m.entersPrepared).toBe(true);
    expect(m.prepare?.name).toBe("Ancestral Recall");
    expect(m.prepare?.spell).toEqual([{ k: "draw", n: 3 }]);
  });

  it("reads Ravenous: copies prepared spells, WUBRG prepares the board", () => {
    const m = forgeModel(RAVENOUS, model(card("Codie, Ravenous Codex", "Legendary Artifact Creature — Book Construct", "")));
    expect(m.copyPrepared).toBe(true);
    expect(m.activated[0].effects).toEqual([{ k: "prepare", who: "all" }]);
    expect(m.castTriggers ?? []).toEqual([]);
  });

  it("a prepare trigger with a condition isn't simulated", () => {
    const woe = forgeModel("Name:Emeritus of Woe\nManaCost:3 B\nTypes:Creature\nPT:5/4\nT:Mode$ Phase | Phase$ End of Turn | ValidPlayer$ You | CheckSVar$ X | SVarCompare$ GE2 | Execute$ TrigPrepare | TriggerZones$ Battlefield\nSVar:TrigPrepare:DB$ AlterAttribute | Attributes$ Prepared\nSVar:X:Count$ThisTurnEntered_Graveyard_from_Battlefield_Creature",
      model(card("Emeritus of Woe", "Creature", "")));
    expect(woe.endStep).toEqual([]);
    const prodigy = forgeModel("Name:Woodwork Prodigy\nManaCost:2 RG\nTypes:Creature\nPT:3/3\nT:Mode$ Phase | Phase$ Upkeep | CheckSVar$ Count$ValidSelf Card.!IsPrepared | ValidPlayer$ You | TriggerZones$ Battlefield | Execute$ TrigPrepare\nSVar:TrigPrepare:DB$ AlterAttribute | Attributes$ Prepared",
      model(card("Woodwork Prodigy", "Creature", "")));
    expect(prodigy.upkeep).toEqual([{ k: "prepare", who: "self" }]);
  });

  it("reads Soul Tether's Heartwood as a mana rock token", () => {
    const m = forgeModel("Name:Soul Tether\nManaCost:2 RG\nTypes:Sorcery\nA:SP$ Token | TokenScript$ rg_a_heartwood", model(card("Soul Tether", "Sorcery", "Create a Heartwood token.")));
    expect(m.spell).toEqual([{ k: "rock", n: 1, name: "Heartwood", out: [["R", "G"]] }]);
  });

  it("reads flicker, now or at the end step", () => {
    const eph = forgeModel("Name:Ephemerate\nManaCost:W\nTypes:Instant\nA:SP$ ChangeZone | ValidTgts$ Creature.YouCtrl | Origin$ Battlefield | Destination$ Exile | RememberTargets$ True | SubAbility$ DBReturn\nSVar:DBReturn:DB$ ChangeZone | Defined$ Remembered | Origin$ Exile | Destination$ Battlefield | SubAbility$ DBCleanup\nSVar:DBCleanup:DB$ Cleanup | ClearRemembered$ True",
      model(card("Ephemerate", "Instant", "")));
    expect(eph.spell).toEqual([{ k: "flicker", n: 1, delayed: false }]);
    expect(eph.ignored).toEqual([]);
  });

  it("casts a prepared creature's spell and Ravenous copies it", () => {
    const cards: Cards = {
      "Emeritus of Ideation": card("Emeritus of Ideation", "Creature — Human Wizard // Instant", "This creature enters prepared.", { mana_cost: "{3}{U}{U} // {U}", cmc: 5 }),
      "Codie, Ravenous Codex": card("Codie, Ravenous Codex", "Legendary Artifact Creature — Book Construct", "", { mana_cost: "{3}", cmc: 3 }),
      Island: card("Island", "Basic Land — Island", "({T}: Add {U}.)", { produced_mana: ["U"] }),
    };
    const deck = { id: "t", name: "t", colors: "U", commanders: [{ name: "Codie, Ravenous Codex" }],
      categories: [{ name: "Lands", cards: [{ name: "Island", count: 60 }] }, { name: "Creatures", cards: [{ name: "Emeritus of Ideation", count: 39 }] }] } as unknown as Deck;
    const scripts = { "Emeritus of Ideation": EMERITUS, "Ancestral Recall": RECALL, "Codie, Ravenous Codex": RAVENOUS };
    const g = new Game(deck, cards, 3, scripts).play(8);
    const lines = g.turns.flatMap((t) => t.lines);
    expect(lines.some((l) => /Cast Ancestral Recall \(prepared, from Emeritus of Ideation\)/.test(l))).toBe(true);
    expect(lines.some((l) => /Codie, Ravenous Codex copies Ancestral Recall/.test(l))).toBe(true);
  });
});

describe("goldfish at a table", () => {
  const cards: Cards = {
    Forest: card("Forest", "Basic Land — Forest", "({T}: Add {G}.)", { produced_mana: ["G"], cmc: 0 }),
    Mountain: card("Mountain", "Basic Land — Mountain", "({T}: Add {R}.)", { produced_mana: ["R"], cmc: 0 }),
    Island: card("Island", "Basic Land — Island", "({T}: Add {U}.)", { produced_mana: ["U"], cmc: 0 }),
    "Grizzly Bears": card("Grizzly Bears", "Creature — Bear", "", { mana_cost: "{1}{G}", cmc: 2, power: "2", toughness: "2", colors: ["G"] }),
    "Craw Wurm": card("Craw Wurm", "Creature — Wurm", "", { mana_cost: "{4}{G}{G}", cmc: 6, power: "6", toughness: "4", colors: ["G"] }),
    "Raging Goblin": card("Raging Goblin", "Creature — Goblin Berserker", "Haste", { mana_cost: "{R}", cmc: 1, power: "1", toughness: "1", colors: ["R"], keywords: ["Haste"] }),
    "Glissa Sunslayer": card("Glissa Sunslayer", "Legendary Creature — Phyrexian Zombie Elf", "First strike, deathtouch", { mana_cost: "{1}{B}{G}", cmc: 3, power: "3", toughness: "3", colors: ["B", "G"], keywords: ["First strike", "Deathtouch"] }),
    "Lightning Bolt": card("Lightning Bolt", "Instant", "Lightning Bolt deals 3 damage to any target.", { mana_cost: "{R}", cmc: 1, colors: ["R"] }),
    Counterspell: card("Counterspell", "Instant", "Counter target spell.", { mana_cost: "{U}{U}", cmc: 2, colors: ["U"] }),
    "Wrath of God": card("Wrath of God", "Sorcery", "Destroy all creatures. They can't be regenerated.", { mana_cost: "{2}{W}{W}", cmc: 4, colors: ["W"] }),
    "Sol Ring": card("Sol Ring", "Artifact", "{T}: Add {C}{C}.", { mana_cost: "{1}", cmc: 1 }),
  };
  const scripts: Record<string, string> = {
    "Lightning Bolt": "Name:Lightning Bolt\nManaCost:R\nTypes:Instant\nA:SP$ DealDamage | ValidTgts$ Any | NumDmg$ 3 | SpellDescription$ CARDNAME deals 3 damage to any target.",
    Counterspell: "Name:Counterspell\nManaCost:U U\nTypes:Instant\nA:SP$ Counter | TargetType$ Spell | ValidTgts$ Card | SpellDescription$ Counter target spell.",
    "Wrath of God": "Name:Wrath of God\nManaCost:2 W W\nTypes:Sorcery\nA:SP$ DestroyAll | ValidCards$ Creature | NoRegen$ True",
    "Glissa Sunslayer": "Name:Glissa Sunslayer\nManaCost:1 B G\nTypes:Legendary Creature Phyrexian Zombie Elf\nPT:3/3\nK:First Strike\nK:Deathtouch",
    "Sol Ring": "Name:Sol Ring\nManaCost:1\nTypes:Artifact\nA:AB$ Mana | Cost$ T | Produced$ C | Amount$ 2",
  };
  const deck = (name: string, list: [string, number][], commander?: string) => ({
    id: name.toLowerCase(), name, colors: "G", status: "complete", commanderNames: commander ? [commander] : [], commanders: commander ? [{ name: commander, count: 1 }] : [],
    categories: [{ name: "All", cards: list.map(([n, count]) => ({ name: n, count })) }],
  }) as unknown as Deck;
  const bears = deck("Bears", [["Forest", 40], ["Grizzly Bears", 59]]);
  const goblins: OpponentSpec = { name: "Goblins", archetype: "aggro", colors: "R", commander: "Raging Goblin", policy: { ...DEFAULT_POLICY, burnFace: true, lowLife: 2 },
    library: ["Mountain", "Raging Goblin", "Mountain", "Lightning Bolt", "Mountain", "Raging Goblin", "Mountain"], pad: ["Mountain"] };
  const mk = (t: Table, name: string, seat: number) => {
    const p = new Player(deck(name, [["Forest", 99]]), cards, seat + 1, scripts, { table: t, seat });
    t.players.push(p);
    return p;
  };
  const gc = (name: string, uid: number) => { const c = cards[name]; return { uid, name, m: scripts[name] ? forgeModel(scripts[name], model(c)) : model(c) }; };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const put = (p: Player, name: string, uid: number) => {
    const c = gc(name, uid);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (c.m.land) (p as any).putLand(c, c.m.land, false); else (p as any).enter(c);
    const q = p.bf[p.bf.length - 1];
    q.sick = false;
    return q;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw = (p: Player) => p as any;

  it("a fixed opponent plays the same opening every game, and the game is played to an end", () => {
    const a = playTable(bears, cards, 1, scripts, [goblins], 20);
    const b = playTable(bears, cards, 2, scripts, [goblins], 20);
    const theirs = (g: typeof a) => g.turns[0].lines.filter((l) => l.includes("[Goblins]"));
    expect(theirs(a)).toEqual(theirs(b));
    expect(theirs(a).some((l) => /Cast Raging Goblin/.test(l))).toBe(true);
    expect(a.table?.opponents).toEqual(["Goblins"]);
    expect(["won", "lost", "unfinished"]).toContain(a.table?.result);
    expect(a.turns.length).toBe(20);
  });

  it("burn kills the creature it can, or a player it can finish", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    put(me, "Grizzly Bears", 501);
    put(me, "Craw Wurm", 502);
    const bolt = gc("Lightning Bolt", 601).m.spell;
    raw(opp).resolve(bolt, "Lightning Bolt");
    expect(me.bf.map((p) => p.card.name)).toEqual(["Craw Wurm"]); // the Wurm is too big for 3 damage
    expect(me.graveyard.map((c) => c.name)).toEqual(["Grizzly Bears"]);
    me.life = 3;
    raw(opp).resolve(bolt, "Lightning Bolt");
    expect(me.life).toBe(0);
    t.sweep();
    expect(me.alive).toBe(false);
  });

  it("counters a commander when it can pay", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), ctl = mk(t, "Control", 1);
    ctl.policy = { ...DEFAULT_POLICY, counterMin: 3 };
    for (let i = 0; i < 2; i++) put(ctl, "Island", 700 + i);
    ctl.hand.push(gc("Counterspell", 710));
    me.commanderTurn["Glissa Sunslayer"] = null;
    expect(ctl.tryCounter(me, gc("Glissa Sunslayer", 720))).toBe(true);
    expect(ctl.hand.length).toBe(0);
    expect(t.log.some((l) => /Counterspell counters Glissa Sunslayer/.test(l))).toBe(true);
    // Tapped out: no counter.
    ctl.hand.push(gc("Counterspell", 711));
    expect(ctl.tryCounter(me, gc("Glissa Sunslayer", 721))).toBe(false);
  });

  it("theft takes a real rock, and its owner loses the mana", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    put(opp, "Sol Ring", 801);
    put(opp, "Forest", 802);
    const before = potential(raw(opp).everythingUntapped());
    raw(me).resolve([{ k: "steal", n: 1, what: ["rock"], until: "permanent" }], "Test");
    expect(me.bf.map((p) => p.card.name)).toContain("Sol Ring");
    expect(potential(raw(opp).everythingUntapped())).toBe(before - 2);
    expect(me.bf.find((p) => p.card.name === "Sol Ring")?.owner).toBe(opp);
  });

  it("a first strike, deathtouch blocker kills a big attacker and lives", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const wurm = put(me, "Craw Wurm", 901);
    const glissa = put(opp, "Glissa Sunslayer", 902);
    const plan = opp.planBlocks([wurm], me);
    expect(plan.get(wurm)).toEqual([glissa]);
    expect(raw(me).fight(wurm, [glissa], false)).toMatchObject({ aDies: true, bDie: [], through: 0 });
  });

  const more: Record<string, [Card, string]> = {
    "Scute Mob": [card("Scute Mob", "Creature — Insect", "", { mana_cost: "{G}", cmc: 1, power: "1", toughness: "1", colors: ["G"] }),
      "Name:Scute Mob\nManaCost:G\nTypes:Creature Insect\nPT:1/1\nT:Mode$ Phase | Phase$ Upkeep | ValidPlayer$ You | TriggerZones$ Battlefield | IsPresent$ Land.YouCtrl | PresentCompare$ GE5 | Execute$ TrigPutCounter\nSVar:TrigPutCounter:DB$ PutCounter | Defined$ Self | CounterType$ P1P1 | CounterNum$ 4"],
    "Hornet Nest": [card("Hornet Nest", "Creature — Insect", "Defender", { mana_cost: "{2}{G}", cmc: 3, power: "0", toughness: "2", colors: ["G"] }),
      "Name:Hornet Nest\nManaCost:2 G\nTypes:Creature Insect\nPT:0/2\nK:Defender\nT:Mode$ DamageDoneOnce | Execute$ TrigToken | ValidTarget$ Card.Self | TriggerZones$ Battlefield\nSVar:TrigToken:DB$ Token | TokenAmount$ X | TokenScript$ g_1_1_insect_flying_deathtouch | TokenOwner$ You\nSVar:X:TriggerCount$DamageAmount"],
    "Nantuko Husk": [card("Nantuko Husk", "Creature — Zombie Insect", "", { mana_cost: "{2}{B}", cmc: 3, power: "2", toughness: "2", colors: ["B"] }),
      "Name:Nantuko Husk\nManaCost:2 B\nTypes:Creature Zombie Insect\nPT:2/2\nA:AB$ Pump | Cost$ Sac<1/Creature> | Defined$ Self | NumAtt$ +2 | NumDef$ +2"],
    "Mazirek, Kraul Death Priest": [card("Mazirek, Kraul Death Priest", "Legendary Creature — Insect Shaman", "", { mana_cost: "{3}{B}{G}", cmc: 5, power: "2", toughness: "2", colors: ["B", "G"] }),
      "Name:Mazirek, Kraul Death Priest\nManaCost:3 B G\nTypes:Legendary Creature Insect Shaman\nPT:2/2\nK:Flying\nT:Mode$ Sacrificed | ValidCard$ Permanent.Other | Execute$ TrigCounters | TriggerZones$ Battlefield\nSVar:TrigCounters:DB$ PutCounterAll | ValidCards$ Creature.YouCtrl | CounterType$ P1P1 | CounterNum$ 1"],
    "Constant Mists": [card("Constant Mists", "Instant", "Prevent all combat damage that would be dealt this turn.", { mana_cost: "{1}{G}", cmc: 2, colors: ["G"] }),
      "Name:Constant Mists\nManaCost:1 G\nTypes:Instant\nA:SP$ Fog\nK:Buyback:Sac<1/Land>"],
    "Titania, Nature's Force": [card("Titania, Nature's Force", "Legendary Creature — Elemental", "", { mana_cost: "{2}{G}{G}{G}", cmc: 5, power: "6", toughness: "6", colors: ["G"] }),
      "Name:Titania, Nature's Force\nManaCost:2 G G G\nTypes:Legendary Creature Elemental\nPT:6/6\nT:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Forest.YouCtrl | TriggerZones$ Battlefield | Execute$ TrigToken\nSVar:TrigToken:DB$ Token | TokenScript$ g_5_3_elemental | TokenOwner$ You"],
    "Grist, the Hunger Tide": [card("Grist, the Hunger Tide", "Legendary Planeswalker — Grist", "", { mana_cost: "{1}{B}{G}", cmc: 3, colors: ["B", "G"], loyalty: "3" }),
      "Name:Grist, the Hunger Tide\nManaCost:1 B G\nTypes:Legendary Planeswalker Grist\nLoyalty:3\nA:AB$ Token | Cost$ AddCounter<1/LOYALTY> | Planeswalker$ True | TokenScript$ bg_1_1_insect | SpellDescription$ Create a 1/1 Insect.\nA:AB$ LoseLife | Cost$ SubCounter<5/LOYALTY> | LifeAmount$ 5 | Defined$ Player.Opponent | Planeswalker$ True | SpellDescription$ Each opponent loses life."],
  };
  for (const [n, [c, s]] of Object.entries(more)) { cards[n] = c; scripts[n] = s; }

  it("Scute Mob grows at upkeep with five lands", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0);
    mk(t, "Opp", 1);
    const mob = put(me, "Scute Mob", 1101);
    for (let i = 0; i < 5; i++) put(me, "Forest", 1110 + i);
    raw(me).resolve(mob.card.m.upkeep, "Scute Mob (upkeep)", 0, mob);
    expect(raw(me).powerOf(mob)).toBe(5);
  });

  it("Hornet Nest blocks, and the damage makes flying, deathtouch Insects", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const wurm = put(opp, "Craw Wurm", 1201);
    const nest = put(me, "Hornet Nest", 1202);
    expect(me.planBlocks([wurm], opp).get(wurm)).toEqual([nest]);
    raw(opp).fight(wurm, [nest], true);
    const bugs = me.bf.filter((p) => p.card.name === "Insect token");
    expect(bugs.length).toBe(6);
    expect(bugs[0].card.m.kw).toEqual(expect.arrayContaining(["Flying", "Deathtouch"]));
  });

  it("a creature about to be removed is sacrificed to Nantuko Husk instead, and Mazirek counts it", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const husk = put(me, "Nantuko Husk", 1301);
    const maz = put(me, "Mazirek, Kraul Death Priest", 1302);
    put(me, "Grizzly Bears", 1303);
    put(opp, "Mountain", 1304);
    // The Bolt goes for Mazirek (the most valuable it can kill); Husk eats it first.
    raw(opp).resolve(gc("Lightning Bolt", 1310).m.spell, "Lightning Bolt");
    expect(me.bf.includes(maz)).toBe(false);
    expect(me.graveyard.map((c) => c.name)).toContain("Mazirek, Kraul Death Priest");
    expect(raw(me).powerOf(husk)).toBe(4);
    expect(t.log.some((l) => /Nantuko Husk: sacrifices/.test(l))).toBe(true);
  });

  it("a fog stops a lethal attack, and buyback keeps it", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    for (let i = 0; i < 6; i++) put(me, "Forest", 1400 + i);
    me.hand.push(gc("Constant Mists", 1410));
    me.life = 5;
    const wurm = put(opp, "Craw Wurm", 1420);
    expect(me.tryFog(opp, [wurm], new Map())).toBe(true);
    expect(me.hand.map((c) => c.name)).toEqual(["Constant Mists"]);
    expect(me.bf.filter((p) => p.asLand).length).toBe(5);
  });

  it("Titania makes a 5/3 when a Forest enters; Grist uses its plus", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0);
    mk(t, "Opp", 1);
    put(me, "Titania, Nature's Force", 1501);
    put(me, "Forest", 1502);
    expect(me.bf.some((p) => p.card.name === "Elemental token" && p.power === 5)).toBe(true);
    const grist = put(me, "Grist, the Hunger Tide", 1503);
    expect(grist.loyalty).toBe(3);
    expect(raw(me).useLoyalty()).toBe(true);
    expect(grist.loyalty).toBe(4);
    expect(me.bf.some((p) => p.card.name === "Insect token")).toBe(true);
  });

  it("Propaganda limits how many creatures can attack, by the mana to pay for them", () => {
    cards.Propaganda = card("Propaganda", "Enchantment", "", { mana_cost: "{2}{U}", cmc: 3 });
    scripts.Propaganda = "Name:Propaganda\nManaCost:2 U\nTypes:Enchantment\nS:Mode$ CantAttackUnless | ValidCard$ Creature | Target$ You | Cost$ 2";
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    put(opp, "Propaganda", 1601);
    for (let i = 0; i < 3; i++) put(me, "Grizzly Bears", 1610 + i);
    for (let i = 0; i < 2; i++) put(me, "Forest", 1620 + i);
    raw(me).tableCombat();
    expect(t.log.some((l) => /Pay \{2\} to attack Opp/.test(l))).toBe(true);
    expect(opp.life).toBe(38);
  });

  it("keyword lords and Shifting Sliver: only Slivers block Slivers", () => {
    cards["Muscle Sliver"] = card("Muscle Sliver", "Creature — Sliver", "", { mana_cost: "{1}{G}", cmc: 2, power: "1", toughness: "1", colors: ["G"] });
    scripts["Striking Sliver"] = "Name:Striking Sliver\nManaCost:R\nTypes:Creature Sliver\nPT:1/1\nS:Mode$ Continuous | Affected$ Creature.Sliver+YouCtrl | AddKeyword$ First Strike";
    cards["Striking Sliver"] = card("Striking Sliver", "Creature — Sliver", "", { mana_cost: "{R}", cmc: 1, power: "1", toughness: "1", colors: ["R"] });
    scripts["Shifting Sliver"] = "Name:Shifting Sliver\nManaCost:3 U\nTypes:Creature Sliver\nPT:2/2\nS:Mode$ CantBlockBy | ValidAttacker$ Creature.Sliver | ValidBlocker$ Creature.nonSliver";
    cards["Shifting Sliver"] = card("Shifting Sliver", "Creature — Sliver", "", { mana_cost: "{3}{U}", cmc: 4, power: "2", toughness: "2", colors: ["U"] });
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const muscle = put(me, "Muscle Sliver", 1701);
    put(me, "Striking Sliver", 1702);
    expect(raw(me).kw(muscle, "First Strike")).toBe(true);
    const bear = put(opp, "Grizzly Bears", 1703);
    expect(opp.canBlock(bear, muscle)).toBe(true);
    put(me, "Shifting Sliver", 1704);
    expect(opp.canBlock(bear, muscle)).toBe(false);
  });

  it("unblocked attackers go at a planeswalker worth killing, unless the player is dying", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const grist = put(opp, "Grist, the Hunger Tide", 1801);
    for (let i = 0; i < 3; i++) put(opp, "Forest", 1810 + i);
    put(me, "Craw Wurm", 1802);
    put(me, "Grizzly Bears", 1803);
    raw(me).tableCombat();
    t.sweep();
    expect(opp.bf.includes(grist)).toBe(false);
    expect(opp.life).toBeLessThan(40);
  });

  it("Slivers: Legion counts, Gemhide makes mana, Constricting exiles until it leaves, Sedge regenerates", () => {
    const sl = (name: string, script: string, cost = "{2}") => {
      cards[name] = card(name, "Creature — Sliver", "", { mana_cost: cost, cmc: 2, power: "2", toughness: "2" });
      scripts[name] = `Name:${name}\nManaCost:2\nTypes:Creature Sliver\nPT:2/2\n${script}`;
    };
    sl("Sliver Legion", "S:Mode$ Continuous | Affected$ Creature.Sliver | AddPower$ X | AddToughness$ X\nSVar:X:Count$Valid Sliver/Minus.1");
    sl("Gemhide Sliver", "S:Mode$ Continuous | Affected$ Sliver | AddAbility$ AnyMana\nSVar:AnyMana:AB$ Mana | Cost$ T | Produced$ Any | Amount$ 1");
    sl("Constricting Sliver", "S:Mode$ Continuous | Affected$ Creature.Sliver+YouCtrl | AddTrigger$ T1\nSVar:T1:Mode$ ChangesZone | Origin$ Any | Destination$ Battlefield | ValidCard$ Card.Self | Execute$ E1\nSVar:E1:DB$ ChangeZone | Origin$ Battlefield | Destination$ Exile | ValidTgts$ Creature.OppCtrl | Duration$ UntilHostLeavesPlay");
    sl("Sedge Sliver", "S:Mode$ Continuous | Affected$ Sliver | AddAbility$ Regen\nSVar:Regen:AB$ Regenerate | Cost$ 1");
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const legion = put(me, "Sliver Legion", 1901);
    put(me, "Gemhide Sliver", 1902);
    expect(raw(me).powerOf(legion)).toBe(3); // one other Sliver
    expect(potential(raw(me).sources())).toBe(2); // both tap for mana
    const wurm = put(opp, "Craw Wurm", 1903);
    const con = put(me, "Constricting Sliver", 1904);
    expect(opp.bf.includes(wurm)).toBe(false);
    raw(opp).removePerm(con, "destroy", "test");
    expect(opp.bf.some((p) => p.card.name === "Craw Wurm")).toBe(true);
    put(me, "Sedge Sliver", 1905);
    raw(opp).resolve([{ k: "removal", how: "destroy", target: { types: ["Creature"] } }], "Murder");
    expect(t.log.some((l) => /regenerates/.test(l))).toBe(true);
    expect(me.bf.filter((p) => p.card.m.subtypes.includes("Sliver")).length).toBe(3);
  });

  it("a tutor ability is used in the main phase, and picks what helps the board", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0);
    mk(t, "Opp", 1);
    cards["Sliver Overlord"] = card("Sliver Overlord", "Legendary Creature — Sliver Mutant", "", { mana_cost: "{W}{U}{B}{R}{G}", cmc: 5, power: "7", toughness: "7" });
    scripts["Sliver Overlord"] = "Name:Sliver Overlord\nManaCost:W U B R G\nTypes:Legendary Creature Sliver Mutant\nPT:7/7\nA:AB$ ChangeZone | Cost$ 3 | Origin$ Library | Destination$ Hand | ChangeType$ Sliver | ChangeNum$ 1";
    put(me, "Sliver Overlord", 2001);
    put(me, "Gemhide Sliver", 2002);
    for (let i = 0; i < 4; i++) put(me, "Forest", 2010 + i);
    me.library = [gc("Grizzly Bears", 2020), gc("Sliver Legion", 2021), gc("Constricting Sliver", 2022)];
    expect(raw(me).tutorMain()).toBe(true);
    // Legion makes the two Slivers out (and itself) bigger; Constricting has nothing to exile.
    expect(me.hand.map((c) => c.name)).toEqual(["Sliver Legion"]);
  });

  it("a Saga goes chapter by chapter, and Fable transforms at the last", () => {
    cards["Fable of the Mirror-Breaker"] = card("Fable of the Mirror-Breaker", "Enchantment — Saga // Enchantment Creature — Goblin Shaman", "", { mana_cost: "{2}{R}", cmc: 3 });
    scripts["Fable of the Mirror-Breaker"] = "Name:Fable of the Mirror-Breaker\nManaCost:2 R\nTypes:Enchantment Saga\nK:Chapter:3:DBToken,DBDiscard,DBTransform\nSVar:DBToken:DB$ Token | TokenScript$ r_2_2_goblin_shaman\nSVar:DBDiscard:DB$ Discard | Defined$ You | NumCards$ 2 | Optional$ True | Mode$ TgtChoose | RememberDiscarded$ True | SubAbility$ DBDraw\nSVar:DBDraw:DB$ Draw | NumCards$ Y\nSVar:DBTransform:DB$ ChangeZone | Origin$ Battlefield | Destination$ Exile | RememberChanged$ True | SubAbility$ DBReturn\nSVar:DBReturn:DB$ ChangeZone | Defined$ Remembered | Origin$ Exile | Destination$ Battlefield | Transformed$ True\nAlternateMode:DoubleFaced\nALTERNATE\nName:Reflection of Kiki-Jiki\nManaCost:no cost\nTypes:Enchantment Creature Goblin Shaman\nPT:2/2";
    const t = new Table(true);
    const me = new Player(deck("Bears", [["Forest", 99]]), cards, 1, scripts, { table: t });
    t.players.push(me);
    put(me, "Fable of the Mirror-Breaker", 2101);
    const fable = me.bf.find((p) => p.card.name === "Fable of the Mirror-Breaker")!;
    expect(me.bf.some((p) => p.card.name === "Goblin token")).toBe(true);
    raw(me).takeTurn(2);
    raw(me).takeTurn(3);
    expect(fable.card.name).toBe("Reflection of Kiki-Jiki");
    expect(me.bf.includes(fable)).toBe(true);
    expect(raw(me).isCreature(fable)).toBe(true);
  });

  it("poison: ten counters and a player is out", () => {
    scripts["Virulent Sliver"] = "Name:Virulent Sliver\nManaCost:G\nTypes:Creature Sliver\nPT:1/1\nS:Mode$ Continuous | Affected$ Creature.Sliver | AddKeyword$ Poisonous:1";
    cards["Virulent Sliver"] = card("Virulent Sliver", "Creature — Sliver", "", { mana_cost: "{G}", cmc: 1, power: "1", toughness: "1" });
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    put(me, "Virulent Sliver", 2201);
    opp.poison = 9;
    raw(me).tableCombat();
    t.sweep();
    expect(opp.alive).toBe(false);
    expect(t.out[0].how).toBe("poison");
  });

  it("Root Sliver keeps Sliver spells from being countered; Bontu's Monument drains on creature spells", () => {
    scripts["Root Sliver"] = "Name:Root Sliver\nManaCost:3 G\nTypes:Creature Sliver\nPT:4/2\nR:Event$ Counter | ValidSA$ Spell.Sliver | Layer$ CantHappen | ActiveZones$ Battlefield";
    cards["Root Sliver"] = card("Root Sliver", "Creature — Sliver", "", { mana_cost: "{3}{G}", cmc: 4, power: "4", toughness: "2" });
    scripts["Bontu's Monument"] = "Name:Bontu's Monument\nManaCost:3\nTypes:Legendary Artifact\nT:Mode$ SpellCast | ValidCard$ Creature | ValidActivatingPlayer$ You | Execute$ TrigDrain | TriggerZones$ Battlefield\nSVar:TrigDrain:DB$ LoseLife | Defined$ Player.Opponent | LifeAmount$ 1";
    cards["Bontu's Monument"] = card("Bontu's Monument", "Legendary Artifact", "", { mana_cost: "{3}", cmc: 3 });
    const t = new Table(false);
    const me = mk(t, "Me", 0), ctl = mk(t, "Control", 1);
    ctl.policy = { ...DEFAULT_POLICY, counterMin: 0 };
    for (let i = 0; i < 2; i++) put(ctl, "Island", 2300 + i);
    ctl.hand.push(gc("Counterspell", 2310));
    put(me, "Root Sliver", 2320);
    put(me, "Bontu's Monument", 2321);
    for (let i = 0; i < 2; i++) put(me, "Forest", 2330 + i);
    const s = gc("Muscle Sliver", 2340);
    me.hand.push(s);
    raw(me).cast(s, false, { generic: 1, pips: [["G"]], x: 0 }, 0, []);
    expect(ctl.hand.length).toBe(1); // not countered
    expect(me.bf.some((p) => p.card.name === "Muscle Sliver")).toBe(true);
    expect(ctl.life).toBe(39);
  });

  it("static abilities as written: anthems, colour lords, conditions, costs both ways, goad", () => {
    const add = (name: string, type: string, script: string, extra: Partial<Card> = {}) => { cards[name] = card(name, type, "", extra); scripts[name] = `Name:${name}\nManaCost:1\nTypes:${type.replace(" —", "")}\n${script}`; };
    add("Glorious Anthem", "Enchantment", "S:Mode$ Continuous | Affected$ Creature.YouCtrl | AddPower$ 1 | AddToughness$ 1");
    add("Honor of the Pure", "Enchantment", "S:Mode$ Continuous | Affected$ Creature.White+YouCtrl | AddPower$ 1 | AddToughness$ 1");
    add("Bloodghast", "Creature — Vampire Spirit", "PT:2/1\nS:Mode$ Continuous | AffectedDefined$ Self | AddKeyword$ Haste | CheckSVar$ X | SVarCompare$ LE10\nSVar:X:PlayerCountOpponents$LowestLifeTotal", { power: "2", toughness: "1" });
    add("Grand Arbiter Augustin IV", "Legendary Creature — Human Advisor", "PT:2/3\nS:Mode$ ReduceCost | ValidCard$ Card.White | Type$ Spell | Activator$ You | Amount$ 1\nS:Mode$ RaiseCost | Activator$ Opponent | Type$ Spell | Amount$ 1", { power: "2", toughness: "3" });
    add("Koloth, Tribble Hunter", "Legendary Creature — Klingon", "PT:3/3\nS:Mode$ Continuous | Affected$ Tribble | AddPower$ 1 | Goad$ True", { power: "3", toughness: "3" });
    cards["Elite Vanguard"] = card("Elite Vanguard", "Creature — Human Soldier", "", { mana_cost: "{W}", cmc: 1, power: "2", toughness: "1", colors: ["W"] });
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const bear = put(me, "Grizzly Bears", 2401);
    const knight = put(me, "Elite Vanguard", 2402);
    put(me, "Glorious Anthem", 2403);
    put(me, "Honor of the Pure", 2404);
    expect([raw(me).powerOf(bear), raw(me).toughnessOf(bear)]).toEqual([3, 3]);
    expect([raw(me).powerOf(knight), raw(me).toughnessOf(knight)]).toEqual([4, 3]);
    const ghast = put(me, "Bloodghast", 2405);
    expect(raw(me).has(ghast, "Haste")).toBe(false);
    opp.loseLife(31, me, "burn");
    expect(raw(me).has(ghast, "Haste")).toBe(true);
    put(opp, "Grand Arbiter Augustin IV", 2406);
    expect(raw(me).costOf(gc("Grizzly Bears", 2407)).generic).toBe(2); // {1}{G} + 1
    expect(raw(opp).costOf(gc("Elite Vanguard", 2408)).generic).toBe(0); // {W} - 1, never below 0
    put(opp, "Koloth, Tribble Hunter", 2409);
    const tribble = raw(me).token("creature", "Tribble", 1, 1);
    expect(raw(me).powerOf(tribble)).toBe(3); // 1 + Koloth's +1 + our Anthem
    expect(raw(me).goaders(tribble)).toEqual([opp]);
  });

  it("an extra turn is taken right after the turn it was cast in", () => {
    const t = new Table(true);
    const me = new Player(deck("Bears", [["Forest", 99]]), cards, 1, scripts, { table: t });
    t.players.push(me);
    raw(me).resolve([{ k: "extraTurn" }], "Temporal Trespass");
    const r = t.play(1);
    expect(r.turns[0].lines.some((l) => /Your extra turn/.test(l))).toBe(true);
    expect(r.turns[0].lands).toBe(2);
  });

  it("a board wipe takes every creature, and a commander goes home", () => {
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    me.commanderTurn["Glissa Sunslayer"] = 2;
    put(me, "Glissa Sunslayer", 1001);
    put(me, "Grizzly Bears", 1002);
    put(opp, "Craw Wurm", 1003);
    put(opp, "Forest", 1004);
    raw(opp).resolve(gc("Wrath of God", 1010).m.spell, "Wrath of God");
    expect(me.bf.length + opp.bf.filter((p) => !p.asLand).length).toBe(0);
    expect(me.command.map((c) => c.name)).toEqual(["Glissa Sunslayer"]);
    expect(opp.graveyard.map((c) => c.name)).toEqual(["Craw Wurm"]);
  });
  describe("effects run as written", () => {
    const add: Record<string, [Card, string]> = {
      "Giant Growth": [card("Giant Growth", "Instant", "", { mana_cost: "{G}", cmc: 1, colors: ["G"] }),
        "Name:Giant Growth\nManaCost:G\nTypes:Instant\nA:SP$ Pump | ValidTgts$ Creature | NumAtt$ +3 | NumDef$ +3 | SpellDescription$ Target creature gets +3/+3 until end of turn."],
      "Brute Force Kw": [card("Brute Force Kw", "Instant", "", { mana_cost: "{R}", cmc: 1, colors: ["R"] }),
        "Name:Brute Force Kw\nManaCost:R\nTypes:Instant\nA:SP$ Pump | ValidTgts$ Creature | NumAtt$ +1 | KW$ Deathtouch & Trample | SpellDescription$ Pump."],
      "Gruul Fighter": [card("Gruul Fighter", "Creature — Ogre", "", { mana_cost: "{2}{R}", cmc: 3, power: "4", toughness: "4", colors: ["R"] }),
        "Name:Gruul Fighter\nManaCost:2 R\nTypes:Creature Ogre\nPT:4/4\nA:AB$ Fight | Cost$ 2 R T | Defined$ Self | ValidTgts$ Creature.Other | SpellDescription$ CARDNAME fights another target creature."],
      "Firdoch Core": [card("Firdoch Core", "Kindred Artifact — Shapeshifter", "", { mana_cost: "{3}", cmc: 3 }),
        "Name:Firdoch Core\nManaCost:3\nTypes:Kindred Artifact Shapeshifter\nK:Changeling\nA:AB$ Mana | Cost$ T | Produced$ Any\nA:AB$ Animate | Cost$ 4 | Defined$ Self | Power$ 4 | Toughness$ 4 | Types$ Creature | SpellDescription$ CARDNAME becomes a 4/4 artifact creature until end of turn."],
      "Zombify": [card("Zombify", "Sorcery", "", { mana_cost: "{3}{B}", cmc: 4, colors: ["B"] }),
        "Name:Zombify\nManaCost:3 B\nTypes:Sorcery\nA:SP$ ChangeZone | Origin$ Graveyard | Destination$ Battlefield | GainControl$ True | ValidTgts$ Creature | TgtZone$ Graveyard | SpellDescription$ Put target creature card from a graveyard onto the battlefield under your control."],
      "Taunt Spell": [card("Taunt Spell", "Sorcery", "", { mana_cost: "{R}", cmc: 1, colors: ["R"] }),
        "Name:Taunt Spell\nManaCost:R\nTypes:Sorcery\nA:SP$ Goad | ValidTgts$ Creature | SpellDescription$ Goad target creature."],
      "Deathtouch Lord": [card("Deathtouch Lord", "Creature — Insect", "", { mana_cost: "{1}{B}", cmc: 2, power: "1", toughness: "1", colors: ["B"] }),
        "Name:Deathtouch Lord\nManaCost:1 B\nTypes:Creature Insect\nPT:1/1\nA:AB$ Pump | Cost$ B | ValidTgts$ Creature.YouCtrl | KW$ Deathtouch | SpellDescription$ Target creature you control gains deathtouch until end of turn."],
    };
    for (const [n, [c, s]] of Object.entries(add)) { cards[n] = c; scripts[n] = s; }

    it("Pump: +3/+3 to our creature; keywords until end of turn", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0); mk(t, "Opp", 1);
      const bear = put(me, "Grizzly Bears", 3001);
      raw(me).resolve(gc("Giant Growth", 3002).m.spell, "Giant Growth");
      expect([raw(me).powerOf(bear), raw(me).toughnessOf(bear)]).toEqual([5, 5]);
      raw(me).resolve(gc("Brute Force Kw", 3003).m.spell, "Brute Force Kw");
      expect(raw(me).kw(bear, "Deathtouch")).toBe(true);
      raw(me).cleanup?.();
    });

    it("Fight: our creature fights the opposing creature it kills", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      const ogre = put(me, "Gruul Fighter", 3101);
      put(opp, "Craw Wurm", 3102);
      const bear = put(opp, "Grizzly Bears", 3103);
      raw(me).resolve(ogre.card.m.activated.find((a: { effects: { k: string }[] }) => a.effects.some((e) => e.k === "forge")).effects, "Gruul Fighter", 0, ogre);
      expect(opp.bf.includes(bear)).toBe(false); // the Wurm would survive it
      expect(me.bf.includes(ogre)).toBe(true);
    });

    it("Animate: Firdoch Core becomes a 4/4 creature", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0); mk(t, "Opp", 1);
      const core = put(me, "Firdoch Core", 3201);
      const a = core.card.m.activated.find((x: { use?: string }) => x.use === "main");
      expect(a).toBeTruthy();
      raw(me).resolve(a.effects, "Firdoch Core", 0, core);
      expect(raw(me).isCreature(core)).toBe(true);
      expect(raw(me).powerOf(core)).toBe(4);
    });

    it("Reanimate: the best creature from any graveyard, under our control", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      opp.graveyard.push(gc("Craw Wurm", 3301));
      me.graveyard.push(gc("Grizzly Bears", 3302));
      raw(me).resolve(gc("Zombify", 3303).m.spell, "Zombify");
      expect(me.bf.some((p) => p.card.name === "Craw Wurm")).toBe(true);
      expect(opp.graveyard.length).toBe(0);
    });

    it("Goad: the biggest opposing creature until our next turn", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      const wurm = put(opp, "Craw Wurm", 3401);
      raw(me).resolve(gc("Taunt Spell", 3402).m.spell, "Taunt Spell");
      expect(raw(opp).goaders(wurm)).toEqual([me]);
    });

    it("a combat trick: deathtouch on a blocked attacker kills its blocker", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      const lord = put(me, "Deathtouch Lord", 3501);
      const bear = put(me, "Grizzly Bears", 3502);
      put(me, "Swamp" in cards ? "Swamp" : "Forest", 3503);
      cards.Swamp ??= card("Swamp", "Basic Land — Swamp", "({T}: Add {B}.)", { produced_mana: ["B"], cmc: 0 });
      put(me, "Swamp", 3504);
      const wurm = put(opp, "Craw Wurm", 3505);
      expect(lord.card.m.activated.some((a: { use?: string }) => a.use === "combat")).toBe(true);
      raw(me).combatTricks([bear], new Map([[bear, [wurm]]]), opp);
      expect(raw(me).kw(bear, "Deathtouch")).toBe(true);
    });
  });
  describe("creature types", () => {
    const add: Record<string, [Card, string]> = {
      "Maskwood Nexus": [card("Maskwood Nexus", "Artifact", "", { mana_cost: "{4}", cmc: 4 }),
        "Name:Maskwood Nexus\nManaCost:4\nTypes:Artifact\nS:Mode$ Continuous | Affected$ Creature.YouCtrl | AffectedZone$ All | AddAllCreatureTypes$ True | Description$ Creatures you control are every creature type. The same is true for creature spells you control and creature cards you own that aren't on the battlefield.\nA:AB$ Token | Cost$ 3 T | TokenScript$ u_2_2_shapeshifter_changeling | TokenOwner$ You | SpellDescription$ Create a 2/2 blue Shapeshifter creature token with changeling."],
      "Bug Lord": [card("Bug Lord", "Creature — Human", "", { mana_cost: "{G}", cmc: 1, power: "1", toughness: "1" }),
        "Name:Bug Lord\nManaCost:G\nTypes:Creature Human\nPT:1/1\nS:Mode$ Continuous | Affected$ Insect.YouCtrl+Other | AddPower$ 1 | AddToughness$ 1 | Description$ Other Insects you control get +1/+1."],
      "Bug Mourner": [card("Bug Mourner", "Creature — Human", "", { mana_cost: "{G}", cmc: 1, power: "1", toughness: "1" }),
        "Name:Bug Mourner\nManaCost:G\nTypes:Creature Human\nPT:1/1\nT:Mode$ ChangesZone | Origin$ Battlefield | Destination$ Graveyard | ValidCard$ Insect.YouCtrl+Other | TriggerZones$ Battlefield | Execute$ Gain | TriggerDescription$ Whenever another Insect you control dies, you gain 3 life.\nSVar:Gain:DB$ GainLife | LifeAmount$ 3"],
      "Plain Clone": [card("Plain Clone", "Creature — Shapeshifter", "", { mana_cost: "{U}", cmc: 1, power: "1", toughness: "1" }),
        "Name:Plain Clone\nManaCost:U\nTypes:Creature Shapeshifter\nPT:1/1"],
      "Nameless Inversion": [card("Nameless Inversion", "Kindred Instant — Shapeshifter", "Changeling (This card is every creature type.)", { mana_cost: "{1}{B}", cmc: 2 }),
        "Name:Nameless Inversion\nManaCost:1 B\nTypes:Kindred Instant Shapeshifter\nK:Changeling\nA:SP$ Pump | ValidTgts$ Creature | NumAtt$ +3 | NumDef$ -3 | IsCurse$ True"],
      "Amoeboid Changeling": [card("Amoeboid Changeling", "Creature — Shapeshifter", "Changeling", { mana_cost: "{1}{U}", cmc: 2, power: "1", toughness: "1" }),
        "Name:Amoeboid Changeling\nManaCost:1 U\nTypes:Creature Shapeshifter\nPT:1/1\nK:Changeling\nA:AB$ Animate | Cost$ T | ValidTgts$ Creature | AddAllCreatureTypes$ True | SpellDescription$ Target creature gains all creature types until end of turn."],
    };
    for (const [n, [c, s]] of Object.entries(add)) { cards[n] = c; scripts[n] = s; }

    it("Maskwood Nexus makes our creatures every type on the battlefield, and only ours", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      put(me, "Bug Lord", 4001);
      const bear = put(me, "Grizzly Bears", 4002), theirs = put(opp, "Grizzly Bears", 4003);
      expect(raw(me).powerOf(bear)).toBe(2);
      const nexus = put(me, "Maskwood Nexus", 4004);
      expect(raw(me).powerOf(bear)).toBe(3);
      expect([raw(me).typed(bear.card.m, "Sliver", { perm: bear }), raw(me).typed(theirs.card.m, "Sliver", { perm: theirs })]).toEqual([true, false]);
      expect(raw(me).typed(bear.card.m, "Forest", { perm: bear })).toBe(false);
      expect(raw(me).typed(nexus.card.m, "Insect", { perm: nexus })).toBe(false); // not a creature
      expect(raw(me).snapshot().find((b: { name: string }) => b.name === "Grizzly Bears").allTypes).toBe(true);
      raw(me).removePerm(nexus, "destroy", "test", opp, false);
      expect(raw(me).powerOf(bear)).toBe(2);
    });

    it("Maskwood Nexus reaches our creature cards elsewhere, and Insect death triggers", () => {
      const t = new Table(false);
      const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
      const bears = gc("Grizzly Bears", 4101).m, bolt = gc("Lightning Bolt", 4102).m;
      put(me, "Bug Mourner", 4103);
      const a = put(me, "Grizzly Bears", 4104), b = put(me, "Grizzly Bears", 4105);
      raw(me).removePerm(a, "destroy", "test", opp, false);
      expect(me.life).toBe(40);
      expect(raw(me).typed(bears, "Insect")).toBe(false);
      put(me, "Maskwood Nexus", 4106);
      expect([raw(me).typed(bears, "Insect"), raw(me).typed(bolt, "Insect"), raw(opp).typed(bears, "Insect")]).toEqual([true, false, false]);
      raw(me).removePerm(b, "destroy", "test", opp, false);
      expect(me.life).toBe(43);
    });

    it("Maskwood Nexus makes changeling tokens, and nothing on it is left out", () => {
      const m = gc("Maskwood Nexus", 4201).m;
      expect(m.ignored).toEqual([]);
      const t = new Table(false);
      const me = mk(t, "Me", 0);
      mk(t, "Opp", 1);
      const nexus = put(me, "Maskwood Nexus", 4202);
      for (let i = 0; i < 3; i++) put(me, "Forest", 4210 + i);
      expect(raw(me).activate(false)).toBe(true);
      const token = me.bf.find((p) => p.token === "creature")!;
      expect([nexus.tapped, token.power, raw(me).typed(token.card.m, "Insect", { perm: token })]).toEqual([true, 2, true]);
    });

    it("changeling is every creature type, even off a creature; a plain Shapeshifter isn't", () => {
      const me = mk(new Table(false), "Me", 0);
      const inversion = gc("Nameless Inversion", 4301).m, clone = gc("Plain Clone", 4302).m;
      expect([raw(me).typed(inversion, "Insect"), raw(me).typed(inversion, "Forest"), raw(me).typed(inversion, "Aura")]).toEqual([true, false, false]);
      expect([raw(me).typed(clone, "Shapeshifter"), raw(me).typed(clone, "Insect")]).toEqual([true, false]);
    });

    it("lists a creature-type ability it never uses", () => {
      const m = gc("Amoeboid Changeling", 4401).m;
      expect(m.activated).toEqual([]);
      expect(m.ignored.join()).toMatch(/gains all creature types/);
    });
  });
  it("Dryad of the Ilysian Grove makes our lands every basic type, and that isn't listed as missing", () => {
    cards["Dryad of the Ilysian Grove"] = card("Dryad of the Ilysian Grove", "Enchantment Creature — Nymph Dryad", "", { mana_cost: "{2}{G}", cmc: 3, power: "2", toughness: "4", colors: ["G"] });
    scripts["Dryad of the Ilysian Grove"] = ["Name:Dryad of the Ilysian Grove", "ManaCost:2 G", "Types:Enchantment Creature Nymph Dryad", "PT:2/4",
      "S:Mode$ Continuous | Affected$ You | AdjustLandPlays$ 1 | Description$ You may play an additional land on each of your turns.",
      "S:Mode$ Continuous | Affected$ Land.YouCtrl | AddType$ AllBasicLandType | Description$ Lands you control are every basic land type in addition to their other types."].join("\n");
    const t = new Table(false);
    const me = mk(t, "Me", 0);
    mk(t, "Opp", 1);
    const forest = put(me, "Forest", 5001);
    expect(raw(me).landTypes(forest)).toEqual(["Forest"]);
    const dryad = put(me, "Dryad of the Ilysian Grove", 5002);
    expect(dryad.card.m.ignored).toEqual([]);
    expect(dryad.card.m.extraLands).toBe(1);
    expect([...raw(me).landTypes(forest)].sort()).toEqual(["Forest", "Island", "Mountain", "Plains", "Swamp"]);
  });

  it("counts fogs and counterspells as cast, on other players' turns too", () => {
    cards["Test Fog"] = card("Test Fog", "Instant", "Prevent all combat damage that would be dealt this turn.", { mana_cost: "{G}", cmc: 1 });
    scripts["Test Fog"] = "Name:Test Fog\nManaCost:G\nTypes:Instant\nA:SP$ Fog";
    const t = new Table(false);
    const me = mk(t, "Me", 0), opp = mk(t, "Opp", 1);
    const wurm = put(opp, "Craw Wurm", 5101);
    put(me, "Forest", 5102);
    me.life = 5;
    me.hand = [gc("Test Fog", 5103)];
    expect(me.tryFog(opp, [wurm], new Map())).toBe(true);
    for (let i = 0; i < 2; i++) put(me, "Island", 5110 + i);
    me.hand = [gc("Counterspell", 5120)];
    opp.commanderTurn["Glissa Sunslayer"] = 2;
    expect(t.counter(opp, gc("Glissa Sunslayer", 5121))).toBe(true);
    expect([...me.spellsCast].sort()).toEqual(["Counterspell", "Test Fog"]);
  });
  it("a blank for testing cards is discarded first and never returned instead of a real card", () => {
    const me = mk(new Table(false), "Me", 0);
    const blank = { uid: 6001, name: BLANK.name, m: BLANK };
    const wurm = gc("Craw Wurm", 6002);
    me.hand = [gc("Grizzly Bears", 6003), blank, wurm];
    expect(raw(me).worstInHand()).toBe(blank);
    me.hand = [];
    me.graveyard = [blank, wurm];
    raw(me).resolve([{ k: "regrow", types: ["Permanent"], dest: "hand" }], "Test");
    expect([me.hand, me.graveyard]).toEqual([[wurm], [blank]]);
    raw(me).resolve([{ k: "regrow", types: ["Permanent"], dest: "hand" }], "Test");
    expect(me.graveyard).toEqual([blank]);
  });
});
