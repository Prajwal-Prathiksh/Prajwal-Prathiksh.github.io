// Pocket Arcade's companions: the epiphany package set in the arcade's type and colours, with the
// address of each companion's web version and PDF. Every companion starts with
//
//   #import "../arcade.typ": *
//   #show: arcade.with(slug: "four-in-a-row", title: [...], subtitle: [...], abstract: [...])
//
// and uses the package's primitives (re-exported here). The site builds each companion twice
// (src/engines/integration.mjs): as HTML for its page and as the PDF offered for download.

#import "@preview/epiphany:0.1.0": *

// The site the companions are published on; a companion's page is `{site}/engines/{slug}/`.
#let site = "https://prajwal-prathiksh.github.io"

// The arcade's palette, from its icon: terracotta, marigold and emerald on cream and slate.
#let palette = (
  terra: rgb("#b8492f"),
  marigold: rgb("#f0a422"),
  emerald: rgb("#1e7b4f"),
  slate: rgb("#1e2633"),
  cream: rgb("#faf5ec"),
)

// A companion in the arcade's style: Typst's own type (Libertinus Serif for text, New Computer
// Modern for mathematics, DejaVu Sans Mono for code), coloured from the palette. `slug` is the game's, as in its
// address. On the web the site hosts the document (`standalone: false`): its page brings
// epiphany's stylesheet and live-figure runtime, and restyles both in the site's colours.
#let arcade(slug: none, ..args, body) = report(
  authors: ((name: [Prajwal Prathiksh], affiliation: [Pocket Arcade]),),
  theme: (
    accent: palette.terra,
    definition: palette.slate,
    result: palette.emerald,
    invariant: rgb("#b97806"),
    focus: rgb("#fbeccc"),
    focus-rule: palette.marigold,
  ),
  url: if slug != none { site + "/engines/" + slug + "/" },
  web: (standalone: false, pdf: if slug != none { "/engines/" + slug + "/" + slug + ".pdf" }),
  ..args,
  body,
)
