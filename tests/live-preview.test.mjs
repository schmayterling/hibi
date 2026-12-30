import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import test from 'node:test'
import { build } from 'vite'
import { bundledColorschemes } from '../src/shared/color-palettes.ts'
import { COLOR_TOKENS } from '../src/shared/colorschemes.ts'
import { after, before, electron, waitForDocumentEditor } from './electron.mjs'
import {
  defaultPane,
  frozenOracle,
  frozenSnapshot,
  overlayScrollbars,
} from './frozen-oracle.mjs'
import { harnessPage } from './harness-page.mjs'
import { pressShortcut } from './keyboard.mjs'

const note = `# Formatted view parity

A paragraph with **bold**, *italic*, ~~struck~~, \`inline code\` and a [link](https://example.com/).
It continues on a second source line.

## Lists

- first item
- second item with *emphasis*
  - nested item
- third item

1. one
2. two
3. three

> A quote with **strong** text
> spanning two lines.

\`\`\`js
const answer = 42
function twice(value) {
  return value * 2
}
\`\`\`

### Third level

Closing paragraph.

---

After the rule.
`

/** Blocks inside quotes and lists: quote > code, list > code, quote > list, list > quote > code. */
const nested = `# Nested blocks

> ~~~js
> const nested = 42
> ~~~

- parent

  ~~~js
  const child = 7
  ~~~

> - quoted item
> - another item

- item with a quote

  > ~~~
  > const deep = 1
  > ~~~

> quoted words
> ***
> after the quoted rule

words before a rule
***
words after a rule

closing paragraph.
`

/** List markers alone on their lines: the rich view draws them beside the item's first block. */
const markers = `# Marker lines

-
  first under its marker
- second item

1.
   one under its marker
2. two

> -
>   quoted under its marker
> - quoted second

> 1.
>    quoted one under its marker
> 2. quoted two

> > -
> >   deep under its marker
> > - deep second

closing paragraph.
`

let app, folder, page, harness, server
// What the formatted view drew while it matched the removed rich view, and
// the rich view's own styles for the compared text.
const check = frozenSnapshot('live-preview')
const richStyle = frozenOracle('live-preview-rich')

const palette = (id) => {
  const scheme = bundledColorschemes.find((entry) => entry.id === id)
  return {
    id,
    appearance: scheme.appearance,
    css: `:root { color-scheme: ${scheme.appearance}; ${COLOR_TOKENS.map((key) => `--${key}: ${scheme.colors[key]};`).join(' ')} }`,
  }
}
const applyPalette = (target, scheme) =>
  target.evaluate(({ id, appearance, css }) => {
    let style = document.querySelector('style[data-test-palette]')
    if (!style) {
      style = document.createElement('style')
      style.dataset.testPalette = ''
      document.head.append(style)
    }
    style.textContent = css
    document.documentElement.dataset.colorscheme = id
    document.documentElement.dataset.appearance = appearance
    // Colors are read once transitions to the new palette end.
    return Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((animation) => animation.finished.catch(() => {})),
    )
  }, scheme)

before(
  async () => {
    folder = await mkdtemp(join(tmpdir(), 'hibi-live-preview-'))
    const bundle = join(folder, 'bundle')
    await build({
      configFile: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      worker: { format: 'es' },
      build: {
        outDir: bundle,
        assetsInlineLimit: 0,
        lib: {
          entry: resolve('tests/fixtures/live-preview.ts'),
          name: 'LivePreviewHarness',
          formats: ['iife'],
          fileName: () => 'harness.js',
          cssFileName: 'harness',
        },
      },
    })
    const html = join(bundle, 'index.html')
    await writeFile(html, harnessPage({ css: 'harness.css' }))
    // Module workers need an HTTP origin, as in the boundary-worker fixture.
    server = createServer(async (request, response) => {
      try {
        const path = new URL(request.url, 'http://fixture').pathname
        const file = join(bundle, path.replace(/^\/bundle\//, ''))
        const type = {
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.html': 'text/html',
        }[extname(file)]
        const content = await readFile(file)
        response.writeHead(200, {
          'Content-Type': type
            ? `${type}; charset=utf-8`
            : 'application/octet-stream',
        })
        response.end(content)
      } catch {
        response.writeHead(404)
        response.end()
      }
    })
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
    const file = join(folder, 'notes', 'parity.md')
    await mkdir(join(folder, 'notes'))
    await writeFile(file, note)
    await writeFile(join(folder, 'notes', 'nested.md'), nested)
    await writeFile(join(folder, 'notes', 'markers.md'), markers)
    app = await electron.launch({
      // compare grayscale text in both compositing paths on every platform.
      args: [
        resolve('.'),
        '--disable-lcd-text',
        '--force-device-scale-factor=1',
        `--user-data-dir=${join(folder, 'profile')}`,
      ],
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    await waitForDocumentEditor(app, page)
    await open(file, 'Formatted view parity')
    const size = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].getContentSize(),
    )
    const next = app.waitForEvent('window')
    await app.evaluate(
      ({ BrowserWindow }, { path, size }) => {
        const window = new BrowserWindow({
          width: size[0],
          height: size[1],
          useContentSize: true,
          show: false,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        })
        void window.loadURL(path)
      },
      {
        path: `http://127.0.0.1:${server.address().port}/bundle/index.html`,
        size,
      },
    )
    harness = await next
    harness.setDefaultTimeout(10000)
    await harness.waitForFunction(() => Boolean(window.livePreview))
  },
  { timeout: 90000 },
)
/** Open a note in the app's formatted view. */
async function open(file, title) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    })
  }, file)
  if (!harness)
    await pressShortcut(
      app,
      process.platform === 'darwin' ? 'Meta+o' : 'Control+o',
    )
  // The shortcut goes to the app window, not the harness window opened after it.
  else
    await app.evaluate(
      ({ BrowserWindow }, modifiers) => {
        const contents = BrowserWindow.getAllWindows().find(
          (window) =>
            !window.webContents.getURL().endsWith('/bundle/index.html'),
        ).webContents
        for (const type of ['keyDown', 'keyUp'])
          contents.sendInputEvent({ type, keyCode: 'O', modifiers })
      },
      [process.platform === 'darwin' ? 'meta' : 'control'],
    )
  await page.locator('.rich-pane .hibi-lp-h1', { hasText: title }).waitFor()
}

after(
  async () => {
    try {
      await app?.close()
    } finally {
      if (server) await new Promise((done) => server.close(done))
      if (folder) await rm(folder, { recursive: true, force: true })
    }
  },
  { timeout: 30000 },
)

/** Computed styles and text geometry for matching elements. */
const sample = (target, selectors, title) =>
  target.evaluate(
    ({ selectors, title }) => {
      const root = [...document.querySelectorAll('.rich-pane')].find((pane) =>
        pane.querySelector('.hibi-lp-h1')?.textContent.includes(title),
      )
      const pane = root.getBoundingClientRect()
      const textBox = (element, text) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        const nodes = []
        for (let node = walker.nextNode(); node; node = walker.nextNode())
          nodes.push(node)
        const index = nodes
          .map((node) => node.data)
          .join('')
          .indexOf(text)
        if (index < 0) return null
        const point = (offset) => {
          for (const node of nodes) {
            if (offset <= node.length) return [node, offset]
            offset -= node.length
          }
        }
        const range = document.createRange()
        range.setStart(...point(index))
        range.setEnd(...point(index + text.length))
        const box = range.getBoundingClientRect()
        const round = (value) => Math.round(value * 10) / 10
        return {
          width: round(box.width),
          left: round(box.left - pane.left),
          top: round(box.top - pane.top),
          height: round(box.height),
        }
      }
      return Object.fromEntries(
        Object.entries(selectors).map(([key, { selector, text }]) => {
          const element = [...root.querySelectorAll(selector)].find(
            (candidate) => candidate.textContent.includes(text),
          )
          if (!element) return [key, null]
          const style = getComputedStyle(element)
          return [
            key,
            {
              fontFamily: style.fontFamily,
              fontSize: style.fontSize,
              fontWeight: style.fontWeight,
              fontStyle: style.fontStyle,
              color: style.color,
              backgroundColor: style.backgroundColor,
              textDecorationLine: style.textDecorationLine,
              letterSpacing: style.letterSpacing,
              box: textBox(element, text),
            },
          ]
        }),
      )
    },
    { selectors, title },
  )

const formatted = {
  title: { selector: '.hibi-lp-h1', text: 'Formatted view parity' },
  paragraph: { selector: '.cm-line', text: 'A paragraph with' },
  second: { selector: '.cm-line', text: 'It continues' },
  bold: { selector: '.hibi-lp-strong', text: 'bold' },
  italic: { selector: '.hibi-lp-em', text: 'italic' },
  struck: { selector: '.hibi-lp-strike', text: 'struck' },
  code: { selector: '.hibi-lp-code', text: 'inline code' },
  link: { selector: '.hibi-lp-link', text: 'link' },
  lists: { selector: '.hibi-lp-h2', text: 'Lists' },
  item: { selector: '.hibi-lp-list-item', text: 'first item' },
  nested: { selector: '.hibi-lp-list-item', text: 'nested item' },
  ordered: { selector: '.hibi-lp-list-ordered', text: 'two' },
  quote: { selector: '.hibi-lp-quote', text: 'A quote' },
  block: { selector: '.hibi-lp-codetext', text: 'const answer' },
  third: { selector: '.hibi-lp-h3', text: 'Third level' },
  closing: { selector: '.cm-line', text: 'Closing paragraph' },
  after: { selector: '.cm-line', text: 'After the rule' },
}

/**
 * What a pane draws in place of its pixels: each line's and inline
 * element's tag, classes and paint, and its box in the pane. Colors are per
 * color scheme; the rest is the same in both.
 */
const drawing = (target, title) =>
  target.evaluate((title) => {
    const pane = [...document.querySelectorAll('.rich-pane')].find((root) =>
      root.querySelector('.hibi-lp-h1')?.textContent.includes(title),
    )
    const origin = pane.getBoundingClientRect()
    const round = (value) => Math.round(value * 10) / 10
    const sides = ['Top', 'Right', 'Bottom', 'Left']
    const corners = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft']
    const result = { drawn: [], paint: [], boxes: [] }
    for (const element of pane.querySelectorAll(
      '.cm-content > *, .cm-content > * *',
    )) {
      const style = getComputedStyle(element)
      const before = getComputedStyle(element, '::before')
      const edges = sides.filter(
        (side) => style[`border${side}Style`] !== 'none',
      )
      const radius = corners.map((corner) => style[`border${corner}Radius`])
      const listed = style.display === 'list-item'
      const painted = !['none', 'normal'].includes(before.content)
      result.drawn.push({
        element: [
          element.tagName.toLowerCase(),
          ...[...element.classList]
            .filter((name) => !/^cm-(active|focused)/.test(name))
            .sort(),
        ].join('.'),
        display: style.display,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        verticalAlign: style.verticalAlign,
        textDecorationLine: style.textDecorationLine,
        opacity: style.opacity,
        ...(listed && { listStyleType: style.listStyleType }),
        ...(edges.length && {
          borders: edges.map(
            (side) =>
              `${side} ${style[`border${side}Width`]} ${style[`border${side}Style`]}`,
          ),
        }),
        ...(radius.some((value) => value !== '0px') && {
          radius: radius.join(' '),
        }),
        ...(painted && {
          before: [
            before.content,
            before.top,
            before.right,
            before.bottom,
            before.left,
          ].join(' '),
        }),
      })
      result.paint.push({
        color: style.color,
        backgroundColor: style.backgroundColor,
        ...(style.backgroundImage !== 'none' && {
          backgroundImage: style.backgroundImage,
        }),
        ...(edges.length && {
          borders: edges.map((side) => style[`border${side}Color`]),
        }),
        ...(style.textDecorationLine !== 'none' && {
          decoration: style.textDecorationColor,
        }),
        ...(listed && {
          marker: getComputedStyle(element, '::marker').color,
        }),
        ...(painted && {
          before: `${before.backgroundColor} ${before.backgroundImage}`,
        }),
      })
      const box = element.getBoundingClientRect()
      result.boxes.push([
        round(box.left - origin.left),
        round(box.top - origin.top),
        round(box.width),
        round(box.height),
      ])
    }
    return result
  }, title)

/**
 * Check a note in the formatted view against the rich view's recorded styles
 * for the compared text, and against the text positions and drawing the
 * formatted view recorded while it matched the rich view within a pixel.
 */
async function parity(title, doc, formatted, name) {
  await harness.evaluate(
    ({ doc, pane }) => window.livePreview.mount(doc, pane),
    { doc, pane: defaultPane },
  )
  // The panes scroll alike, in the app's scrollbar colors. Both hide their
  // scrollbars while geometry is read (overlayScrollbars).
  const scrolling = (target) =>
    target.evaluate((title) => {
      const pane = [...document.querySelectorAll('.rich-pane')].find((root) =>
        root.querySelector('.hibi-lp-h1')?.textContent.includes(title),
      )
      const style = getComputedStyle(pane)
      return {
        overflowY: style.overflowY,
        scrollbarColor: style.scrollbarColor,
      }
    }, title)
  for (const id of ['hibi-light', 'hibi-dark']) {
    const scheme = palette(id)
    await applyPalette(page, scheme)
    await applyPalette(harness, scheme)
    await harness.evaluate(() => window.livePreview.settle())
    assert.deepEqual(await scrolling(harness), await scrolling(page), id)
    // A note that fits the pane is as tall as the rich view's was. (The
    // formatted view lays out the lines it shows, so a longer note's height
    // is not compared.)
    const tall = await harness.evaluate((title) => {
      const pane = [...document.querySelectorAll('.rich-pane')].find((root) =>
        root.querySelector('.hibi-lp-h1')?.textContent.includes(title),
      )
      const note = pane.querySelector('.cm-content').getBoundingClientRect()
      return { pane: pane.clientHeight, note: note.height }
    }, title)
    check(`${name} note`, tall.note <= tall.pane ? tall.note : 'scrolls', {
      tolerance: 1,
    })
    const after = await sample(harness, formatted, title)
    const text = {}
    for (const key of Object.keys(formatted)) {
      const b = after[key]
      assert.ok(b?.box, `${key}: ${JSON.stringify(b)}`)
      const rich = richStyle({ note: name, scheme: id, key })
      for (const property of [
        'fontFamily',
        'fontSize',
        'fontWeight',
        'fontStyle',
        'color',
        'letterSpacing',
      ])
        assert.equal(b[property], rich[property], `${id} ${key} ${property}`)
      text[key] = b.box
    }
    // Full phrase bounds, within a pixel of where they were recorded.
    check(`${name} text`, text, { tolerance: 1 })
    const drawn = await drawing(harness, title)
    // The offscreen buffer can change without changing what the pane paints.
    const visible = new Set(
      drawn.boxes.flatMap(([, top, , height], index) =>
        top < defaultPane.height && top + height > 0 ? [index] : [],
      ),
    )
    const normalize = (items) => items.filter((_, index) => visible.has(index))
    check(`${name} drawn`, drawn.drawn, { normalize })
    check(`${name} ${id} paint`, drawn.paint, { normalize })
    check(`${name} boxes`, drawn.boxes, { tolerance: 1, normalize })
  }
}

test('the formatted view keeps the rich view’s styles and its recorded drawing in light and dark', {
  timeout: 60000,
}, async (t) => {
  await overlayScrollbars(t, page, harness)
  await parity('Formatted view parity', note, formatted, 'parity')
})

test('blocks inside quotes and lists keep the rich view’s styles and their recorded drawing in light and dark', {
  timeout: 60000,
}, async (t) => {
  await overlayScrollbars(t, page, harness)
  await open(join(folder, 'notes', 'nested.md'), 'Nested blocks')
  await parity(
    'Nested blocks',
    nested,
    {
      title: { selector: '.hibi-lp-h1', text: 'Nested blocks' },
      quotedCode: { selector: '.hibi-lp-codetext', text: 'const nested' },
      parent: { selector: '.hibi-lp-list-item', text: 'parent' },
      childCode: { selector: '.hibi-lp-codetext', text: 'const child' },
      quotedItem: { selector: '.hibi-lp-list-item', text: 'quoted item' },
      anotherItem: { selector: '.hibi-lp-list-item', text: 'another item' },
      quoteItem: { selector: '.hibi-lp-list-item', text: 'item with a quote' },
      deepCode: { selector: '.hibi-lp-codetext', text: 'const deep' },
      quotedRule: { selector: '.hibi-lp-quote', text: 'after the quoted rule' },
      rule: { selector: '.cm-line', text: 'words after a rule' },
      closing: { selector: '.cm-line', text: 'closing paragraph' },
    },
    'nested',
  )
  // Quote markers inside code are hidden like the rich view's.
  const code = await harness.evaluate(() =>
    [...document.querySelectorAll('.hibi-lp-codeblock')].map(
      (line) => line.innerText,
    ),
  )
  assert.deepEqual(code, [
    'const nested = 42',
    'const child = 7',
    'const deep = 1',
  ])
})

test('list markers alone on their lines keep the item text beside them, in their recorded drawing', {
  timeout: 60000,
}, async (t) => {
  await overlayScrollbars(t, page, harness)
  await open(join(folder, 'notes', 'markers.md'), 'Marker lines')
  await parity(
    'Marker lines',
    markers,
    {
      title: { selector: '.hibi-lp-h1', text: 'Marker lines' },
      first: { selector: '.hibi-lp-list-item', text: 'first under its marker' },
      second: { selector: '.hibi-lp-list-item', text: 'second item' },
      one: { selector: '.hibi-lp-list-ordered', text: 'one under its marker' },
      two: { selector: '.hibi-lp-list-ordered', text: 'two' },
      quoted: {
        selector: '.hibi-lp-list-item',
        text: 'quoted under its marker',
      },
      quotedSecond: { selector: '.hibi-lp-list-item', text: 'quoted second' },
      quotedOne: {
        selector: '.hibi-lp-list-ordered',
        text: 'quoted one under its marker',
      },
      quotedTwo: { selector: '.hibi-lp-list-ordered', text: 'quoted two' },
      deep: { selector: '.hibi-lp-list-item', text: 'deep under its marker' },
      deepSecond: { selector: '.hibi-lp-list-item', text: 'deep second' },
      closing: { selector: '.cm-line', text: 'closing paragraph' },
    },
    'markers',
  )
})

test('notes end at their recorded heights, so a pane scrolls only for a taller note', {
  timeout: 120000,
}, async (t) => {
  await overlayScrollbars(t, harness)
  // Zero, one and several final line breaks, and last blocks that paint or are replaced.
  const endings = {
    paragraph: 'tail',
    newline: 'tail\n',
    blank: 'tail\n\n',
    blanks: 'tail\n\n\n',
    paragraphs: 'tail\n\n\n\n',
    quote: '> tail',
    quoteBlank: '> tail\n\n',
    list: '- tail',
    fence: '```js\nconst tail = 1\n```',
    fenceBlankEnd: '```js\nconst tail = 1\n\n```',
    indented: '    const tail = 1',
    open: '```js\nconst tail = 1',
    table: '| tail | b |\n| - | - |\n| c | d |',
  }
  /** The note's height, where the block holding "tail" ends, and whether the pane scrolls. */
  const measure = (target, title) =>
    target.evaluate((title) => {
      const pane = [...document.querySelectorAll('.rich-pane')].find((root) =>
        root.querySelector('.hibi-lp-h1')?.textContent.includes(title),
      )
      const note = pane.querySelector('.cm-content')
      const top = note.getBoundingClientRect().top
      const block = [...note.children].find((child) =>
        child.textContent.includes('tail'),
      )
      const round = (value) => Math.round(value * 10) / 10
      return {
        note: round(note.getBoundingClientRect().height),
        block: round(block.getBoundingClientRect().bottom - top),
        scrolls: pane.scrollHeight > pane.clientHeight,
      }
    }, title)
  for (const [name, ending] of Object.entries(endings)) {
    const title = `Ending ${name}`
    const doc = `# ${title}\n\n${ending}`
    const file = join(folder, 'notes', `ending-${name}.md`)
    await writeFile(file, doc)
    await open(file, title)
    const richPane = page.locator('.rich-pane', {
      has: page.locator('.hibi-lp-h1', { hasText: title }),
    })
    const size = await richPane.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return { width: box.width, height: box.height }
    })
    const mount = (height) =>
      harness.evaluate(({ doc, size }) => window.livePreview.mount(doc, size), {
        doc,
        size: { ...size, height },
      })
    await mount(size.height)
    const { note, block } = await measure(harness, title)
    // As tall as the rich view's note, within a pixel when recorded; space
    // after the last block lies outside it, as a quote's bar shows.
    check(`ending ${name}`, { note, block }, { tolerance: 1 })
    // Panes a little shorter than the note scroll; a little taller do not.
    const scrolling = []
    for (const height of [Math.floor(note) - 2, Math.ceil(note) + 2]) {
      await mount(height)
      scrolling.push((await measure(harness, title)).scrolls)
    }
    assert.deepEqual(scrolling, [true, false], name)
  }
})

test('blank lines after the last block are laid out only where the view shows them', {
  timeout: 60000,
}, async () => {
  const doc = `# Blank tail\n\ntail${'\n'.repeat(10000)}`
  const lines = await harness.evaluate(async (doc) => {
    await window.livePreview.mount(doc, { width: 800, height: 600 })
    window.livePreview.scrollTo(doc.length)
    await window.livePreview.settle()
    const view = window.livePreview.view()
    const text = view.state.doc
    const read = text.line
    let calls = 0
    text.line = function (number) {
      calls++
      return read.call(this, number)
    }
    window.livePreview.refresh()
    delete text.line
    return calls
  }, doc)
  // The view shows a few dozen of the 10,000 blank lines.
  assert.ok(lines < 200, `${lines} line reads`)
  // Near the last block, the blank lines take the rich view's spacing.
  const heights = await harness.evaluate(async () => {
    window.livePreview.scrollTo(0)
    await window.livePreview.settle()
    return [...document.querySelectorAll('.cm-line')]
      .slice(3, 7)
      .map((line) => line.getBoundingClientRect().height)
  })
  assert.deepEqual(heights, [16, 28, 16, 28])
})

test('whitespace lines after the last block are read once per text, not on every redraw', {
  timeout: 60000,
}, async () => {
  const spaces = []
  for (const tail of ['\n '.repeat(10000), '\n\n '.repeat(5000)]) {
    const doc = `# Blank tail\n\ntail${tail}`
    await harness.evaluate(async (doc) => {
      await window.livePreview.mount(doc, { width: 800, height: 600 })
      window.livePreview.scrollTo(doc.length)
    }, doc)
    // Once idle parsing reaches the end, the space below comes from every line after the last block.
    await harness.waitForFunction(() =>
      window.livePreview.covered(0, window.livePreview.view().state.doc.length),
    )
    const result = await harness.evaluate(async () => {
      const preview = window.livePreview
      await preview.settle()
      const view = preview.view()
      // Reads of any text, so the edit's new text counts too.
      const text = Object.getPrototypeOf(Object.getPrototypeOf(view.state.doc))
      const read = text.line
      let calls = 0
      text.line = function (number) {
        calls++
        return read.call(this, number)
      }
      const count = (run) => {
        calls = 0
        run()
        return calls
      }
      try {
        const refresh = count(() => preview.refresh())
        // Above the last block: the lines after it stay as they were.
        const edit = count(() =>
          view.dispatch({ changes: { from: 0, insert: 'x' } }),
        )
        const space = view.contentDOM.style.getPropertyValue('--hibi-end')
        // A line break typed before the last line, among the lines after
        // the last block, until they are parsed and laid out.
        calls = 0
        view.dispatch({
          changes: { from: view.state.doc.length - 1, insert: '\n' },
        })
        const block = view.state.doc.line(3)
        while (!preview.covered(block.to, view.state.doc.length))
          await new Promise(requestAnimationFrame)
        preview.refresh()
        return {
          refresh,
          edit,
          space,
          typed: calls,
          after: view.contentDOM.style.getPropertyValue('--hibi-end'),
        }
      } finally {
        text.line = read
      }
    })
    const report = JSON.stringify(result)
    // The view shows a few dozen of the 10,000 lines.
    assert.ok(result.refresh < 200, report)
    assert.ok(result.edit < 200, report)
    assert.ok(result.typed < 200, report)
    spaces.push([result.space, result.after])
  }
  // Only an odd run of empty lines before the last opens an empty paragraph there.
  assert.deepEqual(spaces, [
    ['', '16px'],
    ['16px', ''],
  ])
})

test('the space below the last line follows what is typed or deleted among the lines after the last block', {
  timeout: 60000,
}, async () => {
  const result = await harness.evaluate(async () => {
    const preview = window.livePreview
    const space = async (view) => {
      while (!preview.covered(0, view.state.doc.length))
        await new Promise(requestAnimationFrame)
      preview.refresh()
      return view.contentDOM.style.getPropertyValue('--hibi-end')
    }
    await preview.mount('# Blank tail\n\ntail\n\n \n\n ', {
      width: 800,
      height: 600,
    })
    await preview.settle()
    let view = preview.view()
    const before = await space(view)
    // A definition is no block: the last block stays, and text now follows it.
    view.dispatch({
      changes: { from: view.state.doc.line(5).from, insert: '[a]: b' },
    })
    const definition = await space(view)
    await preview.mount('# Blank tail\n\ntail\n\n \n\n ')
    await preview.settle()
    view = preview.view()
    await space(view)
    // From inside the last block through the lines after it.
    const { length } = view.state.doc
    view.dispatch({ changes: { from: 15, to: length, insert: ' ' } })
    await space(view)
    // The view still lays out what follows.
    view.dispatch({
      changes: { from: view.state.doc.length, insert: '\n\n## Next\n' },
    })
    await space(view)
    return {
      before,
      definition,
      heading: !!view.contentDOM.querySelector('.hibi-lp-h2'),
    }
  })
  assert.deepEqual(result, { before: '16px', definition: '', heading: true })
})

test('an extra blank line in a quote or list is as tall as a line of text', {
  timeout: 60000,
}, async () => {
  const heights = await harness.evaluate(async () => {
    const preview = window.livePreview
    await preview.mount('> one\n>\n>\n> two\n\n- three\n\n\n  four', {
      width: 800,
      height: 600,
    })
    preview.view().dom.style.setProperty('--editor-line-height', '2.25')
    await preview.settle()
    return [...document.querySelectorAll('.cm-line')].map(
      (line) => line.getBoundingClientRect().height,
    )
  })
  assert.deepEqual(heights, [36, 16, 36, 36, 16, 36, 16, 36, 36])
})

test('changing paragraph spacing redraws the view without parsing the note again', {
  timeout: 60000,
}, async () => {
  const result = await harness.evaluate(
    async ({ long, tail }) => {
      const preview = window.livePreview
      const gaps = () =>
        [...document.querySelectorAll('.hibi-lp-gap')]
          .slice(0, 3)
          .map((line) => line.getBoundingClientRect().height)
      const mount = async (doc) => {
        await preview.mount(doc, { width: 800, height: 600 })
        // Asking for frames here would leave no idle time to parse the rest in.
        while (!preview.covered(0, doc.length))
          await new Promise((resolve) => requestIdleCallback(resolve))
        await preview.settle()
      }
      await mount(long)
      preview.reset()
      preview.setParagraphSpacing(4)
      await preview.settle()
      const { parsedUnits } = preview.probe
      const close = gaps()
      preview.setParagraphSpacing(24)
      await preview.settle()
      const wide = gaps()
      // After a heading, the space at the end follows only the empty paragraph.
      await mount(tail)
      preview.setParagraphSpacing(24)
      await preview.settle()
      const end = () =>
        preview.view().contentDOM.style.getPropertyValue('--hibi-end')
      const changed = end()
      const last = tail.length
      preview.edit(last, last, '\n\n')
      return { parsedUnits, close, wide, changed, typed: end() }
    },
    {
      long: Array.from(
        { length: 200 },
        (_, i) => `Paragraph ${i} with a few words of prose.`,
      ).join('\n\n'),
      tail: '# Heading\n\n',
    },
  )
  assert.deepEqual(result, {
    parsedUnits: 0,
    close: [4, 4, 4],
    wide: [24, 24, 24],
    changed: '24px',
    typed: '24px',
  })
})

test('the space below the last line stays while the end is out of view, so scrolling back reaches the bottom', {
  timeout: 60000,
}, async () => {
  let doc = ''
  for (let block = 0; block < 200; block++)
    doc += `Paragraph ${block} with a few words of prose.\n\n`
  const result = await harness.evaluate(async (doc) => {
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await window.livePreview.mount(doc, { width: 900, height: 600 })
    const view = window.livePreview.view()
    const frame = () => new Promise(requestAnimationFrame)
    const scroll = async (target) => {
      pane.scrollTop = target
      // Until nothing moves for a few frames.
      let still = 0
      let last = ''
      for (let i = 0; i < 60 && still < 4; i++) {
        await frame()
        const now = `${pane.scrollTop} ${view.viewport.from} ${view.viewport.to} ${view.contentDOM.offsetHeight}`
        still = now === last ? still + 1 : 0
        last = now
      }
    }
    // Down first, so the editor has drawn and measured every line.
    const step = Math.round(pane.clientHeight * 0.8)
    for (
      let target = 0;
      target < pane.scrollHeight - pane.clientHeight;
      target += step
    )
      await scroll(target)
    await scroll(pane.scrollHeight)
    const height = pane.scrollHeight
    await scroll(pane.scrollTop - 3000)
    const away = {
      height: pane.scrollHeight,
      drawn: view.viewport.to === doc.length,
    }
    await scroll(pane.scrollHeight)
    return {
      height,
      away,
      bottom: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
    }
  }, doc)
  const report = JSON.stringify(result)
  assert.equal(result.away.drawn, false, report)
  // Before, the space came only with the end in view: the note grew under a
  // reader already at the bottom, who stopped short of it.
  assert.equal(result.away.height, result.height, report)
  assert.ok(Math.abs(result.bottom) <= 1, report)
})

test('a layout clamp does not make the reader follow text appended below', {
  timeout: 60000,
}, async () => {
  const rows = await harness.evaluate(async () => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    const panes = document.querySelector('.editor-panes')
    const doc = Array.from(
      { length: 200 },
      (_, i) => `Paragraph ${i} ${'reading words '.repeat(6)}`,
    ).join('\n\n')
    const settle = async () => {
      let last = ''
      let still = 0
      for (let frame = 0; frame < 180 && still < 5; frame++) {
        await new Promise(requestAnimationFrame)
        const view = preview.view()
        const now = `${pane.scrollTop} ${pane.scrollHeight} ${view.viewport.from} ${view.viewport.to}`
        still = now === last ? still + 1 : 0
        last = now
      }
    }
    const bottom = () => pane.scrollHeight - pane.clientHeight - pane.scrollTop
    const rows = []
    for (const action of ['delete', 'height', 'width', 'frontmatter']) {
      const text =
        action === 'frontmatter'
          ? `---\n${Array.from({ length: 90 }, (_, i) => `key${i}: value`).join('\n')}\n---\n\n${doc}`
          : doc
      await preview.mount(text, { width: 800, height: 600 })
      pane.scrollTop = pane.scrollHeight
      await settle()
      pane.scrollTop = pane.scrollHeight - pane.clientHeight - 100
      await settle()
      const before = bottom()
      const view = preview.view()
      if (action === 'delete')
        view.dispatch({
          changes: {
            from: Math.floor(view.state.doc.length * 0.6),
            to: view.state.doc.length,
            insert: '\n\nend',
          },
        })
      if (action === 'height') panes.style.height = '1200px'
      if (action === 'width') panes.style.width = '1100px'
      if (action === 'frontmatter') preview.setFrontmatter(true)
      await settle()
      const clamped = bottom()
      view.dispatch({
        changes: { from: view.state.doc.length, insert: `\n\n${doc}` },
      })
      await settle()
      rows.push({
        action,
        before,
        clamped,
        after: bottom(),
        height: pane.clientHeight,
      })
    }
    return rows
  })
  for (const row of rows) {
    const report = JSON.stringify(row)
    assert.ok(row.before > 0, report)
    assert.ok(Math.abs(row.clamped) <= 1, report)
    assert.ok(row.after > row.height, report)
  }
})

test('scrolling up through known code blocks keeps the scroll position and full height', {
  timeout: 120000,
}, async (t) => {
  const code = `const value = ${'"x" + '.repeat(163)}"end";\n`
  let doc = ''
  for (let block = 0; block < 40; block++)
    doc += `Paragraph ${block} before the block, with a few words of prose.\n\n\`\`\`js\n${code.repeat(5)}\`\`\`\n\n`
  const session = await harness.context().newCDPSession(harness)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  /** How far the scroll position moves by itself after each step up the note. */
  const scrollUp = (known, { source = doc, closeFence = false } = {}) =>
    harness.evaluate(
      async ({ doc, known, closeFence }) => {
        const pane = document.querySelector('.rich-pane')
        pane.scrollTop = 0
        await window.livePreview.mount(
          doc,
          { width: 900, height: 600 },
          { editable: true },
        )
        const view = window.livePreview.view()
        // A focused editor keeps the text at the top in place as heights change.
        view.focus()
        if (known) window.livePreview.knowCode()
        if (closeFence)
          view.dispatch({
            changes: { from: doc.length, insert: '\n~~~' },
            selection: { anchor: doc.length + 2 },
          })
        await window.livePreview.settle()
        const frame = () => new Promise(requestAnimationFrame)
        const scroll = async (target) => {
          pane.scrollTop = target
          const wanted = pane.scrollTop
          // Until nothing moves for a few frames.
          let still = 0
          let last = ''
          for (let i = 0; i < 60 && still < 4; i++) {
            await frame()
            const now = `${pane.scrollTop} ${view.viewport.from} ${view.viewport.to} ${view.contentDOM.offsetHeight}`
            still = now === last ? still + 1 : 0
            last = now
          }
          return Math.round(pane.scrollTop - wanted)
        }
        const step = Math.round(pane.clientHeight * 0.8)
        // Down first, so the editor has drawn and measured every line.
        for (
          let target = 0;
          target < pane.scrollHeight - pane.clientHeight;
          target += step
        )
          await scroll(target)
        // Draw the tail too: the last step can stop before its empty paragraph.
        await scroll(pane.scrollHeight - pane.clientHeight)
        // CSSOM rounds heights to pixels but preserves subpixel scrollTop.
        const bottom = pane.scrollHeight - pane.clientHeight - pane.scrollTop
        if (Math.abs(bottom) > 1)
          throw new Error(
            `${known ? 'known' : 'plain'} downward pass stopped ${bottom}px from the bottom`,
          )
        const moved = []
        const heights = new Set([pane.scrollHeight])
        for (
          let target = pane.scrollHeight - pane.clientHeight;
          target > 0;
          target -= step
        ) {
          moved.push(await scroll(target))
          heights.add(pane.scrollHeight)
        }
        return {
          moved,
          height: pane.scrollHeight,
          bottom,
          heights: [...heights],
          caret: view.state.selection.main.head,
        }
      },
      { doc: source, known, closeFence },
    )
  for (const classic of [false, true])
    await t.test(
      classic ? '15px scrollbars' : 'native scrollbars',
      async (scrollbars) => {
        await harness.reload()
        await harness.waitForFunction(() => !!window.livePreview)
        const style = classic
          ? await harness.addStyleTag({
              content:
                '* { scrollbar-width: auto !important; scrollbar-color: auto !important; } *::-webkit-scrollbar { width: 15px !important; height: 15px !important; }',
            })
          : null
        try {
          if (style) await harness.evaluate(() => window.livePreview.settle())
          const plain = await scrollUp(false)
          const known = await scrollUp(true)
          t.diagnostic(
            `scroll bottom rounding: ${JSON.stringify({
              classic,
              plain: plain.bottom,
              known: known.bottom,
            })}`,
          )
          if (classic)
            assert.equal(
              await harness
                .locator('.hibi-lp-codescroll')
                .first()
                .evaluate((box) => box.offsetHeight - box.clientHeight),
              15,
            )
          assert.ok(plain.moved.length > 15, JSON.stringify(plain))
          assert.equal(known.height, plain.height)
          assert.equal(known.moved.length, plain.moved.length)
          // Known blocks keep their position even while the reference view
          // has transient movement from parsing and measuring code.
          assert.deepEqual(known.moved, Array(known.moved.length).fill(0))
          assert.deepEqual(known.heights, [known.height])
          const rows = Array(150).fill('x'.repeat(160))
          const source = `First paragraph.\n\n~~~\n${rows.join('\n')}`
          await scrollbars.test(
            'the scrollbar keeps its space before and after closing a fence offscreen',
            async () => {
              const open = await scrollUp(false, { source })
              assert.deepEqual(open.heights, [open.height])
              // Closing the fence draws the caret line outside the viewport
              // before the editor has measured the space above that line.
              const edge = await harness.evaluate(async () => {
                const view = window.livePreview.view()
                const end = view.state.doc.length
                view.dispatch({
                  changes: { from: end, insert: '\n~~~' },
                  selection: { anchor: end + 2 },
                })
                await window.livePreview.settle()
                const box = view.contentDOM.querySelector('.hibi-lp-codescroll')
                const fence = view.contentDOM.lastElementChild
                const top = fence.getBoundingClientRect().top - view.documentTop
                const gutter = box.offsetHeight - box.clientHeight
                return {
                  outside: view.viewport.to < end,
                  top: Math.round(top),
                  expected: Math.round(view.lineBlockAt(end).bottom + gutter),
                }
              })
              assert.equal(edge.outside, true)
              assert.equal(edge.top, edge.expected)
            },
          )
          await scrollbars.test(
            'the caret keeps the closing fence drawn without adding a second scrollbar height',
            async () => {
              const closed = await scrollUp(false, { source, closeFence: true })
              assert.equal(closed.caret, source.length + 2)
              assert.deepEqual(closed.heights, [closed.height])
            },
          )
        } finally {
          if (style) await style.evaluate((node) => node.remove())
        }
      },
    )
  await session.detach()
})

test('clicks on drawn lines below partly drawn code boxes land on those lines', {
  timeout: 60000,
}, async () => {
  const long = 'const value = ' + '"x" + '.repeat(163) + '"end";'
  let doc = ''
  for (let box = 0; box < 12; box++) {
    const lines = Array.from(
      { length: 40 },
      (_, i) => 'const value' + i + ' = ' + i,
    )
    lines.splice([0, 20, 40][box % 3], 0, long)
    doc +=
      'Paragraph ' +
      box +
      ' before code.\n\n~~~js\n' +
      lines.join('\n') +
      '\n~~~\n\n'
  }
  const style = await harness.addStyleTag({
    content:
      '* { scrollbar-width: auto !important; scrollbar-color: auto !important; } *::-webkit-scrollbar { width: 10px !important; height: 10px !important; }',
  })
  try {
    const result = await harness.evaluate(async (doc) => {
      const pane = document.querySelector('.rich-pane')
      pane.scrollTop = 0
      await window.livePreview.mount(doc, { width: 1000, height: 606 })
      await window.livePreview.settle()
      const view = window.livePreview.view()
      let points = 0
      for (
        let top = 0;
        top < pane.scrollHeight - pane.clientHeight;
        top += 200
      ) {
        pane.scrollTop = top
        for (let frame = 0; frame < 3; frame++)
          await new Promise(requestAnimationFrame)
        const bounds = pane.getBoundingClientRect()
        for (const line of view.contentDOM.querySelectorAll('.cm-line')) {
          const box = line.getBoundingClientRect()
          if (
            !line.textContent.trim() ||
            box.height < 4 ||
            box.top < bounds.top ||
            box.bottom > bounds.bottom
          )
            continue
          const block = view.lineBlockAt(view.posAtDOM(line, 0))
          for (const y of [box.top + 2, box.bottom - 2]) {
            points++
            const hit = view.posAtCoords({ x: box.left + 2, y })
            if (hit === null || hit < block.from || hit > block.to)
              return {
                points,
                missed: { top, y, from: block.from, to: block.to, hit },
              }
          }
        }
      }
      return { points, missed: null }
    }, doc)
    assert.equal(result.missed, null, JSON.stringify(result))
    assert.ok(result.points > 500, JSON.stringify(result))
  } finally {
    await style.evaluate((node) => node.remove())
  }
})

test('a viewport starting just below a code box keeps its scrollbar in the height', {
  timeout: 60000,
}, async () => {
  const code = `const value = ${'"x" + '.repeat(163)}"end";\n`
  let doc = ''
  for (let block = 0; block < 40; block++)
    doc += `Paragraph ${block} before the block, with a few words of prose.\n\n\`\`\`js\n${code.repeat(5)}\`\`\`\n\n`
  await harness.reload()
  await harness.waitForFunction(() => !!window.livePreview)
  const style = await harness.addStyleTag({
    content:
      '* { scrollbar-width: auto !important; scrollbar-color: auto !important; } *::-webkit-scrollbar { width: 15px !important; height: 15px !important; }',
  })
  const result = await harness.evaluate(async (doc) => {
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await window.livePreview.mount(doc, { width: 900, height: 600 })
    await window.livePreview.settle()
    const view = window.livePreview.view()
    const frames = async (count) => {
      for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
    }
    // Every box drawn and measured once, from the top down.
    for (let top = 0; top < pane.scrollHeight; top += 300) {
      pane.scrollTop = top
      await frames(3)
    }
    const gutters = [...view.contentDOM.querySelectorAll('.hibi-lp-codescroll')]
      .map((box) => box.offsetHeight - box.clientHeight)
      .filter(Boolean)
    // The tenth box's hidden closing fence, below the box, holds the space
    // of the box's scrollbar.
    const fence = doc.split('```\n\n').slice(0, 10).join('```\n\n').length
    view.dispatch({
      effects: view.constructor.scrollIntoView(fence, { y: 'center' }),
    })
    await frames(4)
    const below = view.lineBlockAt(fence)
    pane.scrollTop = 0
    await frames(4)
    const height = view.contentHeight
    const offset = pane.getBoundingClientRect().top - view.documentTop
    // A jump down draws from up to a margin of 1000px above the visible top
    // (500px for a jump of no bias): put that start in the block.
    for (const margin of [
      500,
      ...Array.from({ length: 126 }, (_, i) => i * 8),
    ]) {
      pane.scrollTop = 0
      await frames(3)
      pane.scrollTop = below.top + below.height / 2 + margin - offset
      await frames(3)
      if (view.viewport.from === below.from) break
    }
    await frames(2)
    return {
      gutters: gutters.length,
      start: view.viewport.from === below.from,
      below: [below.from, below.height],
      now: view.lineBlockAt(below.from).height,
      nextTop:
        view.domAtPos(below.to + 1).node.getBoundingClientRect().top -
        view.documentTop,
      expectedTop: below.bottom,
      before: height,
      after: view.contentHeight,
    }
  }, doc)
  await style.evaluate((node) => node.remove())
  const report = JSON.stringify(result)
  assert.ok(result.gutters > 0, report)
  assert.equal(result.start, true, report)
  assert.equal(result.now, result.below[1], report)
  assert.equal(result.after, result.before, report)
  assert.equal(result.nextTop, result.expectedTop, report)
})

test('a heading the caret is in keeps its height when a scroll leaves it far above', {
  timeout: 120000,
}, async () => {
  const paragraphs = Array.from(
    { length: 400 },
    (_, i) => `Paragraph ${i} of the note.`,
  )
  const doc = `# A heading\n\nA paragraph before the rest.\n\n${paragraphs.join('\n\n')}\n`
  const result = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await preview.mount(doc, { width: 900, height: 600 }, { editable: true })
    // Parsed whole, so no parsing slice keeps the reading position later.
    for (let i = 0; i < 500 && !preview.covered(0, doc.length); i++)
      await new Promise((done) => setTimeout(done, 20))
    await preview.settle()
    const view = preview.view()
    const heading = view.lineBlockAt(0).height
    // A line the editor has drawn, so it scrolls there at once; the
    // heading then leaves what it draws.
    const at = view.lineBlockAt(view.viewport.to).from
    view.dispatch({
      effects: view.constructor.scrollIntoView(at, { y: 'start' }),
    })
    await preview.settle()
    await preview.settle()
    // The caret's line stays drawn out of view, as the editor keeps it.
    const line = view.contentDOM.querySelector('.cm-line')
    return {
      covered: preview.covered(0, doc.length),
      left: view.viewport.from > 0,
      caret: view.state.selection.main.head,
      heading,
      kept: view.lineBlockAt(0).height,
      drawn: line.classList.contains('hibi-lp-h1'),
      top: view.coordsAtPos(at, 1).top - pane.getBoundingClientRect().top,
    }
  }, doc)
  const report = JSON.stringify(result)
  assert.equal(result.covered, true, report)
  assert.equal(result.caret, 0, report)
  assert.equal(result.left, true, report)
  assert.equal(result.drawn, true, report)
  assert.equal(result.kept, result.heading, report)
  // The editor scrolls the line a few pixels below the pane's top, and the
  // text above it keeps its height, so the line stays there.
  assert.ok(result.top >= 0 && result.top < 20, report)

  // A caret paragraph longer than the viewport's text is not styled again on
  // every scroll: the editor draws it whole.
  const long = `${'**bold** words '.repeat(4000)}\n\n${paragraphs.join('\n\n')}\n`
  const styled = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await preview.mount(doc, { width: 900, height: 600 }, { editable: true })
    await preview.settle()
    const view = preview.view()
    pane.scrollTop = pane.scrollHeight
    await preview.settle()
    await preview.settle()
    const line = view.contentDOM.querySelector('.cm-line')
    return {
      left: view.viewport.from > 0,
      plain: line.textContent.startsWith('**bold**'),
    }
  }, long)
  assert.deepEqual(styled, { left: true, plain: true })
})

test('a long caret paragraph left far above stays plain while a longer line is on screen', {
  timeout: 120000,
}, async () => {
  const paragraphs = Array.from(
    { length: 60 },
    (_, i) => `Paragraph ${i} of the note.`,
  )
  // A caret paragraph of 60,000 characters, then one twice as long that line
  // gaps draw only near the screen, though the viewport spans all its text:
  // the caret paragraph is not styled again on every scroll.
  const doc = `${'**bold** words '.repeat(4000)}\n\n${paragraphs.join('\n\n')}\n\n${'plain words '.repeat(10000)}\n\n${paragraphs.join('\n\n')}\n`
  const result = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await preview.mount(doc, { width: 900, height: 600 }, { editable: true })
    // The caret paragraph parses whole; the longer one is read in windows.
    for (let i = 0; i < 500 && !preview.covered(0, 60000); i++)
      await new Promise((done) => setTimeout(done, 20))
    await preview.settle()
    const view = preview.view()
    const at = doc.indexOf('plain words')
    // The view measures the text above as it leaves: aim again at the
    // longer paragraph's middle once heights settle.
    for (let i = 0; i < 3; i++) {
      const target = view.lineBlockAt(at)
      pane.scrollTop +=
        target.top +
        target.height / 2 -
        (pane.getBoundingClientRect().top - view.documentTop)
      await preview.settle()
      await preview.settle()
    }
    const block = view.lineBlockAt(at)
    let shown = 0
    for (const range of view.visibleRanges) shown += range.to - range.from
    return {
      parsed: preview.covered(0, 60000),
      spans: view.viewport.from <= at && view.viewport.to >= block.to,
      gapped: shown < block.to - block.from,
      plain: view.contentDOM
        .querySelector('.cm-line')
        .textContent.startsWith('**bold**'),
    }
  }, doc)
  assert.deepEqual(result, {
    parsed: true,
    spans: true,
    gapped: true,
    plain: true,
  })
})

test('a caret paragraph left above keeps its height as the text on screen thins out', {
  timeout: 120000,
}, async () => {
  const link = (i) => `[word ${i}](https://example.com/a/long/path/to/${i})`
  const caret = Array.from(
    { length: 40 },
    (_, i) => `some words and ${link(i)} more text`,
  ).join(' ')
  const dense = Array.from(
    { length: 12 },
    (_, i) => `D${i} ${'words in a long paragraph. '.repeat(36)}`,
  ).join('\n\n')
  const sparse = Array.from({ length: 150 }, () => 'a').join('\n\n')
  const doc = `${caret}\n\n${dense}\n\n${sparse}\n`
  const result = await harness.evaluate(
    async ({ doc, end }) => {
      const preview = window.livePreview
      const pane = document.querySelector('.rich-pane')
      pane.scrollTop = 0
      await preview.mount(doc, { width: 900, height: 600 }, { editable: true })
      for (let i = 0; i < 500 && !preview.covered(0, doc.length); i++)
        await new Promise((done) => setTimeout(done, 20))
      await preview.settle()
      const view = preview.view()
      const top = async (pos) => {
        pane.scrollTop +=
          view.lineBlockAt(pos).top -
          (pane.getBoundingClientRect().top - view.documentTop)
        await preview.settle()
        await preview.settle()
        return {
          left: view.viewport.from > end,
          styled: !view.contentDOM
            .querySelector('.cm-line')
            .textContent.includes('https://'),
          height: view.lineBlockAt(0).height,
        }
      }
      // Dense text on screen, then lines of one character each.
      return [
        await top(doc.indexOf('D6 ')),
        await top(doc.indexOf('\na\n', doc.indexOf('D11 ')) + 225),
      ]
    },
    { doc, end: caret.length },
  )
  const report = JSON.stringify(result)
  assert.deepEqual(
    result.map(({ left, styled }) => ({ left, styled })),
    [
      { left: true, styled: true },
      { left: true, styled: true },
    ],
    report,
  )
  assert.equal(result[1].height, result[0].height, report)
})

test('a long caret code line left far above keeps its one row', {
  timeout: 120000,
}, async () => {
  // Longer than a line the view styles whole off screen: drawn plain, the
  // code line would wrap into thousands of pixels.
  const code = `const value = ${'"x" + '.repeat(4300)}"end";`
  const paragraphs = Array.from(
    { length: 400 },
    (_, i) => `Paragraph ${i} of the note.`,
  )
  const doc = `\`\`\`js\n${code}\n\`\`\`\n\n${paragraphs.join('\n\n')}\n`
  const result = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    pane.scrollTop = 0
    await preview.mount(doc, { width: 900, height: 600 }, { editable: true })
    for (let i = 0; i < 500 && !preview.covered(0, doc.length); i++)
      await new Promise((done) => setTimeout(done, 20))
    const view = preview.view()
    const line = view.state.doc.line(2)
    view.dispatch({ selection: { anchor: line.from + 10 } })
    await preview.settle()
    const before = view.lineBlockAt(line.from).height
    const at = view.lineBlockAt(view.viewport.to).from
    view.dispatch({
      effects: view.constructor.scrollIntoView(at, { y: 'start' }),
    })
    await preview.settle()
    await preview.settle()
    // Pushed far down, the line is not drawn and has no coordinates.
    const box = view.coordsAtPos(at, 1)
    return {
      length: line.length,
      left: view.viewport.from > line.to,
      before,
      after: view.lineBlockAt(line.from).height,
      top: box && box.top - pane.getBoundingClientRect().top,
    }
  }, doc)
  const report = JSON.stringify(result)
  assert.ok(result.length > 20000, report)
  assert.equal(result.left, true, report)
  assert.ok(result.before < 100, report)
  assert.equal(result.after, result.before, report)
  assert.ok(result.top >= 0 && result.top < 20, report)
})

test('stepping up after a jump to the end, known code blocks never draw as plain text', {
  timeout: 120000,
}, async () => {
  const code = `const value = ${'"x" + '.repeat(163)}"end";\n`
  let doc = '# Long code lines\n\n'
  for (let block = 0; block < 40; block++)
    doc += `Paragraph ${block} before the block, with a few words of prose.\n\n\`\`\`js\n${code.repeat(5)}\`\`\`\n\n`
  const session = await harness.context().newCDPSession(harness)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const plain = await harness.evaluate(async (doc) => {
    await window.livePreview.mount(
      doc,
      { width: 900, height: 600 },
      { editable: true },
    )
    const view = window.livePreview.view()
    view.focus()
    window.livePreview.knowCode()
    await window.livePreview.settle()
    const pane = document.querySelector('.rich-pane')
    const frame = () => new Promise(requestAnimationFrame)
    // Code lines drawn outside a code block's box, as unparsed text.
    let most = 0
    const count = () => {
      most = Math.max(
        most,
        [...view.contentDOM.querySelectorAll('.cm-line')].filter(
          (line) =>
            line.textContent.startsWith('const value') &&
            !line.closest('.hibi-lp-codescroll'),
        ).length,
      )
    }
    pane.scrollTop = pane.scrollHeight
    for (let i = 0; i < 20; i++) await frame()
    const step = Math.round(pane.clientHeight * 0.8)
    for (let k = 0; k < 5; k++) {
      pane.scrollTop -= step
      for (let i = 0; i < 20; i++) {
        await frame()
        count()
      }
    }
    return most
  }, doc)
  await session.detach()
  // Before, a block the parser started over on showed its long lines as
  // wrapped text, thousands of pixels tall, and the view jumped away.
  assert.equal(plain, 0)
})

test('a long code line pasted into a note draws whole, with its end in reach and no blank space below it', {
  timeout: 60000,
}, async (t) => {
  const doc =
    '# Pasted code\n\nWords before the code.\n\n```js\nconst short = 1\n```\n\nWords after the code.\n'
  const pasted = `const long = "${'abcdefghij'.repeat(20_000)}";`
  for (const caret of [false, true])
    await t.test(
      caret ? 'with the caret at its end' : 'elsewhere',
      async () => {
        const result = await harness.evaluate(
          async ({ doc, pasted, caret }) => {
            await window.livePreview.mount(
              doc,
              { width: 900, height: 600 },
              { editable: true },
            )
            const view = window.livePreview.view()
            const frames = async (count) => {
              for (let i = 0; i < count; i++)
                await new Promise(requestAnimationFrame)
            }
            // The note is drawn and measured, so the editor takes the new line
            // for wrapped text until it draws it.
            const at = doc.indexOf('const short = 1') + 'const short = 1'.length
            view.dispatch({
              changes: { from: at, insert: `\n${pasted}` },
              ...(caret
                ? {
                    selection: { anchor: at + 1 + pasted.length },
                    scrollIntoView: true,
                    userEvent: 'input.paste',
                  }
                : {}),
            })
            await frames(6)
            const box = view.contentDOM.querySelector('.hibi-lp-codescroll')
            const lines = [...box.querySelectorAll('.cm-line')]
            const short = lines.find(
              (line) => line.textContent === 'const short = 1',
            )
            const long = lines.find((line) => line !== short)
            box.scrollLeft = box.scrollWidth
            await frames(3)
            const walker = document.createTreeWalker(long, NodeFilter.SHOW_TEXT)
            let last = null
            for (let node = walker.nextNode(); node; node = walker.nextNode())
              last = node
            const range = document.createRange()
            range.setStart(last, last.length - 1)
            range.setEnd(last, last.length)
            const end = range.getBoundingClientRect()
            const shown = box.getBoundingClientRect()
            return {
              drawn: long.textContent.length,
              // The short line is not drawn when the long one is too tall.
              rows: [
                short?.getBoundingClientRect().height ?? 0,
                long.getBoundingClientRect().height,
              ],
              end: [end.left, end.right],
              box: [shown.left, shown.right],
            }
          },
          { doc, pasted, caret },
        )
        const report = JSON.stringify(result)
        // Before, a line gap sized as the line's wrapped rows hid all but a
        // screen's width of it and kept itself: the box grew tens of thousands
        // of pixels of blank space, and its end could not be scrolled to.
        assert.equal(result.drawn, pasted.length, report)
        assert.ok(Math.abs(result.rows[1] - result.rows[0]) <= 1, report)
        assert.ok(
          result.end[0] >= result.box[0] && result.end[1] <= result.box[1] + 1,
          report,
        )
      },
    )
})

test('long lines that wrap stay behind line gaps: a huge paragraph or wrapping code draws only near the screen', {
  timeout: 60000,
}, async () => {
  const words = 'word '.repeat(40_000)
  const code = 'const wrapped = 42; '.repeat(10_000)
  const drawn = await harness.evaluate(
    async ({ words, code }) => {
      const show = async (doc, start) => {
        await window.livePreview.mount(doc, { width: 900, height: 600 })
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
        const view = window.livePreview.view()
        return [...view.contentDOM.querySelectorAll('.cm-line')].find((line) =>
          line.textContent.startsWith(start),
        )?.textContent.length
      }
      const paragraph = await show(`# Wrapping\n\n${words}\n\nAfter.\n`, 'word')
      const style = document.createElement('style')
      style.textContent =
        '.rich-pane :is(pre, .hibi-lp-codeblock) { white-space: pre-wrap; overflow-wrap: anywhere; }'
      document.head.append(style)
      try {
        return {
          paragraph,
          code: await show(`\`\`\`js\n${code}\n\`\`\`\n`, 'const wrapped'),
        }
      } finally {
        style.remove()
      }
    },
    { words, code },
  )
  const report = JSON.stringify(drawn)
  // Lines that wrap draw a margin around the screen, not the whole line.
  assert.ok(drawn.paragraph > 0 && drawn.paragraph < words.length / 4, report)
  assert.ok(drawn.code > 0 && drawn.code < code.length / 4, report)
})

test('deleting a code block keeps the long paragraph after it behind line gaps', {
  timeout: 60000,
}, async () => {
  const prose = 'word '.repeat(60_000).trim()
  const doc = `\`\`\`js\nconst long = "${'abcdefghij'.repeat(20_000)}";\n\`\`\`\n${prose}\n\nEnd.\n`
  const result = await harness.evaluate(async (doc) => {
    await window.livePreview.mount(
      doc,
      { width: 900, height: 600 },
      { editable: true },
    )
    const view = window.livePreview.view()
    const whole = () =>
      [
        ...view.contentDOM.querySelectorAll('.hibi-lp-codescroll > .cm-line'),
      ].some((line) => line.textContent.length > 200_000)
    for (let i = 0; i < 300 && !whole(); i++)
      await new Promise(requestAnimationFrame)
    const ready = whole()
    // The paragraph now starts where the long code line did.
    view.dispatch({ changes: { from: 0, to: doc.indexOf('word') } })
    const drawn = Math.max(
      ...[...view.contentDOM.querySelectorAll('.cm-line')].map(
        (line) => line.textContent.length,
      ),
    )
    return { ready, drawn }
  }, doc)
  assert.ok(result.ready, JSON.stringify(result))
  // The update alone must not draw a wrapping paragraph whole.
  assert.ok(result.drawn < prose.length / 4, JSON.stringify(result))
})

test('typing above a long code line that edits pushed far below the screen leaves it drawn', {
  timeout: 60000,
}, async () => {
  let doc = '# Far code\n\n'
  for (let i = 0; i < 60; i++) doc += `Line ${i} of filler.\n\n`
  const fence = doc.length
  doc += `\`\`\`js\nconst long = "${'abcdefghij'.repeat(20_000)}";\n\`\`\`\n\n`
  for (let i = 0; i < 40; i++) doc += `After ${i}.\n\n`
  const result = await harness.evaluate(
    async ({ doc, fence }) => {
      // A wide pane: CodeMirror hides text more than 10,000 characters' worth of
      // wrapped rows from the screen, about 900 px here.
      await window.livePreview.mount(
        doc,
        { width: 2560, height: Math.min(600, window.innerHeight) },
        { editable: true },
      )
      const frames = async (count) => {
        for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
      }
      await frames(6)
      const view = window.livePreview.view()
      let pane = view.contentDOM.parentElement
      while (
        pane &&
        !(
          pane.scrollHeight > pane.clientHeight &&
          /auto|scroll/.test(getComputedStyle(pane).overflowY)
        )
      )
        pane = pane.parentElement
      const bottom = () =>
        pane.getBoundingClientRect().bottom - view.documentTop
      let at = fence + 6
      const long = () => view.lineBlockAt(at)
      const length = view.state.doc.lineAt(at).length
      const drawn = () =>
        Math.max(
          0,
          ...[
            ...view.contentDOM.querySelectorAll(
              '.hibi-lp-codescroll > .cm-line',
            ),
          ].map((line) => line.textContent.length),
        )
      // Settle the long line just below the screen, drawn whole.
      for (let i = 0; i < 3; i++) {
        pane.scrollTop += long().top - 450 - bottom()
        await frames(4)
      }
      // Text added between the screen and the line, as an edit or a loading
      // image would, moves it down while the editor keeps drawing it.
      let below = long().top - bottom()
      for (let i = 0; i < 60 && below < 1300; i++) {
        view.dispatch({ changes: { from: fence, insert: 'Grown line.\n\n' } })
        fence += 13
        at += 13
        await frames(3)
        below = long().top - bottom()
      }
      const inView = view.viewport.from <= at && view.viewport.to > at
      const before = drawn()
      // Typing on the screen updates the view.
      const top = pane.getBoundingClientRect().top - view.documentTop
      const typeAt = view.lineBlockAtHeight(top + 60).to
      view.dispatch({
        changes: { from: typeAt, insert: 'x' },
        selection: { anchor: typeAt + 1 },
        scrollIntoView: true,
        userEvent: 'input.type',
      })
      const sync = drawn()
      await frames(2)
      return {
        below: Math.round(below),
        inView,
        length,
        before,
        sync,
        after: drawn(),
      }
    },
    { doc, fence },
  )
  const report = JSON.stringify(result)
  assert.ok(result.below >= 1300 && result.inView, report)
  assert.equal(result.before, result.length, report)
  // The update keeps the line drawn; a gap here is dropped again by the next
  // measure, which draws the whole line once more on every key.
  assert.equal(result.sync, result.length, report)
  assert.equal(result.after, result.length, report)
})

test('typing beside a multi-line link destination edits the text', {
  timeout: 60000,
}, async () => {
  const errors = []
  const listen = (error) => errors.push(error.message)
  harness.on('pageerror', listen)
  const session = await harness.context().newCDPSession(harness)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const typed = []
  for (const [doc, at] of [
    ['[label](\nhttps://example.com/\n)', 31],
    ['[label](\nhttps://example.com/\n)\n\nend', 31],
  ]) {
    await harness.evaluate(
      async ({ doc, at }) => {
        await window.livePreview.mount(doc, undefined, { editable: true })
        const view = window.livePreview.view()
        view.focus()
        view.dispatch({ selection: { anchor: at } })
        await window.livePreview.settle()
      },
      { doc, at },
    )
    await harness.keyboard.type('X')
    typed.push(
      await harness.evaluate(async () => {
        await window.livePreview.settle()
        return window.livePreview.view().state.doc.toString()
      }),
    )
  }
  harness.off('pageerror', listen)
  // Before, the input showed in the page but threw on mapping, leaving the
  // text unchanged, or landed in the paragraph after the link.
  assert.deepEqual(typed, [
    '[label](\nhttps://example.com/\n)X',
    '[label](\nhttps://example.com/\n)X\n\nend',
  ])
  assert.deepEqual(errors, [])
})

test('contributed layouts reuse document identity and follow revision and tab changes', {
  timeout: 60000,
}, async () => {
  const shown = await harness.evaluate(async () => {
    const preview = window.livePreview
    const remove = preview.showRevisions()
    try {
      await preview.mount('first paragraph\n\nsecond paragraph\n', {
        width: 800,
        height: 600,
      })
      const read = () =>
        [...document.querySelectorAll('.test-revision')].map(
          (node) => node.textContent,
        )
      const before = read()
      const initialLayouts = preview.revisionLayouts()
      preview.setRevision(0)
      await preview.settle()
      const unchangedLayouts = preview.revisionLayouts() - initialLayouts
      preview.setRevision(1)
      await preview.settle()
      const changedLayouts = preview.revisionLayouts() - initialLayouts
      const after = read()
      preview.setRevision(1, 'other-tab')
      await preview.settle()
      return {
        before,
        unchangedLayouts,
        changedLayouts,
        after,
        tabLayouts: preview.revisionLayouts() - initialLayouts,
      }
    } finally {
      remove()
    }
  })
  assert.deepEqual(shown, {
    before: ['0', '0'],
    unchangedLayouts: 0,
    changedLayouts: 2,
    after: ['1', '1'],
    tabLayouts: 4,
  })
})

test('a 50 MiB note renders and edits with viewport-bounded work', {
  timeout: 120000,
}, async () => {
  const opened = await harness.evaluate(async () => {
    const unit = [
      '# Heading one\n\n',
      'Plain paragraph text with **bold words**, *emphasis*, `code`, and a [link](https://example.com/path) inside it.\n\n',
      '- list item one with *style*\n- list item two\n  - nested item\n\n',
      '> a quote line with **strong** text\n\n',
      '```js\nconst x = 1\n```\n\n',
      '1. numbered\n2. numbered two\n\n',
    ].join('')
    const preview = window.livePreview
    preview.reset()
    await preview.mount(
      unit.repeat(Math.ceil((50 * 1024 * 1024) / unit.length)),
    )
    const view = preview.view()
    const result = {
      ...preview.probe,
      length: view.state.doc.length,
      lines: document.querySelectorAll('.cm-line').length,
    }
    // Jump to the middle: block scans reach it and only nearby chunks are parsed.
    window.middle = view.state.doc.lineAt(
      Math.floor(view.state.doc.length / 2),
    ).from
    view.dispatch({
      selection: { anchor: window.middle },
      scrollIntoView: true,
    })
    return result
  })
  assert.ok(opened.length > 50 * 1024 * 1024)
  assert.ok(opened.parsedUnits < 64 * 1024, JSON.stringify(opened))
  assert.ok(opened.lines < 400, JSON.stringify(opened))
  await harness.waitForFunction(
    () => {
      const view = window.livePreview.view()
      return [...document.querySelectorAll('.hibi-lp-heading')].some(
        (element) => Math.abs(view.posAtDOM(element) - window.middle) < 20000,
      )
    },
    undefined,
    { timeout: 90000 },
  )
  const edits = await harness.evaluate(async () => {
    const preview = window.livePreview
    const view = preview.view()
    await preview.settle()
    const edits = []
    for (let key = 0; key < 10; key++) {
      preview.reset()
      const at = view.state.selection.main.head
      view.dispatch({
        changes: { from: at, insert: 'x' },
        selection: { anchor: at + 1 },
      })
      await preview.settle()
      edits.push({
        ...preview.probe,
        lines: document.querySelectorAll('.cm-line').length,
      })
    }
    return edits
  })
  console.log(JSON.stringify({ opened, edits: edits.slice(0, 3) }))
  for (const edit of edits) {
    assert.ok(edit.parsedChunks <= 2, JSON.stringify(edit))
    assert.ok(edit.parsedUnits <= 4 * 4096, JSON.stringify(edit))
    assert.ok(edit.builtGroups <= 3, JSON.stringify(edit))
    assert.ok(edit.lines < 400, JSON.stringify(edit))
  }
})

test('after an idle moment, scrolling near the viewport parses nothing in its frames', {
  timeout: 90000,
}, async () => {
  // The paired benchmark's 575 kb prose: 100,000 words in paragraphs of 20.
  const words =
    'alpha beta gamma delta epsilon zeta eta theta iota kappa'.split(' ')
  const doc = Array.from(
    { length: 100000 },
    (_, i) => `${i ? (i % 20 === 0 ? '\n\n' : ' ') : ''}${words[i % 10]}`,
  ).join('')
  const result = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    const pane = document.querySelector('.rich-pane')
    // Earlier cases leave the pane scrolled; this note opens at its start.
    pane.scrollTop = 0
    await preview.mount(doc, { width: 1200, height: 800 })
    const view = preview.view()
    preview.reset()
    // Quiet once long idle periods pass without parse progress. Text ahead
    // is parsed meanwhile, and the viewport never shows unparsed text.
    let unparsedViewport = 0,
      calm = 0,
      last = ''
    while (calm < 3) {
      const remaining = await new Promise((resolve) =>
        requestIdleCallback((deadline) => resolve(deadline.timeRemaining())),
      )
      if (!preview.covered(view.viewport.from, view.viewport.to))
        unparsedViewport++
      const progress = JSON.stringify(preview.probe)
      calm = remaining >= 40 && progress === last ? calm + 1 : 0
      last = progress
    }
    const ahead = { ...preview.probe }
    const coveredAhead = preview.covered(
      view.viewport.from,
      Math.min(view.state.doc.length, view.viewport.to + 32 * 1024),
    )
    preview.reset()
    // 3600 px over twelve frames, as the paired benchmark scrolls.
    for (let frame = 1; frame <= 12; frame++) {
      pane.scrollTop = frame * 300
      await new Promise(requestAnimationFrame)
    }
    await preview.settle()
    return {
      length: view.state.doc.length,
      scrolled: pane.scrollTop,
      unparsedViewport,
      ahead,
      coveredAhead,
      scroll: { ...preview.probe },
    }
  }, doc)
  console.log(JSON.stringify(result))
  assert.equal(result.scrolled, 3600, JSON.stringify(result))
  assert.equal(result.unparsedViewport, 0, JSON.stringify(result))
  assert.equal(result.coveredAhead, true, JSON.stringify(result))
  // Idle-time parsing covers a bounded window around the viewport, not the note.
  assert.ok(result.ahead.parsedUnits <= 24 * 4096, JSON.stringify(result))
  assert.ok(result.length > 4 * 24 * 4096)
  assert.equal(result.scroll.parsedChunks, 0, JSON.stringify(result))
  assert.equal(result.scroll.parsedUnits, 0, JSON.stringify(result))
  assert.equal(result.scroll.scannedUnits, 0, JSON.stringify(result))
})

test('link reference definitions take no space and show only while the caret edits them', {
  timeout: 60000,
}, async () => {
  const session = await harness.context().newCDPSession(harness)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const layout = (doc) =>
    harness.evaluate(async (doc) => {
      await window.livePreview.mount(
        doc,
        { width: 800, height: 600 },
        {
          editable: true,
        },
      )
      const lines = [...document.querySelectorAll('.cm-line')]
      return {
        text: lines
          .map((line) => line.textContent.trim())
          .filter(Boolean)
          .join('|'),
        tops: lines
          .filter((line) => line.textContent.trim())
          .map((line) => Math.round(line.getBoundingClientRect().top)),
      }
    }, doc)
  // Each note lays out as the one without its definitions.
  for (const [doc, plain] of [
    ['one\n\n[ref]: /x "t"\n\ntwo', 'one\n\ntwo'],
    ['# one\n[a]: /x\n[b]:\n  /y\n\ntwo', '# one\ntwo'],
    ['[ref]: /x\n\none\n\n> [q]: /y\n>\n> two', 'one\n\n> two'],
    ['one\n\ntwo\n\n[ref]: /x\n', 'one\n\ntwo\n'],
    // After a list marker, the item's text shows beside the marker.
    ['- [r]: /x\n\n  two', '- two'],
    ['1. [r]: /x\n\n   two', '1. two'],
    // Definitions after the first one in the item hide with it.
    ['- [a]: /x\n  [b]: /y\n\n  two', '- two'],
    ['- [a]: /x\n\n  [b]: /y\n\n  two', '- two'],
    ['1. [a]: /x\n   [a]: /y\n\n   two', '1. two'],
    ['> - [a]: /x\n>   [b]: /y\n>\n>   two', '> - two'],
  ]) {
    const shown = await layout(doc)
    const expected = await layout(plain)
    assert.equal(shown.text, expected.text, doc)
    assert.deepEqual(shown.tops, expected.tops, doc)
  }
  // Arrow keys stay on the last shown block before a trailing definition,
  // and a note of definitions alone keeps them hidden.
  for (const doc of ['body\n\n[r]: /x', '[r]: /x', '- [r]: /x\n\n  two']) {
    await harness.evaluate(async (doc) => {
      const preview = window.livePreview
      await preview.mount(doc, { width: 800, height: 600 }, { editable: true })
      const view = preview.view()
      view.focus()
      view.dispatch({ selection: { anchor: 0 } })
      await preview.settle()
    }, doc)
    const shown = []
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown']) {
      await harness.keyboard.press(key)
      shown.push(
        await harness.evaluate(async () => {
          await window.livePreview.settle()
          return [...document.querySelectorAll('.cm-line')].some((line) =>
            line.textContent.includes('[r]'),
          )
        }),
      )
    }
    assert.deepEqual(shown, [false, false, false, false], doc)
  }
  const doc = 'one\n\n[ref]: /x\n\ntwo'
  const definition = { from: doc.indexOf('['), to: doc.indexOf('two') - 1 }
  const result = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    await preview.mount(doc, { width: 800, height: 600 }, { editable: true })
    const view = preview.view()
    view.focus()
    view.dispatch({ selection: { anchor: 0 } })
    await preview.settle()
    return {
      lines: [...document.querySelectorAll('.cm-line')].map((line) =>
        line.textContent.trim(),
      ),
    }
  }, doc)
  assert.ok(!result.lines.includes('[ref]: /x'), JSON.stringify(result))
  // Arrow keys step over the hidden lines.
  const heads = []
  for (let step = 0; step < 4; step++) {
    await harness.keyboard.press('ArrowDown')
    heads.push(
      await harness.evaluate(
        () => window.livePreview.view().state.selection.main.head,
      ),
    )
  }
  assert.ok(
    heads.every((head) => head < definition.from || head > definition.to),
    JSON.stringify({ heads, definition }),
  )
  assert.equal(heads.at(-1), doc.length)
  // A selection from the definition's first character shows it too.
  assert.equal(
    await harness.evaluate(async (from) => {
      const preview = window.livePreview
      preview.view().dispatch({ selection: { anchor: from, head: from + 5 } })
      await preview.settle()
      return [...document.querySelectorAll('.cm-line')].some(
        (line) => line.textContent.trim() === '[ref]: /x',
      )
    }, definition.from),
    true,
  )
  // A caret placed in the definition shows it, and typing stays in it.
  const typed = await harness.evaluate(async (at) => {
    const preview = window.livePreview
    const view = preview.view()
    view.dispatch({ selection: { anchor: at } })
    await preview.settle()
    const shown = [...document.querySelectorAll('.cm-line')].some(
      (line) => line.textContent.trim() === '[ref]: /x',
    )
    return { shown }
  }, doc.indexOf('/x') + 2)
  assert.equal(typed.shown, true)
  await harness.keyboard.type('yz')
  const shownLine = () =>
    harness.evaluate(async () => {
      await window.livePreview.settle()
      return [...document.querySelectorAll('.cm-line')].some(
        (line) => line.textContent.trim() === '[ref]: /xyz',
      )
    })
  assert.equal(await shownLine(), true)
  // Arrow keys move inside a shown definition without hiding it.
  await harness.keyboard.press('ArrowLeft')
  assert.equal(await shownLine(), true)
  /** Whether no line shows the definition. */
  const hidden = () =>
    ![...document.querySelectorAll('.cm-line')].some((line) =>
      line.textContent.includes('[ref]'),
    )
  await harness.evaluate(() => window.livePreview.view().contentDOM.blur())
  // Blur reaches the view after its focus handling settles, which can take
  // more than a frame under load: wait for the definition to hide.
  await harness.waitForFunction(hidden).catch((error) => {
    if (error.name !== 'TimeoutError') throw error
  })
  const after = {
    doc: await harness.evaluate(() =>
      window.livePreview.view().state.doc.toString(),
    ),
    hidden: await harness.evaluate(hidden),
  }
  assert.deepEqual(after, { doc: 'one\n\n[ref]: /xyz\n\ntwo', hidden: true })
})

test('links whose destination spans lines render on one line while mounting and scrolling', {
  timeout: 90000,
}, async () => {
  const errors = []
  const pageError = (error) => errors.push(error.message)
  const consoleError = (message) => {
    if (message.type() === 'error') errors.push(message.text())
  }
  harness.on('pageerror', pageError)
  harness.on('console', consoleError)
  try {
    for (const [doc, lines] of [
      ['[label](https://example.com/\n "title")\n\nend', ['label', 'end']],
      ['[label](\nhttps://example.com/\n)\n\nend', ['label', 'end']],
      ['[long\nlabel](https://example.com/)\n\nend', ['long label', 'end']],
      ['hello\n`` some\ncode ``\n\nend', ['hello some code', 'end']],
    ]) {
      const text = await harness.evaluate(async (doc) => {
        await window.livePreview.mount(doc, { width: 800, height: 600 })
        await window.livePreview.settle()
        return [...document.querySelectorAll('.cm-line')]
          .map((line) => line.textContent.replace(/\s+/g, ' ').trim())
          .filter(Boolean)
      }, doc)
      assert.deepEqual(text, lines, JSON.stringify(doc))
    }
    // Each scrolled viewport builds decorations for newly visible links.
    const shown = await harness.evaluate(async () => {
      const doc = Array.from(
        { length: 2000 },
        (_, i) => `para ${i} [link ${i}](\nhttps://example.com/${i}\n "t")`,
      ).join('\n\n')
      const preview = window.livePreview
      await preview.mount(doc, { width: 800, height: 600 })
      const view = preview.view()
      let links = 0
      for (let step = 1; step <= 20; step++) {
        view.dispatch({
          selection: { anchor: Math.floor((doc.length * step) / 20) },
          scrollIntoView: true,
        })
        await preview.settle()
        links += document.querySelectorAll('.hibi-lp-link').length
      }
      return links
    })
    assert.ok(shown > 20, `${shown}`)
    assert.deepEqual(errors, [])
  } finally {
    harness.off('pageerror', pageError)
    harness.off('console', consoleError)
  }
})

test('reference links render the labels the note defines and keep their brackets otherwise', {
  timeout: 60000,
}, async () => {
  const doc = [
    'full [text][REF] end',
    'collapsed [Ref][] end',
    'shortcut [ref] end',
    'spaced [x][a\nb] end',
    '[**bold** words\non two lines][ref] end',
    'missing [nope] and [t][nope] and [**kept**][nope]',
    'inline [site](https://example.com/) end',
    // Labels match definitions trimmed and case folded, as navigation reads them.
    'padded [t][ A\tB ] end',
    'folded [ẞ] end',
  ].join('\n\n')
  const shown = await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    preview.references.defined = new Set(['ref', 'a b', 'ss'])
    preview.references.titles = { ref: 'Go there' }
    preview.references.asked = []
    await preview.mount(doc, { width: 800, height: 600 }, { references: true })
    await preview.settle()
    return {
      lines: [...document.querySelectorAll('.cm-line')]
        .map((line) => line.textContent.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
      roles: [
        ...new Set(
          [...document.querySelectorAll('.hibi-lp-link')].map((link) =>
            link.getAttribute('role'),
          ),
        ),
      ],
      // Titles of defined labels, as the rich view shows them, per line.
      titles: [...document.querySelectorAll('.cm-line')]
        .map((line) => line.querySelector('.hibi-lp-link'))
        .filter(Boolean)
        .map((link) => link.getAttribute('title')),
      // Link text per line, which a widget inside it may split.
      links: [...document.querySelectorAll('.cm-line')]
        .map((line) =>
          [...line.querySelectorAll('.hibi-lp-link')]
            .filter((link) => !link.parentElement.closest('.hibi-lp-link'))
            .map((link) => link.textContent)
            .join('')
            .replace(/\s+/g, ' '),
        )
        .filter(Boolean),
      strong: [...document.querySelectorAll('.hibi-lp-strong')].map(
        (node) => node.textContent,
      ),
      asked: [...preview.references.asked].sort(),
    }
  }, doc)
  assert.deepEqual(shown.lines, [
    'full text end',
    'collapsed Ref end',
    'shortcut ref end',
    'spaced x end',
    'bold words on two lines end',
    'missing [nope] and [t][nope] and [kept][nope]',
    'inline site end',
    'padded t end',
    'folded ẞ end',
  ])
  assert.deepEqual(shown.links, [
    'text',
    'Ref',
    'ref',
    'x',
    'bold words on two lines',
    'site',
    't',
    'ẞ',
  ])
  assert.deepEqual(shown.roles, ['link'])
  assert.deepEqual(shown.titles, [
    'Go there',
    'Go there',
    'Go there',
    null,
    'Go there',
    null,
    null,
    null,
  ])
  // Formatting inside a reference's text renders whether or not it resolves.
  assert.deepEqual(shown.strong, ['bold', 'kept'])
  // Each drawn label is asked about once, normalized as definitions are.
  assert.deepEqual(shown.asked, ['a b', 'nope', 'ref', 'ss'])
})

test('reference labels follow definition changes after an edit and ask only about drawn labels in a 50 MiB note', {
  timeout: 120000,
}, async () => {
  const changed = await harness.evaluate(async () => {
    const preview = window.livePreview
    preview.references.defined = new Set(['ref'])
    preview.references.asked = []
    await preview.mount('see [ref] here\n\nlast', undefined, {
      references: true,
      editable: true,
    })
    await preview.settle()
    const before = document.querySelectorAll('.hibi-lp-link').length
    // The definition goes away with an edit elsewhere in the note.
    preview.references.defined = new Set()
    const view = preview.view()
    view.dispatch({ changes: { from: view.state.doc.length, insert: '!' } })
    const until = (check) =>
      new Promise((resolve) => {
        const poll = () =>
          check() ? resolve(true) : requestAnimationFrame(poll)
        poll()
      })
    await until(() => !document.querySelector('.hibi-lp-link'))
    return {
      before,
      after: document.querySelectorAll('.hibi-lp-link').length,
      text: document.querySelector('.cm-line').textContent,
      asked: preview.references.asked,
    }
  })
  assert.deepEqual(changed, {
    before: 1,
    after: 0,
    text: 'see [ref] here',
    asked: ['ref', 'ref'],
  })
  const scale = await harness.evaluate(async () => {
    const preview = window.livePreview
    const unit = Array.from(
      { length: 50 },
      (_, i) => `Paragraph with [label ${i}][r${i}] and [r${i}] words.\n\n`,
    ).join('')
    preview.references.defined = new Set(
      Array.from({ length: 50 }, (_, i) => `r${i}`),
    )
    preview.references.asked = []
    const doc = unit.repeat(Math.ceil((50 * 1024 * 1024) / unit.length))
    // Earlier cases leave the pane scrolled; this note opens at its start.
    document.querySelector('.rich-pane').scrollTop = 0
    await preview.mount(doc, { width: 800, height: 600 }, { references: true })
    while (!document.querySelector('.hibi-lp-link')) await preview.settle()
    const opened = {
      length: preview.view().state.doc.length,
      asked: preview.references.asked.length,
      links: document.querySelectorAll('.hibi-lp-link').length,
    }
    const view = preview.view()
    view.dispatch({
      selection: { anchor: Math.floor(doc.length / 2) },
      scrollIntoView: true,
    })
    await preview.settle()
    await preview.settle()
    return {
      opened,
      scrolled: preview.references.asked.length,
      requested: preview.referenceWork.requested,
    }
  })
  assert.ok(scale.opened.length > 50 * 1024 * 1024)
  assert.ok(scale.opened.links > 0, JSON.stringify(scale))
  // Labels drawn on screen, at most the 50 distinct ones, never the note's.
  assert.ok(scale.opened.asked <= 50, JSON.stringify(scale))
  assert.ok(scale.scrolled <= 100, JSON.stringify(scale))
  // Layout hides labels on later lines over parsed text past the viewport
  // too, but only labels of lines drawn are asked about.
  const multiline = await harness.evaluate(async () => {
    const preview = window.livePreview
    preview.references.defined = { has: () => true }
    preview.references.asked = []
    const drawn = new Set()
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          for (const [, number] of (node.textContent ?? '').matchAll(
            /link (\d+)/g,
          ))
            drawn.add(number)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    const count = Math.ceil((50 * 1024 * 1024) / 40)
    const doc = Array.from(
      { length: count },
      (_, i) => `Paragraph [link ${i}][label\n${i}] words.`,
    ).join('\n\n')
    // The case before leaves the pane scrolled to the middle of its note.
    document.querySelector('.rich-pane').scrollTop = 0
    await preview.mount(doc, { width: 800, height: 600 }, { references: true })
    while (!document.querySelector('.hibi-lp-link')) await preview.settle()
    await preview.settle()
    observer.disconnect()
    const asked = preview.references.asked
    return {
      length: doc.length,
      asked: asked.length,
      drawn: drawn.size,
      undrawn: asked.filter((label) => !drawn.has(label.split(' ')[1])).length,
    }
  })
  assert.ok(multiline.length > 50 * 1024 * 1024)
  assert.ok(multiline.asked > 0, JSON.stringify(multiline))
  assert.equal(multiline.undrawn, 0, JSON.stringify(multiline))
})

test('code keeps sideways scrolling through a pending reparse and an offscreen edit', async () => {
  const doc =
    '# Wide code\n\n\x60\x60\x60js\n' +
    `${'const horizontal = 42; '.repeat(50)}\n`.repeat(80) +
    '\x60\x60\x60\n\n' +
    'After the code.\n\n'.repeat(100)
  const box = '.hibi-lp-codescroll'
  // A redraw may take the box away for a moment, so each check finds it anew.
  const scrolledTo = async (text, left) => {
    try {
      await harness.waitForFunction(
        ({ selector, text, left }) => {
          const block = document.querySelector(selector)
          return (
            !window.livePreview.settling() &&
            block?.textContent.includes(text) &&
            block.scrollWidth > block.clientWidth &&
            Math.abs(block.scrollLeft - left) <= 1
          )
        },
        { selector: box, text, left },
        { timeout: 8000 },
      )
    } catch (error) {
      // Name the condition that never held.
      const shown = await harness.evaluate((selector) => {
        const block = document.querySelector(selector)
        return {
          settling: window.livePreview.settling(),
          text: block ? block.textContent.slice(0, 40) : null,
          scrollLeft: block?.scrollLeft,
          scrollWidth: block?.scrollWidth,
          clientWidth: block?.clientWidth,
        }
      }, box)
      throw new Error(
        `${error.message} Wanted ${JSON.stringify({ text, left })}, shown ${JSON.stringify(shown)}.`,
        { cause: error },
      )
    }
  }
  await harness.evaluate(async (doc) => {
    document.querySelector('.rich-pane').scrollTop = 0
    await window.livePreview.mount(
      doc,
      { width: 800, height: 600 },
      { slice: 0 },
    )
  }, doc)
  const ready = await harness.waitForFunction(
    (selector) => {
      const preview = window.livePreview
      const initial = document.querySelector(selector)
      // Check readiness and edit in one task: an idle redraw may replace the box.
      if (
        preview.settling() ||
        !initial?.textContent.includes('horizontal') ||
        initial.scrollWidth <= initial.clientWidth
      )
        return false
      const view = preview.view()
      // One bounded parse step leaves the changed block out of the new tree;
      // its existing wrapper remains on screen until the reparse finishes.
      view.dispatch({
        changes: { from: view.state.doc.line(4).from, insert: '// pending\n' },
      })
      const block = document.querySelector(selector)
      let parsed = false
      for (
        let node = preview.tree().resolve(view.posAtDOM(block), 1);
        node;
        node = node.parent
      )
        parsed ||= node.name === 'FencedCode' || node.name === 'CodeBlock'
      block.scrollLeft = (block.scrollWidth - block.clientWidth) / 2
      const requested = block.scrollLeft
      block.scrollIntoView({ block: 'end' })
      // Run the pending viewport draw before the queued native scroll event.
      view.measure()
      return { settling: preview.settling(), parsed, requested }
    },
    box,
    { timeout: 8000 },
  )
  const pending = await ready.jsonValue()
  assert.ok(pending.settling && !pending.parsed, JSON.stringify(pending))
  assert.ok(pending.requested > 0, JSON.stringify(pending))
  await scrolledTo('horizontal', pending.requested)

  // Visit another block so returning restores the first block's saved position.
  await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    view.dispatch({
      changes: {
        from: view.state.doc.length,
        insert: `\n\`\`\`js\n${'const second = "second block"; '.repeat(40)}\n\`\`\`\n`,
      },
    })
    preview.scrollTo(view.state.doc.length)
  })
  await scrolledTo('second block', 0)
  await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    view.dispatch({
      changes: [
        { from: 0, insert: 'Before the code.\n\n' },
        { from: view.state.doc.line(4).from, insert: '// first\n' },
      ],
    })
    // Returning to a code caret would also ask to reveal its column.
    preview.scrollTo(0)
  })
  await scrolledTo('horizontal', pending.requested)
})

test('a removed code block leaves its sideways scroll to no later block', async () => {
  const wide = `${'const horizontal = 42; '.repeat(50)}\n`
  const lefts = await harness.evaluate(async (wide) => {
    const preview = window.livePreview
    const scrollFirst = async () => {
      const block = document.querySelector('.hibi-lp-codescroll')
      const scrolled = new Promise((done) =>
        block.addEventListener('scroll', done, { once: true }),
      )
      block.scrollLeft = 400
      await scrolled
    }
    const leftsNow = () =>
      [...document.querySelectorAll('.hibi-lp-codescroll')].map(
        (block) => block.scrollLeft,
      )
    const code = `\x60\x60\x60js\n${wide.repeat(3)}\x60\x60\x60\n\n`

    await preview.mount(`# Title\n\n${code}After the code.\n\n${code}`, {
      width: 800,
      height: 600,
    })
    await preview.settle()
    await scrollFirst()
    let view = preview.view()
    view.dispatch({ changes: { from: 9, to: 9 + code.length } })
    await preview.settle()
    // The blank line above opens a fence, so the text after the block is code.
    view.dispatch({ changes: { from: 8, insert: '\x60\x60\x60' } })
    await preview.settle()
    const fenceAbove = leftsNow()

    await preview.mount(`# Title\n\n${code}`, { width: 800, height: 600 })
    await preview.settle()
    await scrollFirst()
    view = preview.view()
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: `    ${wide}` },
    })
    await preview.settle()
    return { fenceAbove, replaced: leftsNow() }
  }, wide)
  assert.deepEqual(lefts, { fenceAbove: [0], replaced: [0] })
})

test('an edit above keeps a sideways scroll whose event has not fired', async () => {
  const wide = `${'const horizontal = 42; '.repeat(50)}\n`
  const left = await harness.evaluate(async (wide) => {
    const preview = window.livePreview
    await preview.mount(
      `# Title\n\n\x60\x60\x60js\n${wide.repeat(3)}\x60\x60\x60\n`,
      { width: 800, height: 600 },
    )
    await preview.settle()
    const view = preview.view()
    // The edit takes the box off screen in this task, before its scroll event.
    document.querySelector('.hibi-lp-codescroll').scrollLeft = 400
    view.dispatch({ changes: { from: 0, insert: 'Above.\n\n'.repeat(2000) } })
    await preview.settle()
    preview.scrollTo(view.state.doc.length)
    await preview.settle()
    return document.querySelector('.hibi-lp-codescroll')?.scrollLeft
  }, wide)
  assert.equal(left, 400)
})

test('a structural edit at the top of a 50 MiB note parses a bounded window and converges in idle slices', {
  timeout: 180000,
}, async () => {
  const unit = '# heading\n\nparagraph words\n\n- one\n- two\n\n> quote\n\n'
  // One parse step per transaction: each step reads a bounded range.
  const length = await harness.evaluate(async (unit) => {
    await window.livePreview.mount(
      unit.repeat(Math.ceil((50 * 1024 * 1024) / unit.length)),
      undefined,
      { slice: 0 },
    )
    return window.livePreview.view().state.doc.length
  }, unit)
  await harness.waitForFunction(() => document.querySelector('.hibi-lp-h1'))
  /** One transaction's parse work: a step never drains the rest of the note. */
  const step = (spec) =>
    harness.evaluate((spec) => {
      const preview = window.livePreview
      preview.reset()
      preview.view().dispatch(spec)
      return { ...preview.probe }
    }, spec)
  const bounded = (counts, label) => {
    assert.ok(
      counts.scannedUnits <= 160 * 1024,
      `${label} ${JSON.stringify(counts)}`,
    )
    assert.ok(
      counts.parsedUnits <= 64 * 1024,
      `${label} ${JSON.stringify(counts)}`,
    )
  }
  // Opening a fence makes the rest of the note one code block.
  const opened = await step({ changes: { from: 0, insert: '~~~\n' } })
  bounded(opened, 'open')
  await harness.waitForFunction(
    () =>
      document.querySelectorAll('.hibi-lp-codeblock').length > 5 &&
      !document.querySelector('.hibi-lp-h1'),
  )
  // A far jump scans toward the middle in idle slices; typing meanwhile stays bounded.
  await harness.evaluate(
    (middle) => {
      const view = window.livePreview.view()
      view.dispatch({ selection: { anchor: middle }, scrollIntoView: true })
    },
    Math.floor(length / 2),
  )
  const typed = []
  for (let key = 0; key < 5; key++)
    typed.push(await step({ changes: { from: 15 + key, insert: 'x' } }))
  for (const counts of typed) bounded(counts, 'type')
  await harness.waitForFunction(
    (middle) => {
      const view = window.livePreview.view()
      return [...document.querySelectorAll('.hibi-lp-codeblock')].some(
        (line) => Math.abs(view.posAtDOM(line) - middle) < 20000,
      )
    },
    Math.floor(length / 2),
    { timeout: 150000 },
  )
  const closed = await step({
    changes: { from: length + 9, insert: '\n~~~\n' },
  })
  bounded(closed, 'close')
  const unfenced = await step({ changes: { from: 0, to: 4 } })
  bounded(unfenced, 'unfence')
  console.log(JSON.stringify({ opened, typed: typed[0], closed, unfenced }))
})

test('formatting in a giant list stays drawn while an edit inside its window is reparsed', {
  timeout: 90000,
}, async () => {
  const doc = Array.from(
    { length: 20000 },
    (_, i) => `- item **${i}** text`,
  ).join('\n')
  // One parse step per transaction, so an edit's reparse spans several.
  await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    await preview.mount(doc, { width: 800, height: 600 }, { slice: 0 })
    preview.scrollTo(preview.view().state.doc.line(10000).from)
  }, doc)
  await harness.waitForFunction(
    () => document.querySelectorAll('.hibi-lp-strong').length > 10,
  )
  await harness.waitForFunction(() => !window.livePreview.settling())
  const result = await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    const before = document.querySelectorAll('.hibi-lp-strong').length
    const line = view.state.doc.line(10005)
    view.dispatch({ changes: { from: line.to, insert: ' **new**' } })
    return {
      before,
      after: document.querySelectorAll('.hibi-lp-strong').length,
      settling: preview.settling(),
    }
  })
  // The edit's reparse is unfinished, and what was drawn stays, mapped.
  assert.ok(result.settling, JSON.stringify(result))
  assert.ok(result.after >= result.before, JSON.stringify(result))
  // The reparse lands in idle slices with the edit formatted.
  await harness.waitForFunction(() =>
    [...document.querySelectorAll('.hibi-lp-strong')].some(
      (node) => node.textContent === 'new',
    ),
  )
  // Line breaks typed or pasted into hidden syntax while a reparse is
  // pending drop the replacements they split instead of throwing.
  await harness.waitForFunction(() => !window.livePreview.settling())
  const split = await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    const errors = []
    for (const insert of ['\n', 'a\nb\nc']) {
      const line = view.state.doc.line(10006)
      try {
        // Between the hidden list marker and the space after it.
        view.dispatch({ changes: { from: line.from + 1, insert } })
      } catch (error) {
        errors.push(String(error))
      }
    }
    return { errors, settling: preview.settling() }
  })
  assert.deepEqual(split.errors, [], JSON.stringify(split))
  assert.ok(split.settling, JSON.stringify(split))
})

test('heading names and outer link wrappers stay mapped through a pending reparse', {
  timeout: 90000,
}, async () => {
  const doc = Array.from(
    { length: 20000 },
    (_, i) => `- ## pre[**fix ${i}**](b.md)ed`,
  ).join('\n')
  const cdp = await harness.context().newCDPSession(harness)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await harness.evaluate(async (doc) => {
    const preview = window.livePreview
    await preview.mount(
      doc,
      { width: 800, height: 600 },
      {
        slice: 0,
        editable: true,
        history: true,
      },
    )
    preview.scrollTo(preview.view().state.doc.line(10000).from)
  }, doc)
  await harness
    .getByRole('heading', { name: 'prefix 9999ed', exact: true })
    .waitFor()
  await harness.waitForFunction(() => !window.livePreview.settling())
  const pending = await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    const line = view.state.doc.line(10000)
    const at = line.from + line.text.indexOf('fix') + 3
    view.focus()
    view.dispatch({ selection: { anchor: at } })
    view.dispatch({ changes: { from: at, insert: 'x' } })
    const headings = [
      ...view.contentDOM.querySelectorAll('[role="heading"]'),
    ].filter((node) => node.textContent.includes('fixx 9999'))
    return {
      settling: preview.settling(),
      names: headings.map((node) => node.getAttribute('aria-label')),
      links: headings.map(
        (node) => node.querySelectorAll('[role="link"]').length,
      ),
    }
  })
  assert.ok(pending.settling, JSON.stringify(pending))
  assert.deepEqual(pending.names, ['prefixx 9999ed'])
  assert.deepEqual(pending.links, [1])
  await harness.waitForFunction(() => !window.livePreview.settling())
  assert.equal(
    await harness
      .getByRole('heading', { name: 'prefixx 9999ed', exact: true })
      .getByRole('link')
      .count(),
    1,
  )
  assert.ok(await harness.evaluate(() => window.livePreview.undo()))
  await harness.waitForFunction(() => !window.livePreview.settling())
  assert.equal(
    await harness.evaluate(() =>
      window.livePreview.view().state.doc.toString(),
    ),
    doc,
  )
  assert.equal(
    await harness
      .getByRole('heading', { name: 'prefix 9999ed', exact: true })
      .getByRole('link')
      .count(),
    1,
  )
})

test('ordered list numbers in a 20,000-item list come from cached item offsets', {
  timeout: 90000,
}, async () => {
  const doc = Array.from(
    { length: 20000 },
    (_, i) => `${i + 1}. item ${i}`,
  ).join('\n')
  await harness.evaluate(async (doc) => {
    await window.livePreview.mount(doc, { width: 800, height: 600 })
    const view = window.livePreview.view()
    view.dispatch({ selection: { anchor: doc.length }, scrollIntoView: true })
  }, doc)
  await harness.waitForFunction(() =>
    [...document.querySelectorAll('.hibi-lp-list-ordered')].some((line) =>
      line.textContent.includes('item 19999'),
    ),
  )
  const result = await harness.evaluate(async () => {
    const preview = window.livePreview
    const view = preview.view()
    // Count sibling reads through the node prototypes while the visible items restyle.
    let reads = 0
    const restore = []
    const tree = preview.tree()
    const at = view.state.doc.length
    for (const node of [tree.topNode, tree.resolveInner(at, -1)])
      for (
        let proto = Object.getPrototypeOf(node);
        proto;
        proto = Object.getPrototypeOf(proto)
      )
        for (const name of ['prevSibling', 'nextSibling']) {
          const descriptor = Object.getOwnPropertyDescriptor(proto, name)
          if (
            !descriptor?.get ||
            restore.some(([p, n]) => p === proto && n === name)
          )
            continue
          restore.push([proto, name, descriptor])
          Object.defineProperty(proto, name, {
            ...descriptor,
            get() {
              reads++
              return descriptor.get.call(this)
            },
          })
        }
    // Scrolling within the parsed window restyles items from cached offsets.
    preview.scrollTo(view.state.doc.line(19970).from)
    await preview.settle()
    await preview.settle()
    const scrolled = reads
    reads = 0
    // An edit rebuilds the window around the viewport, not the list before it.
    view.dispatch({ changes: { from: at, insert: 'x' } })
    await preview.settle()
    const edited = reads
    for (const [proto, name, descriptor] of restore)
      Object.defineProperty(proto, name, descriptor)
    const numbers = Object.fromEntries(
      [...document.querySelectorAll('.hibi-lp-list-ordered')].map((line) => [
        line.textContent.trim(),
        line.style.counterSet,
      ]),
    )
    return { scrolled, edited, numbers }
  })
  assert.equal(
    result.numbers['item 19999x'],
    'list-item 20000',
    JSON.stringify(result.numbers),
  )
  assert.equal(result.numbers['item 19990'], 'list-item 19991')
  // Before the cache, ten visible items near the end read about 200,000 siblings.
  assert.ok(result.scrolled < 1000, JSON.stringify(result.scrolled))
  assert.ok(result.edited < 10000, JSON.stringify(result.edited))
})

test('code language changes reparse only the code on screen of a 50 MiB note', {
  timeout: 120000,
}, async (t) => {
  await harness.evaluate(async () => {
    const unit =
      '## Section\n\nWords between blocks.\n\n```js\nconst value = 1\n```\n\n```rust\nfn main() {}\n```\n\n'
    // A parse finishes in the transaction that starts it.
    await window.livePreview.mount(
      unit.repeat(Math.ceil((50 * 1024 * 1024) / unit.length)),
      { width: 800, height: 600 },
      { slice: Number.POSITIVE_INFINITY, worker: true },
    )
    // Idle time parses ahead of the screen; held, it counts in no change.
    window.holdIdle = () => {
      const idle = window.requestIdleCallback
      window.requestIdleCallback = () => 0
      return () => {
        window.requestIdleCallback = idle
      }
    }
    window.codeKeywords = (text) =>
      [
        ...document.querySelectorAll('.hibi-lp-codeblock .hibi-token-keyword'),
      ].filter((token) => token.textContent === text).length
  })
  // Use the boundary-worker setup deadline before the 10 s lifecycle checks.
  const started = Date.now()
  await harness
    .waitForFunction(
      () => {
        const { probe, workerState } = window.livePreview
        return (
          workerState.errors.length ||
          (workerState.ready && probe.adoptionSlices === workerState.pages)
        )
      },
      undefined,
      { timeout: 120000 },
    )
    .catch(async (error) => {
      t.diagnostic(
        JSON.stringify(
          await harness.evaluate(() => ({
            ...window.livePreview.workerState,
            ...window.livePreview.probe,
          })),
        ),
      )
      throw error
    })
  const bootstrap = await harness.evaluate(() => ({
    ...window.livePreview.workerState,
    adopted: window.livePreview.probe.adoptionSlices,
  }))
  t.diagnostic(
    JSON.stringify({ bootstrapMs: Date.now() - started, ...bootstrap }),
  )
  assert.deepEqual(bootstrap.errors, [])
  const keywords = (text, shown) =>
    harness.waitForFunction(
      ({ text, shown }) => window.codeKeywords(text) > 0 === shown,
      { text, shown },
    )
  // Work of one change: the parse it starts, without idle parsing ahead.
  const measure = (change) =>
    harness.evaluate(async (change) => {
      const preview = window.livePreview
      await preview.settle()
      const release = window.holdIdle()
      try {
        preview.reset()
        if (change === 'disable') preview.setCodeLanguage('javascript', false)
        else preview.hide(false)
        await preview.settle()
        return {
          ...preview.probe,
          keywords: window.codeKeywords('const'),
          blocks: document.querySelectorAll('.hibi-lp-codeblock').length,
        }
      } finally {
        release()
      }
    }, change)
  try {
    // A grammar that loads after the first parse reaches the parsed blocks.
    await keywords('fn', true)
    await keywords('const', true)
    const disabled = await measure('disable')
    // A hidden view waits: no parse and no change until it is shown.
    await harness.evaluate(() => window.livePreview.hide(true))
    await harness.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('.rich-pane')).visibility ===
        'hidden',
    )
    const hidden = await harness.evaluate(async () => {
      const preview = window.livePreview
      await preview.settle()
      const release = window.holdIdle()
      try {
        preview.reset()
        preview.setCodeLanguage('javascript', true)
        await preview.settle()
        await preview.settle()
        return { ...preview.probe, keywords: window.codeKeywords('const') }
      } finally {
        release()
      }
    })
    const shown = await measure('show')
    // Code parsed before its language changed parses again when it returns to the screen.
    const scanned = await harness.evaluate(() => {
      const preview = window.livePreview
      const { doc } = preview.view().state
      const before = preview.probe.scannedUnits
      preview.scrollTo(doc.lineAt(Math.floor(doc.length / 2)).from)
      return before
    })
    await harness.waitForFunction(
      () =>
        window.livePreview.view().viewport.from > 1024 * 1024 &&
        window.codeKeywords('const') > 0,
    )
    assert.equal(
      await harness.evaluate(() => window.livePreview.probe.scannedUnits),
      scanned,
      'the indexed jump must not scan the note on the main thread',
    )
    assert.deepEqual(
      await harness.evaluate(() => window.livePreview.workerState.errors),
      [],
    )
    await harness.evaluate(() =>
      window.livePreview.setCodeLanguage('javascript', false),
    )
    await keywords('const', false)
    await harness.evaluate(() => window.livePreview.scrollTo(0))
    await harness.waitForFunction(
      () =>
        window.livePreview.view().viewport.from === 0 &&
        window.codeKeywords('fn') > 0 &&
        window.codeKeywords('const') === 0,
    )
    console.log(JSON.stringify({ disabled, hidden, shown }))
    assert.equal(hidden.parsedUnits, 0, JSON.stringify(hidden))
    assert.equal(hidden.keywords, 0)
    assert.equal(disabled.keywords, 0)
    assert.ok(shown.keywords > 0, JSON.stringify(shown))
    // The code on screen and the chunks it straddles parse again, not the note.
    for (const result of [disabled, shown]) {
      assert.ok(result.blocks > 4, JSON.stringify(result))
      assert.ok(result.parsedChunks <= 4, JSON.stringify(result))
      assert.ok(result.parsedUnits <= 4 * 4096, JSON.stringify(result))
    }
  } finally {
    await harness.evaluate(() =>
      window.livePreview.setCodeLanguage('javascript', true),
    )
  }
})

test('a code language change inside one 50 MiB fence parses only the code on screen', {
  timeout: 240000,
}, async () => {
  // A worker indexing the note is covered in formatted-boundary-worker.
  await harness.evaluate(async () => {
    const line = 'const value = 1\n'
    await window.livePreview.mount(
      `\`\`\`js\n${line.repeat(Math.ceil((50 * 1024 * 1024) / line.length))}\`\`\`\n\nend\n`,
      { width: 800, height: 600 },
      { editable: true },
    )
    window.codeKeywords = () =>
      [
        ...document.querySelectorAll('.hibi-lp-codeblock .hibi-token-keyword'),
      ].filter((token) => token.textContent === 'const').length
    const preview = window.livePreview
    preview.scrollTo(preview.view().state.doc.length - 2048)
  })
  await harness.waitForFunction(
    () =>
      window.livePreview.view().viewport.from > 40 * 1024 * 1024 &&
      window.codeKeywords() > 0 &&
      !window.livePreview.settling(),
    undefined,
    { timeout: 90000 },
  )
  try {
    // Turning the language off and on again near the fence's far end keeps
    // the fence's known bounds: a scan of the lines on screen rather than of
    // the fence, and at most its window around the screen parses again.
    for (const enabled of [false, true]) {
      await harness.evaluate(async (enabled) => {
        const preview = window.livePreview
        await preview.settle()
        preview.reset()
        preview.setCodeLanguage('javascript', enabled)
      }, enabled)
      await harness.waitForFunction(
        (enabled) =>
          window.codeKeywords() > 0 === enabled &&
          !window.livePreview.settling(),
        enabled,
      )
      const result = await harness.evaluate(() => window.livePreview.probe)
      const label = JSON.stringify({ enabled, ...result })
      console.log(label)
      assert.ok(result.scannedUnits <= 16 * 1024, label)
      assert.ok(result.parsedUnits <= 2 * 64 * 1024, label)
    }
  } finally {
    await harness.evaluate(() =>
      window.livePreview.setCodeLanguage('javascript', true),
    )
  }
})

test('selecting the whole note includes the hidden fences at its ends', {
  timeout: 30000,
}, async () => {
  const code = '```js\nconst answer = 42\n```'
  // Select-all covers the text after hidden metadata, as the frontmatter view's Mod-a does.
  for (const metadata of ['', '---\ntitle: test\n---\n\n']) {
    const doc = metadata + code
    const result = await harness.evaluate(
      async ({ doc, metadata }) => {
        const preview = window.livePreview
        await preview.mount(
          doc,
          { width: 800, height: 600 },
          { editable: true, frontmatter: !!metadata },
        )
        const view = preview.view()
        view.dispatch({
          selection: { anchor: metadata.length, head: doc.length },
        })
        const all = view.state.selection.main
        // A caret left on the hidden closing fence still moves beside it.
        view.dispatch({ selection: { anchor: doc.length } })
        return {
          all: [all.anchor, all.head],
          caret: view.state.selection.main.head,
        }
      },
      { doc, metadata },
    )
    assert.deepEqual(result.all, [metadata.length, doc.length], metadata)
    assert.equal(result.caret, doc.indexOf('\n```', metadata.length), metadata)
  }
})

test('pending parse updates do not remap unchanged visible lines', {
  timeout: 60000,
}, async () => {
  await harness.evaluate(() =>
    window.livePreview.mount(
      '## heading\n\nparagraph **bold**\n\n'.repeat(2000),
      { width: 800, height: 600 },
      { slice: 0 },
    ),
  )
  await harness.waitForFunction(() => {
    const preview = window.livePreview
    const { viewport } = preview.view()
    return preview.covered(viewport.from, viewport.to) && !preview.settling()
  })
  const work = await harness.evaluate(() => {
    const preview = window.livePreview
    const view = preview.view()
    const request = window.requestIdleCallback
    const held = []
    window.requestIdleCallback = (callback) => held.push(callback)
    // Count actual position work, independent of how many idle slices a busy
    // machine grants. Empty updates must not walk every drawn blank line.
    const mapping = Object.getPrototypeOf(
      Object.getPrototypeOf(view.state.changes([])),
    )
    const map = mapping.mapPos
    let maps = 0
    try {
      view.dispatch({ changes: { from: 5, insert: 'x' } })
      const settling = preview.settling()
      const before = view.contentDOM.querySelectorAll('.hibi-lp-strong').length
      mapping.mapPos = function (...args) {
        if (this.empty) maps++
        return map.apply(this, args)
      }
      for (let update = 0; update < 20; update++) view.dispatch({})
      return {
        settling,
        before,
        after: view.contentDOM.querySelectorAll('.hibi-lp-strong').length,
        maps,
      }
    } finally {
      mapping.mapPos = map
      window.requestIdleCallback = request
      for (const callback of held) request(callback)
    }
  })
  assert.ok(work.settling, JSON.stringify(work))
  assert.ok(work.before > 0, JSON.stringify(work))
  assert.equal(work.after, work.before)
  assert.ok(work.maps <= 80, JSON.stringify(work))
  await harness.waitForFunction(() => !window.livePreview.settling())
})

test('updates without text changes still reveal, resolve and draw newly visible formatting', {
  timeout: 60000,
}, async () => {
  const session = await harness.context().newCDPSession(harness)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const doc =
    '**one**\n\n[ref]\n\n**two**\n\nend' + '\n\nparagraph **far**'.repeat(2000)
  try {
    await harness.evaluate(async (doc) => {
      const preview = window.livePreview
      document.querySelector('.rich-pane').scrollTop = 0
      preview.references.defined = new Set(['ref'])
      preview.references.titles = { ref: 'Resolved title' }
      await preview.mount(
        doc,
        { width: 800, height: 600 },
        {
          editable: true,
          references: true,
        },
      )
    }, doc)
    // The async reference answer redraws through a refresh effect, without
    // changing source text.
    await harness.locator('.hibi-lp-link[title="Resolved title"]').waitFor()
    await harness.evaluate(() => {
      const view = window.livePreview.view()
      view.focus()
      view.dispatch({ selection: { anchor: 3 } })
    })
    await harness.waitForFunction(() =>
      [...document.querySelectorAll('.cm-line')].some(
        (line) => line.textContent === '**one**',
      ),
    )
    await harness.evaluate(() => {
      const view = window.livePreview.view()
      view.dispatch({
        selection: { anchor: view.state.doc.toString().indexOf('two') + 1 },
      })
    })
    await harness.waitForFunction(() => {
      const lines = [...document.querySelectorAll('.cm-line')].map(
        (line) => line.textContent,
      )
      return lines.includes('one') && lines.includes('**two**')
    })
    await harness.evaluate(() => window.livePreview.view().contentDOM.blur())
    await harness.waitForFunction(() =>
      [...document.querySelectorAll('.cm-line')].some(
        (line) => line.textContent === 'two',
      ),
    )
    await harness.evaluate(() => {
      const preview = window.livePreview
      preview.scrollTo(preview.view().state.doc.length - 5)
    })
    await harness.waitForFunction(() =>
      [...document.querySelectorAll('.hibi-lp-strong')].some(
        (node) => node.textContent === 'far',
      ),
    )
    assert.equal(
      await harness.evaluate(() =>
        window.livePreview.view().state.doc.toString(),
      ),
      doc,
    )
  } finally {
    await session.detach()
  }
})

test('a far viewport reached during an edit reparse becomes formatted when idle work resumes', {
  timeout: 60000,
}, async () => {
  const unit = '# heading\n\nparagraph **bold**\n\n'
  await harness.evaluate(async (unit) => {
    const preview = window.livePreview
    document.querySelector('.rich-pane').scrollTop = 0
    await preview.mount(
      unit.repeat(Math.ceil((1024 * 1024) / unit.length)),
      { width: 800, height: 600 },
      { slice: 0 },
    )
  }, unit)
  await harness.waitForFunction(() => {
    const preview = window.livePreview
    const { viewport } = preview.view()
    return preview.covered(viewport.from, viewport.to) && !preview.settling()
  })
  const pending = await harness.evaluate(async () => {
    const preview = window.livePreview
    const view = preview.view()
    const request = window.requestIdleCallback
    const held = []
    window.requestIdleCallback = (callback) => held.push(callback)
    window.releaseScrollParse = () => {
      window.requestIdleCallback = request
      for (const callback of held) request(callback)
    }
    view.dispatch({ changes: { from: 5, insert: 'x' } })
    const editing = preview.settling()
    const target = view.state.doc.lineAt(
      Math.floor(view.state.doc.length / 2),
    ).from
    preview.scrollTo(target)
    await preview.settle()
    await preview.settle()
    return {
      editing,
      settling: preview.settling(),
      target,
      viewport: view.viewport,
      strong: [...document.querySelectorAll('.hibi-lp-strong')].filter(
        (node) => Math.abs(view.posAtDOM(node) - target) < 20000,
      ).length,
    }
  })
  try {
    assert.ok(pending.editing && pending.settling, JSON.stringify(pending))
    assert.ok(pending.viewport.from > 256 * 1024, JSON.stringify(pending))
    assert.equal(pending.strong, 0, JSON.stringify(pending))
  } finally {
    await harness.evaluate(() => window.releaseScrollParse())
  }
  await harness.waitForFunction(
    (target) => {
      const preview = window.livePreview
      return (
        !preview.settling() &&
        [...document.querySelectorAll('.hibi-lp-strong')].some(
          (node) => Math.abs(preview.view().posAtDOM(node) - target) < 20000,
        )
      )
    },
    pending.target,
    { timeout: 150000 },
  )
})

test('multi-line input over select-all keeps the first block of a note not parsed yet', {
  timeout: 120000,
}, async () => {
  const tail = 'old tail paragraph\n\n'.repeat(120000)
  const notes = [
    ['paragraph', 'first\n\n' + tail],
    ['heading', '## first\n\n' + tail],
    ['list', '- first\n- second\n\n' + tail],
    ['quote', '> first\n\n' + tail],
    ['fence', '```js\nconst a = 1\n```\n\n' + tail],
    ['crlf', 'first\r\n\r\n' + tail.replaceAll('\n', '\r\n')],
  ]
  // Hidden metadata and a byte order mark keep what the parsed note gives.
  const kept = [
    ['frontmatter', '---\ntitle: a\n---\nfirst\n\n' + tail, true],
    ['bom', '\uFEFFfirst\n\n' + tail],
  ]
  // The input as the editor's own multi-line input runs it: the handlers,
  // then the default insert. Held, the view keeps the snapshot it opened with.
  const input = (held) =>
    harness.evaluate(
      async ({ doc, frontmatter, held }) => {
        const preview = window.livePreview
        const setTimer = window.setTimeout
        const idle = window.requestIdleCallback
        const waiting = []
        if (held) {
          window.setTimeout = (run, delay, ...args) =>
            delay
              ? setTimer(run, delay, ...args)
              : waiting.push(() => run(...args)) && 0
          window.requestIdleCallback = (run) =>
            waiting.push(() =>
              run({ timeRemaining: () => 0, didTimeout: true }),
            ) && 0
        }
        try {
          await preview.mount(
            doc,
            { width: 800, height: 600 },
            { slice: 0, editable: true, frontmatter },
          )
          if (!held)
            await new Promise(function wait(resolve) {
              if (preview.covered(0, 1)) resolve()
              else setTimer(() => wait(resolve), 16)
            })
          const view = preview.view()
          const covered = preview.covered(0, 1)
          view.dispatch({
            selection: { anchor: 0, head: view.state.doc.length },
          })
          const before = view.state.doc
          const changes = []
          const dispatch = view.dispatch.bind(view)
          view.dispatch = (...specs) => {
            const transaction = specs[0]?.startState
              ? specs[0]
              : view.state.update(...specs)
            changes.push(transaction.changes)
            return dispatch(transaction)
          }
          const { from, to } = view.state.selection.main
          const insert = () =>
            view.state.update(view.state.replaceSelection('x\ny'))
          const handled = view.state
            .facet(view.constructor.inputHandler)
            .some((handler) => handler(view, from, to, 'x\ny', insert))
          if (!handled) dispatch(insert())
          view.dispatch = dispatch
          const ranges = []
          for (const change of changes)
            change.iterChanges((fromA, toA) => ranges.push([fromA, toA]))
          return {
            covered,
            handled,
            length: before.length,
            ranges,
            text: view.state.doc.toString(),
          }
        } finally {
          window.setTimeout = setTimer
          window.requestIdleCallback = idle
          for (const run of waiting) run()
        }
      },
      {
        doc: held.doc,
        frontmatter: held.frontmatter ?? false,
        held: held.held,
      },
    )
  const results = {}
  for (const [name, doc, frontmatter] of notes) {
    const opened = await input({ doc, frontmatter, held: true })
    results[name] = opened.text
    // The view opened with the note's start not parsed, as a large note does.
    assert.equal(opened.covered, false, name)
    const parsed = await input({ doc, frontmatter, held: false })
    assert.equal(parsed.covered, true, name)
    // The same blocks as once the parse has read the start.
    assert.equal(opened.text, parsed.text, name)
    assert.equal(opened.handled, true, name)
    // One change replaces the whole note.
    assert.deepEqual(opened.ranges, [[0, opened.length]], name)
  }
  assert.equal(results.paragraph, 'x\n\ny')
  for (const [name, doc, frontmatter] of kept) {
    const opened = await input({ doc, frontmatter, held: true })
    const parsed = await input({ doc, frontmatter, held: false })
    assert.equal(opened.text, parsed.text, name)
  }
  // A first block the preview's budget cannot finish keeps the default insert.
  const fence = await input({
    doc: '```js\n' + 'old tail line\n'.repeat(120000) + '```\n',
    held: true,
  })
  assert.deepEqual(
    { covered: fence.covered, handled: fence.handled, text: fence.text },
    { covered: false, handled: false, text: 'x\ny' },
  )
})
