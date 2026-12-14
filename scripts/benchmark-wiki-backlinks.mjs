import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  electron,
  openInDocumentEditor,
  showTestWindows,
  waitForDocumentEditor,
} from '../tests/electron.mjs'

const [before, pairs = '10'] = process.argv.slice(2)
assert.ok(before, 'Pass the path to the baseline checkout')
assert.ok(Number.isInteger(Number(pairs)) && Number(pairs) > 0)
assert.equal(showTestWindows, false)
const builds = { before: resolve(before), after: process.cwd() }
assert.notEqual(builds.before, builds.after)

const count = 1024
const steps = [1, 3, 5]
const title = (i) => `Note ${String(i).padStart(4, '0')}`
const name = (i) => (i === 0 ? 'Start' : title(i))
const path = (i) => (i === 0 ? 'Start.md' : `Project ${i % 8}/${name(i)}.md`)
const expected = steps.map((step) => path(count - step)).sort()
const dir = await mkdtemp(join(tmpdir(), 'hibi-backlinks-'))
const root = join(dir, 'notes')

async function measure(build, round) {
  const app = await electron.launch({
    args: [builds[build], `--user-data-dir=${join(dir, build)}`],
    diagnostics: false,
  })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(60_000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await waitForDocumentEditor(app, page)
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      })
    }, root)
    await page.evaluate(() => window.hibi.openWorkspace(false))
    const row = page.getByRole('treeitem', { name: 'Start.md', exact: true })
    if (!(await row.isVisible()))
      await page
        .getByRole('button', { name: /toggle workspace sidebar/i })
        .click()
    await openInDocumentEditor(app, page, () => row.click(), {
      timeout: 30_000,
    })
    const toggle = page.getByRole('button', { name: 'Toggle right sidebar' })
    if (round === -1) {
      await toggle.click()
      await page.getByRole('button', { name: 'Right sidebar views' }).click()
      await page.getByRole('menuitem', { name: 'Backlinks' }).click()
    }
    const sidebar = page.getByRole('complementary', { name: 'Backlinks' })
    if (round >= 0) {
      await toggle.evaluate((button, paths) => {
        const onClick = () => {
          const start = performance.now()
          const frame = () => {
            const labels = Array.from(
              document.querySelectorAll('.backlinks-sidebar .sidebar-label'),
            )
            const visible = labels.filter((label) =>
              label.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              }),
            )
            if (
              paths.every((path) =>
                visible.some((label) => label.textContent === path),
              )
            )
              performance.measure('backlinks', { start })
            else requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        }
        button.addEventListener('click', onClick, { capture: true, once: true })
      }, expected)
      await toggle.click()
    }
    await Promise.all(
      expected.map((file) =>
        sidebar.getByText(file, { exact: true }).waitFor(),
      ),
    )
    assert.equal(await sidebar.getByRole('status').count(), 0)
    const links = await sidebar.locator('.sidebar-label').allTextContents()
    assert.deepEqual(links.sort(), expected)
    assert.deepEqual(errors, [])
    if (round >= 0) {
      const measurement = await page.waitForFunction(
        () => performance.getEntriesByName('backlinks', 'measure')[0]?.duration,
      )
      const ms = await measurement.jsonValue()
      console.log(JSON.stringify({ round, build, ms }))
    }
  } finally {
    await app.close()
  }
}

try {
  await mkdir(root)
  for (let i = 0; i < 8; i++) await mkdir(join(root, `Project ${i}`))
  const body =
    'Meeting notes. Review the checklist and earlier decisions before Friday. '.repeat(
      12,
    )
  for (let i = 0; i < count; i++) {
    const links = steps
      .map((step) => `[[${name((i + step) % count)}]]`)
      .join(', ')
    await writeFile(
      join(root, path(i)),
      `# ${title(i)}\n\n#work ${links}\n\n${body}`,
    )
  }
  for (let round = -1; round < Number(pairs); round++) {
    const order = round % 2 === 1 ? ['after', 'before'] : ['before', 'after']
    for (const build of order) await measure(build, round)
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
