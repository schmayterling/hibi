import assert from 'node:assert/strict'
import test from 'node:test'
import { Marked } from 'marked'
import { obsidianMarkdown } from '../src/addons/markdown/obsidian-markdown.ts'
import { mathTokens } from '../src/addons/math/syntax.ts'
import { textExtrasMarkdown } from '../src/addons/text-extras/syntax.ts'
import { richText } from '../src/addons/word-count/formatted-text.ts'
import { blockMarkdown } from '../src/shared/marked-blocks.ts'
import { markedGithubFootnote } from '../src/shared/marked-footnotes.ts'
import { defaultNoteSyntax, noteLexer } from '../src/shared/note-syntax.ts'
import { readOneMiB } from './one-mib.mjs'

const syntax = { ...defaultNoteSyntax, math: true, textExtras: true }
const markers = new Set(['==', '![[', '[[', '$', '~', '[^'])
const exporter = () =>
  new Marked(
    blockMarkdown,
    obsidianMarkdown,
    mathTokens,
    textExtrasMarkdown,
    markedGithubFootnote(),
  )
function read(source, operation) {
  if (operation === 'count') return richText(source, syntax)
  return exporter().parse(source)
}
const cases = [
  ['lone dollars', 'a $ b '],
  ['currency', 'a $5 and $6 '],
  ['missing wiki closer', '![[a '],
  ['missing highlight closer', '==a '],
]
for (const [name, unit] of cases)
  for (const operation of ['count', 'export']) {
    test(`${name} ${operation} inspects linear inline source units`, (t) => {
      for (const n of [32, 64, 128]) {
        const source = unit.repeat(n)
        const indexOf = String.prototype.indexOf,
          exec = RegExp.prototype.exec,
          charCodeAt = String.prototype.charCodeAt
        let units = 0
        const probes = [
          t.mock.method(
            String.prototype,
            'indexOf',
            function (marker, from = 0) {
              const at = indexOf.call(this, marker, from)
              if (markers.has(marker))
                units += (at < 0 ? this.length : at + marker.length) - from
              return at
            },
          ),
          t.mock.method(String.prototype, 'charCodeAt', function (at) {
            units++
            return charCodeAt.call(this, at)
          }),
          t.mock.method(RegExp.prototype, 'exec', function (text) {
            // These unbounded Obsidian regexes preceded the shared forward readers.
            if (
              this.source === '^(!?)\\[\\[([^\\]\\r\\n]+)\\]\\]' ||
              this.source === '^==(\\S(?:[^\\r\\n]*?\\S)?)=='
            )
              units += text.length
            return exec.call(this, text)
          }),
        ]
        let result
        try {
          result = read(source, operation)
        } finally {
          for (const probe of probes) probe.mock.restore()
        }
        assert.equal(
          result,
          operation === 'count' ? '\n' + source : `<p>${source}</p>\n`,
        )
        assert.ok(
          units <= source.length * 40,
          `${units} inspected / ${source.length} source units`,
        )
      }
    })
    test(`one MiB ${name} ${operation} grows in step with its source`, (t) => {
      const { source, result } = readOneMiB(
        t,
        (source) => read(source, operation),
        (size) => unit.repeat(Math.ceil(size / unit.length)),
      )
      assert.equal(
        result,
        operation === 'count' ? '\n' + source : `<p>${source}</p>\n`,
      )
    })
  }

test('Obsidian candidates survive consumed, absent, nested and consecutive runs', () => {
  for (const source of [
    'first **==mark== ![[file|label]]** tail ==last== [[next]]',
    'none\n\n==mark== ![[file]]',
    '[==mark==](url) ==last== ![[file]]',
  ]) {
    assert.match(read(source, 'export'), /<mark>/)
    assert.match(read(source, 'count'), /mark/)
    assert.ok(noteLexer(source).tokens.length > 0)
  }
})
