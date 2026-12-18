// Hexapur's value network: every player's chance of winning from a position. The Hard computer
// judges with it (decide.ts), the page shows its win chances (outlook.ts), and tools/train.ts
// trains it by self-play. The network itself is the shared sparse one (src/shared/sparse-net.ts).
//
// It runs once per player on that player's view (features.ts) and its output is added to the
// evaluator's logit for them (`baseLogit`): the network learns a correction to the evaluator
// rather than a judge from scratch. With its output layer at zero it judges exactly like the
// evaluator, and training (which penalises large corrections) keeps it close to the evaluator in
// positions it has seen little of. A softmax over the players' logits gives the chances, so they
// always sum to 1.

import { IncrementalForward, unpackNet as unpackAny, type NetModel } from '../../shared/sparse-net';
import { INPUTS, MAX_ACTIVE, baseLogit, encodeView, prepare } from './features';
import type { State } from './rules';

export type { NetModel };

/** Where the shipped network lives, relative to the repository root; training writes there by default. */
export const NET_FILE = 'src/games/hexapur/data/net.json';

/** A network from parsed file contents, or null when it is not a network for the current inputs (`INPUTS`). */
export const unpackNet = (f: unknown) => unpackAny(f, INPUTS);

const index = new Uint16Array(MAX_ACTIVE);
const value = new Float32Array(MAX_ACTIVE);
// One reference per viewer: a search judges many positions that differ from the last one by a few
// pieces and cards, so each view mostly reuses the previous view's first layer.
const net = new IncrementalForward(4, MAX_ACTIVE);

/** Every player's chance of winning from `s`, into `out` (seat order); 1 for the winner of a finished game. */
export function chances(m: NetModel, s: State, out: Float64Array): Float64Array {
  const n = s.names.length;
  if (s.phase === 'over') { for (let p = 0; p < n; p++) out[p] = p === s.winner ? 1 : 0; return out; }
  prepare(s);
  let max = -Infinity;
  for (let p = 0; p < n; p++) {
    out[p] = baseLogit[p] + net.run(m, p, index, value, encodeView(s, p, index, value));
    if (out[p] > max) max = out[p];
  }
  let total = 0;
  for (let p = 0; p < n; p++) { out[p] = Math.exp(out[p] - max); total += out[p]; }
  for (let p = 0; p < n; p++) out[p] /= total;
  return out;
}
