import assert from 'node:assert/strict'
import test from 'node:test'
import { Lexer, Marked, Tokenizer } from 'marked'
import { micromark } from 'micromark'
import { blockStartLines } from '../src/addons/_shared/block-start.ts'
import { alertMarkdown, alertToken } from '../src/addons/markdown/alerts.ts'
import { mathTokens } from '../src/addons/math/syntax.ts'
import { textExtrasMarkdown } from '../src/addons/text-extras/syntax.ts'
import { typstTokens } from '../src/addons/typst/syntax.ts'
import { countText } from '../src/addons/word-count/count.ts'
import { richText } from '../src/addons/word-count/formatted-text.ts'
import {
  blockMarkdown,
  blockScanCounters,
} from '../src/shared/marked-blocks.ts'
import { markedGithubFootnote } from '../src/shared/marked-footnotes.ts'
import { defaultNoteSyntax } from '../src/shared/note-syntax.ts'

const parser = () => {
  const parser = new Marked(
    blockMarkdown,
    mathTokens,
    textExtrasMarkdown,
    alertMarkdown,
    markedGithubFootnote(),
    typstTokens,
  )
  parser.use({
    extensions: [
      { name: 'blockMath', renderer: (token) => `<m>${token.latex}</m>` },
    ],
  })
  return parser
}

const syntax = {
  ...defaultNoteSyntax,
  gfm: true,
  math: true,
  textExtras: true,
  alerts: true,
  typst: true,
  mermaid: true,
  disabledFeatures: [],
}

const giant = '> a\n> $$\n> x\n> $$\n> -# s\n'
const lazy = '> # h\n> p\nlazy\n'
const paragraph = '> p\nlazy\n'
const code = '> p\n    lazy\n'
const list = '> - a\nlazy\n'
// Quotes that end before the native quote rule's extent does: a lazy line
// after a heading or fenced code, and a nested quote that ends first.
const heading = '> # h\nlazy\n'
const fence = '> ```\n> c\n> ```\nlazy\n'
const nested = '> > b\nc\n>\n> d\n'
// The same under tab columns: each nested quote's extensions read the quote's
// extent widened at its tabs, here with tabs after and away from the marker.
const tabbed = '> > # h\t\n> lazy\n'
const widened = '> >\t# h\n> lazy\n'
// Native quote bodies splice child text; compare grammar independently.
const quoteGrammar = (tokens) =>
  JSON.parse(
    JSON.stringify(tokens, function (key, value) {
      return key === 'text' && this.type === 'blockquote' ? undefined : value
    }),
  )

test('quotes that stop early leave the rest of the extent unscanned', () => {
  // Every quote line check, in any scan, uses Marked's shared quote start rule.
  const start = new Lexer().tokenizer.rules.other.blockquoteStart
  let checks = 0
  start.test = function (text) {
    checks++
    return RegExp.prototype.test.call(this, text)
  }
  const shape = (tokens) =>
    tokens
      .filter((token) => token.type !== 'space')
      .map((token) => [
        token.type,
        token.type === 'blockquote'
          ? ''
          : token.type === 'heading'
            ? token.text
            : token.raw,
        shape(token.tokens ?? []),
      ])
  try {
    for (const unit of [heading, fence, nested, tabbed, widened]) {
      const source = unit.repeat(2000)
      checks = 0
      const tokens = parser().lexer(source)
      const counted = checks
      assert.deepEqual(shape(tokens), shape(new Marked().lexer(source)), unit)
      assert.equal(tokens.map((token) => token.raw).join(''), source)
      // Scanning the whole extent again at every quote call checks the lines
      // of every unit after it: millions of lines here.
      assert.ok(counted < 2000 * 100, `${JSON.stringify(unit)}: ${counted}`)
    }
  } finally {
    delete start.test
  }
})

test('alerts read their quote only as far as it goes', () => {
  // Marked's quote rule scans the rest of a lazy extent before it reads the
  // first line: for every alert, millions of units here.
  const rules = new Set([
    Lexer.rules.block.normal.blockquote.source,
    Lexer.rules.block.gfm.blockquote.source,
  ])
  const exec = RegExp.prototype.exec
  let units = 0
  RegExp.prototype.exec = function (text) {
    if (rules.has(this.source)) units += text.length
    return exec.call(this, text)
  }
  try {
    for (const unit of [
      '> [!NOTE]\n> # h\nlazy\n',
      '> [!tip]-\n> ```\n> c\n> ```\nlazy\n',
      '> > [!NOTE]\n> > # h\n> lazy\n',
      '>\t> [!NOTE]\n>\t> # h\n> lazy\n',
    ]) {
      const source = unit.repeat(2000)
      units = 0
      blockScanCounters.quoteLines = 0
      const html = parser().parse(source)
      assert.equal(html.match(/class="github-alert"/g)?.length, 2000, unit)
      assert.ok(units < source.length, `${JSON.stringify(unit)}: ${units}`)
      assert.ok(
        blockScanCounters.quoteLines < 2000 * 20,
        `${JSON.stringify(unit)}: ${blockScanCounters.quoteLines}`,
      )
    }
  } finally {
    RegExp.prototype.exec = exec
  }
})

test('an alert reads its quote without building rules per call', () => {
  // A short alert reads with Marked's own quote rule; a long one shares one
  // rules object, so the fence and definition rules come from its cache.
  for (const alert of [
    '> [!WARNING]\n> careful with this one\n> and the next line\n',
    `> [!WARNING]\n${'> a line\n'.repeat(40)}`,
  ]) {
    alertToken(alert)
    const Native = globalThis.RegExp
    let built = 0
    globalThis.RegExp = new Proxy(Native, {
      construct(target, args, newTarget) {
        built++
        return Reflect.construct(target, args, newTarget)
      },
    })
    try {
      for (let index = 0; index < 50; index++) alertToken(alert)
    } finally {
      globalThis.RegExp = Native
    }
    assert.equal(built, 0, alert.slice(0, 40))
  }
})

test('a new lexer reuses the tabbed definition rule', () => {
  // The semantic reader makes a lexer per region, each with its own rules.
  const markdown = new Marked(blockMarkdown)
  markdown.lexer('[a]: /u\n')
  const Native = globalThis.RegExp
  let built = 0
  globalThis.RegExp = new Proxy(Native, {
    construct(target, args, newTarget) {
      if (String(args[0]).includes(String.raw`\]:[ \t]*`)) built++
      return Reflect.construct(target, args, newTarget)
    },
  })
  try {
    for (let index = 0; index < 20; index++) markdown.lexer('[a]: /u\n\ntext\n')
  } finally {
    globalThis.RegExp = Native
  }
  assert.equal(built, 0)
})

test('empty quote markers retain native lazy-line boundaries', () => {
  for (const first of ['>', '> ', '>  ', ' >', '  > ', '> p']) {
    for (const next of [
      'plain',
      '\nplain',
      '# heading',
      '> next',
      '- item',
      '===',
    ]) {
      const source = `${first}\n${next}\n`
      assert.equal(
        new Marked(blockMarkdown).parse(source),
        new Marked().parse(source),
        source,
      )
    }
  }
})

test('a nested re-read keeps the last quote lines where Marked puts them', () => {
  // Marked re-reads a nested quote from the rest of the quote's lines, which
  // end without a newline, and counts the lines it leaves from the text after
  // it: one last quote line that strips to nothing stays in the outer quote.
  for (const sample of [
    '> > o\ny\n>',
    '> > a\n> > > b\n> c\n> >',
    '>>o\ny\n>\nz',
    '> > o\ny\n> \n\nafter',
    '>>a\n>>>]\n>$\n>>  \n>```',
    // A last line past a nested leaf leaves the raw without its own newline.
    '>  >  ### w1w\n>  ',
  ])
    for (const eol of ['\n', '\r\n']) {
      const source = sample.replaceAll('\n', eol)
      const tokens = new Marked(blockMarkdown).lexer(source)
      assert.equal(
        tokens[0].text,
        tokens[0].raw.replace(/\n$/, '').replace(/^ {0,3}>[ \t]?/gm, ''),
        source,
      )
      assert.deepEqual(
        quoteGrammar(tokens),
        quoteGrammar(new Marked().lexer(source)),
        source,
      )
    }
})

test('nested re-reads keep their words and physical source boundaries', () => {
  // Native list re-reads manufacture raw blank lines, which can also move
  // empty quote tokens. Check physical source and visible word identities
  // independently of those corrupt raw lengths.
  for (const sample of [
    '> > o\ny\n>',
    '> > a\n> > > b\n> c\n> >',
    '>>o\ny\n>\nz',
    '> > o\ny\n> \n\nafter',
    '>>a\n>>>]\n>$\n>>  \n>```',
    '>>e\n>>>*\n>$\n>>\n>>',
    '>>>1.\ny\n>>\n>>',
    '>>>-\ny\n>>\n>>\nx\n',
    '>>>-\ny\n>>\n>>\nx\n\t',
    '>>>-\ny\n>>\n>>\nx\ty',
    '>>>-\ny\n>>\n>>\n\tx',
  ])
    for (const eol of ['\n', '\r\n']) {
      const source = sample.replaceAll('\n', eol)
      const markdown = new Marked(blockMarkdown)
      assert.equal(
        markdown
          .lexer(source)
          .map((token) => token.raw)
          .join(''),
        source.replaceAll('\r\n', '\n'),
        source,
      )
      assert.deepEqual(
        markdown
          .parse(source)
          .replace(/<[^>]*>/g, ' ')
          .match(/[a-z]+|\$/g),
        sample.match(/[a-z]+|\$/g),
        source,
      )
    }
})

test('empty quote bodies keep source newlines and native lazy boundaries', () => {
  // An empty first body still owns its newline before a lazy continuation.
  for (const sample of [
    '>p\n> >\t\ny',
    '> >\t\ny',
    '> > a\n> >\t\ny\n> >\t\nz',
  ])
    for (const eol of ['\n', '\r\n']) {
      const source = sample.replaceAll('\n', eol)
      const tokens = new Marked(blockMarkdown).lexer(source)
      assert.equal(
        tokens[0].text,
        tokens[0].raw.replace(/\n$/, '').replace(/^ {0,3}>[ \t]?/gm, ''),
        source,
      )
      // Native tab expansion invents whitespace in empty nested quotes.
      assert.equal(
        tokens.map((token) => token.raw).join(''),
        source.replaceAll('\r\n', '\n'),
      )
      assert.equal(
        new Marked(blockMarkdown).parse(source).trimEnd(),
        micromark(source).replaceAll('\r\n', '\n').trimEnd(),
        source,
      )
    }
})

test('quote matching avoids the native recursive regex on whole notes', () => {
  const source = giant.repeat(2000)
  const exec = RegExp.prototype.exec
  const pattern = Lexer.rules.block.normal.blockquote.source
  let largest = 0
  RegExp.prototype.exec = function (text) {
    if (this.source === pattern) largest = Math.max(largest, text.length)
    return exec.call(this, text)
  }
  try {
    parser().lexer(source)
  } finally {
    RegExp.prototype.exec = exec
  }
  assert.ok(largest < 256, String(largest))
})

test('one giant quote scans setext candidates once per parse frame', () => {
  const source = giant.repeat(2000)
  blockScanCounters.units = 0
  const [quote] = parser().lexer(source)
  assert.equal(quote.type, 'blockquote')
  assert.equal(
    quote.tokens.filter((token) => token.type === 'subtext').length,
    2000,
  )
  assert.ok(
    blockScanCounters.units < source.length * 4,
    String(blockScanCounters.units),
  )
})

test('rejected setext prefixes do not rescan earlier separators', () => {
  const source = '> a\u2028b\n> -# s\n'.repeat(2000) + '> ===\n'
  blockScanCounters.units = 0
  parser().lexer(source)
  assert.ok(
    blockScanCounters.units < source.length * 4,
    String(blockScanCounters.units),
  )
})

test('lazy quote chains do not copy each remaining line array', () => {
  const source = lazy.repeat(2000)
  const slice = Array.prototype.slice
  blockScanCounters.quoteLines = 0
  let visits = 0
  Array.prototype.slice = function (from = 0, to = this.length) {
    if (['> # h', '> p', 'lazy'].includes(this[0]))
      visits += Math.max(0, Math.min(to, this.length) - from)
    return slice.call(this, from, to)
  }
  let tokens
  try {
    tokens = parser().lexer(source)
  } finally {
    Array.prototype.slice = slice
  }
  assert.equal(
    tokens[0].tokens.filter((token) => token.type === 'heading').length,
    2000,
  )
  assert.ok(visits < 2000 * 4, String(visits))
  assert.ok(blockScanCounters.quoteLines < 2000 * 5)
})

test('one lazy paragraph does not repeatedly inspect its growing raw text', () => {
  const source = '> p\nlazy\n'.repeat(2000)
  const endsWith = String.prototype.endsWith
  let units = 0
  String.prototype.endsWith = function (suffix, ...args) {
    if (suffix === '\n') units += this.length
    return endsWith.call(this, suffix, ...args)
  }
  try {
    const [quote] = parser().lexer(source)
    assert.equal(quote.tokens.length, 1)
    assert.equal(quote.tokens[0].text, 'p\nlazy\n'.repeat(2000).trimEnd())
  } finally {
    String.prototype.endsWith = endsWith
  }
  assert.ok(units < source.length * 10, String(units))
})

test('block extensions observe original tokens during lazy merges', () => {
  const source = '> p\n    lazy\n> next\n[ref]: /x\n> more\ntext\n'
  const run = (blocks) => {
    const seen = []
    const inspect = {
      extensions: [
        {
          name: 'inspect',
          level: 'block',
          tokenizer(source, tokens) {
            const last = tokens.at(-1)
            seen.push([source, last?.type, last?.raw, last?.text])
          },
        },
      ],
    }
    const parser = new Marked(...(blocks ? [blockMarkdown] : []), inspect)
    const html = parser.parse(source)
    return { html, seen }
  }
  assert.deepEqual(run(true), run(false))
})

test('custom paragraph raw spelling keeps native merge behavior', () => {
  const source = '> @p\nlazy\n> next\nlazy'
  const read = (blocks) => {
    const extension = {
      extensions: [
        {
          name: 'rewrittenParagraph',
          level: 'block',
          tokenizer(source) {
            if (!source.startsWith('@p')) return
            return {
              type: 'paragraph',
              raw: '@\n',
              text: 'p',
              tokens: this.lexer.inline('p'),
            }
          },
        },
      ],
    }
    const parser = new Marked(...(blocks ? [blockMarkdown] : []), extension)
    return JSON.parse(JSON.stringify(parser.lexer(source)))
  }
  assert.deepEqual(read(true), read(false))
})

test('lazy quoted lists do not copy the document tail or accumulated prefix', () => {
  const source = '> - a\nlazy\n'.repeat(2000)
  const slice = Array.prototype.slice
  const join = Array.prototype.join
  let work = 0
  const count = (lines) => {
    if (
      typeof lines[0] === 'string' &&
      (lines[0].includes('- a') || lines[0] === 'lazy' || lines[1] === '> - a')
    )
      work += lines.length
  }
  Array.prototype.slice = function (...args) {
    count(this)
    return slice.apply(this, args)
  }
  Array.prototype.join = function (...args) {
    count(this)
    return join.apply(this, args)
  }
  let tokens
  try {
    tokens = parser().lexer(source)
  } finally {
    Array.prototype.slice = slice
    Array.prototype.join = join
  }
  assert.equal(
    tokens[0].tokens.filter((token) => token.type === 'list').length,
    2000,
  )
  assert.ok(work < 2000 * 100, String(work))
})

test('code and definition continuations bound paragraph merge work', () => {
  for (const unit of ['> p\n    lazy\n', '> p\n[ref]: /x\n']) {
    const source = unit.repeat(2000)
    const endsWith = String.prototype.endsWith
    let units = 0
    String.prototype.endsWith = function (suffix, ...args) {
      if (suffix === '\n') units += this.length
      return endsWith.call(this, suffix, ...args)
    }
    let tokens
    try {
      tokens = parser().lexer(source)
    } finally {
      String.prototype.endsWith = endsWith
    }
    assert.equal(tokens[0].tokens.length, 1)
    assert.ok(units < source.length * 10, `${JSON.stringify(unit)}: ${units}`)
  }
})

test('lazy list continuations stop at an unindented quote without a trial parse', (t) => {
  const lists = t.mock.method(Tokenizer.prototype, 'list')
  const rows = 64
  const source = '> 1. item\nlazy\n'.repeat(rows)
  const html = new Marked(blockMarkdown).parse(source)
  assert.equal(html.match(/<li>item\nlazy<\/li>/g)?.length, rows)
  const reads = lists.mock.calls.filter(({ arguments: [text] }) =>
    text.startsWith('1. item'),
  )
  // Marked reads the quoted list once alone and once with the lazy lines.
  assert.equal(reads.length, rows * 2)
})

test('nested quotes reuse the registered block boundaries across re-reads', (t) => {
  const markdown = new Marked(blockMarkdown, mathTokens)
  const starts = markdown.defaults.extensions.startBlock
  const lookup = t.mock.method(blockStartLines, 'get')
  const source = '> > one\nlazy\n>\n> two\n'.repeat(64)
  const html = markdown.parse(source)
  assert.equal(html.match(/<blockquote>/g)?.length, 65)
  // Each extension also prepares its own paragraph interruption rule.
  assert.ok(lookup.mock.callCount() <= starts.length * (starts.length + 1))
})

const alert = '> [!NOTE]\n> # h\nlazy\n'
for (const [shape, unit] of Object.entries({
  giant,
  lazy,
  paragraph,
  code,
  list,
  heading,
  fence,
  nested,
  alert,
})) {
  const source = unit.repeat(Math.ceil((1024 * 1024) / unit.length))
  for (const operation of ['export', 'count']) {
    test(`one MiB ${shape} quote ${operation} grows in step with its source`, () => {
      const read = (source) => {
        const start = process.cpuUsage()
        const result =
          operation === 'export'
            ? parser().parse(source, { async: false })
            : countText(richText(source, syntax))
        const { user, system } = process.cpuUsage(start)
        return { result, elapsed: (user + system) / 1000 }
      }
      // An eighth of the note on the same machine is the yardstick, once warm:
      // a slow machine is slow at both, and eight times the source takes 8
      // times as long when the work is linear and 64 when it is quadratic.
      const eighth = unit.repeat(Math.ceil((128 * 1024) / unit.length))
      read(eighth)
      const yardstick = read(eighth).elapsed
      const { result, elapsed } = read(source)
      const units = source.length / unit.length
      if (operation === 'export') {
        const pattern =
          shape === 'giant'
            ? /<m>/g
            : shape === 'lazy' || shape === 'heading' || shape === 'alert'
              ? /<h1>/g
              : shape === 'list'
                ? /<ul>/g
                : shape === 'fence'
                  ? /<pre>/g
                  : shape === 'nested'
                    ? /<blockquote>/g
                    : /<p>/g
        assert.equal(
          (result.match(pattern) ?? []).length,
          shape === 'paragraph' || shape === 'code'
            ? 1
            : shape === 'nested'
              ? // CommonMark §5.1: restated markers retain one outer quote.
                units + 1
              : units,
        )
      } else
        assert.equal(
          result.words,
          units * (shape === 'lazy' || shape === 'nested' ? 3 : 2),
        )
      assert.ok(
        elapsed < 32 * yardstick,
        `${operation}: ${elapsed.toFixed(0)} ms, an eighth ${yardstick.toFixed(0)} ms`,
      )
    })
  }
}
