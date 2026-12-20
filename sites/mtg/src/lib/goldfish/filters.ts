// Which parts of a Forge script's filters ("Creature.YouDontCtrl+withFlying") and counted amounts
// ("Count$Valid Creature.YouCtrl") the rules in engine.ts read. A filter term the rules don't read matches nothing
// and an amount they don't read counts as 0, so forge.ts lists any card that uses one as not fully simulated.
// When you teach engine.ts (validOne, svarValue) a new one, add it here too; tests check the two agree.

/** Card types: everything else that looks like a type in a filter is a subtype. */
export const CARD_TYPES = new Set(["Creature", "Land", "Artifact", "Enchantment", "Instant", "Sorcery", "Planeswalker", "Battle", "Kindred", "Tribal"]);

export const READ_TERMS = [
  "Self", "Other", "StrictlyOther", "YouCtrl", "OppCtrl", "YouDontCtrl", "YouOwn", "OppOwn", "YouDontOwn", "nonToken", "!token", "token",
  "attacking", "attacking Opponent", "attacking Valid Planeswalker", "blocking", "attackedThisTurn", "inZoneBattlefield", "tapped", "untapped",
  "Basic", "hasABasicLandType", "IsCommander", "IsGoaded", "EquippedBy", "EnchantedBy", "AttachedBy", "ChosenType", "ChosenColor", "AnyChosenColor",
  "wasCast", "wasCastFromYourHandByYou", "wasCastFromYourGraveyardByYou", "wasCastFromGraveyard", "ThisTurnEnteredFrom_Graveyard",
  "sharesCreatureTypeWith", "sharesCreatureTypeWith TriggeredCard",
];
const READ = new Set(READ_TERMS);
const PLAYER_TERMS = new Set(["You", "Opponent", "Opp", "Other", "IsTriggered", "Active", "EnchantedBy"]);

/** Does the rules' filter reader know this term (what comes after the "." or "+")? */
export function readsTerm(term: string): boolean {
  return READ.has(term)
    || /^(cmc|power|toughness)(LE|GE|EQ|LT|GT)\d+$/.test(term)
    || /^(with|without)[A-Z]/.test(term) // a keyword
    || /^named./.test(term)
    || /^ChosenMode\w+$/.test(term)
    || /^non\w+$/.test(term)
    || /^[A-Z][a-z]+$/.test(term); // a type, subtype or colour
}

/** The terms in a filter the rules don't read. `counted`: numbers can be SVars ("powerLTY"), as in a static's Affected. */
export function unreadTerms(expr: string | undefined, counted = false): string[] {
  const out: string[] = [];
  for (const alt of (expr ?? "").split(",")) {
    const [base, ...terms] = alt.trim().split(/[.+]/).filter(Boolean);
    const player = base === "You" || base === "Opponent" || base === "Player";
    for (const t of terms) {
      if (player ? PLAYER_TERMS.has(t) : readsTerm(t) || (counted && /^(cmc|power|toughness)(LE|GE|EQ|LT|GT)[A-Za-z]\w*$/.test(t))) continue;
      out.push(t);
    }
  }
  return out;
}

/** Keywords on a card that the simulator plays, or that change nothing in a game. Any other is listed as not
 *  simulated (forge.ts), without stopping the card from being rated. */
export const PLAYED_KEYWORDS = new Set([
  "Deathtouch", "Double Strike", "First Strike", "Flying", "Haste", "Hexproof", "Indestructible", "Lifelink", "Menace", "Reach", "Shroud", "Trample",
  "Vigilance", "Melee", "Poisonous", "Defender", "Changeling", "Cascade", "Affinity", "Buyback", "Equip", "Enchant", "Chapter", "Class", "Ascend",
  "ETBReplacement", "Choose a Background", "Partner", "Companion", "Delve",
  "Battle cry", "Exalted", "Prowess", "Flanking", "Bushido", "Provoke", "Fear", "Ward", "Flash",
  "Offspring", "Kicker", "Strive", "Overload", "Evoke", "Warp", "Flashback", "Unearth", "Disturb", "Rebound", "Convoke", "Improvise",
  "Cycling", "Ninjutsu", "Reconfigure", "Dredge", "Retrace", "Recover",
]);
export const playsKeyword = (line: string) => PLAYED_KEYWORDS.has(line.split(":")[0]!.trim())
  || /^(A deck can have|etbCounter:P1P0:X$|Protection(:| from )|Prevent all combat damage that would be dealt to and dealt by)/.test(line);

/** What a trigger can be limited or conditioned by that the rules check. */
const TRIGGER_CHECKS = new Set(["IsPresent", "PresentCompare", "ActivationLimit", "FirstTime", "Number", "ActivatorThisTurnCast", "Metalcraft", "CheckSVar", "SVarCompare"]);
/** A trigger's conditions and limits the rules don't check, so it would happen when it shouldn't. */
export function uncheckedConditions(p: Record<string, string>, svars: Record<string, string>): string[] {
  const out = Object.keys(p).filter((k) => !TRIGGER_CHECKS.has(k)
    && /^(Check|Condition|Threshold|Hellbent|Delirium|Revolt|Raid|LifeTotal|GameActivationLimit|ResolvedLimit|ActivatorThisTurn|NoResolvingCheck$|PlayerTurn|OpponentTurn)/.test(k) && k !== "NoResolvingCheck");
  // "The first or second time this ability has resolved" and IsPrepared have their own handling (compileTrigger).
  if (p.CheckSVar && !/ResolvedThisTurn|IsPrepared/.test(svars[p.CheckSVar] ?? p.CheckSVar) && !readsAmount(svars[p.CheckSVar] ?? p.CheckSVar)) out.push(p.CheckSVar);
  return out;
}

/** Can the rules work out this amount ("Count$Valid Creature.YouCtrl/Plus.1")? */
export function readsAmount(expr: string | undefined): boolean {
  if (expr == null) return false;
  const [e, ...mods] = expr.split("/");
  if (!mods.every((m) => /^((Minus|Plus|Times)\.\d+|Twice|HalfUp|HalfDown)$/.test(m))) return false;
  const counted = /^Count\$Valid(?:Graveyard|Hand)? (.+)$/.exec(e!);
  if (counted) return !unreadTerms(counted[1]).length;
  // What left the battlefield for a zone this turn (Vren: "Count$ThisTurnEntered_Exile_from_Battlefield_Creature.OppCtrl").
  const moved = /^Count\$ThisTurnEntered_(Exile|Graveyard|Hand)_from_Battlefield_(.+)$/.exec(e!);
  if (moved) return !unreadTerms(moved[2]).length;
  return /^(-?\d+|Count\$(CardPower|CardToughness|YourLifeTotal|CardsInYourHand|AttackersDeclared|CardCounters\.\w+)|Count\$(Blessing|Kicked)\.\d+\.\d+|Number\$-?\d+|PlayerCountOpponents\$(LowestLifeTotal|Amount)|PlayerCountPropertyYou\$OpponentsAttackedThisTurn)$/.test(e!);
}
