import assert from 'node:assert/strict'
import test from 'node:test'
import { formattedTextEffects } from '../src/shared/formatted-text-effects.ts'
import { formattedTextRuns } from '../src/shared/formatted-text-runs.ts'
import {
  boundaryInlineParser,
  boundaryParser,
} from '../src/shared/markdown-boundary-syntax.ts'
import { renderedRange } from '../src/shared/rendered-range.ts'
import { RenderedTextIndex } from '../src/shared/rendered-text.ts'
import { SourceSnapshot, SourceStore } from '../src/shared/source-buffer.ts'
import { normalizedSource } from '../src/shared/source-projection.ts'
import { renderedConfig } from './rendered-config.mjs'

const finish = (work) => {
  for (;;) {
    const next = work.next()
    if (next.done) return next.value
  }
}
const render = (index, from = 0, to = index.length) =>
  [...index.range(from, to)].map((chunk) => chunk.text).join('')

test('list projection derives line bounds without per-item source tree seeks', (t) => {
  const text = '- item\n'.repeat(20000)
  const store = new SourceStore(text, { tabId: 'reader-work', revision: 0 })
  const original = SourceSnapshot.prototype.lineAt
  let seeks = 0
  SourceSnapshot.prototype.lineAt = function (position) {
    seeks++
    return original.call(this, position)
  }
  const index = new RenderedTextIndex(store.snapshot(), 0, renderedConfig)
  let retainedDuringBuild = 0
  try {
    for (const _ of index.build())
      retainedDuringBuild = Math.max(
        retainedDuringBuild,
        index.counters().retainedWindows,
      )
  } finally {
    SourceSnapshot.prototype.lineAt = original
  }
  t.diagnostic(
    JSON.stringify({ length: text.length, seeks, counters: index.counters() }),
  )
  assert.ok(seeks <= Math.ceil(text.length / 4096) * 10, String(seeks))
  // A forward scan of plain list items has a budget of two operations per source unit.
  const { operations } = index.counters()
  assert.ok(
    operations <= text.length * 2,
    `${operations} operations for ${text.length} units`,
  )
  assert.ok(
    index.counters().maximumWindowNodes <= 49152,
    JSON.stringify(index.counters()),
  )
  assert.equal(
    retainedDuringBuild,
    0,
    'a build must release each syntax window after projecting it',
  )
  for (const from of [0, 70000, 139993])
    assert.equal(render(index, from, from + 6), 'item')
  assert.equal(store.counters().materializations, 0)
})

test('formatted search parses a line spanning three windows only once', () => {
  const prefix = 'a'.repeat(32765)
  const text = prefix + 'x**y**z' + 'b'.repeat(32768) + '*end*'
  const source = new SourceStore(text, { tabId: 'long-line', revision: 0 })
  const index = new RenderedTextIndex(source.snapshot(), 0, renderedConfig)
  finish(index.build())
  assert.equal(render(index, prefix.length, prefix.length + 8), 'xyzb')
  assert.equal(render(index, text.length - 5), 'end')
  assert.equal(index.counters().parses, 2, 'one boundary and one inline parse')
  assert.equal(index.counters().retainedWindows, 0)
})

test('rendered search sees emphasis closed beyond the first parse window', () => {
  const prefix = 'abc\n'.repeat(7500) + 'x'.repeat(35000)
  const text = prefix + ' **start' + 'z'.repeat(1000) + '\nend**\ntail'
  const source = new SourceStore(text, { tabId: 'later-close', revision: 0 })
  const index = new RenderedTextIndex(source.snapshot(), 0, renderedConfig)
  finish(index.build())
  assert.equal(render(index, prefix.length, prefix.length + 8), ' start')
  assert.equal(render(index, text.length - 11), ' end tail')
})

test('page-derived line bounds agree with source line metadata at normalized seams and eof', () => {
  const body =
    '- alpha **bold**\n- beta\n\n> quote\n> continued\n\n\x60\x60\x60js\ncode\n\nlast code\n\x60\x60\x60\n\nlast'
  const fixtures = [
    '',
    '\n',
    '\n\n',
    'plain',
    'plain\n',
    'x'.repeat(10000) + '\n\n' + body,
    ...[4093, 4094, 4095, 4096, 4097].map(
      (offset) => 'x'.repeat(offset - 2) + '\n\n' + body,
    ),
    ...[4094, 4095, 4096].map((offset) =>
      ('x'.repeat(offset - 2) + '\n\n' + body + '\n').replaceAll('\n', '\r\n'),
    ),
    ('\n' + body + '\n\n').replaceAll('\n', '\r'),
  ]
  for (const text of fixtures) {
    const store = new SourceStore(text, { tabId: 'reader-seams', revision: 0 })
    const snapshot = store.snapshot(),
      normalized = normalizedSource(text)
    const input = {
      length: normalized.length,
      read: (from, to) => normalized.slice(from, to),
      lineAt(at) {
        const line = snapshot.lineAt(snapshot.editorToRaw(at))
        return {
          from: snapshot.rawToEditor(line.from),
          to: snapshot.rawToEditor(line.to),
        }
      },
    }
    const range = { from: 0, to: normalized.length }
    const effects = formattedTextEffects(
      boundaryParser(renderedConfig).parse(normalized),
      0,
      input,
      range,
      renderedConfig,
      boundaryInlineParser(renderedConfig),
      new Set(),
      false,
    )
    const expected = [
      ...renderedRange(
        formattedTextRuns(effects, input, { window: range, selection: range }),
        0,
        normalized.length,
        input,
      ),
    ]
      .map((chunk) => chunk.text)
      .join('')
    const index = new RenderedTextIndex(snapshot, 0, renderedConfig)
    finish(index.build())
    assert.equal(
      render(index),
      expected,
      JSON.stringify({ length: text.length, tail: text.slice(-40) }),
    )
  }
})
