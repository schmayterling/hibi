import assert from 'node:assert/strict'
import test from 'node:test'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  uncovered,
  unindexedFrom,
} from '../src/renderer/src/chunked-markdown.ts'
import {
  formattedSyntax,
  restoredOpening,
} from '../src/renderer/src/formatted-syntax.ts'

const doc = Array.from(
  { length: 2000 },
  (_, i) => `line ${i} with *some* text\n\n`,
).join('')

/** Where the first parse of a new view reads inline syntax, with each clock read `step` ms on. */
const parsed = (t, extensions, options, step) => {
  let now = 0
  t.mock.method(performance, 'now', () => {
    now += step
    return now
  })
  const syntax = formattedSyntax(options)
  const state = EditorState.create({
    doc,
    extensions: [extensions, syntax.extension],
  })
  t.mock.restoreAll()
  const emphasis = []
  syntax.tree(state).iterate({
    enter: (node) => {
      if (node.name === 'Emphasis') emphasis.push(node.from)
    },
  })
  return emphasis
}

test('a restored view parses its opening up to its ceiling, a new view one slice, and a set slice bounds it', (t) => {
  // 10 ms per clock read: a slice ends at its first check, the restored
  // ceiling after a few parse steps, well before the 8 KB opening.
  const last = (...args) => parsed(t, ...args, 10).at(-1) ?? 0
  const restored = last(restoredOpening.of(0), {})
  assert.ok(restored > 0 && restored < 8192, `restored parsed to ${restored}`)
  assert.equal(last([], {}), 0)
  assert.equal(last(restoredOpening.of(0), { slice: 0 }), 0)
  assert.equal(last(restoredOpening.of(0), { slice: 8 }), 0)
  assert.equal(last(restoredOpening.of(0), { slice: 1e6 }), restored)
})

test('a view restored deep in a note reads inline syntax at its place, not at the note start', (t) => {
  const at = doc.indexOf('line 1500 ')
  const deep = parsed(t, restoredOpening.of(at), {}, 0)
  assert.ok(
    deep[0] > 8192 && deep[0] <= at && deep.some((from) => from >= at),
    `inline syntax from ${deep[0]} to ${deep.at(-1)} around ${at}`,
  )
  // A new view reads its first 8 KB.
  assert.ok(parsed(t, [], {}, 1).every((from) => from < 8192 + 64))
})

test('a restored note shorter than a chunk opens parsed within its ceiling on a slow first slice', (t) => {
  // The rebuilt reading note: a view restored near its end. Before, a boundary
  // scan of the whole note came first, and at 16 ms per clock read the
  // ceiling ended the parse with nothing parsed.
  const note = `${Array.from({ length: 400 }, (_, i) => `line ${i}\n\n`).join('')}end\n\n`
  const at = note.indexOf('line 300')
  const opened = (step) => {
    let now = 0
    t.mock.method(performance, 'now', () => {
      now += step
      return now
    })
    const syntax = formattedSyntax({})
    const state = EditorState.create({
      doc: note,
      extensions: [restoredOpening.of(at), syntax.extension],
    })
    t.mock.restoreAll()
    return syntax.tree(state)
  }
  assert.equal(uncovered(opened(16), 0, note.length), false)
  // The ceiling still ends a parse step that takes all of it.
  assert.equal(uncovered(opened(48), at, note.length), true)
})

/** A clock that moves `step` ms per read; one mock per test, as a second does not come off. */
const clock = (t) => {
  const time = { now: 0, step: 0 }
  t.mock.method(performance, 'now', () => {
    time.now += time.step
    return time.now
  })
  return time
}

for (const { name, spec, options = {}, parses } of [
  {
    name: 'a scroll command to it',
    spec: { effects: EditorView.scrollIntoView(0) },
    parses: true,
  },
  {
    name: 'two scroll commands, the last to it',
    spec: {
      effects: [
        EditorView.scrollIntoView(doc.length),
        EditorView.scrollIntoView(0),
      ],
    },
    parses: true,
  },
  {
    name: 'a selection moved there with a scroll',
    spec: { selection: { anchor: 0 }, scrollIntoView: true },
    parses: true,
  },
  {
    name: 'a selection moved there without a scroll',
    spec: { selection: { anchor: 0 } },
    parses: false,
  },
  {
    name: 'a scroll command to it with no slice to parse in',
    spec: { effects: EditorView.scrollIntoView(0) },
    options: { slice: 0 },
    parses: false,
  },
])
  test(`text the parse has not reached parses before its draw after ${name}: ${parses}`, (t) => {
    const deep = doc.indexOf('line 1500 ')
    // Opened deep in the note with the caret there, its start has no nodes.
    // The clock stands still while it opens, so its parse ends.
    const time = clock(t)
    const syntax = formattedSyntax(options)
    const state = EditorState.create({
      doc,
      selection: { anchor: deep },
      extensions: [restoredOpening.of(deep), syntax.extension],
    })
    assert.equal(uncovered(syntax.tree(state), 0, 200), true)
    // 10 ms per clock read: a regular slice ends at its first check.
    time.step = 10
    const next = state.update(spec).state
    t.mock.restoreAll()
    assert.equal(uncovered(syntax.tree(next), 0, 200), !parses)
  })

test('a scroll command to text an unfinished parse went past parses it before its draw', (t) => {
  // At 10 ms per clock read the restored opening ends early: its parse is
  // past the note's start, which it left without nodes.
  const time = clock(t)
  time.step = 10
  const syntax = formattedSyntax({})
  const state = EditorState.create({
    doc,
    extensions: [
      restoredOpening.of(doc.indexOf('line 1500 ')),
      syntax.extension,
    ],
  })
  assert.equal(uncovered(syntax.tree(state), 0, 200), true)
  time.step = 0
  const next = state.update({ effects: EditorView.scrollIntoView(0) }).state
  t.mock.restoreAll()
  assert.equal(uncovered(syntax.tree(next), 0, 200), false)
})

test("a scroll command to text an edit's unfinished reparse went past parses it and keeps the rest of the note", (t) => {
  const deep = doc.indexOf('line 1500 ')
  const time = clock(t)
  const syntax = formattedSyntax({})
  const opened = EditorState.create({
    doc,
    selection: { anchor: deep },
    extensions: [restoredOpening.of(deep), syntax.extension],
  })
  assert.equal(unindexedFrom(syntax.tree(opened)), null)
  // At 10 ms per clock read an edit's reparse stops after a step, past the
  // note's start, which it left without nodes.
  time.step = 10
  const edited = opened.update({
    changes: { from: deep + 12, insert: 'x' },
  }).state
  assert.equal(uncovered(syntax.tree(edited), 0, 200), true)
  time.step = 0
  const next = edited.update({ effects: EditorView.scrollIntoView(0) }).state
  t.mock.restoreAll()
  const tree = syntax.tree(next)
  assert.equal(uncovered(tree, 0, 200), false)
  // The new parse starts from what the edit's did, so the text after the
  // edit keeps its index.
  assert.equal(unindexedFrom(tree), null)
})

test("an edit's reparse that a scroll command starts over keeps the edit's layout until it ends", (t) => {
  const deep = doc.indexOf('line 1500 ')
  const time = clock(t)
  const syntax = formattedSyntax({})
  const opened = EditorState.create({
    doc,
    selection: { anchor: deep },
    extensions: [restoredOpening.of(deep), syntax.extension],
  })
  time.step = 10
  const edited = opened.update({
    changes: { from: deep + 12, insert: 'x' },
  }).state
  assert.equal(syntax.settling(edited), true)
  // At 50 ms per clock read the new parse stops after its first step.
  time.step = 50
  const next = edited.update({ effects: EditorView.scrollIntoView(0) }).state
  t.mock.restoreAll()
  assert.equal(syntax.settling(next), true)
})

test('scroll commands to text ahead of an unfinished parse let it read on', (t) => {
  const note = 'short paragraph\n\n'.repeat(3000)
  const time = clock(t)
  time.step = 50
  const syntax = formattedSyntax({})
  let state = EditorState.create({ doc: note, extensions: syntax.extension })
  // Each command's parse takes a step; one that started over each time would
  // stay where the first stopped.
  for (let command = 0; command < 10; command++)
    state = state.update({ effects: EditorView.scrollIntoView(4096) }).state
  t.mock.restoreAll()
  assert.equal(uncovered(syntax.tree(state), 0, 8192), false)
})

test('a scroll command back into text an unfinished opening read past parses it from what that opening read', (t) => {
  const note = 'short *paragraph* text\n\n'.repeat(35000)
  const time = clock(t)
  time.step = 20
  const syntax = formattedSyntax({})
  let state = EditorState.create({
    doc: note,
    extensions: [restoredOpening.of(760000), syntax.extension],
  })
  // Scroll commands to its place carry the opening's parse far down the note.
  for (let command = 0; command < 14; command++)
    state = state.update({ effects: EditorView.scrollIntoView(760000) }).state
  assert.equal(uncovered(syntax.tree(state), 180000, 180050), true)
  state = state.update({ effects: EditorView.scrollIntoView(180000) }).state
  t.mock.restoreAll()
  assert.equal(uncovered(syntax.tree(state), 180000, 180050), false)
})
