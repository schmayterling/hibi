import assert from 'node:assert/strict'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  electron,
  openInDocumentEditor,
  waitForDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import { clickMenu, pressShortcut } from './keyboard.mjs'
import { waitForAsync } from './poll.mjs'

test('Mermaid and BBCode edit, preview, and export without executing content', {
  timeout: 90000,
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'hibi-diagrams-'))
  const profile = join(temp, 'profile')
  await mkdir(profile)
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify({ bbcode: true }),
  )
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(temp, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  page.on('pageerror', (error) => console.error(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') console.error(message.text())
  })
  page.setDefaultTimeout(15000)
  await waitForDocumentEditor(app, page)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const open = async (name, source, label) => {
    const path = join(temp, name)
    await writeFile(path, source)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      })
    }, path)
    await pressShortcut(app, `${mod}+o`)
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      source,
    )
    if (label !== 'Markdown')
      await page
        .getByRole('textbox', { name: `${label} editor`, exact: true })
        .waitFor()
    await page
      .getByRole('button', { name: /^side-by-side$/i })
      .click()
      .catch(async (error) => {
        console.error((await page.locator('body').innerText()).slice(-4000))
        throw error
      })
    await page
      .getByRole('textbox', { name: `${label} editor`, exact: true })
      .waitFor()
  }
  await open(
    'diagram.mmd',
    `flowchart TD
  A0 --> A1 --> A2 --> A3 --> A4 --> A5 --> A6 --> A7 --> A8 --> A9 --> A10 --> A11 --> A12`,
    'Mermaid',
  )
  const diagram = page.locator('.format-content .mermaid-diagram > svg')
  await diagram.waitFor()
  // Diagram colors are theme variables: a colorscheme change restyles the drawn SVG.
  const colors = () =>
    diagram.evaluate((svg) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--surface)'
      document.body.append(probe)
      const surface = getComputedStyle(probe).color
      probe.remove()
      return {
        fill: getComputedStyle(svg.querySelector('.pele-node rect')).fill,
        surface,
      }
    })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(
    () => document.documentElement.dataset.appearance === 'light',
  )
  const light = await colors()
  assert.equal(light.fill, light.surface)
  await diagram.evaluate((svg) => {
    window.drawnDiagram = svg
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(
    () => document.documentElement.dataset.appearance === 'dark',
  )
  const dark = await colors()
  assert.equal(dark.fill, dark.surface)
  assert.notEqual(dark.fill, light.fill)
  assert.equal(
    await diagram.evaluate((svg) => svg === window.drawnDiagram),
    true,
  )
  const [darkSurface, darkBackground] = await page.evaluate(() =>
    ['--surface', '--background'].map((role) =>
      getComputedStyle(document.documentElement).getPropertyValue(role).trim(),
    ),
  )
  assert.equal(
    await diagram.evaluate((svg) => getComputedStyle(svg).maxHeight),
    '480px',
  )
  assert.ok((await diagram.boundingBox()).height <= 480)
  await clickMenu(app, 'Settings')
  await page.getByRole('tab', { name: /^mermaid$/i, exact: true }).click()
  const maxHeight = page.getByLabel(/^maximum height$/i, { exact: true })
  for (let index = 0; index < 6; index++) await maxHeight.press('ArrowLeft')
  assert.equal(await maxHeight.inputValue(), '240')
  await page.getByRole('button', { name: /^back to app$/i }).click()
  assert.equal(
    await diagram.evaluate((svg) => getComputedStyle(svg).maxHeight),
    '240px',
  )
  assert.ok((await diagram.boundingBox()).height <= 240)
  // The diagram zooms from its fitted size to eight times it (#898).
  const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true })
  const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true })
  const fit = page.getByRole('button', { name: 'Fit to pane', exact: true })
  const fitted = await diagram.boundingBox()
  assert.deepEqual(
    [await zoomOut.isDisabled(), await fit.isDisabled()],
    [true, true],
  )
  // One press zooms as far as one notch of the wheel does in the image viewer.
  await zoomIn.click()
  const notch = Math.exp(0.2)
  const pressed = await diagram.boundingBox()
  assert.ok(Math.abs(pressed.height / fitted.height - notch) < 0.01)
  assert.ok(Math.abs(pressed.width / fitted.width - notch) < 0.01)
  await diagram.evaluate((svg) => {
    window.zoomedDiagram = svg
  })
  const figure = page.locator('.format-content .mermaid-diagram')
  // The drawing's part on screen, below the toolbar.
  const visible = async () => {
    const box = await diagram.boundingBox()
    const pane = await page.locator('.rich-pane').boundingBox()
    const toolbar = await page.locator('.preview-toolbar').boundingBox()
    const top = Math.max(box.y, toolbar.y + toolbar.height)
    const left = Math.max(box.x, pane.x)
    return {
      box,
      top,
      left,
      height: Math.min(box.y + box.height, pane.y + pane.height) - top,
      width: Math.min(box.x + box.width, pane.x + pane.width) - left,
    }
  }
  // Ctrl with the wheel zooms by the wheel's distance and keeps the point
  // under the pointer where scrolling can. Wheel events report whole pixels.
  const wheelAt = async (across, down, deltaY) => {
    const shown = await visible()
    const before = shown.box
    const point = {
      x: Math.round(shown.left + across * shown.width),
      y: Math.round(shown.top + down * shown.height),
    }
    await page.mouse.move(point.x, point.y)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, deltaY)
    await page.keyboard.up('Control')
    await page.waitForFunction(
      ([height]) =>
        document
          .querySelector('.format-content .mermaid-diagram > svg')
          .getBoundingClientRect().height >
        height + 1,
      [before.height],
    )
    const after = await diagram.boundingBox()
    const x = (point.x - before.x) / before.width
    const y = (point.y - before.y) / before.height
    return {
      after,
      moved: {
        x: after.x + x * after.width - point.x,
        y: after.y + y * after.height - point.y,
      },
    }
  }
  // From the middle the drawing grows past both sides of the pane, where
  // scrolling sideways ends, so only the point's height is kept.
  const first = await wheelAt(0.5, 0.5, -800)
  const wheeled = first.after
  assert.ok(Math.abs(wheeled.height / pressed.height - Math.exp(1.6)) < 0.02)
  assert.ok(Math.abs(first.moved.y) < 1)
  // The pane scrolls from here on, so a scroll bar, where the system draws
  // one, already takes its width.
  const figureWidth = await figure.evaluate((element) => element.clientWidth)
  // Past eight times the wheel stops there. Wider and taller than the pane,
  // the drawing keeps its shape and scrolls; a point off its middle stays put.
  const second = await wheelAt(0.25, 0.25, -1000)
  const largest = second.after
  assert.ok(Math.abs(second.moved.x) < 1)
  assert.ok(Math.abs(second.moved.y) < 1)
  assert.ok(Math.abs(largest.height / fitted.height - 8) < 0.05)
  assert.ok(Math.abs(largest.width / fitted.width - 8) < 0.05)
  assert.equal(await zoomIn.isDisabled(), true)
  assert.ok(
    await page
      .locator('.mermaid-zoom')
      .evaluate((wrapper) => wrapper.scrollWidth > wrapper.clientWidth),
  )
  // Zooming draws nothing again and leaves the width Pele lays out for alone.
  // Pele measures the figure's box, its observer the figure's content.
  assert.equal(
    await diagram.evaluate((svg) => svg === window.zoomedDiagram),
    true,
  )
  const [measured, observed] = await figure.evaluate(
    (element) =>
      new Promise((resolve) => {
        const observer = new ResizeObserver(([entry]) => {
          observer.disconnect()
          resolve([
            element.getBoundingClientRect().width,
            entry.contentRect.width,
          ])
        })
        observer.observe(element)
      }),
  )
  assert.deepEqual(
    [Math.round(measured), Math.round(observed)],
    [figureWidth, figureWidth],
  )
  // Zoom out shrinks by one notch and keeps the middle of what shows.
  const shown = await visible()
  const middle = (shown.top + shown.height / 2 - shown.box.y) / shown.box.height
  await zoomOut.click()
  const smaller = await diagram.boundingBox()
  assert.ok(Math.abs(largest.height / smaller.height - notch) < 0.01)
  assert.ok(
    Math.abs(
      smaller.y + middle * smaller.height - (shown.top + shown.height / 2),
    ) < 1,
  )
  // Fit to pane returns to the fitted size and hands focus to Zoom in.
  await fit.click()
  const refitted = await diagram.boundingBox()
  assert.deepEqual(
    [Math.round(refitted.width), Math.round(refitted.height)],
    [Math.round(fitted.width), Math.round(fitted.height)],
  )
  assert.equal(
    await zoomIn.evaluate((button) => document.activeElement === button),
    true,
  )
  assert.equal(
    await page.getByRole('button', { name: /^normal$/i }).isDisabled(),
    true,
  )
  const exportHtml = async (path) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    }, path)
    const button = page.getByRole('button', { name: /^Export HTML$/i })
    await button.click()
    await button.and(page.locator(':enabled')).waitFor()
  }
  const exported = join(temp, 'diagram.html')
  await exportHtml(exported)
  assert.deepEqual(
    await page
      .locator('.format-preview .document-notice:visible')
      .allTextContents(),
    [],
  )
  const exportedHtml = await readFile(exported, 'utf8')
  assert.match(exportedHtml, /max-height:240px/)
  // Exports bake the active colors into a self-contained image.
  const image = exportedHtml.match(
    /<img class="mermaid-diagram" alt="Mermaid diagram" src="(data:image\/svg\+xml,%3Csvg%20[^"]+)">/,
  )?.[1]
  assert.ok(image)
  const exportedSvg = decodeURIComponent(image.split(',')[1])
  assert.ok(exportedSvg.includes(`--pele-surface:${darkSurface}`))
  assert.ok(exportedSvg.includes(`background:${darkBackground}`))
  assert.doesNotMatch(exportedSvg, /<a\b|<image\b|<foreignObject|javascript:/i)
  assert.ok(
    await page.evaluate(async (source) => {
      const image = new Image()
      image.src = source
      await image.decode()
      return image.naturalWidth > 0 && image.naturalHeight > 0
    }, image),
  )
  await open(
    'post.bbcode',
    '[b]bold [i]nested[/i][/b]\n[code][b]literal[/b][/code]\n[url=javascript:alert(1)]unsafe[/url]\n<img src=x onerror="window.compromised=true">',
    'BBCode',
  )
  await page.locator('.bbcode-content strong em').waitFor()
  assert.equal(
    await page.locator('.bbcode-content strong').innerText(),
    'bold nested',
  )
  assert.equal(
    await page.locator('.bbcode-content pre').innerText(),
    '[b]literal[/b]',
  )
  assert.equal(
    await page.locator('.bbcode-content a').getAttribute('href'),
    null,
  )
  assert.equal(await page.locator('.bbcode-content img').count(), 0)
  assert.equal(await page.evaluate(() => window.compromised), undefined)
  // Forum posts from osu! and bbcode.org draw their layout tags (#693).
  await open(
    'forum.bbcode',
    [
      '[notice][centre][size=150]Big[/size] [size=large]Large[/size] [size=15]Tenths[/size] [size=900]Plain[/size][/centre][/notice]',
      '[center]Middle[/center][right]End[/right][left]Start[/left]',
      '[heading]Schedule[/heading]',
      '[box=Rules]Be kind[/box][spoilerbox]Twist[/spoilerbox]',
      'A [spoiler]secret[/spoiler], [c]inline[/c], [strike]gone[/strike] and [email=team@example.com]mail[/email].',
      '[quote="May"]Hello[/quote]',
      '[ul]\n[li]One[/li]\n[li]Two[/li]\n[/ul][ol]\n[li]First[/li]\n[li]Second[/li]\n[/ol]',
      '[ol]\n[*]Starred\n[*]Again\n[/ol]',
      '[ul]\n*Bare\n*Too\n[/ul]',
      '[email]sales&support@example.com[/email] [url=https://example.com/?a=1&b=2]query[/url]',
      '[url=https://example.com/File:a?q=red%26blue]encoded[/url] [url=""]https://example.com/b[/url]',
      '[img class=document-notice style=position:fixed]missing.png[/img]',
      '[table][tr][th]Round[/th][th]Date[/th][/tr][tr][td]Finals[/td][td]Sep 26[/td][/tr][/table]',
      '[pre]  kept  [/pre]',
    ].join('\n'),
    'BBCode',
  )
  await page.locator('.bbcode-content table').waitFor()
  assert.deepEqual(
    await page.locator('.bbcode-content').evaluate((content) => {
      const one = (selector) => content.querySelector(selector)
      const align = (text) =>
        [...content.querySelectorAll('div')].find(
          (element) => element.textContent === text,
        )?.style.textAlign
      return {
        notice: one('.bbcode-notice')?.textContent.startsWith('Big'),
        centre: one('.bbcode-notice > div')?.style.textAlign,
        sizes: [...content.querySelectorAll('.bbcode-notice span')].map(
          (span) => [span.textContent, span.style.fontSize],
        ),
        aligned: [align('Middle'), align('End'), align('Start')],
        heading: one('h2')?.textContent,
        boxes: [...content.querySelectorAll('details')].map((box) => [
          box.querySelector('summary')?.textContent,
          box.open,
        ]),
        spoiler: one('.bbcode-spoiler')?.textContent,
        code: one('code')?.textContent,
        strike: one('s')?.textContent,
        links: [...content.querySelectorAll('a[href]')].map((link) =>
          link.getAttribute('href'),
        ),
        image: [
          one('img')?.getAttribute('class'),
          one('img')?.getAttribute('style'),
        ],
        quote: [
          one('blockquote cite')?.textContent,
          one('blockquote p')?.textContent,
        ],
        // [li] items keep their text exactly; [*] items run to the next.
        lists: [...content.querySelectorAll('ul, ol')].map((list, index) => [
          list.localName,
          ...[...list.children].map((item) => {
            const text = index < 2 ? item.textContent : item.textContent.trim()
            return `${item.localName}:${text}`
          }),
        ]),
        table: [...content.querySelectorAll('tr')].map((row) =>
          [...row.children].map(
            (cell) => `${cell.localName}:${cell.textContent}`,
          ),
        ),
        pre: [...content.querySelectorAll('pre')].at(-1)?.textContent,
      }
    }),
    {
      notice: true,
      centre: 'center',
      sizes: [
        ['Big', '1.5em'],
        ['Large', '1.5em'],
        ['Tenths', '1.5em'],
        ['Plain', ''],
      ],
      aligned: ['center', 'right', 'left'],
      heading: 'Schedule',
      boxes: [
        ['Rules', false],
        ['Spoiler', false],
      ],
      spoiler: 'secret',
      code: 'inline',
      strike: 'gone',
      links: [
        'mailto:team@example.com',
        'mailto:sales&support@example.com',
        'https://example.com/?a=1&b=2',
        'https://example.com/File:a?q=red%26blue',
        'https://example.com/b',
      ],
      image: [null, null],
      quote: ['May', 'Hello'],
      lists: [
        ['ul', 'li:One', 'li:Two'],
        ['ol', 'li:First', 'li:Second'],
        ['ol', 'li:Starred', 'li:Again'],
        ['ul', 'li:Bare', 'li:Too'],
      ],
      table: [
        ['th:Round', 'th:Date'],
        ['td:Finals', 'td:Sep 26'],
      ],
      pre: '  kept  ',
    },
  )
  // A spoiler stays covered until it is pointed at or selected.
  const spoiler = page.locator('.bbcode-spoiler')
  const covered = () =>
    spoiler.evaluate((element) => {
      const style = getComputedStyle(element)
      return style.backgroundColor === style.color
    })
  assert.equal(await covered(), true)
  await spoiler.hover()
  assert.equal(await covered(), false)
  // Code blocks take the colorscheme's code background in dark appearance too.
  const [codeBackground, expectedBackground] = await page
    .locator('.bbcode-content pre')
    .last()
    .evaluate((pre) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--code-background)'
      document.body.append(probe)
      const expected = getComputedStyle(probe).color
      probe.remove()
      return [getComputedStyle(pre).backgroundColor, expected]
    })
  assert.equal(codeBackground, expectedBackground)
  // Exported HTML has no theme colors, yet code keeps a background and
  // tables keep their borders.
  const exportedPost = join(temp, 'forum.html')
  await exportHtml(exportedPost)
  const exportedLook = await app.evaluate(async ({ BrowserWindow }, path) => {
    const view = new BrowserWindow({ show: false })
    await view.loadFile(path)
    const look = await view.webContents.executeJavaScript(`[
      getComputedStyle(document.querySelector('pre')).backgroundColor,
      getComputedStyle(document.querySelector('th')).borderTopStyle,
    ]`)
    view.destroy()
    return look
  }, exportedPost)
  assert.notEqual(exportedLook[0], 'rgba(0, 0, 0, 0)')
  assert.equal(exportedLook[1], 'solid')
  await writeFile(
    join(temp, 'image.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA3sAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  await open('images.bbcode', '[img]image.png[/img]', 'BBCode')
  await page.locator('.bbcode-content img[src^="data:image/png"]').waitFor()
  // A local image named with & still loads.
  await copyFile(join(temp, 'image.png'), join(temp, 'rock&roll.png'))
  await open('rock.bbcode', '[img]rock&roll.png[/img]', 'BBCode')
  await page.locator('.bbcode-content img[src^="data:image/png"]').waitFor()
  // Between the items of a list a line break would show as an empty line. A [*]
  // that is not an item is text, and leaves the spoiler around it closed.
  await open(
    'lists.bbcode',
    '[ul]\n[li]One[/li] aside\n[*]Two\n[li]Three[*]Four[/li]\n*Five\n[/ul][list=a][b]Title[/b]\n[li]Six[/li]\n[li]Seven[/li][i]end[/i][/list][list][*]Eight[/list][spoiler][*]a [*=x]b[/spoiler]',
    'BBCode',
  )
  await page.locator('.bbcode-content ol').waitFor()
  assert.equal(
    await page.locator('.bbcode-content').innerHTML(),
    '<ul>\n<li>One </li>aside\n<li>Two\n</li><li>Three</li><li>Four\n</li><li>Five\n</li></ul><ol type="a"><strong>Title</strong>\n<li>Six\n</li><li>Seven</li><em>end</em></ol><ul><li>Eight</li></ul><span class="bbcode-spoiler">[*]a [*]b</span>',
  )
  await page.getByRole('button', { name: /^bold$/i, exact: true }).waitFor()
  const original =
    '_keep_\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\nuntouched _tail_\n'
  await open('notes.md', original, 'Markdown')
  await page.getByRole('button', { name: /^normal$/i }).click()
  await page.locator('.mermaid-block .mermaid-diagram > svg').waitFor()
  for (const message of ['Hello', 'Again']) {
    await page.getByRole('button', { name: /Edit Mermaid diagram/i }).click()
    const source = `sequenceDiagram\n  Alice->>Bob: ${message}`
    await page.getByLabel('Mermaid source', { exact: true }).fill(source)
    await page.getByRole('button', { name: /^Apply$/i }).click()
    const expected = original.replace('flowchart LR\n  A --> B', source)
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      expected,
    )
    await clickMenu(app, 'Save')
    await waitForAsync(
      page,
      async () => !(await window.hibi.getDocument()).dirty,
    )
    assert.equal(await readFile(join(temp, 'notes.md'), 'utf8'), expected)
    await waitForDocumentEditor(app, page)
    await page
      .locator('.mermaid-block .mermaid-diagram > svg')
      .getByText(message)
      .waitFor()
  }
  await page
    .getByRole('button', { name: /^source view$/i, exact: true })
    .click()
  assert.match(
    await page.locator('.source-pane .cm-content').innerText(),
    /Alice->>Bob: Again/,
  )
})

const launchWithNote = async (t, prefix, addons, markdown, prepare) => {
  const temp = await mkdtemp(join(tmpdir(), prefix))
  const profile = join(temp, 'profile')
  await mkdir(profile)
  if (addons)
    await writeFile(join(profile, 'addons.json'), JSON.stringify(addons))
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(temp, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  page.setDefaultTimeout(15000)
  await waitForDocumentEditor(app, page)
  await prepare?.(page)
  const note = join(temp, 'note.md')
  await writeFile(note, markdown)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, note)
  await openInDocumentEditor(app, page, async () => {
    await pressShortcut(
      app,
      process.platform === 'darwin' ? 'Meta+o' : 'Control+o',
    )
    await waitForAsync(
      page,
      async (expected) =>
        (await window.hibi.getDocument()).markdown === expected,
      markdown,
    )
  })
  return { app, page }
}
test('Mermaid is on by default and keeps diagram links, images, and markup inert', {
  timeout: 60000,
}, async (t) => {
  const hostile = `\`\`\`mermaid
%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "svg { background: url(https://example.invalid/theme) }"}}%%
flowchart LR
  A["<img src=x onerror=window.compromised=1> Label"] --> B[Linked]
  A --> C@{ img: "https://example.invalid/image.png", label: "Picture", pos: "t", w: 60, h: 60 }
  click A call window.compromised(2)
  click B "javascript:window.compromised=3"
  click C href "https://example.invalid/page"
\`\`\`
`
  const { page } = await launchWithNote(
    t,
    'hibi-diagram-default-',
    null,
    hostile,
  )
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.hibi.getAddonStates()).find(({ id }) => id === 'mermaid')
          ?.enabled,
    ),
    true,
  )
  const diagram = page.locator('.mermaid-block .mermaid-diagram > svg')
  await diagram.getByText('Label').waitFor()
  const markup = await diagram.evaluate((svg) => svg.outerHTML)
  assert.doesNotMatch(
    markup,
    /<a\b|<image\b|<foreignObject|<script|javascript:|\son[a-z]+=|url\(/i,
  )
  assert.doesNotMatch(markup, /<img|onerror/i)
  assert.equal(await page.evaluate(() => window.compromised), undefined)
})

test('diagram work stays near the viewport and disabling it cancels pending drawings without changing source', {
  timeout: 90000,
}, async (t) => {
  const catalog = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const diagramChunk = catalog.find((chunk) =>
    chunk.modules.includes('src/addons/mermaid/render.ts'),
  )
  assert.ok(diagramChunk, 'the built catalog identifies the diagram scheduler')
  const count = 120
  const markdown = Array.from(
    { length: count },
    (_, index) =>
      `\`\`\`mermaid\nflowchart LR\n${Array.from(
        { length: 20 },
        (_, step) => `  N${step}[Probe ${index}-${step}] --> N${step + 1}`,
      ).join('\n')}\n\`\`\`\n`,
  ).join('\n')
  const { app, page } = await launchWithNote(
    t,
    'hibi-formatted-diagram-cancel-',
    { mermaid: true },
    markdown,
    (page) =>
      page.evaluate(() => {
        window.diagramDraws = 0
        new MutationObserver((records) => {
          for (const record of records)
            if (record.target.matches?.('.mermaid-diagram'))
              window.diagramDraws += [...record.addedNodes].filter(
                (node) => node.nodeName === 'svg',
              ).length
        }).observe(document.documentElement, { childList: true, subtree: true })
      }),
  )
  await waitForDocumentEditor(app, page)
  const rich = page.getByRole('textbox', {
    name: 'Document editor',
    exact: true,
  })
  // Read between fences, so the focused caret does not reveal the first diagram's source.
  await rich.evaluate((element) => {
    const view = element.cmTile.root.view
    const gap = view.state.doc.toString().indexOf('\n```\n') + 5
    view.dispatch({ selection: { anchor: gap } })
  })
  await page.locator('.rich-pane .mermaid-diagram > svg').first().waitFor()
  await page.waitForFunction(() => {
    const pane = document.querySelector('.rich-pane').getBoundingClientRect()
    const visible = [
      ...document.querySelectorAll('.rich-pane .mermaid-diagram'),
    ].filter((figure) => {
      const box = figure.getBoundingClientRect()
      return box.bottom > pane.top && box.top < pane.bottom
    })
    return visible.length > 0 && visible.every((figure) => figure.firstChild)
  })
  const progress = await page.evaluate(() => {
    const figures = [
      ...document.querySelectorAll('.rich-pane .mermaid-diagram'),
    ]
    const pane = document.querySelector('.rich-pane').getBoundingClientRect()
    const visible = figures.filter((figure) => {
      const box = figure.getBoundingClientRect()
      return box.bottom > pane.top && box.top < pane.bottom
    })
    return {
      mounted: figures.length,
      drawn: figures.filter((figure) => figure.firstChild).length,
      visible: visible.length,
      pending: visible.filter((figure) => !figure.firstChild).length,
    }
  })
  assert.ok(
    progress.drawn > 0 && progress.visible > 0,
    JSON.stringify(progress),
  )
  assert.equal(progress.pending, 0)
  // Offscreen source is virtualized rather than eagerly mounting every block.
  assert.ok(
    progress.mounted < count && progress.drawn < count,
    JSON.stringify(progress),
  )
  // Hold diagram work while editor layout and addon teardown keep running.
  await page.evaluate((diagramChunk) => {
    const nativeFrame = window.requestAnimationFrame.bind(window)
    window.nextDiagramFrame = () => new Promise(nativeFrame)
    window.heldFrames = []
    window.heldIdle = []
    window.holdNewDiagramWork = true
    const resumes = []
    for (const [request, cancel, queue] of [
      ['queueMicrotask', null, window.heldFrames],
      ['requestAnimationFrame', 'cancelAnimationFrame', window.heldFrames],
      ['requestIdleCallback', 'cancelIdleCallback', window.heldIdle],
    ]) {
      const nativeRequest = window[request].bind(window)
      const nativeCancel = cancel && window[cancel].bind(window)
      const callbacks = new Map()
      let holding = true
      let sequence = 1_000_000_000
      window[request] = (callback, ...options) => {
        const caller = new Error().stack.split('\n')[2]
        if (
          !holding ||
          !window.holdNewDiagramWork ||
          !caller?.includes(diagramChunk)
        )
          return nativeRequest(callback, ...options)
        const id = ++sequence
        const held = (value) => {
          if (!callbacks.delete(id)) return false
          callback.call(window, value)
          return true
        }
        held.options = options
        callbacks.set(id, held)
        queue.push(held)
        return id
      }
      if (cancel)
        window[cancel] = (id) => {
          const held = callbacks.get(id)
          if (!held) return nativeCancel(id)
          callbacks.delete(id)
          const index = queue.indexOf(held)
          if (index >= 0) queue.splice(index, 1)
          if (held.nativeId !== undefined) nativeCancel(held.nativeId)
        }
      resumes.push(() => {
        holding = false
        for (const held of queue.splice(0))
          held.nativeId = nativeRequest(held, ...held.options)
      })
    }
    window.resumeDiagramScheduling = () => {
      for (const resume of resumes) resume()
    }
    window.diagramControlTargets = []
    window.diagramInitialDrawn = [
      ...document.querySelectorAll('.rich-pane .mermaid-diagram'),
    ].filter((node) => node.querySelector('svg'))
    window.pendingDiagrams = (fresh = false) => {
      const pane = document.querySelector('.rich-pane').getBoundingClientRect()
      return [
        ...document.querySelectorAll('.rich-pane .mermaid-diagram'),
      ].filter((figure) => {
        const box = figure.getBoundingClientRect()
        return (
          !figure.firstChild &&
          box.width > 0 &&
          box.bottom > Math.max(0, pane.top) &&
          box.top < Math.min(innerHeight, pane.bottom) &&
          (!fresh || !window.diagramControlTargets.includes(figure))
        )
      })
    }
    window.watchPendingDiagrams = (fresh = false) => {
      window.diagramProbe?.observer.disconnect()
      const targets = window.pendingDiagrams(fresh)
      const probe = { targets, svgAdds: 0, controlled: 0, released: 0 }
      probe.observer = new MutationObserver((records) => {
        for (const record of records)
          probe.svgAdds += [...record.addedNodes].filter(
            (node) => node.nodeName === 'svg',
          ).length
      })
      for (const target of targets)
        probe.observer.observe(target, { childList: true })
      window.diagramProbe = probe
      return { pending: targets.length, held: window.heldFrames.length }
    }
    window.releaseDiagramFrame = async () => {
      const time = await window.nextDiagramFrame()
      const probe = window.diagramProbe
      const before =
        probe?.targets.filter((node) => node.querySelector('svg')).length ?? 0
      const callback = window.heldFrames.shift()
      const idle = !callback && window.heldIdle.shift()
      const released = callback
        ? callback(time)
        : (idle?.({ didTimeout: false, timeRemaining: () => 50 }) ?? false)
      if (probe && released) probe.released++
      // Keep real paints/resize delivery live while all newly queued app frames stay held.
      await window.nextDiagramFrame()
      if (probe)
        probe.controlled +=
          probe.targets.filter((node) => node.querySelector('svg')).length -
          before
    }
  }, diagramChunk.file)
  const diagnose = async (phase) =>
    t.diagnostic(
      'diagram frame fixture: ' +
        JSON.stringify(
          await page.evaluate((phase) => {
            const figures = [
              ...document.querySelectorAll('.rich-pane .mermaid-diagram'),
            ]
            const pane = document.querySelector('.rich-pane')
            const view = pane.querySelector('.cm-content')?.cmTile.root.view
            return {
              phase,
              viewport: [innerWidth, innerHeight, devicePixelRatio],
              editor: view && {
                head: view.state.selection.main.head,
                visible: view.visibleRanges,
                target: view.coordsAtPos(view.state.selection.main.head),
                scroll: [pane.scrollTop, pane.scrollHeight],
                pane: pane.getBoundingClientRect(),
              },
              heldFrames: window.heldFrames.length,
              heldIdle: window.heldIdle.length,
              pending: window.pendingDiagrams(true).length,
              mounted: figures.length,
              drawn: figures.filter((node) => node.querySelector('svg')).length,
              controlTargets: window.diagramControlTargets.length,
              disabled:
                document.querySelector('#addon-mermaid')?.checked === false,
              samples: figures.slice(0, 8).map((node) => {
                const box = node.getBoundingClientRect()
                return {
                  empty: !node.firstChild,
                  width: box.width,
                  top: box.top,
                  bottom: box.bottom,
                }
              }),
            }
          }, phase),
        ),
    )
  const waitForPending = async (index, fresh = false) => {
    // One native editor scroll request into an existing gap; canonical text never changes.
    const gap = await rich.evaluate((element, index) => {
      const view = element.cmTile.root.view
      const closes = [...view.state.doc.toString().matchAll(/\n```\n/g)]
      const gap = closes[index - 1].index + 5
      view.dispatch({
        selection: { anchor: gap },
        effects: view.constructor.scrollIntoView(gap, { y: 'center' }),
      })
      return gap
    }, index)
    try {
      await waitForAsync(
        page,
        ({ fresh, gap }) => {
          const ready = () => {
            const root = document.querySelector('.rich-pane .cm-content')
            const view = root.cmTile.root.view
            if (
              !view.visibleRanges.some(
                ({ from, to }) => from <= gap && to >= gap,
              )
            )
              return false
            // DOM reads do not flush CodeMirror's held measure callback.
            const { node } = view.domAtPos(gap)
            const line = (
              node.nodeType === 3 ? node.parentElement : node
            ).closest('.cm-line')
            const box = line?.getBoundingClientRect()
            const pane = root.closest('.rich-pane').getBoundingClientRect()
            return (
              box &&
              box.bottom > pane.top &&
              box.top < pane.bottom &&
              window.pendingDiagrams(fresh).length > 0 &&
              window.heldFrames.length > 0
            )
          }
          // Held diagram mounts change the height estimates after the first scroll.
          if (!ready()) {
            const view = document.querySelector('.rich-pane .cm-content').cmTile
              .root.view
            view.dispatch({
              effects: view.constructor.scrollIntoView(gap, { y: 'center' }),
            })
            return false
          }
          // Capture these exact targets before another layout can replace them.
          window.diagramPendingSnapshot = window.watchPendingDiagrams(fresh)
          return true
        },
        { fresh, gap },
        { timeout: 15000 },
      )
      return page.evaluate(() => window.diagramPendingSnapshot)
    } catch (error) {
      await diagnose(fresh ? 'cancellation pending' : 'positive pending')
      throw error
    }
  }
  const control = await waitForPending(80)
  assert.ok(control.pending > 0 && control.held > 0, JSON.stringify(control))
  await page.evaluate(() => {
    window.diagramControlTargets = window.diagramProbe.targets
  })
  let positive
  for (let turn = 0; turn < 20; turn++) {
    positive = await page.evaluate(async () => {
      await window.releaseDiagramFrame()
      const { released, controlled, svgAdds, targets } = window.diagramProbe
      return {
        released,
        controlled,
        svgAdds,
        pendingTargets: targets.length,
        held: window.heldFrames.length,
        heldIdle: window.heldIdle.length,
      }
    })
    if (positive.controlled > 0) break
  }
  t.diagnostic('diagram frame positive: ' + JSON.stringify(positive))
  assert.ok(
    positive.released > 0 && positive.controlled > 0 && positive.svgAdds > 0,
    'held scheduling work draws actual pending diagrams: ' +
      JSON.stringify(positive),
  )
  const afterFrames = await page.evaluate(
    () =>
      new Set([
        ...window.diagramInitialDrawn,
        ...window.diagramControlTargets.filter((node) =>
          node.querySelector('svg'),
        ),
      ]).size,
  )
  assert.ok(
    afterFrames > progress.drawn && afterFrames < count,
    String(afterFrames),
  )

  // Another untouched region must expose actual pending targets before disable.
  const pending = await waitForPending(40, true)
  assert.ok(pending.pending > 0 && pending.held > 0, JSON.stringify(pending))
  t.diagnostic('diagram frame cancellation: ' + JSON.stringify(pending))
  const draws = await page.evaluate(() => window.diagramDraws)
  await clickMenu(app, 'Settings')
  await page.getByRole('tab', { name: 'Addon Manager', exact: true }).click()
  await page.locator('#addon-mermaid').click()
  await page.waitForFunction(
    () => !document.querySelector('#addon-mermaid').checked,
  )
  await page.getByRole('button', { name: /^back to app$/i }).click()
  await t.test('disabling cancels queued diagram work', async () => {
    try {
      // Polling cannot release the queued diagram work used by this proof.
      await waitForAsync(
        page,
        () => !document.querySelector('.rich-pane .mermaid-block'),
        undefined,
        { timeout: 15000 },
      )
      for (let turn = 0; turn < 3; turn++)
        await page.evaluate(async () => {
          const time = await window.nextDiagramFrame()
          for (const callback of window.heldFrames.splice(0)) callback(time)
          for (const callback of window.heldIdle.splice(0))
            callback({ didTimeout: false, timeRemaining: () => 50 })
          await window.nextDiagramFrame()
          await window.nextDiagramFrame()
        })
      assert.equal(await page.evaluate(() => window.diagramDraws), draws)
      assert.equal(await page.locator('.rich-pane .mermaid-block').count(), 0)
      assert.deepEqual(
        await page.evaluate(() => ({
          pendingTargets: window.diagramProbe.targets.length,
          svgAdds: window.diagramProbe.svgAdds,
          renderedAfterDisable: window.diagramProbe.targets.filter((node) =>
            node.querySelector('svg'),
          ).length,
        })),
        {
          pendingTargets: pending.pending,
          svgAdds: 0,
          renderedAfterDisable: 0,
        },
        'canceled targets stay empty even after their DOM detaches',
      )
    } catch (error) {
      await diagnose('disable detachment blocked')
      throw error
    } finally {
      // Restore scheduling even when cancellation itself fails.
      await page.evaluate(async () => {
        window.resumeDiagramScheduling()
        await window.nextDiagramFrame()
        await window.nextDiagramFrame()
      })
    }
  })
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).markdown,
    markdown,
  )
  await page.evaluate(() => window.diagramProbe.observer.disconnect())
  await clickMenu(app, 'Settings')
  await page.getByRole('tab', { name: 'Addon Manager', exact: true }).click()
  await page.waitForFunction(
    () => !document.querySelector('#addon-mermaid').checked,
  )
  await page.getByRole('button', { name: /^back to app$/i }).click()
})
