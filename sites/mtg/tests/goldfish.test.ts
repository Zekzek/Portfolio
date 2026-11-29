import { describe, expect, it } from "vitest";
import { ANY, parseCost, pay, potential, type ManaAbility, type Source } from "../src/lib/goldfish/mana.ts";
import { model } from "../src/lib/goldfish/tagger.ts";
import { forgeModel } from "../src/lib/goldfish/forge.ts";
import { DEFAULT_POLICY, Game, idle, Player, Table, playTable, type OpponentSpec } from "../src/lib/goldfish/engine.ts";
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
});
