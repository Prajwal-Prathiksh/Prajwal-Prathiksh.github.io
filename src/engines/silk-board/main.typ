// How Silk Board's computers play: the rules a computer must handle, where tokens land (the
// board's Markov chain), rent and the value of a group, the hand-made evaluator (Medium), deciding
// by trying actions on a copy with the real rules, buying and auctions, trading, building and the
// bank's stock, the value network (Hard) and its training by self-play, measuring strength, the
// three ways a game ends, and the win chances the page shows with how honest they are. The worked
// example (figures/example.json) comes from figures.ts and one seeded game between four Hard
// computers; the calibration figures come from `npm run silk-board:calibrate` (figures/
// calibration.json and calibration-rounds.json). The live figures (`live`) run the same engine on
// the page.

#import "../arcade.typ": *

#let ex = json("figures/example.json")
#let cal = json("figures/calibration.json")
#let calr = json("figures/calibration-rounds.json")
#let S = ex.board.spaces
#let P = ex.example.position
#let tr = ex.trade
#let au = ex.auction
#let ow = ex.owner
#let net = ex.network
#let med = ex.medium

// Player colours by seat, as the live figures and the game's chips draw them.
#let seats = (rgb("#e2513b"), rgb("#2f7fd8"), rgb("#2ea05a"), rgb("#e0a21b"))
#let names = ("red", "blue", "green", "yellow")
#let ink = luma(25)
#let paper = rgb("#faf5ec")
#let good = palette.emerald
#let soft = luma(150)

/// A number with exactly `d` digits after the point: 0.520, not 0.52.
#let fixed(x, d: 3) = {
  let r = calc.round(x, digits: d)
  let s = str(calc.abs(r))
  let parts = s.split(".")
  let frac = if parts.len() > 1 { parts.at(1) } else { "" }
  (if r < 0 { "−" } else { "" }) + parts.at(0) + if d > 0 { "." + frac + "0" * (d - frac.len()) } else { "" }
}
/// A share as a percentage: 37.5%.
#let pct(x, d: 1) = fixed(100 * x, d: d) + "%"
/// A change in percentage points with its sign: +14.8 points.
#let pts(x, d: 1) = (if x >= 0 { "+" } else { "" }) + fixed(100 * x, d: d)
/// A whole number with thousands separated by commas.
#let num(n) = {
  let digits = str(int(calc.round(n))).clusters().rev()
  digits.chunks(3).map(c => c.rev().join()).rev().join(",")
}
/// Lakhs of rupees as the game writes them: ₹60 L, ₹2.32 Cr.
#let money(l) = {
  let n = calc.abs(l)
  (if l < 0 { "−" } else { "" }) + if n >= 100 { "₹" + str(calc.round(n / 100, digits: 2)) + " Cr" } else { "₹" + str(n) + " L" }
}
#let sp(i) = S.at(i).name
#let who(p) = [#swatch(seats.at(p)) #names.at(p)]
#let gname(g) = ex.board.groups.at(g).name

// ---- The board ----

/// Row and column of space `i` on an 11 by 11 ring: Majestic in the bottom right corner, play
/// running clockwise along the bottom, up the left side, along the top and down the right side.
#let cell-of(i) = {
  if i <= 10 { (10, 10 - i) } else if i <= 20 { (20 - i, 0) } else if i <= 30 { (0, i - 20) } else { (i - 30, 10) }
}

/// The 40 spaces as a square ring, each with its number and name. `fill(i)` tints space i's cell,
/// `extra(i, w, h)` draws inside the part of it the group band leaves (w by h), and `centre` fills
/// the middle.
#let ring(cell: 1.1cm, fill: i => none, extra: (i, w, h) => none, centre: none, names: true) = box(width: 11 * cell, height: 11 * cell, {
  place(rect(width: 11 * cell, height: 11 * cell, fill: paper, stroke: 0.6pt + luma(170), radius: 3pt))
  for i in range(40) {
    let (r, c) = cell-of(i)
    let s = S.at(i)
    // The group band sits on the side facing the middle; everything else is laid out inside the
    // rest of the cell, `inner` from its top left corner.
    let band = cell * 0.16
    let has = s.group >= 0
    let pad = (
      left: if has and c == 10 and r > 0 and r < 10 { band } else { 0pt },
      right: if has and c == 0 and r > 0 and r < 10 { band } else { 0pt },
      top: if has and r == 10 { band } else { 0pt },
      bottom: if has and r == 0 { band } else { 0pt },
    )
    let iw = cell - pad.left - pad.right
    let ih = cell - pad.top - pad.bottom
    place(dx: c * cell, dy: r * cell, box(width: cell, height: cell, {
      place(rect(width: cell, height: cell, fill: fill(i), stroke: 0.4pt + luma(185)))
      if has {
        let g = rgb(ex.board.groups.at(s.group).colour)
        if pad.top > 0pt { place(rect(width: cell, height: band, fill: g)) }
        else if pad.right > 0pt { place(dx: cell - band, rect(width: band, height: cell, fill: g)) }
        else if pad.bottom > 0pt { place(dy: cell - band, rect(width: cell, height: band, fill: g)) }
        else if pad.left > 0pt { place(rect(width: band, height: cell, fill: g)) }
      }
      place(dx: pad.left, dy: pad.top, box(width: iw, height: ih, {
        place(dx: 0.06cm, dy: 0.04cm, text(5.5pt, weight: "bold", fill: ink, str(i)))
        if names {
          let words = (if s.name == "BBMP property tax" { "Property tax" } else { s.name }).split(" ")
          let lines = if words.len() == 1 { words } else {
            let h = calc.ceil(words.len() / 2)
            (words.slice(0, h).join(" "), words.slice(h).join(" "))
          }
          place(horizon, dy: -0.02cm, box(width: iw, align(center, text(4.1pt, fill: ink, lines.join("\n")))))
        }
        extra(i, iw, ih)
      }))
    }))
  }
  if centre != none { place(dx: cell, dy: cell, box(width: 9 * cell, height: 9 * cell, centre)) }
})

/// A token: a disc in the player's colour with their initial.
#let token(p, r: 0.13cm) = circle(radius: r, fill: seats.at(p), stroke: 0.6pt + white,
  align(center + horizon, text(5pt, weight: "bold", fill: white, upper(names.at(p).first()))))

/// What a position shows on the board: owners as a tint and a corner mark, flats as dots, M for
/// mortgaged, tokens with their initials.
#let owned(pos) = (
  fill: i => if pos.owner.at(i) >= 0 { seats.at(pos.owner.at(i)).lighten(72%) } else { none },
  extra: (i, w, h) => {
    let o = pos.owner.at(i)
    if o >= 0 { place(dx: w - 0.17cm, dy: h - 0.17cm, circle(radius: 0.07cm, fill: seats.at(o))) }
    let f = pos.flats.at(i)
    if f > 0 and f < 5 { for k in range(f) { place(dx: w - 0.14cm - k * 0.12cm, dy: 0.06cm, rect(width: 0.09cm, height: 0.09cm, fill: good)) } }
    if f == 5 { place(dx: w - 0.36cm, dy: 0.06cm, rect(width: 0.3cm, height: 0.12cm, fill: palette.terra)) }
    if pos.mortgaged.at(i) == 1 { place(dx: w - 0.22cm, dy: 0.02cm, text(5.5pt, weight: "bold", fill: palette.terra, "M")) }
    let here = range(4).filter(p => pos.out.at(p) == 0 and pos.pos.at(p) == i)
    for (k, p) in here.enumerate() { place(dx: 0.04cm + k * 0.2cm, dy: h - 0.26cm, token(p, r: 0.11cm)) }
  },
)

/// The players' cash and worth, for the middle of the board.
#let holdings(pos, title) = align(center + horizon, box(width: 7.6cm, {
  set text(7pt, fill: ink)
  align(center, text(8.5pt, weight: "bold", title))
  v(0.15cm)
  grid(columns: (auto, auto, auto, 1fr), column-gutter: 0.35cm, row-gutter: 0.18cm, align: (left, right, right, left),
    [], [*cash*], [*worth*], [*owns*],
    ..range(4).map(p => (
      [#box(token(p)) #names.at(p)], money(pos.cash.at(p)), money(pos.worth.at(p)),
      text(6pt, range(40).filter(i => pos.owner.at(i) == p).map(i => str(i)).join(", ")),
    )).flatten(),
  )
  v(0.1cm)
  text(6pt, fill: luma(80))[Worth is cash plus what everything owned would sell for: a property at its price (half if mortgaged), a flat at half its cost.]
}))

// ---- Charts ----

/// Vertical bars over labels: `rows` of (label, value, colour); `top` is the axis maximum.
#let bars(rows, top: 1, w: 7cm, h: 2.6cm, fmt: v => pct(v)) = box(width: w, height: h + 0.75cm, {
  let n = rows.len()
  let bw = w / n
  for (k, (label, v, colour)) in rows.enumerate() {
    let bh = h * v / top
    place(dx: k * bw + bw * 0.15, dy: h - bh, rect(width: bw * 0.7, height: bh, fill: colour, radius: (top: 2pt)))
    place(dx: k * bw - 0.2cm, dy: h - bh - 0.36cm, box(width: bw + 0.4cm, align(center, text(5.5pt, fmt(v)))))
    place(dx: k * bw, dy: h + 0.1cm, box(width: bw, align(center, text(6.5pt, weight: "bold", label))))
  }
})

/// Horizontal bars: `rows` of (label, value, colour, strong); the axis runs from 0 to `top`.
#let hbars(rows, top: 1, w: 7.4cm, label-w: 2.6cm, fmt: v => pct(v)) = box(width: w, align(left, rows.map(((label, v, colour, strong)) => block(spacing: 0.42em, {
  box(width: label-w, text(7pt, weight: if strong { "bold" } else { "regular" }, label))
  box(width: (w - label-w - 1.2cm) * calc.max(0.01, v / top), height: 0.3cm, radius: 1.5pt, fill: colour,
    stroke: if strong { 0.8pt + palette.slate } else { none })
  h(0.25em)
  text(7pt, fmt(v))
})).join()))

/// Every player's chance as one bar split by player colour, with each share printed.
#let split(xs, w: 7cm, label: none) = box(width: w, {
  if label != none { box(width: 2.2cm, text(7pt, label)) }
  let width = if label != none { w - 2.3cm } else { w }
  for (p, x) in xs.enumerate() {
    box(width: width * x, height: 0.42cm, fill: seats.at(p),
      if x > 0.08 { align(center + horizon, text(6pt, weight: "bold", fill: white, pct(x, d: 0))) })
  }
})

/// A line chart: `lines` of (points as (x, y) pairs, colour, thickness); axes from `x0`..`x1` and `y0`..`y1`.
#let chart(lines, x0: 0, x1: 1, y0: 0, y1: 1, w: 9cm, h: 3.6cm, yticks: (), xticks: (), marks: (), dots: ()) = box(width: w + 1cm, height: h + 0.6cm, {
  let X(x) = (x - x0) / (x1 - x0) * w
  let Y(y) = h - (y - y0) / (y1 - y0) * h
  // Lines are clipped to the plot area, so a curve may run past the chosen axes.
  place(box(width: w, height: h, clip: true, {
    for (pts, colour, thick) in lines {
      for k in range(pts.len() - 1) {
        let (a, b) = (pts.at(k), pts.at(k + 1))
        place(line(start: (X(a.at(0)), Y(a.at(1))), end: (X(b.at(0)), Y(b.at(1))), stroke: thick + colour))
      }
    }
  }))
  for (v, label) in yticks {
    place(line(start: (0pt, Y(v)), end: (w, Y(v)), stroke: 0.3pt + luma(205)))
    place(dx: w + 0.1cm, dy: Y(v) - 0.14cm, text(6pt, fill: luma(90), label))
  }
  for (v, label) in xticks {
    place(dx: X(v) - 0.5cm, dy: h + 0.12cm, box(width: 1cm, align(center, text(6pt, fill: luma(90), label))))
  }
  for (x, colour, label) in marks {
    place(line(start: (X(x), 0pt), end: (X(x), h), stroke: (paint: colour, thickness: 0.8pt, dash: "dashed")))
    if label != none { place(dx: X(x) + 0.06cm, dy: -0.05cm, text(5.5pt, fill: colour, weight: "bold", label)) }
  }
  for (x, y, colour, r) in dots {
    place(dx: X(x) - r, dy: Y(y) - r, circle(radius: r, fill: colour, stroke: 0.5pt + white))
  }
})

/// A reliability diagram: each bin's mean chance said (across) against the share that won (up),
/// as dots sized by how many chances fell in the bin, with the diagonal of perfect calibration.
#let reliability(sets, size: 6cm) = box(width: size + 0.9cm, height: size + 0.8cm, {
  let X(v) = v * size
  let Y(v) = size - v * size
  place(rect(width: size, height: size, stroke: 0.4pt + luma(180)))
  for v in (0.25, 0.5, 0.75) {
    place(line(start: (X(v), 0pt), end: (X(v), size), stroke: 0.25pt + luma(220)))
    place(line(start: (0pt, Y(v)), end: (size, Y(v)), stroke: 0.25pt + luma(220)))
  }
  place(line(start: (0pt, size), end: (size, 0pt), stroke: (paint: luma(120), thickness: 0.6pt, dash: "dashed")))
  for v in (0, 0.25, 0.5, 0.75, 1) {
    place(dx: X(v) - 0.4cm, dy: size + 0.08cm, box(width: 0.8cm, align(center, text(5.5pt, fill: luma(90), str(int(v * 100)) + "%"))))
    place(dx: size + 0.08cm, dy: Y(v) - 0.12cm, text(5.5pt, fill: luma(90), str(int(v * 100)) + "%"))
  }
  place(dx: 0pt, dy: size + 0.42cm, box(width: size, align(center, text(6pt, fill: luma(70))[chance said #sym.arrow.r])))
  place(dx: 0.1cm, dy: 0.08cm, text(6pt, fill: luma(70))[share that won #sym.arrow.t])
  for (bins, colour) in sets {
    let most = calc.max(..bins.map(b => b.count))
    for k in range(bins.len() - 1) {
      let (a, b) = (bins.at(k), bins.at(k + 1))
      place(line(start: (X(a.said), Y(a.won)), end: (X(b.said), Y(b.won)), stroke: 0.8pt + colour))
    }
    for b in bins {
      let r = 0.05cm + 0.09cm * calc.sqrt(b.count / most)
      place(dx: X(b.said) - r, dy: Y(b.won) - r, circle(radius: r, fill: colour, stroke: 0.4pt + white))
    }
  }
})

#let terra = palette.terra
#let slate = palette.slate

#show: arcade.with(
  slug: "silk-board",
  title: [How Silk Board's computer plays],
  subtitle: [A companion to the game: where tokens land, a hand-made judge and a network that
    corrects it, every action tried with the real rules, trades weighed from both sides, and win
    chances checked against thousands of games],
  date: [December 2026],
  abstract: [
    Silk Board is a property game for two to six players, set in Bengaluru. Its computer looks
    no further ahead than the action in front of it. It tries every action it could take on a
    copy of the game, with the real rules, and asks a judge how each result leaves every
    player's chance of winning. The Medium computer's judge is a formula written by hand. The
    Hard computer's judge is a small neural network that learned, by playing itself, a
    correction to that formula. This companion follows one seeded game between four Hard
    computers through where tokens land, how a position is valued, how the computers buy, bid,
    build and trade, how the network learned, how strength is measured and how a game ends. It
    closes with the win chances the game shows on screen, which come from the same network, and
    a check of how honest they are over #num(cal.games) games.
  ],
)

= A game of Silk Board <sec:game>

#question[What does a computer have to decide in a game of Silk Board?]

#figure(drawing(ring(..owned(P), centre: holdings(P, [Turn #ex.example.turn, round #(P.round + 1)]))), caption: brief([The example position], [The
  example position, at turn #ex.example.turn of a seeded game between four Hard computers, with
  classic rules. Spaces are numbered in the order tokens visit them, from Majestic (0). A
  coloured band marks a locality's group. A tinted space and a dot in its corner show its owner,
  M a mortgage, and a lettered disc a player's token.])) <fig:board>

Silk Board is played on a ring of 40 spaces. Each player starts at Majestic, space 0, with
#money(ex.board.constants.startingCash), rolls two dice and moves clockwise. A player who passes
Majestic collects a salary of #money(ex.board.constants.salary). Most spaces can be owned: 22
localities in 8 groups, 4 metro lines and 2 utilities. A player who lands on one that nobody owns
may buy it at its price. If they do not, it goes to auction among all the players. A player who
lands on someone else's property pays that owner rent.

Rent is what makes the game. A locality's rent is small on its own and doubles when one player
owns its whole group. An owner of a whole group may then build flats on it, up to four on each
locality and then a tower. Each flat raises the rent many times over. Players can also mortgage a
property for half its price, sell buildings back for half their cost, and trade properties and
cash with one another. A player who owes more than they can raise goes bankrupt and leaves the
game. The other spaces are taxes, two card decks (Kismat and Lottery), Silk Board, where a token
waits like the jail of other property games, Cubbon Park and "Stuck in traffic", which sends a
token to Silk Board.

Every one of these choices is a decision for the computer, and they are of different kinds:

#cards(columns: 3,
  ([Buy or auction], [Landing on an unowned space, pay the price or let everyone bid for it.]),
  ([Bid], [In an auction, raise the bid or drop out. Prices go up in steps until one bidder is left.]),
  ([Build and sell], [Add a flat or tower to a whole group, or sell one back to the bank.]),
  ([Mortgage and redeem], [Raise half a property's price from the bank, or pay the loan back with 10% interest.]),
  ([Trade], [Offer properties and cash to another player, and answer their offers: accept, decline or counter.]),
  ([Raise money], [In debt, sell and mortgage until the debt is paid, or go bankrupt.]),
)

Leaving Silk Board is one more choice. A token there can pay a fine of ₹50 L, use a pass from the
card decks, or try to roll a double.

The setup screen adds another layer. A game has two to six players. It can end when one player is
left, after a set number of minutes, or after a set number of rounds. Cubbon Park can pay nothing,
a fixed bonus or the taxes collected there. The bank can hold the classic 32 flats and 12 towers,
any other stock or an unlimited supply. Two rules decide what happens to a bankrupt player's
property. One computer has to play well in every combination, including ones it never trained on.

The example in this companion is one seeded game between four Hard computers with classic rules.
@fig:board shows it at turn #ex.example.turn, when #who(0) is about to offer #who(tr.to) a
trade. Red owns #sp(11) and #sp(13), two of the three North localities. Green owns the third,
#sp(14). The rest of this companion works out how red values that position, how it finds the
offer, and why green accepts.

#takeaway[A computer must buy, bid, build, mortgage, raise money and trade, under rules that the setup changes from game to game.]

= Where tokens land <sec:odds>

#question[How often does a token land on each space?]

The value of a property is the rent it collects, and rent is collected only when someone lands
there. So the first thing the computer needs is how often each space is landed on.

== Two dice

#scene(drawing(bars(range(2, 13).map(t => (str(t), ex.odds.roll.at(t), if t == 7 { terra } else { terra.lighten(40%) })), top: 0.18, w: 6.6cm, h: 2.4cm)))[
  Two fair dice give 36 equally likely pairs. A total of 7 comes from six of them, so it is the
  commonest roll, and 2 and 12 come from one each. The bars are the chance of each total. A
  token therefore lands most often about seven spaces after where it stood.
]

#lemma(title: [The chance of a total])[
  With two fair dice, a total of $t$ from 2 to 12 has probability $(6 - |t - 7|) \/ 36$.
] <lem:dice>
#proof[
  The 36 ordered pairs are equally likely. The pairs with total $t$ are $(a, t - a)$ for every
  $a$ from 1 to 6 with $1 <= t - a <= 6$. For $t <= 7$ that is $a = 1, dots, t - 1$, which is
  $t - 1 = 6 - (7 - t)$ pairs. For $t > 7$ it is $a = t - 6, dots, 6$, which is $13 - t = 6 - (t - 7)$ pairs.
]

A double, two dice showing the same number, lets the player roll again after their move. Three
doubles in a row send the token to Silk Board instead.

#proposition(title: [Rolls per turn])[
  A turn has on average $1 + 1\/6 + 1\/36 = #fixed(ex.odds.movesPerTurn, d: 4)$ rolls.
] <prop:rolls>
#proof[
  Every turn has a first roll. It has a second exactly when the first is a double, which has
  probability $6\/36 = 1\/6$, and a third exactly when the first two are doubles, probability
  $1\/36$. A third double ends the turn at Silk Board, so there is never a fourth roll. The
  expected number of rolls is the sum of the probabilities that each roll happens.
]

`odds.ts` counts each of these rolls as one move, `MOVES_PER_TURN`. A third double moves the token
to Silk Board without landing anywhere that charges rent, so this overcounts by a small amount,
$1\/216$ of a move per turn.

== The board as a Markov chain

Where a token goes next depends only on where it is now, the dice and the cards. It does not
depend on how the token got there. A process with this property is a _Markov chain_, and its
long-run behaviour can be computed exactly.

#definition(title: [The board's chain])[
  The _states_ are the 39 spaces where a move can end, which is every space except "Stuck in traffic",
  which sends the token straight on to Silk Board. For states $i$ and $j$, $P_(i j)$ is the
  probability that one move from $i$ ends on $j$, after the dice, any card drawn on the way and
  "Stuck in traffic". A distribution $pi$ over the states is _stationary_ if $pi P = pi$. One
  more move then leaves it unchanged.
] <def:chain>

`odds.ts` builds $P$ in three steps. Each roll total moves the token that many spaces. On a card
space, each card in the deck is drawn with equal chance, and the card may move the token again or
send it to Silk Board. "Stuck in traffic" and the cards that say so send it to Silk Board. Three
simplifications keep the chain small, and each is small next to the dice. Cards are drawn
uniformly rather than in the deck's shuffled order, which no player knows anyway. Doubles count
through the average number of moves per turn (@prop:rolls). A token at Silk Board is taken to
leave on its next roll.

#theorem(title: [Where tokens end up])[
  The chain has exactly one stationary distribution $pi$. From any starting space, the
  distribution of the token after $k$ moves approaches $pi$ as $k$ grows, and the distance
  shrinks at least geometrically in $k$.
] <thm:stationary>
#proof[
  `figures.ts` multiplies $P$ by itself and finds that every entry of $P^(#ex.odds.primitive)$
  is positive. So within #ex.odds.primitive moves, any space can lead to any other. Let $delta > 0$
  be the smallest entry of $Q = P^(#ex.odds.primitive)$ and $n = 39$ the number of states. Then
  $Q = n delta U + (1 - n delta) R$, where $U$ is the matrix with every entry $1\/n$ and $R$ is
  another stochastic matrix. For two distributions $mu$ and $nu$, $mu U = nu U$, so
  $||mu Q - nu Q|| <= (1 - n delta) ||mu R - nu R||$, which is at most
  $(1 - n delta) ||mu - nu||$ in total variation distance. So $Q$ shrinks every distance by the factor $1 - n delta < 1$, and by
  Banach's fixed point theorem it has one fixed distribution, which is $pi$, with
  $||mu Q^m - pi|| <= (1 - n delta)^m$. Since $P$ never increases total variation distance, the
  same bound holds for $mu P^k$ with $m = floor(k \/ #ex.odds.primitive)$. This is the argument
  of Doeblin's condition, as in Levin, Peres and Wilmer, _Markov Chains and Mixing Times_,
  Theorem 4.9.
]

#scene(side: left, drawing(chart(
  ((ex.odds.distance.enumerate().slice(0, 31).map(((k, d)) => (k, d)), terra, 1.2pt),),
  x0: 0, x1: 30, y0: 0, y1: 1, w: 6.4cm, h: 3cm,
  yticks: ((0, "0"), (0.5, "0.5"), (1, "1")), xticks: ((0, "0"), (10, "10"), (20, "20"), (30, "30 moves")),
)))[
  The line is the total variation distance between where a token can be after $k$ moves from
  Majestic and $pi$. It is half the sum, over spaces, of the gap between the two probabilities:
  1 for distributions with nothing in common, 0 for equal ones. After one move it is
  #fixed(ex.odds.distance.at(1), d: 2), after ten #fixed(ex.odds.distance.at(10), d: 2) and after
  thirty #fixed(ex.odds.distance.at(30), d: 3). Tokens forget where they started within a few
  laps of the board.
]

`odds.ts` finds $pi$ by starting from the uniform distribution and multiplying by $P$ two hundred
times, which @thm:stationary guarantees converges. Rent, though, is paid on _landings_, not on
where a move ends. A card space is landed on, and so is the space a card then sends the token to.
So `LANDINGS` is $pi$ pushed through a second matrix that counts every landing of a move. Its
entries add up to #fixed(ex.odds.landingSum, d: 3), a little over 1, because about one move in
twenty lands twice.

#let owned-shares = ex.odds.landings.enumerate().filter(((i, x)) => S.at(i).price > 0)
#let lmax = calc.max(..owned-shares.map(x => x.at(1)))
#let lmin = calc.min(..owned-shares.map(x => x.at(1)))
// Each space's share of the landings counted in real games, against the chain's share of landings.
#let gaps = range(40).map(i => (i, ex.landingCheck.counts.at(i) / ex.landingCheck.total - ex.odds.landings.at(i) / ex.odds.landingSum))
#let widest = gaps.sorted(key: g => -calc.abs(g.at(1))).at(0)
#figure(drawing(ring(
  fill: i => terra.transparentize(100% - 100% * calc.max(0, (ex.odds.landings.at(i) - 0.018) / (lmax - 0.018)) * 0.75),
  extra: (i, w, h) => place(dx: 0pt, dy: h - 0.25cm, box(width: w, align(center, text(5.5pt, weight: "bold", fill: ink, fixed(100 * ex.odds.landings.at(i), d: 2))))),
  centre: align(center + horizon, box(width: 6.8cm, {
    set text(7pt, fill: ink)
    text(8.5pt, weight: "bold")[Landings per move, in %]
    v(0.15cm)
    [An even share would be 2.50 on every space. The darker a space, the more often it is landed on.]
    v(0.25cm)
    let top = ex.odds.landings.enumerate().sorted(key: x => -x.at(1)).slice(0, 4)
    [Most landed on: #top.map(((i, x)) => [#sp(i) (#i)]).join(", ").]
    v(0.15cm)
    let low = ex.odds.landings.enumerate().filter(x => x.at(1) > 0).sorted(key: x => x.at(1)).slice(0, 3)
    [Least: #low.map(((i, x)) => [#sp(i) (#i)]).join(", ").]
  })),
)), caption: brief([Where tokens land], [The share of all moves that land on each space, from the
  stationary distribution. The numbers are percentages of moves.])) <fig:landings>

The differences are real but modest. The most visited property is landed on about
#fixed(lmax / lmin, d: 2) times as often as the least visited. Whitefield is the most landed-on
property. It is six spaces past Silk Board, where tokens collect, and a Kismat card sends tokens
straight there. Majestic and the metro lines also gain from cards that send tokens to them. Ash
and Bishop computed the same kind of distribution for the classic board in 1972.

The chain is a model, so it is worth checking against play. In #ex.landingCheck.games games between
Medium computers, the game counted #num(ex.landingCheck.total) landings. Each space's share of
them is within #fixed(100 * calc.abs(widest.at(1)) + 0.05, d: 1) points of the chain's share. The
largest gap, #fixed(100 * calc.abs(widest.at(1)), d: 2) points, is at #sp(widest.at(0))
(#widest.at(0)), well within what so few landings per space leave to chance.

#live("landing", caption: brief([The chain at work], [Where a token can be after each move. Pick a
  starting space on the board, then make moves one at a time and watch the probabilities spread
  out and settle. The long-run button shows the stationary distribution they settle on. The
  figure runs `odds.ts`'s own matrix.]), drawing(ring(
    fill: i => if i == 0 { terra.lighten(30%) } else { none },
    centre: align(center + horizon, text(8pt, fill: ink)[After 0 moves: the token is on Majestic.]),
  )))

#takeaway[The board is a Markov chain whose landing shares the computer knows exactly; tokens forget where they started within a few laps.]

= Rent and the value of a group <sec:rent>

#question[How much is a property worth as rent?]

#let gi = ex.groupIncome
#let north = gi.at(2)
#let kr = S.at(14)
#scene(drawing(bars(range(6).map(f => (if f == 5 { "tower" } else { str(f) }, kr.rent.at(f) * if f == 0 { 2 } else { 1 }, if f == 3 { terra } else { terra.lighten(40%) })), top: calc.max(..kr.rent), w: 6.4cm, h: 2.6cm, fmt: v => money(v))))[
  The bars are the rent at #kr.name, priced at #money(kr.price), with its whole group
  owned and with each number of flats. The first bar is the doubled rent of a whole group with no
  flats. The rent rises steeply. The third flat adds #money(kr.rent.at(3) - kr.rent.at(2)), while
  the first adds #money(kr.rent.at(1) - 2 * kr.rent.at(0)).
]

Every locality's rent table follows the same pattern, from its price. A tower rents for about
4.8 times the price, and the flats rent for 11%, 33%, 75% and 88% of the tower. So the rent is
_convex_ in the number of flats. Each of the first three flats adds more than the one before.

#definition(title: [Rent per opponent move])[
  A property's _rent per opponent move_ is $r_i = ell_i dot R_i$, the share of moves that land
  on it (@fig:landings) times the rent due there. Over $m$ moves by opponents, its owner expects
  $m dot r_i$ in rent.
] <def:income>

With four players, each player sees three opponents move about #fixed(3 * ex.odds.movesPerTurn, d: 2)
times per round. That makes rent per opponent move the natural unit for comparing a flat's cost
with what it brings in.

#figure(drawing(box(width: 12cm, {
  let w = 12cm
  let gw = w / 8
  let h = 2.6cm
  let top = 0.12
  for (g, row) in gi.enumerate() {
    for (k, v) in row.perLakh.enumerate() {
      let bw = gw * 0.15
      let bh = h * v / top
      place(dx: g * gw + 0.15cm + k * bw * 1.1, dy: h - bh, rect(width: bw, height: bh, fill: if k == 2 { terra } else { terra.lighten(50%) }))
    }
    place(dx: g * gw, dy: h + 0.1cm, box(width: gw, align(center, text(5.5pt, fill: ink, ex.board.groups.at(g).name))))
    place(dx: g * gw + 0.15cm, dy: h + 0.4cm, box(width: gw - 0.3cm, height: 0.12cm, fill: rgb(ex.board.groups.at(g).colour)))
  }
  v(h + 0.7cm)
})), caption: brief([What each flat earns], [For each group, the rent per opponent move gained by
  each step of building on the whole group, per lakh the step costs: first, second, third and
  fourth flat, then the tower. The third step, darker, earns the most in every group.])) <fig:steps>

#proposition(title: [The third flat earns the most])[
  In every group of the board, the third round of flats, one on each locality, adds more rent
  per opponent move per lakh spent than any other round of building.
]
#proof[
  This is a fact about the board's numbers rather than a general law. `figures.ts` computes the
  gain of each step for every group from the rent tables and the landing shares, and the third
  step is the largest in all #gi.len() groups (@fig:steps). It follows from the shape of the
  tables. The third flat takes a locality from 33% to 75% of its tower rent, the largest jump,
  and every flat costs the same.
]

So a group is worth far more than the sum of its parts, and most of that worth is unlocked at
three flats. For the North group, owning it whole with three flats on each locality earns
#fixed(north.income.at(3), d: 1) lakhs per opponent move, against #fixed(north.income.at(0), d: 2)
for owning it whole with none. This is why red, holding two of the North localities, pays well
for the third (@sec:trade). The analyses of the classic board by Ash and Bishop, and later ones
of return on investment per group, reach the same conclusion, that returns
jump at three buildings.

#takeaway[Rent rises steeply with flats, and the third flat on a whole group pays best, so the value of a property depends on the group it completes.]

= The hand-made judge <sec:eval>

#question[How can a formula turn a position into every player's chance of winning?]

The Medium computer judges a position with `evaluate.ts`. The formula gives each player a
_strength_ in lakhs, a rough measure of what that player is worth over the rest of the game. It
then turns the strengths into chances that add up to 1.

#let k = med.horizon
#let terms(p) = {
  let x = med.parts.at(p)
  let w = med.params
  (
    ("worth", x.at(0), slate.lighten(30%)),
    ("rent", x.at(1) * k, good),
    ("groups", w.potential * x.at(2) * k, good.lighten(45%)),
    ("building", w.buildUp * calc.max(0, x.at(3) * k - x.at(4)), terra.lighten(40%)),
    ("buying", w.opportunity * x.at(7), palette.marigold),
    ("rent due", -x.at(5) - w.shortfall * x.at(6), terra),
  )
}
#let term-colours = terms(0).map(t => (t.at(0), t.at(2)))

#figure(drawing(box(width: 12cm, align(left, {
  let w = 12cm
  let lw = 1.4cm
  let scale = (w - lw - 1.4cm) / 2400
  for p in range(4) {
    block(spacing: 0.45em, {
      box(width: lw, text(7pt)[#box(token(p)) #names.at(p)])
      for (name, v, colour) in terms(p).filter(t => t.at(1) > 0) {
        box(width: v * scale, height: 0.42cm, fill: colour, stroke: 0.3pt + white,
          if v * scale > 0.7cm { align(center + horizon, text(5.5pt, fill: white, weight: "bold", str(int(calc.round(v))))) })
      }
      h(0.3em)
      text(7pt, [#str(int(med.strength.at(p))) #h(0.4em) #text(fill: luma(90))[#pct(med.chances.at(p), d: 0)]])
    })
  }
  v(0.1cm)
  text(6.5pt, term-colours.slice(0, 5).map(((n, c)) => [#swatch(c) #n]).join(h(0.8em)) + [ #h(0.8em) rent due is subtracted])
}))), caption: brief([Medium's strengths], [Each player's strength at the example position, built from
  its terms in lakhs, with the total and the chance it gives. Worth dominates; the rest decides
  the order.])) <fig:parts>

#translate(caption: brief([The parts], [The eight numbers `parts` in `evaluate.ts` computes
  for each player, in lakhs or lakhs per opponent move.]),
  [worth: cash, property at its price (half if mortgaged), buildings at half their cost], $W$,
  [rent per opponent move from everything owned (@def:income)], $r$,
  [what partly owned groups would earn whole with three flats, times the share owned squared, halved if a rival holds part], $g$,
  [what whole groups would still gain by building to three flats, and what that costs], [$b$, $c$],
  [rent expected on the next roll, and the shortfall of cash against the worst rent it could bring], [$d$, $s$],
  [the price of unowned property within reach of the next roll], $o$,
)

#translate(caption: brief([The strength], [How `strengths` in `evaluate.ts` weighs the parts
  into a strength, for $n$ players still in.]),
  [the horizon: #med.params.horizon rounds, or the rounds left if fewer], $h$,
  [opponent moves the rent is counted over], $k = (n - 1) dot #fixed(ex.odds.movesPerTurn, d: 3) h$,
  [what building would still add, if positive], $B = max(0, k b - c)$,
  [worth and rent to come], $x = W + k r$,
  [plus the promise of groups and of building], $+ gamma k g + beta B$,
  [minus the risk of the next roll, plus buying chances], $- d - sigma s + omega o$,
)

With four players and no end in sight, $k = 3 dot #fixed(ex.odds.movesPerTurn, d: 3) dot #med.params.horizon = #fixed(k, d: 1)$:
rent counts for #med.params.horizon rounds of everyone else's moves. The weights are
$gamma = #med.params.potential$, $beta = #med.params.buildUp$, $sigma = #med.params.shortfall$ and
$omega = #med.params.opportunity$, tuned by playing the evaluator against itself across setups. At the example position nobody owns a whole group, so
the building term is zero for everyone. Blue's lead comes from its groups term, since it owns two of
the three South localities.

The strengths become chances through a _softmax_.

#definition(title: [Softmax with a temperature])[
  Given strengths $x_1, dots, x_n$ of the players still in and a temperature $T > 0$, player
  $i$'s chance of winning is
  $ p_i = e^(x_i \/ T) / (sum_j e^(x_j \/ T)). $
  Medium sets $T = max(50, #med.params.temperature M)$ in lakhs, where $M$ is the mean strength
  of the players still in.
] <def:softmax>

#proposition(title: [Chances that do not depend on the size of the money])[
  The chances add up to 1, adding the same amount to every strength leaves them unchanged, and
  so does multiplying every strength by the same factor $a > 0$ when $T$ is proportional to the
  mean strength.
] <prop:softmax>
#proof[
  The numerators add up to the denominator. Adding $c$ to every $x_j$ multiplies every
  numerator and the denominator by $e^(c \/ T)$. Multiplying every $x_j$ by $a$ multiplies
  $M$, and so $T$, by $a$ (while $T$ is above its floor of 50), which leaves every ratio $x_j \/ T$ unchanged.
]

The second property is why the temperature follows the money. Early in a game every player is
worth about #money(ex.board.constants.startingCash), and later the totals grow with rent and
building. A fixed temperature would make the same relative lead look decisive late in a game and
negligible early. At the example position $T = #fixed(med.temperature, d: 1)$, and red's chance
is #pct(med.chances.at(0)).

The formula had to be written with care for one property of rent. It once credited a whole group
with its future three-flat rent at the _average_ gain per flat. Rent is convex, so the first flat
added less rent than that credit, and every flat looked like a loss, so the evaluator never built.
It now counts what is left to gain from each locality's _current_ rent, and only a share of it.

#proposition(title: [A flat raises the strength])[
  Let a whole group have no mortgages, room to build, and a remaining building gain larger than
  its cost ($k b > c$). Building one flat costing $c_f$ on a locality with landing share $ell$,
  where it raises the rent by $Delta R$, changes the strength by
  $ Delta x = (1 - beta) k ell Delta R - (1\/2 - beta) c_f, $
  with $beta = #med.params.buildUp$ the building weight. So a flat raises the strength when its
  rent over the horizon exceeds about #fixed((0.5 - med.params.buildUp) / (1 - med.params.buildUp), d: 2) times its cost.
]
#proof[
  The flat moves $ell Delta R$ from the building term to the rent term. The rent part $r$ rises by
  $ell Delta R$ and $b$ falls by the same, while $c$ falls by $c_f$. The rent term gains
  $k ell Delta R$ and the building term loses $beta (k ell Delta R - c_f)$. Worth falls by
  $c_f \/ 2$, because the cash paid is $c_f$ and the flat counts at half its cost. Adding these
  gives $Delta x$.
]

#takeaway[Medium's judge adds up worth, rent over a horizon, the promise of groups and the risk of the next roll, and a softmax scaled to the money in play turns the totals into chances.]

= Deciding by trying actions <sec:decide>

#question[How does one judge make every kind of decision?]

The computer never needs to know what an action does. It asks the rules. For each action it
could take, it copies the game, applies the action with the same function that runs the real
game, `act` in `rules.ts`, and asks the judge for every player's chance of winning in the
result. It plays the action that leaves its own chance highest. A position judged just after an
action, before any dice, is called an _afterstate_. TD-Gammon judged backgammon moves the same way,
and Sutton and Barto's _Reinforcement Learning_ describes the method.

This design is what lets one computer play every setup. A shortage auction, a tax on worth,
Cubbon Park's pot or a bankruptcy rule changes what `act` does, and the judge sees the result.
Nothing about the rules has to be learned or written twice.

#let decide-alg = (
  require[a position $s$ where player $p$ must act; a judge $J$ giving every player's chance; margins $mu = #ex.margins.owner$ and $mu_t = #ex.margins.trade$],
  ensure[$p$'s action],
  ln(0, [*if* a trade is offered to $p$ *then return* accept, a counter-offer or decline], note: [@sec:trade]),
  ln(0, [*if* an auction is under way *then return* a bid up to the reservation price, or pass], note: [@sec:auction]),
  ln(0, [*if* $p$ is in debt *then return* the sale or mortgage that costs $p$ the least chance]),
  ln(0, [*if* $p$ landed on an unowned space *then return* buy or auction], note: [@sec:auction]),
  ln(0, [*if* it is time to roll *then return* roll, or leave Silk Board early if that is worth $mu$ more]),
  ln(0, [$C <-$ every build, sale, mortgage and redemption the rules allow $p$ now]),
  ln(0, [*if* $|C| > #ex.margins.shortlist$ *then* $C <-$ the #ex.margins.shortlist that Medium's evaluator rates best], note: [Hard only]),
  ln(0, [$a^* <- arg max_(a in C) J("act"(s, a))_p$], note: [each tried on a copy]),
  ln(0, [*if* $J("act"(s, a^*))_p > J(s)_p + mu$ *then return* $a^*$]),
  ln(0, [*if* $p$ has made no offer this turn *then return* the best offer that gains both sides $mu_t$, if any]),
  ln(0, [*return* end the turn]),
)

#algorithm(caption: brief([How a computer decides], [How a computer decides. This is `decide` in
  `src/games/silk-board/decide.ts`; the computer calls it again after every action, so a turn
  of several builds is several calls.]), pseudocode(decide-alg)) <alg:decide>

#let opt-label(o) = [#o.action.type #sp(o.action.space)]
#let nets = ow.options.filter(o => o.shortlisted).map(o => o.network).sorted().rev()
#let owner-bars(key, lo, hi, only-short: false, plain: false) = hbars(
  ow.options.filter(o => not only-short or o.shortlisted).map(o => (opt-label(o), (o.at(key) - lo) / (hi - lo),
    if plain { terra.lighten(30%) } else if o.action == ow.chosen and key == "network" { good } else if o.shortlisted { terra.lighten(30%) } else { soft },
    not plain and o.action == ow.chosen and key == "network")),
  top: 1, w: 7.6cm, label-w: 3.1cm, fmt: v => fixed(lo + v * (hi - lo)))

#story()
#step([The options], code: (label: <alg:decide>, lines: decide-alg), focus: (6,), window: 1,
  drawing(owner-bars("screen", 0, 0.5, plain: true)))[
  At turn #ow.turn, #who(ow.p) has rolled and moved. It owns the whole South group and could
  build on any of it, mortgage any property with no buildings in its group, or redeem a
  mortgage. That makes #ow.options.len() options. The bars are Medium's evaluator's chance for
  blue after each one.
]
#step([The shortlist], code: (label: <alg:decide>, lines: decide-alg), focus: (7,), window: 1,
  drawing(owner-bars("screen", 0, 0.5)))[
  Hard keeps the #ex.margins.shortlist options Medium's evaluator rates best, in colour, and drops the grey ones. The
  three mortgages of South localities would stop blue building there, and the evaluator drops
  them at once.
]
#step([The network rates the shortlist], code: (label: <alg:decide>, lines: decide-alg), focus: (8,), window: 1,
  drawing(owner-bars("network", 0, 0.5, only-short: true)))[
  The network rates the #ex.margins.shortlist that are left. It is less optimistic for blue
  than the evaluator. Its best option is a flat on #sp(ow.chosen.space), ahead of the next by
  #fixed(100 * (nets.at(0) - nets.at(1)), d: 2) points of win chance. The three flats are worth almost
  the same, and either judge would build.
]
#step([Compare with doing nothing], code: (label: <alg:decide>, lines: decide-alg), focus: (9,), window: 1,
  drawing(hbars((
    ([end the turn now], ow.stay, soft, false),
    ([with the margin], ow.stay + ex.margins.owner, soft.lighten(30%), false),
    ([build on #sp(ow.chosen.space)], ow.options.find(o => o.action == ow.chosen).network, good, true),
  ), top: 0.5, w: 7.6cm, label-w: 3.1cm, fmt: v => fixed(v))))[
  Building beats ending the turn by more than the margin of #ex.margins.owner, so blue builds.
  Then it decides again from the new position, and stops once nothing beats doing nothing.
]

The margin keeps the computer from acting on differences smaller than the judge can tell apart.
Without it, the computer could mortgage a property on one call and redeem it on the next as the
judge's numbers wobble, paying 10% interest each time.

== Why a shortlist

The network costs more than the evaluator. On the example position one network judgement of
every player takes about #ex.judgeCost.ratio times as long as the evaluator's, on the machine that
built this companion. Hard therefore lets the evaluator shortlist the owner actions and asks the
network only about the best #ex.margins.shortlist. This works because the network is a correction
to the evaluator (@sec:net), so the two mostly agree on which options are good.

`figures.ts` checked the shortlist over #ex.shortlist.games games between Hard computers, at every
owner decision with more than #ex.margins.shortlist options, #num(ex.shortlist.decisions) of them. The
network's favourite option was in the shortlist in #pct(ex.shortlist.kept / ex.shortlist.decisions, d: 0)
of them. More to the point, rating every option instead would have changed what Hard did in
only #num(ex.shortlist.decisions - ex.shortlist.same) decisions, #pct(1 - ex.shortlist.same / ex.shortlist.decisions).
Most of the network's favourites that the shortlist misses are not worth doing anyway, because they do not
beat ending the turn by the margin.

Offers are the exception. Hard searches for offers with the network itself (@sec:trade).
Searching them with the evaluator and only confirming the result with the network made Hard
weaker, because an evaluator's search finds the trades the evaluator likes, and most of the
network's advantage over Medium is in which trades it offers.

#takeaway[Every decision tries the legal actions on a copy with the real rules and keeps the one the judge rates best; a cheap evaluator shortlists for the expensive one.]

= Buying and bidding <sec:auction>

#question[When should a computer buy, and how high should it bid?]

When a player lands on an unowned property, buying it is not the only alternative to leaving
it. If they decline, everyone bids for it, and a rival may get it for less than its price. So the
computer compares owning it at its price with the most likely result of an auction, which it takes to be the richest
other player owning it at 70% of its price. It buys only if owning it is worth at least as much.

At turn #au.turn, #who(au.declinedBy) landed on the #sp(au.space), priced at #money(au.price), with
#money(au.declinerCash) in hand, and declined. In red's judgement, paying full price for a single
metro line left it worse off than letting the richest rival have it cheaply.

== The reservation price

#definition(title: [Reservation price])[
  In an auction, let $W_p (x)$ be player $p$'s chance of winning the game if $p$ wins the lot at
  price $x$ and nobody bids again, and $L_p$ their chance if they drop out now. $p$'s
  _reservation price_ is the highest $x$ with $W_p (x) >= L_p$, the most that winning is still
  worth.
] <def:reservation>

The computer works out $L_p$ by playing the rest of the auction out on a copy. If it drops out,
the current leader takes the lot at the current bid, or, if nobody has bid yet, the next bidder
takes it at a discount. It then finds the reservation price by _bisection_: it keeps a price
$l$ where winning is worth it and a price $h$ where it is not, tries the price halfway between,
and keeps whichever half still has one of each.

#proposition(title: [What bisection guarantees])[
  Starting from $l$, the lowest legal bid, with $W_p (l) >= L_p$, and $h$, the player's cash,
  bisection ends with a price $l$ where $W_p (l) >= L_p$, within 2 lakhs of a price where
  winning is judged worse, after at most $ceil(log_2 h)$ judgements. If $W_p$ falls as the
  price rises, $l$ is the reservation price to within 2 lakhs.
] <prop:bisect>
#proof[
  Each step keeps $W_p (l) >= L_p > W_p (h)$, because the midpoint replaces whichever end it
  agrees with. Each step halves $h - l$, so after $ceil(log_2 h)$ steps the gap is at most 2.
  If $W_p$ is falling, every price at or below $l$ is worth winning and every price at or above
  $h$ is not, so the reservation price is in $[l, h)$.
]

The first part holds whatever the judge says. The computer never bids a price at which its own
judge says winning is worse than dropping out. The computer does not bid its reservation price at
once. It raises by a twentieth of the lot's price, at least 10 lakhs, while the next bid is still
below its reservation price. Auctions between computers then take a few rounds instead of
hundreds.

#let au-lines = au.bidders.map(b => (b.curve.map(c => (c.amount, c.win)), seats.at(b.p), 1.1pt))
#let au-lose = au.bidders.map(b => (((0, b.lose), (3 * au.price, b.lose)), seats.at(b.p).lighten(45%), 0.7pt))
#let res = au.bidders.sorted(key: b => b.p)
In @fig:auction, the reservation prices at the first round of bidding were
#res.map(b => [#names.at(b.p) #money(b.reservation)]).join(", ", last: " and "). Green values the
line most, because it already owns the #sp(5), and a second line doubles the fare at both. The bidding
went up in steps of #money(10). After #au.bids bids, #who(au.winner) won the line for
#money(au.paid). Red, which had declined to pay #money(au.price), dropped out first.

#live("auction", props: (example: "silk-board"), caption: brief([Values at every price], [The
  auction for the #sp(au.space), with each player's chance of winning the game if they win the line
  at each price (the falling curves) and if they drop out (the flat lines in a lighter shade), at
  their first turn to bid. A dot marks where they meet, the reservation price. On the page the
  network computes them; choose a bidder to watch the bisection find their price.]),
  drawing(chart(au-lines + au-lose, x0: 0, x1: 3 * au.price, y0: 0, y1: 0.5, w: 10cm, h: 4cm,
    yticks: ((0, "0%"), (0.25, "25%"), (0.5, "50%")), xticks: range(0, 4).map(m => (m * au.price, money(m * au.price))),
    dots: au.bidders.filter(b => b.reservation > 0).map(b => (b.reservation, b.lose, seats.at(b.p), 0.09cm))))) <fig:auction>

#takeaway[A computer buys when owning beats a rival owning it cheaply, and bids up to the highest price at which winning still beats dropping out.]

= Trading <sec:trade>

#question[How does a computer find a trade that both sides accept, and should it?]

Trades are where a game of Silk Board is won. Most groups are split between players after the
first laps, and only a trade can complete one. A trade must leave the other player better off
too, or they will not accept it. So the computer has to judge the trade from both sides.

The judge already does this. It gives every player's chance, so the computer can ask how a
trade changes its partner's chance as easily as its own. It assumes the partner judges the way it
does, which is exactly true when the partner is another Hard computer.

#proposition(title: [A trade both like costs the others])[
  For any trade between $p$ and $q$, with chances judged before and after,
  $Delta_p + Delta_q = - sum_(r != p, q) Delta_r$.
] <prop:zero>
#proof[
  The chances add up to 1 before and after the trade (@prop:softmax), so their changes add up to 0.
]

So when both sides of a trade gain, the other players pay for it. A trade that completes a group
for one player is bad news for everyone the group's rent will come from.

== Searching for an offer

#let tsum = tr.after.zip(tr.before).map(((a, b)) => a - b)
The computer looks for an offer once a turn, after its move. For each other player it lists what it
might ask for, which is that player's pieces of groups the computer already has part of. It lists what it
might give: nothing, that player's missing pieces of their own groups, or a lone property of its
own. For each pair of asks and gives, the cash is the unknown. More cash to the partner raises
the partner's gain, so bisection finds the least cash that gives the partner the trade margin of
#tr.margin, in their own judgement. Of all these offers, the computer keeps the one that gains
it the most, if that gain is also at least the margin.

#let curve-lines = (
  (tr.curve.map(c => (c.cash, c.me)), seats.at(0), 1.2pt),
  (tr.curve.map(c => (c.cash, c.them)), seats.at(tr.to), 1.2pt),
  (((tr.curve.at(0).cash, tr.margin), (tr.curve.at(-1).cash, tr.margin)), luma(120), 0.6pt),
)
#let cx0 = tr.curve.at(0).cash
#let cx1 = tr.curve.at(-1).cash
#let trade-chart(dots: (), h: 3.6cm) = chart(curve-lines, x0: -400, x1: 800, y0: -0.25, y1: 0.25, w: 7cm, h: h,
  yticks: ((-0.2, "−20"), (0, "0"), (0.2, "+20")), xticks: ((-400, money(-400)), (0, "0"), (400, money(400)), (800, money(800))),
  marks: ((tr.cash, terra, money(tr.cash)),), dots: dots)

#scene(side: left, drawing(trade-chart()))[
  Red's best offer is #sp(tr.give.spaces.at(0)) and #money(tr.cash) for green's #sp(tr.take.spaces.at(0)).
  The lines are each side's gain in points of win chance, judged by the network, if the cash red
  adds were each amount from #money(-400) to #money(800). The line for #who(0) falls as red pays more, and the line for #who(tr.to) rises.
  Negative cash means green pays. The grey line is the margin. The dashed line is the cash the
  search settled on, where green's gain first clears the margin.
]

#story()
#for (k, pr) in tr.probes.enumerate() {
  if k in (0, 1, 3, tr.probes.len() - 1) {
    step([Try #money(pr.mid)], code: none, drawing(trade-chart(h: 2.8cm, dots: tr.probes.slice(0, k + 1).map(q => (q.mid, q.them, if q.ok { good } else { terra }, 0.08cm)))))[
      Red's search knows the answer lies between #money(pr.lo) and #money(pr.hi), and tries
      the middle, #money(pr.mid). There green's gain would be #pts(pr.them) points, which
      #if pr.ok [clears the margin, so less cash may do] else [falls short, so more cash is needed].
      #if k == tr.probes.len() - 1 [After #tr.probes.len() tries the bracket is under 5 lakhs wide, and the offer pays its top end, #money(tr.cash).]
    ]
  }
}

#figure(drawing(box(width: 9cm, {
  split(tr.before, w: 9cm, label: [before])
  v(0.12cm)
  split(tr.after, w: 9cm, label: [after the trade])
  v(0.15cm)
  text(6.5pt, range(4).map(p => [#swatch(seats.at(p)) #names.at(p) #pts(tsum.at(p))]).join(h(0.9em)))
})), caption: brief([Every player's chance], [Every player's chance of winning, judged by the
  network, before red's offer and after green accepts it, with the change in points.])) <fig:trade>

The trade completes the North group for red, and its chance rises by #pts(tsum.at(0)) points to
#pct(tr.after.at(0)). Green gains #pts(tsum.at(tr.to)) points, just over the margin, as the search
intended. Blue and yellow pay for both, as @prop:zero requires, with changes of #pts(tsum.at(1)) and
#pts(tsum.at(3)) points.

== Answering

A computer offered a trade accepts it when its chance after accepting beats its chance after
declining by the margin. Both are judged at the same point of the game, with play back with the
proposer, so only the trade differs. Green's chance after accepting is #pct(tr.accept, d: 2), and
after declining #pct(tr.reject, d: 2), a gain of #pts(tr.accept - tr.reject, d: 2) points, just over
the margin of #tr.margin, so green accepts. If an offer falls short, the computer may counter with
the same properties and its own price for them, found by bisection the same way. An exchange
allows #tr.maxCounters counter-offers.

Two Hard computers judge a trade identically, so an offer one makes is an offer the other
accepts. In #ex.offers.games games between Hard computers, all #ex.offers.offers offers were
accepted. A person is under no such obligation. The computer then offers what a player who judges
like its network would accept, and a person may decline. Two rules keep it from pestering:
one offer a turn, and the same request to the same player at most twice a game.

#live("trade", props: (example: "silk-board"), caption: brief([Weighing a trade], [Red's offer
  for #sp(tr.take.spaces.at(0)), judged by the network on the page. Slide the cash red adds and
  watch both sides' gains and every player's chance. Green accepts where its gain clears the
  margin.]), drawing(trade-chart()))

#takeaway[The computer asks for what completes its groups, pays just enough cash for the partner to gain the margin in the partner's own judgement, and every gain both sides make comes from the other players.]

= Building and the bank <sec:build>

#question[What changes when the bank runs out of flats?]

Building follows three rules from the classic game. A player builds only on a whole group with
no mortgages. Building is even. No locality may get more than one flat ahead of the rest of its
group, and selling is even the same way. Buildings come from the bank's stock, by default
#ex.board.constants.bankFlats flats and #ex.board.constants.bankTowers towers. A tower takes the
place of four flats, which go back to the bank, and breaking a tower back into flats needs four
flats in the bank.

#proposition(title: [The stock is a limit])[
  With #ex.board.constants.bankFlats flats, at most #calc.floor(ex.board.constants.bankFlats / 3)
  localities can hold three flats at once, out of the board's #calc.floor(ex.board.constants.maxFlats / 4).
]
#proof[
  Three flats on each of $m$ localities use $3 m$ flats, so $3 m <= #ex.board.constants.bankFlats$.
]

Since the third flat is the most profitable step (@sec:rent), the bank's stock decides how many
groups can reach it, about three groups' worth. Towers ease the limit, since each one returns four
flats. So does holding the stock, which is a classic tactic. Four flats on each locality and no
towers keep the bank's flats from everyone else.

When the bank cannot supply everyone who could build, the classic rule auctions each of its last
flats or towers among them, opening at the building's price. Setup can choose instead to let
whoever builds first have it. A computer that tries a build which starts such an auction judges it
as winning that auction at the opening price, the best case, and the bidding then tests it. It
also tries each such build only once a turn. Without that rule a computer could build, start the
auction, find that winning was worth less than its judge had hoped, pass, and then build again,
forever.

Mortgages are the other source of money. A mortgage raises half a property's price, and paying
it back costs the loan plus 10% interest. A property traded while mortgaged costs its new owner
10% of the loan at once. When a player owes more than their cash, the computer sells or mortgages
whatever costs it the least chance, one step at a time, until it can pay, and goes bankrupt only
when nothing is left. Every one of these is an action `act` applies, so @alg:decide handles them
all without special rules.

#takeaway[The bank's limited stock and its shortage auctions are rules like any other, so the computer tries the action, and the rules say what happens.]

= The value network <sec:net>

#question[What does Hard's network see, and why is it a correction to Medium?]

The Medium evaluator is a reasonable judge, but its weights are guesses tuned by hand, and it
knows nothing its formula does not say. Hard judges with a neural network that learned from
#num(net.games) games of self-play (@sec:train). The network does not replace the evaluator. It
adds a learned correction to the evaluator's judgement of each player.

== What it sees

#let bk = net.blocks
#translate(caption: brief([The network's inputs], [The network's #net.inputs inputs, for one
  player, the _viewer_. Players sit in six slots in turn order from the viewer, so one network
  serves two to six players; slots nobody uses stay at 0. `features.ts` defines them.]),
  [per ownable space (#bk.at(0).count): which slot owns it; flats as a thermometer (at least 1, 2, 3, 4, a tower) and mortgaged, split by whether the viewer owns it], $#bk.at(0).count times #bk.at(0).per = #bk.at(0).size$,
  [per player slot (#bk.at(1).count): in the game; cash as a thermometer and a number; position (40); at Silk Board; holds a pass; whole groups; Medium's eight parts and its judgement of the player], $#bk.at(1).count times #bk.at(1).per = #bk.at(1).size$,
  [the game: whose decision, whose turn, the phase, flats and towers left in the bank, the park's pot, players left, rounds left], $#bk.at(2).size$,
  [the setup: how the game ends, the park, the shortage rule and both bankruptcy rules], $#bk.at(3).size$,
)

A _thermometer_ turns a number into on-off inputs, one per threshold it passes. Cash of ₹6 Cr
switches on the inputs for at least ₹50 L, ₹1 Cr, ₹2 Cr, ₹3 Cr and ₹5 Cr. Most inputs are on-off,
and only about #net.views.at(0).active of the #net.inputs are non-zero for a position, so the
network adds up the weights of those few. It also sees Medium's own parts and judgement of every
player, so it never has to rediscover what the formula already knows.

== What it computes

#definition(title: [Hard's judge])[
  For the position seen by player $i$, the network computes a hidden layer of #net.hidden units,
  $h = max(0, W_1 x_i + b_1)$, and a correction $c_i = w_2 dot h + b_2$. Player $i$'s strength is
  $z_i = m_i + c_i$, where $m_i$ is Medium's softmax exponent for $i$, $x_i \/ T$ in
  @def:softmax, minus its mean over the players still in. The network runs once per player still
  in, and the chances are a softmax, $p_i = e^(z_i) \/ sum_j e^(z_j)$.
] <def:net>

#proposition(title: [A silent network is Medium])[
  If the output weights $w_2$ and $b_2$ are 0, the network's chances are exactly Medium's.
] <prop:silent>
#proof[
  Then $c_i = 0$ for every player, so $z_i = m_i$. Medium's chances are the softmax of
  $x_i \/ T$, and $m_i$ differs from $x_i \/ T$ by the same mean for every player, which does
  not change a softmax (@prop:softmax).
]

A new network starts with $w_2 = 0$, so it plays exactly like Medium before it has learned
anything. Training then penalises large corrections, so where the network has seen few positions
it stays close to Medium.

#let viewrows = range(4).map(p => (p, net.views.at(p)))
#figure(drawing(box(width: 11cm, {
  set text(7pt)
  grid(columns: (1.6cm, 1.9cm, 1.9cm, 1.9cm, 1.9cm, 1.6cm), row-gutter: 0.22cm, column-gutter: 0.1cm, align: (left, right, right, right, right, right),
    [], [Medium's $m_i$], [correction $c_i$], [Medium's chance], [network's chance], [shown],
    ..viewrows.map(((p, v)) => (
      [#box(token(p)) #names.at(p)],
      fixed(v.base), text(fill: if v.correction >= 0 { good } else { terra }, (if v.correction >= 0 { "+" } else { "" }) + fixed(v.correction)),
      pct(med.chances.at(p)), pct(net.raw.at(p)), pct(net.shown.at(p)),
    )).flatten())
})), caption: brief([Hard's judgement], [Hard's judgement of the example position, player by
  player, with Medium's centred exponent, the network's correction, and the chances from each. The
  last column is what the game shows (@sec:predictor).])) <fig:net>

At the example position the network disagrees with Medium in a clear direction. It raises red
by #fixed(net.views.at(0).correction, d: 2) and lowers blue by #fixed(-net.views.at(1).correction, d: 2).
Most of blue's lead in Medium's judgement came from its groups term (@fig:parts), and the
network, trained on how games like this one ended, trusts that term less. Red's chance rises from
#pct(med.chances.at(0)) to #pct(net.raw.at(0)), and blue's falls from #pct(med.chances.at(1)) to
#pct(net.raw.at(1)).

#proposition(title: [The cost of a judgement])[
  With $a$ inputs on, one player's view costs $a dot H + H$ multiply-adds for $H$ hidden units.
]
#proof[
  $W_1 x = sum_(j : x_j != 0) x_j W_1^((j))$, so only the $a$ columns of inputs that are on are
  added, $H$ numbers each, and the output adds $H$ more.
]

Here that is #num(net.views.at(0).active * net.hidden + net.hidden) per view, four views a
position. The weights are stored by input, each input's #net.hidden weights side by side, so the
sum reads memory in order. They ship as 16-bit integers with one scale per input, which keeps
every output within 0.0001 of the trained network's and makes the file
#num(calc.round(net.bytes / 1000)) kilobytes.

#live("silkjudge", props: (example: "silk-board"), caption: brief([Change the position], [The
  example position, judged on the page by both judges. Click a space to change its owner, or
  set how many rounds a game would have left, and watch every player's chance move.]),
  drawing(box(width: 9cm, {
    split(med.chances, w: 9cm, label: [Medium])
    v(0.12cm)
    split(net.raw, w: 9cm, label: [network])
  })))

== Why not learn from scratch

The first networks had no evaluator underneath. They learned the whole judgement, starting from a
copy of Medium's. They reached about Medium's strength and stopped there. Two reasons fit. First,
the decision layer asks about dozens of positions that never occur in play, a bid at every price,
every mortgage, every trade. A network is never corrected on those, and choosing the option it
rates highest picks out its overestimates. Thrun and Schwartz described this bias of choosing by
an approximate value in 1993. Second, a network learning from scratch could not easily see what
Medium values most, groups one short of whole and the gain still to come from building.

The correction design answers both. Where the network has learned nothing, it is Medium, which is
sound. It only has to learn where Medium is wrong. Johannink and colleagues, and Silver and
colleagues, both in 2018, called this residual learning on top of a hand-made controller. The
first corrections beat Medium within a few rounds of training.

#takeaway[The network sees the position from each player's side and adds a learned correction to Medium's judgement, so it starts as Medium and only learns where Medium is wrong.]

= Learning by self-play <sec:train>

#question[Where do the network's weights come from?]

`tools/train.ts` trains the network in rounds, each a few hundred games long:

#cards(columns: 4,
  ([Play], [Worker threads play games on setups drawn from everything the setup screen
    offers. Most seats are Hard with the network being trained, with a little noise on its
    values so play does not repeat itself.]),
  ([Record], [At the end of every turn, and at a share of other decisions, the position is
    recorded from every player's view.]),
  ([Fit], [The weights move to bring the network's chances nearer the targets, by minibatch
    gradient descent.]),
  ([Check], [Every few rounds, Hard plays Medium on part of the arena's setups (@sec:arena), and
    candidates are measured head-to-head before one ships.]),
)

== Targets

At the end of a game the winner is known. A game stopped at the turn cap shares the win by a
softmax over net worth, since being a little behind at an arbitrary stopping point is not a clear
loss. Each recorded position then gets a target, worked backwards from the end, that blends what
the network said at the next recorded position with the target there.

#definition(title: [The λ-return of win chances])[
  Let $v_0, dots, v_T$ be the network's chance vectors at a game's recorded positions and $u$ the
  outcome, a vector with 1 for the winner. The targets are $G_T = u$ and
  $G_t = (1 - lambda) v_(t+1) + lambda G_(t+1)$, with $lambda = #ex.game.lambda$.
] <def:return>

#proposition(title: [Targets are chances])[
  Every target $G_t$ is a vector of chances. Its entries are between 0 and 1 and add up to 1.
]
#proof[
  By induction backwards from $T$. $G_T = u$ is a vector of chances, and so is each $v_(t+1)$.
  A weighted average of two vectors of chances with weights $1 - lambda$ and $lambda$ that add up
  to 1 is again one.
]

#let rs = ex.game.series
#let trade-turn = ex.example.turn
#figure(drawing(chart(
  range(4).map(p => (rs.enumerate().map(((t, r)) => (t, r.raw.at(p))), seats.at(p), if p == 0 { 1.2pt } else { 0.8pt })) +
  ((ex.game.targets.enumerate().map(((t, g)) => (t, g)), slate, 1.4pt),),
  x0: 0, x1: rs.len() - 1, y0: 0, y1: 1, w: 11cm, h: 4cm,
  yticks: ((0, "0%"), (0.5, "50%"), (1, "100%")),
  xticks: ((0, "turn 0"), (rs.len() - 1, "turn " + str(rs.len() - 1))),
  marks: ((trade-turn, palette.marigold, [trade]), (au.turn, luma(120), [auction])),
  dots: ((rs.len() - 1, 1, palette.marigold, 0.1cm),),
)), caption: brief([A game's chances and red's targets], [The example game, with every player's chance of
  winning after each turn, judged by the network, in their colours, and red's training targets
  for λ = #ex.game.lambda (dark). Red won (the dot). Its chance jumps at the trade (turn
  #trade-turn).])) <fig:td>

In @fig:td the targets run ahead of the network's values towards the result. A target $k$ turns
before the end gives the real result a weight of $lambda^k$, so with $lambda = #ex.game.lambda$
the result still counts #pct(calc.pow(ex.game.lambda, 10), d: 0) ten turns out and
#pct(calc.pow(ex.game.lambda, 30), d: 1) thirty out. Further back the targets follow the network's
own later values. This smooths away the luck of later dice while still tying every target to how
games really end.

== Fitting

#proposition(title: [The gradient of the loss])[
  For one position, let the loss be the cross-entropy $ell = - sum_i G_i log p_i$ plus the anchor
  $alpha sum_i c_i^2$, with $p$ the softmax of the strengths $z_i = m_i + c_i$. Then
  $partial ell \/ partial c_i = p_i - G_i + 2 alpha c_i$.
] <prop:gradient>
#proof[
  $log p_i = z_i - log sum_j e^(z_j)$, so $partial log p_i \/ partial z_k = [i = k] - p_k$. So
  the cross-entropy's derivative is $- G_k + p_k sum_i G_i$, which is $p_k - G_k$ because the
  targets add up to 1. Since $z_k = m_k + c_k$ with $m_k$ fixed, the same holds for $c_k$, and the
  anchor adds $2 alpha c_k$.
]

So each player's correction moves in proportion to how far its chance is from the target, and
the anchor pulls it back towards zero, towards Medium. The gradient reaches every weight of the
network through the chain rule, and Adam, an optimiser that scales each weight's step by a running
measure of its gradient's size, takes the steps. Every worker thread fits its own positions on
the same shared weights at once, without locks. With sparse inputs two threads rarely touch the
same weight at the same moment.

== What training needs

Training this network taught several lessons, each now part of how it is trained:

#cards(columns: 2,
  ([Opponents other than itself], [A network that plays only copies of itself can improve against
    them while getting worse against everyone else. Its checks against Medium rose and then fell.
    A share of seats is played by Medium, and a share by frozen earlier networks.]),
  ([A pool of proven networks], [Frozen networks taken automatically every few rounds filled the
    pool with the drifting network itself. The pool holds only networks that beat the one before
    them head-to-head.]),
  ([Honest measurements], [The best of many noisy checks overstates the network it picks, as the
    luckiest of many coin-flippers looks skilled. A candidate ships only after it beats the
    shipped network head-to-head on fresh seeds.]),
  ([Every table size], [Two-player games were a small share of the sampled setups, and a network
    that improved at larger tables got worse one-on-one. Giving two players more weight fixed
    it. A bigger network, with twice the hidden units, did not play better.]),
)

The shipped network is round #net.generation of training, after #num(net.games) games.

#takeaway[The network learned by self-play to move every player's chance towards a blend of its own later chances and the real winner, against a mix of opponents, with a pull back towards Medium.]

= Measuring strength <sec:arena>

#question[How can you tell which computer is stronger, when the dice decide so much?]

A single game says almost nothing. `tools/arena.ts` uses two arrangements that make every game
count for more. A _seed_ fixes the dice and both card decks' shuffles, so two games with the same
seed have the same luck. And each seed is played once per seat, with the computer under test in
that seat and the other computer in all the rest, so good dice and the advantage of a seat fall
on each player in turn.

#definition(title: [The arena's score])[
  For a seed, the computer under test wins some of the $n$ rotated games. Its score is that
  number of wins, the win rate divided by the even share $1 \/ n$. A score of 1 is level, and
  $n$ is winning every game.
]

#proposition(title: [Identical players score exactly 1])[
  If the computer under test and the other one are the same deterministic player, every seed
  scores exactly 1.
]
#proof[
  With identical players, the $n$ rotated games of a seed are the same game, so they have the same
  winning seat. That seat is the tested player's in exactly one rotation.
]

#let mt = ex.matches
#let match-name(m) = (hard: "Hard", medium: "Medium", easy: "Easy", random: "random").at(m)
The Hard computer against itself scored exactly #fixed(mt.at(0).score, d: 2) over #mt.at(0).games
games, as the proposition requires. This checks that the arena is fair.

#figure(drawing(hbars(mt.slice(1).map(m => ([#match-name(m.a) against #match-name(m.b)], m.score, if m.a == "hard" { terra } else { terra.lighten(40%) }, false)),
  top: 4, w: 10cm, label-w: 3.6cm, fmt: v => fixed(v, d: 2))), caption: brief([Matches between the levels], [Arena scores on
  classic four-player games, one seat against three. #mt.slice(1).map(m => [#match-name(m.a) against #match-name(m.b), #fixed(m.score, d: 2) ± #fixed(m.margin, d: 2) over #m.games games]).join("; "). The margins are 95% confidence intervals; 1 is level.])) <fig:matches>

Hard wins about #fixed(mt.at(1).score, d: 1) times its even share against three Medium computers.
Medium is far stronger than Easy. The "random" player is not as weak as its name. It buys almost
everything it can afford, bids up to a little over the price, and builds now and then. Easy is no
better than it. Neither builds well, so their games are long, #num(mt.at(4).turns) player turns on
average, against #num(mt.at(1).turns) when Hard plays Medium. Many reach the turn cap and are
decided by net worth.

The arena runs a whole suite of setups, from two to six players, with every bank, park and
bankruptcy rule and timed games, including two setups that training never draws. It stops a
setup early once its score is clearly above or below level.

#takeaway[Shared dice on rotated seats make a few hundred games enough to tell the levels apart.]

= Three ways to end <sec:endings>

#question[How does a computer play differently when the game is about to end?]

A game of Silk Board ends in one of three ways, chosen at setup:

#cards(columns: 3,
  ([Last standing], [Play goes on until every player but one is bankrupt. The survivor wins.]),
  ([Timed], [After a set number of minutes, the game ends at the end of the next turn, and the
    player with the highest net worth wins.]),
  ([Rounds], [After a set number of rounds, the player with the highest net worth wins. A round
    is over when every player still in has had a turn.]),
)

In the last two, net worth at the end decides everything, so rent that will come in after the
end is worth nothing. A computer must know how much of the game is left. Both read it as _rounds
left_, `roundsLeft` in `ai.ts`.

#definition(title: [Rounds left])[
  In a game of $R$ rounds with $n$ players still in, after $r$ complete rounds and with $j$ of the
  players still in having played in the current round, the rounds left are $R - r - j \/ n$. In a
  timed game they are the time left divided by $n$ times the pace of a turn, #(ex.game.msPerTurn / 1000)
  seconds in headless games. A last-standing game has infinitely many.
]

#proposition(title: [Rounds left count down evenly])[
  In a game of so many rounds, each turn lowers the rounds left by exactly $1 \/ n$ while nobody
  goes bankrupt, and they reach 0 when the last round ends.
]
#proof[
  Within a round, a turn adds one player to $j$. The turn that completes a round moves play from
  the last seat to the first. Then $r$ rises by 1 and $j$ returns to 0, which lowers $r + j \/ n$ by
  $1 - (n - 1) \/ n = 1 \/ n$ again. When the last round is over $r = R$ and $j = 0$.
]

Doubles do not count as extra turns. A player who rolls a double plays again within the same turn.

Rounds left enter both judges. Medium counts rent over at most #med.params.horizon rounds, or the
rounds left if fewer. The network sees whether the game ends on worth, a thermometer of the rounds
left (at most 20, 10, 5 and 2), and the rounds left divided by 40. Timed games and games of so
many rounds share these inputs, so to the network they are the same kind of ending.

#let en = net.ending
#figure(drawing(box(width: 11cm, {
  set text(7pt)
  for (row, src) in ((en, "network"), (en, "medium")) {
    block(spacing: 0.3em, text(7.5pt, weight: "bold", if src == "network" [The network] else [Medium's evaluator]))
    for e in row {
      block(spacing: 0.25em, split(e.at(src), w: 10.5cm, label: [#if e.left == 0.25 [a quarter] else [#e.left] left]))
    }
    v(0.2cm)
  }
})), caption: brief([Chances as the end nears], [The example position judged as part of a game of so
  many rounds, with each number of rounds left. Green has the highest net worth,
  #money(P.worth.at(2)), against #range(4).filter(p => p != 2).map(p => money(P.worth.at(p))).join(", ", last: " and ").])) <fig:ending>

@fig:ending shows what this does. With 40 rounds left the network judges the example position
almost as it does with no end in sight. As the end nears, green, the richest player, becomes the
favourite, at #pct(en.at(-1).network.at(2), d: 0) with a quarter of a round left. Medium's evaluator
moves much less, to #pct(en.at(-1).medium.at(2), d: 0). Its softmax temperature follows the money
in play (@def:softmax), so a lead of #money(P.worth.at(2) - P.worth.at(0)) in worth looks small to
it even when there is no time left to overturn it. The network learned the endgame from games that
ended this way.

#takeaway[A game that ends on worth makes future rent worthless near the end; both judges read the rounds left, and the network learned how sharply that favours the richest player.]

= The win predictor <sec:predictor>

#question[The game shows every player's chance of winning. How honest are those numbers?]

The game page shows each player's chance of winning on their chip, with the change since their
last turn, and a strip split by the players' colours. A trade offer shows what accepting it would
do to every player's chance, as @fig:trade does. At the end of the game, a chart replays the
chances over the whole game, as @fig:td does. All of these come from `winChances` in `outlook.ts`:
Hard's network, with one adjustment.

The chances assume that every player plays equally well from here. The network judges the
position, not the people. A beginner holding the best groups is given the chance a Hard computer
would have with them.

== Calibration

A forecaster is _calibrated_ if, among all the times it says 30%, the event happens 30% of the
time, and likewise for every other number. A _reliability diagram_ checks this. It sorts every
chance given into bins, 10% to 20%, 20% to 30% and so on, and plots each bin's mean chance said
against the share of those players who went on to win. A calibrated forecaster's points lie on
the diagonal.

`npm run silk-board:calibrate` measures this. It played #num(cal.games) games on setups drawn from
everything the setup screen offers, half with every seat Hard and half with each seat Easy, Medium
or Hard at random. At the end of every turn it recorded both judges' chances for every player
still in, #num(cal.positions) positions in all.

#let rb = cal.reliability
#scene(drawing(reliability(((rb.net.bins, terra), (rb.best.bins, good)))))[
  The raw network, #swatch(terra), lies a little off the diagonal in a consistent way. Players
  it gives 60% to 70% won #pct(rb.net.bins.at(7).won, d: 0) of the time, and players it gives under
  5% won less often than it says. Its favourites are better than it thinks. After the
  temperature adjustment below, #swatch(good), the points sit on the diagonal. Each dot's size
  shows how many chances fell in its bin.
]

#definition(title: [Scoring forecasts])[
  For a position with chances $p_1, dots, p_n$ and winner $w$:
  - the _Brier score_ is $sum_i (p_i - [i = w])^2$, from 0 for certainty about the right player to 2;
  - the _log loss_ is $- ln p_w$, 0 for certainty about the right player, and $ln n$ for even chances;
  - the _calibration error_ is the gap between chance said and share won in each bin of the
    reliability diagram, averaged with each bin weighted by how many chances it holds.
] <def:scores>

#proposition(title: [Honesty scores best])[
  If the true chances are $q_1, dots, q_n$, the expected Brier score of a forecast $p$ is
  $sum_i (p_i - q_i)^2 + sum_i q_i (1 - q_i)$, which is smallest at $p = q$.
] <prop:proper>
#proof[
  Write $y_i = [i = w]$, so $EE[y_i] = q_i$ and $EE[y_i^2] = q_i$. Then
  $EE[(p_i - y_i)^2] = p_i^2 - 2 p_i q_i + q_i$, which equals $(p_i - q_i)^2 + q_i - q_i^2$. Summing over $i$
  gives the formula. The second sum does not depend on $p$, and the first is zero only at $p = q$.
]

A score with this property is called _proper_: a forecaster cannot improve it by saying anything
other than what it believes. Log loss is proper too. Both reward two things at once, calibration
and _sharpness_, telling the eventual winner apart early.

#let cs = cal.scores
#figure(drawing(box(width: 11cm, {
  set text(7pt)
  grid(columns: (3cm, 2cm, 2cm, 2.4cm, 1.6cm), row-gutter: 0.25cm, align: (left, right, right, right, right),
    [], [*Brier score*], [*log loss*], [*favourite won*], [*error*],
    [the network], fixed(cs.net.brier), fixed(cs.net.logLoss), pct(cs.net.favourite), fixed(100 * rb.net.ece, d: 2),
    [the network at #cal.best.t], fixed(cal.sweep.find(x => x.t == cal.best.t).brier), fixed(cal.best.logLoss), pct(cs.net.favourite), fixed(100 * rb.best.ece, d: 2),
    [Medium's evaluator], fixed(cs.med.brier), fixed(cs.med.logLoss), pct(cs.med.favourite), fixed(100 * rb.med.ece, d: 2),
    [even chances], fixed(cs.even.brier), fixed(cs.even.logLoss), pct(cs.even.favourite), [],
  )
})), caption: brief([How good the chances are], [The judges' scores over #num(cal.positions) positions
  from #num(cal.games) games. Lower is better for the Brier score, the log loss and the calibration
  error (in percentage points); "favourite won" is how often the player given the highest chance
  won.])) <fig:scores>

The network is better than Medium's evaluator on every score but one. Its log loss is
#fixed(cs.net.logLoss) against #fixed(cs.med.logLoss), and its favourite wins
#pct(cs.net.favourite) of the time against #pct(cs.med.favourite). Even chances, the forecast that
knows nothing, have a log loss of #fixed(cs.even.logLoss). Yet the raw network is _less_ calibrated
than the evaluator, with #fixed(100 * rb.net.ece, d: 2) points of calibration error against
#fixed(100 * rb.med.ece, d: 2). The network tells winners apart better, but says it with too little
confidence. That can be fixed after the fact, and the evaluator's weaker sharpness cannot.

#let st = cal.breakdowns
#let stage(n) = st.find(b => b.name.starts-with(n))
How sure anyone can be depends on how far a game has gone. In the first quarter of a game the
network's favourite wins #pct(stage("early").network.favourite) of the time. In the middle half
#pct(stage("middle").network.favourite), and in the last quarter #pct(stage("late").network.favourite).

== Temperature scaling

#definition(title: [Temperature scaling])[
  Given chances $p_1, dots, p_n$ and a temperature $T > 0$, the scaled chances are
  $ p'_i = p_i^(1 \/ T) / (sum_j p_j^(1 \/ T)). $
  $T < 1$ makes them sharper, $T > 1$ flatter, and $T = 1$ leaves them unchanged.
] <def:temperature>

#proposition(title: [Scaling the chances is scaling the strengths])[
  If $p$ is the softmax of strengths $z$, then $p'$ is the softmax of $z \/ T$.
] <prop:temperature>
#proof[
  $p_i = e^(z_i) \/ Z$ for $Z = sum_j e^(z_j)$, so $p_i^(1\/T) = e^(z_i \/ T) \/ Z^(1\/T)$. The
  factor $Z^(1\/T)$ is the same for every player and cancels when the scaled chances are
  divided by their sum.
]

So temperature scaling changes how far apart the network's strengths are, not their order. The
favourite stays the favourite, and only the confidence changes. Guo and colleagues found in 2017
that this single number calibrates modern neural classifiers well. `outlook.ts` applies it after
the network, as `sharpen`, with $T = #net.temperature$. The calibration run chose $T$ by trying
every value from 0.50 to 4.00 in steps of 0.05 and keeping the one with the lowest log loss.

#let sw = cal.sweep
#scene(side: left, drawing(chart(
  ((sw.map(x => (x.t, 100 * x.ece)), terra, 1.2pt),),
  x0: 0.5, x1: 1.5, y0: 0, y1: 4, w: 6.2cm, h: 2.8cm,
  yticks: ((0, "0"), (2, "2"), (4, "4 points")),
  xticks: ((0.5, "0.5"), (1, "1"), (1.5, "1.5")),
  marks: ((cal.best.t, good, [T = #cal.best.t]),),
)))[
  The line is the calibration error at each temperature. It is lowest close to where the log
  loss is lowest, at $T = #cal.best.t$, which brings the error from #fixed(100 * rb.net.ece, d: 2)
  to #fixed(100 * rb.best.ece, d: 2) points. The log loss falls from #fixed(cs.net.logLoss, d: 4)
  to #fixed(cal.best.logLoss, d: 4).
]

The best temperature is not the same everywhere. It is #fixed(stage("early").best, d: 2) in the first quarter
of a game, #fixed(stage("middle").best, d: 2) in the middle and #fixed(stage("late").best, d: 2) in the last quarter, where
the network is right most often and most underconfident. One temperature for every position is
a compromise, weighted towards the middle of games, where most positions are. Games of so many
rounds were checked separately, #num(calr.games) of them with 10 to 80 rounds. Their best
temperature is #fixed(calr.best.t, d: 2), which brings the error from #fixed(100 * calr.reliability.net.ece, d: 2)
to #fixed(100 * calr.reliability.best.ece, d: 2) points, close enough to share the value.

Why is the raw network underconfident? One possible reason, not tested here, is how it was trained.
Its targets blend its own later chances with the result (@def:return), and in a game where luck
moves the lead, those blends are less extreme than the eventual outcomes. A judge trained towards
them may learn to hedge.

#live("reliability", caption: brief([Calibrating the chances], [The reliability diagram of the
  network's chances at each temperature, from the calibration run. Slide the temperature and
  watch the bins move to the diagonal and back, with the scores of @def:scores.]),
  drawing(reliability(((rb.net.bins, terra),))))

== The position, not the player

#let lv = cal.levels
#figure(drawing(box(width: 10cm, align(left, lv.map(l => block(spacing: 0.5em, {
  box(width: 1.6cm, text(7pt, weight: "bold", upper(l.level.first()) + l.level.slice(1)))
  box(width: 7.6cm * l.network, height: 0.28cm, fill: terra.lighten(30%))
  h(0.2em)
  text(6.5pt)[given #pct(l.network, d: 0)]
  linebreak()
  box(width: 1.6cm)
  box(width: 7.6cm * l.won, height: 0.28cm, fill: slate.lighten(20%))
  h(0.2em)
  text(6.5pt)[won #pct(l.won, d: 0)]
})).join()))), caption: brief([Levels at mixed tables], [At tables with Easy, Medium and Hard
  computers together, the mean chance the network gave players of each level, and how often they
  won.])) <fig:levels>

At mixed tables the network gave Easy computers #pct(lv.at(0).network, d: 0) on average, and they
won #pct(lv.at(0).won, d: 0) of the time. It gave Hard computers #pct(lv.at(2).network, d: 0), and
they won #pct(lv.at(2).won, d: 0). The network cannot tell who is playing. It sees the position,
and over the following turns the stronger player's positions improve. This is the right behaviour
for the page, where the chances are meant to describe the board and not to judge the people at
it.

#takeaway[The game's win chances are the network's, sharpened by one temperature fitted over thousands of games, so that a player given 70% wins about 70% of the time.]

= Easy, Medium and Hard <sec:levels>

#question[What exactly differs between the three levels?]

All three levels run the same decision layer (@alg:decide). They differ in the judge, the noise
on its values, and whether they offer trades.

#cards(columns: 3,
  ([Easy], [Judges with Medium's evaluator, adds random noise of up to
    #(ex.easy.noise * 100) points of win chance to every value it compares, and never offers a
    trade. It still answers offers.]),
  ([Medium], [Judges with the evaluator (@sec:eval), with no noise. It offers trades.]),
  ([Hard], [Judges with the network (@sec:net), shortlisting owner actions with the evaluator,
    and searches for offers with the network.]),
)

Easy's noise is the sum of two random numbers, so values near zero are more likely than values
near #ex.easy.noise. On the owner decision of @sec:decide, where the options are a few points
apart, Easy builds on #sp(ow.chosen.space) in only
#pct(ex.easy.picks.at(1 + ow.options.position(o => o.action == ow.chosen)) / ex.easy.samples, d: 0)
of #num(ex.easy.samples) tries, and ends its turn without building in
#pct(ex.easy.picks.at(0) / ex.easy.samples, d: 0). It never mortgages the South group there, because those
options are worse by far more than the noise.

#takeaway[The levels share one way of deciding; Easy blurs the judge, Medium uses the formula, and Hard uses the network that learned to correct it.]
