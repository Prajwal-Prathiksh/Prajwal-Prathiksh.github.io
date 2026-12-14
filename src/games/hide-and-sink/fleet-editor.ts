// The setup screen's fleet editor: drag a ship, or select one and tap a square, to move it; Rotate
// (or R) turns the selected ship, Shuffle lays the whole fleet at random; with a keyboard, Tab
// selects a ship and the arrows move it. It draws the home sea's ship artwork and keeps each ship's
// transparent handle (the pointer and keyboard control) over the same squares. It owns the home
// fleet's positions; play.ts reads them when a game starts and sets them to show a player's fleet.

import { SIZE, fits, randomFleet, squaresOf, type Fleet, type Placement } from './rules';

/** The editor's controls for play.ts. */
export interface FleetEditor {
  /** A copy of the fleet as it lies now. */
  fleet(): Fleet;
  /** Moves every ship to `fleet` and redraws. */
  set(fleet: Fleet): void;
  /** While locked (a player has said they are ready), ships cannot be moved. */
  lock(locked: boolean): void;
}

const touchHint = 'Drag a ship or select one and tap a square.';
const keyHint = 'Tab selects a ship. Use arrows to move and R to rotate.';

/**
 * Wires the editor to the page: the home sea inside `root`, its handles, the `#help` line and the
 * Rotate and Shuffle buttons. Ships move only while `root` has the `setup` class and the editor is
 * unlocked.
 */
export function fleetEditor(root: HTMLElement): FleetEditor {
  const board = root.querySelector<HTMLElement>('.home .sea')!;
  const tiles = [...board.querySelectorAll<HTMLElement>('.tile')];
  const help = root.querySelector<HTMLElement>('#help')!;
  const handles = [...board.querySelectorAll<HTMLButtonElement>('.handle')];
  const arts = [...board.querySelectorAll<SVGGElement>('.boats [data-ship]')];
  const ships = handles.map((handle, i) => {
    const [x, y, length, vertical] = handle.dataset.placement!.split(',').map(Number);
    return { art: arts[i], handle, x: x - 1, y: y - 1, length, vertical: Boolean(vertical) };
  });
  type Ship = (typeof ships)[number];
  let active = ships[0];
  let locked = false;
  let drag: { ship: Ship; dx: number; dy: number; moved: boolean } | undefined;
  const editable = () => root.classList.contains('setup') && !locked;
  const others = (ship: Ship) => ships.filter((s) => s !== ship);

  function draw() {
    for (const ship of ships) {
      const { art, handle, x, y, vertical, length } = ship;
      art.setAttribute('transform', `translate(${x * 50 + 25} ${y * 50 + 25}) rotate(${vertical ? 90 : 0}) translate(-20 0)`);
      Object.assign(handle.style, {
        left: (x * 100) / SIZE + '%',
        top: (y * 100) / SIZE + '%',
        width: ((vertical ? 1 : length) * 100) / SIZE + '%',
        height: ((vertical ? length : 1) * 100) / SIZE + '%',
      });
      handle.setAttribute('aria-label',
        `Ship ${ships.indexOf(ship) + 1}, ${length} squares, ${tiles[y * SIZE + x].dataset.coord}, ${vertical ? 'vertical' : 'horizontal'}`);
      handle.classList.toggle('active', ship === active && !locked);
      handle.disabled = locked;
    }
  }

  const hint = () => {
    help.textContent = active.handle.matches(':focus-visible') ? keyHint : touchHint;
  };

  function move(x: number, y: number, vertical = active.vertical) {
    if (!editable()) return;
    const pos = { x, y, vertical, length: active.length };
    if (!fits(pos, others(active))) {
      help.textContent = 'Choose an open space that fits the ship.';
      return;
    }
    Object.assign(active, pos);
    hint();
    draw();
  }

  /** Tries each pivot along the ship, so an edge never prevents an inward rotation. */
  function rotate() {
    if (!editable()) return;
    const { x, y, length, vertical } = active;
    for (let pivot = 0; pivot < length; pivot++) {
      const offset = vertical ? -pivot : pivot;
      const pos = { x: x + offset, y: y - offset, length, vertical: !vertical };
      if (fits(pos, others(active))) return move(pos.x, pos.y, pos.vertical);
    }
    help.textContent = 'Move this ship to make room to rotate.';
  }

  function point(event: PointerEvent) {
    const rect = board.getBoundingClientRect();
    return {
      x: Math.floor(((event.clientX - rect.left) * SIZE) / rect.width),
      y: Math.floor(((event.clientY - rect.top) * SIZE) / rect.height),
    };
  }

  for (const ship of ships) {
    ship.handle.onfocus = () => {
      if (locked) return;
      active = ship;
      hint();
      draw();
    };
    ship.handle.onkeydown = (event) => {
      const arrows: Record<string, number[]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      const delta = arrows[event.key];
      if (delta) move(active.x + delta[0], active.y + delta[1]);
      else if (event.key.toLowerCase() === 'r') rotate();
      else return;
      event.preventDefault();
    };
  }
  board.onpointerdown = (event) => {
    if (!editable() || !event.isPrimary || event.button !== 0) return;
    const { x, y } = point(event);
    const ship = ships.find((item) => item.handle === event.target);
    if (ship) {
      active = ship;
      help.textContent = touchHint;
      draw();
    }
    drag = { ship: active, dx: ship ? x - ship.x : 0, dy: ship ? y - ship.y : 0, moved: false };
    board.setPointerCapture(event.pointerId);
  };
  board.onpointermove = (event) => {
    if (!drag || !board.hasPointerCapture(event.pointerId)) return;
    const { x, y } = point(event);
    if (x - drag.dx === active.x && y - drag.dy === active.y) return;
    drag.moved = true;
    move(x - drag.dx, y - drag.dy);
  };
  board.onpointerup = (event) => {
    if (!drag || !board.hasPointerCapture(event.pointerId)) return;
    const { x, y } = point(event);
    if (!drag.moved && !squaresOf(drag.ship).includes(y * SIZE + x)) move(x, y);
    drag = undefined;
  };
  board.onlostpointercapture = () => {
    drag = undefined;
  };
  root.querySelector<HTMLButtonElement>('#rotate')!.onclick = rotate;
  root.querySelector<HTMLButtonElement>('#shuffle')!.onclick = () => {
    if (!editable()) return;
    set(randomFleet());
    help.textContent = touchHint;
  };

  function set(fleet: Fleet) {
    fleet.forEach((p: Placement, i) => Object.assign(ships[i], { x: p.x, y: p.y, vertical: p.vertical }));
    draw();
  }

  help.textContent = touchHint;
  draw();
  return {
    fleet: () => ships.map(({ x, y, length, vertical }) => ({ x, y, length, vertical })),
    set,
    lock(value) {
      locked = value;
      draw();
    },
  };
}
