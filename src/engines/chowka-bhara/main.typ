// How Chowka Bhara's computer plays: the cowrie throw and its odds, expected placing as the unit
// of every judgement, the turn planner with its chance nodes, why it stops at the end of the
// turn, the value network (what it sees, what it computes, how it learned by self-play and what
// that training needs), how strength is measured, the levels and personalities, deals, reading
// opponents and the outlook bar. The worked example (figures/example.json) comes from figures.ts
// and one seeded game between Hard computers; the live figures (`live`) run the same engine on
// the page.

#import "../arcade.typ": *

#let ex = json("figures/example.json")
#let me = ex.player
// Player colours by player number, as the live figures draw them.
#let seats = (palette.terra, rgb("#2f6db5"), palette.emerald, palette.marigold)
#let names = ("red", "blue", "green", "yellow")
#let chalk = rgb("#8f3a26")
#let chalk-line = rgb("#f4ece0")
#let good = palette.emerald
#let best-rule = palette.marigold

/// A number with exactly `d` digits after the point: 0.520, not 0.52.
#let fixed(x, d: 3) = {
  let r = calc.round(x, digits: d)
  let s = str(calc.abs(r))
  let parts = s.split(".")
  let frac = if parts.len() > 1 { parts.at(1) } else { "" }
  (if r < 0 { "−" } else { "" }) + parts.at(0) + if d > 0 { "." + frac + "0" * (d - frac.len()) } else { "" }
}
/// A share as a percentage with one decimal: 37.5%.
#let pct(x, d: 1) = fixed(100 * x, d: d) + "%"
/// A whole number with thousands separated by commas.
#let num(n) = {
  let digits = str(int(n)).clusters().rev()
  digits.chunks(3).map(c => c.rev().join()).rev().join(",")
}
/// A move in words: which of the mover's pawns (numbered 1 to 4, as on the boards), the value
/// spent, and the squares along red's path (0 is its home square, 24 the centre).
#let mv(m) = [pawn #(m.pawn + 1): #m.value, square #m.from → #m.to#if m.hits > 0 [, hits]]
/// A move as a short line in a list of moves: "pawn 2: 1, 7 → 8".
#let short(m) = "pawn " + str(m.pawn + 1) + ": " + str(m.value) + ", " + str(m.from) + " → " + str(m.to)
#let best = ex.options.at(0)
#let hit = ex.options.find(o => o.hits > 0)
#let quiet = ex.options.find(o => o.hits == 0 and o.next.kind == "choice")
#let victim = ex.pieces.find(p => p.player == hit.victims.at(0) and p.square == hit.toSquare)

// ---- Drawings ----

/// The example's board in chalk: every square numbered along red's path (0 its home
/// square, 24 the centre), safe squares crossed, pawns in their players' colours and numbered 1
/// to 4 within each colour (up to four share a square, one per quarter), the path itself when
/// `path` is set, `routes` as `(from, to, colour)` steps of red's path (drawn along the
/// squares between them) and `rings` as `(square, colour, tag)` with a small tag beside the ring.
#let chalkboard(pieces: ex.pieces, routes: (), rings: (), path: false, cell: 0.8cm) = {
  let n = ex.board.size
  let centre(sq) = ((sq.at(1) + 0.5) * cell, (sq.at(0) + 0.5) * cell)
  box(width: n * cell, height: n * cell, {
    place(rect(width: n * cell, height: n * cell, radius: 3pt, fill: chalk))
    for r in range(n) { for c in range(n) {
      place(dx: c * cell, dy: r * cell, rect(width: cell, height: cell, stroke: 0.5pt + chalk-line))
    } }
    for sq in ex.board.safe {
      let (x, y) = (sq.at(1) * cell, sq.at(0) * cell)
      place(line(start: (x + cell * 0.25, y + cell * 0.25), end: (x + cell * 0.75, y + cell * 0.75), stroke: 0.5pt + chalk-line.transparentize(55%)))
      place(line(start: (x + cell * 0.75, y + cell * 0.25), end: (x + cell * 0.25, y + cell * 0.75), stroke: 0.5pt + chalk-line.transparentize(55%)))
    }
    if path {
      let pts = ex.board.path.map(centre)
      for k in range(pts.len() - 1) {
        place(line(start: pts.at(k), end: pts.at(k + 1), stroke: (paint: chalk-line.transparentize(30%), thickness: 0.9pt,
          dash: if k < ex.board.lastOuter { "solid" } else { "dashed" })))
      }
    }
    for (k, sq) in ex.board.path.enumerate() {
      place(dx: sq.at(1) * cell + 0.05cm, dy: sq.at(0) * cell + 0.04cm, text(5.5pt, fill: chalk-line, weight: "bold", str(k)))
    }
    let seen = (:)
    for p in pieces.filter(p => p.square != none and p.index != ex.board.home) {
      let key = str(p.square.at(0)) + "," + str(p.square.at(1))
      let k = seen.at(key, default: 0)
      seen.insert(key, k + 1)
      let rad = cell * 0.16
      place(dx: p.square.at(1) * cell + cell * (0.3 + 0.42 * calc.rem(k, 2)) - rad,
        dy: p.square.at(0) * cell + cell * (0.42 + 0.36 * calc.quo(k, 2)) - rad,
        circle(radius: rad, fill: seats.at(p.player), stroke: (if p.player == me { 0.9pt } else { 0.4pt }) + white,
          align(center + horizon, text(5pt, weight: "bold", fill: if p.player == 3 { black } else { white }, str(p.pawn + 1)))))
    }
    for (from, to, colour) in routes {
      let pts = ex.board.path.slice(from, to + 1).map(centre)
      for k in range(pts.len() - 1) {
        place(line(start: pts.at(k), end: pts.at(k + 1), stroke: (paint: colour, thickness: 1.8pt, cap: "round")))
      }
      let b = pts.at(-1)
      place(dx: b.at(0) - cell * 0.42, dy: b.at(1) - cell * 0.42, circle(radius: cell * 0.42, stroke: 1.5pt + colour))
    }
    for (sq, colour, tag) in rings {
      let b = centre(sq)
      place(dx: b.at(0) - cell * 0.42, dy: b.at(1) - cell * 0.42, circle(radius: cell * 0.42, stroke: 1.4pt + colour))
      if tag != none {
        place(dx: b.at(0) + cell * 0.12, dy: b.at(1) - cell * 0.52, box(fill: colour, radius: 2pt, inset: (x: 2pt, y: 1.5pt),
          text(5.5pt, weight: "bold", fill: black, tag)))
      }
    }
  })
}

/// All sixteen ways four shells can land, grouped by the throw they make: a filled shell is mouth up.
#let shell-ways(size: 0.13cm) = {
  let shell(up) = box(width: size * 1.2, height: size * 1.5, ellipse(width: size, height: size * 1.4,
    fill: if up { palette.marigold } else { none }, stroke: 0.6pt + luma(90)))
  let groups = ((1, 1), (2, 2), (3, 3), (4, 4), (0, 8))
  let rows = ()
  for (ups, value) in groups {
    let patterns = range(16).filter(m => range(4).filter(b => calc.rem(calc.quo(m, calc.pow(2, b)), 2) == 1).len() == ups)
    rows.push(box(width: 0.75cm, align(right, text(8pt, weight: "bold", str(value)))))
    rows.push(box(width: 0.1cm))
    rows.push(patterns.map(m => box(inset: (right: 3pt), range(4).map(b => shell(calc.rem(calc.quo(m, calc.pow(2, b)), 2) == 1)).join())).join())
    rows.push(box(width: 1.1cm, align(right, text(7pt, fill: luma(80), str(patterns.len()) + " / 16"))))
  }
  box(grid(columns: 4, row-gutter: 0.25cm, align: horizon, ..rows))
}

/// Bars for the chance of each throw; chowka and bhara, which throw again, in yellow.
#let odds-chart(odds, w: 6.4cm, h: 2.6cm, bonus: (4, 8)) = box(width: w, height: h + 0.8cm, {
  let n = odds.len()
  let bw = w / n
  for (k, (value, p)) in odds.enumerate() {
    let bh = h * p / 0.4
    place(dx: k * bw + bw * 0.18, dy: h - bh, rect(width: bw * 0.64, height: bh, radius: (top: 3pt),
      fill: if value in bonus { palette.marigold } else { palette.terra }))
    place(dx: k * bw, dy: h - bh - 0.4cm, box(width: bw, align(center, text(7pt, pct(p)))))
    place(dx: k * bw, dy: h + 0.12cm, box(width: bw, align(center, text(8pt, weight: "bold", str(value)))))
  }
})

/// Horizontal value bars: `rows` of (label, value, highlight); the axis runs from `lo` to `hi`.
#let value-bars(rows, lo: 0.48, hi: 0.53, w: 7.4cm, label-w: 2.9cm, colour: palette.terra) = box(width: w, {
  for row in rows {
    let (label, v, strong) = row.slice(0, 3)
    let own = row.at(3, default: none)
    block(spacing: 0.4em, {
      box(width: label-w, text(7.5pt, weight: if own != none and strong { "bold" } else { "regular" }, label))
      box(width: (w - label-w - 1.1cm) * calc.max(0.02, (v - lo) / (hi - lo)), height: 0.3cm, radius: 1.5pt,
        fill: if own != none { own } else if strong { good } else { colour.lighten(35%) },
        stroke: if own != none and strong { 1pt + palette.slate } else { none })
      h(0.25em)
      text(7.5pt, fixed(v))
    })
  }
})

/// The planner's value of every first move, best first.
#let option-bars(w: 7.6cm) = value-bars(ex.options.enumerate().map(((k, o)) => ([#mv(o)], o.score, k == 0)), w: w, label-w: 3.5cm)

/// A node and its children, joined by lines: `kids` are dictionaries with `label`, `value` and
/// `best`; `edges` labels each line (a throw's chance). The best child's line is drawn heavy.
#let fan(root, kids, edges: none, w: 7.6cm, row: 0.6cm, root-w: 2.2cm, kid-w: 4.1cm) = {
  let n = kids.len()
  let tall = calc.max(n * row, 1cm)
  box(width: w, height: tall, {
    let ry = tall / 2
    let x1 = w - kid-w
    for (k, kid) in kids.enumerate() {
      let y = k * row + row / 2 + (tall - n * row) / 2
      place(line(start: (root-w, ry), end: (x1, y), stroke: if kid.best { 1.5pt + best-rule } else { 0.5pt + luma(150) }))
      if edges != none {
        place(dx: x1 - 0.95cm, dy: y - 0.36cm, box(width: 0.9cm, align(right, text(6pt, fill: luma(70), edges.at(k)))))
      }
      place(dx: x1, dy: y - 0.23cm, box(width: kid-w, height: 0.46cm, radius: 2pt, inset: (x: 3pt),
        fill: if kid.best { good.lighten(80%) } else { luma(244) }, stroke: 0.4pt + luma(200),
        align(horizon, text(6.8pt, fill: luma(20), { kid.label; h(1fr); if kid.value != none { fixed(kid.value) } }))))
    }
    place(dx: 0pt, dy: ry - 0.45cm, box(width: root-w, height: 0.9cm, radius: 3pt, inset: 2pt, fill: palette.terra.lighten(82%),
      stroke: 0.5pt + palette.terra, align(center + horizon, { set par(justify: false); text(6.8pt, fill: luma(20), root) })))
  })
}

/// The throws in this turn so far, as chips.
#let chip(v, bonus: false) = box(inset: (x: 5pt, y: 3pt), radius: 3pt, baseline: 25%,
  fill: if bonus { palette.marigold.lighten(40%) } else { palette.terra.lighten(70%) }, text(8pt, weight: "bold", str(v)))

/// Bars on a log scale for how many end-of-turn positions each look-ahead must judge.
#let growth-bars(w: 7.6cm) = {
  let g = ex.growth
  let rows = (
    ([this turn], g.mine, false),
    ([and the next player's], g.next, false),
    ([a whole round (estimate)], g.mine * calc.pow(g.factor, 3), true),
    ([two rounds (estimate)], g.mine * calc.pow(g.factor, 7), true),
  )
  let top = calc.log(rows.at(-1).at(1))
  box(width: w, rows.map(((label, n, est)) => block(spacing: 0.45em, {
    box(width: 3.1cm, text(7.5pt, label))
    box(width: (w - 4.6cm) * calc.log(n) / top, height: 0.3cm, radius: 1.5pt,
      fill: if est { palette.terra.lighten(55%) } else { palette.terra })
    h(0.3em)
    text(7.5pt, if est { "≈ " } else { "" } + num(calc.round(n)))
  })).join())
}

/// The network's input about where pawns stand, as four small boards from the mover's side:
/// a dot for one pawn, a ring round it for two or more.
#let seen-boards(view, cell: 0.3cm) = {
  let n = ex.board.size
  let titles = ("you", "next", "then", "last")
  box(grid(columns: 4, column-gutter: 0.3cm, row-gutter: 0.15cm, ..view.players.map(p => {
    box(width: n * cell, height: n * cell, {
      place(rect(width: n * cell, height: n * cell, fill: luma(246), stroke: 0.4pt + luma(190)))
      for sq in p.squares {
        place(dx: sq.c * cell + cell * 0.22, dy: sq.r * cell + cell * 0.22, circle(radius: cell * 0.28, fill: seats.at(p.player)))
        if sq.many { place(dx: sq.c * cell + cell * 0.08, dy: sq.r * cell + cell * 0.08, circle(radius: cell * 0.42, stroke: 0.8pt + seats.at(p.player))) }
      }
    })
  }), ..view.players.map(p => align(center, text(6.5pt, titles.at(p.slot) + ": " + names.at(p.player))))))
}

/// The network as a picture: every input (the ones that are on coloured), the 64 hidden units
/// shaded by how strongly they fire, and the output.
#let net-picture(view, w: 11cm) = {
  let per-row = 36
  let c = 0.16cm
  let rows = calc.ceil(view.inputs / per-row)
  let on = view.active
  let hc = 0.3cm
  let top = calc.max(..view.hidden, 0.001)
  box(width: w, height: calc.max(rows * c, 8 * hc) + 0.7cm, {
    for i in range(view.inputs) {
      let lit = i in on
      place(dx: calc.rem(i, per-row) * c, dy: calc.quo(i, per-row) * c, rect(width: c * 0.85, height: c * 0.85,
        fill: if lit { palette.terra } else { luma(232) }))
    }
    place(dx: 0pt, dy: rows * c + 0.15cm, text(6.5pt)[#view.on of #view.inputs inputs on])
    let hx = per-row * c + 1.2cm
    place(dx: per-row * c + 0.2cm, dy: rows * c / 2 - 0.2cm, text(11pt, fill: luma(120), sym.arrow.r))
    for (j, a) in view.hidden.enumerate() {
      place(dx: hx + calc.rem(j, 8) * hc, dy: calc.quo(j, 8) * hc, rect(width: hc * 0.88, height: hc * 0.88,
        fill: if a > 0 { good.transparentize(100% - 100% * calc.min(1, 0.25 + 0.75 * a / top)) } else { luma(236) }))
    }
    place(dx: hx, dy: 8 * hc + 0.15cm, text(6.5pt)[#view.hidden.filter(a => a > 0).len() of 64 hidden units on])
    let ox = hx + 8 * hc + 0.5cm
    place(dx: ox, dy: 4 * hc - 0.2cm, text(11pt, fill: luma(120), sym.arrow.r))
    place(dx: ox + 0.6cm, dy: 4 * hc - 0.45cm, circle(radius: 0.45cm, fill: palette.marigold.lighten(55%),
      align(center + horizon, text(7pt, weight: "bold", fixed(view.value)))))
  })
}

/// One hidden unit taken apart: the inputs that add most to it, as bars from zero, then the rest,
/// the bias and the total.
#let unit-picture(w: 10cm, top: 9) = {
  let parts = ex.unit.parts
  let shown = parts.slice(0, top)
  let rest = parts.slice(top).map(p => p.add).sum()
  let rows = shown.map(p => ([#if p.player != none [#names.at(p.player): ] #p.text], p.add)) + (([#(parts.len() - top) other inputs], rest), ([bias], ex.unit.bias))
  let peak = calc.max(..rows.map(r => calc.abs(r.at(1))))
  let label-w = 3.8cm
  let half = (w - label-w - 1.4cm) / 2
  box(width: w, {
    for (label, v) in rows {
      block(spacing: 0.3em, {
        box(width: label-w, text(7pt, label))
        box(width: 2 * half, height: 0.28cm, {
          place(dx: half, line(length: 0.28cm, angle: 90deg, stroke: 0.4pt + luma(150)))
          let len = half * calc.abs(v) / peak
          place(dx: if v < 0 { half - len } else { half }, rect(width: len, height: 0.28cm, fill: if v < 0 { palette.terra.lighten(25%) } else { good.lighten(15%) }))
        })
        h(0.3em)
        text(7pt, (if v > 0 { "+" } else { "" }) + fixed(v))
      })
    }
    block(spacing: 0.5em, text(7.5pt)[*sum* #fixed(ex.unit.sum): positive, so the unit fires with this strength])
  })
}

/// The training targets for player `p` over the example game: each turn's target from the
/// network's value a turn later and the target after it, λ-weighted, ending at the real placing.
#let returns(series, final, p, lambda) = {
  let last = series.len() - 1
  let g = range(last + 1).map(_ => 0.0)
  g.at(last) = final.at(p)
  for t in range(last - 1, -1, step: -1) {
    g.at(t) = (1 - lambda) * series.at(t + 1).at(p) + lambda * g.at(t + 1)
  }
  g
}

/// The network's value for one player over the example game, the targets built from it, and
/// the real placing at the end.
#let td-chart(p: me, lambda: ex.game.lambda, w: 11cm, h: 3.6cm) = {
  let s = ex.game.series
  let n = s.len()
  let g = returns(s, ex.game.final, p, lambda)
  let x(t) = t / (n - 1) * w
  let y(v) = h - v * h
  box(width: w + 0.9cm, height: h + 0.6cm, {
    for v in (0, 1 / 3, 2 / 3, 1) {
      place(line(start: (0pt, y(v)), end: (w, y(v)), stroke: 0.3pt + luma(215)))
      place(dx: w + 0.1cm, dy: y(v) - 0.15cm, text(6pt, fill: luma(90), fixed(v, d: 2)))
    }
    for t in range(n - 1) {
      place(line(start: (x(t), y(s.at(t).at(p))), end: (x(t + 1), y(s.at(t + 1).at(p))), stroke: 0.7pt + seats.at(p).lighten(30%)))
      place(line(start: (x(t), y(g.at(t))), end: (x(t + 1), y(g.at(t + 1))), stroke: 1.1pt + palette.slate))
    }
    let ex-t = ex.turnNumber - 1
    place(line(start: (x(ex-t), 0pt), end: (x(ex-t), h), stroke: (paint: palette.marigold, thickness: 0.8pt, dash: "dashed")))
    place(dx: x(n - 1) - 0.12cm, dy: y(ex.game.final.at(p)) - 0.12cm, circle(radius: 0.12cm, fill: palette.marigold))
    place(dx: 0pt, dy: h + 0.15cm, text(6.5pt, fill: luma(70))[turn 1])
    place(dx: w - 1.2cm, dy: h + 0.15cm, text(6.5pt, fill: luma(70))[turn #n])
  })
}

/// How much the real result counts in a target `k` turns before the end, for λ = 0.7.
#let fade-bars(w: 7cm, h: 2cm, upto: 30) = box(width: w, height: h + 0.5cm, {
  let lambda = ex.game.lambda
  let bw = w / upto
  for k in range(upto) {
    let v = calc.pow(lambda, k)
    place(dx: k * bw, dy: h - v * h, rect(width: bw * 0.75, height: calc.max(0.2pt, v * h), fill: palette.slate.lighten(20%)))
  }
  for k in (0, 5, 10, 20) {
    place(dx: k * bw - 0.1cm, dy: h + 0.1cm, text(6pt, str(k)))
  }
})

/// One stacked bar per row: `parts` are (share, colour) pairs summing to 1.
#let stacked(rows, w: 7.4cm, label-w: 2.2cm) = box(width: w, rows.map(((label, parts)) => block(spacing: 0.45em, {
  box(width: label-w, text(7.5pt, label))
  for (share, colour) in parts {
    box(width: (w - label-w - 0.1cm) * share, height: 0.36cm, fill: colour,
      if share > 0.09 { align(center + horizon, text(6pt, fill: white, weight: "bold", pct(share, d: 0))) })
  }
})).join())

/// The four games of one dice seed in a match: engine A (dark) takes each seat in turn.
#let rotation(cell: 0.42cm) = box(grid(columns: 4, column-gutter: 0.5cm, row-gutter: 0.15cm,
  ..range(4).map(g => box(width: 3 * cell, height: 3 * cell, {
    place(rect(width: 3 * cell, height: 3 * cell, fill: chalk.lighten(15%), radius: 2pt))
    for (s, (r, c)) in ((2, 1), (1, 2), (0, 1), (1, 0)).enumerate() {
      place(dx: c * cell + cell * 0.15, dy: r * cell + cell * 0.15, circle(radius: cell * 0.35,
        fill: if s == g { palette.slate } else { chalk-line }, stroke: 0.5pt + white))
    }
  })),
  ..range(4).map(g => align(center, text(6.5pt)[game #(g + 1)]))))

#let style-colours = (luma(150), palette.terra, rgb("#2f6db5"), good, palette.marigold)

#show: arcade.with(
  slug: "chowka-bhara",
  title: [How Chowka Bhara's computer plays],
  subtitle: [A companion to the game: four shells, a planner that plays out every way to spend a
    turn, a small network that judges where it ends, how that network learned from its own games,
    and the deals players make],
  date: [November 2026],
  abstract: [
    Chowka Bhara is a race game with four players, cowrie shells for dice and pawns that send one
    another home. Its computer does not look many turns ahead. It plans its own turn exactly and
    averages over the throws it has yet to make. Then it asks a small neural network how well placed
    each possible end of the turn leaves it. This companion follows one turn of a real game
    between Hard computers through every part of that decision: the odds of the shells, the
    planner and its chance nodes, the network's inputs and arithmetic, how self-play training
    taught it, how strength is measured, how the Easy level and the personalities differ, how
    deals and grudges enter the choice, and how the bar above the board turns the network's
    judgement into each player's chance of winning.
  ],
)

= A turn of Chowka Bhara <sec:game>

#question[What does the computer have to decide on its turn?]

#scene(drawing(chalkboard(path: true)))[
  Four players race their pawns from their own edge of a five-by-five board to the centre. Each
  pawn follows its player's path: anticlockwise round the outer ring, then clockwise round the
  inner ring, and in. The picture shows the #swatch(seats.at(0)) red player's path, its
  steps numbered from 0 (the home square) to 24 (the centre). The dashed part is the inner ring.
  Every player's path is this one turned to their edge. The crossed squares are safe.
]

A turn starts with a throw of four cowrie shells, which gives a number. The player then moves one
pawn that many steps. A plain turn is no more than that. Six more rules shape the choice:

#cards(columns: 3,
  ([Hits], [A pawn that lands on an opponent's lone pawn, off a safe square, sends it back to its
    home square. A hit earns another throw.]),
  ([Bonus throws], [A 4 (_chowka_) or an 8 (_bhara_) earns another throw, so a turn can hold
    several values to spend, in any order, on any pawns.]),
  ([The gate], [Until a player has hit someone, their pawns stop at step 15, the last outer
    square. The first hit opens the inner ring.]),
  ([Pairs], [Two pawns meeting on the first inner square may go on as a pair. A pair moves half
    the throw, and only another pair can hit it.]),
  ([Rolling back], [If a player holds values but can use none of them, the game undoes the whole
    turn, moves and all, as if it had been missed.]),
  ([Places], [The game goes on until three players are home. They take first, second and third
    places, and the last player takes fourth.]),
)

The example in this companion is turn #ex.turnNumber of a seeded game between four Hard computers. The
red player threw #chip(8, bonus: true), a bhara, so it threw again and got #chip(2). It now holds
an 8 and a 2, and has #ex.options.len() different first moves. The rest of this companion works out
which one it plays, and why.

#takeaway[A turn is a sequence of choices, each a pawn and a value to move it by, separated by throws nobody controls.]

= Four shells <sec:throw>

#question[How likely is each throw, and how often does a turn hold more than one value?]

#scene(side: left, drawing(shell-ways()))[
  Each shell lands mouth up or mouth down, about equally often, and the four land independently.
  So there are $2^4 = 16$ equally likely ways for them to fall, drawn here with mouth-up shells
  filled. The number of shells mouth up is the throw, except that none mouth up counts as 8.
  Six of the sixteen ways show two shells up and only one shows four, so a 2 is six times as likely
  as a 4.
]

#lemma(title: [The odds of a throw])[
  With four fair shells, a throw of $k in {1, 2, 3}$ has probability $binom(4, k) \/ 16$, so
  $P(1) = P(3) = 4\/16$ and $P(2) = 6\/16$; chowka (4) and bhara (8) each have probability $1\/16$.
] <lem:odds>
#proof[
  The $2^4$ patterns of mouth up and down are equally likely, since each shell is fair and
  independent. A throw of $k$ is a pattern with exactly $k$ shells up, and there are $binom(4, k)$
  of them; bhara is the single pattern with none up, chowka the single one with all four.
]

#translate(
  [the chance of a throw of $k$ (1 to 3)], $binom(4, k) slash 2^4$,
  [the chance of a bonus throw], $P(4) + P(8) = 2 slash 16 = 1 slash 8$,
  [throws in a turn, before any hit], $T$, [its expected value], $EE[T] = 8 slash 7 approx 1.14$,
)

#proposition(title: [Throws per turn])[
  Leaving hits aside, a turn holds at least two values with probability $1\/8$, and
  $EE[T] = sum_(k >= 1) P(T >= k)$, which is $sum_(k >= 1) (1\/8)^(k - 1) = 8\/7$.
]
#proof[
  The turn throws again exactly when a throw is chowka or bhara, which happens with probability
  $1\/8$ each time, independently of the throws before. So $P(T >= k) = (1\/8)^(k-1)$, and the
  expectation of a count is the sum of these tail probabilities, which form a geometric series.
]

So one turn in eight, like the example's, gives the player a real choice of order. On the
seven-by-seven board there are six shells, throws 1 to 6 and 12, and only $2\/64$ of throws earn
another. `throwOdds` in `rules.ts` works out the odds once from the board, and the planner uses
them at every chance node.

#live("cowries", props: (odds: ex.odds), caption: brief([Throwing the shells], [Throw the shells
  and watch each throw's share approach its chance. Chowka and bhara throw again.]),
  drawing(odds-chart(ex.odds)))

#takeaway[Four fair shells make 2 the commonest throw and 4 and 8 the rare ones; one turn in eight holds more than one value.]

= Expected placing <sec:value>

#question[What number should the computer try to make as large as possible?]

A race with four players is not a win for one player and a loss for the rest. Second place is
better than third. The computer measures a position by the place it expects to finish in, on a
scale where first is 1 and last is 0.

#definition(title: [Placing score and expected placing])[
  With $n$ players, finishing in place $k$ (1 for first) scores $u = (n - k)\/(n - 1)$: for four
  players 1, $2\/3$, $1\/3$ and 0. A player's _expected placing_ in a position $s$, $v_p (s)$, is
  the average of $u$ over every way the rest of the game can go from $s$, with the players playing
  as they do.
] <def:placing>

#proposition(title: [Expected placings add up to $n\/2$])[
  In any position, $sum_p v_p (s) = n\/2$: for four players, 2.
] <prop:sum>
#proof[
  However the game ends, the places $1, dots, n$ are shared out once each, so $sum_p u_p =
  sum_(k=1)^n (n - k)\/(n-1) = n\/2$ in every outcome. The average of a constant is that constant.
]

#scene(drawing(value-bars(range(4).map(p => ([#names.at(p)#if p == me [ (the example's)]], ex.values.at(p), p == me, seats.at(p))), lo: 0.4, hi: 0.56, w: 6.6cm, label-w: 2.3cm)))[
  The bars are the network's estimates of each player's expected placing at the start of the
  example turn. They add up to #fixed(ex.values.sum()), close to the 2 that @prop:sum requires.
  Nothing in the network forces this sum. The network judges each player's value separately, from
  that player's side. Red, at #fixed(ex.values.at(me)), is about even. Green, with a pawn on the
  inner ring, leads.
]

The differences that decide a move are small. A gain of 0.01 in expected placing means, for
example, finishing one place higher in three games out of a hundred. Over a game of about
#ex.game.turns turns, many such gains add up to the difference between a strong player and a weak one.

#takeaway[Every judgement in the engine is in one unit: the expected placing, 1 for certain first and 0 for certain last.]

= Planning the turn <sec:plan>

#question[Holding an 8 and a 2, which pawn should move, and how far?]

The computer looks for the way of spending its turn that leaves it best placed when the turn is
over. Two things make that harder than trying each move once. The player can spend the values in
either order, on any pawns. A hit earns a throw whose result is not yet known, so a move that hits
leads to five positions, one for each throw.

== Throw first

#lemma(title: [Throwing first is never worse])[
  When a throw is owed and values are held, taking the throw before moving gives at least the
  expected value of any plan that moves first.
] <lem:throw-first>
#proof[
  A throw's result does not depend on the board, a held value never expires, and there is no
  penalty for holding many. So any plan that moves $m$ and then throws can be played as a throw
  followed by $m$, with the same results. Throwing first can only add choice. With $f(m, t)$ the
  value of moving $m$ when the throw is $t$, $max_m EE_t [f(m, t)] <= EE_t [max_m f(m, t)]$,
  because for every $t$, $max_m f(m, t) >= f(m^*, t)$ for the move $m^*$ best on average.
]

So the computer throws while it owes throws, and only then chooses a move. Line 1 of the planner
below does this, so every move is chosen knowing all the throws made so far.

== A chance node

#definition(title: [Chance node and expected value])[
  A _chance node_ is a point where the next event is a throw. Its value is the average of the
  values after each throw, weighted by the throw's probability:
  $V = sum_t P(t) dot V_t$. A _choice node_ is a point where the player picks a move. Its value is
  the largest of its moves' values.
] <def:chance>

#let plan = (
  require[the position $s_0$ at the start of the turn, the values in hand $H$, a judge $v$ of end-of-turn positions],
  ensure[the move to play now],
  ln(0, [*while* a throw is owed *do* throw, and add the value to $H$], note: [never worse than moving first]),
  ln(0, [*for* each value $h$ in $H$ and each distinct move $m$ with $h$ *do*]),
  ln(1, [$"score"(m) <- "Best"(s_m, H - h)$, plus the deal side of a hit], note: [$s_m$: the position after $m$]),
  ln(0, [*return* the move with the highest score]),
  ln(0, [*function* $"Best"(s, H)$]),
  ln(1, [*if* values are held but none can be used *then return* $v(s_0)$], note: [the turn rolls back]),
  ln(1, [*if* a throw is owed *then return* $sum_t P(t) dot "Best"(s, H + t)$], note: [a chance node]),
  ln(1, [*if* $H$ is empty, or a further throw is owed *then return* $v(s)$], note: [the turn is over: ask the judge]),
  ln(1, [*for* each value $h$ in $H$ and each distinct move $m$ with $h$ *do*]),
  ln(2, [play $m$ to get $s'$; a hit owes a throw; $"value"(m) <- "Best"(s', H - h)$]),
  ln(1, [*return* $max_m "value"(m)$], note: [remembered for this position and hand]),
)

#algorithm(caption: brief([The turn planner], [The turn planner. Lines 1–4 are `chooseAction` in
  `src/games/chowka-bhara/ai.ts`, and lines 5–11 are `planOptions` in `plan.ts`.]),
  pseudocode(plan)) <alg:plan>

#figure(drawing(grid(columns: 3, column-gutter: 0.5cm, row-gutter: 0.35cm,
  ..ex.options.map(o => box(width: 3.6cm, {
    chalkboard(routes: ((o.from, o.to, if o.hits > 0 { palette.marigold } else { white }),), cell: 0.72cm)
    v(0.1cm)
    align(center, text(7pt)[#mv(o): #fixed(o.score)])
  })))),
  caption: brief([The first moves], [The #ex.options.len() first moves, each drawn along red's path, best
    first, with the planner's value. Pawn and square numbers are the ones used in the text.]),
) <fig:moves>

#story()
#step([The values in hand], code: (label: <alg:plan>, lines: plan), focus: (1,), window: 2,
  drawing(chalkboard(rings: ex.options.map(o => (o.toSquare, if o.hits > 0 { palette.marigold } else { chalk-line }, none)))))[
  The 8 was bhara, so red threw again and got a 2. Nothing is owed now. Either value can move
  any pawn. The rings are where a first move can land:
  #ex.options.map(o => o.pawn).dedup().sorted().map(k => [pawn #(k + 1) with #ex.options.filter(o => o.pawn == k).sorted(key: o => o.value).map(o => [the #o.value to square #o.to]).join(" or ")]).join("; ").
  #let home-pawns = ex.pieces.filter(p => p.player == me and p.index == 0).map(p => str(p.pawn + 1))
  #if home-pawns.len() > 1 [Pawns #home-pawns.join(" and ") share the home square. Moving either leaves the same board, so the planner counts them once.]
  Pawn #(hit.pawn + 1) with the #hit.value lands on #names.at(victim.player)'s pawn #(victim.pawn + 1) #swatch(palette.marigold).
]
#step([Every first move, then the other value], code: (label: <alg:plan>, lines: plan), focus: (2, 9, 10), window: 1,
  drawing(fan([#mv(quiet)], quiet.next.moves.map(m => (label: [#mv(m)], value: m.score, best: m.score == quiet.next.value)))))[
  After a first move, the planner spends what is left the same way. After #mv(quiet), the 8 has
  #quiet.next.moves.len() moves. Each one ends the turn, and the judge scores the position where it ends. The first
  move is worth the best of them, #fixed(quiet.score).
]
#step([A hit is a chance node], code: (label: <alg:plan>, lines: plan), focus: (7, 10), window: 1,
  drawing(fan([pawn #(hit.pawn + 1) to #hit.to, hits; throw again], hit.next.branches.map(b => (label: [#b.throw: #if b.line.len() > 0 { b.line.map(l => "pawn " + str(l.pawn + 1) + " to " + str(l.to)).join(", ") } else [judged as it stands]], value: b.value, best: false)),
    edges: hit.next.branches.map(b => pct(b.chance)), root-w: 1.7cm, kid-w: 4.6cm)))[
  The hit sends a green pawn home and earns a throw, so the 2 stays in hand and a new value will
  join it. For each throw the planner finds the best way to spend the 2 and the new value. The
  move's value is the average, each throw weighted by its chance out of 16:
  (#hit.next.branches.map(b => $#str(int(b.chance * 16)) dot #fixed(b.value)$).join(" + ")) / 16 = #fixed(hit.next.value).
]
#step([Choose], code: (label: <alg:plan>, lines: plan), focus: (3, 4), window: 1, drawing(option-bars()))[
  The hit is worth #fixed(hit.next.value) from the board, plus #fixed(hit.bonus, d: 4) for the
  deal side of hitting green (@sec:deals), so #fixed(hit.score) in all. That makes it the best
  first move by #fixed(best.score - ex.options.at(1).score). The planner plays it, throws, and plans again with
  what it then holds.
]

The planner scores the throws of 4 and 8 in the chance node lower than the others. Each of them
owes another throw, and the planner expands only one throw after a hit. Past that throw, it judges
the board as it stands, with the values unspent. This underrates two branches that together happen
one time in eight. It is the cost of a fast plan, explained in the note below.

#theorem(title: [The planner is exact for its judge])[
  For a position $s$ and hand $H$, $"Best"(s, H)$ is the largest expected judge value of the end
  of the turn that any way of finishing the turn can achieve, where a way of finishing may choose
  each move after seeing the throws before it, and throws beyond the planned one end the turn.
] <thm:exact>
#proof[
  By induction on the number of values held plus throws still to be planned, which every step
  lowers: a move spends a value, a planned throw uses up the allowance. If the turn is over, the
  only way to finish it is to stop, worth $v(s)$, or $v(s_0)$ when it rolls back. At a choice
  node, the best way to finish starts with some move and then finishes best from there, so its
  value is the largest of the moves' values. At a chance node, a way of finishing may act
  differently after each throw, and the best one is best after each, so its value is the
  probability-weighted average of the best values after each throw (@def:chance).
]

The value of a point of the turn depends only on the board and the values in hand, never on how
the turn got there. So the planner remembers each pair of board and hand it has solved, and each
end of the turn it has judged. Spending the 2 then the 8 and the 8 then the 2 on different pawns
reaches the same board. The tree has #ex.growth.sequences paths to an end of turn but only
#ex.plan.leaves different end positions, and the planner asks the network about each once. The
whole plan took #ex.plan.ms milliseconds here.

#implementation(title: [One bonus throw])[
  Expanding up to three bonus throws after hits instead of one would judge #num(ex.plan.deeperLeaves)
  end positions instead of #ex.plan.leaves for this turn, and the chosen move is
  #if ex.plan.sameChoice [the same] else [different]. Chains of bonus throws are rare, because each
  link is a hit or a one-in-eight throw. So the deeper plan changes few decisions and costs many
  times more. Training plays hundreds of thousands of turns, and there the cost per turn limits
  how many games a run can play.
]

#live("planner", props: (example: "chowka-bhara"), caption: brief([The planner], [The planner's
  value for every first move, computed on the page. Change the throws in hand. Point at a move to
  see it on the board and what follows it: the best way to spend the rest of the hand or, after a
  hit, the value of each throw.]), drawing(option-bars()))

#takeaway[The computer plays out every way to spend its turn, averages over the throws a hit earns, and keeps the move whose turn ends best.]

= Why stop at the end of the turn <sec:depth>

#question[Chess programs look many moves ahead. Why does this one look no further than its own turn?]

#scene(drawing(growth-bars()))[
  Looking further means planning the other players' turns too. From each of red's
  #ex.growth.mine possible ends of turn, blue's next turn, with its throw, any bonus throws and
  every way to move, leads to #fixed(ex.growth.factor, d: 1) positions on average, or
  #num(ex.growth.next) in all. At that rate a whole round of four turns is about fifteen thousand
  positions and two rounds tens of millions. The bars use a logarithmic scale.
]

The cost is only part of the answer. Three further reasons make the end of the turn the right
place to stop:

#cards(columns: 3,
  ([Others want other things], [In a two-player game, the opponent's best move is the worst for
    you, and a search can assume it. With four players, each plays for their own placing, makes
    deals and holds grudges. A search would need a model of all three opponents to predict their
    moves, and searches that assume everyone is against you play too defensively.]),
  ([Luck between turns], [Every turn starts with a throw, and an opponent's best reply depends
    on it. Most of what happens after the turn is decided by throws nobody controls, which a
    search can only average over.]),
  ([The judge already averages], [The network is trained to predict the placing at the end of the
    game, which is an average over every future turn (@sec:td). A look-ahead that averages over
    the next turn and asks the same network would mostly reproduce what the network already
    says.]),
)

Matches support this. With a hand-written judge, a search that looked further, within the turn
and beyond it, changed match results by less than the matches could detect. The strength came from
the judge. Planning the turn exactly paid off only once the judge was cheap, because an exact plan
asks about tens of end positions per decision instead of a handful. So the design puts its effort
into a judge that is both good and cheap, and plans exactly to the end of the turn.

#note(title: [A possible refinement])[
  GNU Backgammon looks one roll ahead for its few best candidate moves. Doing the same here would
  average over the next player's throws for the top three to five ends of turn only. It would
  cost a few times more per decision and may make Hard stronger.
]

#takeaway[The computer's own choices end with its turn. Beyond it, the network's prediction replaces a search over the other players' choices and the dice.]

= What the network sees <sec:inputs>

#question[How does a position become something a network can read?]

A network reads a list of numbers. The judge's list, its _inputs_, describes one end-of-turn
position from the side of one player, the player whose placing is being judged. The board is
turned so that player's home edge is at the bottom, and the players are listed in turn order from
them. The same network can then judge for any seat. A position judged for blue is laid out for
blue exactly as one judged for red is laid out for red.

#scene(drawing(seen-boards(ex.view)))[
  The first and largest part says where pawns stand. For every square and every player there are
  three on-off inputs: at least one of that player's pawns is there, two or more are, a pair is.
  The four small boards are those inputs at the start of the example turn, from red's side:
  a dot where an input is on, a ring where two or more pawns share a square.
]

#translate(caption: brief([The inputs], [The judge's inputs on the five-by-five board, from the
    side of the player being judged. There are #ex.net.inputs5 in all, and #ex.net.inputs7 on the
    seven-by-seven board.]),
  [three per square and player: one pawn, two or more, a pair], $3 times 25 times 4 = 300$,
  [six per player: waiting, home, has hit, finished, progress, on the inner ring], $6 times 4 = 24$,
  [who moves next], $4$,
  [seven per other player: a deal, a truce together, my truce's target, their truce's target is me, my grudge, their grudge, their trust in me], $7 times 4 = 28$,
  [the setup: how pawns enter, four players or fewer], $3$,
)

The numbers are between 0 and 1. Progress is the share of the path covered, and a grudge is
divided by its maximum of 3. Inputs for a player who is not in the game stay at 0, so one layout serves
two, three and four players.

The inputs are raw facts, not judgements. No input says "this pawn is in danger" or "this player
leads". Hand-written judges for this game used such features, and they were slow to compute.
Knowing whether a pawn is in danger means generating every opponent's moves for every throw, at
every position judged. Raw inputs cost almost nothing to fill in, and the network learns for itself which
patterns of them matter. The on-off counts for one pawn and for two or more follow the encoding
that the backgammon program TD-Gammon used for its checkers.

#takeaway[The network sees the board from the judged player's side as #ex.net.inputs5 simple facts, of which only a few dozen are on at a time.]

= How the network judges <sec:net>

#question[What does the network compute from those inputs?]

The network has one _hidden layer_ of 64 units between the inputs and the output. Each hidden
unit multiplies each input by a weight of its own, adds up the products and a bias, and keeps the
result only if it is positive. Otherwise it outputs 0. This rule is called ReLU. It lets a unit
detect one pattern, because the unit outputs 0 until enough of its inputs are on. The output adds
up the hidden units, each with a weight, and maps the sum into the range 0 to 1 with the logistic
function $sigma(z) = 1 \/ (1 + e^(-z))$.

#definition(title: [The value network])[
  For inputs $x in RR^(#ex.net.inputs5)$, first-layer weights $W_1 in RR^(64 times #ex.net.inputs5)$
  and biases $b_1 in RR^64$, output weights $w_2 in RR^64$ and bias $b_2$, the hidden layer is
  $h = max(0, W_1 x + b_1)$, taken unit by unit, the output's sum is $z = w_2 dot h + b_2$, and
  the network's value is $v = sigma(z)$, the judged player's expected placing.
] <def:net>

#figure(drawing(unit-picture()), caption: brief([One hidden unit], [Hidden unit #(ex.unit.index + 1) at
  the start of the example turn. The bars show what each input that is on adds to it, largest
  first. #swatch(good) Green bars raise the sum and #swatch(palette.terra) red bars lower it. With
  its bias the sum is #fixed(ex.unit.sum), which is positive, so the unit passes it on.])) <fig:unit>

#proposition(title: [The cost of a judgement])[
  If $k$ inputs are non-zero, computing $v$ takes $64 k + 64$ multiply-adds, however many inputs
  the network has.
]
#proof[
  $W_1 x = sum_(i : x_i != 0) x_i W_1^((i))$, where $W_1^((i))$ is the $i$-th column. Inputs that
  are 0 contribute nothing, so only the $k$ columns of the inputs that are on are added, 64 numbers
  each. The output then takes 64 more.
]

@fig:unit takes one hidden unit apart. Nobody designed what it detects. In this position it
responds most to the trust two opponents place in red and to how far the players have come. Its
sum is positive, so it fires with strength #fixed(ex.unit.sum), and the output weighs it by
#fixed(ex.unit.out, d: 4).

At the example position #ex.view.on of the #ex.view.inputs inputs are on, so the judgement costs
#num(64 * ex.view.on + 64) multiply-adds, which take a few microseconds. Only
#ex.view.hidden.filter(a => a > 0).len() of the 64 hidden units fire. The output's sum before the
logistic function is $z = #fixed(ex.view.z, d: 4)$, and $sigma(z) = #fixed(ex.view.value, d: 4)$.
Red is a little below even. The planner asked this network about #ex.plan.leaves end positions to
choose one move. The weights are stored by input, with each input's 64 weights side by side, so
the sum over the inputs that are on reads memory in order.

#live("judge", props: (example: "chowka-bhara"), caption: brief([The judge], [Choose a first
  move and, after a hit, the next throw. The planner finishes the turn, and the network judges
  where it ends. Pawn inputs that changed are outlined or faded. Watch which hidden units switch on
  and off and how the output moves.]), drawing(net-picture(ex.view)))

#implementation(title: [Shipping the weights])[
  The five-by-five network has #num(ex.net.inputs5 * 64 + 64 + 64 + 1) numbers. Each input's 64
  first-layer weights are stored as 16-bit integers with one scale for the column, so that the
  largest weight maps to 32,767. This keeps every output within 0.0001 of the full-precision
  network's and makes the file #num(calc.round(ex.net.bytes / 1000)) kilobytes. With 8 bits,
  outputs would move by up to 0.013, more than the margins that decide deals (@sec:deals).
]

#takeaway[The network adds up the weights of the few inputs that are on, keeps the positive sums, and maps their weighted total to an expected placing.]

= Learning from its own games <sec:td>

#question[Where do the network's weights come from?]

Nobody wrote the weights. The network learned them from games the computer played against itself,
by _temporal-difference learning_ (TD). The idea is that the value of a position should agree with
what follows it. If the network said 0.5 at one turn and 0.6 a turn later, the first number may
have been too low, and training moves the weights to raise it.

The training tool, `tools/train.ts`, repeats one round a few hundred times:

#cards(columns: 4,
  ([1. Play], [Four copies of the computer play #num(480) games with the network being trained.]),
  ([2. Targets], [Every end-of-turn position gets a target, from every player's side.]),
  ([3. Fit], [The weights move to bring each position's value nearer its target.]),
  ([4. Check], [Every ten rounds, the network plays a match against the starting network, and the
    run keeps the best one.]),
)

*Play.* Worker threads play games exactly as the shipped Hard computer does, with the same planner
and the same deals, but with the network being trained. Three moves in a hundred are chosen at random
instead, so the network also sees positions its own preferences would avoid. Most games have four
players, a few two, with every rule for bringing pawns in. Playing as the shipped computer plays
matters. A network learns to judge the positions it is shown, and these are the positions it will
meet.

*Targets.* At the end of a game every player's real placing is known. Training works backwards
through the game's end-of-turn positions and gives each a target that blends what the network said
one turn later with what happened after that.

#definition(title: [The λ-return])[
  Let $s_0, dots, s_T$ be a game's end-of-turn positions, $v_t$ the network's value of $s_t$ for
  one player, and $u$ that player's final placing score. The targets are
  $G_T = u$ and $G_t = (1 - lambda) v_(t+1) + lambda G_(t+1)$ for $t < T$, with $0 <= lambda <= 1$.
  Training uses $lambda = #ex.game.lambda$.
] <def:return>

#proposition(title: [What a target is made of])[
  $G_t = (1 - lambda) sum_(k=1)^(T - t) lambda^(k-1) v_(t+k) + lambda^(T - t) u$, and the weights
  add up to 1. So a target is a weighted average of the network's later values and the real
  result. The result's weight, $lambda^(T-t)$, shrinks the further away the end is.
] <prop:return>
#proof[
  By induction from $t = T$ backwards. At $T$ the formula gives $u$. If it holds at $t + 1$,
  substituting it into $G_t = (1 - lambda) v_(t+1) + lambda G_(t+1)$ multiplies every later weight
  by $lambda$ and adds $(1 - lambda)$ for $v_(t+1)$. The weights are
  $(1 - lambda)(1 + lambda + dots + lambda^(T-t-1)) + lambda^(T-t) = 1$.
]

#live("tdreturn", props: (lambda: ex.game.lambda, player: me), caption: brief([Values and targets
  over a game], [The example game: the network's value for one player at each of its
  #ex.game.turns turns (#swatch(seats.at(me).lighten(30%), shape: "line")), the targets built from
  it (#swatch(palette.slate, shape: "line")) and the real result (#swatch(palette.marigold)). The
  dashed line is the example turn. Choose the player and slide λ.]), drawing(td-chart())) <fig:td>

In @fig:td, red finished third. Near the end of the game the targets move towards the real
result. Earlier, they follow the network's own later values, smoothed. With $lambda = 0$ a target
is the next value. That target varies little, but it is only as right as the network already is.
With $lambda = 1$ a target is the real result. That is right on average but carries the luck of
every later throw. A $lambda$ in between lets the targets use the real result while damping the
luck of the throws.

*Fit.* Training then adjusts the weights to bring each position's value nearer its target. For each
batch of 256 positions, it works out how the squared error $(v - G)^2$ would change if each weight
moved a little. That rate of change is the weight's _gradient_. Training then moves every weight a
small step in the direction that lowers the error. The Adam optimizer scales the steps. It divides
each weight's step by a running measure of its gradient's size, so the weights of rarely used
inputs still move. Each round makes one pass over the positions of the last three rounds.

*Check.* Every ten rounds the network plays the network the run started from, in matches
arranged as in @sec:arena. The run writes the best network that scores over 50% to the game's
data. The shipped five-by-five network is round #ex.net.generation of its run, after #num(ex.net.games) games
of training, and scored #pct(ex.net.check.score) ± #pct(ex.net.check.margin) against the network
the run began with.

#takeaway[The network learned by playing itself and moving each position's value towards a blend of its own later values and the real result.]

= What training needs <sec:lessons>

#question[Why this way of learning, and not a simpler one?]

Each choice in the training above avoids a way that training a judge for a dice game can fail.
Each simpler approach below looks reasonable, and each fails for the reason given.

#cards(columns: 2,
  ([Fitting to results alone], [A network fitted only to final placings learns the big signal,
    which is who is ahead. It does not learn the small differences between the end positions of
    one turn, and a move is chosen by those differences. With dice, they are a tiny part of why
    games end as they do, and the noise in the results hides them. Such a network predicts winners
    well and chooses moves badly.]),
  ([Learning from another player's games], [A judge trained on positions from a different,
    weaker player learns to judge positions its own play rarely reaches, and misjudges the ones it
    does reach. Training on the games of the computer that will use the network keeps the two
    matched, and improves both together.]),
  ([Tuning by trial], [Nudging the weights at random and keeping the nudges that win more games
    needs many games per nudge to see a gain of a point or two through the dice. With more than a
    few dozen weights it makes no progress, and this network has over twenty thousand. A gradient
    gives the direction for every weight at once, from every position played.]),
  ([Starting from random weights], [From random weights, TD learns slowly here. A game has about
    #ex.game.turns turns, and the real result reaches a target #ex.game.turns turns before the end
    with weight $0.7^(#ex.game.turns)$, which is close to zero. The early values are learned from
    later values that are still noise. So the network was first fitted to a hand-written judge's
    scores on positions from thousands of games. That gave it most of its strength in minutes,
    and TD then improved on it.]),
)

#scene(side: left, drawing(fade-bars()))[
  The bars are $0.7^k$, the weight of the real result in a target $k$ turns before the end
  (@prop:return). After ten turns it is #fixed(calc.pow(0.7, 10)), and the rest of a target is
  the network's own later values. TD from a reasonable start works because those values already
  carry information. From random weights they carry none, and the weight of the result falls near
  zero long before the start of the game.
]

#takeaway[A dice game's judge must learn from its own games, by gradient, from targets that are not all luck, starting from a reasonable judge.]

= Measuring strength <sec:arena>

#question[How can you tell whether one computer is better than another, when the dice decide so much?]

A single game says almost nothing, and even a few hundred games leave a wide margin of error. The
arena tool, `tools/arena.ts`, uses two arrangements that make matches far more informative.

#scene(drawing(rotation()))[
  *Same dice, every seat.* The arena plays each dice seed, which fixes the sequence of throws, four
  times. The computer under test, drawn dark, takes a different seat each time, and the other
  computer takes the remaining three. Good or bad dice and the advantage of a seat then fall on
  each player in turn and mostly cancel.
]

#proposition(title: [Identical players score exactly one half])[
  If both computers are the same deterministic player, the rotated games of a seed give the tested
  one an average placing score of exactly $1\/2$.
]
#proof[
  With identical players, the four games of a seed are the same game. The tested player's
  placings over the four rotations are therefore the placings of the four seats in that one game,
  whose scores add to 2 (@prop:sum). Their average is $2\/4$.
]

The match of Hard against Hard scored exactly #pct(ex.levels.matches.hardHard.score) in
#ex.levels.matches.hardHard.games games, as the proposition requires. This checks that the
arrangement is fair.

#figure(drawing(value-bars((
  ([Easy against Hard], ex.levels.matches.easyHard.score, false),
  ([go furthest, hit first, against Hard], ex.levels.matches.greedyHard.score, false),
  ([Easy against go furthest, hit first], ex.levels.matches.easyGreedy.score, true),
), lo: 0, hi: 0.7, label-w: 4.2cm, w: 9cm)), caption: brief([Matches between levels], [Average
  placing score of the first player named, one seat against three, over #ex.levels.matches.easyHard.games
  games on rotated seats. An even share is 0.5, and the margins are about ±#fixed(ex.levels.matches.easyHard.margin, d: 2).]))

*Stopping early.* The arena plays seeds in batches and runs a sequential probability ratio test
after each batch. The test compares how likely the results are if the two computers are level with
how likely they are if the tested one is two points better. It stops as soon as either is clearly
more likely. A clear difference is settled in a few dozen seeds, and a close one gets as many
seeds as it needs.

#takeaway[Shared dice on rotated seats cancel most of the luck, so a match of a few hundred games can measure differences of a few points.]

= Easy, Hard and personalities <sec:levels>

#question[How do the levels and the personalities change the move?]

Every computer runs the same planner with the same network. The levels and personalities change
only the final step, how the options' values are compared.

*Hard* plays the option with the highest value. *Easy* adds random noise to each option's value
before comparing. The noise is a number drawn from a normal distribution with standard deviation
#ex.levels.noise, in units of expected placing. Two options whose values differ by much less than
that are often swapped. An option worse by several times that is almost never chosen. Easy
therefore makes small mistakes and rarely large ones.

#translate(
  [Hard's choice], $arg max_m "score"(m)$,
  [Easy's choice], $arg max_m ("score"(m) + epsilon_m)$,
  [its noise, fresh for every option], $epsilon_m tilde cal(N)(0, #ex.levels.noise^2)$,
)

#scene(drawing(option-bars()))[
  The bars are the example's first moves with their values (@sec:plan). The gaps between them are
  about the size of Easy's noise. In #num(ex.levels.samples) draws of its noise, Easy plays the hit
  #pct(ex.levels.picks.at(0) / ex.levels.samples, d: 0) of the time, and plays each other move less
  often the further its value is below the hit's. The worst move,
  #fixed(ex.options.at(0).score - ex.options.at(-1).score) below the best, is still chosen
  #pct(ex.levels.picks.at(-1) / ex.levels.samples) of the time. Matches set the size of the noise.
  With it, Easy scores #pct(ex.levels.matches.easyHard.score, d: 0) against Hard and
  #pct(ex.levels.matches.easyGreedy.score, d: 0) against a player that always goes furthest and
  hits when it can (@sec:arena).
]

#live("noise", props: (sigma: ex.levels.noise), caption: brief([Easy's noise], [Let a computer
  choose among the example's first moves a thousand times, with no noise as Hard plays, with Easy's
  noise, or with more.]), drawing(value-bars(ex.options.enumerate().map(((k, o)) => ([#mv(o)], ex.levels.picks.at(k) / ex.levels.samples, k == 0)), lo: 0, hi: 0.7, w: 8.6cm, label-w: 3.5cm)))

*Personalities* adjust the judge's score. Each has hand-set preferences, in points for progress,
for pawns on safe squares, for pairs, for having hit and for reaching the centre. The score of an
end of turn gains the difference between the personality's points and the balanced player's,
scaled so that a 400-point difference moves the score by 0.55. The adjustment is small next to the
network's value, so it decides between near-equal moves and rarely overrides a clear one.

#cards(columns: 4,
  ([aggressive], [It likes hits more and safe squares less. It chose differently from the balanced
    player in #ex.levels.differ.aggressive of the example game's #ex.levels.decisions choices.]),
  ([cautious], [It likes safe squares. It chose differently in #ex.levels.differ.cautious.]),
  ([builder], [It likes pairs. It chose differently in #ex.levels.differ.builder.]),
  ([racer], [It likes progress and the centre. It chose differently in #ex.levels.differ.racer.]),
)

In the example turn all five personalities play the hit, because its lead is larger than any
personality's adjustment.

#takeaway[Easy is Hard with a little noise on the values, and a personality is a small adjustment to the judge's score. Every level and personality uses the same planner and network.]

= Deals <sec:deals>

#question[How do truces, peace deals and grudges enter the computer's decisions?]

With three or four players, a player may propose a deal at the start of their turn. A deal is a
promise not to hit one another until a given turn. A _truce_ is a deal between two or more players
against the clear leader. It lasts three rounds, or until the target no longer leads. A _peace_ is
the leader's answer. The leader offers one member of a truce a two-round promise, and that member
leaves the truce. Each player also keeps records about every other player. _Trust_, from 0 to 1
and starting at 0.6, measures whether the other player keeps their word. A _grudge_ records that
the other player hit them lately, and fades every turn. A _cooldown_ follows a refusal or a
betrayal.

All of this is among the network's inputs (@sec:inputs). Self-play games include deals, so the
network has learned what a truce or a grudge is worth in a given position. Every deal decision asks
the network that question.

#definition(title: [The value of a deal])[
  For a player $p$ and a proposed deal $d$ in position $s$, the gain is $g_p (d) = v_p^+ - v_p^-$,
  where $v_p^+$ is $p$'s expected placing in $s$ with the deal made and $v_p^-$ without it, both
  judged by the network from $p$'s side.
  A player accepts if they trust the proposer at least 0.36, are not cooling off from them, and
  $g_p (d) > #ex.deals.social.dealMargin$. For some personalities the margin is shifted up or
  down by half.
]

#scene(side: left, box(width: 6.5cm, {
  let o = ex.deals.offers.at(0)
  set text(8pt)
  grid(columns: (2.1cm, 1fr), column-gutter: 0.5em, row-gutter: 0.5em, align: left,
    [offer], [a truce from #swatch(seats.at(o.from)) #names.at(o.from) to #swatch(seats.at(o.to)) #names.at(o.to), against #swatch(seats.at(o.target)) #names.at(o.target)],
    [gain for #names.at(o.from)], [$+#fixed(o.gainFrom, d: 4)$],
    [gain for #names.at(o.to)], [$+#fixed(o.gainTo, d: 4)$],
    [margin], [$#ex.deals.social.dealMargin$],
    [result], [#if o.accepted [accepted] else [declined]],
  )
}))[
  In the example game the players made #ex.deals.count offers, and #ex.deals.accepted were
  accepted. The picture shows the first, at turn #ex.deals.offers.at(0).turn. Both sides expect to
  gain a little more than the margin. Among every deal it may offer, a proposer picks the one with
  the largest gain times the estimated chance that the other side accepts (@sec:opponent). It
  offers nothing with less than a one-in-four chance.
]

The gains are small. The network values most truces within a few thousandths of an expected
placing. That is why the margin is #ex.deals.social.dealMargin, and why the weights are stored
precisely enough to tell such gains apart (@sec:net).

*The deal side of a hit.* When the planner scores a move that hits, line 3 of @alg:plan adds a
term for what the hit does between the players:

#translate(
  [hitting someone you promised not to hit (a betrayal)], [$-#ex.deals.social.betrayCost times$ their trust in you],
  [hitting your truce's target], [$+#ex.deals.social.targetHit$, plus a little more the further it leads],
  [hitting someone you hold a grudge against], [$+#ex.deals.social.vengeance times$ the grudge (0 to 3)],
)

In the example, green had hit red a few turns before, and red's grudge had faded to
#fixed(ex.social.grudge.at(me).at(2), d: 2). The hit on green gains
#fixed(ex.social.grudge.at(me).at(2), d: 2) × #ex.deals.social.vengeance = #fixed(hit.bonus, d: 4).
A betrayal costs much more: the betrayer leaves every deal with the victim, the victim's trust
falls by 0.5, they will not deal again for three rounds, and the rest of a shared truce trusts the
betrayer less. There is one exception. Hitting a truce ally is a _relay_, not a betrayal, when the
bonus throw it earns has a real chance of hitting the target, which is far ahead.

The penalties for a betrayal make promises worth keeping. Kramár and colleagues studied computer
agents in the negotiation game Diplomacy in 2022. Agents that broke agreements won more often among
honest agents unless the others punished them, and with punishment, breaking agreements stopped
paying. Lost trust and grudges are that punishment. Because they are among the network's inputs,
the network has learned their cost from self-play.

#takeaway[A player accepts a deal when the network says it is better placed with the deal than without. A hit's score includes what the hit does to trust and grudges.]

= Reading the other players <sec:opponent>

#question[How does a computer guess whether its offer will be accepted?]

Whether a player accepts depends on their personality, which shows only in their play. So every
player keeps a belief about every other player's personality. The belief is a probability for each
of the five personalities, starting at 40% balanced and 15% for each of the others, and
`opponent.ts` updates it after every move that player makes.

#definition(title: [The personality update])[
  For a move chosen among alternatives, each personality $sigma$ gives each alternative $a$ a score
  $U_sigma (a)$ from six facts about the move: progress, players hit, landing on a safe square,
  lining up a pair, reaching the centre, and how many throws would let an opponent hit back. With $p_sigma (a) = e^(U_sigma (a) \/ 2.5) \/ Z_sigma$, where $Z_sigma = sum_a e^(U_sigma (a) \/ 2.5)$,
  the likelihood of the chosen move $c$ is $L_sigma = max(0.015, p_sigma (c))$, and the belief
  becomes $P(sigma) prop P(sigma) dot L_sigma^(0.55)$.
]

This is Bayes' rule with two changes that weaken each update. The temperature 2.5 makes each
personality's choices likely but not certain. The power 0.55 counts each move as about half the
evidence it would otherwise be. So one unusual move does not decide a player's personality, while
a run of similar moves does. The floor of 0.015 keeps any personality from being ruled out for
good.

#figure(drawing(stacked(range(3).map(k => ([#names.at(k + 1)],
  ex.beliefs.atExample.at(k).enumerate().map(((i, p)) => (p, style-colours.at(i)))
)))), caption: brief([Beliefs about personalities], [Red's belief about each opponent's
  personality at the example turn, with one colour per personality:
  #range(5).map(i => [#swatch(style-colours.at(i)) #ex.beliefs.styles.at(i)]).join(", ").
  All four computers in the example game are balanced.]))

At the example turn, after #ex.turnNumber turns, red's beliefs have moved only a little from the
starting probabilities. Every player in this game is balanced, and balanced play mixes every kind
of move. A proposer turns the belief into a chance of acceptance by adding up the probabilities of
the personalities whose margin the deal's gain clears.

#takeaway[Each player keeps a slow-moving Bayesian estimate of every other player's personality, and uses it to judge whether an offer is worth making.]

= The outlook bar <sec:outlook>

#question[How does the bar above the board turn the network's numbers into chances of winning?]

The network gives each player's expected placing. The bar shows each player's chance of taking
the next open place. To get one from the other, the page models the race as a draw. First place
goes to a player picked with probability in proportion to their _strength_, second place to one of
the rest picked the same way, and so on.

#definition(title: [Plackett–Luce])[
  Given strengths $w_1, dots, w_n > 0$, an order $o_1, dots, o_n$ of the players has probability
  $ P(o) = product_(k=1)^n w_(o_k) / (w_(o_k) + w_(o_(k+1)) + dots + w_(o_n)). $
  A player's chance of first place is $w_i \/ sum_j w_j$, and their expected placing follows by
  summing over all $n!$ orders, 24 for four players.
]

The page searches for the strengths whose expected placings match the network's, then reads off
each player's chance of first place. Mid-turn, the position the mover will reach is not yet
settled. `outlook.ts` averages owed throws over their odds and plays out held values as Hard would
play them.

#figure(drawing(stacked((
  ([before the throw], ex.outlook.before.enumerate().map(((p, x)) => (x, seats.at(p)))),
  ([holding 8 and 2], ex.outlook.holding.enumerate().map(((p, x)) => (x, seats.at(p)))),
), w: 9cm)), caption: brief([The outlook], [The outlook bar at the example turn: each player's
  chance of first place before red throws, and once it holds an 8 and a 2.]))

Before throwing, red's chance of first place was #pct(ex.outlook.before.at(me)). Holding an
8 and a 2, with a hit available, it is #pct(ex.outlook.holding.at(me)). At the end of the game the
page replays these chances turn by turn as a race chart, with the lead changes and the biggest
single swing.

#takeaway[The bar fits a simple model of a race to the network's expected placings, so the chances it shows agree with the judge the computers play by.]
