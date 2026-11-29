// Goldfish mana: parsing costs, describing mana sources, and choosing which sources pay a cost.
// Rules-light on purpose: each source is one ability ("tap for one of these colours", "pay {1}, add two").

export type Color = "W" | "U" | "B" | "R" | "G" | "C";
export const WUBRG: Color[] = ["W", "U", "B", "R", "G"];
export const ANY: Color[] = [...WUBRG];

/** A cost: generic mana, one entry per coloured pip (the colours that can pay it), and how many {X}. */
export interface Cost {
  generic: number;
  pips: Color[][];
  x: number;
}

export const ZERO: Cost = { generic: 0, pips: [], x: 0 };

/** "{X}{2}{G}{W/U}{2/B}{G/P}{C}" -> a Cost. Hybrid pips list both colours; {2/B} and Phyrexian pips pay the colour. */
export function parseCost(text: string | undefined): Cost {
  const cost: Cost = { generic: 0, pips: [], x: 0 };
  for (const m of (text ?? "").matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1].toUpperCase();
    if (/^\d+$/.test(sym)) cost.generic += Number(sym);
    else if (sym === "X") cost.x++;
    else if (sym === "S") cost.generic++;
    else {
      const colors = sym.split("/").filter((s): s is Color => (["W", "U", "B", "R", "G", "C"] as string[]).includes(s));
      if (colors.length) cost.pips.push(colors);
    }
  }
  return cost;
}

export const costValue = (c: Cost) => c.generic + c.pips.length;

export function costText(c: Cost): string {
  const pip = (p: Color[]) => (p.length === 5 ? "{any}" : `{${p.join("/")}}`);
  return (c.x ? "{X}".repeat(c.x) : "") + (c.generic ? `{${c.generic}}` : "") + c.pips.map(pip).join("") || "{0}";
}

/** One way a source makes mana: pay `cost` generic and `costPips` (from other sources), get one mana per slot. */
export interface ManaAbility {
  cost: number;
  costPips?: Color[][]; // a hybrid filter land's {B/G}
  out: Color[][];
  sac?: boolean; // the source is sacrificed (Treasure, Gold)
  creatureOnly?: Color[][]; // extra choices usable only for creature spells (Ancient Ziggurat, Unclaimed Territory)
  onlyCreature?: boolean; // all of its mana is creature-only
  alt?: ManaAbility; // a second way to use it (Twilight Mire: {C}, or {B/G} for two)
}

/** What's available to pay with: a permanent's ability, or mana already floating. */
export interface Source {
  id: string; // permanent id, or "pool:n"
  label: string;
  ability: ManaAbility;
  keep: number; // higher = rather not use it (Treasures, flexible lands)
  floating?: boolean;
}

export interface Payment {
  used: Source[];
  /** Mana left over from the tapped sources (one entry per mana, its possible colours). */
  leftover: Color[][];
}

const ALL: Color[] = ["W", "U", "B", "R", "G", "C"];
const UNUSED: ManaAbility = { cost: 0, out: [] };
const inputs = (a: ManaAbility) => a.cost + (a.costPips?.length ?? 0);
export const net = (a: ManaAbility): number => Math.max(a.out.length - inputs(a), a.alt ? net(a.alt) : -Infinity);
const modes = (a: ManaAbility): ManaAbility[] => (a.alt ? [a, ...modes(a.alt)] : [a]);

interface Slot { colors: Color[]; src: number; raw: boolean; restricted: boolean }

/** Can these sources, each used in the given mode, pay the cost? Activation costs of filters are paid by
 *  unrestricted mana from other sources that need no input themselves (so filters never feed each other). */
function check(abilities: ManaAbility[], cost: Cost, creature: boolean): { slots: Slot[]; taken: boolean[] } | null {
  const slots: Slot[] = [];
  abilities.forEach((a, src) => {
    const raw = inputs(a) === 0;
    for (const slot of a.out) {
      const more = creature && a.creatureOnly ? a.creatureOnly.flat() : [];
      slots.push({ colors: more.length ? [...new Set([...slot, ...more])] : slot, src, raw, restricted: !!a.onlyCreature });
    }
    if (!a.out.length && creature && a.creatureOnly) for (const c of a.creatureOnly) slots.push({ colors: c, src, raw, restricted: true });
  });
  // Demands: activation pips first (most restricted), then the spell's coloured pips.
  type Demand = { colors: Color[]; ok: (s: Slot) => boolean };
  const demands: Demand[] = [];
  abilities.forEach((a, src) => {
    const act = (s: Slot) => s.raw && !s.restricted && s.src !== src && !(s.colors.length && abilities[s.src].creatureOnly && !abilities[s.src].out.length);
    for (const p of a.costPips ?? []) demands.push({ colors: p, ok: act });
    for (let i = 0; i < a.cost; i++) demands.push({ colors: ALL, ok: act });
  });
  const spellOk = (s: Slot) => creature || !s.restricted;
  for (const p of [...cost.pips].sort((a, b) => a.length - b.length)) demands.push({ colors: p, ok: spellOk });
  const generic = cost.generic;
  if (slots.filter(spellOk).length < demands.length + generic) return null;
  const owner: number[] = Array(slots.length).fill(-1);
  const tryDemand = (d: number, seen: boolean[]): boolean => {
    for (let s = 0; s < slots.length; s++) {
      if (seen[s] || !demands[d].ok(slots[s]) || !slots[s].colors.some((c) => demands[d].colors.includes(c))) continue;
      seen[s] = true;
      if (owner[s] < 0 || tryDemand(owner[s], seen)) {
        owner[s] = d;
        return true;
      }
    }
    return false;
  };
  for (let d = 0; d < demands.length; d++) if (!tryDemand(d, Array(slots.length).fill(false))) return null;
  const free = slots.filter((s, i) => owner[i] < 0 && spellOk(s)).length;
  if (free < generic) return null;
  return { slots, taken: owner.map((o) => o >= 0) };
}

/** Try each source's modes (few sources have two) and return the first combination that works. */
function feasible(sources: Source[], cost: Cost, creature: boolean): { abilities: ManaAbility[]; slots: Slot[]; taken: boolean[] } | null {
  // A source that needs mana put in may also go unused (it can't be fed); treat that as a mode too.
  const options = sources.map((s) => (modes(s.ability).some((m) => inputs(m) > 0) ? [...modes(s.ability), UNUSED] : modes(s.ability)));
  const multi = options.map((o, i) => (o.length > 1 ? i : -1)).filter((i) => i >= 0).slice(0, 7);
  const pick = options.map((o) => o[0]);
  const search = (k: number): ReturnType<typeof feasible> => {
    if (k === multi.length) {
      const r = check(pick, cost, creature);
      return r ? { abilities: [...pick], ...r } : null;
    }
    for (const mode of options[multi[k]]) {
      pick[multi[k]] = mode;
      const r = search(k + 1);
      if (r) return r;
    }
    return null;
  };
  return search(0);
}

/** Choose sources to pay a cost, keeping the most valuable ones (high `keep`) untapped where possible.
 *  Floating mana is spent first. Returns null when the cost can't be paid. */
export function pay(sources: Source[], cost: Cost, creature = false): Payment | null {
  const flat = { ...cost, x: 0 };
  if (!feasible(sources, flat, creature)) return null;
  // The fewest of the least valuable sources that pay (floating mana first): more sources never pay less, so the
  // shortest such prefix is found by halves. Then drop what that prefix doesn't need, most valuable first.
  const cheap = [...sources].sort((a, b) => (a.floating ? -1e9 : a.keep) - (b.floating ? -1e9 : b.keep));
  let lo = 0, hi = cheap.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (feasible(cheap.slice(0, mid), flat, creature)) hi = mid;
    else lo = mid + 1;
  }
  let chosen = cheap.slice(0, lo);
  const order = [...chosen].sort((a, b) => (b.floating ? -1e9 : b.keep) - (a.floating ? -1e9 : a.keep));
  for (const s of order) {
    const without = chosen.filter((c) => c !== s);
    if (feasible(without, flat, creature)) chosen = without;
  }
  const f = feasible(chosen, flat, creature)!;
  // Unmatched slots pay generic (narrowest first); the rest floats.
  const free = f.slots.filter((s, i) => !f.taken[i] && (creature || !s.restricted)).map((s) => s.colors).sort((a, b) => a.length - b.length);
  const leftover = free.slice(cost.generic);
  return { used: chosen, leftover };
}

/** Largest X this cost can be paid with (-1 when not even X = 0). */
export function maxX(sources: Source[], cost: Cost, creature = false): number {
  if (!pay(sources, cost, creature)) return -1;
  let x = 0;
  while (x < 30 && pay(sources, { ...cost, generic: cost.generic + x + 1 }, creature)) x++;
  return x;
}

/** Total mana these sources could make at once (ignoring colours). */
export function potential(sources: Source[]): number {
  // The most generic mana a creature spell could be paid with (filters only count when something feeds them).
  // Plain sources (no input, one mode) just add up; otherwise search, by halves (paying more is never easier).
  const outs = sources.reduce((n, s) => n + Math.max(s.ability.out.length, s.ability.alt?.out.length ?? 0, s.ability.creatureOnly?.length ?? 0), 0);
  if (sources.every((s) => !inputs(s.ability) && !s.ability.alt && !s.ability.creatureOnly)) return Math.min(60, outs);
  let lo = 0, hi = Math.min(60, outs);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (feasible(sources, { generic: mid, pips: [], x: 0 }, true)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Colours these sources can make at all. */
export function colorsOf(sources: Source[]): Set<Color> {
  return new Set(sources.flatMap((s) => modes(s.ability).flatMap((a) => [...a.out.flat(), ...(a.creatureOnly?.flat() ?? [])])));
}
