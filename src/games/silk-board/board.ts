// Silk Board's board: the 40 spaces in play order, their prices and rents, the two card decks,
// and the money constants. Everything here is data; rules.ts gives it meaning.
//
// Money is in lakhs of rupees (₹1 lakh = ₹100,000), so ₹2 Cr is 200. Locality groups run from
// the cheapest (Kengeri, Hoskote) to the dearest (Koramangala, Indiranagar), ordered by rough
// residential prices per square foot.

/** A colour group of localities, cheapest first. `build` is the cost of one flat on any of them. */
export interface Group { id: number; name: string; colour: string; build: number }

export const GROUPS: Group[] = [
  { id: 0, name: 'Outskirts', colour: '#8a5a3c', build: 50 },
  { id: 1, name: 'Hosur Road', colour: '#7cc7e8', build: 50 },
  { id: 2, name: 'North', colour: '#d0569b', build: 100 },
  { id: 3, name: 'East IT', colour: '#f08c2e', build: 100 },
  { id: 4, name: 'South', colour: '#e0413a', build: 150 },
  { id: 5, name: 'Outer Ring Road', colour: '#f2c230', build: 150 },
  { id: 6, name: 'Old Bengaluru', colour: '#3aa35c', build: 200 },
  { id: 7, name: 'The heart', colour: '#2f5fb8', build: 200 },
];

/**
 * What a space is. `locality` has a group and a rent table; `metro` and `utility` are bought too;
 * the rest are fixed actions.
 */
export type SpaceKind = 'start' | 'locality' | 'metro' | 'utility' | 'tax' | 'card' | 'jail' | 'park' | 'go-to-jail';

export interface Space {
  slug: string;
  name: string;
  kind: SpaceKind;
  /** Purchase price (lakhs) for spaces that can be owned. */
  price?: number;
  group?: number;
  /**
   * Rent (lakhs) for a locality: index 0 with no flats (doubled when its owner has the whole
   * group, none mortgaged), 1–4 with that many flats, 5 with an apartment tower.
   */
  rent?: number[];
  /** Amount (lakhs) a tax space charges, or the most it charges when it also has a `taxRate`. */
  tax?: number;
  /**
   * Share of the lander's total worth a tax space charges instead, when that is less than `tax`
   * (the classic income tax: $200 or 10%, whichever is less).
   */
  taxRate?: number;
  /** Which deck a card space draws from. */
  deck?: Deck;
  /** A metro line's colour, for the board. */
  line?: string;
}

/** Kismat (fate) cards are mostly journeys; Lottery cards are mostly money. */
export type Deck = 'kismat' | 'lottery';

/**
 * A locality's rent table from its price: a tower rents for about 4.8 times the price, and each
 * step up is a fixed share of that. Cheap localities earn proportionally less with no flats, so
 * building is what makes them worth having.
 */
function rents(price: number, group: number): number[] {
  const tower = price * 4.8;
  const base = price * (0.04 + 0.075 * group / 7);
  return [base, tower * 0.11, tower * 0.33, tower * 0.75, tower * 0.88, tower].map((r) => Math.max(2, Math.round(r / 2) * 2));
}

const loc = (slug: string, name: string, group: number, price: number): Space =>
  ({ slug, name, kind: 'locality', group, price, rent: rents(price, group) });
const metro = (slug: string, name: string, line: string): Space => ({ slug, name, kind: 'metro', price: 200, line });

/** The board, clockwise from Majestic. Index = position. */
export const SPACES: Space[] = [
  { slug: 'majestic', name: 'Majestic', kind: 'start' },
  loc('kengeri', 'Kengeri', 0, 60),
  { slug: 'card-lottery', name: 'Lottery', kind: 'card', deck: 'lottery' },
  loc('hoskote', 'Hoskote', 0, 70),
  { slug: 'property-tax', name: 'BBMP property tax', kind: 'tax', tax: 200, taxRate: 0.1 },
  metro('metro-purple', 'Purple Line', '#8e44ad'),
  loc('electronic-city', 'Electronic City', 1, 100),
  { slug: 'card-kismat', name: 'Kismat', kind: 'card', deck: 'kismat' },
  loc('begur', 'Begur', 1, 100),
  loc('bommanahalli', 'Bommanahalli', 1, 120),
  { slug: 'silk-board', name: 'Silk Board', kind: 'jail' },
  loc('yelahanka', 'Yelahanka', 2, 140),
  { slug: 'bescom', name: 'BESCOM', kind: 'utility', price: 150 },
  loc('devanahalli', 'Devanahalli', 2, 140),
  loc('kr-puram', 'KR Puram', 2, 160),
  metro('metro-green', 'Green Line', '#27ae60'),
  loc('whitefield', 'Whitefield', 3, 180),
  { slug: 'card-lottery', name: 'Lottery', kind: 'card', deck: 'lottery' },
  loc('marathahalli', 'Marathahalli', 3, 180),
  loc('bannerghatta-road', 'Bannerghatta Road', 3, 200),
  { slug: 'cubbon-park', name: 'Cubbon Park', kind: 'park' },
  loc('jp-nagar', 'JP Nagar', 4, 220),
  { slug: 'card-kismat', name: 'Kismat', kind: 'card', deck: 'kismat' },
  loc('banashankari', 'Banashankari', 4, 220),
  loc('rajajinagar', 'Rajajinagar', 4, 240),
  metro('metro-yellow', 'Yellow Line', '#e6b800'),
  loc('hsr-layout', 'HSR Layout', 5, 260),
  loc('bellandur', 'Bellandur', 5, 260),
  { slug: 'bwssb', name: 'BWSSB', kind: 'utility', price: 150 },
  loc('sarjapur-road', 'Sarjapur Road', 5, 280),
  { slug: 'go-to-silk-board', name: 'Stuck in traffic', kind: 'go-to-jail' },
  loc('malleshwaram', 'Malleshwaram', 6, 300),
  loc('basavanagudi', 'Basavanagudi', 6, 300),
  { slug: 'card-lottery', name: 'Lottery', kind: 'card', deck: 'lottery' },
  loc('jayanagar', 'Jayanagar', 6, 320),
  metro('metro-pink', 'Pink Line', '#e84393'),
  { slug: 'card-kismat', name: 'Kismat', kind: 'card', deck: 'kismat' },
  loc('koramangala', 'Koramangala', 7, 350),
  { slug: 'pothole-cess', name: 'Pothole cess', kind: 'tax', tax: 100, taxRate: 0.05 },
  loc('indiranagar', 'Indiranagar', 7, 400),
];

// ---- Lookup tables, by board index, for the rules engine's hot paths ----

export const N_SPACES = SPACES.length;
/** Kind codes, so hot paths compare small integers. */
export const K = { start: 0, locality: 1, metro: 2, utility: 3, tax: 4, card: 5, jail: 6, park: 7, goToJail: 8 } as const;
const KIND_CODE: Record<SpaceKind, number> = { start: 0, locality: 1, metro: 2, utility: 3, tax: 4, card: 5, jail: 6, park: 7, 'go-to-jail': 8 };
export const KIND = Uint8Array.from(SPACES, (sp) => KIND_CODE[sp.kind]);
/** Price in lakhs; 0 for spaces that cannot be owned. */
export const PRICE = Uint16Array.from(SPACES, (sp) => sp.price ?? 0);
/** Group id, or -1. */
export const GROUP = Int8Array.from(SPACES, (sp) => sp.group ?? -1);
/** Rent table, six entries per space (see Space.rent); zeros where there is none. */
export const RENT = (() => {
  const t = new Uint16Array(N_SPACES * 6);
  SPACES.forEach((sp, i) => sp.rent?.forEach((r, k) => { t[i * 6 + k] = r; }));
  return t;
})();
/** Tax charged on a tax space (its most, when it has a rate), else 0. */
export const TAX = Uint16Array.from(SPACES, (sp) => sp.tax ?? 0);
/** Share of total worth a tax space charges when that is less than `TAX`; 0 for a flat tax. */
export const TAX_RATE = Float32Array.from(SPACES, (sp) => sp.taxRate ?? 0);
/** 0 for the Kismat deck, 1 for Lottery, -1 for other spaces. */
export const DECK = Int8Array.from(SPACES, (sp) => (sp.deck === 'kismat' ? 0 : sp.deck === 'lottery' ? 1 : -1));
/** The board indices of each group's localities. */
export const GROUP_SPACES = GROUPS.map((g) => Uint8Array.from(SPACES.flatMap((sp, i) => (sp.group === g.id ? [i] : []))));
export const METROS = Uint8Array.from(SPACES.flatMap((sp, i) => (sp.kind === 'metro' ? [i] : [])));
export const UTILITIES = Uint8Array.from(SPACES.flatMap((sp, i) => (sp.kind === 'utility' ? [i] : [])));
/** Cost of one flat, by board index (0 where nothing can be built). */
export const BUILD = Uint16Array.from(SPACES, (sp) => (sp.group === undefined ? 0 : GROUPS[sp.group].build));

export const START = 0;
export const JAIL = SPACES.findIndex((s) => s.kind === 'jail');
/** Salary (lakhs) for passing or landing on Majestic. */
export const SALARY = 200;
/** Cash (lakhs) each player starts with. */
export const STARTING_CASH = 1500;
/** Fine (lakhs) to leave Silk Board early. */
export const JAIL_FINE = 50;
/** Turns stuck at Silk Board before the fine is due anyway. */
export const JAIL_TURNS = 3;
/** Metro rent (lakhs) by how many lines the owner holds (index 1–4). */
export const METRO_RENT = [0, 25, 50, 100, 200];
/** Utility rent: the dice total times this, by how many utilities the owner holds (index 1–2). */
export const UTILITY_FACTOR = [0, 4, 10];
/** The fixed Cubbon Park bonus (lakhs) when that rule is chosen. */
export const PARK_BONUS = 100;
/** Unmortgaging costs the mortgage plus this share of it. */
export const MORTGAGE_INTEREST = 0.1;
/** Flats a group may hold per locality before a tower; a tower counts as 5. */
export const TOWER = 5;
/** The classic bank's stock of flats and towers; building stops when they run out. Setup can change it. */
export const BANK_FLATS = 32;
export const BANK_TOWERS = 12;
/** The most flats and towers the board can ever hold (four flats, or one tower, on every locality). */
export const MAX_FLATS = 4 * SPACES.filter((s) => s.kind === 'locality').length;
export const MAX_TOWERS = SPACES.filter((s) => s.kind === 'locality').length;

/** What a card does when drawn. Amounts are lakhs; `to` is a board index. */
export type CardEffect =
  | { kind: 'collect'; amount: number }
  | { kind: 'pay'; amount: number }
  | { kind: 'collect-each'; amount: number }
  | { kind: 'pay-each'; amount: number }
  | { kind: 'move-to'; to: number }
  | { kind: 'move-by'; steps: number }
  | { kind: 'nearest-metro' }
  | { kind: 'nearest-utility' }
  | { kind: 'jail' }
  | { kind: 'pass' }
  | { kind: 'repairs'; perFlat: number; perTower: number };

export interface Card { text: string; effect: CardEffect }

const at = (slug: string) => SPACES.findIndex((s) => s.slug === slug);

/** Kismat: fate takes you around town; mostly moves. */
export const KISMAT_CARDS: Card[] = [
  { text: 'The auto driver says the meter is "broken". Pay ₹50 L extra.', effect: { kind: 'pay', amount: 50 } },
  { text: 'Your auto takes the long way round: go to Majestic and collect your salary.', effect: { kind: 'move-to', to: START } },
  { text: 'Shortcut through the Purple Line. Go there.', effect: { kind: 'move-to', to: at('metro-purple') } },
  { text: 'Off to the nearest metro station. If it is owned, pay double fare.', effect: { kind: 'nearest-metro' } },
  { text: 'Off to the nearest metro station. If it is owned, pay double fare.', effect: { kind: 'nearest-metro' } },
  { text: 'Head to whichever utility is nearer. If it is owned, pay ten times the dice.', effect: { kind: 'nearest-utility' } },
  { text: 'Weekend in Indiranagar. Go there.', effect: { kind: 'move-to', to: at('indiranagar') } },
  { text: 'Coffee at Malleshwaram. Go there.', effect: { kind: 'move-to', to: at('malleshwaram') } },
  { text: 'House-hunting in Whitefield. Go there.', effect: { kind: 'move-to', to: at('whitefield') } },
  { text: 'The auto driver refuses to go further. Back three spaces.', effect: { kind: 'move-by', steps: -3 } },
  { text: 'You took the wrong flyover: you are stuck at Silk Board.', effect: { kind: 'jail' } },
  { text: 'Green corridor pass: leave Silk Board free. Keep this card.', effect: { kind: 'pass' } },
  { text: 'Fare dispute settled in your favour. Collect ₹50 L.', effect: { kind: 'collect', amount: 50 } },
  { text: 'Every flat needs new wiring: pay ₹25 L per flat and ₹100 L per tower.', effect: { kind: 'repairs', perFlat: 25, perTower: 100 } },
  { text: 'You split the ride with everyone: pay each player ₹50 L.', effect: { kind: 'pay-each', amount: 50 } },
  { text: 'Your startup got acquired. Collect ₹150 L.', effect: { kind: 'collect', amount: 150 } },
];

/** Lottery: wins and bills; mostly money. */
export const LOTTERY_CARDS: Card[] = [
  { text: 'Jackpot! Collect ₹200 L.', effect: { kind: 'collect', amount: 200 } },
  { text: 'Water tanker bill this month. Pay ₹50 L.', effect: { kind: 'pay', amount: 50 } },
  { text: 'Filter coffee with your landlord: deposit returned. Collect ₹100 L.', effect: { kind: 'collect', amount: 100 } },
  { text: 'Rain floods Bellandur. Pay ₹100 L for repairs.', effect: { kind: 'pay', amount: 100 } },
  { text: 'Housewarming party: collect ₹10 L from every player.', effect: { kind: 'collect-each', amount: 10 } },
  { text: 'Society maintenance due: pay ₹25 L per flat and ₹100 L per tower.', effect: { kind: 'repairs', perFlat: 25, perTower: 100 } },
  { text: 'Your ticket matches four numbers. Collect ₹20 L.', effect: { kind: 'collect', amount: 20 } },
  { text: 'You won the society cricket match. Collect ₹100 L.', effect: { kind: 'collect', amount: 100 } },
  { text: 'Kid\'s school fees. Pay ₹50 L.', effect: { kind: 'pay', amount: 50 } },
  { text: 'Doctor\'s visit. Pay ₹50 L.', effect: { kind: 'pay', amount: 50 } },
  { text: 'Interest on your fixed deposit. Collect ₹25 L.', effect: { kind: 'collect', amount: 25 } },
  { text: 'Someone forwarded a scam; you fell for it. Go straight to Silk Board.', effect: { kind: 'jail' } },
  { text: 'Green corridor pass: leave Silk Board free. Keep this card.', effect: { kind: 'pass' } },
  { text: 'Back to Majestic for a family function. Collect your salary.', effect: { kind: 'move-to', to: START } },
  { text: 'Second prize in the weekly draw. Collect ₹50 L.', effect: { kind: 'collect', amount: 50 } },
  { text: 'Festival donations: pay each player ₹20 L.', effect: { kind: 'pay-each', amount: 20 } },
];

/** ₹ in lakhs or crores for display: 60 → "₹60 L", 250 → "₹2.5 Cr". */
export function money(lakhs: number): string {
  const sign = lakhs < 0 ? '−' : '';
  const n = Math.abs(lakhs);
  if (n >= 100) return `${sign}₹${Number((n / 100).toFixed(2))} Cr`;
  return `${sign}₹${n} L`;
}
