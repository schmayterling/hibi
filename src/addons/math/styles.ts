import source from 'katex/dist/katex.min.css?raw'

const fonts = import.meta.glob<string>(
  '../../../node_modules/katex/dist/fonts/*.woff2',
  { query: '?inline', import: 'default', eager: true },
)
const byName = new Map(
  Object.entries(fonts).map(([path, data]) => [path.split('/').at(-1), data]),
)
export const mathStyles =
  source.replace(/src:[^;}]+/g, (declaration) => {
    const name = /url\(fonts\/([^()]+\.woff2)\)/.exec(declaration)?.[1]
    const data = name && byName.get(name)
    return data ? `src:url(${data}) format("woff2")` : declaration
  }) +
  // Equations are not scroll anchors: text around them stays put while they render.
  // A display formula scrolls sideways; glyphs reach past its box, so part of
  // its margin is padding inside the clip (the tops of `\frac` numerators).
  // Accent marks and the overlays of laps (`\not`, `\neq`) paint after the glyph
  // under them, so their own opaque selection background would hide it
  // (`\bar x` selected read as `¯`).
  `
.hibi-lp-math{cursor:pointer;overflow-anchor:none}
.hibi-lp-math[data-type="inline-math"]{display:inline-block;max-inline-size:100%}
.hibi-lp-math[data-type="block-math"]{overflow-x:auto;padding:8px 0}
.katex-display{overflow-x:auto;overflow-y:hidden;margin:.75em 0;padding:.25em 0}
.katex{color:inherit}
.katex :is(.accent-body,.katex-inner) ::selection{background:transparent}
/* A wide formula must not set the minimum width of CodeMirror's flex item. */
.hibi-formatted .cm-lineWrapping:has(.hibi-lp-math){min-inline-size:0}
@media screen {
  /* Keep the text baseline and KaTeX's break points. Scroll only unbreakable runs. */
  :not(.katex-display, .outline-math) > .katex > .katex-html {
    display:inline-flex;
    align-items:baseline;
    flex-wrap:wrap;
    max-inline-size:calc(100% - .25em);
    box-sizing:content-box;
    overflow:auto hidden;
    padding:.25em;
    margin:-.25em;
  }
  /* Bare previews need room for the end padding. The editor widget already
     shrink-wraps the equation, so subtracting it there would scroll short math. */
  .hibi-lp-math > .katex > .katex-html{max-inline-size:100%}
  .katex .katex-html > .katex-newline{flex-basis:100%}
}`
