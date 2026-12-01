// How Tic-tac-toe's computer plays: positions, plies and the game tree; why a perfect player
// exists (backward induction); minimax and its preference for quick wins; one search for both
// marks on one board; what a full search costs; how ties are broken; what perfect play looks like;
// and how Easy plays badly on purpose. The first companion in the reading order, so it introduces
// the vocabulary the later ones use. The worked example (figures/example.json) comes from
// figures.ts and the real engine; the live figures (`live`) run that engine on the page.

#import "../arcade.typ": *

#let ex = json("figures/example.json")
// Marks and values keep these colours on the light cells in both colour schemes of the web page.
#let x-colour = palette.slate
#let o-colour = rgb("#2f6db5")
#let win-colour = palette.emerald
#let loss-colour = palette.terra

/// A whole number with thousands separated by commas: 255,168.
#let num(n) = {
  let digits = str(n).clusters().rev()
  digits.chunks(3).map(c => c.rev().join()).rev().join(",")
}

/// A value on minimax's scale, from the side of the player it belongs to, in words: 10 - d means
/// a win d moves from now (counting both players'), d - 10 a loss d moves from now.
#let say(v) = if v > 0 { "wins in " + str(10 - v) } else if v < 0 { "loses in " + str(v + 10) } else { "draw" }
/// The same value with the length left out: what a search scoring only win, draw or loss sees.
#let say-plain(v) = if v > 0 { "win" } else if v < 0 { "loss" } else { "draw" }
#let tone(v) = if v > 0 { win-colour.lighten(62%) } else if v < 0 { loss-colour.lighten(62%) } else { luma(232) }
/// A value on minimax's scale as the tree prints it: +8, −9, 0.
#let signed(v) = if v > 0 { "+" + str(v) } else if v < 0 { "−" + str(-v) } else { "0" }
/// A square's number for the reader, 1 to 9 row by row; the engine counts 0 to 8.
#let sq(i) = str(i + 1)

/// A board from its nine characters (`X`, `O`, `.`), squares `size` wide. `values` (one per
/// square, none for a filled one) tint the empty squares and name their value in words (only win,
/// draw or loss with `plain`); `mark` rings one square, such as the move just played; `numbers`
/// writes each empty square's number in it.
#let board(cells, size: 0.42cm, values: none, mark: none, plain: false, numbers: false) = {
  let square(i) = {
    let c = cells.at(i)
    let v = if values != none { values.at(i) }
    let fill = if v != none { tone(v) } else { white }
    box(width: size, height: size, fill: fill, stroke: if i == mark { 1.4pt + palette.marigold } else { 0.5pt + luma(170) },
      align(center + horizon, {
        if c == "X" { text(size * 0.62, weight: "bold", fill: x-colour, "X") }
        else if c == "O" { text(size * 0.62, weight: "bold", fill: o-colour, "O") }
        else if v != none { text(size * 0.2, fill: luma(40), if plain { say-plain(v) } else { say(v).replace(" in ", "\nin ") }) }
        else if numbers { text(size * 0.4, fill: luma(110), sq(i)) }
      }))
  }
  grid(columns: (size,) * 3, ..range(9).map(square))
}

/// `body` centred in a box `width` wide. The web page stretches a scene's picture to its column, so
/// a square picture made wider is drawn no larger than it needs to be.
#let widen(body, width) = box(width: width, align(center, body))

/// Pictures side by side as one drawing, `columns` to a row, each `(picture, label)` with its label
/// under it in a column `width` wide. One drawing keeps its own size on the web, where the frames of
/// a filmstrip would each be stretched to the width of a phone.
#let side-by-side(..items, columns: 2, width: 3.2cm) = box(grid(columns: columns, column-gutter: 0.45cm, row-gutter: 0.4cm,
  ..items.pos().map(((picture, label)) => box(width: width, align(center, {
    picture
    v(0.08cm)
    text(7pt, fill: black, label)
  })))))

/// `cells` with square `i` set to `m`.
#let with(cells, i, m) = cells.clusters().enumerate().map(((k, c)) => if k == i { m } else { c }).join()

/// The game tree of figures.ts drawn top down, one small board per node. Nodes at depth
/// `reveal` or deeper, and finished games, show their minimax value under the board; with
/// `best`, the edge each player takes (to the child whose value is the node's) is drawn heavy;
/// with `levels`, each depth is labelled at the left with its number of empty squares.
#let tree-picture(root, reveal: 0, best: false, levels: false, size: 0.28cm, dx: 1.55cm, dy: 1.75cm) = {
  let w = size * 3
  let left = if levels { 1.5cm } else { 0cm }
  // Places the leaves left to right and each parent over the middle of its children.
  let layout(node, depth, next) = {
    if node.children.len() == 0 { return (next, next + 1, ((node: node, x: next, y: depth, kids: ()),)) }
    let xs = ()
    let all = ()
    for child in node.children {
      let (x, n, placed) = layout(child, depth + 1, next)
      next = n
      xs.push((x: x, value: child.value))
      all += placed
    }
    let x = (xs.first().x + xs.last().x) / 2
    (x, next, all + ((node: node, x: x, y: depth, kids: xs),))
  }
  let (_, leaves, placed) = layout(root, 0, 0)
  let depth = calc.max(..placed.map(p => p.y))
  let open = root.board.clusters().filter(c => c == ".").len()
  box(width: left + (leaves - 1) * dx + w + 0.6cm, height: depth * dy + w + 0.75cm, {
    if levels {
      for y in range(depth + 1) {
        place(dx: 0cm, dy: y * dy + w / 2 - 0.15cm, text(6.5pt, fill: black, str(open - y) + " empty"))
      }
    }
    for p in placed {
      for k in p.kids {
        let heavy = best and k.value == p.node.value
        place(line(start: (left + p.x * dx + w / 2 + 0.3cm, p.y * dy + w + 0.42cm), end: (left + k.x * dx + w / 2 + 0.3cm, (p.y + 1) * dy),
          stroke: if heavy { 1.6pt + palette.marigold } else { 0.5pt + luma(150) }))
      }
    }
    for p in placed {
      place(dx: left + p.x * dx + 0.3cm, dy: p.y * dy, board(p.node.board, size: size, mark: p.node.square))
      if p.y >= reveal or p.node.children.len() == 0 {
        let v = p.node.value
        place(dx: left + p.x * dx, dy: p.y * dy + w + 0.06cm, box(width: w + 0.6cm, align(center,
          box(fill: tone(v), inset: (x: 3pt, y: 1.5pt), radius: 2pt, text(6.5pt, fill: luma(30), signed(v))))))
      }
    }
  })
}

/// The top of the game tree: the empty board, X's nine first moves, and O's eight replies to the
/// first of them.
#let fan-picture(size: 0.24cm, dx: 1.1cm, dy: 1.5cm) = {
  let w = size * 3
  let total = 9 * dx
  let x-of(i) = i * dx + (dx - w) / 2
  let first = with(".........", 0, "X")
  box(width: total, height: 2 * dy + w + 0.1cm, {
    let root-x = (total - w) / 2
    for i in range(9) {
      place(line(start: (root-x + w / 2, w + 0.05cm), end: (x-of(i) + w / 2, dy - 0.05cm), stroke: 0.4pt + luma(150)))
      place(dx: x-of(i), dy: dy, board(with(".........", i, "X"), size: size, mark: i))
    }
    for (j, s) in range(1, 9).enumerate() {
      let x = x-of(j) + dx / 2
      place(line(start: (x-of(0) + w / 2, dy + w + 0.05cm), end: (x + w / 2, 2 * dy - 0.05cm), stroke: 0.4pt + luma(150)))
      place(dx: x, dy: 2 * dy, board(with(first, s, "O"), size: size, mark: s))
    }
    place(dx: root-x, dy: 0pt, board(".........", size: size))
  })
}

/// Frames of a game or a search as one drawing, `columns` to a row: each frame is a board with the
/// square just changed ringed, and a label under it.
#let strip(frames, columns: 5, size: 0.3cm) = box(grid(columns: columns, column-gutter: 0.35cm, row-gutter: 0.3cm,
  ..frames.map(((cells, square, label)) => box(width: 1.9cm, align(center, {
    board(cells, size: size, mark: square)
    v(0.1cm)
    text(6.5pt, fill: black, label)
  })))))

/// The move orders through the tree, depth by depth, as a table.
#let depth-table() = table(
  columns: 6,
  align: (center, right, right, right, right, right),
  table.header[*Plies played*][*Positions in the tree*][*Different boards*][*X wins here*][*O wins here*][*Draws here*],
  ..ex.byDepth.map(r => (str(r.depth), num(r.paths), num(r.distinct), num(r.X), num(r.O), num(r.draw)).map(x => [#x])).flatten(),
)

/// The positions Hard's search visits for each move of the game two Hard computers play, as bars
/// on a logarithmic scale.
#let cost-bars(w: 6.5cm) = box(width: w + 4.2cm, {
  let top = calc.log(ex.cost.first().nodes)
  for c in ex.cost {
    block(spacing: 0.4em, {
      box(width: 2.5cm, align(right, text(7.5pt, fill: black)[ply #c.ply (#c.open empty)]))
      h(0.15cm)
      box(width: calc.max(w * calc.log(c.nodes) / top, 0.06cm), height: 0.3cm, fill: palette.terra)
      h(0.15cm)
      text(7.5pt, fill: black, num(c.nodes))
    })
  }
})

/// Two move orders that reach the same board, drawn as two rows that meet.
#let orders-picture(size: 0.26cm) = {
  let w = size * 3
  let gap = 1.25cm
  let h = 2.2cm
  let end = 2 * gap + 0.3cm
  let arrow(from, to) = place(line(start: from, end: to, stroke: 0.5pt + luma(150)))
  let row(boards, y, squares) = {
    for (k, cells) in boards.enumerate() { place(dx: k * gap, dy: y, board(cells, size: size, mark: squares.at(k))) }
    arrow((w + 0.08cm, y + w / 2), (gap - 0.08cm, y + w / 2))
    arrow((gap + w + 0.08cm, y + w / 2), (end - 0.08cm, h / 2))
  }
  box(width: end + w, height: h, {
    row(("X........", "X...O...."), 0cm, (0, 4))
    row(("........X", "....O...X"), h - w, (8, 4))
    place(dx: end, dy: h / 2 - w / 2, board("X...O...X", size: size))
  })
}

/// One bar per match: X's wins, the draws and O's wins in 1,000 games, in that order.
#let match-bars(w: 8.6cm) = box(width: w, {
  let names = (hard: "Hard", easy: "Easy", random: "Random")
  for m in ex.matches {
    let n = m.X + m.draw + m.O
    block(spacing: 0.55em, {
      box(width: 3.3cm, text(7.5pt)[#names.at(m.x) (X) against #names.at(m.o) (O)])
      for (count, colour) in ((m.X, x-colour), (m.draw, luma(200)), (m.O, o-colour)) {
        if count > 0 { box(width: (w - 3.4cm) * count / n, height: 0.34cm, fill: colour) }
      }
    })
  }
})

#show: arcade.with(
  slug: "tic-tac-toe",
  title: [How Tic-tac-toe's computer never loses],
  subtitle: [A companion to the game: every game in one tree, a search that scores it from the end,
    and a level that misses on purpose],
  date: [November 2026],
  abstract: [
    Tic-tac-toe is small enough that the computer searches every game it could still play, every
    time it moves. This companion is the first of the arcade's four, so it starts from the
    beginning. It defines a position, a ply and a game tree, and shows why a game like this one has
    a perfect player at all. It then runs the search, minimax, step by step on a position near the
    end of a game. It explains why the computer prefers quick wins and slow losses, and how one
    search plays both marks on one board. It counts what a full search costs and shows why this
    game needs none of the shortcuts the later companions explain. It ends with what perfect play
    looks like and how the Easy level plays badly on purpose.
  ],
)

// A figure is read whole: a page break never splits a table or a strip of boards from its caption.
#show figure: set block(breakable: false)

= Positions, moves and the game tree <sec:words>

#question[What is the computer searching through?]

#scene(width: 40%, widen(board(".........", size: 1.1cm, numbers: true), 6.6cm))[
  The board has nine squares. This companion numbers them 1 to 9, row by row from the top left. X
  moves first, then the players take turns, each putting their mark on an empty square. The game
  ends when one of them has three in a line or the board is full. A line is a row, a column or a
  diagonal.
]

A *position* is everything that decides how the game can go on. In tic-tac-toe that is the marks
on the board. Whose turn it is follows from the marks. When it is O's turn, X has one more mark
than O, and when it is X's turn, both have the same number. A *move* takes the game from one
position to the next. One player's move is a *ply*. In everyday speech "a move" can mean one
player's turn or a pair of turns, so the arcade's companions count plies. When a square below
reads "wins in 3", that means three plies: the winner's move, the opponent's reply and the
winner's move again.

#figure(drawing(fan-picture()), caption: brief([The top of the game tree], [The top of the game
  tree, with the empty board, X's nine first moves, and O's eight replies to the first of them.
  Every node is a position and every line is a move. A ring marks the square just played.]))

Drawing every position the game can reach, with a line for every move, gives the *game tree*. Its
root is the empty board. Each position branches into one child per legal move, and a branch stops
at a *leaf*, which is a finished game. A path from the root to a leaf is one complete game.

#definition(title: [Position, ply, game tree])[
  A *position* is a board $b$ with the player $p$ to move. A *ply* is one player's move, and $d$
  counts the plies played since some starting position. The *game tree* below a position has that
  position as its root. The children of a node are the positions after each legal move from it.
  Its leaves are the finished games, which end in a line of three or a full board.
]

#translate(
  [the squares, numbered row by row], $1, 2, dots, 9$,
  [a position: the board and the player to move], $(b, p)$,
  [the position after $p$ plays square $s$], $b + s$,
  [one player's move], [a ply],
  [plies played since the search began], $d$,
)

#takeaway[A game is a path through a tree of positions, from the empty board to a finished game, one ply at a time.]

= The whole game <sec:tree>

#question[How many ways can a game of tic-tac-toe go?]

#scene(width: 40%, widen(board(".........", size: 1.1cm, values: ex.first), 6.6cm))[
  X has nine first moves, O eight replies, and so on, but many games stop early when someone
  completes a line. Following every game to its end gives #num(ex.games) games through
  #num(ex.positions) different positions. X wins #num(ex.ends.X) of them and O wins #num(ex.ends.O).
  The shading shows something else. With good play from both sides, every first square
  #swatch(luma(200), shape: "dot") ends in a draw.
]

If no game ended early, there would be $9! = #num(ex.orderings)$ games, one for each order of
filling the nine squares. Lines of three cut that to #num(ex.games). The shortest games end after
five plies, when X completes a line with its third mark. The table counts the tree level by level.

#figure(depth-table(), caption: brief([The tree, level by level], [The game tree level by level.
  "Positions in the tree" counts a board once for every way of reaching it, and "different boards"
  counts it once. The last three columns are the games that end at that level.])) <tab:depth>

Compare two columns of @tab:depth. At three plies the tree has #num(ex.byDepth.at(3).paths)
positions but only #num(ex.byDepth.at(3).distinct) different boards. X can play its two squares in
either order, so each board with two X's and one O appears twice. Further down the gap grows, until
at #ex.byDepth.at(8).depth plies the tree holds #num(ex.byDepth.at(8).paths) positions that are only
#num(ex.byDepth.at(8).distinct) different boards. @sec:cost comes back to what that costs a search.

#cards(columns: 3,
  ([#num(ex.games) games], [Every way a game can be played to its end, from the empty board.]),
  ([#num(ex.positions) positions], [The different boards those games pass through.]),
  ([#num(ex.nodes) searched], [What a full search from the empty board visits, in #ex.ms ms. The search visits a board once for each order of moves that reaches it.]),
)

#takeaway[The whole game is a tree small enough to search to the end in a fraction of a second.]

= Why a perfect player exists <sec:induction>

#question[How can anyone know the best move without trying every opponent?]

Tic-tac-toe has three properties that make a perfect player possible. It is *finite*, because
every game ends within nine plies. It has *perfect information*, because both players see the
whole board. It has *no chance*, because nothing is rolled or dealt. In such a game every position
has a definite result under best play. *Backward induction* finds that result by working
backwards from the end.

The leaves are easy, because a finished game's result is on the board. One level up, the player
to move has a few moves. Each leads to a leaf with a known result, and the player takes the best
one. Now every position on that level has a known result, and the same step repeats level by level
up to the root. @fig:induction shows the tree below a position near the end of a game, with the
result of every node. The heavy lines are the moves each player takes.

#figure(drawing(tree-picture(ex.tree, reveal: 0, best: true, levels: true)), caption: brief([Backward
  induction], [Backward induction on a position near the end. Finished games get their score from
  the board, and each level takes its values from the level below, from 0 empty squares up to 3.])) <fig:induction>

#definition(title: [Value])[
  Score a finished game $+1$ if O has won, $-1$ if X has, and $0$ for a draw. The *value* of an
  unfinished position is the largest value among its children if O is to move there, and the
  smallest if X is to move.
] <def:value>

Scoring from O's side alone is a convention. O wants large values and X wants small ones, so one
number works for both players. @sec:depth refines the score, and nothing in this section depends
on the details.

#theorem(title: [Backward induction])[
  Every position $b$ has a value $v(b)$. From $b$, O has a way of playing that ends with a score of
  at least $v(b)$ whatever X does, and X has one that ends with at most $v(b)$ whatever O does. So
  $v(b)$ is the result of $b$ when both sides play perfectly.
] <thm:backward>

#proof[
  By induction on the number $k$ of empty squares. With $k = 0$ the board is full, the game is over,
  and its score is its value; there is nothing to play. Suppose the statement holds for every
  position with fewer than $k$ empty squares, and take one with $k$. If it is finished, the same
  holds. Otherwise each of its children has $k - 1$ empty squares, so each has a value, and $v(b)$
  is defined. Say O is to move. The case of X is the mirror image. O plays to a child whose value
  is $v(b)$, the largest, and from there, by the induction hypothesis, can reach at least $v(b)$.
  Whatever O plays, X can answer. Every child has value at most $v(b)$, and from any child X can
  hold the score to at most that value.
]

The result is Zermelo's theorem (1913), the oldest theorem of game theory. It needs all three
properties. The second companion, Chopsticks, has finitely many positions, but its games can
return to a position and go on forever, so there is no last level to start from. In the fourth,
Chowka Bhara, players throw cowrie shells, so a position's value is an average over the throws.

#takeaway[In a finite game of perfect information without chance, every position has a result under best play, found by working back from the end.]

= Searching from the end <sec:minimax>

#question[How does the computer choose a square?]

#let search = (
  require[a board $b$ and the player $p$ to move; $d$, the moves played since the search began],
  ensure[the value of $b$ for O: $10 - d'$ if O wins after $d'$ moves in all, $d' - 10$ if X does, 0 for a draw],
  ln(0, [*if* the game is over *then return* its value]),
  ln(0, [*for* each empty square $s$]),
  ln(1, [play $p$ on $s$; $v_s <-$ minimax(the board, the other player, $d + 1$)]),
  ln(1, [clear $s$ again], note: [one board serves the whole search]),
  ln(0, [*if* $p$ is O *then return* $max_s v_s$ *else return* $min_s v_s$], note: [each side picks its best]),
)

#algorithm(caption: brief([Minimax], [Minimax, the function `minimax` in `src/games/tic-tac-toe/game.ts`.]),
  pseudocode(search)) <alg:minimax>

Minimax is backward induction written as a program. It scores the finished games, then works
backwards. A position is worth what its best move is worth, for whichever player is to move. Every
value is from O's side, so O picks the largest and X picks the smallest. The name records this
alternation, a minimum of maxima of minima. The computer plays the square whose value is best for
its own mark.

#translate(
  [O wins after $d$ plies], $10 - d$,
  [X wins after $d$ plies], $d - 10$,
  [a draw], $0$,
  [a position, O to move], $max_s v(b + s)$,
  [a position, X to move], $min_s v(b + s)$,
)

The function calls itself. To score a position it scores each child, and each child scores its own
children, down to finished games. A *recursive* search like this one goes *depth first*. It
follows one line of play to the end before it tries the next square. Each call stays open until
all the calls under it have returned.

#story()
#step([Score the finished games], code: (label: <alg:minimax>, lines: search), focus: (1,),
  tree-picture(ex.tree, reveal: 99))[
  X is to move with three squares left. The search plays each branch out to its end and gives each
  finished game its value: $-9$ when X wins at once, 0 for a draw, $+8$ when O wins on the second
  move.
]
#step([Back the values up], code: (label: <alg:minimax>, lines: search), focus: (5,),
  tree-picture(ex.tree, reveal: 1))[
  Every position takes the value of its best move for the player to move there. Where O is to move
  it takes the largest, so the branch that lets O win is worth $+8$ to O.
]
#step([Choose], code: (label: <alg:minimax>, lines: search), focus: (5,),
  tree-picture(ex.tree, reveal: 0, best: true))[
  At the top X takes the smallest value, $-9$, which is the square that wins at once. The heavy lines
  are the moves each player takes. The draw is worth 0, and the third square loses.
]

The storyboard shows the values level by level, as @thm:backward builds them. The search itself
reaches them in a different order. It goes depth first: it follows the leftmost branch to its end,
comes back up, then takes the next branch. The live figure runs the engine's search on the same
tree one step at a time and highlights each line of @alg:minimax as it runs.

#live("backup", props: (board: ex.tree.board, player: "X"), caption: brief([Minimax, step by step],
  [The engine's minimax on the example, one step at a time. The tree fills in the order the search
  visits it. Each position shows its value once the search has finished with it. The board on the
  right is the one board the search plays on.]),
  strip(ex.trace.slice(0, 5).map(s => (s.board, s.square, if s.kind == "start" [start] else if s.kind == "play" [play #sq(s.square)]
    else if s.kind == "clear" [clear #sq(s.square)] else if s.kind == "end" [game over] else [choose])), columns: 5))

#takeaway[Minimax scores every way the game can end and works back to the move that leads to the best of them.]

= Quick wins, slow losses <sec:depth>

#question[Why does the score depend on how long the game takes?]

A win is worth $10 - d$, so a win now beats a win later, and a loss later beats a loss now.
Without the $d$ in the score, every winning line has the same value. A computer that can win at
once may then play a slower win. A computer that has lost plays any losing square, even one that
lets the opponent win on the next ply, instead of making the opponent find the win.

#figure(drawing(side-by-side(columns: 2,
  (board(ex.quick.board, size: 0.95cm, values: ex.quick.plain, plain: true, mark: ex.quick.plainChoice),
    [win, draw or loss only: square #sq(ex.quick.plainChoice), the first win]),
  (board(ex.quick.board, size: 0.95cm, values: ex.quick.values, mark: ex.quick.depthAware),
    [counting plies: square #sq(ex.quick.depthAware), the win at once]),
  (board(ex.slow.board, size: 0.95cm, values: ex.slow.plain, plain: true, mark: ex.slow.plainChoice),
    [win, draw or loss only: square #sq(ex.slow.plainChoice), the first loss]),
  (board(ex.slow.board, size: 0.95cm, values: ex.slow.values, mark: ex.slow.depthAware),
    [counting plies: square #sq(ex.slow.depthAware), the block]),
)), caption: brief([Scoring with and without length], [Two positions. The left column scores only
  win, draw or loss, and the right column counts plies. The ringed square is the one each scoring
  plays.])) <fig:depth>

The four boards show two positions, each scored both ways. In the top row, X can win at once on
square #sq(ex.quick.depthAware). A search that scores only win, draw or loss sees five winning
squares. It takes the first of equals, as the computer does, and plays square
#sq(ex.quick.plainChoice), a win three plies away. In the bottom row O loses whatever it plays. The
search that scores only win, draw or loss plays square #sq(ex.slow.plainChoice), and X wins on the
next ply. The search that counts plies blocks on square #sq(ex.slow.depthAware) and makes X find a
second win. Against a perfect opponent the result is the same. Against a person, the block gives
them a chance to go wrong.

#proposition(title: [The score that counts plies])[
  Let a finished game after $d$ plies score $10 - d$ for an O win, $d - 10$ for an X win and $0$ for
  a draw. Since $d <= 9$, every win scores at least $1$ and every loss at most $-1$. So the scores
  keep the order of @def:value, where any win beats any draw and any draw beats any loss. Among
  wins, fewer plies score higher. Among losses, more plies score higher.
] <prop:depth>

#proof[
  $1 <= d <= 9$ gives $1 <= 10 - d <= 9$ and $-9 <= d - 10 <= -1$. Taking maxima and minima keeps
  the signs, so a position's value with plies counted has the sign of its value in @def:value. Among
  positive values, the largest is the shortest win.
]

Any constant above 9 would work in place of 10, because it only has to keep every win positive. A
square's value is from the side of the player who plays it. The square itself counts as the first
ply, so a win "in 1" means the square completes a line.

#scene(side: left, width: 40%, widen(board(ex.corner.board, size: 1.1cm, values: ex.corner.values), 6.6cm))[
  After X takes a corner, every square but one loses for O. The centre draws, and any other square
  lets X force a win six plies later. The values are O's, so the computer playing O takes the
  centre.
]

With X in opposite corners and O in the centre, a corner is the mistake for O. It loses four plies
later, and an edge draws. Minimax needs no rule for this. It finds the trap by playing the corner
out to the end.

#live("values", props: (board: ex.trap.board), caption: brief([Every square's value], [Every
  empty square's value for the player to move, here O. Play either side to see the values change.
  The computer plays the best square.]), board(ex.trap.board, size: 1.1cm, values: ex.trap.values))

#takeaway[Counting plies in the score makes the computer win quickly and, when it has lost, hold out as long as it can.]

= One search for both marks <sec:swap>

#question[Minimax scores from O's side. How does the computer play X?]

The computer usually plays O, but not always. In a Play with friends room it takes the seat of a
player who leaves, which may be X. The live figures here also let it play either side. The engine
has no second search that scores from X's side. It swaps the marks instead. Every X on the board
becomes an O and every O becomes an X, and the computer, now holding O, runs the usual search.

#figure(drawing(side-by-side(columns: 2,
  (board(ex.swap.board, size: 1cm, values: ex.swap.values), [X to move: X's values, searched directly]),
  (board(ex.swap.swapped, size: 1cm, values: ex.swap.values), [marks swapped, O to move: O's values]),
)), caption: brief([Swapping the marks], [A position with X to move, and the same position with the
  marks swapped. X's values on the first board equal O's values on the second, square by square.]))

On the left, figures.ts searches each of X's squares directly. X plays the square, minimax scores
the rest from O's side, and flipping the sign gives X's value. On the right is the board the engine
searches, with the marks swapped and O to move. The values agree square by square, and figures.ts
checks that they agree before drawing either board.

#lemma(title: [Swapping the marks])[
  Let $"swap"(b)$ be $b$ with every X replaced by O and every O by X. Then for every empty square
  $s$, the value of $s$ for X on $b$ equals the value of $s$ for O on $"swap"(b)$, plies included.
] <lem:swap>

#proof[
  Swapping is a one-to-one map from games to games. A sequence of plays from $b$ becomes the same
  sequence of squares from $"swap"(b)$ with the marks exchanged. A line of X's becomes a line of
  O's, and a full board stays full. The rules treat both marks alike except that X moves first. The
  search never uses who moved first, because its caller passes it the player to move. So each
  game from $b$ that X wins after $d$ plies corresponds to a game from $"swap"(b)$ that O wins
  after $d$ plies, and the best play of one is the best play of the other.
]

#let swapping = (
  require[a board $b$ and the computer's mark $m$],
  ensure[each empty square's value for $m$],
  ln(0, [*if* $m$ is X *then* $b <- "swap"(b)$], note: [now the computer holds O]),
  ln(0, [*for* each empty square $s$: $v_s <-$ minimax($b + s$ with O on $s$, X, 1)]),
)
#algorithm(caption: brief([Square values], [Each square's value for either mark, from `squareValues`
  in `src/games/tic-tac-toe/game.ts`.]), pseudocode(swapping)) <alg:values>

The search starts at depth 1 because the square being scored is the first ply.

#takeaway[Swapping X and O on the board lets the one search from O's side choose moves for either mark.]

= One board, filled and cleared <sec:inplace>

#question[The search visits half a million positions. Does it copy the board for each?]

No. The whole search uses one board. To try a square, minimax writes the mark into it, calls
itself, and erases the mark again when the call returns. Lines 3 and 4 of @alg:minimax do this.
The strip below shows the first steps of the search in @sec:minimax on that one board.

#figure(drawing(strip(ex.trace.slice(0, 10).map(s => (s.board, s.square,
  if s.kind == "start" [start] else if s.kind == "play" [fill #sq(s.square)]
  else if s.kind == "clear" [clear #sq(s.square)] else if s.kind == "end" [game over: score it] else [choose])), columns: 5)),
  caption: brief([Fill and clear], [The first steps of the search on the example, on the one board it
    plays on. The search fills a square on the way down and clears it on the way back up.]))

#invariant(title: [The board comes back as it went in])[
  When a call to minimax returns, the board holds exactly the marks it held when the call began.
] <inv:board>

#proof[
  On a finished position, minimax returns without touching the board. Otherwise line 4 clears every
  square that line 3 filled before the loop moves on. The call made in between returns the board as
  it found it, by the same argument one level down. Formally, this is induction on the number of
  empty squares.
]

Copying would cost an allocation of nine squares at each of the half a million positions. Filling
and clearing costs two writes. In return the code must keep @inv:board. A search that returned
early from inside the loop, before line 4, would leave a stray mark behind. The engine's loop
scores a square, clears it, and only then moves on, so it never leaves one. Callers also get their
own board back untouched for a second reason. `squareValues` makes one copy of the board per call,
with the marks swapped as in @sec:swap when the computer holds X, and searches that copy.

#takeaway[The search plays on one board, writing each mark on the way down and erasing it on the way back.]

= What a full search costs <sec:cost>

#question[How much work is one move, and could the search be made cheaper?]

@fig:cost counts the positions Hard's search visits for each ply of a game between two Hard
computers. The first move, on the empty board, costs the most: #num(ex.cost.first().nodes)
positions, in about #ex.ms ms. Each later ply has one empty square fewer and costs several times
less. The searches for the last few plies visit only a handful of positions.

#figure(drawing(cost-bars()), caption: brief([The cost of each move], [Positions Hard's search
  visits for each ply of the game in @fig:hard-game, on a logarithmic scale.])) <fig:cost>

@tab:depth shows that the tree holds many more positions than there are boards. Players can reach
a board by playing the same squares in different orders. The search follows moves only, so it
scores the board once for every order. Two orders that reach the same position are called a
*transposition*.

#scene(side: left, width: 36%, orders-picture())[
  In one order, X takes square 1, O takes the centre, and X takes square 9. In the other, X takes
  square 9 first and square 1 last. Either way the board is the same, so its future and its value
  are the same too. The search scores it twice.
]

#proposition(title: [Orders of moves])[
  An unfinished position with $k$ X's and $j$ O's is reached from the empty board by exactly
  $k! dot j!$ orders of moves.
] <prop:orders>

#proof[
  X placed its marks on X's turns, in some order, and O placed its marks on O's turns. That gives
  $k!$ orders for X and $j!$ for O, and any pair of them is a sequence of legal moves. None of these
  sequences stops early, because every earlier board is a subset of the final one, and a line of
  three in a subset would be a line in the final board.
]

The example tree's root has three X's and three O's, so $3! dot 3! = #ex.rootOrders$ orders reach
it. The figure script, figures.ts, counts the orders of every position in the game and checks the
proposition on all of them. That multiplication accounts for the gap between #num(ex.nodes)
positions searched and #num(ex.positions) boards.

Two standard techniques make a search like this cheaper, and the engine uses neither.

#cards(columns: 2,
  ([A transposition table], [A table from position to value. Before scoring a position, the search
    looks it up, and after scoring it, the search stores it. The search would then score every board
    once, making #num(ex.positions) scores instead of #num(ex.nodes), #calc.round(ex.nodes / ex.positions)
    times fewer. It works here because a board's depth from the root is the number of marks placed,
    which is the same along every path to it. So a stored value is right on every later visit.]),
  ([Alpha-beta pruning], [The search stops looking at a move as soon as one reply shows the move is
    no better than one the player already has. Say X has already found a square that wins at once,
    worth $-9$. The search can drop any other square as soon as it finds an O reply there that does
    not lose at once, because X will not choose that square, whatever O's other replies are worth.
    The search keeps two numbers for this, $alpha$ and $beta$, which hold the best score each player
    is already sure of.]),
)

Neither is worth its complexity here. The most expensive search takes about #ex.ms ms, and it
happens only when the computer opens the game as X. Four in a Row, the third companion, is
different. Its board has trillions of positions. Its solver needs a transposition table,
alpha-beta pruning and an opening book computed in advance to answer in time.

#takeaway[A full search scores each board once per order of reaching it. Tic-tac-toe is small enough for that, and larger games need a transposition table and pruning.]

= Breaking ties <sec:ties>

#question[When several squares are equally good, which does the computer play?]

It plays the first one. `computerSquare` scans the empty squares from 1 to 9 and changes its
choice only for a strictly better square, so among equals the lowest-numbered square wins. On the
empty board every square is worth a draw, so Hard as X always opens on square 1, the top-left
corner.

That makes Hard *deterministic*. From a given position it always plays the same square. So two
Hard computers always play the same game, shown below. It is a draw, as @thm:backward says a game
between perfect players must be.

#figure(drawing(strip(ex.hardGame.line.map(f => (f.board, f.square,
  if f.mark == none [start] else [#f.mark on #sq(f.square)])), columns: 5)),
  caption: brief([Hard against Hard], [Hard against Hard, the only game two Hard computers ever
    play. It ends in a draw. Each player takes the first of its best squares.])) <fig:hard-game>

Against a perfect opponent, every choice in @fig:hard-game is as good as any other square of the
same value. Against a person, Hard is predictable. Someone who has seen this game knows every reply
Hard will make. Chopsticks' computer, in the next companion, breaks ties at random instead, so the
same position can bring different replies. Both computers play perfectly. They differ only in how
they choose among equally good moves.

#takeaway[Among equal squares Hard takes the first, so it is perfect and predictable.]

= What perfect play looks like <sec:perfect>

#question[If both players are perfect, what happens, and where do people go wrong?]

The empty board's value is #ex.value, so tic-tac-toe is a draw. Neither player can force a win,
and each can force at least a draw. Holding the draw takes care, mostly from O, who moves second.

#figure(drawing(side-by-side(columns: 3, width: 2.75cm,
  ..ex.replies.map(r => (board(with(".........", r.square, "X"), size: 0.85cm, values: r.values),
    [X on #sq(r.square): #r.draw of O's 8 replies draw, #r.lose lose])),
)), caption: brief([O's replies], [O's replies to X's three kinds of first move, a corner, an edge and
  the centre, each with its value for O.]))

After a corner, only the centre draws. After an edge, four replies draw. After the centre, the four
corners draw and the four edges lose. Each losing reply loses the same way. X makes a *fork*, a
move that leaves two lines each one mark from complete, and O can block only one of them.

#figure(drawing(strip(ex.trapLine.line.map(f => (f.board, f.square,
  if f.mark == none [O took a corner] else [#f.mark on #sq(f.square)])), columns: 4, size: 0.4cm)),
  caption: brief([The fork], [The trap of @sec:depth played out. With X in opposite corners, O takes
    a corner. X must block on square #sq(ex.trapLine.line.at(1).square), and the block makes two
    threats at once. O stops one, and X completes the other.])) <fig:fork>

Every one of these facts comes from the same search. None of them is a rule written into the
engine.

#takeaway[Perfect play is a draw. The losing moves are the ones that let the opponent threaten two lines at once.]

= Playing badly on purpose <sec:easy>

#question[How does Easy lose sometimes?]

Hard always plays minimax's choice, so it never loses, and against itself every game is a draw.
Easy plays a random empty square #(calc.round(ex.easy * 100))% of the time and minimax's choice
otherwise. When Easy does search, it finds every win and every threat, but most of its moves skip
the search.

#translate(
  [Easy searches], [with probability $#(calc.round((1 - ex.easy) * 100, digits: 0))%$],
  [Easy plays a random empty square], [with probability $#(calc.round(ex.easy * 100))%$],
  [chance of a best square, $w$ of the $k$ empty squares best], $#(1 - ex.easy) + #ex.easy dot w / k$,
)

In the example of @sec:minimax, one of X's three squares wins at once, so Easy takes it with
probability $#(1 - ex.easy) + #ex.easy dot 1/3 = #calc.round(1 - ex.easy + ex.easy / 3, digits: 2)$.
Easy draws a new random number every move, so a game of five Easy moves contains at least one
random move #(calc.round((1 - calc.pow(1 - ex.easy, 5)) * 100))% of the time.

The bars below show a thousand games of each pairing, with #swatch(x-colour) X's wins,
#swatch(luma(200)) draws and #swatch(o-colour) O's wins. Hard as O never loses to a player who picks
squares at random. Easy as O loses to that player #ex.matches.at(1).X times in a thousand.

#live("matches", caption: brief([Easy against Hard], [A thousand games of each pairing. Choose
  the players and play more.]), match-bars())

#takeaway[Easy runs the same search but skips it at random, so it misses wins but never miscounts them.]
