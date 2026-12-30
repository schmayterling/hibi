import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { decodeHTML } from 'entities'
import { marked } from 'marked'
import {
  launchBenchmarkApp,
  switchToSource,
  waitForEditor,
} from '../scripts/benchmark-flows.mjs'
import {
  after,
  electron,
  openInDocumentEditor,
  waitForDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import { recordEvents, reportFailure } from './failure-state.mjs'
import { frozenOracle } from './frozen-oracle.mjs'
import {
  clickMenu,
  pressShortcut,
  redoKey,
  withHeldClock,
} from './keyboard.mjs'
import { waitForAsync } from './poll.mjs'

// What the removed native editor did with table picks, recorded before its removal.
const recorded = frozenOracle('editor-input')
// Frozen user outcomes: CM never launches the old engine to derive an expectation.
// Reviewed 51/51 records: .engine-focus-scale-port-input-fixtures-capture-r2.log.
const frozenToolbarSource =
  '# Title\n\nplain **bold** *italic* ~~strike~~ `code` [link](https://example.com) end\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n- [ ] task\n- [x] done\n\n> quote\n\n```js\nconst x = 1\n```\n\n\n| a    | b   |\n| ---- | --- |\n| cell | 2   |\n\n\n'
const frozenToolbarState = {
  undo: {
    pressed: null,
    disabled: true,
  },
  redo: {
    pressed: null,
    disabled: true,
  },
  bold: {
    pressed: 'false',
    disabled: false,
  },
  italic: {
    pressed: 'false',
    disabled: false,
  },
  strike: {
    pressed: 'false',
    disabled: false,
  },
  'inline-code': {
    pressed: 'false',
    disabled: false,
  },
  subscript: {
    pressed: 'false',
    disabled: false,
  },
  subtext: {
    pressed: 'false',
    disabled: false,
  },
  paragraph: {
    pressed: 'true',
    disabled: true,
  },
  'heading-1': {
    pressed: 'false',
    disabled: false,
  },
  'heading-2': {
    pressed: 'false',
    disabled: false,
  },
  'heading-3': {
    pressed: 'false',
    disabled: false,
  },
  'heading-4': {
    pressed: 'false',
    disabled: false,
  },
  'heading-5': {
    pressed: 'false',
    disabled: false,
  },
  'heading-6': {
    pressed: 'false',
    disabled: false,
  },
  'bullet-list': {
    pressed: 'false',
    disabled: false,
  },
  'numbered-list': {
    pressed: 'false',
    disabled: false,
  },
  checklist: {
    pressed: 'false',
    disabled: false,
  },
  indent: {
    pressed: null,
    disabled: true,
  },
  outdent: {
    pressed: null,
    disabled: true,
  },
  quote: {
    pressed: 'false',
    disabled: false,
  },
  'code-block': {
    pressed: 'false',
    disabled: false,
  },
  divider: {
    pressed: null,
    disabled: false,
  },
  'hard-break': {
    pressed: null,
    disabled: false,
  },
  link: {
    pressed: 'false',
    disabled: false,
  },
  unlink: {
    pressed: null,
    disabled: false,
  },
  image: {
    pressed: null,
    disabled: false,
  },
  table: {
    pressed: null,
    disabled: false,
  },
}

const frozenInputFixtures = {
  multiline: {
    markdown: {
      source: '',
      from: 0,
      to: 0,
      result: {
        markdown:
          'words \\*\\*bold\\*\\* \\_em\\_ \\`code\\` \\[l\\](https://e.test) &lt;b&gt;h&lt;/b&gt;\n\n\\# no\n\n\\- item\n\n&gt; quote\n\n1\\. one\n\n\n\nend',
        caret: ['end', ''],
      },
    },
    paragraph: {
      source: 'startEND',
      from: 5,
      to: 5,
      result: {
        markdown: 'starta\n\n\n\nb\n\ncEND',
        caret: ['c', 'END'],
      },
    },
    'heading middle': {
      source: '## start',
      from: 5,
      to: 5,
      result: {
        markdown: '## st1\n\n\n\n## 2art',
        caret: ['2', 'art'],
      },
    },
    'heading end': {
      source: '## start\n\nz',
      from: 8,
      to: 8,
      result: {
        markdown: '## starta\n\nb\n\n\n\nz',
        caret: ['', ''],
      },
    },
    list: {
      source: '- startEND',
      from: 7,
      to: 7,
      result: {
        markdown: '- starta\n- \n- bEND',
        caret: ['b', 'END'],
      },
    },
    'list end': {
      source: '1. one\n2. two',
      from: 6,
      to: 6,
      result: {
        markdown: '1. onea\n\nb\n\n\n\nc\n\n1. two',
        caret: ['c', ''],
      },
    },
    'item paragraphs': {
      source: '- first\n\n  second',
      from: 4,
      to: 4,
      result: {
        markdown: '- fia\n\n  second\n- brst',
        caret: ['b', 'rst'],
      },
    },
    'ordered end': {
      source: '7. ab\n8. tail',
      from: 5,
      to: 5,
      result: {
        markdown: '7. aba\n\nb\n\n7. tail',
        caret: ['b', ''],
      },
    },
    'nested list': {
      source: '- x\n  - y',
      from: 9,
      to: 9,
      result: {
        markdown: '- x\n  - ya\n  - b',
        caret: ['b', ''],
      },
    },
    quote: {
      source: '> start',
      from: 7,
      to: 7,
      result: {
        markdown: '> starta\n>\n>\n>\n> b',
        caret: ['b', ''],
      },
    },
    code: {
      source: '```\nse\n```',
      from: 5,
      to: 5,
      result: {
        markdown: '```\ns**l**\n\t b\nc\ne\n```',
        caret: ['s**l**\n\t b\nc\n', 'e'],
      },
    },
    cell: {
      source: '\n|     |     |\n| --- | --- |\n| a   | b   |\n| c   | d   |\n',
      from: 32,
      to: 32,
      result: {
        markdown:
          '\n|                 |     |\n| --------------- | --- |\n| aone<br><br>two | b   |\n| c               | d   |\n',
        caret: ['two', ''],
      },
    },
    selection: {
      source: 'before MIDDLE after',
      from: 7,
      to: 13,
      result: {
        markdown: 'before one\n\ntwo after',
        caret: ['two', ' after'],
      },
    },
    bold: {
      source: '**ab**',
      from: 3,
      to: 3,
      result: {
        markdown: '**aX**\n\n**Yb**',
        caret: ['Y', 'b'],
      },
    },
    'link end': {
      source: 'x[ab](https://e.test)z',
      from: 4,
      to: 4,
      result: {
        markdown: 'x[ab](https://e.test)X\n\nYz',
        caret: ['Y', 'z'],
      },
    },
    'code end': {
      source: 'x`ab`',
      from: 4,
      to: 4,
      result: {
        markdown: 'x`abX`\n\nY',
        caret: ['Y', ''],
      },
    },
    'stored mark': {
      source: '',
      from: 0,
      to: 0,
      result: {
        markdown: 'alpha\n\nbeta',
        caret: ['beta', ''],
      },
    },
    cells: {
      source: '\n|     |     |\n| --- | --- |\n| a   | b   |\n| c   | d   |\n',
      from: 31,
      to: 52,
      result: {
        markdown:
          '\n|     |            |\n| --- | ---------- |\n| a   | b          |\n| c   | one<br>two |\n',
        caret: ['tw', 'o'],
      },
    },
    blocks: {
      source: 'abc\n\ndef',
      from: 2,
      to: 6,
      result: {
        markdown: 'abX\n\nYef',
        caret: ['Y', 'ef'],
      },
    },
    'blocks into a list': {
      source: 'ab\n\n- cd\n\n  more\n- x',
      from: 1,
      to: 7,
      result: {
        markdown: 'aX\n\n\n\nY\n\nd\n\n- more\n- x',
        caret: ['', 'd'],
      },
    },
    items: {
      source: '- ab\n- cd\n- x',
      from: 3,
      to: 8,
      result: {
        markdown: '- aX\n- \n- Y\n- d\n- x',
        caret: ['', 'd'],
      },
    },
    all: {
      source: '# Title\n\nreplace me',
      from: 0,
      to: 19,
      result: {
        markdown: '# X\n\n\n\nY\n\n',
        caret: ['', ''],
      },
    },
    'all from a list': {
      source: '7. a\n\nb',
      from: 0,
      to: 7,
      result: {
        markdown: '7. X\n\nY\n\n',
        caret: ['', ''],
      },
    },
    'line breaks only': {
      source: '7. ab\n8. tail',
      from: 5,
      to: 5,
      result: {
        markdown: '7. ab\n8. \n9. tail',
        caret: ['', ''],
      },
    },
    'block kinds': {
      source: 'ab\n\n## cd',
      from: 1,
      to: 8,
      result: {
        markdown: 'aX\n\n**Yd**',
        caret: ['', 'Yd'],
      },
    },
    'into a table': {
      source: 'ab\n\n\n|     |\n| --- |\n| cd  |\n',
      from: 1,
      to: 24,
      result: {
        markdown: 'aX\n\nY\n\n\n|     |\n| --- |\n| d   |\n',
        caret: ['', 'Y'],
      },
    },
    task: {
      source: '- [x] ',
      from: 6,
      to: 6,
      result: {
        markdown: '- [x] \n- [ ] b',
        caret: ['', 'b'],
      },
    },
    'nested list end': {
      source: '- x\n  - y',
      from: 9,
      to: 9,
      result: {
        markdown: '- x\n- ya\n- b',
        caret: ['b', ''],
      },
    },
    'item start': {
      source: '- x\n  - y',
      from: 2,
      to: 2,
      result: {
        markdown: '- \n- bx\n  - y',
        caret: ['b', 'x'],
      },
    },
    'single line': {
      source: 'a',
      from: 1,
      to: 1,
      result: {
        markdown: 'aone line',
        caret: ['aone line', ''],
      },
    },
  },
  special: {
    'empty-list-exit': {
      source: '- \n\nz',
      from: 2,
      to: 2,
      result: {
        markdown: 'b\n\nz',
        caret: ['b', ''],
      },
    },
  },
  linear: {
    'empty:500': {
      source: '',
      from: 0,
      to: 0,
      result: {
        lineCount: 500,
        firstHeading: false,
      },
    },
    'empty:1000': {
      source: '',
      from: 0,
      to: 0,
      result: {
        lineCount: 1000,
        firstHeading: false,
      },
    },
    'all:500': {
      source: '# Title\n\nreplace me',
      from: 0,
      to: 19,
      result: {
        lineCount: 500,
        firstHeading: true,
      },
    },
    'all:1000': {
      source: '# Title\n\nreplace me',
      from: 0,
      to: 19,
      result: {
        lineCount: 1000,
        firstHeading: true,
      },
    },
  },
  toolbar: {
    heading: {
      source: frozenToolbarSource,
      from: 3,
      to: 3,
      expected: {
        ...frozenToolbarState,
        paragraph: { pressed: 'false', disabled: false },
        'heading-1': { pressed: 'true', disabled: false },
        'bullet-list': { pressed: 'false', disabled: true },
        'numbered-list': { pressed: 'false', disabled: true },
        checklist: { pressed: 'false', disabled: true },
      },
    },
    'plain text': {
      source: frozenToolbarSource,
      from: 10,
      to: 10,
      expected: { ...frozenToolbarState },
    },
    'bold text': {
      source: frozenToolbarSource,
      from: 18,
      to: 18,
      expected: {
        ...frozenToolbarState,
        bold: { pressed: 'true', disabled: false },
      },
    },
    'italic selection': {
      source: frozenToolbarSource,
      from: 25,
      to: 31,
      expected: {
        ...frozenToolbarState,
        italic: { pressed: 'true', disabled: false },
      },
    },
    'mixed selection': {
      source: frozenToolbarSource,
      from: 9,
      to: 28,
      expected: { ...frozenToolbarState },
    },
    'inline code': {
      source: frozenToolbarSource,
      from: 46,
      to: 46,
      expected: {
        ...frozenToolbarState,
        bold: { pressed: 'false', disabled: true },
        italic: { pressed: 'false', disabled: true },
        strike: { pressed: 'false', disabled: true },
        'inline-code': { pressed: 'true', disabled: false },
        subscript: { pressed: 'false', disabled: true },
        link: { pressed: 'false', disabled: true },
      },
    },
    link: {
      source: frozenToolbarSource,
      from: 53,
      to: 53,
      expected: {
        ...frozenToolbarState,
        link: { pressed: 'true', disabled: false },
      },
    },
    'first list item': {
      source: frozenToolbarSource,
      from: 87,
      to: 87,
      expected: {
        ...frozenToolbarState,
        subtext: { pressed: 'false', disabled: true },
        'heading-1': { pressed: 'false', disabled: true },
        'heading-2': { pressed: 'false', disabled: true },
        'heading-3': { pressed: 'false', disabled: true },
        'heading-4': { pressed: 'false', disabled: true },
        'heading-5': { pressed: 'false', disabled: true },
        'heading-6': { pressed: 'false', disabled: true },
        'bullet-list': { pressed: 'true', disabled: false },
        outdent: { pressed: null, disabled: false },
        quote: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'false', disabled: true },
      },
    },
    'second list item': {
      source: frozenToolbarSource,
      from: 93,
      to: 93,
      expected: {
        ...frozenToolbarState,
        subtext: { pressed: 'false', disabled: true },
        'heading-1': { pressed: 'false', disabled: true },
        'heading-2': { pressed: 'false', disabled: true },
        'heading-3': { pressed: 'false', disabled: true },
        'heading-4': { pressed: 'false', disabled: true },
        'heading-5': { pressed: 'false', disabled: true },
        'heading-6': { pressed: 'false', disabled: true },
        'bullet-list': { pressed: 'true', disabled: false },
        indent: { pressed: null, disabled: false },
        outdent: { pressed: null, disabled: false },
        quote: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'false', disabled: true },
      },
    },
    'nested list item': {
      source: frozenToolbarSource,
      from: 101,
      to: 101,
      expected: {
        ...frozenToolbarState,
        subtext: { pressed: 'false', disabled: true },
        'heading-1': { pressed: 'false', disabled: true },
        'heading-2': { pressed: 'false', disabled: true },
        'heading-3': { pressed: 'false', disabled: true },
        'heading-4': { pressed: 'false', disabled: true },
        'heading-5': { pressed: 'false', disabled: true },
        'heading-6': { pressed: 'false', disabled: true },
        'bullet-list': { pressed: 'true', disabled: false },
        outdent: { pressed: null, disabled: false },
        quote: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'false', disabled: true },
      },
    },
    'numbered list': {
      source: frozenToolbarSource,
      from: 121,
      to: 121,
      expected: {
        ...frozenToolbarState,
        subtext: { pressed: 'false', disabled: true },
        'heading-1': { pressed: 'false', disabled: true },
        'heading-2': { pressed: 'false', disabled: true },
        'heading-3': { pressed: 'false', disabled: true },
        'heading-4': { pressed: 'false', disabled: true },
        'heading-5': { pressed: 'false', disabled: true },
        'heading-6': { pressed: 'false', disabled: true },
        'numbered-list': { pressed: 'true', disabled: false },
        indent: { pressed: null, disabled: false },
        outdent: { pressed: null, disabled: false },
        quote: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'false', disabled: true },
      },
    },
    checklist: {
      source: frozenToolbarSource,
      from: 135,
      to: 135,
      expected: {
        ...frozenToolbarState,
        subtext: { pressed: 'false', disabled: true },
        'heading-1': { pressed: 'false', disabled: true },
        'heading-2': { pressed: 'false', disabled: true },
        'heading-3': { pressed: 'false', disabled: true },
        'heading-4': { pressed: 'false', disabled: true },
        'heading-5': { pressed: 'false', disabled: true },
        'heading-6': { pressed: 'false', disabled: true },
        checklist: { pressed: 'true', disabled: false },
        outdent: { pressed: null, disabled: false },
        quote: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'false', disabled: true },
      },
    },
    quote: {
      source: frozenToolbarSource,
      from: 154,
      to: 154,
      expected: {
        ...frozenToolbarState,
        quote: { pressed: 'true', disabled: false },
      },
    },
    'code block': {
      source: frozenToolbarSource,
      from: 167,
      to: 167,
      expected: {
        ...frozenToolbarState,
        bold: { pressed: 'false', disabled: true },
        italic: { pressed: 'false', disabled: true },
        strike: { pressed: 'false', disabled: true },
        'inline-code': { pressed: 'false', disabled: true },
        subscript: { pressed: 'false', disabled: true },
        paragraph: { pressed: 'false', disabled: false },
        'bullet-list': { pressed: 'false', disabled: true },
        'numbered-list': { pressed: 'false', disabled: true },
        checklist: { pressed: 'false', disabled: true },
        'code-block': { pressed: 'true', disabled: false },
        link: { pressed: 'false', disabled: true },
      },
    },
    'table cell': {
      source: frozenToolbarSource,
      from: 217,
      to: 217,
      expected: {
        ...frozenToolbarState,
        'row-before': { pressed: null, disabled: false },
        'row-after': { pressed: null, disabled: false },
        'row-delete': { pressed: null, disabled: false },
        'column-before': { pressed: null, disabled: false },
        'column-after': { pressed: null, disabled: false },
        'column-delete': { pressed: null, disabled: false },
        'table-delete': { pressed: null, disabled: false },
      },
    },
    'whole document': {
      source: frozenToolbarSource,
      from: 0,
      to: 231,
      expected: {
        ...frozenToolbarState,
        paragraph: { pressed: 'false', disabled: false },
        'bullet-list': { pressed: 'false', disabled: true },
        'numbered-list': { pressed: 'false', disabled: true },
        checklist: { pressed: 'false', disabled: true },
      },
    },
  },
}

function inputFixture(kind, name) {
  const fixture = frozenInputFixtures[kind][name]
  assert.ok(fixture, 'port pending: frozen ' + kind + ' fixture ' + name)
  return fixture
}

// [case, input, selection]; each case's document is in its frozen fixture.
const multilineInputCases = [
  [
    'markdown',
    'words **bold** _em_ `code` [l](https://e.test) <b>h</b>\n# no\n- item\n> quote\n1. one\n\nend',
  ],
  ['paragraph', 'a\r\n\nb\rc'],
  ['heading middle', '1\n\n2'],
  ['heading end', 'a\nb\n'],
  ['list', 'a\n\nb'],
  ['list end', 'a\n\nb\n\nc'],
  ['item paragraphs', 'a\nb'],
  ['ordered end', 'a\n\nb'],
  ['nested list', 'a\nb'],
  ['quote', 'a\n\nb'],
  ['code', '**l**\r\n\t b\rc\n'],
  ['cell', 'one\n\ntwo'],
  ['selection', 'one\ntwo'],
  ['bold', 'X\nY'],
  ['link end', 'X\nY'],
  ['code end', 'X\nY'],
  ['stored mark', 'alpha\nbeta', 'bold'],
  ['cells', 'one\ntwo', 'cells'],
  ['blocks', 'X\nY'],
  ['blocks into a list', 'X\n\nY\n'],
  ['items', 'X\n\nY\n'],
  ['all', 'X\n\nY\n', 'all'],
  ['all from a list', 'X\n\nY\n', 'all'],
  ['line breaks only', '\n\n'],
  ['block kinds', 'X\nY'],
  ['into a table', 'X\nY'],
  ['task', '\nb'],
  ['nested list end', 'a\n\nb'],
  ['item start', '\nb'],
  ['single line', 'one line'],
]

test('native table picks retain multiline caret positions, scalar boundaries and literal text', async (t) => {
  for (const [what] of multilineInputCases.filter(([name]) =>
    ['cells', 'into a table'].includes(name),
  ))
    for (const text of [
      'Z',
      'a\nb',
      'a\nbcdef',
      'a\nb\nc',
      'a\n😀',
      '**a**\n| &amp;',
    ]) {
      // What the native editor did with the same pick and input, recorded
      // before its removal.
      const { result, following } = recorded({ kind: 'table pick', what, text })
      await t.test(
        what + ': ' + JSON.stringify(text),
        { timeout: 30000 },
        async (t) => {
          const oracle = inputFixture('multiline', what)
          const { app, page, rich } = await openInputFixture(oracle.source)
          await rich.focus()
          await selectNativeInputTable(t, page, rich, what, oracle)
          // The owner can focus again before the browser's selection echo arrives.
          await rich.evaluate((element) => element.cmTile.root.view.focus())
          await page.waitForFunction(
            ({ from, to, text }) => {
              const element = document.querySelector(
                '.rich-pane [aria-label="Document editor"]',
              )
              const range = element.cmTile.root.view.state.selection.main
              return (
                range.from === from &&
                range.to === to &&
                getSelection()?.toString().replace(/\s/g, '') === text
              )
            },
            {
              from: oracle.from,
              to: oracle.to,
              text: what === 'cells' ? 'abcd' : 'bc',
            },
          )
          const before = await acceptedInput(page)
          await inputWorkProbe(rich)
          await page.keyboard.insertText(text)
          const actual = await acceptedInput(page)
          assert.deepEqual(
            inputOutcome(actual.markdown),
            inputOutcome(result.markdown),
          )
          assert.deepEqual(await cmCaretText(rich), result.caret)
          const work = await page.evaluate(() => window.cmInputWork)
          assert.equal(work.beforeinput.length, 1)
          assert.deepEqual(work.inputs, [{ type: 'insertText', data: text }])
          assert.equal(work.changes, 1)
          assert.equal(actual.contentVersion, before.contentVersion + 1)
          await pressShortcut(
            app,
            process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
          )
          await waitForInputSource(page, before.markdown)
          await pressShortcut(
            app,
            process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
          )
          await waitForInputSource(page, actual.markdown)
          const redone = await acceptedInput(page)
          assert.deepEqual(await cmCaretText(rich), result.caret)
          await page.keyboard.insertText('Q')
          const continued = await acceptedInput(page)
          assert.deepEqual(
            inputOutcome(continued.markdown),
            inputOutcome(following.markdown),
          )
          assert.deepEqual(await cmCaretText(rich), following.caret)
          assert.equal(continued.contentVersion, redone.contentVersion + 1)
        },
      )
    }
})

// Deleting, breaking a line or composing over a pick edits it as typing over
// it does: text outside the pick stays, and so does the table. A modifier
// pressed first must not shrink the pick to the table's edge.
const pickEditOutcomes = {
  'into a table': {
    deleted: {
      markdown: 'a\n\n\n|     |\n| --- |\n| d  |\n',
      caret: ['a', ''],
    },
    broken: {
      markdown: 'a\n\n\n\n\n|     |\n| --- |\n| d  |\n',
      caret: ['', ''],
    },
    composed: {
      markdown: 'a日本\n\n\n|     |\n| --- |\n| d  |\n',
      caret: ['a日本', ''],
    },
  },
  cells: {
    deleted: {
      markdown: '\n|     |     |\n| --- | --- |\n| a   | b   |\n| c   |    |\n',
      caret: ['', ''],
    },
    broken: {
      markdown:
        '\n|     |     |\n| --- | --- |\n| a   | b   |\n| c   | <br>   |\n',
      caret: ['', ''],
    },
    composed: {
      markdown:
        '\n|     |     |\n| --- | --- |\n| a   | b   |\n| c   | 日本   |\n',
      caret: ['日本', ''],
    },
  },
}

test('keys and compositions over a native table pick keep the text outside it and the table', {
  timeout: 120000,
}, async (t) => {
  const edits = [
    ['Backspace', 'deleted'],
    ['Delete', 'deleted'],
    ['Alt+Backspace', 'deleted'],
    ['Enter', 'broken'],
    ['Shift+Enter', 'broken'],
    ['composition', 'composed'],
    ['Shift, then composition', 'composed'],
  ]
  for (const what of ['into a table', 'cells'])
    for (const [edit, outcome] of edits)
      await t.test(what + ': ' + edit, async (t) => {
        const oracle = inputFixture('multiline', what)
        const { app, page, rich } = await openInputFixture(oracle.source)
        await rich.focus()
        await selectNativeInputTable(t, page, rich, what, oracle)
        const before = await acceptedInput(page)
        if (edit.endsWith('composition')) {
          if (edit.startsWith('Shift')) await page.keyboard.press('Shift')
          const cdp = await page.context().newCDPSession(page)
          // An IME takes the key that starts a composition: keyCode 229.
          await cdp.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown',
            key: 'n',
            code: 'KeyN',
            windowsVirtualKeyCode: 229,
            nativeVirtualKeyCode: 229,
          })
          for (const text of ['に', '日本'])
            await cdp.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            })
          await cdp.send('Input.insertText', { text: '日本' })
          await cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'n',
            code: 'KeyN',
            windowsVirtualKeyCode: 229,
          })
          await cdp.detach()
        } else await page.keyboard.press(edit)
        const expected = pickEditOutcomes[what][outcome]
        const actual = await acceptedInput(page)
        assert.deepEqual(
          inputOutcome(actual.markdown),
          inputOutcome(expected.markdown),
        )
        assert.deepEqual(await cmCaretText(rich), expected.caret)
        await pressShortcut(
          app,
          process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
        )
        await waitForInputSource(page, before.markdown)
      })
})

test('partial native table picks keep unselected cell text and one-step history', {
  timeout: 60000,
}, async (t) => {
  const table = '| hh | ii |\n| --- | --- |\n| abc | def |\n| ghi | jkl |'
  for (const [what, source, a, b, edits] of [
    [
      'rows',
      table,
      ['abc', 1, true],
      ['jkl', 2, true],
      ['Backspace', 'Enter', 'composition'],
    ],
    ['row', table, ['abc', 1, true], ['def', 2, true], ['Enter']],
    [
      'out',
      table + '\n\nafter',
      ['abc', 1, true],
      ['after', 3, false],
      ['Backspace'],
    ],
    [
      'tables',
      table + '\n\nmiddle\n\n| mm | nn |\n| --- | --- |\n| mno | pqr |',
      ['abc', 1, true],
      ['mno', 2, true],
      ['composition'],
    ],
  ])
    for (const reverse of [false, true])
      for (const edit of edits)
        await t.test(
          what + ': ' + edit + (reverse ? ' backward' : ''),
          async (t) => {
            const from = source.indexOf(a[0]) + a[1]
            const to = source.indexOf(b[0]) + b[1]
            const { app, page, rich } = await openInputFixture(source)
            await selectNativeInputTable(
              t,
              page,
              rich,
              'cells',
              {
                source,
                from,
                to,
                pick: [a, b],
                cell: from,
                text: source.slice(from, to).replace(/[|\s-]/g, ''),
              },
              reverse,
            )
            if (edit === 'composition') {
              const cdp = await page.context().newCDPSession(page)
              await cdp.send('Input.dispatchKeyEvent', {
                type: 'rawKeyDown',
                key: 'n',
                code: 'KeyN',
                windowsVirtualKeyCode: 229,
                nativeVirtualKeyCode: 229,
              })
              await cdp.send('Input.imeSetComposition', {
                text: '日本',
                selectionStart: 2,
                selectionEnd: 2,
              })
              await cdp.send('Input.insertText', { text: '日本' })
              await cdp.send('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'n',
                code: 'KeyN',
                windowsVirtualKeyCode: 229,
              })
              await cdp.detach()
            } else await page.keyboard.press(edit)
            const actual = (await acceptedInput(page)).markdown
            assert.ok(
              actual.startsWith(source.slice(0, from)),
              'text before the pick stays',
            )
            assert.ok(
              actual.endsWith(source.slice(to)),
              'text after the pick stays',
            )
            await pressShortcut(
              app,
              process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
            )
            await waitForInputSource(page, source)
          },
        )
})

// Cut over a pick puts on the clipboard what copy does there and deletes as
// Delete does: the table keeps its structure, text outside the pick stays,
// one undo restores the note. A read-only note only copies.
test('cut over a native table pick copies as copy does and deletes as Delete does', {
  timeout: 240000,
}, async (t) => {
  const table = '| hh | ii |\n| --- | --- |\n| abc | def |\n| ghi | jkl |'
  const note = 'before\n\n' + table + '\n\nafter'
  const shapes = [
    ['into', note, ['before', 3], ['abc', 1]],
    ['out', note, ['abc', 1], ['after', 3]],
    ['rows', note, ['abc', 1], ['jkl', 2]],
    ['row', note, ['abc', 1], ['def', 2]],
    ['whole', note, ['before', 6], ['after', 0]],
    [
      'tables',
      note.replace('after', 'middle\n\n| mm |\n| --- |\n| mno |\n\nafter'),
      ['abc', 1],
      ['mno', 2],
    ],
    ['document start', table + '\n\nafter', ['abc', 1], ['after', 3]],
    ['document end', 'before\n\n' + table, ['before', 3], ['jkl', 2]],
  ]
  // The page's selection from word end `ends[0]` to `ends[1]`, as a pick shows it.
  const showPick = (rich, ends) =>
    rich.evaluate((element, ends) => {
      const find = ([word, offset]) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        while (walker.nextNode())
          if (walker.currentNode.data.trim() === word)
            return [
              walker.currentNode,
              walker.currentNode.data.indexOf(word) + offset,
            ]
        throw new Error('no text ' + word)
      }
      getSelection().setBaseAndExtent(...find(ends[0]), ...find(ends[1]))
      document.dispatchEvent(new Event('selectionchange'))
    }, ends)
  const pick = async (page, rich, source, a, b, reverse) => {
    const cell = [a, b].find(
      ([word]) => !word.startsWith('before') && word !== 'after',
    ) ?? [source.match(/abc[\w-]*/)[0]]
    await rich.evaluate(
      (element, at) =>
        element.cmTile.root.view.dispatch({
          selection: { anchor: at },
          scrollIntoView: true,
        }),
      source.indexOf(cell[0], source.indexOf('|')) + 1,
    )
    await page
      .getByRole('textbox', { name: 'Table cell', exact: true })
      .waitFor()
    await showPick(rich, reverse ? [b, a] : [a, b])
    const range = picked(source, a, b)
    await page.waitForFunction((range) => {
      const { main } = document.querySelector(
        '.rich-pane [aria-label="Document editor"]',
      ).cmTile.root.view.state.selection
      return main.from === range[0] && main.to === range[1]
    }, range)
  }
  // Snapshot both formats immediately after a shortcut or the Edit menu's call.
  // A unique sentinel distinguishes an unchanged clipboard from another lane's.
  const clipboardAfter = async (app, page, key, menu = false) => {
    const sentinel = 'hibi-cut-' + crypto.randomUUID()
    // The formats the page's copy wrote, watched from main: a page call would
    // give the page the activation some cases take away.
    await app.evaluate(
      ({ BrowserWindow, clipboard }, sentinel) =>
        Promise.all([
          clipboard.writeText(sentinel),
          BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
            `window.copiedTypes = null
            if (!window.watchingCopies) {
              window.watchingCopies = true
              // A pick's cut is canceled empty around the copy it runs.
              const watch = (event) => {
                const { types } = event.clipboardData
                if (!event.defaultPrevented) window.copiedTypes = ['text/plain']
                else if (types.length) window.copiedTypes = [...types]
              }
              addEventListener('copy', watch)
              addEventListener('cut', watch)
            }`,
            false,
          ),
        ]),
      sentinel,
    )
    if (menu)
      await app.evaluate(
        ({ BrowserWindow }, key) =>
          BrowserWindow.getAllWindows()[0].webContents[key](),
        key === 'x' ? 'cut' : 'copy',
      )
    else await page.keyboard.press('ControlOrMeta+' + key)
    const copied = ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
        'window.copiedTypes',
        false,
      )
    await waitForAsync(app, copied, undefined, {
      label: 'the page wrote a copy',
    })
    const types = await app.evaluate(copied)
    assert.ok(types?.length, 'the page wrote a copy')
    const read = () =>
      app.evaluate(async ({ clipboard }) => {
        const [item] = await clipboard.read()
        return {
          text: item?.types.includes('text/plain')
            ? await (await item.getType('text/plain')).text()
            : '',
          html: item?.types.includes('text/html')
            ? await (await item.getType('text/html')).text()
            : null,
        }
      })
    // Windows shows a copy's text before its HTML: wait for every format.
    const partial = (held) =>
      held.text === sentinel ||
      (types.includes('text/plain') && !held.text) ||
      (types.includes('text/html') && held.html === null)
    let held
    await waitForAsync(
      { evaluate: (predicate) => predicate() },
      async () => {
        held = await read()
        return !partial(held)
      },
      undefined,
      { label: 'every format the page wrote is on the clipboard' },
    )
    assert.notEqual(held.text, sentinel, 'copy puts the pick on the clipboard')
    assert.ok(!partial(held), 'every format the page wrote is on the clipboard')
    return held
  }
  const expireActivation = async (app) => {
    const active = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
        `new Promise(resolve => {
          const end = Date.now() + 15000
          const check = () => {
            if (!navigator.userActivation.isActive || Date.now() > end)
              resolve(navigator.userActivation.isActive)
            else setTimeout(check, 30)
          }
          check()
        })`,
        false,
      ),
    )
    assert.equal(active, false, 'native menu caller has no activation')
  }
  for (const what of ['into', 'rows'])
    await t.test(what + ', menu without activation', async () => {
      const [, original, start, end] = shapes.find(([name]) => name === what)
      const token = crypto.randomUUID()
      const a = [start[0] + token, start[1]]
      const source = original.replace(start[0], a[0])
      let { app, page, rich } = await openInputFixture(source)
      await pick(page, rich, source, a, end, false)
      const copied = await clipboardAfter(app, page, 'c')
      await page.keyboard.press('Delete')
      const deleted = (await acceptedInput(page)).markdown
      ;({ app, page, rich } = await openInputFixture(source))
      await pick(page, rich, source, a, end, false)
      await expireActivation(app)
      assert.deepEqual(await clipboardAfter(app, page, 'x', true), copied)
      assert.equal((await acceptedInput(page)).markdown, deleted)
      await page.keyboard.press('ControlOrMeta+z')
      await waitForInputSource(page, source)
    })
  for (const [name, active] of [
    ['synthetic cut does not create user activation', false],
    [
      'synthetic cut cannot use a recent keypress to copy and delete a pick',
      true,
    ],
  ])
    await t.test(name, async () => {
      const source = note.replace('before', 'before' + crypto.randomUUID())
      const { app, page, rich } = await openInputFixture(source)
      await pick(
        page,
        rich,
        source,
        [source.slice(0, source.indexOf('\n')), 3],
        ['abc', 1],
        false,
      )
      if (active) await page.keyboard.press('Shift')
      else await expireActivation(app)

      // Another app can change the clipboard while activation expires.
      // Bracket just the cut, without granting the page a new gesture.
      const result = await app.evaluate(
        async ({ BrowserWindow, clipboard }, sentinel) => {
          const { webContents } = BrowserWindow.getAllWindows()[0]
          await clipboard.writeText(sentinel)
          const ready = (await clipboard.readText()) === sentinel
          const activation = await webContents.executeJavaScript(
            `(() => {
              const before = navigator.userActivation.isActive
              document.querySelector('.rich-pane [aria-label="Document editor"]')
                .cmTile.root.view.contentDOM.dispatchEvent(new ClipboardEvent('cut', {
                  bubbles: true, cancelable: true, clipboardData: new DataTransfer()
                }))
              return [before, navigator.userActivation.isActive]
            })()`,
            false,
          )
          return {
            ready,
            activation,
            unchanged: (await clipboard.readText()) === sentinel,
          }
        },
        `hibi-cut-untrusted-${crypto.randomUUID()}`,
      )
      assert.equal(
        result.ready,
        true,
        'the clipboard holds the marker before cut',
      )
      assert.deepEqual(result.activation, [active, active])
      assert.equal(
        result.unchanged,
        true,
        'the clipboard still holds the marker after cut',
      )
      assert.equal((await acceptedInput(page)).markdown, source)
    })
  for (const mode of ['blocked', 'empty'])
    for (const what of ['into', 'rows'])
      for (const menu of [false, true])
        await t.test(
          what + ', ' + mode + ' copy' + (menu ? ', Edit menu' : ''),
          async () => {
            const [, source, a, b] = shapes.find(([name]) => name === what)
            const { app, page, rich } = await openInputFixture(source)
            await pick(page, rich, source, a, b, false)
            const sentinel = 'hibi-cut-denied-' + crypto.randomUUID()
            await app.evaluate(
              ({ clipboard }, sentinel) => clipboard.writeText(sentinel),
              sentinel,
            )
            await page.evaluate((mode) => {
              const exec = document.execCommand
              window.deniedCopySeen = false
              if (mode === 'blocked')
                document.execCommand = function (...args) {
                  if (args[0] !== 'copy') return exec.apply(this, args)
                  window.deniedCopySeen = true
                  return false
                }
              else
                document.addEventListener(
                  'copy',
                  (event) => {
                    window.deniedCopySeen = true
                    event.preventDefault()
                  },
                  { once: true, capture: true },
                )
              window.restoreCopy = () => {
                document.execCommand = exec
              }
            }, mode)
            try {
              if (menu)
                await app.evaluate(({ BrowserWindow }) =>
                  BrowserWindow.getAllWindows()[0].webContents.cut(),
                )
              else await page.keyboard.press('ControlOrMeta+x')
              await page.waitForFunction(() => window.deniedCopySeen)
              assert.equal(
                await app.evaluate(({ clipboard }) => clipboard.readText()),
                sentinel,
              )
              assert.equal((await acceptedInput(page)).markdown, source)
            } finally {
              await page.evaluate(() => window.restoreCopy())
            }
          },
        )
  for (const menu of [false, true])
    await t.test(
      'cut Markdown pastes unchanged' + (menu ? ', Edit menu' : ''),
      async () => {
        const token = crypto.randomUUID()
        const source = note.replace('before', 'before' + token)
        let { app, page, rich } = await openInputFixture(source)
        await pick(page, rich, source, ['before' + token, 3], ['abc', 1], false)
        const held = await clipboardAfter(app, page, 'x', menu)
        assert.ok(held.text.includes(token))
        ;({ app, page } = await openInputFixture(''))
        await app.evaluate(
          async ({ BrowserWindow, clipboard, ClipboardItem }, held) => {
            await clipboard.write([
              new ClipboardItem({
                'text/plain': new Blob([held.text], { type: 'text/plain' }),
                'text/html': new Blob([held.html], { type: 'text/html' }),
              }),
            ])
            BrowserWindow.getAllWindows()[0].webContents.paste()
          },
          held,
        )
        await waitForAsync(page, async () => {
          await window.hibi.flushDocumentChanges()
          return (await window.hibi.getDocument()).markdown.length > 0
        })
        assert.equal((await acceptedInput(page)).markdown, held.text)
      },
    )
  for (const [what, original, start, end] of shapes)
    for (const reverse of [false, true]) {
      // Cell text can also occur in the token before the table.
      const token = 'abc' + crypto.randomUUID()
      const unique = (word) =>
        word === 'abc' || word === 'before' ? word + token : word
      const source = original
        .replaceAll('abc', unique('abc'))
        .replaceAll('before', unique('before'))
      const a = [unique(start[0]), start[1]],
        b = [unique(end[0]), end[1]]
      const name = what + (reverse ? ' backward' : '')
      for (const menu of [false, true])
        await t.test(name + (menu ? ', Edit menu' : ''), async () => {
          let { app, page, rich } = await openInputFixture(source)
          await pick(page, rich, source, a, b, reverse)
          const copied = await clipboardAfter(app, page, 'c')
          assert.ok(copied.text.includes(token), 'copy contains this pick')
          await page.keyboard.press('Delete')
          const deleted = (await acceptedInput(page)).markdown
          assert.notEqual(deleted, source)
          ;({ app, page, rich } = await openInputFixture(source))
          await pick(page, rich, source, a, b, reverse)
          assert.deepEqual(await clipboardAfter(app, page, 'x', menu), copied)
          assert.equal((await acceptedInput(page)).markdown, deleted)
          await pressShortcut(
            app,
            process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
          )
          await waitForInputSource(page, source)
          await page.keyboard.press(redoKey)
          await waitForInputSource(page, deleted)
          await page.keyboard.press('ControlOrMeta+z')
          await waitForInputSource(page, source)
        })
      await t.test(name + ', read-only', async () => {
        const { app, page, rich } = await openInputFixture(source)
        await pick(page, rich, source, a, b, reverse)
        await rich.evaluate((element) => {
          const view = element.cmTile.root.view
          const [compartment, access] = [
            ...view.state.config.compartments,
          ].find(
            ([, value]) =>
              Array.isArray(value) &&
              value.length === 2 &&
              value.every(
                (part) => part.facet && typeof part.value === 'boolean',
              ),
          )
          view.dispatch({
            effects: compartment.reconfigure(
              access.map((part) => part.facet.of(!part.value)),
            ),
          })
        })
        // Copy while the page shows the pick in the cells, before a key
        // draws the view's own selection over it, and after: both are the
        // pick's Markdown.
        await showPick(rich, reverse ? [b, a] : [a, b])
        const first = await clipboardAfter(app, page, 'c')
        assert.equal(first.text, source.slice(...picked(source, a, b)))
        await page.keyboard.press('Shift')
        const copied = await clipboardAfter(app, page, 'c')
        assert.deepEqual(copied, first)
        assert.deepEqual(await clipboardAfter(app, page, 'x'), copied)
        assert.equal((await acceptedInput(page)).markdown, source)
      })
      // Pasting a pick's copy where Delete or cut left the caret puts the
      // pick back as it was, the table's structure included.
      for (const route of ['copy, Delete', 'cut'])
        await t.test(name + ', ' + route + ', paste back', async () => {
          const { app, page, rich } = await openInputFixture(source)
          await pick(page, rich, source, a, b, reverse)
          const held = await clipboardAfter(
            app,
            page,
            route === 'cut' ? 'x' : 'c',
          )
          assert.equal(held.text, source.slice(...picked(source, a, b)))
          if (route !== 'cut') await page.keyboard.press('Delete')
          await waitForAsync(
            page,
            async (source) => {
              await window.hibi.flushDocumentChanges()
              return (await window.hibi.getDocument()).markdown !== source
            },
            source,
          )
          const deleted = (await acceptedInput(page)).markdown
          await pasteHeld(app, page, held, route === 'cut')
          await waitForAsync(
            page,
            async (deleted) => {
              await window.hibi.flushDocumentChanges()
              return (await window.hibi.getDocument()).markdown !== deleted
            },
            deleted,
          )
          assert.equal((await acceptedInput(page)).markdown, source)
          await page.keyboard.press('ControlOrMeta+z')
          await waitForInputSource(page, deleted)
          await page.keyboard.press(redoKey)
          await waitForInputSource(page, source)
          await page.keyboard.press('ControlOrMeta+z')
          await waitForInputSource(page, deleted)
          await page.keyboard.press('ControlOrMeta+z')
          await waitForInputSource(page, source)
        })
    }
  for (const guard of ['foreign html', 'multiple carets'])
    await t.test('paste guard: ' + guard, async () => {
      const source = note.replace('before', 'before' + crypto.randomUUID())
      const a = [source.slice(0, source.indexOf('\n')), 3]
      const b = ['abc', 1]
      const { app, page, rich } = await openInputFixture(source)
      await pick(page, rich, source, a, b, false)
      const held = await clipboardAfter(app, page, 'c')
      await page.keyboard.press('Delete')
      const deleted = (await acceptedInput(page)).markdown
      const caret = await rich.evaluate((element, multiple) => {
        const view = element.cmTile.root.view
        const caret = view.state.selection.main.head
        if (multiple) {
          // No app command enables multiple selections; configure the fixture.
          const [compartment, access] = [
            ...view.state.config.compartments,
          ].find(
            ([, value]) =>
              Array.isArray(value) &&
              value.length === 2 &&
              value.every(
                (part) => part.facet && typeof part.value === 'boolean',
              ),
          )
          view.dispatch({
            effects: compartment.reconfigure([
              ...access,
              view.state.constructor.allowMultipleSelections.of(true),
            ]),
          })
          const selection = view.state.selection.constructor
          view.dispatch({
            selection: selection.create([
              selection.cursor(caret),
              selection.cursor(view.state.doc.length),
            ]),
          })
          view.focus()
        }
        return caret
      }, guard === 'multiple carets')
      const insert =
        guard === 'foreign html'
          ? '**foreign-' + crypto.randomUUID() + '**'
          : held.text
      await pasteHeld(
        app,
        page,
        {
          text: held.text,
          html:
            guard === 'foreign html'
              ? '<strong>' + insert.slice(2, -2) + '</strong>'
              : null,
        },
        false,
      )
      await waitForAsync(
        page,
        async (deleted) => {
          await window.hibi.flushDocumentChanges()
          return (await window.hibi.getDocument()).markdown !== deleted
        },
        deleted,
      )
      assert.equal(
        (await acceptedInput(page)).markdown,
        deleted.slice(0, caret) +
          insert +
          deleted.slice(caret) +
          (guard === 'multiple carets' ? insert : ''),
      )
    })
  // Away from where the pick was, or once the note changed, a pick's copy
  // pastes as its Markdown.
  for (const what of ['rows', 'into'])
    await t.test(what + ', pasted elsewhere', async () => {
      const [, original, start, end] = shapes.find(([name]) => name === what)
      const source = original.replace(start[0], start[0] + crypto.randomUUID())
      const a = [source.match(new RegExp(start[0] + '[\\w-]*'))[0], start[1]]
      const { app, page, rich } = await openInputFixture(source)
      await pick(page, rich, source, a, end, false)
      const held = await clipboardAfter(app, page, 'c')
      await page.keyboard.press('Delete')
      await waitForAsync(
        page,
        async (source) => {
          await window.hibi.flushDocumentChanges()
          return (await window.hibi.getDocument()).markdown !== source
        },
        source,
      )
      const deleted = (await acceptedInput(page)).markdown
      // rows: the caret moves to the note's end; into: text is added there.
      await rich.evaluate((element, moved) => {
        const view = element.cmTile.root.view
        const end = view.state.doc.length
        view.dispatch(
          moved
            ? { selection: { anchor: end } }
            : { changes: { from: end, insert: '!' } },
        )
      }, what === 'rows')
      await pasteHeld(app, page, held, false)
      const from = picked(source, a, end)[0]
      await waitForInputSource(
        page,
        what === 'rows'
          ? deleted + held.text
          : deleted.slice(0, from) + held.text + deleted.slice(from) + '!',
      )
    })
})

/**
 * The source range a pick from word end `a` to `b` selects. Words are found
 * whole: a random token next to a word can spell another, as `abc…` can `def`.
 */
const picked = (source, a, b) =>
  [a, b].map(
    ([word, offset]) =>
      source.search(new RegExp(`(?<![\\w-])${word}(?![\\w-])`)) + offset,
  )

/** Puts a held copy back on the shared clipboard and pastes it right away. */
async function pasteHeld(app, page, held, menu) {
  await app.evaluate(async ({ clipboard, ClipboardItem }, held) => {
    const formats = {
      'text/plain': new Blob([held.text], { type: 'text/plain' }),
    }
    if (held.html)
      formats['text/html'] = new Blob([held.html], { type: 'text/html' })
    await clipboard.write([new ClipboardItem(formats)])
  }, held)
  if (menu)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.paste(),
    )
  else await page.keyboard.press('ControlOrMeta+v')
}

test('native table input keeps the caret before an escaped literal tail', async (t) => {
  const oracle = inputFixture('multiline', 'cells')
  const { page, rich } = await openInputFixture(oracle.source)
  await selectNativeInputTable(t, page, rich, 'cells', oracle)
  // Several native breaks put the entire escaped entity after the caret.
  await page.keyboard.insertText('a\n\n\n\n\n&amp;')
  assert.deepEqual(await cmCaretText(rich), ['', '&amp;'])
})

test('a native table pick keeps the shared input guards', {
  timeout: 60000,
}, async (t) => {
  const documentView = `document.querySelector('.rich-pane [aria-label="Document editor"]').cmTile.root.view`
  let page
  t.afterEach((t) => reportFailure(t, page, documentView))
  for (const guard of [
    'readonly',
    'composing event',
    'foreign target',
    'multiple ranges',
  ]) {
    for (const kind of ['beforeinput', 'keypress']) {
      await t.test(guard + ': ' + kind, async (t) => {
        const oracle = inputFixture('multiline', 'into a table')
        const launched = await openInputFixture(oracle.source)
        page = launched.page
        const { rich } = launched
        await recordEvents(page, documentView)
        await rich.focus()
        await selectNativeInputTable(t, page, rich, 'into a table', oracle)
        const setup = await rich.evaluate((element, guard) => {
          const view = element.cmTile.root.view
          if (guard === 'readonly') {
            const [compartment, access] = [
              ...view.state.config.compartments,
            ].find(
              ([, value]) =>
                Array.isArray(value) &&
                value.length === 2 &&
                value.every(
                  (part) => part.facet && typeof part.value === 'boolean',
                ),
            )
            view.dispatch({
              effects: compartment.reconfigure(
                access.map((part) => part.facet.of(!part.value)),
              ),
            })
          } else if (guard === 'multiple ranges') {
            const [compartment, access] = [
              ...view.state.config.compartments,
            ].find(
              ([, value]) =>
                Array.isArray(value) &&
                value.length === 2 &&
                value.every(
                  (part) => part.facet && typeof part.value === 'boolean',
                ),
            )
            view.dispatch({
              effects: compartment.reconfigure([
                ...access,
                view.state.constructor.allowMultipleSelections.of(true),
              ]),
            })
            const selection = view.state.selection.constructor
            const { anchor, head } = view.state.selection.main
            view.dispatch({
              selection: selection.create(
                [
                  selection.range(anchor, head),
                  selection.cursor(view.state.doc.length),
                ],
                0,
              ),
              userEvent: 'select',
              scrollIntoView: true,
            })
          }
          return {
            readonly: view.state.readOnly,
            composing: view.composing,
            ranges: view.state.selection.ranges.map((range) => [
              range.anchor,
              range.head,
            ]),
          }
        }, guard)
        assert.equal(setup.readonly, guard === 'readonly')
        assert.equal(setup.composing, false)
        assert.equal(setup.ranges.length, guard === 'multiple ranges' ? 2 : 1)
        const before = await acceptedInput(page)
        await inputWorkProbe(rich)
        const input = (echo) =>
          rich.evaluate(
            async (element, { guard, kind, echo }) => {
              const target =
                guard === 'foreign target'
                  ? element.querySelector('.cm-line')
                  : element
              const init = {
                bubbles: true,
                cancelable: true,
                isComposing: guard === 'composing event',
              }
              const event =
                kind === 'beforeinput'
                  ? new InputEvent(kind, {
                      ...init,
                      inputType: 'insertText',
                      data: 'Q',
                    })
                  : new KeyboardEvent(kind, { ...init, key: 'Q' })
              target.dispatchEvent(event)
              // The same native range can echo back in the other direction
              // before CodeMirror's next measure. No text in the page has changed.
              if (echo) {
                const selection = getSelection()
                const { anchorNode, anchorOffset, focusNode, focusOffset } =
                  selection
                selection.setBaseAndExtent(
                  focusNode,
                  focusOffset,
                  anchorNode,
                  anchorOffset,
                )
              }
              // The view's next measure reads the page's selection, which the
              // pick shows, even in the moment after text input it did not take.
              element.cmTile.root.view.requestMeasure()
              await new Promise(requestAnimationFrame)
              return event.isComposing
            },
            { guard, kind, echo },
          )
        const composing = await input(false)
        assert.equal(composing, guard === 'composing event')
        const after = await acceptedInput(page)
        if (
          after.markdown !== before.markdown ||
          after.contentVersion !== before.contentVersion
        )
          t.diagnostic(
            JSON.stringify({
              before: {
                markdown: before.markdown,
                version: before.contentVersion,
              },
              after: {
                markdown: after.markdown,
                version: after.contentVersion,
              },
              work: await page.evaluate(() => ({
                changes: window.cmInputWork.changes,
                inputs: window.cmInputWork.inputs,
              })),
            }),
          )
        assert.equal(after.markdown, before.markdown)
        assert.equal(after.contentVersion, before.contentVersion)
        assert.deepEqual(
          await rich.evaluate((element) =>
            element.cmTile.root.view.state.selection.ranges.map((range) => [
              range.anchor,
              range.head,
            ]),
          ),
          setup.ranges,
        )
        // Declined text must not arm CodeMirror's next DOM read either.
        if (kind === 'beforeinput') {
          await withHeldClock(page, () => input(true))
          const echoed = await acceptedInput(page)
          assert.equal(echoed.markdown, before.markdown)
          assert.equal(echoed.contentVersion, before.contentVersion)
        }
        const work = await page.evaluate(() => window.cmInputWork)
        assert.equal(work.changes, 0)
        assert.deepEqual(work.inputs, [])
      })
    }
  }
})

test('multi-line text input reaches source view in one edit, without native paragraph steps', {
  timeout: 60000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-source-lines-'))
  const app = await launchBenchmarkApp(profile)
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await waitForEditor(page)
  await switchToSource(app, page)
  const source = page.getByRole('textbox', { name: /markdown editor/i })
  await page.evaluate(() => {
    const probe = { added: 0, prevented: [], inputs: [] }
    window.sourceLineInput = probe
    new MutationObserver((records) => {
      for (const record of records) probe.added += record.addedNodes.length
    }).observe(document.querySelector('.source-pane .cm-content'), {
      childList: true,
      subtree: true,
    })
    window.addEventListener('beforeinput', (event) =>
      probe.prevented.push(event.defaultPrevented),
    )
    window.addEventListener('input', (event) =>
      probe.inputs.push(event.inputType),
    )
  })
  const insert = async (text) => {
    await source.press('ControlOrMeta+a')
    await page.evaluate(() => {
      window.sourceLineInput.added = 0
      window.sourceLineInput.prevented = []
      window.sourceLineInput.inputs = []
    })
    await page.keyboard.insertText(text)
    await waitForAsync(
      page,
      async (text) => (await window.hibi.getDocument()).markdown === text,
      text,
    )
    return page.evaluate(async () => {
      await new Promise(requestAnimationFrame)
      const view = document.querySelector('.source-pane .cm-content').cmTile
        .root.view
      return {
        ...window.sourceLineInput,
        text: view.state.doc.toString(),
        head: view.state.selection.main.head,
      }
    })
  }
  const paragraphs = (count) =>
    Array.from({ length: count }, (_, index) => `line ${index}`).join('\n\n')
  const small = await insert(paragraphs(100))
  const large = await insert(paragraphs(1000))
  const added = JSON.stringify({ small: small.added, large: large.added })
  for (const [result, text] of [
    [small, paragraphs(100)],
    [large, paragraphs(1000)],
  ]) {
    assert.deepEqual(result.prevented, [true], added)
    // The typing signal still arrives, as it would from the browser.
    assert.deepEqual(result.inputs, ['insertText'])
    assert.equal(result.text, text)
    assert.equal(result.head, text.length)
  }
  // The editor renders its viewport once instead of the browser adding a
  // block per line break, so the work no longer grows with the paragraphs.
  assert.ok(large.added < 1000 && large.added < small.added * 2, added)
  const plain = await insert('one line')
  assert.deepEqual([plain.prevented, plain.text], [[false], 'one line'])
})

test('source input handlers see multi-line text input with normalized line breaks', {
  timeout: 60000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-source-line-handler-'))
  const addon = join(profile, 'installed-addons', 'upper-input')
  await mkdir(addon, { recursive: true })
  await writeFile(
    join(addon, 'hibi-addon.json'),
    JSON.stringify({
      id: 'upper-input',
      name: 'Upper input',
      description: 'Consuming source input handler fixture',
      kind: 'extension',
      apiVersion: 3,
      version: '1.0.0',
      authors: [{ displayName: 'Test' }],
      capabilities: ['source'],
      entry: 'index.js',
    }),
  )
  await writeFile(
    join(addon, '.hibi-install.json'),
    JSON.stringify({
      hash: 'a'.repeat(64),
      files: ['hibi-addon.json', 'index.js'],
      source: 'local',
    }),
  )
  await writeFile(
    join(addon, 'index.js'),
    `export default sdk => ({ start(context) {
      window.upperInput = []
      window.upperHandler = (view, from, to, text) => {
        if (!/[\\r\\n]/.test(text)) return false
        window.upperInput.push(text)
        view.dispatch({ changes: { from, to, insert: text.toUpperCase() },
          selection: { anchor: from + text.length } })
        return true
      }
      context.editor.registerSource({ id: 'upper', create: () =>
        sdk.codeMirror.view.EditorView.inputHandler.of(window.upperHandler) })
    }})`,
  )
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify({ 'upper-input': true }),
  )
  const app = await launchBenchmarkApp(profile)
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await waitForEditor(page)
  await switchToSource(app, page)
  await page.waitForFunction(() => {
    const view = document.querySelector('.source-pane .cm-content')?.cmTile.root
      .view
    return (
      view?.contentDOM.isContentEditable &&
      view.state
        .facet(view.constructor.inputHandler)
        .includes(window.upperHandler)
    )
  })
  const source = page.getByRole('textbox', { name: /markdown editor/i })
  for (const [input, expected] of [
    ['a\r\nb', 'A\nB'],
    ['c\rd', 'C\nD'],
  ]) {
    await source.press('ControlOrMeta+a')
    await page.keyboard.insertText(input)
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      expected,
    )
    const view = await page.evaluate(() => {
      const view = document.querySelector('.source-pane .cm-content').cmTile
        .root.view
      return {
        text: view.state.doc.toString(),
        head: view.state.selection.main.head,
        seen: window.upperInput.at(-1),
      }
    })
    assert.deepEqual(view, {
      text: expected,
      head: 3,
      seen: expected.toLowerCase(),
    })
  }
})

const toolbarSelectionCases = [
  ['heading', 'Title'],
  ['plain text', 'plain'],
  ['bold text', 'bold'],
  ['italic selection', 'italic', 0, 6],
  ['mixed selection', 'plain', 0, 14],
  ['inline code', 'code'],
  ['link', 'link'],
  ['first list item', 'one'],
  ['second list item', 'two'],
  ['nested list item', 'nested'],
  ['numbered list', 'second'],
  ['checklist', 'task'],
  ['quote', 'quote'],
  ['code block', 'const'],
  ['table cell', 'cell'],
]

async function launchInputFixture(t, source, counted = false) {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-input-parity-'))
  const file = join(profile, counted ? 'input.countmd' : 'input.md')
  await writeFile(file, source)
  if (counted) {
    const folder = join(profile, 'installed-addons', 'counted-format')
    await mkdir(folder, { recursive: true })
    await writeFile(
      join(folder, 'hibi-addon.json'),
      JSON.stringify({
        id: 'counted-format',
        name: 'Counted format',
        description: 'Count toolbar inspections',
        kind: 'extension',
        apiVersion: 3,
        version: '1.0.0',
        capabilities: ['source'],
        authors: [{ displayName: 'Test' }],
        fileExtensions: ['countmd'],
        entry: 'index.js',
      }),
    )
    await writeFile(
      join(folder, '.hibi-install.json'),
      JSON.stringify({
        hash: 'a'.repeat(64),
        files: ['hibi-addon.json', 'index.js'],
        source: 'local',
      }),
    )
    await writeFile(
      join(folder, 'index.js'),
      'export default () => ({ start(context) {' +
        'window.countedFormatChecks = [];' +
        'context.editor.registerDocumentFormat({' +
        'id:"counted",name:"Counted Markdown",extensions:["countmd"],editing:"markdown",' +
        'views:["normal","side-by-side","markdown"],Preview(){return null},formatting:{' +
        'actions:["bold","italic","strike","inline-code","subscript","subtext","paragraph",' +
        '"heading-1","heading-2","heading-3","heading-4","heading-5","heading-6",' +
        '"bullet-list","numbered-list","checklist","quote","code-block","divider","hard-break","link","unlink","image","table"],' +
        'apply(){return null},isActive(id){window.countedFormatChecks.push(id);return false}' +
        '}}); }});',
    )
    await writeFile(
      join(profile, 'addons.json'),
      JSON.stringify({ 'counted-format': true }),
    )
  }
  const app = await electron.launch({
    args: [resolve('.'), '--user-data-dir=' + profile],
  })
  let cdp
  let closed = false
  const close = async () => {
    if (!closed) {
      closed = true
      await cdp?.detach()
      await app.close()
    }
  }
  t.after(async () => {
    await close()
    await rm(profile, { recursive: true, force: true })
  })
  await app.evaluate(({ dialog }, file) => {
    dialog.showMessageBox = async () => ({ response: 1 })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, file)
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  await waitForFormattedEditor(app, page)
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await openInDocumentEditor(app, page, async () => {
    await clickMenu(app, 'Open…')
    await waitForAsync(
      page,
      async (name) => (await window.hibi.getDocument()).name === name,
      counted ? 'input.countmd' : 'input.md',
    )
  })
  const rich = page.getByRole('textbox', {
    name: 'Document editor',
    exact: true,
  })
  return { app, page, rich, file, close }
}

let sharedInputApp,
  sharedInputCases = 0
// A launch that fails still leaves an app, and the next case launches another.
const closeSharedInputApps = []
after(() => Promise.all(closeSharedInputApps.map((close) => close())), {
  timeout: 30000,
})

/** The fixture in the one app these cases share, as a new tab of its own. */
async function openInputFixture(source) {
  sharedInputApp ??= await launchInputFixture(
    { after: (close) => closeSharedInputApps.push(close) },
    '',
  )
  const { app, page, rich, file } = sharedInputApp
  const name = `case-${++sharedInputCases}.md`
  const path = join(dirname(file), name)
  await writeFile(path, source)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    })
  }, path)
  await openInDocumentEditor(app, page, async () => {
    await clickMenu(app, 'Open…')
    await waitForAsync(
      page,
      async (name) => (await window.hibi.getDocument()).name === name,
      name,
    )
  })
  return { app, page, rich }
}

// Compare rendered Markdown meaning, not table padding or escape/entity spelling.
// Empty paragraphs, block kinds, list starts/nesting/checks, marks and destinations remain observable.
function inputOutcome(source) {
  const inline = (tokens, inCell = false) => {
    const result = []
    for (const token of tokens) {
      let value
      if (inCell && token.type === 'html' && /^<br\s*\/?>$/i.test(token.text))
        value = ['break']
      else if (['text', 'escape', 'html'].includes(token.type)) {
        if (token.tokens) {
          for (const part of inline(token.tokens, inCell)) {
            if (part[0] === 'text' && result.at(-1)?.[0] === 'text')
              result.at(-1)[1] += part[1]
            else result.push(part)
          }
          continue
        }
        // Prose soft breaks flow as spaces; raw HTML stays literal.
        value = [
          'text',
          decodeHTML(
            token.type === 'text' && !inCell
              ? token.raw.replace(/\n/g, ' ')
              : token.text,
          ),
        ]
      } else if (token.type === 'codespan') value = ['code', token.text]
      else if (token.type === 'br') value = ['break']
      else if (['strong', 'em', 'del'].includes(token.type))
        value = [token.type, inline(token.tokens, inCell)]
      else if (token.type === 'link' || token.type === 'image')
        value = [
          token.type,
          token.href,
          token.title ?? '',
          inline(token.tokens, inCell),
        ]
      else assert.fail('unhandled input outcome token: ' + token.type)
      if (value[0] === 'text' && result.at(-1)?.[0] === 'text')
        result.at(-1)[1] += value[1]
      else result.push(value)
    }
    return result
  }
  const blocks = (tokens) =>
    tokens.flatMap((token) => {
      // Marked 18 emits this child too; the list item below retains exact checked state.
      if (token.type === 'checkbox') return []
      if (token.type === 'space') {
        // Three or four source LFs both display one empty paragraph; exact source cases stay exact below.
        return Array.from(
          {
            length: Math.max(
              0,
              Math.floor((token.raw.split('\n').length - 2) / 2),
            ),
          },
          () => ['paragraph', []],
        )
      }
      if (token.type === 'paragraph' || token.type === 'text')
        return [['paragraph', inline(token.tokens ?? [token])]]
      if (token.type === 'heading')
        return [['heading', token.depth, inline(token.tokens)]]
      if (token.type === 'code')
        return [['code-block', token.lang ?? '', token.text]]
      if (token.type === 'blockquote') return [['quote', blocks(token.tokens)]]
      if (token.type === 'list')
        return [
          [
            'list',
            token.ordered ? token.start : null,
            token.items.map((item) => [
              item.task ? Boolean(item.checked) : null,
              blocks(item.tokens),
            ]),
            // Every item's number, not only the start the list renders from.
            token.ordered
              ? token.items.map((item) => Number(/\d+/.exec(item.raw)[0]))
              : null,
          ],
        ]
      if (token.type === 'table')
        return [
          [
            'table',
            token.align,
            token.header.map((cell) => inline(cell.tokens, true)),
            token.rows.map((row) =>
              row.map((cell) => inline(cell.tokens, true)),
            ),
          ],
        ]
      if (token.type === 'html')
        return [['paragraph', [['text', token.text.trimEnd()]]]]
      if (token.type === 'hr') return [['divider']]
      return assert.fail('unhandled input outcome block: ' + token.type)
    })
  return blocks(marked.lexer(source, { gfm: true }))
}

test('cm outcome projection keeps task state, prose breaks and literal text', () => {
  assert.deepEqual(inputOutcome('one\ntwo'), inputOutcome('one two'))
  assert.deepEqual(inputOutcome('one&#10;\ntwo'), [
    ['paragraph', [['text', 'one\n two']]],
  ])
  assert.notDeepEqual(inputOutcome('one\ntwo'), inputOutcome('one\n\ntwo'))
  assert.notDeepEqual(
    inputOutcome('one\n\ntwo'),
    inputOutcome('one\n\n\n\ntwo'),
  )
  assert.notDeepEqual(inputOutcome('9. a\n10. b'), inputOutcome('9. a\n9. b'))
  assert.deepEqual(inputOutcome('~~~\none\ntwo\n~~~'), [
    ['code-block', '', 'one\ntwo'],
  ])
  for (const literal of [
    '<div>\none\ntwo\n</div>',
    'before <span title="one\ntwo">text</span>',
  ])
    assert.deepEqual(inputOutcome(literal), [
      ['paragraph', [['text', literal]]],
    ])
  assert.deepEqual(inputOutcome('one  \ntwo'), [
    ['paragraph', [['text', 'one'], ['break'], ['text', 'two']]],
  ])
  assert.deepEqual(
    inputOutcome('| h |\n| --- |\n| one<br><BR />two |')[0][3][0][0],
    [['text', 'one'], ['break'], ['break'], ['text', 'two']],
  )
  for (const [state, checked] of [
    [' ', false],
    ['x', true],
  ])
    assert.deepEqual(inputOutcome('- [' + state + '] item')[0][2][0], [
      checked,
      [['paragraph', [['text', 'item']]]],
    ])
})

async function inputWorkProbe(rich) {
  await rich.evaluate((element) => {
    const view = element.cmTile.root.view
    window.cmInputWork = {
      changes: 0,
      inserted: 0,
      removed: 0,
      added: 0,
      maps: 0,
      mapped: 0,
      prevented: [],
      beforeinput: [],
      inputs: [],
      batches: [],
    }
    const mapping = Object.getPrototypeOf(
      Object.getPrototypeOf(view.state.changes([])),
    )
    window.originalMapPos ??= mapping.mapPos
    const map = window.originalMapPos
    mapping.mapPos = function (...args) {
      window.cmInputWork.maps++
      this.iterChangedRanges(() => window.cmInputWork.mapped++, true)
      this.iterGaps(() => window.cmInputWork.mapped++)
      return map.apply(this, args)
    }
    const update = view.update.bind(view)
    view.update = (transactions) => {
      // Each batch as the source session reads it: its last transaction's
      // public time and user event, and whether it edits or only selects.
      const last = transactions.at(-1)
      if (last)
        window.cmInputWork.batches.push({
          time: last.annotation(last.constructor.time),
          typing: /^(input\.type|delete\.(backward|forward))(\.|$)/.test(
            last.annotation(last.constructor.userEvent) ?? '',
          ),
          changed: transactions.some((transaction) => transaction.docChanged),
          selection: transactions.some((transaction) => transaction.selection),
        })
      for (const transaction of transactions)
        if (transaction.docChanged) {
          window.cmInputWork.changes++
          transaction.changes.iterChanges(
            (from, to, _fromB, _toB, inserted) => {
              window.cmInputWork.inserted += inserted.length
              window.cmInputWork.removed += to - from
            },
          )
        }
      return update(transactions)
    }
    element.addEventListener('beforeinput', (event) => {
      window.cmInputWork.prevented.push(event.defaultPrevented)
      window.cmInputWork.beforeinput.push({
        owner: event.target.closest('.cm-content')?.getAttribute('aria-label'),
        type: event.inputType,
        data: event.data,
      })
    })
    element.addEventListener('input', (event) =>
      window.cmInputWork.inputs.push({
        type: event.inputType,
        data: event.data,
      }),
    )
    window.cmInputObserver?.disconnect()
    window.cmInputObserver = new MutationObserver((records) => {
      for (const record of records)
        window.cmInputWork.added += record.addedNodes.length
    })
    window.cmInputObserver.observe(element, { childList: true, subtree: true })
  })
}

const acceptedInput = (page) =>
  page.evaluate(async () => {
    await window.hibi.flushDocumentChanges()
    return window.hibi.getDocument()
  })

const waitForInputSource = (page, markdown) =>
  waitForAsync(
    page,
    async (markdown) => {
      await window.hibi.flushDocumentChanges()
      return (await window.hibi.getDocument()).markdown === markdown
    },
    markdown,
  )

const cmCaretText = (rich) =>
  rich.evaluate((element) => {
    const selection = getSelection()
    if (!selection?.rangeCount || !element.contains(selection.focusNode))
      return null
    const node =
      selection.focusNode.nodeType === Node.ELEMENT_NODE
        ? selection.focusNode
        : selection.focusNode.parentElement
    const line = node.closest('.cm-line')
    if (!line) return null
    const inCell = !!line.closest('.hibi-lp-cell-editor')
    const plain = (range) => {
      const fragment = range.cloneContents()
      if (inCell)
        for (const br of fragment.querySelectorAll('br')) br.replaceWith('\n')
      for (const marker of fragment.querySelectorAll(
        '.hibi-lp-marker, .cm-placeholder, [aria-hidden="true"]',
      ))
        marker.remove()
      return fragment.textContent
    }
    const before = document.createRange(),
      after = document.createRange()
    before.selectNodeContents(line)
    before.setEnd(selection.focusNode, selection.focusOffset)
    after.selectNodeContents(line)
    after.setStart(selection.focusNode, selection.focusOffset)
    const text = [plain(before), plain(after)]
    // A cell's one physical source line displays <br> widgets as separate visual lines.
    return inCell ? [text[0].split('\n').at(-1), text[1].split('\n')[0]] : text
  })

// Accepted differences (formatted-engine-gaps.md): the rich editor kept these
// browser results, which the formatted view does not repeat.
const formattedInputOutcomes = {
  'block kinds': { markdown: 'aX\n\nYd', caret: ['Y', 'd'] },
  task: { caret: ['b', ''] },
  'nested list end': { markdown: '- x\n  - ya\n- b' },
}

async function selectNativeInputTable(
  t,
  page,
  rich,
  what,
  oracle,
  reverse = false,
) {
  const points = oracle.pick ?? [
    [what === 'cells' ? 'a' : 'ab', what === 'cells' ? 0 : 1, what === 'cells'],
    [what === 'cells' ? 'd' : 'cd', 1, true],
  ]
  // The shipped table widget owns a real cell editor. Let its normal selection bridge focus it.
  await rich.evaluate(
    (element, head) =>
      element.cmTile.root.view.dispatch({
        selection: { anchor: head },
        scrollIntoView: true,
      }),
    oracle.cell ?? (what === 'cell' ? oracle.from : oracle.to),
  )
  await page.getByRole('textbox', { name: 'Table cell', exact: true }).waitFor()
  await page.waitForFunction(
    () =>
      document.activeElement?.getAttribute('aria-label') === 'Table cell' &&
      document.activeElement.isContentEditable,
  )
  if (what === 'cell') return

  // Native browser selection crosses the rendered cells, or the paragraph and active cell.
  // Do not replace it with a raw Markdown splice when this selection is unsupported.
  const rendered = await rich.evaluate(
    (element, { points, reverse }) => {
      const find = ([word, offset, inCell]) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (
            node.data.trim() === word &&
            Boolean(node.parentElement.closest('td, th')) === inCell
          )
            return [node, node.data.indexOf(word) + offset]
        }
        return null
      }
      const anchor = find(points[0]),
        head = find(points[1])
      if (!anchor || !head) return false
      getSelection().setBaseAndExtent(
        ...(reverse ? head : anchor),
        ...(reverse ? anchor : head),
      )
      document.dispatchEvent(new Event('selectionchange'))
      return true
    },
    { points, reverse },
  )
  await t.test(
    'native table selection retains both historical source endpoints',
    async () => {
      assert.equal(
        rendered,
        true,
        'rendered paragraph/cell endpoints must exist',
      )
      const expected = {
        from: oracle.from,
        to: oracle.to,
        text: oracle.text ?? (what === 'cells' ? 'abcd' : 'bc'),
        anchorInCell: points[reverse ? 1 : 0][2],
        focusInCell: points[reverse ? 0 : 1][2],
      }
      const snapshot = (element) => {
        const { from, to } = element.cmTile.root.view.state.selection.main
        const selection = getSelection()
        const inCell = (node) =>
          !!(
            node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement
          )?.closest('td, th')
        return {
          from,
          to,
          text: selection?.toString().replace(/\s/g, '') ?? '',
          anchorInCell: inCell(selection?.anchorNode),
          focusInCell: inCell(selection?.focusNode),
        }
      }
      try {
        await page.waitForFunction((expected) => {
          const element = document.querySelector(
            '.rich-pane [aria-label="Document editor"]',
          )
          const { from, to } = element.cmTile.root.view.state.selection.main
          return (
            from === expected.from &&
            to === expected.to &&
            getSelection()?.toString().replace(/\s/g, '') === expected.text
          )
        }, expected)
      } catch {
        assert.deepEqual(await rich.evaluate(snapshot), expected)
      }
      assert.deepEqual(await rich.evaluate(snapshot), expected)
    },
  )
}

test('the CM multiline corpus retains all thirty historical fixture names', () => {
  assert.equal(multilineInputCases.length, 30)
  assert.equal(new Set(multilineInputCases.map(([name]) => name)).size, 30)
})

for (const [what, text, select] of multilineInputCases) {
  test('native multiline ' +
    what +
    ' retains the historical user outcome and one-edit history', {
    timeout: 60000,
  }, async (t) => {
    // The frozen record holds the removed native editor's user outcome.
    const oracle = inputFixture('multiline', what)
    const tableInput = ['cell', 'cells', 'into a table'].includes(what)
    const { app, page, rich } = await openInputFixture(oracle.source)
    const { from, to } = oracle
    await rich.focus()
    if (tableInput) await selectNativeInputTable(t, page, rich, what, oracle)
    else if (select === 'all') await rich.press('ControlOrMeta+a')
    else
      await rich.evaluate(
        (element, { from, to }) =>
          element.cmTile.root.view.dispatch({
            selection: { anchor: from, head: to },
            scrollIntoView: true,
          }),
        { from, to },
      )
    if (select === 'bold') {
      await page
        .locator('.editor-toolbar [data-toolbar-id="format.bold"]')
        .click()
      await rich.focus()
    }
    const before = await acceptedInput(page)
    await inputWorkProbe(rich)
    const inputOwner = await page.evaluate(() =>
      document.activeElement?.getAttribute('aria-label'),
    )
    await page.keyboard.insertText(text)
    const actual = await acceptedInput(page)
    const work = await page.evaluate(() => window.cmInputWork)
    const normalized = text.replace(/\r\n?|\n/g, '\n')
    const expected =
      formattedInputOutcomes[what]?.markdown ?? oracle.result.markdown
    const expectedCaret =
      formattedInputOutcomes[what]?.caret ?? oracle.result.caret
    await t.test(
      'formatted structure and marks preserve the historical browser outcome',
      () => {
        assert.deepEqual(inputOutcome(actual.markdown), inputOutcome(expected))
      },
    )
    if (tableInput) {
      await t.test(
        'native table input preserves the historical rendered cells',
        async () => {
          const expectedCells = {
            cell: [
              ['', ''],
              ['aone\n\ntwo', 'b'],
              ['c', 'd'],
            ],
            cells: [
              ['', ''],
              ['a', 'b'],
              ['c', 'one\ntwo'],
            ],
            'into a table': [[''], ['d']],
          }[what]
          const cells = await rich.evaluate((element) =>
            [...(element.querySelector('table')?.rows ?? [])]
              .filter((row) => row.getAttribute('aria-hidden') !== 'true')
              .map((row) =>
                [...row.cells].map((cell) => {
                  const visible = cell.firstElementChild.cloneNode(true)
                  for (const br of visible.querySelectorAll('br'))
                    br.replaceWith('\n')
                  for (const marker of visible.querySelectorAll(
                    '.hibi-lp-marker, .cm-placeholder, .cm-widgetBuffer, [aria-hidden="true"]',
                  ))
                    marker.remove()
                  return visible.textContent.replace(/\n+$/, '')
                }),
              ),
          )
          assert.deepEqual(cells, expectedCells)
        },
      )
    }
    await t.test(
      'accepted canonical source equals the native document',
      async () => {
        assert.equal(actual.tabId, before.tabId)
        assert.equal(
          actual.markdown,
          await rich.evaluate((element) =>
            element.cmTile.root.view.state.doc.toString(),
          ),
        )
      },
    )
    await t.test(
      'one beforeinput receipt identifies its native editing owner',
      () => {
        assert.ok(['Document editor', 'Table cell'].includes(inputOwner))
        assert.deepEqual(work.beforeinput, [
          { owner: inputOwner, type: 'insertText', data: text },
        ])
      },
    )
    // The nested cell owns native input; only the main editor uses SourceEditor's newline interception.
    if (inputOwner === 'Document editor')
      await t.test(
        'the main editor retains its native cancellation contract',
        () => {
          assert.deepEqual(work.prevented, [/[\r\n]/.test(text)])
        },
      )
    await t.test('one native input signal retains the inserted text', () => {
      assert.deepEqual(work.inputs, [{ type: 'insertText', data: text }])
    })
    await t.test(
      'one accepted source edit advances the content version once',
      () => {
        assert.equal(work.changes, 1)
        assert.equal(actual.contentVersion, before.contentVersion + 1)
      },
    )
    await t.test(
      'the native caret follows the inserted text and keeps its tail',
      async () => {
        const caret = await cmCaretText(rich)
        assert.ok(caret)
        assert.equal(caret[1], expectedCaret[1])
        const last = normalized.split('\n').at(-1)
        assert.ok(
          what === 'code'
            ? caret[0].endsWith(last)
            : caret[0] === expectedCaret[0],
          JSON.stringify(caret),
        )
      },
    )
    await t.test(
      'native undo and redo restore the accepted source exactly',
      async () => {
        await pressShortcut(
          app,
          process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
        )
        await waitForInputSource(page, before.markdown)
        await pressShortcut(
          app,
          process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
        )
        await waitForInputSource(page, actual.markdown)
      },
    )
  })
}

test('native multiline input at the only empty list item retains the following paragraph', {
  timeout: 60000,
}, async (t) => {
  const oracle = inputFixture('special', 'empty-list-exit')
  const { app, page, rich } = await launchInputFixture(t, oracle.source)
  await rich.focus()
  await rich.evaluate(
    (element, from) =>
      element.cmTile.root.view.dispatch({ selection: { anchor: from } }),
    oracle.from,
  )
  await page.keyboard.insertText('\nb')
  const actual = await acceptedInput(page)
  await t.test('native input exits the empty list', () => {
    assert.equal(actual.markdown, 'b\n\nz')
  })
  await t.test('the native caret follows the inserted text', async () => {
    assert.deepEqual(await cmCaretText(rich), ['b', ''])
  })
  await t.test('native undo restores the original source', async () => {
    await pressShortcut(
      app,
      process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
    )
    await waitForInputSource(page, oracle.source)
  })
})

for (const hiddenSource of [false, true]) {
  test('native typing defers and coalesces toolbar inspections' +
    (hiddenSource ? ' after a source visit' : ''), {
    timeout: 60000,
  }, async (t) => {
    const { app, page, rich } = await launchInputFixture(t, '', true)
    await page.waitForFunction(() => Array.isArray(window.countedFormatChecks))
    if (hiddenSource) {
      await page
        .getByRole('button', { name: 'Source view', exact: true })
        .click()
      await waitForDocumentEditor(app, page, { name: 'Markdown editor' })
      await page.getByRole('button', { name: 'normal', exact: true }).click()
      await waitForDocumentEditor(app, page)
    }
    await rich.focus()
    await inputWorkProbe(rich)
    const expectedChecks = await page.evaluate(async (hiddenSource) => {
      const frames = new Map()
      let next = 0
      const request = window.requestAnimationFrame.bind(window)
      const cancel = window.cancelAnimationFrame.bind(window)
      window.requestAnimationFrame = (callback) => {
        frames.set(--next, callback)
        return next
      }
      window.cancelAnimationFrame = (id) =>
        id < 0 ? frames.delete(id) : cancel(id)
      // Hold new frames before draining those already scheduled, so a setup
      // update cannot post another toolbar inspection behind the drain.
      await new Promise((resolve) => {
        const drained = new MessageChannel()
        drained.port1.onmessage = () => {
          drained.port1.close()
          drained.port2.close()
          resolve()
        }
        request(() => drained.port2.postMessage(null))
      })
      window.countedFormatChecks = []
      window.hiddenInputUpdates = 0
      // Each toolbar refresh inspects every action in one task. A refresh
      // after an update that changes no text, such as completion results that
      // arrive once typing pauses, is that update's, not the typing's.
      window.formatRounds = []
      let round = null,
        other = false
      const checks = window.countedFormatChecks
      checks.push = (...ids) => {
        if (!round) {
          round = { ids: [], other }
          other = false
          window.formatRounds.push(round)
          queueMicrotask(() => {
            round = null
          })
        }
        round.ids.push(...ids)
        return Array.prototype.push.apply(checks, ids)
      }
      for (const content of document.querySelectorAll('.cm-content')) {
        const view = content.cmTile.root.view
        const update = view.update.bind(view)
        view.update = (transactions) => {
          if (transactions.every((transaction) => !transaction.docChanged))
            other = true
          return update(transactions)
        }
      }
      if (hiddenSource) {
        const view = document.querySelector('.source-pane .cm-content').cmTile
          .root.view
        const update = view.update.bind(view)
        view.update = (transactions) => {
          if (transactions.some((transaction) => transaction.docChanged))
            window.hiddenInputUpdates++
          return update(transactions)
        }
      }
      const now = Date.now,
        typingTime = now()
      Date.now = () => typingTime
      window.releaseInputFrames = () => {
        Date.now = now
        window.requestAnimationFrame = request
        window.cancelAnimationFrame = cancel
        delete window.releaseInputFrames
        return new Promise((resolve) =>
          request((time) => {
            for (const callback of frames.values()) callback(time)
            window.firstInputFrameChecks = window.countedFormatChecks.length
            resolve()
          }),
        )
      }
      return [
        ...document.querySelectorAll(
          '.editor-toolbar [data-toolbar-id^="format."]',
        ),
      ].filter(
        (button) =>
          button.hasAttribute('aria-pressed') ||
          button.hasAttribute('aria-checked'),
      ).length
    }, hiddenSource)
    let immediate
    try {
      await page.keyboard.type('hello')
      const document = await acceptedInput(page)
      immediate = await page.evaluate(
        (document) => ({
          checks: window.countedFormatChecks.length,
          hidden: window.hiddenInputUpdates,
          text: document.markdown,
          changes: window.cmInputWork.changes,
        }),
        document,
      )
    } finally {
      await page.evaluate(() => window.releaseInputFrames())
    }
    await t.test(
      'native text and persistence do not wait for a formatting frame',
      () => {
        assert.deepEqual(immediate, {
          checks: 0,
          hidden: 0,
          text: 'hello',
          changes: 5,
        })
        assert.ok(expectedChecks > 0)
      },
    )
    await page.waitForFunction(() => window.countedFormatChecks.length > 0)
    await t.test(
      'one inspection per active action runs after paint',
      async () => {
        const result = await page.evaluate(() => ({
          inFrame: window.firstInputFrameChecks,
          rounds: window.formatRounds,
          hidden: window.hiddenInputUpdates,
        }))
        // API 2's counted Markdown format measures CM inspection work; PM can()/mapping counters remain above.
        assert.equal(result.inFrame, 0)
        const [typing, ...later] = result.rounds
        assert.equal(typing.ids.length, expectedChecks)
        assert.equal(new Set(typing.ids).size, expectedChecks)
        // The typing scheduled no other refresh.
        assert.ok(
          later.every((round) => round.other),
          JSON.stringify(later),
        )
        assert.equal(result.hidden, 0)
      },
    )
    await t.test('native history keeps the typing group intact', async () => {
      await pressShortcut(
        app,
        process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
      )
      await waitForInputSource(page, '')
      await pressShortcut(
        app,
        process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
      )
      await waitForInputSource(page, 'hello')
    })
    if (hiddenSource) {
      await page
        .getByRole('button', { name: 'Source view', exact: true })
        .click()
      await waitForDocumentEditor(app, page, { name: 'Markdown editor' })
      assert.equal(
        await page
          .locator('.source-pane .cm-content')
          .evaluate((element) => element.cmTile.root.view.state.doc.toString()),
        'hello',
      )
      assert.equal((await acceptedInput(page)).markdown, 'hello')
    }
  })
}

for (const all of [false, true]) {
  test('multiline native work stays linear into ' +
    (all ? 'select-all' : 'an empty paragraph'), {
    timeout: 60000,
  }, async (t) => {
    const counts = []
    for (const lines of [500, 1000]) {
      const quote = String.fromCharCode(96)
      const text = Array.from(
        { length: lines },
        (_, i) => 'line **' + i + '** _' + i + '_ ' + quote + i + quote,
      ).join('\n')
      const oracle = inputFixture(
        'linear',
        (all ? 'all' : 'empty') + ':' + lines,
      )
      const fixture = await launchInputFixture(t, oracle.source)
      const { app, page, rich } = fixture
      await rich.focus()
      if (all) await rich.press('ControlOrMeta+a')
      else
        await rich.evaluate((element) =>
          element.cmTile.root.view.dispatch({ selection: { anchor: 0 } }),
        )
      const before = await acceptedInput(page)
      await inputWorkProbe(rich)
      await page.keyboard.insertText(text)
      const actual = await acceptedInput(page)
      // Keep counting while async parsing hides the literal input's escapes.
      await waitForAsync(page, () => {
        const element = document.querySelector(
          '.rich-pane .formatted-editor .cm-content',
        )
        const view = element.cmTile.root.view
        const head = view.state.selection.main.head
        if (head < view.viewport.from || head > view.viewport.to) return false
        const caretLine = view.state.doc.lineAt(head).from
        const lines = [...element.querySelectorAll('.cm-line')].filter(
          (line) =>
            line.textContent.trim() &&
            view.state.doc.lineAt(view.posAtDOM(line)).from !== caretLine,
        )
        return (
          lines.length > 0 &&
          lines.every((line) => !line.textContent.includes('\\'))
        )
      })
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      )
      const work = await page.evaluate(() => {
        for (const record of window.cmInputObserver.takeRecords())
          window.cmInputWork.added += record.addedNodes.length
        window.cmInputObserver.disconnect()
        return window.cmInputWork
      })
      counts.push({ lines, ...work })
      await t.test(
        lines + ' lines preserve the historical formatted source outcome',
        () => {
          const expected = Array.from(
            { length: oracle.result.lineCount },
            (_, i) => [
              ...(i === 0 && oracle.result.firstHeading
                ? ['heading', 1]
                : ['paragraph']),
              [['text', 'line **' + i + '** _' + i + '_ ' + quote + i + quote]],
            ],
          )
          // Fail at the first differing block before Node constructs a huge descendant diff.
          const outcome = inputOutcome(actual.markdown)
          assert.equal(
            outcome.length,
            expected.length,
            lines + ' formatted blocks',
          )
          for (const [i, block] of expected.entries())
            assert.deepEqual(outcome[i], block, 'formatted line ' + i)
          assert.deepEqual(inputOutcome(actual.markdown), expected)
        },
      )
      await t.test(
        lines + ' lines keep canonical source equal to the native document',
        async () => {
          assert.equal(actual.tabId, before.tabId)
          assert.equal(
            actual.markdown,
            await rich.evaluate((element) =>
              element.cmTile.root.view.state.doc.toString(),
            ),
          )
        },
      )
      await t.test(
        lines + ' lines use one input signal and one source change',
        () => {
          assert.deepEqual(work.prevented, [true])
          assert.deepEqual(work.inputs, [{ type: 'insertText', data: text }])
          assert.equal(work.changes, 1)
          assert.equal(actual.contentVersion, before.contentVersion + 1)
          assert.equal(work.inserted, actual.markdown.length)
          assert.equal(work.removed, before.markdown.length)
          assert.ok(work.added > 0, 'positive DOM-work control')
          assert.ok(work.maps > 0, 'positive position-mapping control')
          assert.ok(work.mapped > 0, 'positive mapped-range control')
        },
      )
      await t.test(
        lines + ' lines retain native one-step undo and redo',
        async () => {
          await pressShortcut(
            app,
            process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
          )
          await waitForInputSource(page, before.markdown)
          await pressShortcut(
            app,
            process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
          )
          await waitForInputSource(page, actual.markdown)
        },
      )
      await fixture.close()
    }
    const [small, large] = counts
    assert.ok(
      large.maps <= 2 * small.maps + 8 &&
        large.mapped <= 2 * small.mapped + 8 &&
        large.added <= 2 * small.added + 8,
      JSON.stringify(
        counts.map(({ lines, maps, mapped, added }) => ({
          lines,
          maps,
          mapped,
          added,
        })),
      ),
    )
    assert.equal(large.changes, small.changes)
  })
}

test('multi-line input over select-all replaces all of a large note', {
  timeout: 60000,
}, async (t) => {
  // The formatted view parses a large note in steps; input before the parser
  // reaches its end must still replace the whole selection.
  const source = 'first\n\n' + 'old tail paragraph\n\n'.repeat(120000)
  const { page, rich } = await launchInputFixture(t, source)
  await rich.focus()
  await rich.press('ControlOrMeta+a')
  await page.keyboard.insertText('x\ny')
  const { markdown } = await acceptedInput(page)
  // Only the rich editor's result; a raw insertion fails too.
  assert.ok(markdown === 'x\n\ny', JSON.stringify(markdown.slice(0, 80)))
})

test('blank paragraphs and a typed trailing space survive tab switches and exact disk save', {
  timeout: 30000,
}, async (t) => {
  const { app, page, rich, file } = await launchInputFixture(t, '')
  await rich.focus()
  await page.keyboard.type('first')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('second')
  await page.keyboard.press('Space')
  const typed = await acceptedInput(page)
  await t.test(
    'native Enter retains the historical exact four-LF source',
    () => {
      assert.equal(typed.markdown, 'first\n\n\n\nsecond ')
      assert.doesNotMatch(typed.markdown, /&nbsp;|\u00a0/)
    },
  )
  await clickMenu(app, 'New')
  await waitForAsync(
    page,
    async () => (await window.hibi.getDocument()).markdown === '',
  )
  await page.getByRole('tab', { name: 'input.md', exact: true }).click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    typed.tabId,
  )
  const restored = await acceptedInput(page)
  assert.equal(restored.tabId, typed.tabId)
  assert.equal(restored.markdown, typed.markdown)
  assert.doesNotMatch(restored.markdown, /&nbsp;|\u00a0/)
  await clickMenu(app, 'Save')
  await waitForAsync(page, async () => !(await window.hibi.getDocument()).dirty)
  assert.equal(await readFile(file, 'utf8'), typed.markdown)
})

for (const spaces of [1, 2]) {
  test('typing a letter after ' +
    spaces +
    ' trailing spaces keeps regular spaces and native undo', {
    timeout: 30000,
  }, async (t) => {
    const { app, page, rich } = await launchInputFixture(t, '')
    const warnings = []
    page.on('console', (message) => {
      if (/white-space/.test(message.text())) warnings.push(message.text())
    })
    await rich.focus()
    // One undo step, however slow the machine.
    await withHeldClock(page, async () => {
      await page.keyboard.type('hi')
      for (let i = 0; i < spaces; i++) await page.keyboard.press('Space')
      await page.keyboard.type('x')
    })
    const expected = 'hi' + ' '.repeat(spaces) + 'x'
    assert.equal((await acceptedInput(page)).markdown, expected)
    assert.doesNotMatch((await acceptedInput(page)).markdown, /&nbsp;|\u00a0/)
    assert.equal(await rich.textContent(), expected)
    // CM uses break-spaces; preserve the historical visible-space contract independently of CSS spelling.
    const width = await rich.evaluate((element, spaces) => {
      const view = element.cmTile.root.view
      const start = view.coordsAtPos(2).left
      return {
        single: view.coordsAtPos(3).left - start,
        total: view.coordsAtPos(2 + spaces).left - start,
      }
    }, spaces)
    assert.ok(width.single > 0)
    assert.ok(
      Math.abs(width.total - spaces * width.single) < 1,
      JSON.stringify(width),
    )
    assert.deepEqual(warnings, [])
    await pressShortcut(
      app,
      process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
    )
    await waitForInputSource(page, '')
  })
}

test('the original 200–256 KiB HTML/reference note stays natively editable through history, source, save and reload', {
  timeout: 60000,
}, async (t) => {
  const original = [
    '# Editable document',
    '<div>HTML content</div>',
    '[reference][target]\n\n[target]: https://example.com',
    ...Array(40).fill('alpha beta '.repeat(500)),
  ].join('\n\n')
  assert.ok(original.length > 200000)
  assert.ok(original.length <= 256 * 1024)
  const { app, page, rich, file } = await launchInputFixture(t, original)
  assert.equal((await acceptedInput(page)).markdown, original)
  assert.equal(await rich.getAttribute('contenteditable'), 'true')
  await rich.focus()
  await rich.evaluate((element) =>
    element.cmTile.root.view.dispatch({
      selection: { anchor: 2 },
      scrollIntoView: true,
    }),
  )
  assert.equal(
    await rich.evaluate((element) => element === document.activeElement),
    true,
  )
  await page.keyboard.insertText('edited ')
  const edited = original.replace(
    '# Editable document',
    '# edited Editable document',
  )
  assert.equal((await acceptedInput(page)).markdown, edited)
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
  )
  await waitForInputSource(page, original)
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
  )
  await waitForInputSource(page, edited)
  await page.getByRole('button', { name: 'Source view', exact: true }).click()
  await waitForDocumentEditor(app, page, { name: 'Markdown editor' })
  await page.getByRole('button', { name: 'normal', exact: true }).click()
  await waitForDocumentEditor(app, page)
  await clickMenu(app, 'Save')
  await waitForAsync(page, async () => !(await window.hibi.getDocument()).dirty)
  assert.equal(await readFile(file, 'utf8'), edited)
  await page.reload()
  await waitForDocumentEditor(app, page)
  assert.equal((await acceptedInput(page)).markdown, edited)
})

const toolbarSnapshot = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [
        ...document.querySelectorAll(
          '.editor-toolbar [data-toolbar-id^="format."]',
        ),
      ].map((button) => [
        button.dataset.toolbarId.slice('format.'.length),
        {
          pressed:
            button.getAttribute('aria-pressed') ??
            button.getAttribute('aria-checked'),
          disabled: button.disabled,
        },
      ]),
    ),
  )

async function settledInputToolbar(page, id, expected) {
  try {
    await page.waitForFunction(
      ({ id, expected }) => {
        const button = document.querySelector(
          '.editor-toolbar [data-toolbar-id="format.' + id + '"]',
        )
        return (
          button &&
          Object.entries(expected).every(
            ([key, value]) =>
              (key === 'disabled'
                ? button.disabled
                : (button.getAttribute('aria-pressed') ??
                  button.getAttribute('aria-checked'))) === value,
          )
        )
      },
      { id, expected },
    )
  } catch {
    const actual = (await toolbarSnapshot(page))[id]
    for (const [key, value] of Object.entries(expected))
      assert.equal(actual?.[key], value, id + '.' + key)
  }
}

test('the toolbar corpus retains all fifteen historical selections plus select-all', () => {
  assert.equal(toolbarSelectionCases.length, 15)
  assert.equal(new Set(toolbarSelectionCases.map(([name]) => name)).size, 15)
})

// accepted difference input-071: in a table cell the rich toolbar enables
// block actions and writes them as literal cell text, which reopening the
// note reads back as text. The formatted view keeps them disabled.
const literalCellActions = [
  'subtext',
  ...[1, 2, 3, 4, 5, 6].map((level) => `heading-${level}`),
  'bullet-list',
  'numbered-list',
  'checklist',
  'quote',
  'code-block',
  'divider',
  'table',
]
const formattedToolbarState = (label, expected) =>
  label === 'table cell'
    ? {
        ...expected,
        ...Object.fromEntries(
          literalCellActions.map((id) => [
            id,
            { ...expected[id], disabled: true },
          ]),
        ),
      }
    : expected

for (const [label] of [...toolbarSelectionCases, ['whole document', null]]) {
  test('all historical toolbar action states at ' +
    label +
    ' match frozen user-outcome fixtures', {
    timeout: 60000,
  }, async (t) => {
    const oracle = inputFixture('toolbar', label)
    assert.equal(
      Object.keys(oracle.expected).length,
      label === 'table cell' ? 35 : 28,
    )
    const expected = formattedToolbarState(label, oracle.expected)
    const { page, rich } = await openInputFixture(oracle.source)
    const before = await acceptedInput(page)
    await rich.focus()
    await rich.evaluate(
      (element, { from, to }) =>
        element.cmTile.root.view.dispatch({
          selection: { anchor: from, head: to },
          scrollIntoView: true,
        }),
      oracle,
    )
    await t.test(
      'all historical toolbar states settle from the selected range',
      async () => {
        try {
          await page.waitForFunction((expected) => {
            const actual = Object.fromEntries(
              [
                ...document.querySelectorAll(
                  '.editor-toolbar [data-toolbar-id^="format."]',
                ),
              ].map((button) => [
                button.dataset.toolbarId.slice('format.'.length),
                {
                  pressed:
                    button.getAttribute('aria-pressed') ??
                    button.getAttribute('aria-checked'),
                  disabled: button.disabled,
                },
              ]),
            )
            return (
              Object.keys(actual).length === Object.keys(expected).length &&
              Object.entries(expected).every(
                ([id, state]) =>
                  actual[id]?.pressed === state.pressed &&
                  actual[id]?.disabled === state.disabled,
              )
            )
          }, expected)
        } catch {
          assert.deepEqual(await toolbarSnapshot(page), expected, label)
        }
        assert.deepEqual(await toolbarSnapshot(page), expected, label)
      },
    )
    await t.test(
      'selection and state inspections leave canonical source intact',
      async () => {
        const actual = await acceptedInput(page)
        assert.equal(actual.markdown, oracle.source)
        assert.equal(actual.tabId, before.tabId)
        assert.equal(actual.contentVersion, before.contentVersion)
        assert.equal(
          actual.markdown,
          await rich.evaluate((element) =>
            element.cmTile.root.view.state.doc.toString(),
          ),
        )
      },
    )
    if (label === 'table cell')
      await t.test(
        'the line break action writes the cell line break and keeps editing the cell',
        async () => {
          await page.evaluate(() =>
            document
              .querySelector(
                '.editor-toolbar [data-toolbar-id="format.hard-break"]',
              )
              .click(),
          )
          await waitForAsync(
            page,
            async (markdown) =>
              (await window.hibi.getDocument()).markdown === markdown,
            oracle.source.replace('| cell |', '| c<br>ell |'),
          )
          assert.equal(
            await page.evaluate(
              () => document.activeElement?.getAttribute('aria-label') ?? null,
            ),
            'Table cell',
          )
        },
      )
  })
}

test('stored bold state follows native typing, undo and redo', {
  timeout: 45000,
}, async (t) => {
  const { app, page, rich } = await launchInputFixture(t, 'plain end')
  await rich.focus()
  await rich.press(
    process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End',
  )
  const bold = page.locator('.editor-toolbar [data-toolbar-id="format.bold"]')
  await bold.click()
  await t.test('a pending native bold action has a pressed state', async () => {
    await page.waitForFunction(
      () =>
        document
          .querySelector('.editor-toolbar [data-toolbar-id="format.bold"]')
          ?.getAttribute('aria-pressed') === 'true',
    )
    assert.equal(await bold.getAttribute('aria-pressed'), 'true')
  })
  await rich.focus()
  await page.keyboard.type(' typed')
  const typed = await acceptedInput(page)
  await t.test('native typing retains bold pressed state', async () => {
    await settledInputToolbar(page, 'bold', { pressed: 'true' })
    assert.equal(await bold.getAttribute('aria-pressed'), 'true')
  })
  await t.test('native typing enables undo', async () => {
    await settledInputToolbar(page, 'undo', { disabled: false })
    assert.equal((await toolbarSnapshot(page)).undo.disabled, false)
  })
  await t.test('native typing preserves bold in canonical source', () => {
    assert.equal(
      marked.parseInline(typed.markdown),
      'plain end <strong>typed</strong>',
    )
  })
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+z' : 'Control+z',
  )
  await t.test('native undo enables redo', async () => {
    await settledInputToolbar(page, 'redo', { disabled: false })
    assert.equal((await toolbarSnapshot(page)).redo.disabled, false)
  })
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y',
  )
  await t.test(
    'native redo restores text and consumes its history entry',
    async () => {
      await settledInputToolbar(page, 'redo', { disabled: true })
      assert.equal((await acceptedInput(page)).markdown, typed.markdown)
      assert.equal((await toolbarSnapshot(page)).redo.disabled, true)
    },
  )
})

test('a toolbar click before refresh formats the newly selected live source range', {
  timeout: 45000,
}, async (t) => {
  const source = 'plain **bold** *italic* end'
  const { page, rich } = await launchInputFixture(t, source)
  await rich.focus()
  await rich.evaluate((element) =>
    element.cmTile.root.view.dispatch({ selection: { anchor: 1 } }),
  )
  await settledInputToolbar(page, 'bold', { pressed: 'false', disabled: false })
  const shown = await rich.evaluate((element) => {
    const view = element.cmTile.root.view
    const from = view.state.doc.toString().indexOf('bold')
    view.dispatch({ selection: { anchor: from, head: from + 4 } })
    const button = document.querySelector(
      '.editor-toolbar [data-toolbar-id="format.bold"]',
    )
    const pressed = button.getAttribute('aria-pressed')
    button.click()
    return pressed
  })
  assert.equal(shown, 'false')
  await waitForAsync(
    page,
    async () =>
      (await window.hibi.getDocument()).markdown === 'plain bold *italic* end',
  )
  assert.equal((await acceptedInput(page)).markdown, 'plain bold *italic* end')
  await page.waitForFunction(
    () =>
      document
        .querySelector('.editor-toolbar [data-toolbar-id="format.bold"]')
        ?.getAttribute('aria-pressed') === 'false',
  )
  assert.equal((await toolbarSnapshot(page)).bold.pressed, 'false')
})

test('a separately typed cell space retains its caret and next word', {
  timeout: 30000,
}, async (t) => {
  for (const [spelling, source] of [
    [
      'padded',
      '# table space\n\n| direction | value |\n| --------- | ----- |\n| south     | east  |\n\nafter\n',
    ],
    [
      'raw',
      '# table space\n\n|direction|value|\n|---|---|\n|south|east|\n\nafter\n',
    ],
  ]) {
    await t.test(spelling, async (t) => {
      const { app, page, rich, file } = await launchInputFixture(t, source)
      const before = await acceptedInput(page)
      assert.equal(before.markdown, source)
      await settledInputToolbar(page, 'undo', { disabled: true })
      const end = source.indexOf('south') + 5
      await rich.evaluate((element, anchor) => {
        element.cmTile.root.view.focus()
        element.cmTile.root.view.dispatch({ selection: { anchor } })
      }, end)
      const cell = page.getByRole('textbox', {
        name: 'Table cell',
        exact: true,
      })
      await cell.waitFor()
      await cell.evaluate((element) => element.cmTile.root.view.focus())
      const checkCaret = async (position) => {
        await page.evaluate(async () => {
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
        })
        const actual = await rich.evaluate((element) => {
          const content = element.querySelector(
            '.hibi-lp-cell-editor .cm-content',
          )
          const view = content.cmTile.root.view
          const selection = getSelection()
          const main = element.cmTile.root.view.state.selection.main
          return [
            document.activeElement === content,
            content.contains(selection?.focusNode) &&
              view.posAtDOM(selection.focusNode, selection.focusOffset) ===
                view.state.selection.main.head,
            main.anchor,
            main.head,
          ]
        })
        assert.deepEqual(actual, [true, true, position, position])
      }
      await checkCaret(end)
      await inputWorkProbe(rich)
      await page.keyboard.press('Space')
      const spaced = await acceptedInput(page)
      assert.equal(spaced.markdown, source.replace('south', 'south '))
      assert.equal(spaced.contentVersion, before.contentVersion + 1)
      await checkCaret(end + 1)
      await page.keyboard.type('border')
      const typed = await acceptedInput(page)
      assert.equal(typed.markdown, source.replace('south', 'south border'))
      assert.equal(await cell.innerText(), 'south border')
      await checkCaret(end + ' border'.length)
      assert.equal(
        typed.contentVersion,
        before.contentVersion + ' border'.length,
      )
      const work = await page.evaluate(() => window.cmInputWork)
      assert.deepEqual(
        work.inputs,
        [...' border'].map((data) => ({ type: 'insertText', data })),
      )
      assert.equal(work.beforeinput.length, ' border'.length)
      assert.equal(work.changes, ' border'.length)
      assert.equal(
        await page
          .getByText('Edit could not be applied', { exact: true })
          .count(),
        0,
      )
      // The session starts a history step after a selection-only update or a
      // non-typing edit, or more than 500 ms after the last edit: the space
      // and the word are one step unless the checks between them took longer.
      const glyphs = ' border'
      const starts = []
      let glyph = 0,
        cut = true,
        last = null
      for (const batch of work.batches) {
        if (!batch.changed) {
          cut ||= batch.selection
          continue
        }
        if (cut || batch.time - last.time > 500 || !last.typing)
          starts.push(glyph)
        glyph++
        cut = false
        last = batch
      }
      assert.equal(glyph, glyphs.length)
      t.diagnostic(`history steps start at ${starts.join(',')}`)
      const typedTo = (count) =>
        source.replace('south', `south${glyphs.slice(0, count)}`)
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
      for (const count of starts.toReversed()) {
        await pressShortcut(app, mod + '+z')
        await waitForInputSource(page, typedTo(count))
      }
      await settledInputToolbar(page, 'undo', { disabled: true })
      for (const count of [...starts.slice(1), glyphs.length]) {
        await pressShortcut(
          app,
          process.platform === 'win32' ? 'Control+y' : mod + '+Shift+z',
        )
        await waitForInputSource(page, typedTo(count))
      }
      await settledInputToolbar(page, 'redo', { disabled: true })
      const redone = await acceptedInput(page)
      await checkCaret(end + ' border'.length)
      const receipt = await page.evaluate(() => window.hibi.saveDocument(false))
      assert.equal(receipt.saveReceipt, true)
      assert.equal(receipt.savedVersion, redone.contentVersion)
      assert.equal(await readFile(file, 'utf8'), typed.markdown)
      await page.keyboard.press('Space')
      const externalBefore = await acceptedInput(page)
      const signals = await page.evaluate(
        () => window.cmInputWork.inputs.length,
      )
      await rich.evaluate((element, from) => {
        element.cmTile.root.view.dispatch({ changes: { from, to: from + 1 } })
      }, end + ' border'.length)
      const external = await acceptedInput(page)
      assert.equal(external.markdown, typed.markdown)
      assert.equal(external.contentVersion, externalBefore.contentVersion + 1)
      assert.equal(
        await page.evaluate(() => window.cmInputWork.inputs.length),
        signals,
      )
      await checkCaret(end + ' border'.length)
      await page.keyboard.type('Q')
      const next = await acceptedInput(page)
      assert.equal(
        next.markdown,
        typed.markdown.replace('south border', 'south borderQ'),
      )
      assert.equal(next.contentVersion, external.contentVersion + 1)
      await checkCaret(end + ' borderQ'.length)
    })
  }
})
