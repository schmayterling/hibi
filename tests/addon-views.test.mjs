import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  electron,
  openInDocumentEditor,
  waitForDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import {
  clickMenu,
  pressShortcut,
  replaceRichText,
  splitTab,
} from './keyboard.mjs'
import { waitForAsync } from './poll.mjs'

// Slow runners can paint once after several key presses, clicks and a close.
function holdFrames(page) {
  return page.evaluate(() => {
    const frames = new Map()
    let next = 0
    const frame = window.requestAnimationFrame
    const cancel = window.cancelAnimationFrame
    window.requestAnimationFrame = (callback) => {
      frames.set(--next, callback)
      return next
    }
    window.cancelAnimationFrame = (id) =>
      id < 0 ? frames.delete(id) : cancel(id)
    window.releaseFrames = () => {
      window.requestAnimationFrame = frame
      window.cancelAnimationFrame = cancel
      delete window.releaseFrames
      frame((time) => {
        for (const callback of frames.values()) callback(time)
      })
    }
  })
}

test('accepted document navigation reveals documents and retains addon tab sessions', {
  timeout: 60000,
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'hibi-view-navigation-'))
  const profile = join(temp, 'profile')
  const directory = join(profile, 'installed-addons', 'navigation-fixture')
  const workspace = join(temp, 'notes')
  await mkdir(directory, { recursive: true })
  await mkdir(workspace)
  await writeFile(join(workspace, 'sample.md'), '# Markdown navigation')
  await writeFile(join(workspace, 'sample.mdx'), '# MDX navigation')
  await writeFile(join(workspace, 'sample.txt'), 'Plain text navigation')
  await writeFile(join(workspace, 'unsupported.bin'), 'Unsupported document')
  await writeFile(
    join(directory, 'hibi-addon.json'),
    JSON.stringify({
      id: 'navigation-fixture',
      name: 'Navigation fixture',
      description: 'Document navigation fixture',
      kind: 'extension',
      authors: [{ displayName: 'Test' }],
      apiVersion: 3,
      version: '1.0.0',
      capabilities: ['ui'],
      entry: 'index.js',
    }),
  )
  await writeFile(
    join(directory, '.hibi-install.json'),
    JSON.stringify({
      hash: 'a'.repeat(64),
      files: ['index.js', 'hibi-addon.json'],
      source: 'local',
    }),
  )
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify({ 'navigation-fixture': true, mdx: true }),
  )
  await writeFile(
    join(directory, 'index.js'),
    `export default ({ React }) => ({ start(context) {
      function Content() {
        const [count, setCount] = React.useState(0);
        return React.createElement('button', {onClick: () => setCount(count + 1)}, 'Count ' + count);
      }
      window.navigationView = context.views.register({
        id: 'tab', label: 'Navigation fixture', location: 'tab', lifetime: 'session', Content
      });
    }});`,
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
  page.setDefaultTimeout(7000)
  await waitForFormattedEditor(app, page)
  await page.waitForFunction(() => window.navigationView)
  await page.evaluate(() => {
    window.navigationView.open({ id: 'session' })
  })
  const addonTab = page.getByRole('tab', { name: 'Navigation fixture' })
  const addonPanel = page.getByRole('tabpanel', { name: 'Navigation fixture' })
  const documentPanel = page.locator('#document-editor-panel')
  await addonPanel.getByRole('button', { name: 'Count 0' }).click()

  async function idle() {
    await page.locator('.app[aria-busy="false"]').waitFor()
  }
  async function retained() {
    await idle()
    assert.equal(await addonTab.getAttribute('aria-selected'), 'true')
    await addonPanel.getByRole('button', { name: 'Count 1' }).waitFor()
    assert.equal(await documentPanel.isVisible(), false)
  }
  async function revealed(name, editorName, content, capture) {
    await page.getByRole('tab', { name, exact: true, selected: true }).waitFor()
    const editor = documentPanel.getByRole('textbox', {
      name: editorName,
      exact: true,
    })
    await editor.waitFor()
    await idle()
    // Compare the visible document and exact source.
    if (editorName === 'Document editor') {
      assert.equal(
        await editor.evaluate((element) => {
          const text = element.cloneNode(true)
          text
            .querySelectorAll('.hibi-lp-marker, .cm-placeholder')
            .forEach((marker) => {
              marker.remove()
            })
          return text.textContent
        }),
        content,
      )
      assert.equal(
        (await page.evaluate(() => window.hibi.getDocument())).markdown,
        content ? `# ${content}` : '',
      )
    } else assert.equal(await editor.textContent(), content)
    assert.equal(await addonPanel.isVisible(), false)
    if (capture)
      await page.screenshot({
        path: `test-results/addon-navigation-codemirror-${capture}.png`,
      })
    await addonTab.click()
    await retained()
  }
  async function nativeOpen(file) {
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = () =>
        new Promise((resolve) => {
          globalThis.finishNavigationOpen = resolve
        })
    })
    await clickMenu(app, 'Open…')
    await page.locator('.app[aria-busy="true"]').waitFor()
    await app.evaluate((_electron, file) => {
      globalThis.finishNavigationOpen({
        canceled: file === null,
        filePaths: file ? [file] : [],
      })
    }, file)
    await idle()
  }

  await t.test(
    'native New and Open reveal documents; cancelled and failed opens retain the addon',
    async () => {
      await clickMenu(app, 'New')
      await revealed('untitled.md', 'Document editor', '')
      const before = await page.evaluate(() => window.hibi.getDocument())
      await nativeOpen(null)
      await retained()
      assert.equal(
        (await page.evaluate(() => window.hibi.getDocument())).tabId,
        before.tabId,
      )
      await nativeOpen(join(workspace, 'missing.md'))
      await retained()
      assert.equal(
        (await page.evaluate(() => window.hibi.getDocument())).tabId,
        before.tabId,
      )
      await nativeOpen(join(workspace, 'sample.md'))
      await revealed(
        'sample.md',
        'Document editor',
        'Markdown navigation',
        'markdown',
      )
    },
  )

  await t.test(
    'Explorer reveals MDX, including reopening the current document',
    async () => {
      await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [folder],
        })
      }, workspace)
      await page
        .getByRole('button', { name: /toggle workspace sidebar/i })
        .click()
      await page.getByRole('button', { name: /^open workspace$/i }).click()
      const file = page.getByRole('treeitem', {
        name: 'sample.mdx',
        exact: true,
      })
      await file.waitFor()
      await retained()
      await file.click()
      await revealed('sample.mdx', 'MDX editor', '# MDX navigation', 'mdx')
      await file.click()
      await revealed('sample.mdx', 'MDX editor', '# MDX navigation')
    },
  )

  await t.test(
    'external and dropped files reveal documents without recreating the addon',
    async () => {
      await app.evaluate(
        ({ app }, file) => {
          app.emit('open-file', { preventDefault() {} }, file)
        },
        join(workspace, 'sample.txt'),
      )
      await revealed(
        'sample.txt',
        'Plain text editor',
        'Plain text navigation',
        'text',
      )
      await app.evaluate(
        ({ app }, file) => app.emit('open-file', { preventDefault() {} }, file),
        join(workspace, 'missing-external.md'),
      )
      await page.getByText(/Could not find missing-external\.md\./).waitFor()
      await retained()
      const cdp = await page.context().newCDPSession(page)
      async function drop(file) {
        for (const type of ['dragEnter', 'dragOver', 'drop'])
          await cdp.send('Input.dispatchDragEvent', {
            type,
            x: 600,
            y: 300,
            data: { items: [], files: [file], dragOperationsMask: 1 },
          })
      }
      try {
        await drop(join(workspace, 'sample.md'))
        await revealed('sample.md', 'Document editor', 'Markdown navigation')
        await drop(join(workspace, 'unsupported.bin'))
        await page
          .getByRole('alert')
          .filter({
            hasText:
              'Drop a supported document or folder to open it. Drop an image or video onto the editor to attach it.',
          })
          .waitFor()
        await retained()
      } finally {
        await cdp.detach()
      }
    },
  )

  await t.test(
    'background reorder and close keep the addon selected',
    async () => {
      const state = await page.evaluate(() => window.hibi.getDocument())
      const first = state.tabs[0].id
      await page.locator(`#document-tab-${first}`).focus()
      await page.keyboard.press('Alt+Shift+ArrowRight')
      await waitForAsync(
        page,
        async (id) => (await window.hibi.getDocument()).tabs[1].id === id,
        first,
      )
      await retained()
      const background = state.tabs.find((tab) => tab.id !== state.tabId)
      assert.ok(background)
      await page
        .locator(`#document-tab-${background.id}`)
        .locator('..')
        .getByRole('button', { name: /close/i })
        .click()
      await page
        .locator(`#document-tab-${background.id}`)
        .waitFor({ state: 'detached' })
      await retained()
      const active = state.tabId
      await page
        .locator(`#document-tab-${active}`)
        .locator('..')
        .getByRole('button', { name: /close/i })
        .click()
      await page
        .locator(`#document-tab-${active}`)
        .waitFor({ state: 'detached' })
      await retained()
    },
  )

  await t.test(
    'cancelled replacement New, Open, external and drop preserve the draft and addon',
    async () => {
      await nativeOpen(join(workspace, 'sample.md'))
      await documentPanel
        .getByRole('textbox', { name: 'Document editor', exact: true })
        .waitFor()
      await replaceRichText(
        page,
        documentPanel.getByRole('textbox', {
          name: 'Document editor',
          exact: true,
        }),
        'Unsaved navigation draft',
      )
      await clickMenu(app, 'Settings')
      await page.getByRole('tab', { name: 'Editor', exact: true }).click()
      await page
        .getByRole('checkbox', { name: 'Use tabs', exact: true })
        .click()
      await page
        .locator('#document-tabs:not(:checked)[aria-disabled="false"]')
        .waitFor()
      await page
        .getByRole('button', { name: 'Back to app', exact: true })
        .click()
      await addonTab.click()
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = () =>
          new Promise((resolve) => {
            globalThis.cancelNavigationReplacement = () =>
              resolve({ response: 2 })
          })
      })
      const before = await page.evaluate(() => window.hibi.getDocument())
      assert.match(before.markdown, /Unsaved navigation draft/)
      assert.equal(before.dirty, true)
      for (const action of ['New', 'Open…', 'external', 'drop']) {
        await app.evaluate(
          ({ dialog }, file) => {
            globalThis.cancelNavigationReplacement = null
            dialog.showOpenDialog = async () => ({
              canceled: false,
              filePaths: [file],
            })
          },
          join(workspace, 'sample.txt'),
        )
        if (action === 'external') {
          await app.evaluate(
            ({ app }, file) =>
              app.emit('open-file', { preventDefault() {} }, file),
            join(workspace, 'sample.txt'),
          )
        } else if (action === 'drop') {
          const cdp = await page.context().newCDPSession(page)
          for (const type of ['dragEnter', 'dragOver', 'drop'])
            await cdp.send('Input.dispatchDragEvent', {
              type,
              x: 600,
              y: 300,
              data: {
                items: [],
                files: [join(workspace, 'sample.txt')],
                dragOperationsMask: 1,
              },
            })
          await cdp.detach()
        } else await clickMenu(app, action)
        await page.locator('.app[aria-busy="true"]').waitFor()
        await app.evaluate(async () => {
          while (!globalThis.cancelNavigationReplacement)
            await new Promise((resolve) => setTimeout(resolve, 10))
          globalThis.cancelNavigationReplacement()
        })
        await retained()
        const after = await page.evaluate(() => window.hibi.getDocument())
        assert.equal(after.tabId, before.tabId, action)
        assert.equal(after.markdown, before.markdown, action)
        assert.equal(after.dirty, true, action)
      }
    },
  )
})

test('scoped views preserve sessions, pin documents, contain lazy failures, and revoke handles', {
  timeout: 40000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-views-'))
  const directory = join(profile, 'installed-addons', 'view-fixture')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'hibi-addon.json'),
    JSON.stringify({
      id: 'view-fixture',
      name: 'View fixture',
      description: 'Scoped view fixture',
      kind: 'extension',
      authors: [{ displayName: 'Test' }],
      apiVersion: 3,
      version: '1.0.0',
      capabilities: ['ui'],
      entry: 'index.js',
    }),
  )
  await writeFile(
    join(directory, '.hibi-install.json'),
    JSON.stringify({
      hash: 'a'.repeat(64),
      files: ['index.js', 'hibi-addon.json'],
      source: 'local',
    }),
  )
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify({ 'view-fixture': true }),
  )
  await writeFile(
    join(directory, 'index.js'),
    `export default ({ React }) => ({ start(context) {
    const h = React.createElement;
    function Content(props) {
      const [count, setCount] = React.useState(0);
      window.viewProps ??= {}; window.viewProps[props.instanceId] = props;
      return h('div', null, h('p', {className:'bound-text'}, props.document?.markdown),
        h('button', {onClick:() => setCount(count + 1)}, 'Count ' + count));
    }
    const panel = context.views.register({ id:'panel', label:'Fixture panel', location:'panel', lifetime:'session', Content });
    const staged = panel.open({id:'staged'});
    if (panel.open({id:'staged'}) !== staged) throw Error('staged instance was not reused');
    staged.hide();
    const follow = context.views.register({ id:'follow', label:'Following view', Content });
    const right = context.views.register({ id:'right', label:'Right session', side:'right', lifetime:'session', Content });
    const tab = context.views.register({ id:'tab', label:'Fixture tab', location:'tab', lifetime:'session', Content });
    const queuedRight = right.open({id:'queued'});
    if (right.open({id:'queued'}) !== queuedRight) throw Error('right staged instance was not reused');
    queuedRight.hide();
    const lazy = React.lazy(() => new Promise(resolve => { window.finishView = () => resolve({default:Content}); }));
    const slow = context.views.register({ id:'slow', label:'Slow panel', location:'panel', Content:lazy });
    const broken = context.views.register({ id:'broken', label:'Broken panel', location:'panel', Content() { throw Error('view failure'); } });
    const start = context.views.register({ id:'start', label:'Fixture start', location:'start', Content() { return h('h2', null, 'Fixture start'); } });
    const alternateStart = context.views.register({ id:'alternate-start', label:'Alternate start', location:'start', Content() { return h('h2', null, 'Alternate start'); } });
    window.viewsFixture = { context, panel, follow, right, tab, queuedRight, slow, broken, start, alternateStart, staged, handles: {} };
  }});`,
  )
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  await waitForFormattedEditor(app, page)
  const editor = page
    .locator('#document-editor-panel')
    .getByRole('textbox', { name: 'Document editor', exact: true })
  await page.waitForFunction(() => window.viewsFixture)
  const start = page.getByRole('region', { name: 'Start writing' })
  await page.evaluate(() => window.viewsFixture.alternateStart.open())
  await start.getByRole('heading', { name: 'Alternate start' }).waitFor()
  await page.evaluate(() => window.viewsFixture.alternateStart.open().hide())
  await start.getByRole('heading', { name: 'Fixture start' }).waitFor()
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabs.length,
    0,
  )
  await replaceRichText(page, editor, 'first document')
  await start.waitFor({ state: 'hidden' })
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabs.length,
    1,
  )
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1 })
  })
  await page.locator('.document-tab .tab-close').click()
  await start.getByRole('heading', { name: 'Fixture start' }).waitFor()
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabs.length,
    0,
  )
  await page.evaluate(() => window.viewsFixture.start.dispose())
  await start.getByRole('heading', { name: 'Start typing' }).waitFor()
  await replaceRichText(page, editor, 'first document')
  await page.evaluate(() => {
    const fixture = window.viewsFixture
    fixture.handles.notice = fixture.context.views.notify({
      title: 'Warning',
      message: 'This file is unsupported.',
      variant: 'warning',
      className: 'fixture-notice',
      style: { backgroundColor: 'rgb(255, 241, 170)' },
    })
  })
  const notice = page.locator('.view-notifications .fixture-notice')
  await notice.getByText('This file is unsupported.').waitFor()
  assert.equal(await notice.getAttribute('data-variant'), 'warning')
  assert.equal(
    await notice.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    'rgb(255, 241, 170)',
  )
  assert.equal(
    await notice.evaluate((element) => getComputedStyle(element).borderStyle),
    'solid',
  )
  assert.equal(
    await page.evaluate(
      () =>
        document.querySelector('.view-notifications').getBoundingClientRect()
          .top >=
        document.querySelector('.toolbar-slot').getBoundingClientRect().bottom,
    ),
    true,
  )
  await page.evaluate(() =>
    window.viewsFixture.handles.notice.update({
      message: 'This file is read only.',
    }),
  )
  await notice.getByText('This file is read only.').waitFor()
  await page.evaluate(() => window.viewsFixture.handles.notice.dispose())
  await notice.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    window.viewsFixture.handles.notice =
      window.viewsFixture.context.views.notify({
        title: 'Warning',
        message: 'This file is unsupported.',
        variant: 'warning',
        className: 'fixture-notice',
      })
  })
  await notice.waitFor()
  await page.evaluate(() => window.viewsFixture.staged.show())
  await page
    .getByRole('region', { name: 'Fixture panel' })
    .getByRole('button', { name: 'Count 0' })
    .waitFor()
  await page.evaluate(() => window.viewsFixture.staged.close())
  const first = await page.evaluate(() => {
    const f = window.viewsFixture
    f.handles.pinned = f.panel.open({ id: 'first', binding: 'pinned' })
    return f.context.editor.getDocument().tabId
  })
  const panel = page.getByRole('region', { name: 'Fixture panel' })
  await panel.getByRole('button', { name: 'Count 0' }).click()
  await page.evaluate(() => window.viewsFixture.handles.pinned.hide())
  await panel.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.viewsFixture.handles.pinned.show())
  await panel.getByRole('button', { name: 'Count 1' }).waitFor()
  await page.evaluate(() => {
    window.viewsFixture.handles.follow = window.viewsFixture.follow.open()
  })
  await openInDocumentEditor(app, page, async () => {
    await clickMenu(app, 'New')
    await page.waitForFunction(
      (id) => window.viewsFixture.context.editor.getDocument().tabId !== id,
      first,
    )
  })
  await replaceRichText(page, editor, 'second document')
  const second = await page.evaluate(
    () => window.viewsFixture.context.editor.getDocument().tabId,
  )
  assert.equal(
    await panel.locator('.bound-text').textContent(),
    'first document',
  )
  const sidebar = page.getByRole('complementary', { name: 'Following view' })
  await page.waitForFunction(
    () =>
      document.querySelector('.addon-sidebar .bound-text')?.textContent ===
      'second document',
  )
  // A native tab switch has no public pause point. Hold it while the addon
  // opens Settings and goes Back without giving React a render in between.
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get('document:select-tab')
    ipcMain._invokeHandlers.set('document:select-tab', async (...args) => {
      ipcMain._invokeHandlers.set('document:select-tab', handler)
      await new Promise((resolve) => {
        globalThis.releasePinnedTab = resolve
      })
      return handler(...args)
    })
  })
  await page.evaluate(() => {
    window.pinnedFocus =
      window.viewProps['view-fixture.panel:first'].focusDocument()
  })
  await waitForAsync(app, () => !!globalThis.releasePinnedTab)
  try {
    await clickMenu(app, 'Settings')
    await page.getByRole('tab', { name: 'Appearance', exact: true }).click()
    await page.evaluate(() => {
      const { dependencies, app } = window.viewsFixture.context
      dependencies.openSettings()
      app.runAction('back')
    })
  } finally {
    await app.evaluate(() => globalThis.releasePinnedTab())
  }
  assert.equal(await page.evaluate(() => window.pinnedFocus), false)
  await page.locator('.app[aria-busy="false"]').waitFor()
  assert.equal(
    await page.locator('.app').getAttribute('data-screen'),
    'settings',
  )
  await page.getByRole('tab', { name: 'Appearance', selected: true }).waitFor()
  await page.evaluate(() =>
    window.viewsFixture.context.app.runAction('forward'),
  )
  await page
    .getByRole('tab', { name: 'Dependencies', selected: true })
    .waitFor()
  await page.evaluate(() => {
    const { app } = window.viewsFixture.context
    app.runAction('back')
    app.runAction('settings')
    app.runAction('settings')
  })
  await page.getByRole('tab', { name: 'Appearance', selected: true }).waitFor()
  await page.getByRole('button', { name: /^back to app$/i }).click()
  await page.locator('.app[data-screen="editor"]').waitFor()
  await openInDocumentEditor(app, page, async () => {
    await page.locator(`[data-tab-id="${second}"]`).click()
    await waitForAsync(
      page,
      async (id) => (await window.hibi.getDocument()).tabId === id,
      second,
    )
  })
  await openInDocumentEditor(app, page, async () => {
    const focused = await page.evaluate(() =>
      window.viewProps['view-fixture.panel:first'].focusDocument(),
    )
    assert.equal(focused, true)
    await page.waitForFunction(
      (id) => window.viewsFixture.context.editor.getDocument().tabId === id,
      first,
    )
  })
  assert.equal(await editor.textContent(), 'first document')
  const firstRevision = (await page.evaluate(() => window.hibi.getDocument()))
    .revision
  await splitTab(app, page, second)
  const leftEditor = page.locator(
    '.editor-page[data-side="left"] .rich-pane .cm-content',
  )
  const leftNode = await leftEditor.elementHandle()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    second,
  )
  assert.equal(
    await page.evaluate(() =>
      window.viewProps['view-fixture.panel:first'].focusDocument(),
    ),
    true,
  )
  await waitForAsync(
    page,
    async (id) =>
      (await window.hibi.getDocument()).tabId === id &&
      document
        .querySelector('.editor-page[data-side="left"]')
        ?.getAttribute('data-active') === 'true' &&
      document.activeElement
        ?.closest('.editor-page')
        ?.getAttribute('data-side') === 'left',
    first,
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).revision,
    firstRevision,
  )
  assert.equal(
    await page.evaluate(
      (node) =>
        node ===
        document.querySelector(
          '.editor-page[data-side="left"] .rich-pane .cm-content',
        ),
      leftNode,
    ),
    true,
  )
  await page.getByRole('button', { name: 'Close split' }).click()
  await page.locator('.editor-page[data-side]').waitFor({ state: 'detached' })
  await waitForDocumentEditor(app, page)
  await page.evaluate(() => {
    window.viewsFixture.handles.slow = window.viewsFixture.slow.open()
  })
  await page.getByText('Loading view…', { exact: true }).waitFor()
  await replaceRichText(page, editor, 'still editable')
  assert.equal(await editor.textContent(), 'still editable')
  await page.evaluate(() => window.finishView())
  await page
    .getByRole('region', { name: 'Slow panel' })
    .getByRole('button', { name: 'Count 0' })
    .waitFor()
  await page.evaluate(() => window.viewsFixture.broken.open())
  await page
    .getByRole('alert')
    .filter({ hasText: 'Could not load this view.' })
    .waitFor()
  assert.equal(await editor.getAttribute('contenteditable'), 'true')
  await page.evaluate(() => window.viewsFixture.handles.pinned.show())
  assert.equal(
    await panel.locator('.bound-text').textContent(),
    'first document',
  )
  await page.evaluate(() => window.viewsFixture.panel.dispose())
  await panel.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.viewsFixture.handles.pinned.show())
  assert.equal(await page.locator('.addon-panel:not([hidden])').count(), 0)
  await page.evaluate(() => window.viewsFixture.queuedRight.show())
  const right = page.locator('.addon-sidebar[data-side="right"]')
  await right.getByRole('button', { name: 'Count 0' }).click()
  assert.equal(await sidebar.isVisible(), true)
  assert.equal(
    await page.evaluate(() => window.viewsFixture.queuedRight.id),
    'view-fixture.right:right:queued',
  )
  await page
    .getByRole('button', { name: 'Toggle right sidebar', exact: true })
    .click()
  await right.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.viewsFixture.queuedRight.show())
  await right.getByRole('button', { name: 'Count 1' }).waitFor()
  const other = (
    await page.evaluate(() => window.hibi.getDocument())
  ).tabs.find((tab) => tab.id !== first).id
  await splitTab(app, page, other)
  const splitRight = page.locator('.editor-page[data-side="right"]')
  await splitRight.waitFor()
  await page.evaluate(() => {
    window.viewsFixture.handles.rightFollow = window.viewsFixture.follow.open({
      side: 'right',
    })
  })
  assert.equal(
    await page
      .locator('.addon-sidebar[data-side="left"]')
      .getByRole('button', { name: 'Count 0' })
      .isVisible(),
    true,
  )
  await right.getByRole('button', { name: 'Count 0' }).waitFor()
  await page.evaluate(() => window.viewsFixture.handles.rightFollow.hide())
  assert.equal(await page.locator('.app').getAttribute('data-sidebar'), 'true')
  assert.equal(
    await page.locator('.app').getAttribute('data-right-sidebar'),
    'false',
  )
  await page.evaluate(() => window.viewsFixture.queuedRight.show())
  await right.getByRole('button', { name: 'Count 1' }).waitFor()
  const lastDocument = await page.evaluate(() =>
    window.hibi.getDocument().then((state) => state.tabs.at(-1).id),
  )
  await page.locator(`#document-tab-${lastDocument}`).click()
  await page.evaluate(() => {
    const f = window.viewsFixture
    f.handles.tab = f.tab.open({ id: 'dashboard' })
  })
  const addonTab = page.getByRole('tab', { name: 'Fixture tab' })
  const tabContent = page.getByRole('tabpanel', { name: 'Fixture tab' })
  await tabContent.getByRole('button', { name: 'Count 0' }).click()
  await notice.waitFor({ state: 'detached' })
  assert.equal(await addonTab.getAttribute('aria-selected'), 'true')
  assert.equal(await editor.isVisible(), false)
  assert.equal(await splitRight.isVisible(), false)
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await pressShortcut(app, `${modifier}+Alt+Left`)
  await page
    .getByRole('tab', { name: 'Fixture tab', selected: false })
    .waitFor()
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    lastDocument,
  )
  await page.waitForFunction(() =>
    document.activeElement?.matches('.cm-content'),
  )
  await pressShortcut(app, `${modifier}+Alt+Right`)
  await page.getByRole('tab', { name: 'Fixture tab', selected: true }).waitFor()
  await page.locator(`#document-tab-${first}`).click()
  assert.equal(await editor.isVisible(), true)
  await notice.waitFor()
  assert.equal(await splitRight.isVisible(), true)
  await addonTab.click()
  await tabContent.getByRole('button', { name: 'Count 1' }).waitFor()
  await addonTab.focus()
  await holdFrames(page)
  await page.keyboard.press('ArrowLeft')
  await page
    .getByRole('tab', { name: 'Fixture tab', selected: false })
    .waitFor()
  await page
    .locator(
      '.document-tabs[aria-busy="false"] [role="tab"][id^="document-tab-"][aria-selected="true"]',
    )
    .waitFor()
  await page.waitForFunction(
    () =>
      document.activeElement?.getAttribute('role') === 'tab' &&
      document.activeElement.getAttribute('aria-selected') === 'true',
  )
  await page.keyboard.press('End')
  await page.getByRole('tab', { name: 'Fixture tab', selected: true }).waitFor()
  await clickMenu(app, 'Close tab')
  await addonTab.waitFor({ state: 'detached' })
  assert.equal(await editor.isVisible(), true)
  await page.evaluate(() => window.releaseFrames())
  await page.waitForFunction(() =>
    document.activeElement?.matches('.cm-content'),
  )
  await page.evaluate(() => {
    const f = window.viewsFixture
    f.handles.tab = f.tab.open({ id: 'pointer' })
  })
  await addonTab.focus()
  await holdFrames(page)
  await page.keyboard.press('ArrowLeft')
  await page
    .locator(
      '.document-tabs[aria-busy="false"] [role="tab"][id^="document-tab-"][aria-selected="true"]',
    )
    .waitFor()
  await addonTab.click()
  await page.getByRole('tab', { name: 'Fixture tab', selected: true }).waitFor()
  await clickMenu(app, 'Close tab')
  await addonTab.waitFor({ state: 'detached' })
  await page.evaluate(() => window.releaseFrames())
  await page.waitForFunction(() =>
    document.activeElement?.matches('.cm-content'),
  )
  await page.evaluate(() => {
    const f = window.viewsFixture
    f.handles.tab = f.tab.open({ id: 'queued-close' })
  })
  await tabContent.getByRole('button', { name: 'Count 0' }).click()
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame
    const frames = []
    window.viewCloseFrames = frames
    window.requestAnimationFrame = (callback) => {
      frames.push(callback)
      return 0
    }
    try {
      window.viewsFixture.handles.tab.close()
    } finally {
      window.requestAnimationFrame = frame
    }
  })
  await addonTab.waitFor({ state: 'detached' })
  assert.equal(await editor.isVisible(), true)
  const sidebarControl = right.getByRole('button', {
    name: 'Count 1',
    exact: true,
  })
  await sidebarControl.focus()
  assert.equal(
    await sidebarControl.evaluate(
      (element) => element === document.activeElement,
    ),
    true,
    'sidebar control owns focus before deferred close',
  )
  const queued = await page.evaluate(() => {
    const frames = window.viewCloseFrames
    delete window.viewCloseFrames
    for (const callback of frames) callback(performance.now())
    return frames.length
  })
  assert.ok(queued > 0, 'addon tab close queued its deferred focus')
  assert.equal(
    await sidebarControl.evaluate(
      (element) => element === document.activeElement,
    ),
    true,
    'closing an addon tab preserves newly focused sidebar controls',
  )
  await page.locator(`#document-tab-${first}`).click()
  await page.evaluate(() => {
    window.viewsFixture.handles.tab = window.viewsFixture.tab.open({
      id: 'dashboard',
    })
  })
  await tabContent.getByRole('button', { name: 'Count 0' }).waitFor()
  await clickMenu(app, 'Settings')
  await page.getByRole('tab', { name: 'Addon Manager', exact: true }).click()
  await page.locator('#addon-view-fixture').click()
  await page.waitForFunction(
    () => document.querySelector('#addon-view-fixture')?.checked === false,
  )
  await page.getByRole('button', { name: 'Back to app', exact: true }).click()
  assert.equal(await page.locator('[data-addon-view]').count(), 0)
  assert.equal(await addonTab.count(), 0)
  assert.equal(await notice.count(), 0)
  assert.equal(await editor.textContent(), 'still editable')
  assert.equal(await sidebar.count(), 0)
  await page.getByText(/no view selected/i).waitFor()
})
