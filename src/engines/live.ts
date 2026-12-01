// The live figures of the companion pages. epiphany's `live` primitive writes an
// <ep-live name="..." props="{...}"> element for each, and its runtime (the package's web/live.js)
// mounts the widget registered under that name once the figure nears the screen, then hides the
// still picture Typst drew for the PDF. This module registers every companion's widgets, each a
// loader of a module that exports `mount(stage, props)`, so a page downloads only the code of the
// figures it shows.

import { register } from 'epiphany-web/live.js';

export { lightLines } from 'epiphany-web/live.js';

// Figure names are shared by every companion page, so each widget's name is unique across them.
register('bitboard', () => import('./four-in-a-row/live/bitboard'));
register('solver', () => import('./four-in-a-row/live/solver'));
register('cowries', () => import('./chowka-bhara/live/cowries'));
register('planner', () => import('./chowka-bhara/live/planner'));
register('judge', () => import('./chowka-bhara/live/judge'));
register('tdreturn', () => import('./chowka-bhara/live/tdreturn'));
register('noise', () => import('./chowka-bhara/live/noise'));
register('values', () => import('./tic-tac-toe/live/values'));
register('matches', () => import('./tic-tac-toe/live/matches'));
register('backup', () => import('./tic-tac-toe/live/backup'));
register('sweeps', () => import('./chopsticks/live/sweeps'));
register('explorer', () => import('./chopsticks/live/explorer'));
register('landing', () => import('./silk-board/live/landing'));
register('auction', () => import('./silk-board/live/auction'));
register('trade', () => import('./silk-board/live/trade'));
register('silkjudge', () => import('./silk-board/live/judge'));
register('reliability', () => import('./silk-board/live/reliability'));
