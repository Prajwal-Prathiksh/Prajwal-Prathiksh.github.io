// How Four in a Row's computer plays: the board as two 49-bit numbers and the bit tricks that play
// and judge it, the perfect-play solver (negamax, alpha-beta pruning, safe moves, move ordering,
// the transposition table and null-window bisection), the opening book, the weaker levels'
// heuristic search, and the coach's board reading. The worked example (figures/example.json) comes
// from figures.ts and the real engine; the live figures (`live`) run that engine on the page.

#import "../arcade.typ": *

#let ex = json("figures/example.json")
#let first = palette.terra
#let second = palette.marigold
#let m-colour = rgb("#2f5f9e")
#let p-colour = palette.terra
#let cols = "abcdefg"
#let col(c) = raw(cols.at(c))

/// A whole number with thousands separated by commas: 3,503,195.
#let num(n) = str(n).clusters().rev().chunks(3).map(c => c.rev().join()).rev().join(",")

/// The board after `moves`, as a drawing: coins in the players' colours. `labels` puts a line of
/// text under each column; `numbers` writes each coin's move number on it; `rings` (pairs of
/// column and row, row 0 at the bottom) circles empty cells, such as threats.
#let board(moves, labels: none, numbers: false, rings: (), pick: none, rows: false, cell: 0.62cm) = {
  let heights = (0,) * 7
  let coins = ()
  for (i, c) in moves.enumerate() {
    coins.push((c, heights.at(c), if calc.even(i) { first } else { second }, i + 1))
    heights.at(c) += 1
  }
  let w = 7 * cell
  let h = 6 * cell
  box(width: w, height: h + if labels != none { 0.9cm } else { 0cm }, {
    place(rect(width: w, height: h, radius: 6pt, fill: m-colour))
    for c in range(7) {
      for r in range(6) {
        place(dx: c * cell + cell * 0.12, dy: (5 - r) * cell + cell * 0.12,
          circle(radius: cell * 0.38, fill: rgb("#f3ede2")))
      }
    }
    for (c, r, colour, n) in coins {
      place(dx: c * cell + cell * 0.12, dy: (5 - r) * cell + cell * 0.12, circle(radius: cell * 0.38, fill: colour,
        if numbers { align(center + horizon, text(cell * 0.4, weight: "bold", fill: white, str(n))) }))
    }
    for (c, r) in rings {
      place(dx: c * cell + cell * 0.06, dy: (5 - r) * cell + cell * 0.06,
        circle(radius: cell * 0.44, stroke: (paint: palette.emerald, thickness: 1.6pt, dash: "dashed")))
    }
    if pick != none {
      let (c, r) = pick
      place(dx: c * cell + cell * 0.04, dy: (5 - r) * cell + cell * 0.04, circle(radius: cell * 0.46, stroke: 2pt + palette.marigold))
    }
    if rows {
      // Each row's number at the side, in the colour of the player whose good row it is.
      for r in range(6) {
        place(dx: w + 0.12cm, dy: (5 - r) * cell + cell * 0.25, text(7pt, weight: "bold",
          fill: if calc.even(r) { first } else { second }, str(r + 1)))
      }
    }
    if labels != none {
      for c in range(7) {
        place(dx: c * cell, dy: h + 0.15cm, box(width: cell, align(center, text(6.5pt, fill: black, labels.at(c)))))
      }
    }
  })
}

/// The bit numbering: a 7 by 7 grid, column a on the left, each cell showing its bit; the top row
/// is the spare bit of each column, which never holds a coin.
#let bit-layout(cell: 0.58cm) = box(width: 7 * cell + 0.5cm, height: 7 * cell + 0.5cm, {
  for c in range(7) {
    for r in range(7) {
      let spare = r == 6
      place(dx: 0.5cm + c * cell, dy: (6 - r) * cell, rect(width: cell, height: cell,
        fill: if spare { luma(242) } else { rgb("#dfe8f5") }, stroke: (paint: luma(160), thickness: 0.5pt, dash: if spare { "dotted" } else { none }),
        align(center + horizon, text(6.5pt, fill: if spare { luma(140) } else { luma(30) }, str(c * 7 + r)))))
    }
    place(dx: 0.5cm + c * cell, dy: 7 * cell + 0.1cm, box(width: cell, align(center, text(7pt, fill: black, cols.at(c)))))
  }
  for r in range(7) {
    place(dx: 0cm, dy: (6 - r) * cell + cell * 0.25, box(width: 0.4cm, align(right, text(6.5pt, fill: black,
      if r == 6 { "spare" } else { str(r + 1) }))))
  }
})

/// One column's seven bits as a stack, bottom bit at the bottom: `bits` is seven characters,
/// bottom first. `colour` fills the ones; the top cell is the spare bit.
#let column-bits(bits, colour: m-colour, cell: 0.46cm) = box(width: cell + 0.1cm, height: 7 * cell, {
  for r in range(7) {
    let on = bits.at(r) == "1"
    place(dx: 0.05cm, dy: (6 - r) * cell, rect(width: cell, height: cell,
      fill: if on { colour } else if r == 6 { luma(242) } else { white },
      stroke: (paint: luma(150), thickness: 0.5pt, dash: if r == 6 { "dotted" } else { none }),
      align(center + horizon, text(7pt, fill: if on { white } else { luma(140) }, bits.at(r)))))
  }
})

/// Dropping a coin into the example's column, as one picture: the column's bits before, its
/// bottom bit, the sum, and the _or_, side by side with arrows and a label under each.
#let drop-picture(gap: 2.3cm) = {
  let c = ex.drop.col
  let slice(bits) = bits.slice(c * 7, c * 7 + 7)
  let frames = (
    (slice(ex.drop.m), m-colour, [$m$]),
    (slice(ex.drop.bottom), palette.marigold, [$b_c$]),
    (slice(ex.drop.sum), palette.emerald, [$m + b_c$]),
    (slice(ex.drop.after), m-colour, [$m or (m + b_c)$]),
  )
  let ops = ([$+$], [$=$], [$->$])
  box(width: 3 * gap + 1.75cm, height: 4.1cm, {
    for (k, (bits, colour, label)) in frames.enumerate() {
      place(dx: k * gap + 0.45cm, dy: 0cm, column-bits(bits, colour: colour))
      place(dx: k * gap - 0.35cm, dy: 3.4cm, box(width: 2.1cm, align(center, text(7pt, fill: black, label))))
    }
    for (k, op) in ops.enumerate() {
      place(dx: k * gap + 1.35cm, dy: 1.45cm, box(width: gap - 0.9cm, align(center, text(10pt, fill: black, op))))
    }
  })
}

/// A 49-bit number drawn as the board it stands for (six rows; the spare row is left out): a
/// filled square for each 1. `bits` is 49 characters, bit 0 first.
#let grid-bits(bits, colour: p-colour, cell: 0.3cm) = box(width: 7 * cell, height: 6 * cell, {
  for c in range(7) {
    for r in range(6) {
      let on = bits.at(c * 7 + r) == "1"
      place(dx: c * cell, dy: (5 - r) * cell, rect(width: cell, height: cell,
        fill: if on { colour } else { white }, stroke: 0.4pt + luma(170)))
    }
  }
})

/// Finding four along the bottom row, as one picture: the player's coins, the shifted copies and
/// the _ands_, left to right with arrows and a label under each.
#let four-picture(gap: 2.75cm, cell: 0.3cm) = {
  let frames = (
    (ex.four.stones, p-colour, [$s$]),
    (ex.four.shifted, palette.marigold, [$s >> 7$]),
    (ex.four.pairs, palette.emerald, [$x = s and (s >> 7)$]),
    (ex.four.pairsShifted, palette.marigold, [$x >> 14$]),
    (ex.four.result, palette.emerald, [$x and (x >> 14)$]),
  )
  box(width: 4 * gap + 7 * cell + 0.4cm, height: 6 * cell + 0.8cm, {
    for (k, (bits, colour, label)) in frames.enumerate() {
      place(dx: k * gap + 0.2cm, dy: 0cm, grid-bits(bits, colour: colour, cell: cell))
      place(dx: k * gap - 0.15cm, dy: 6 * cell + 0.2cm, box(width: 7 * cell + 0.7cm, align(center, text(6.5pt, fill: black, label))))
      if k < 4 {
        place(dx: k * gap + 7 * cell + 0.25cm, dy: 3 * cell - 0.2cm, box(width: gap - 7 * cell - 0.1cm, align(center, text(9pt, fill: black, sym.arrow.r))))
      }
    }
  })
}

/// The alpha-beta example tree at `stage` 1 to 3: you choose between moves A and B, the opponent
/// then chooses a reply. Values are from your side.
#let ab-tree(stage) = {
  let node(x, y, label, kind: "you", faded: false, dashed: false) = place(dx: x - 0.32cm, dy: y - 0.32cm,
    box(width: 0.64cm, height: 0.64cm, {
      let stroke = (paint: if faded { luma(190) } else { luma(60) }, thickness: 0.7pt, dash: if dashed { "dashed" } else { none })
      if kind == "you" { rect(width: 100%, height: 100%, radius: 2pt, stroke: stroke, fill: white) }
      else { circle(radius: 0.32cm, stroke: stroke, fill: white) }
      place(center + horizon, text(7pt, fill: if faded { luma(170) } else { luma(30) }, label))
    }))
  let edge(x1, y1, x2, y2, faded: false, dashed: false) = place(line(start: (x1, y1 + 0.32cm), end: (x2, y2 - 0.32cm),
    stroke: (paint: if faded { luma(200) } else { luma(110) }, thickness: 0.6pt, dash: if dashed { "dashed" } else { none })))
  let (rx, ry) = (3.2cm, 0.4cm)
  let (ax, bx, ly) = (1.4cm, 5cm, 1.9cm)
  let fy = 3.4cm
  box(width: 6.6cm, height: 4.3cm, {
    edge(rx, ry, ax, ly)
    edge(rx, ry, bx, ly, faded: stage < 2)
    edge(ax, ly, 0.7cm, fy)
    edge(ax, ly, 2.1cm, fy)
    edge(bx, ly, 4.2cm, fy, faded: stage < 2)
    edge(bx, ly, 5cm, fy, faded: stage < 3, dashed: stage >= 3)
    edge(bx, ly, 5.8cm, fy, faded: stage < 3, dashed: stage >= 3)
    node(rx, ry, if stage < 3 { sym.gt.eq + " 3" } else { "3" })
    node(ax, ly, "3", kind: "them")
    node(bx, ly, if stage < 2 { "?" } else { sym.lt.eq + " 2" }, kind: "them", faded: stage < 2)
    node(0.7cm, fy, "3")
    node(2.1cm, fy, "5")
    node(4.2cm, fy, if stage < 2 { "?" } else { "2" }, faded: stage < 2)
    node(5cm, fy, "?", faded: true, dashed: stage >= 3)
    node(5.8cm, fy, "?", faded: true, dashed: stage >= 3)
    place(dx: 0cm, dy: 2.3cm, text(6pt, fill: black)[A])
    place(dx: 5.5cm, dy: 2.3cm, text(6pt, fill: if stage < 2 { luma(170) } else { black })[B])
    if stage >= 3 { place(dx: 4.4cm, dy: 4cm, text(6pt, fill: black)[not searched]) }
  })
}

/// The narrowing searches of the example, one row per search: the range the exact score can
/// still be in after it, on a line from the lowest to the highest score possible.
#let window-picture(w: 8cm) = {
  let lo0 = -calc.quo(42 - ex.moves.len(), 2)
  let hi0 = calc.quo(43 - ex.moves.len(), 2)
  let x(v) = (v - lo0) / (hi0 - lo0) * w
  let rows = ()
  let (lo, hi) = (lo0, hi0)
  for (med, r) in ex.trace {
    if r <= med { hi = r } else { lo = r }
    rows.push((med: med, above: r > med, lo: lo, hi: hi))
  }
  box(width: w + 3.4cm, height: (rows.len() + 1) * 0.62cm + 0.3cm, {
    let row(k, lo, hi, label, med: none) = {
      let y = k * 0.62cm
      place(dx: 0cm, dy: y, box(width: 3.2cm, text(6.5pt, fill: black, label)))
      place(dx: 3.4cm, dy: y + 0.2cm, line(length: w, stroke: 0.5pt + luma(170)))
      place(dx: 3.4cm + x(lo), dy: y + 0.08cm, rect(width: calc.max(x(hi) - x(lo), 2pt), height: 0.24cm, radius: 2pt, fill: palette.emerald.lighten(30%)))
      if med != none { place(dx: 3.4cm + x(med + 0.5) - 0.5pt, dy: y, line(start: (0pt, 0pt), end: (0pt, 0.4cm), stroke: 1pt + palette.terra)) }
    }
    row(0, lo0, hi0, [possible: #lo0 to #hi0])
    for (k, rw) in rows.enumerate() {
      row(k + 1, rw.lo, rw.hi, [above #rw.med? #if rw.above [yes] else [no]], med: rw.med)
    }
    let y = (rows.len() + 1) * 0.62cm
    for v in (lo0, 0, hi0) {
      place(dx: 3.4cm + x(v) - 0.3cm, dy: y - 0.1cm, box(width: 0.6cm, align(center, text(6pt, fill: black, str(v)))))
    }
  })
}

/// Lines of four through each cell of the empty board, as a heat map: 3 in a corner, 13 in the
/// middle of the centre column.
#let lines-picture(cell: 0.5cm) = box(width: 7 * cell, height: 6 * cell, {
  for c in range(7) {
    for r in range(6) {
      let n = ex.coach.lines.at(c).at(r)
      place(dx: c * cell, dy: (5 - r) * cell, rect(width: cell, height: cell, stroke: 0.4pt + white,
        fill: palette.emerald.lighten(100% - n / 13 * 75%),
        align(center + horizon, text(6.5pt, fill: luma(20), str(n)))))
    }
  }
})

#show: arcade.with(
  slug: "four-in-a-row",
  title: [How Four in a Row's computer never loses],
  subtitle: [A companion to the game: the board as two numbers, a search that proves the result,
    the tricks that make it fast, and the levels below it],
  date: [November 2026],
  abstract: [
    The Hard computer in Four in a Row plays perfectly whenever it can prove a move wins. This
    companion explains each idea that lets it do that in a browser. The board fits in two 49-bit
    numbers, so dropping a coin is one addition and spotting four in a row is a few shifts. A
    search called negamax plays the game out to the end. Alpha-beta pruning, a filter for safe
    moves, a good move order and a table of positions already solved let it skip almost all of
    the tree. Null-window searches then find the exact score by bisection. The first moves come
    from an opening book proven offline. Finally, the weaker levels and the coach show how to play
    well without proving anything. This companion builds on the Tic-tac-toe companion's game trees
    and minimax.
  ],
)

= The board as two numbers <sec:bits>

#question[How can a computer look at millions of positions a second?]

A computer is fastest when it treats a position as numbers. One instruction combines 32 or 64 bits
at once. So the solver does not store a grid of cells. It gives every cell one bit of a number and
works on whole numbers.

#scene(bit-layout())[
  The cells are numbered column by column from the bottom left: column #col(0) holds bits 0 to 6,
  column #col(1) bits 7 to 13, and so on to bit 48. Each column has seven bits for its six cells. The
  seventh bit, the *spare bit*, sits on top and never holds a coin. It keeps columns apart, as the
  next two sections show.
]

A position needs two such numbers. One, $p$, has a 1 for each coin of the player to move, called
the mover below. The other, $m$ (for _mask_), has a 1 for every coin on the board. The other
player's coins are the bits in $m$ but not in $p$.

#translate(
  [the coins of the player to move], $p$,
  [every coin on the board], $m$,
  [the other player's coins], $p xor m$,
  [the bit of the cell in column $c$, row $r$, both counted from 0], $2^(7c + r)$,
  [the bottom cell of column $c$], $b_c = 2^(7c)$,
)

#scene(side: left, board(ex.moves, numbers: true))[
  The running example has #ex.moves.len() coins, #swatch(first) the first player's red coins and
  #swatch(second) the second player's yellow coins, numbered in the order they were played. The first player is to
  move, so $p$ holds the red coins and $m$ all ten. Every later section starts from this
  position.
]

#takeaway[Two 49-bit numbers hold the board: the mover's coins, and every coin.]

= Dropping a coin <sec:drop>

#question[How does adding one number drop a coin into a column?]

In a column, the coins fill the cells from the bottom up with no gaps. In bits, a column of height
$h$ is $h$ ones followed by zeros. Adding the column's bottom bit to that pattern is binary
addition with a carry. Each $1 + 1$ makes 0 and carries 1 up through the ones, until the carry
reaches the first 0, which is the lowest empty cell.

#figure(drawing(drop-picture()), caption: brief([Dropping a coin], [Dropping a coin into column
  #col(ex.drop.col) of the example, which holds four coins. Each column is drawn with its bottom
  bit at the bottom. Adding the bottom bit carries up to the first empty cell, and an _or_ keeps
  the coins below it.])) <fig:drop>

#theorem(title: [the carry finds the lowest empty cell])[
  If column $c$ holds $h < 6$ coins, then within column $c$, $m + b_c$ has exactly one bit set. That
  bit is bit $h$, the lowest empty cell. The other columns of $m$ are unchanged.
] <thm:carry>

#proof[
  Within column $c$, $m$ reads $2^h - 1$, with bits $0, dots, h - 1$ set. Adding $b_c$ adds 1
  there, and $2^h - 1 + 1 = 2^h$. Since $h <= 5$, the result stays below the spare bit, so no carry
  leaves the column and the other columns are untouched.
]

So $m or (m + b_c)$ is $m$ with the new coin added. The turn passes at the same time. The player
who just moved becomes the other player, and the other player becomes the mover. The new mover's
coins are $p xor m$, computed from the board before the drop.

#let play = (
  require[a position $(p, m)$; a column $c$ with room],
  ensure[the position after the player to move drops a coin in $c$],
  ln(0, [$p <- p xor m$], note: [the other player's coins: they move next]),
  ln(0, [$m <- m or (m + b_c)$], note: [the carry stops at the lowest empty cell]),
)

#algorithm(caption: brief([Playing a move], [Playing a move, as `Position.play` in `src/games/four-in-a-row/rules.ts`.]),
  pseudocode(play)) <alg:play>

#takeaway[One addition drops a coin. The carry runs up the column to its lowest empty cell.]

= Spotting four in a row <sec:four>

#question[How can a few shifts find four in a row anywhere on the board?]

Shifting a number right by $d$ bits moves every coin $d$ cells back along the numbering. Because
every column takes seven bits, each value of $d$ is one step in one direction on the board:
$d = 1$ is one row down, $d = 7$ one column left, $d = 6$ one column left and one row up, and
$d = 8$ one column left and one row down.

#translate(
  [a line up a column, each coin moved one row down], $d = 1$,
  [a line along a row, each coin moved one column left], $d = 7$,
  [a diagonal rising to the left, each coin moved one column left and one row up], $d = 6$,
  [a diagonal falling to the left, each coin moved one column left and one row down], $d = 8$,
  [pairs, the cells whose neighbour $d$ along is also yours], $x = s and (s >> d)$,
  [fours, the pairs whose pair $2d$ along is also yours], $x and (x >> 2d)$,
)

#figure(drawing(four-picture()), caption: brief([Finding four], [Finding four along the bottom
  row. The shift $s >> 7$ moves every coin one column left, and the _and_ keeps the coins with a
  neighbour to their right, the pairs. The same steps two columns over leave one bit, at the
  four's first cell.])) <fig:four>

#theorem(title: [shifts find exactly the fours])[
  For $d in {1, 6, 7, 8}$, bit $i$ of $x and (x >> 2d)$, with $x = s and (s >> d)$, is set exactly when
  bits $i$, $i + d$, $i + 2d$ and $i + 3d$ of $s$ are all set, and those four bits are four cells in a
  line on the board.
] <thm:four>

#proof[
  Bit $i$ of $x$ is set when bits $i$ and $i + d$ of $s$ are. Bit $i$ of $x >> 2d$ is set when bits
  $i + 2d$ and $i + 3d$ are. Their _and_ needs all four. Four bits $d$ apart are four cells in a
  line unless the line runs off the top or the bottom of the board, and every such step lands on a
  spare bit. One row up from row 6 is the column's spare bit. One row down from row 1, a step of
  $d = 6$ to the next column, is the previous column's spare bit. Spare bits are never set in $s$,
  and neither are bits past 48, beyond column #col(6).
]

The four directions together take eight shifts and eight _ands_ on two numbers, whatever the
position. Checking cell by cell would look at 69 lines of four.

#live("bitboard", props: (moves: ex.moves), caption: brief([The bits at work], [Drop coins and
  watch the operations: the addition that drops each coin, the turn passing, and the shifts that
  look for four.]), board(ex.moves))

#takeaway[Every rule of the game is a few bit operations on two numbers, the same work in every position.]

= Searching to the end <sec:negamax>

#question[Can the computer know, not guess, that a move wins?]

The Tic-tac-toe companion's minimax plays every game to its end. Four in a Row has about
4.5 trillion positions, so no computer searches them all at every move. But the solver only has to
prove the result of the current position, and the next sections show that most of the tree does
not affect that result. This section defines the score the solver proves.

#definition(title: [score])[
  A position's *score* is from the side of the player to move, with best play by both: $22 - n$ if
  that player wins with their $n$th coin of the game, $n - 22$ if they lose to the opponent's $n$th
  coin, and 0 for a draw. Each player has 21 coins, so a win scores from 1 to 18.
] <def:score>

Like Tic-tac-toe's $10 - d$, the score ranks quick wins above slow ones and slow losses above quick
ones. Because the score is always from the mover's side, one function works for both players. The
opponent's best reply is the mover's worst, so a position's score is the largest of $-"score"$ over
its moves. This form of minimax is called *negamax*.

#translate(
  [a position's score], $v(P) = max_("move" c) -v(P + c)$,
  [a win with the mover's $n$th coin], $22 - n$,
  [a loss to the opponent's $n$th coin], $n - 22$,
  [a full board without a four], $0$,
)

In the example, the first player is to move with five coins down, so the earliest possible win
comes with the sixth coin. The scores of the seven columns are
$#ex.scores.map(s => if s == none { "full" } else { str(s) }).join(", ")$, so the best move, column #col(ex.scores.position(s => s == calc.max(..ex.scores.filter(v => v != none)))), wins with coin
#(22 - calc.max(..ex.scores.filter(v => v != none))).

#takeaway[Negamax scores every position from the mover's side, so one function plays both players.]

= Alpha-beta pruning <sec:alphabeta>

#question[How can a search skip most moves and still be exact?]

Suppose you have two moves, A and B, and the opponent replies to each. You have searched A. Its two
replies leave you 3 and 5, and the opponent will pick the one worse for you, so A is worth 3. Next
you search B, and its first reply leaves you 2.

#let negamax = (
  require[a position where the player to move cannot win at once; a window $(alpha, beta)$],
  ensure[the exact score if it lies inside the window, else a bound on the side it lies],
  ln(0, [*if* every move hands the opponent a win: *return* a loss], note: [safe moves, below]),
  ln(0, [narrow $(alpha, beta)$ to the scores still possible with the coins left]),
  ln(0, [narrow $beta$ to the bound stored for this position], note: [the transposition table]),
  ln(0, [*for* each safe move, the most threatening first], note: [move ordering]),
  ln(1, [$s <- -$negamax(the position after it, $(-beta, -alpha)$)]),
  ln(1, [*if* $s >= beta$: *return* $s$], note: [cut-off: the opponent avoids this position]),
  ln(1, [$alpha <- max(alpha, s)$], note: [the best score so far]),
  ln(0, [store $alpha$ as this position's bound; *return* $alpha$]),
)

#algorithm(caption: brief([Negamax with alpha-beta], [Negamax with alpha-beta pruning, as `Solver.negamax` in `src/games/four-in-a-row/rules.ts`.]),
  pseudocode(negamax)) <alg:negamax>

#story()
#step([Search the first move], code: (label: <alg:negamax>, lines: negamax), focus: (5, 7), window: 1, ab-tree(1))[
  Move A's replies leave you 3 and 5, and the opponent takes 3. You are now sure of at least 3.
  That value is $alpha$, the score the mover is already sure of.
]
#step([The second move's first reply], code: (label: <alg:negamax>, lines: negamax), focus: (5,), window: 1, ab-tree(2))[
  B's first reply leaves you 2. Whatever B's other replies are, the opponent can hold B to 2 or less,
  and you already have 3.
]
#step([Cut off], code: (label: <alg:negamax>, lines: negamax), focus: (6,), window: 1, ab-tree(3))[
  So the search skips B's other replies. In negamax terms, B's first reply, scored from the
  opponent's side, already reaches $beta = -alpha$, the most you would allow. Stopping there is a
  *cut-off*. The answer, 3, is exact.
]

The search passes the two numbers down as a *window* $(alpha, beta)$. The lower end, $alpha$, is
the score the mover is already sure of elsewhere. The upper end, $beta$, is the score above which
the opponent will not let the game reach this position. A move scoring $beta$ or more ends the
search of its position, because the opponent will avoid that position anyway.

#lemma(title: [what alpha-beta returns])[
  Let $v$ be a position's score. Negamax with window $(alpha, beta)$ returns $v$ when
  $alpha < v < beta$; a value $r$ with $v <= r <= alpha$ when $v <= alpha$; and a value $r$ with
  $beta <= r <= v$ when $v >= beta$.
] <lem:window>

#proof[
  By induction on the depth of the tree below the position. A move is cut off only after one of its
  siblings reached $beta$, so the position's score is at least $beta$ whatever the skipped moves are
  worth, and the value returned is a true lower bound. When no move reaches $beta$, every move was
  searched with the window narrowed only by scores already achieved, so the largest value seen is
  exact if it beats $alpha$, and an upper bound otherwise.
]

How much alpha-beta saves depends on the order of the moves. A cut-off comes as soon as the search
tries a good enough move, so trying the best move first saves the most. With the best move always
first, a search of depth $d$ with $b$ moves per position visits about $b^(d \/ 2)$ positions
instead of $b^d$. In the same time, the search goes twice as deep.

#takeaway[Alpha-beta skips every move that cannot change the answer. With good move ordering, that is most of the moves.]

= Fewer moves to try <sec:safe>

#question[Which moves can the solver rule out before searching them at all?]

The solver never searches a move that loses at once. Before it searches anything, it also narrows
the window by counting coins.

- *Win at once.* If the player to move can complete four, the score is known. The solver calls the
  search only on positions where that is not possible.
- *Forced blocks.* If the opponent has a cell where they would win next, the only move worth
  searching is the one that fills it. If they have two such cells, the position is lost, because
  one block cannot stop both.
- *Never under a threat.* A coin directly below the opponent's winning cell lets them play there
  next, so the solver drops those moves too.

#scene(board(ex.moves, rings: ex.coach.threats.map(t => (t.c, t.r))))[
  The example has one such cell, ringed. Column #col(ex.coach.threats.at(0).c), row
  #(ex.coach.threats.at(0).r + 1) would complete four for the first player. It cannot be played yet,
  because the cell under it is empty. The second player must not fill that empty cell, and the
  first player should not either, because the second player could then block.
]

The narrower window comes from counting coins. A player who cannot win with their next coin wins
at best with the one after. A game cannot last past the 42nd coin. So before searching, the solver
shrinks $(alpha, beta)$ to the scores still possible, in line 2 of @alg:negamax.

The solver finds the safe moves with the same shifts as the four check. The shifts find the cells
that would complete four for a player, in every direction at once. A move is safe when it neither
leaves such a cell of the opponent's playable nor sits right under one.

#takeaway[Before searching, the solver drops every move that loses at once and narrows the window by counting coins.]

= Trying the best move first <sec:ordering>

#question[In what order should the solver try the moves?]

Alpha-beta cuts off as soon as it finds a good enough move, so the solver tries the likeliest good
moves first. For each safe move, it counts the empty cells that would complete four for the mover
once that coin is down. These cells are the move's *threats*. Moves that make more threats go
first, and ties go to the more central column. A central coin is on more lines of four than an edge
coin.

#scene(lines-picture())[
  Each cell shows the number of lines of four through it on the empty board, from 3 in a corner to
  13 in the middle of the centre column. That is why the search, the opening book and the coach all
  prefer the middle. It is also why the solver breaks ties in the column order
  #(3, 2, 4, 1, 5, 0, 6).map(c => cols.at(c)).join(", ").
]

#takeaway[Searching the most threatening, most central moves first makes cut-offs come early.]

= Remembering positions <sec:table>

#question[Why would the solver search the same position twice?]

#scene(box({
  board((3, 2, 4), numbers: true, cell: 0.5cm)
  h(0.6cm)
  board((4, 2, 3), numbers: true, cell: 0.5cm)
}))[
  Different orders of the same moves reach the same position. Here the first player plays #col(3)
  and #col(4) and the second player plays #col(2), in two orders. The search below the two boards
  would be identical, so the solver records what it learned about each position it finishes.
]

The solver keeps these records in a *transposition table* of about four million slots. Each slot
holds a position's key and an upper bound on its score. The bound is the value of $alpha$ when the
position's search ended, in line 8 of @alg:negamax. When the position comes up again, the bound
narrows $beta$ before the search tries any move. Often the narrowed window is enough to return at
once.

The key must tell positions apart, and one addition builds such a key.

#theorem(title: [one number identifies a position])[
  The key $p + m$ determines the position. The height of every column and the owner of every coin
  can be read back from it.
] <thm:key>

#proof[
  Take one column with $h$ coins. In that column, $m$ is $2^h - 1$, and $p$ is some number $q$ with
  $0 <= q <= 2^h - 1$, because the mover's coins are a subset of the column's coins. So the column
  of $p + m$ is $2^h - 1 + q$, a number from $2^h - 1$ to $2^(h + 1) - 2$. These ranges do not
  overlap for different $h$, so the column's value gives $h$, and then $q$. The largest value,
  $2^7 - 2$, still fits in seven bits, so no carry crosses into the next column.
]

Each slot stores less than the 49-bit key. A position's slot number is the key modulo the table's
size, a prime above $2^(17)$, and the slot stores only the key's low 32 bits. By the Chinese
remainder theorem, the slot number and the low 32 bits together identify a 49-bit key exactly, so
no two positions can be confused.

#takeaway[The transposition table records finished positions, keyed by $p + m$, so the solver does not search the same position twice.]

= The exact score <sec:window>

#question[Alpha-beta proves bounds. How does the solver find the exact score?]

By @lem:window, a search with the narrowest window, $(s, s + 1)$, called a null window, answers
whether the score is above $s$. Null windows also cause the most cut-offs. So the solver finds the
exact score by bisection. It keeps the range the score can be in and halves that range with one
null-window search at a time.

#let bisect = (
  require[a position where the player to move cannot win at once],
  ensure[its exact score],
  ln(0, [$("lo", "hi") <-$ the lowest and highest scores possible with the coins left]),
  ln(0, [*while* $"lo" < "hi"$]),
  ln(1, [$s <-$ a score between lo and hi, nearer 0], note: [draws and quick results are likeliest]),
  ln(1, [$r <-$ negamax(position, $(s, s + 1)$)], note: [is the score above $s$?]),
  ln(1, [*if* $r <= s$: $"hi" <- r$ *else* $"lo" <- r$]),
  ln(0, [*return* lo]),
)

#algorithm(caption: brief([Exact score by bisection], [The exact score by null-window bisection, as `Solver.solve` in `src/games/four-in-a-row/rules.ts`.]),
  pseudocode(bisect)) <alg:bisect>

#figure(drawing(window-picture()), caption: brief([Narrowing the score], [The example's exact
  score, found in #ex.trace.len() searches. Each search asks whether the score is above the red
  mark, and the green range is what remains possible.]))

The example's score is #ex.score, so the first player wins with coin #(22 - ex.score). Solving
every column's score visited #num(ex.nodes) positions and took #ex.ms milliseconds on the machine
that built this page.

#live("solver", props: (moves: ex.moves), caption: brief([The solver at work], [The solver's
  verdict on every column, computed in your browser. Play a coin and the solver runs again.]),
  drawing(board(ex.moves, labels: ex.verdicts.map(v => v.replace("with coin ", "").replace("to coin ", "")))))

#takeaway[Null-window searches answer yes or no quickly, and bisection turns a few of them into the exact score.]

= The first moves <sec:book>

#question[What about the empty board, where a proof takes minutes?]

Early in a game, few coins are down and the game has the most moves left, so a proof can take
longer than a player would wait. The first player wins with perfect play by opening in the centre,
but a browser cannot prove that during a game. So when the Hard computer moves first, it takes its
early moves from an *opening book*.

The opening book holds a proven winning reply for every position the Hard computer can face as
first player with up to #ex.book.coins coins down, #ex.book.positions positions in all. The tool
`src/games/four-in-a-row/tools/book.ts` builds it offline. Starting from the empty board, the
solver finds a move that keeps the win. The tool then branches on every reply the opponent can
make, and repeats until the positions hold #ex.book.coins coins. It splits the work across worker
threads, each with its own solver.

#scene(box({
  board((3, 2, 3, 1), numbers: true, cell: 0.5cm)
  h(0.6cm)
  board((3, 4, 3, 5), numbers: true, cell: 0.5cm)
}))[
  A position and its mirror image have mirrored answers. If a column wins in one, its mirror column
  wins in the other. So the opening book stores only one position of each pair, the one whose list
  of moves comes first in dictionary order. When a position is missing, the computer looks up its
  mirror.
]

#takeaway[The opening book holds proofs too slow for a browser, computed once offline and looked up during play.]

= Playing without a proof <sec:levels>

#question[What does the computer do when it cannot prove anything in time?]

The Hard computer tries to prove its move within its thinking time, 2.5 seconds by default. The
page runs the search in a background thread, so the board keeps responding to input. When a proof
runs out of time, the computer abandons it and falls back to a *heuristic search*. That search is
alpha-beta negamax only a few moves deep. It scores the positions where it stops with a fixed
*scoring rule* instead of playing them out.

#translate(
  [three of the mover's coins in a window of four, the fourth cell empty], $+12$,
  [two of the mover's coins in such a window], $+3$,
  [three of the opponent's], $-14$,
  [two of the opponent's], $-3$,
  [each of the mover's coins in the centre column], $+3$,
)

The scoring rule looks at every window of four cells that holds coins of only one side, and counts
threes and twos. The opponent's threes weigh a little more, 14 against 12, so the computer prefers
blocking a line to extending its own. A forced win or loss found within the search outranks any
score from the scoring rule.

#cards(columns: 3,
  ([Hard], [Plays from the opening book when it can. Otherwise it looks for a proof of a winning move within the thinking time, and keeps a move proven to draw if it finds no win. Failing both, it runs an 8-move heuristic search. When every move loses, it plays the one that loses latest.]),
  ([Medium], [Always wins at once when it can. Otherwise it runs a 6-move heuristic search over its safe moves and picks at random among the moves within 4 points of the best.]),
  ([Easy], [Takes an immediate win 90% of the time. Searches only 2 moves deep, considers every legal move instead of only the safe ones 40% of the time, and picks at random among moves within 25 points of the best.]),
)

#takeaway[When there is no time for a proof, a shallow search with a scoring rule plays well enough, and random choices among near-best moves make Medium and Easy beatable.]

= Reading the board like a person <sec:coach>

#question[How can a person play well without a solver?]

The game's coach explains positions the way a strong player reads them, with no search at all.

#definition(title: [threat, good row, trapdoor])[
  A *threat* is an empty cell that would complete four for one player. Late in a game the first
  player tends to get the odd rows, 1, 3 and 5, and the second player the even rows. A threat is on
  its owner's *good row* when its row is one of its owner's rows. A *trapdoor* is a threat on a good
  row that cannot be filled yet, because the cell under it is still empty.
] <def:threat>

A trapdoor is strong because of who has to play into the cell under it. As the other columns fill
up, one player is forced to play there. When the threat is on its owner's good row, that player
tends to be the opponent. In the example, the first player's threat at column
#col(ex.coach.threats.at(0).c), row #(ex.coach.threats.at(0).r + 1) is on an even row, a good row
of the second player's, so it is not a trapdoor.

#scene(side: left, board(ex.moves, rows: true, rings: ex.coach.threats.map(t => (t.c, t.r)), pick: (ex.coach.pick.col, ex.coach.pick.r)))[
  The example as the coach reads it. Each row number has the colour of the player whose good row it
  is, #swatch(first) red for the first player's odd rows and #swatch(second) yellow for the second
  player's even rows. The dashed green ring marks the first player's threat on row
  #(ex.coach.threats.at(0).r + 1), a row in the second player's colour. The
  #swatch(palette.marigold, shape: "dot") solid yellow ring marks the rule of thumb's pick.
]

The coach's *rule of thumb* picks a move in this order: win if you can; block if you must; never
fill the cell under the other side's threat; otherwise take the cell on the most open lines of
four. A line is open while only one side has coins in it. Each trapdoor your coin makes counts as
six more lines, and each trapdoor the opponent still has after your move counts as six fewer. In
the example the rule of thumb picks column #col(ex.coach.pick.col), on #ex.coach.pick.open open
lines.

#takeaway[Threats, good rows and open lines let a person play well. The solver proves what they suggest.]
