// Credits for Silk Board's third-party assets: the vehicle models behind the six tokens, all
// under CC BY 4.0, which asks for the author, the source, the licence and a note of changes.
// Shown by the page's Credits dialog; keep it in step with public/games/silk-board/tokens/.

/** One credited work. */
export interface Credit {
  /** What it is in the game. */
  use: string;
  title: string;
  url: string;
  author: string;
  authorUrl: string;
  licence: string;
  licenceUrl: string;
  /** What was changed for the game. */
  changes: string;
}

const CC_BY = { licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' };
/** Done to every model: fewer triangles, smaller textures, resized and set on a brass base. */
const COMMON = 'Simplified, textures resized and compressed, scaled and set on a game-piece base';

export const CREDITS: Credit[] = [
  { use: 'Auto token', title: 'Auto-rickshaw', url: 'https://sketchfab.com/3d-models/auto-rickshaw-1ebe96bbbb3e4814ae3a3e36950f28dc', author: 'selvarajdhanush108', authorUrl: 'https://sketchfab.com/selvarajdhanush108', ...CC_BY, changes: COMMON },
  { use: 'Bike token', title: 'Yamaha RX100', url: 'https://sketchfab.com/3d-models/yamaha-rx100-7615fba3db6e4e1ebd0d11eac80a0050', author: 'Kamesh.Hamare', authorUrl: 'https://sketchfab.com/Kamesh.Hamare', ...CC_BY, changes: `Brand lettering removed. ${COMMON}` },
  { use: 'Convertible token', title: '1965 Ford Mustang Convertible', url: 'https://sketchfab.com/3d-models/1965-ford-mustang-convertible-05f2a294087541ab82f681136d134344', author: 'Kristian LaGrange', authorUrl: 'https://sketchfab.com/kristian123', ...CC_BY, changes: `Number plates blanked. ${COMMON}` },
  { use: 'MPV token', title: '2011 - 13 Toyota Kijang Innova 2.0 G [TGN40]', url: 'https://sketchfab.com/3d-models/2011-13-toyota-kijang-innova-20-g-tgn40-3069bcbb3ee843a0bd2aa148c7a43130', author: 'untitled.vvti', authorUrl: 'https://sketchfab.com/iwak.rebus', ...CC_BY, changes: `Emblems removed, stray parts deleted. ${COMMON}` },
  { use: 'Sedan token', title: 'BMW 7-series (F01)', url: 'https://sketchfab.com/3d-models/bmw-7-series-f01-0806c39847ae42e5996917f50527dda0', author: 'Black Snow', authorUrl: 'https://sketchfab.com/BlackSnow02', ...CC_BY, changes: `Badges and cabin trim removed. ${COMMON}` },
  { use: 'Bus token', title: 'Generic Town Bus', url: 'https://sketchfab.com/3d-models/generic-town-bus-14fe03d792914d51b6c6250b393c44fd', author: 'own.guest', authorUrl: 'https://sketchfab.com/own.guest', ...CC_BY, changes: `Repainted blue and white, new destination sign. ${COMMON}` },
];
