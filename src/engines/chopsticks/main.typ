// How Chopsticks' computer plays: the positions as pairs of hands and the symmetry that shrinks
// them, the moves, the cycles that keep the game from having a last move, the whole game solved
// backwards from its ends (retrograde analysis) and why each sweep reads a snapshot, the draws
// that are left, the fastest-win and slowest-loss bookkeeping, the repetition rule that ends drawn
// games, the computer's choice from the solution, and what solving costs. The second companion in
// the reading order: it builds on the first's positions, plies and backward induction. The worked
// example (figures/example.json) comes from figures.ts and the real solution; the live figures
// (`live`) run the same solution on the page.

#import "../arcade.typ": *

#let ex = json("figures/example.json")
#let first = palette.terra
#let second = rgb("#2f6db5")
#let win-colour = palette.emerald
#let loss-colour = palette.terra
#let draw-colour = luma(200)

/// A whole number with thousands separated by commas: 17,074.
#let num(n) = {
  let digits = str(n).clusters().rev()
  digits.chunks(3).map(c => c.rev().join()).rev().join(",")
}

/// A value from the solution table (`W5`, `L8`, `D`) in words, for the player to move.
#let say(v) = if v == "D" { "draw" } else if v.starts-with("W") { "wins in " + v.slice(1) } else { "loses in " + v.slice(1) }
/// A move's value from figures.ts (`result`, `plies`) in words, for the player who makes it.
#let say-move(m) = say(if m.result == "D" { "D" } else { m.result + str(m.plies) })

/// One hand as `n` raised fingers out of four, in `colour`; a hand of 0 is out and drawn faint.
#let hand(n, colour, w: 0.62cm) = {
  let finger = w / 5.2
  box(width: w, height: w * 1.15, {
    for k in range(4) {
      let up = k < n
      place(dx: finger * 0.6 + k * finger * 1.15, dy: if up { 0pt } else { w * 0.32 },
        rect(width: finger * 0.85, height: if up { w * 0.62 } else { w * 0.3 }, radius: finger / 2,
          fill: if up { colour } else { none }, stroke: if up { none } else { 0.5pt + colour.lighten(40%) }))
    }
    place(dy: w * 0.55, rect(width: w, height: w * 0.58, radius: w * 0.2,
      fill: if n == 0 { none } else { colour.lighten(55%) }, stroke: 0.6pt + if n == 0 { colour.lighten(40%) } else { colour }))
    place(dy: w * 0.62, box(width: w, align(center, text(w * 0.42, weight: "bold",
      fill: if n == 0 { colour.lighten(40%) } else { luma(30) }, str(n)))))
  })
}

/// Both players' hands, the second player's across the top: `hands` is ((a, b), (c, d)).
#let table-picture(hands, w: 0.62cm) = {
  let (one, two) = hands
  box(grid(columns: 2, column-gutter: 0.25cm, row-gutter: 0.35cm,
    hand(two.at(0), second, w: w), hand(two.at(1), second, w: w),
    hand(one.at(0), first, w: w), hand(one.at(1), first, w: w)))
}

/// `body` centred in a box `width` wide. The web page stretches a scene's picture to its column, so
/// a tall picture made wider is drawn no larger than it needs to be.
#let widen(body, width) = box(width: width, align(center, body))

/// A game as one drawing, `columns` frames to a row: each frame is both players' hands with the move
/// that led there under it. One drawing keeps its own size on the web, where the frames of a
/// filmstrip would each be stretched to the width of a phone.
#let hands-strip(frames, columns: 3, w: 0.55cm) = box(grid(columns: columns, column-gutter: 0.5cm, row-gutter: 0.35cm,
  ..frames.map(f => box(width: 2.6cm, align(center, {
    table-picture(f.hands, w: w)
    v(0.06cm)
    text(7pt, fill: black, if f.move == none [start: red to move] else [#if f.by == 0 [red] else [blue]: #f.move])
  })))))

/// The solution table: one square per position, the mover's hands down the side and the
/// opponent's across the top. Wins and losses decided by sweep `upto` are coloured; with
/// `done`, the positions never decided are marked as the draws they are.
#let solution-grid(upto: 99, done: true, cell: 0.34cm) = {
  let n = ex.hands.len()
  let label(h) = h.map(str).join("·")
  let lab = 0.75cm
  box(width: lab + n * cell, height: lab + n * cell, {
    // Column labels are the opponent's two hands stacked, so they fit over narrow columns.
    for (j, h) in ex.hands.enumerate() {
      place(dx: lab + j * cell, dy: lab - 0.52cm, box(width: cell, align(center,
        text(5pt, fill: black, top-edge: "cap-height", bottom-edge: "baseline", str(h.at(0)) + "\n" + str(h.at(1))))))
    }
    for (i, h) in ex.hands.enumerate() {
      place(dx: 0cm, dy: lab + i * cell + cell * 0.2, box(width: lab - 0.12cm, align(right, text(5pt, fill: black, label(h)))))
      for (j, v) in ex.table.at(i).enumerate() {
        let decided = v != "D" and int(v.slice(1)) <= upto
        let fill = if decided { if v.starts-with("W") { win-colour } else { loss-colour } }
          else if v == "D" and done { draw-colour } else { luma(245) }
        place(dx: lab + j * cell, dy: lab + i * cell, rect(width: cell, height: cell, fill: fill, stroke: 0.3pt + white))
      }
    }
  })
}

/// Bars for the positions each sweep decides: wins above the line, losses below.
#let sweep-bars(h: 1.6cm, w: 8.5cm) = {
  let n = ex.sweeps.len()
  let bw = w / n
  let top = calc.max(..ex.sweeps.map(s => calc.max(s.W, s.L)))
  box(width: w, height: 2 * h + 0.5cm, {
    place(dy: h, line(length: w, stroke: 0.5pt + black))
    for (k, s) in ex.sweeps.enumerate() {
      if s.W > 0 {
        place(dx: k * bw + bw * 0.15, dy: h - h * s.W / top, rect(width: bw * 0.7, height: h * s.W / top, fill: win-colour))
      }
      if s.L > 0 { place(dx: k * bw + bw * 0.15, dy: h, rect(width: bw * 0.7, height: h * s.L / top, fill: loss-colour)) }
      if calc.rem(s.sweep, 4) == 1 { place(dx: k * bw, dy: 2 * h + 0.1cm, box(width: bw, align(center, text(6pt, fill: black, str(s.sweep))))) }
    }
  })
}

/// Every ordered pair of hands (a, b) on a 5 by 5 grid: the pairs the table keeps (a ≤ b, a live
/// hand) tinted, their mirror images faint with the kept pair named, and 0·0 crossed out.
#let fold-picture(cell: 0.72cm) = {
  let lab = 0.5cm
  box(width: lab + 5 * cell, height: lab + 5 * cell, {
    for k in range(5) {
      place(dx: lab + k * cell, dy: 0cm, box(width: cell, align(center, text(6.5pt, fill: black, str(k)))))
      place(dx: 0cm, dy: lab + k * cell + cell * 0.3, text(6.5pt, fill: black, str(k)))
    }
    for a in range(5) {
      for b in range(5) {
        let kept = a <= b and (a > 0 or b > 0)
        let dead = a == 0 and b == 0
        place(dx: lab + b * cell, dy: lab + a * cell, rect(width: cell, height: cell, stroke: 0.4pt + white,
          fill: if kept { first.lighten(55%) } else if dead { luma(235) } else { luma(246) },
          align(center + horizon, text(6.5pt, fill: if kept { luma(20) } else { luma(140) },
            if dead { "out" } else if kept { str(a) + "·" + str(b) } else { "→" + str(b) + "·" + str(a) }))))
      }
    }
  })
}

/// The moves of the rule examples: each position's hands, and its distinct moves listed under them.
#let rules-picture(w: 0.42cm) = grid(columns: 2, column-gutter: 0.8cm, row-gutter: 0.45cm,
  ..ex.rules.map(r => box(width: 3.6cm, {
    align(center, table-picture((r.me, r.op), w: w))
    v(0.1cm)
    set par(leading: 0.4em)
    for m in r.moves { align(center, text(6.5pt, fill: black, m.words)) }
  })))

/// The repetition game as a strip of plies, `per` to a row: each square is the position after that
/// ply, shaded by how often it has come up (once, twice, a third time).
#let repetition-picture(per: 16, cell: 0.34cm) = {
  let plies = ex.repetition.slice(1)
  let rows = calc.ceil(plies.len() / per)
  box(width: per * cell + 0.9cm, height: rows * (cell + 0.12cm), {
    for (k, p) in plies.enumerate() {
      let row = calc.floor(k / per)
      let col = calc.rem(k, per)
      if col == 0 { place(dx: 0cm, dy: row * (cell + 0.12cm) + cell * 0.2, text(6pt, fill: black, str(k + 1))) }
      place(dx: 0.9cm + col * cell, dy: row * (cell + 0.12cm), rect(width: cell - 0.05cm, height: cell, radius: 1pt,
        fill: if p.count >= 3 { palette.terra } else if p.count == 2 { palette.marigold } else { luma(225) }))
    }
  })
}

/// The trap of reading the table while writing it: P has two moves, to A (a loss in 2 for the
/// opponent, not labelled yet in this sweep) and to B (a loss in 4, labelled earlier in it).
#let inplace-picture() = {
  let node(x, y, name, body, fill) = place(dx: x, dy: y, box(width: 2.2cm, height: 0.95cm, fill: fill, radius: 4pt,
    stroke: 0.5pt + luma(150), align(center + horizon, text(7pt, fill: luma(20))[*#name* \ #body])))
  box(width: 6.6cm, height: 3.1cm, {
    place(line(start: (2.2cm, 0.95cm), end: (1.1cm, 2.1cm), stroke: 0.6pt + luma(120)))
    place(line(start: (4.4cm, 0.95cm), end: (5.5cm, 2.1cm), stroke: 0.6pt + luma(120)))
    node(2.2cm, 0cm, [P], [labelled a win in 5], win-colour.lighten(70%))
    node(0cm, 2.1cm, [A], [a loss in 2, \ not read yet], luma(240))
    node(4.4cm, 2.1cm, [B], [a loss in 4, \ written this sweep], loss-colour.lighten(70%))
  })
}

#show: arcade.with(
  slug: "chopsticks",
  title: [How Chopsticks' computer knows every answer],
  subtitle: [A companion to the game: four fingers a hand, the whole game solved backwards from its
    end, and the draws that are left over],
  date: [November 2026],
  abstract: [
    Chopsticks has so few positions that the computer does not search at all. It knows the result
    of every one before the first move. This companion, the second of the arcade's four, shows how.
    Ignoring which hand is which, the positions fit in a table of #ex.sizes.positions. Unlike
    tic-tac-toe, a game of Chopsticks can return to a position it has already been in, so there is
    no last move to work back from. Instead, the computer works backwards from the positions where
    the game is already over. Sweep after sweep, it labels each position a win or a loss for the
    player to move, with the number of moves the result takes. The positions never labelled are
    exactly the draws. The computer then reads its move from the table, and a repetition rule ends
    the drawn games that would otherwise never finish.
  ],
)

// A figure is read whole: a page break never splits a drawing from its caption.
#show figure: set block(breakable: false)

= Hands as numbers <sec:hands>

#question[How many different positions can a game of Chopsticks reach?]

#scene(width: 36%, box({
  table-picture(((1, 1), (1, 1)))
  box(width: 1.4cm, height: 1.6cm, align(center + horizon, text(7pt, fill: black)[1 onto 1\ #sym.arrow.r]))
  table-picture(((2, 1), (1, 1)))
}))[
  Each player starts with one finger up on each hand. On a turn a player attacks, adding one of
  their hands to one of the opponent's, or splits their fingers between their own two hands. A hand
  that reaches exactly five is out; past five it wraps round. A player with both hands out loses.
  Here
  #swatch(second) blue attacks, and #swatch(first) red's left hand goes up to 2.
]

#translate(
  [attack the hand $b$ with the hand $a$], $b <- (a + b) mod 5$,
  [split two hands $(a, b)$ into $(c, d)$], $c + d in {a + b, a + b - 5}$, [], $c, d <= 4, space {c, d} != {a, b}$,
  [a player's hands, in either order], ${a, b}, space 0 <= a <= b <= 4$,
  [a position: the hands of the player to move, then the opponent's], $(h_"me", h_"them")$,
)

"Wraps round" means arithmetic modulo 5. A hand keeps the remainder of its total after dividing by
five. A hand of 3 hit by a hand of 4 holds $(3 + 4) mod 5 = 2$, and a hand that reaches exactly 5
holds 0, which is out. As in the first companion, a *position* is everything that decides how the
game goes on, here both players' hands and whose turn it is. A *ply* is one player's move.

#takeaway[A position is two pairs of numbers from 0 to 4, the mover's and the opponent's.]

= Which hand is which does not matter <sec:symmetry>

#question[How few positions does the computer need to keep?]

The rules never ask whether a hand is the left or the right one: 1 and 3 plays exactly like 3 and 1.
So a player's hands can be written as a pair with the smaller hand first. This *canonical* form
stands for both orders. Positions that differ only by a swap are the same position for every
purpose of the game. This is a *symmetry*, and keeping one representative of each set of mirror
images is called a symmetry reduction.

#scene(side: left, width: 36%, fold-picture())[
  The grid holds every ordered pair of hands, with the first hand down the side and the second
  across the top. The table keeps the tinted pairs, smaller hand first. Each faint pair is the mirror
  image of a kept pair, and the arrow names that kept pair. Of #ex.sizes.ordered ordered pairs,
  #ex.sizes.sorted remain. One of those, with both hands out, only ever ends a game. That leaves
  #ex.sizes.liveSorted pairs with a live hand.
]

There is a second saving. Instead of recording whose turn it is, a position always lists the hands
of the player to move first. A position with red to move and the same hands with blue to move are
then one entry, read from the mover's side. What matters is "my hands and yours", not the colours.
The engine's `key` writes both pairs sorted, mover first, and the page counts repetitions with the
same key, as @sec:repetition describes.

#proposition(title: [Size of the table])[
  A player has $binom(5, 2) + 5 = #ex.sizes.sorted$ unordered pairs of hands, $#ex.sizes.liveSorted$
  of them with a live hand, so the table has $#ex.sizes.liveSorted^2 = #ex.sizes.positions$
  positions. Ordered pairs with a record of whose turn it is would give
  $2 dot #ex.sizes.liveOrdered^2 = #num(ex.sizes.withTurn)$.
] <prop:size>

#proof[
  An unordered pair from the five values 0 to 4 is either two different values, $binom(5, 2) = 10$
  ways, or the same value twice, 5 ways; removing 0·0 leaves 14. A position in play has a live hand
  on each side, and the mover's pair and the opponent's are chosen independently. Ordered, each
  player has $5^2 - 1 = #ex.sizes.liveOrdered$ live pairs, and the turn doubles the count.
]

The table is #calc.round(ex.sizes.withTurn / ex.sizes.positions, digits: 1) times smaller, and the
reduction loses no information. The rules give a pair and its mirror image the same moves, mirrored,
and the same games from then on.

#takeaway[Sorting each pair of hands and putting the mover first shrinks #num(ex.sizes.withTurn) positions to #ex.sizes.positions without losing anything.]

= Every move from a position <sec:moves>

#question[What can a player do on a turn?]

#let generate = (
  require[the mover's hands $(a, b)$ and the opponent's $(c, d)$],
  ensure[every legal move],
  ln(0, [*for* each live hand of the mover and each live hand of the opponent: an attack]),
  ln(0, [*for* each total $t$ in ${a + b, a + b - 5}$ with $t > 0$], note: [the second drops five fingers]),
  ln(1, [*for* each $x$ with $max(0, t - 4) <= x <= t \/ 2$]),
  ln(2, [*if* ${x, t - x} != {a, b}$ *then* a split into $(x, t - x)$], note: [a swap is not a move]),
)

#algorithm(caption: brief([Move generation], [Move generation: `legalMoves` in
  `src/games/chopsticks/game.ts`.]), pseudocode(generate)) <alg:moves>

An attack needs a live hand on each side. A position has up to four attacks, fewer when a hand is
out or when two hands are equal. An attack of 1 onto 1 is the same move whichever 1 is used. A
split rearranges the mover's own fingers. Three details of the splits are easy to miss:

#cards(columns: 3,
  ([A swap is not a move], [Splitting 1·3 into 3·1 changes nothing that matters, so it is not
    allowed. Line 4 compares the pairs as sets. Without this rule a player could pass forever.]),
  ([Dropping five], [The total may also go down by five, as if five fingers made a hand go out.
    3·4 holds 7 fingers and can split into 0·2 or 1·1.]),
  ([Reviving a hand], [A split may give fingers to a hand that is out: 0·4 can become 1·3 or 2·2.
    A split may also put a hand out, 1·3 into 0·4.]),
)

#figure(drawing(rules-picture()), caption: brief([Moves of four positions], [The distinct moves of
  four positions, with red to move and red's hands at the bottom: the start with its one attack and
  one split, 1·3 against 2·2, a hand revived from 0·4, and 3·4 dropping five.]))

Over the whole table a position has between #ex.moveCounts.min and #ex.moveCounts.max distinct
moves, #ex.moveCounts.mean on average. That is far fewer than tic-tac-toe's opening nine, but a game
of Chopsticks does not get shorter with each move.

#takeaway[A turn is an attack with a live hand on a live hand, or a split of one's own fingers that changes more than their order.]

= Games that return to a position <sec:cycles>

#question[Why can't the computer just search to the end, as in tic-tac-toe?]

In tic-tac-toe every move fills a square, so every game ends within nine plies. Backward induction
can start from the last level of the tree. Chopsticks has no such limit. Splits move fingers back
and forth, and wrapping round modulo 5 takes fingers away again. So a game can come back to a
position it has already been in.

#figure(drawing(hands-strip(ex.cycle, columns: 3)),
  caption: brief([A cycle], [The shortest way back to the start takes #(ex.cycle.len() - 1) plies,
    all splits. After them the position, with red to move, is the starting one again.]),
) <fig:cycle>

Positions joined by moves then form a *game graph* rather than a tree, because the same position
can be reached again from the positions after it. Minimax, which scores a position by first scoring
every position after it, would follow the cycle in @fig:cycle forever. The game is still finite in
another sense, because it has only #ex.sizes.positions positions. The next section uses that.

#definition(title: [Game graph])[
  The *game graph* has a node for each position and an edge from each position to the position each
  legal move leads to. A *cycle* is a path that returns to its starting node. A game tree is a game
  graph without cycles, unfolded so that each path is drawn separately.
]

#takeaway[Chopsticks' positions form a graph with cycles, so there is no last move to work back from.]

= Solving backwards <sec:solve>

#question[How can the computer know the result of every position?]

#let solve = (
  require[every position $(h_"me", h_"them")$ with a live hand on each side],
  ensure[each position's value: a win or a loss in $n$ moves, or a draw],
  ln(0, [*repeat* until a sweep labels nothing new]),
  ln(1, [*for* each position not yet labelled]),
  ln(2, [*if* some move ends the game or leads to a loss for the opponent], note: [labelled on an earlier sweep]),
  ln(3, [label it a win, in one more move than the fastest such loss]),
  ln(2, [*else if* every move leads to a win for the opponent]),
  ln(3, [label it a loss, in one more move than the slowest of those wins]),
  ln(0, [label every position still unlabelled a draw], note: [with best play the game goes round in circles]),
)

#algorithm(caption: brief([Retrograde analysis], [Retrograde analysis: `solve` in `src/games/chopsticks/game.ts`, run when the page loads.]),
  pseudocode(solve)) <alg:solve>

A search starts from the position on the board and looks forwards. *Retrograde analysis* starts
from the end. A position from which some move knocks out the opponent's last hand is a win in one.
A position whose every move hands the opponent such a win is a loss in two. The analysis goes on
this way, and each sweep reads only what the sweeps before it decided. Here "win in $n$" and "loss
in $n$" count plies, as in the first companion, and the count includes the winner's final move.

#definition(title: [Win and loss in $n$])[
  A position is a *win in $n$* if the player to move can knock out the opponent's last hand within
  $n$ plies whatever the opponent does, and $n$ is the least such number. It is a *loss in $n$* if
  every move leads to a position that is a win for the opponent, and $n$ is the largest number of
  plies the mover can make the loss take. A position that is neither is a *draw*.
] <def:length>

#story()
#step([Wins in one], code: (label: <alg:solve>, lines: solve), focus: (3, 4), solution-grid(upto: 1, done: false))[
  The first sweep finds the #ex.sweeps.at(0).W positions #swatch(win-colour, shape: "dot") where the
  mover can knock out the opponent's last hand at once.
]
#step([Losses in two], code: (label: <alg:solve>, lines: solve), focus: (5, 6), solution-grid(upto: 2, done: false))[
  The second finds the #ex.sweeps.at(1).L positions #swatch(loss-colour, shape: "dot") where every
  move leaves the opponent a win in one.
]
#step([Sweep until nothing changes], code: (label: <alg:solve>, lines: solve), focus: (1, 7), solution-grid())[
  Wins and losses alternate, sweep by sweep, up to a win in #ex.sweeps.len() plies. Then a sweep
  labels nothing new, and the #ex.counts.D positions #swatch(draw-colour, shape: "dot") still
  unlabelled are draws. The table holds #ex.counts.W wins and #ex.counts.L losses.
]

#figure(drawing(sweep-bars()), caption: brief([Positions per sweep], [The positions each sweep
  decides, with wins in an odd number of plies above the line and losses in an even number below.]))

Every win in @fig:sweeps-live has an odd length and every loss an even one. A win ends with the
winner's own move, an odd-numbered ply counted from the position. A loss ends with the opponent's
move, an even-numbered ply. The script that builds these figures, `figures.ts`, checks this for every
labelled position.

#lemma(title: [Sweep $n$ labels exactly the results of length $n$])[
  After sweep $n$, the table holds exactly the positions that are a win or a loss in at most $n$
  plies, each with its correct length.
] <lem:sweep>

#proof[
  The proof is by induction on $n$. Before sweep 1 the table is empty. Sweep $n$ reads a snapshot
  holding, by the induction hypothesis, exactly the results of length at most $n - 1$. Take a
  position not in it. If it is a win in $n$ with $n > 1$, one of its moves leads to a loss in $n - 1$
  for the opponent, which the snapshot holds. If it is a win in 1, one of its moves ends the game.
  No move leads to a shorter loss, or the position would be a shorter win. So line 4 labels it a win
  in exactly $n$. If it is a loss in $n$, every move leads to a win for the opponent of length at
  most $n - 1$. All of those wins are in the snapshot, and the longest has length $n - 1$. So line 6
  labels it a loss in $n$. Conversely, every position the sweep labels has one of these two forms.
  The position was not labelled on an earlier sweep, so its shortest win or longest loss through the
  snapshot is exactly $n$.
]

#proposition(title: [The sweeps stop])[
  The analysis ends after at most #(ex.sizes.positions + 1) sweeps. On this table it runs
  #ex.cost.sweeps sweeps. The longest result has length #ex.sweeps.len(), and one more sweep finds
  nothing new.
]

#proof[
  Every sweep but the last labels at least one position, and a label is never removed, so there can
  be at most #ex.sizes.positions labelling sweeps. A sweep that labels nothing leaves the table as it
  found it, so the next sweep would read the same snapshot and label nothing either. The table has
  then reached a *fixed point*, a state that a sweep maps to itself, and stopping there loses
  nothing.
]

#live("sweeps", props: (me: ex.example.me, op: ex.example.op), caption: brief([The sweeps], [Run the
  analysis sweep by sweep and watch the table fill. Tap a square to see that position's moves and
  the table's value for each. Those values show why the position is labelled on its sweep.]),
  solution-grid()) <fig:sweeps-live>

#takeaway[Working backwards from every way the game ends labels each position once, with no search at all.]

= Why the leftovers are draws <sec:draws-proof>

#question[A position the sweeps never label: why is it a draw, and not just unknown?]

When the sweeps stop, a position is either labelled or not. @lem:sweep says every forced result of
any length was labelled. The unlabelled positions are more than unknown. From each of them, neither
player can be forced to lose.

#scene(width: 40%, widen(table-picture(((1, 1), (1, 1)), w: 0.8cm), 5.4cm))[
  The start is never labelled. Red has two distinct moves:
  #ex.opening.map(o => [#o.words (#say-move(o))]).join(" and "). The split leads to a labelled
  position, a win for blue. The attack leads to another unlabelled position. So red can keep the
  game among unlabelled positions, and so can blue on the next turn.
]

#theorem(title: [Unlabelled means drawn])[
  Let $U$ be the positions left unlabelled when the sweeps stop. From every position in $U$ the
  player to move has a move to a position in $U$, and no move that ends the game. So both players
  can keep the game in $U$ forever, and neither can force a win. With best play the game never ends.
] <thm:draws>

#proof[
  Take $P$ in $U$. If some move from $P$ ended the game or led to a labelled loss, the next sweep
  would label $P$ a win. If every move led to a labelled win, it would label $P$ a loss. Neither
  happened, because the sweeps had stopped. So some move leads to a position that is neither a
  labelled win nor a labelled loss, which puts it in $U$. A player who always plays such a move never reaches
  a position from which the opponent can knock them out, since that position would be a labelled
  win for the opponent. A forced win from $P$ would be a win in some $n$, which @lem:sweep says
  would have been labelled.
]

Staying in $U$ forever means coming back to some position again and again, since there are only
#ex.sizes.positions positions. The draws are exactly the cycles both players can keep the game in.
In the live figure above, tap any grey square after the last sweep, and its moves include one marked
"a draw".

#takeaway[The positions left unlabelled are exactly those from which both players can keep the game in a cycle forever.]

= Reading a snapshot <sec:snapshot>

#question[Why does each sweep read a copy of the previous table instead of the table itself?]

Each sweep starts by copying the table and reads only the copy, while writing its labels into the
table. A sweep therefore never sees its own labels, and @lem:sweep holds. Sweep $n$ labels exactly
the results of length $n$, so the sweep figures can show each position as soon as its sweep runs.

#scene(side: left, width: 46%, inplace-picture())[
  Reading the table while writing it would let a sweep use labels it wrote earlier in the same
  sweep. Its result would then depend on the order it visits positions in. Suppose position B, a loss in 4 for the
  opponent, is labelled early in a sweep, and position A, a loss in 2, is still unlabelled when the
  sweep reaches P. P is then labelled a win in 5, through B. Labels are never revisited, so the
  quicker win in 3, through A, is lost.
]

#pitfall(title: [Reading the table as it is written])[
  On Chopsticks' table, visited in the engine's order, the version that reads its own labels
  happens to reach #if ex.inPlace.agrees [the same values] else [different values]. But it needs
  only #ex.inPlace.sweeps sweeps instead of #ex.cost.sweeps, because a label written early in a sweep
  can lead to further labels later in the same sweep. Its second sweep already labels results of
  length #ex.inPlace.second.from to #ex.inPlace.second.to. A sweep's number then says nothing about
  the lengths it found, and the correctness of every length depends on the visiting order rather
  than on @lem:sweep.
]

The copy costs one table of #ex.sizes.positions entries per sweep, which is negligible at this size.

#takeaway[Each sweep reads the previous sweep's table, so the order positions are visited in can never change a length.]

= Fastest wins, slowest losses <sec:distance>

#question[Why record how long a win takes, and not just who wins?]

The table could store only win, loss or draw. It stores lengths too, for the same reason
tic-tac-toe's score counts plies. A computer that knows it is winning should take the quickest
route. Otherwise it may keep playing winning moves without ever finishing the game. A computer that
knows it is lost should hold out as long as it can, since every extra move is a chance for a human
opponent to go wrong.

#scene(width: 40%, widen(table-picture((ex.lost.me, ex.lost.op), w: 0.8cm), 5.4cm))[
  Red holds #ex.lost.me.map(str).join("·") against #ex.lost.op.map(str).join("·") and has lost,
  because every move gives blue a forced win. But the moves are not equally bad:
  #ex.lost.moves.map(m => [#m.words #say-move(m)]).join(", ", last: " and "). The table's lengths
  let the computer pick the slowest loss, which makes blue find the win
  #(ex.lost.moves.first().plies - 1) plies deep instead of at once.
]

#translate(
  [a win: one more than the opponent's quickest loss], $W(1 + min_m L_m)$,
  [a loss: one more than the opponent's slowest win], $L(1 + max_m W_m)$,
  [a move's rank for a win in $n$, where larger is better], $1000 - n$,
  [a draw], $0$,
  [a loss in $n$], $-1000 + n$,
)

The engine's `rank` maps the three kinds of value to one number, so choosing a move means taking a
maximum. Any win outranks any draw, and any draw outranks any loss, as long as lengths stay
under 1000. Lengths here are at most #ex.sweeps.len().

#takeaway[Lengths make the computer finish a won game quickly and make a lost one last as long as possible.]

= What the table says <sec:draws>

#question[If nobody can force a win from the start, can the first move still lose?]

The start, with one finger on each of four hands, is one of the #ex.counts.D draws. Neither player
can force a win from it, and the page calls the game a draw when a position comes up for the third
time. The table also gives a value to each of the first player's moves:

#cards(columns: ex.opening.len(),
  ..ex.opening.map(o => ([#o.words], [#say-move(o) for the player who makes it.])),
)

Splitting to 0·2 looks harmless, but it loses. The opponent can force a win, though the win takes
#(ex.opening.at(-1).plies - 1) more plies. A player has to know the table to find that win.

#takeaway[The start is a draw, but one of the first player's moves loses.]

= Repetition ends the cycles <sec:repetition>

#question[If perfect play goes round in circles, how does a game ever end?]

The page adds a rule that the solution does not use. The game is a draw when the same position
comes up for the third time. "The same position" means the same hands for both players, in either
order, with the same player to move. The page counts each position by the engine's `key` together
with whose turn it is, and it counts the starting position too.

#figure(drawing(repetition-picture()), caption: brief([A game between perfect players], [A game
  between two perfect players from the start, with one square per ply, shaded by how often its position
  has come up: grey the first time, #swatch(palette.marigold) yellow the second,
  #swatch(palette.terra) red the third, which ends the game after #(ex.repetition.len() - 1) plies.]))

Both players in this game play from the table and break ties among equally good moves at random.
So the game passes through many drawn positions before one comes up three times.
#if ex.repetition.last().hands == ((1, 1), (1, 1)) and ex.repetition.last().by == 1 [Here the one that does is the start itself.]
Counting to three rather than two gives a player who returns to a position once the chance to try
another move. Chess's threefold repetition rule works the same way.

The table does not use the rule. Its values assume the game could go on forever, and the computer
never plays towards or away from a repetition. For a draw it makes no difference,
since a draw by repetition and an endless draw score the same.

#takeaway[A position's third appearance ends the drawn cycles that perfect play would otherwise follow forever.]

= Playing from the table <sec:play>

#question[With every answer known, how does the computer choose?]

The computer looks up the position each of its moves leads to. It plays the fastest win if there
is one, otherwise a draw, otherwise the loss that takes longest, so a human opponent has the most
chances to go wrong. Among equals it picks at random. Tic-tac-toe's computer takes the first of
equal squares, so it always plays the same game. Chopsticks' computer can answer the same position
differently from one game to the next.

#figure(drawing(hands-strip(ex.example.line, columns: 3)),
  caption: brief([A forced win], [A forced win in #(ex.example.line.len() - 1) plies. Red
    splits to 0·3 so that blue's only move raises that hand to four, and red then knocks out blue's
    last hand.]),
) <fig:line>

In @fig:line red, holding 1·1 against 1·4, has #ex.example.moves.len() different moves:
#ex.example.moves.map(m => [#m.words (#say-move(m))]).join(", ", last: " and ").
The table names the one that wins and how long it takes.

Easy plays a uniformly random legal move #(calc.round(ex.easy.randomness * 100))% of the time and the
table's choice otherwise. "Legal move" here counts each hand separately. From the start Easy
chooses among #ex.easy.entries moves that are only #ex.easy.distinct different ones: four attacks of
1 onto 1 and one split. It plays the split, the losing move, with probability
$#ex.easy.randomness dot 1 \/ #ex.easy.entries = #calc.round(ex.easy.randomness / ex.easy.entries, digits: 2)$,
since the table's choice is never the split. When the computer takes over a player's seat in a Play with
friends room, it plays at full strength.

#live("explorer", props: (me: ex.example.me, op: ex.example.op), caption: brief([Every move's value],
  [Every move's value from the table. Play both sides, from this position or the start. A
  position's third appearance ends the game in a draw, as on the page.]),
  table-picture((ex.example.me, ex.example.op), w: 0.9cm))

#takeaway[From the table the computer plays the quickest win, else a draw, else the slowest loss.]

= What solving costs <sec:cost>

#question[Is solving the whole game in the browser expensive?]

No. The analysis runs once, when the page's code loads, before the first move. Its
#ex.cost.sweeps sweeps look at every move of every position not yet labelled, #num(ex.cost.lookups)
table lookups in all. They take about #ex.cost.ms milliseconds on the machine that built this
document. After that,
every move the computer makes is a handful of lookups, one per legal move.

Tic-tac-toe's computer solves nothing in advance and searches up to half a million positions for
its first move. Its tree is small enough to search on every turn, so nothing has to be kept.
Chopsticks' game graph has cycles, so a search would not end. But the graph has only
#ex.sizes.positions positions, so all of them fit in a table. Retrograde analysis needs every
position in memory at once, and the later games are far too large for that. Four in a Row, the
third companion, searches instead, with pruning and a memory. It stores only the positions near the
start, solved ahead of time. Chowka Bhara, the fourth, is played with cowrie shells, and its
computer judges positions with a trained network.

#takeaway[Solving all #ex.sizes.positions positions takes milliseconds once, and every move after it is a lookup.]
