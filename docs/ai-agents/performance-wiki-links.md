# Cross-folder wiki links

On 2026-12-14, a fresh reference index for 1,024 Markdown notes took 1,433 ms at `c072a7c8` and 128 ms with the folded filename index. Each note linked to the next note in another folder by name. Previously, each such link scanned the whole workspace for case-insensitive matches at the root and beside the source. The index now narrows those checks to files with matching names. Many files with the same name can still require many comparisons.

The timer covers Markdown parsing, cooperative indexing and the first backlink query. It excludes file reads, IPC and rendering. Each cell gives the median and range in milliseconds over ten alternating pairs after one warmup per version. Node 24.22.3 ran the TypeScript sources on an Apple M3 Pro with macOS 27.2.1 under heavy CPU load.

| Notes | Before | After |
| ---: | ---: | ---: |
| 128 | 41 (38 to 60) | 20 (13 to 31) |
| 256 | 117 (100 to 169) | 36 (22 to 72) |
| 512 | 366 (304 to 471) | 59 (46 to 68) |
| 1,024 | 1,433 (1,311 to 1,530) | 128 (94 to 266) |
| 2,048 | 5,545 (5,266 to 6,208) | 245 (205 to 354) |

With the complete set of runtime changes, opening the Backlinks sidebar took 1,943 ms (1,698 to 2,886), down from 3,701 ms (2,955 to 6,688) at `c072a7c8`. This separate comparison used production assets in hidden Electron 45.2.1 windows and 1,024 notes with three links each. Each build had its own primed profile and ten measured relaunches in alternating order. With the note already open, the renderer timed the sidebar click through the first animation frame with all three paths visible. Playwright verified the full list after the measurement.

Build both checkouts with `npm run build`. From the candidate checkout, run `node scripts/benchmark-wiki-backlinks.mjs /path/to/c072a7c8 10`. The script primes each profile once and prints one JSON record per measured launch. It verifies the complete list and removes the temporary workspace and profiles when finished.

For the reference index alone, save the following as `/tmp/wiki-links.mjs`. From the candidate checkout, run `node /tmp/wiki-links.mjs /path/to/c072a7c8 1024` with the same dependencies installed in both checkouts. The checks after each timing verify every forward and reverse link.

```mjs
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const load = root => import(pathToFileURL(root + '/src/main/workspace-reference-index.ts'))
const before = await load(process.argv[2])
const after = await load(process.cwd())
const n = Number(process.argv[3])
const name = i => 'Note ' + String(i).padStart(4, '0')
const path = i => 'Project ' + i % 8 + '/' + name(i) + '.md'
const body = 'Notes for our next meeting. Review the checklist and previous decisions before Friday. '.repeat(6)
const pages = Array.from({ length: n }, (_, i) => ({
  path: path(i),
  markdown: '# ' + name(i) + '\n\n#work [[' + name((i + 1) % n) + ']]\n\n' + body,
}))
const workspace = { workspaceId: 'links', workspaceGeneration: 1 }
for (let round = -1; round < 10; round++) {
  const order = round % 2 === 1 ? [after, before] : [before, after]
  for (const version of order) {
    const start = performance.now()
    const index = new version.WorkspaceReferenceIndex()
    const built = await index.applyCooperatively(workspace, pages)
    const result = await index.referencesCooperatively('backlinks', path(1), 0, 100, () => true)
    const ms = performance.now() - start
    assert.deepEqual(built, { parsed: n, resolved: n })
    assert.deepEqual(result.items, [path(0)])
    for (let i = 0; i < n; i++) {
      assert.deepEqual(index.links(path(i), 0, 100).items, [path((i + 1) % n)])
      assert.deepEqual(index.backlinks(path(i), 0, 100).items, [path((i + n - 1) % n)])
    }
    if (round >= 0) console.log(round, version === before ? 'before' : 'after', ms)
  }
}
```
