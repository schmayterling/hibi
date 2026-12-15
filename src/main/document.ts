import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  copyFile,
  link,
  lstat,
  readFile,
  realpath,
  stat,
  unlink,
} from 'node:fs/promises'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from 'node:path'
import { app, type BrowserWindow, dialog } from 'electron'
import {
  type AutosaveResult,
  DOCUMENT_CHANNELS,
  type DocumentFocus,
  type DocumentSaved,
  type DocumentState,
  type DocumentTab,
} from '../shared/desktop'
import type { DocumentSaveResult } from '../shared/document-edits'
import { imageExtensions, isImageDocument } from '../shared/document-types'
import { HISTORY_CHANNELS } from '../shared/history'
import { type SourceSnapshot, SourceStore } from '../shared/source-buffer'
import { SourceMaintenance } from '../shared/source-maintenance'
import {
  BRIEF_RENAME,
  fileHeldOpen,
  PATIENT_RENAME,
  retryRename,
} from './atomic-rename'
import { documentExtensions, isDocumentName } from './document-types'
import { runFileDialog } from './file-operation-dialog'
import {
  markedReadOnly,
  matchesMarkdown,
  readMarkdownChunks,
  removeUnfinishedCopies,
  validateMarkdown,
  writeMarkdown,
  writeText,
} from './files'
import { historyProtectionError, recordVersions, sourceHash } from './history'
import { notePlace, offeredNotePlace, offerNotePlace } from './note-places'
import type { UnsavedNote } from './recovery-journal'
import {
  flushUndoHistory,
  relocateUndoHistory,
  removeUndoHistory,
} from './undo-history'
import { isPathInside } from './workspace-paths'

let path: string | null = null
let pendingPath: string | null = null
let revision = 0
let highestRevision = 0
// A recovered root stays in the journal until a user edits or requests a save.
const recovered = new WeakMap<SourceStore, number>()
function advanceRevision() {
  revision = ++highestRevision
}
let untitledName = 'untitled.md'
let newNoteOrigin: string | null = null
let draftId = randomUUID()
let back: string[] = []
let forward: string[] = []
let activeTab: string = randomUUID()
let activeTabOpen = false
export const documentSources = new WeakMap<
  DocumentState,
  {
    store: SourceStore
    current: SourceSnapshot
    saved: SourceSnapshot
    owns: () => boolean
    live: () => boolean
  }
>()
const materialized = new WeakMap<SourceSnapshot, string>()
const equalSaved = new WeakMap<SourceSnapshot, SourceSnapshot>()
const dirtyTimers = new Map<string, ReturnType<typeof setTimeout>>()
let maintenance: SourceMaintenance | null = null
let maintenanceSource: SourceStore | null = null
let maintenanceVersion = -1
let maintenanceLength = 0
let maintenanceWritten = 0
let source = makeSource('')
let saved = source.snapshot()
function releaseMaintenance() {
  maintenance?.dispose()
  maintenance = null
  maintenanceSource = null
}
function makeSource(text: string, tabId = activeTab, version = 0) {
  releaseMaintenance()
  const store = new SourceStore(text, { tabId, revision }, version)
  materialized.set(store.snapshot(), text)
  return store
}
async function* noText(): AsyncGenerator<string> {}
async function readSource(file: string, tabId = activeTab, version = 0) {
  // An image has no text; the viewer reads its bytes on its own.
  if (isImageDocument(file)) {
    const info = await stat(file)
    if (!info.isFile())
      throw new Error('Choose an image file, not a folder or device.')
    return SourceStore.load(noText(), { tabId, revision }, version)
  }
  try {
    return await SourceStore.load(
      readMarkdownChunks(file),
      { tabId, revision },
      version,
    )
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code ===
      'ERR_ENCODING_INVALID_ENCODED_DATA'
    )
      throw new Error(
        `Hibi can’t open ${basename(file)}. Choose a UTF-8 text file or a PNG, JPEG, WebP, GIF, or SVG image.`,
      )
    throw error
  }
}
async function sameSource(a: SourceSnapshot, b: SourceSnapshot) {
  const comparison = a.compare(b)
  let started = performance.now()
  for (;;) {
    const next = comparison.next()
    if (next.done) return next.value
    if (performance.now() - started >= 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      started = performance.now()
    }
  }
}
function textOf(snapshot: SourceSnapshot) {
  let text = materialized.get(snapshot)
  if (text === undefined) {
    text = snapshot.materialize()
    materialized.set(snapshot, text)
  }
  return text
}
function dirty(store: SourceStore, baseline: SourceSnapshot) {
  const current = store.snapshot()
  if (
    current.sharesRoot(baseline) ||
    store.ownsCurrentSnapshot(baseline) ||
    equalSaved.get(current) === baseline
  )
    return false
  const a = materialized.get(current),
    b = materialized.get(baseline)
  return a === undefined || b === undefined || a !== b
}
/** Internal source authority; never exposed to renderer or addon IPC. */
export function getDocumentSource() {
  const before = source.snapshot(),
    text = materialized.get(before)
  const current = source.reidentify({ tabId: activeTab, revision })
  if (current !== before && text !== undefined) materialized.set(current, text)
  if (current !== before && equalSaved.get(before) === saved)
    equalSaved.set(current, saved)
  return source
}
export function getDocumentSourceFor(id: string) {
  if (id === activeTab) return getDocumentSource()
  const draft = tabs.get(id)
  if (!draft) throw new Error('This tab is no longer open.')
  return draft.source
}
function maintainActiveSource(window: BrowserWindow) {
  if (maintenanceSource !== source) {
    maintenance?.dispose()
    maintenanceSource = source
    maintenanceVersion = -1
    maintenanceLength = source.snapshot().utf16Length
    maintenanceWritten = 0
    const store = source
    maintenance = new SourceMaintenance(
      store,
      (change) => {
        if (source !== store || window.isDestroyed()) return
        const clean = !dirty(store, saved)
        store.commitCompaction(change)
        if (saved === change.before) saved = change.after
        if (clean) equalSaved.set(change.after, saved)
        updateDocumentEdited(window)
      },
      (error) => console.error('Source storage maintenance failed:', error),
    )
  }
  const currentSource = source.snapshot(),
    written = source.counters().arenaWrittenUnits
  if (maintenanceVersion !== currentSource.version) {
    const editedUnits =
      maintenanceVersion < 0
        ? 256 * 1024
        : Math.max(0, written - maintenanceWritten) +
          Math.max(0, maintenanceLength - currentSource.utf16Length)
    maintenanceVersion = currentSource.version
    maintenanceLength = currentSource.utf16Length
    maintenanceWritten = written
    maintenance!.changed(editedUnits)
  }
}

/** Update the edited tab without scanning its text on the incoming-edit stack. */
export function updateDocumentEdited(window: BrowserWindow, tabId = activeTab) {
  if (tabId === activeTab) maintainActiveSource(window)
  const draft = tabId === activeTab ? snapshot() : tabs.get(tabId)
  if (!draft) return
  if (tabId !== activeTab) updateTabDirty(tabId, draft)
  refreshDirtyIndicator(window)
  clearTimeout(dirtyTimers.get(tabId))
  dirtyTimers.delete(tabId)
  const current = draft.source.snapshot(),
    baseline = draft.saved
  if (
    !dirty(draft.source, baseline) ||
    current.utf16Length !== baseline.utf16Length ||
    current.utf8Bytes !== baseline.utf8Bytes
  )
    return
  const comparison = current.compare(baseline)
  const step = () => {
    dirtyTimers.delete(tabId)
    const live = tabId === activeTab ? snapshot() : tabs.get(tabId)
    if (
      window.isDestroyed() ||
      live?.source !== draft.source ||
      live.source.snapshot().version !== current.version ||
      live.saved !== baseline
    )
      return
    const start = performance.now()
    do {
      const next = comparison.next()
      if (next.done) {
        if (next.value) {
          equalSaved.set(live.source.snapshot(), baseline)
          if (tabId !== activeTab) updateTabDirty(tabId, live)
          refreshDirtyIndicator(window)
        }
        return
      }
    } while (performance.now() - start < 1)
    dirtyTimers.set(tabId, setTimeout(step, 0))
  }
  dirtyTimers.set(tabId, setTimeout(step, 0))
}
const tabs = new Map<string, ReturnType<typeof snapshot>>()
const dirtyTabs = new Set<string>()
const windowDirty = new WeakMap<BrowserWindow, boolean>()
let tabsEnabled = true
const tabsPreferencePath = () =>
  join(app.getPath('userData'), 'document-tabs.json')

export async function loadDocumentPreferences() {
  try {
    tabsEnabled =
      JSON.parse(await readFile(tabsPreferencePath(), 'utf8')) !== false
  } catch {
    tabsEnabled = true
  }
}

export async function setTabsEnabled(window: BrowserWindow, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new Error('Invalid tabs preference.')
  storeTab()
  const ids = enabled ? [] : [...tabs.keys()].filter((id) => id !== activeTab)
  const closing = await confirmClosingTabs(window, ids)
  if (!closing) return getDocument()
  await flushUndoHistory(window)
  checkClosingTabs(closing)
  await writeText(tabsPreferencePath(), JSON.stringify(enabled))
  try {
    checkClosingTabs(closing)
  } catch (error) {
    // An edit arrived while the preference was being written.
    await writeText(tabsPreferencePath(), JSON.stringify(tabsEnabled))
    throw error
  }
  tabsEnabled = enabled
  if (!enabled) {
    back = []
    forward = []
  }
  return forgetTabs(window, closing)
}

function snapshot() {
  return {
    source,
    saved,
    path,
    pendingPath,
    newNoteOrigin,
    untitledName,
    draftId,
  }
}
function storeTab() {
  if (!activeTabOpen) {
    if (
      !source.snapshot().utf16Length &&
      !path &&
      !pendingPath &&
      untitledName === 'untitled.md'
    )
      return
    activeTabOpen = true
  }
  const draft = snapshot()
  tabs.set(activeTab, draft)
  updateTabDirty(activeTab, draft)
}
function updateTabDirty(id: string, draft: ReturnType<typeof snapshot>) {
  const changed = dirty(draft.source, draft.saved) || !!draft.pendingPath
  if (changed) dirtyTabs.add(id)
  else dirtyTabs.delete(id)
  return changed
}
function activateTab(id: string) {
  const draft = tabs.get(id)
  if (!draft) throw new Error('This tab is no longer open.')
  if (draft.source !== source) releaseMaintenance()
  activeTab = id
  ;({ source, saved, path, pendingPath, newNoteOrigin, untitledName, draftId } =
    draft)
  // Prompts activate tabs briefly; a retained tab keeps its revision.
  revision = source.snapshot().document.revision
}
async function startTab(window: BrowserWindow, reuseEmpty = false) {
  if (!tabsEnabled) {
    if (!(await confirmDiscard(window))) return false
    tabs.clear()
    dirtyTabs.clear()
    back = []
    forward = []
    activeTab = randomUUID()
    activeTabOpen = true
    return true
  }
  storeTab()
  if (reuseEmpty && isEmptyTab()) {
    activeTabOpen = true
    return true
  }
  activeTab = randomUUID()
  activeTabOpen = true
  return true
}
function isEmptyTab() {
  return (
    !path &&
    !pendingPath &&
    !source.snapshot().utf16Length &&
    untitledName === 'untitled.md'
  )
}
export function getOpenDocuments() {
  storeTab()
  return [...tabs].map(([id, draft]) => {
    const current = draft.source.snapshot(),
      baseline = draft.saved
    return {
      get markdown() {
        return textOf(current)
      },
      get saved() {
        return textOf(baseline)
      },
      path: draft.path,
      pendingPath: draft.pendingPath,
      untitledName: draft.untitledName,
      draftId: draft.draftId,
      contentVersion: current.version,
      tabId: id,
      file: draft.path ?? draft.pendingPath,
      dirty: updateTabDirty(id, draft),
    }
  })
}
/** Explorer metadata without materializing open document text. */
export function getOpenDocumentMetadata() {
  storeTab()
  return [...tabs].map(([id, draft]) => ({
    file: draft.path,
    pendingPath: draft.pendingPath,
    dirty: updateTabDirty(id, draft),
  }))
}
export function hasOpenDocumentPath(file: string) {
  storeTab()
  for (const draft of tabs.values())
    if (draft.path === file || draft.pendingPath === file) return true
  return false
}
export function getOpenDocumentVersions(): readonly {
  file: string
  tabId: string
  contentVersion: number
}[] {
  storeTab()
  const versions = []
  for (const [tabId, draft] of tabs) {
    const file = draft.path ?? draft.pendingPath
    if (file)
      versions.push({
        file,
        tabId,
        contentVersion: draft.source.snapshot().version,
      })
  }
  return versions
}
export function getDocumentTabs(): DocumentTab[] {
  storeTab()
  return [...tabs].map(([id, draft]) => ({
    id,
    name:
      draft.path || draft.pendingPath
        ? basename((draft.path ?? draft.pendingPath)!)
        : draft.untitledName,
    dirty: updateTabDirty(id, draft),
  }))
}
/** Tabs with text the recovery journal keeps; an empty new note has none. */
export function getUnsavedNotes(): UnsavedNote[] {
  storeTab()
  return [...tabs].flatMap(([tabId, draft]) => {
    const text = draft.source.snapshot()
    // A recovered deletion is still a draft when the original file is gone.
    const restoredDraft =
      !draft.path && recovered.get(draft.source) === text.version
    return restoredDraft ||
      (dirty(draft.source, draft.saved) &&
        (text.utf16Length || draft.saved.utf16Length))
      ? [
          {
            tabId,
            path: draft.path ?? draft.pendingPath,
            named: !!draft.path,
            name:
              draft.path || draft.pendingPath
                ? basename((draft.path ?? draft.pendingPath)!)
                : draft.untitledName,
            text,
            saved: draft.saved,
          },
        ]
      : []
  })
}
export function hasUnsavedDocuments() {
  storeTab()
  return dirtyTabs.size > 0
}
function refreshDirtyIndicator(window: BrowserWindow) {
  const edited = hasUnsavedDocuments()
  if (windowDirty.get(window) === edited) return
  window.setDocumentEdited(edited)
  windowDirty.set(window, edited)
}
const reportedOutside = new WeakMap<SourceStore, string>()
/** Whether another app changed the file under a tab's unsaved edits; `once` skips a reported change. */
async function changedOutside(id: string, once: boolean) {
  const draft = id === activeTab ? snapshot() : tabs.get(id)
  if (!draft?.path || !dirty(draft.source, draft.saved)) return false
  try {
    const info = await stat(draft.path, { bigint: true })
    const seen = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    if (once && reportedOutside.get(draft.source) === seen) return false
    if (await matchesMarkdown(draft.path, draft.saved)) return false
    reportedOutside.set(draft.source, seen)
    return true
  } catch {
    // Missing or unreadable files keep their edits; saving reports them.
    return false
  }
}
export async function selectDocumentTab(
  window: BrowserWindow,
  id: unknown,
  remember = true,
  refresh: boolean | 'discard' = false,
  closing?: ClosingTabs,
): Promise<DocumentState> {
  storeTab()
  if (typeof id !== 'string' || !tabs.has(id))
    throw new Error('This tab is no longer open.')
  if (id === activeTab && !refresh) return getDocument()
  const current = source.snapshot()
  // Switching to edits over an outside change asks once whether to replace it.
  if (!refresh && (await changedOutside(id, true)))
    await confirmTabDiscard(window, id, saveRetained)
  const draft = tabs.get(id)
  if (!draft) throw new Error('This tab is no longer open.')
  if (!source.ownsCurrentSnapshot(current))
    throw new Error('The document changed while switching tabs. Try again.')
  // Explicit reopens confirm discarding first, and drafts then take their planned file.
  const modified = dirty(draft.source, draft.saved)
  const discard = refresh === 'discard'
  const file = draft.path ?? (discard ? draft.pendingPath : null)
  let refreshed: ReturnType<typeof snapshot> | undefined
  let missing: string | null = null
  if (file && (discard || !modified)) {
    const target = draft.source.snapshot(),
      baseline = draft.saved
    const reload = discard && (modified || !draft.path)
    let content: SourceStore | null = null
    try {
      // Images have no text to compare; the viewer rereads them on a new revision.
      if (
        !isImageDocument(file) &&
        (reload || !(await matchesMarkdown(file, target)))
      )
        content = await readSource(file, id, target.version + 1)
    } catch (error) {
      // A file moved or deleted outside Hibi leaves the tab's text as it is.
      missingFile(error as NodeJS.ErrnoException)
      missing = basename(file)
    }
    const changed =
      content !== null &&
      (reload || !(await sameSource(target, content.snapshot())))
    if (!source.ownsCurrentSnapshot(current))
      throw new Error('The document changed while switching tabs. Try again.')
    const latest = id === activeTab ? snapshot() : tabs.get(id)
    if (
      !latest ||
      latest.source !== draft.source ||
      !latest.source.ownsCurrentSnapshot(target) ||
      latest.saved !== baseline ||
      latest.path !== draft.path ||
      latest.pendingPath !== draft.pendingPath
    )
      throw new Error('The document changed while switching tabs. Try again.')
    if (changed && content) {
      // Reads can replace the active tab's cached entry while the file loads.
      refreshed = {
        ...latest,
        source: content,
        saved: content.snapshot(),
        path: file,
        pendingPath: null,
      }
    }
  }
  if (closing) checkClosingTabs(closing)
  if (refreshed) tabs.set(id, refreshed)
  if (remember && id !== activeTab) rememberLocation()
  activateTab(id)
  advanceRevision()
  refreshDirtyIndicator(window)
  if (missing)
    window.webContents.send(
      HISTORY_CHANNELS.notice,
      `${missing} was moved or deleted outside Hibi. Save to keep this text.`,
    )
  return getDocument()
}

/** Change command focus without refreshing a visible editor's document or revision. */
export async function focusDocumentTab(
  window: BrowserWindow,
  id: unknown,
  expected: unknown,
  locked: (
    prompt: (window: BrowserWindow) => Promise<unknown>,
  ) => Promise<unknown>,
): Promise<DocumentFocus> {
  storeTab()
  if (typeof id !== 'string' || !tabs.has(id))
    throw new Error('This tab is no longer open.')
  const version = getDocumentSourceFor(id).snapshot()
  if (
    !expected ||
    typeof expected !== 'object' ||
    !('contentVersion' in expected) ||
    !('revision' in expected) ||
    expected.contentVersion !== version.version ||
    expected.revision !== version.document.revision
  )
    throw new Error('This pane has edits pending synchronization. Try again.')
  // Focusing a pane over an outside change asks once, as a tab switch does.
  // The check and its prompt hold the file-operation lock, so no other file
  // operation runs between them; the focus itself does not.
  await locked(async (window) => {
    if (await changedOutside(id, true))
      await confirmTabDiscard(window, id, saveRetained)
  })
  if (!getDocumentSourceFor(id).ownsCurrentSnapshot(version))
    throw new Error('This pane has edits pending synchronization. Try again.')
  if (id !== activeTab) {
    activateTab(id)
    refreshDirtyIndicator(window)
  }
  const currentPath = getDocumentPath()
  const current = getDocumentSource().snapshot()
  return {
    tabId: activeTab,
    tabs: getDocumentTabs(),
    tabsEnabled,
    id: currentPath
      ? createHash('sha256').update(currentPath).digest('hex')
      : draftId,
    name: currentPath ? basename(currentPath) : untitledName,
    dirty: dirty(source, saved) || !!pendingPath,
    ephemeral: !!pendingPath,
    revision,
    contentVersion: current.version,
    canAutosave: path !== null,
  }
}

/** Runs a prompt, by default the discard prompt, with this tab's source active. */
async function confirmTabDiscard<T>(
  window: BrowserWindow,
  id: string,
  prompt: (window: BrowserWindow) => Promise<T>,
) {
  storeTab()
  const previous = activeTab
  try {
    activateTab(id)
    return await prompt(window)
  } finally {
    storeTab()
    activateTab(previous)
    refreshDirtyIndicator(window)
  }
}
type ClosingTabs = {
  versions: Map<string, SourceSnapshot>
  keepChanged?: (message: string) => void
}

async function confirmClosingTabs(
  window: BrowserWindow,
  ids: Iterable<string>,
): Promise<ClosingTabs | null> {
  const versions = new Map<string, SourceSnapshot>()
  for (const id of ids) {
    const draft = tabs.get(id)
    if (!draft) throw new Error('This tab is no longer open.')
    const confirmed =
      draft.pendingPath || dirty(draft.source, draft.saved)
        ? await confirmTabDiscard(window, id, confirmDiscard)
        : getDocumentSourceFor(id).snapshot()
    if (!confirmed) return null
    versions.set(id, confirmed)
  }
  return { versions }
}

/** Journal edits can arrive outside the file-operation lock while a close waits. */
export function checkClosingTabs({ versions, keepChanged }: ClosingTabs) {
  for (const [id, confirmed] of versions) {
    const draft = id === activeTab ? snapshot() : tabs.get(id)
    if (!draft) throw new Error('This tab is no longer open.')
    if (draft.source.ownsCurrentSnapshot(confirmed)) continue
    const name = basename(draft.path ?? draft.pendingPath ?? draft.untitledName)
    const message = `The tab for ${name} stayed open because it changed while Hibi was closing it.`
    if (!keepChanged) throw new Error(message)
    versions.delete(id)
    keepChanged(message)
  }
}

export async function confirmDiscardAll(
  window: BrowserWindow,
  within?: string,
) {
  const affected = getOpenDocuments().filter(
    (draft) => !within || containsPath(within, draft.file),
  )
  // An empty editor only appears in the tabs map after its first edit.
  const empty =
    !within && !activeTabOpen ? getDocumentSource().snapshot() : null
  const closing = await confirmClosingTabs(
    window,
    affected.map((draft) => draft.tabId),
  )
  if (!closing) return null
  if (empty) closing.versions.set(empty.document.tabId, empty)
  if (within) checkClosingTabs(closing)
  return closing
}
function containsPath(parent: string, file: string | null) {
  if (!file) return false
  return isPathInside(parent, file)
}
async function removeTabs(
  window: BrowserWindow,
  closing: ClosingTabs,
  preferredTab?: string,
) {
  // Saves made in the prompts reach the closing tabs' undo histories first.
  await flushUndoHistory(window)
  checkClosingTabs(closing)
  storeTab()
  const { versions } = closing
  if (versions.has(activeTab)) {
    const order = [...tabs.keys()]
    const next =
      (preferredTab && tabs.has(preferredTab) ? preferredTab : undefined) ??
      order
        .slice(order.indexOf(activeTab) + 1)
        .find((id) => !versions.has(id)) ??
      order.findLast((id) => !versions.has(id))
    // The tab shown next is checked for outside changes, as a tab switch does.
    if (next)
      await selectDocumentTab(window, next, false, false, closing).catch(
        (error: unknown) => {
          checkClosingTabs(closing)
          if (!versions.has(activeTab)) return
          // A next tab whose file cannot be checked still shows its text, and
          // the close says why.
          if (!tabs.has(next)) throw error
          activateTab(next)
          advanceRevision()
          window.webContents.send(
            HISTORY_CHANNELS.notice,
            error instanceof Error ? error.message : String(error),
          )
        },
      )
  }
  return forgetTabs(window, closing)
}

function forgetTabs(window: BrowserWindow, { versions }: ClosingTabs) {
  for (const id of versions.keys()) {
    tabs.delete(id)
    dirtyTabs.delete(id)
  }
  back = back.filter((id) => !versions.has(id))
  forward = forward.filter((id) => !versions.has(id))
  if (versions.has(activeTab)) {
    activeTab = randomUUID()
    activeTabOpen = false
    clearDocument(window, false)
  }
  refreshDirtyIndicator(window)
  return getDocument()
}
export async function closeDocumentTabs(
  window: BrowserWindow,
  ids: unknown,
  preferredTab?: unknown,
) {
  storeTab()
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.some((id) => typeof id !== 'string' || !tabs.has(id)) ||
    (preferredTab !== undefined &&
      (typeof preferredTab !== 'string' || !tabs.has(preferredTab)))
  )
    throw new Error('A tab is no longer open.')
  const closing = new Set<string>(ids as string[])
  if (typeof preferredTab === 'string' && closing.has(preferredTab))
    throw new Error('The preferred tab must remain open.')
  // Confirm in visible order; cancelling any prompt closes nothing.
  const confirmed = await confirmClosingTabs(
    window,
    [...tabs.keys()].filter((id) => closing.has(id)),
  )
  if (!confirmed) return null
  return removeTabs(
    window,
    confirmed,
    typeof preferredTab === 'string' ? preferredTab : undefined,
  )
}
export async function closeDocumentTab(window: BrowserWindow, id: unknown) {
  return closeDocumentTabs(window, [id])
}

export function moveDocumentTab(id: unknown, beforeId: unknown) {
  storeTab()
  if (
    typeof id !== 'string' ||
    !tabs.has(id) ||
    (beforeId !== null && (typeof beforeId !== 'string' || !tabs.has(beforeId)))
  )
    throw new Error('This tab is no longer open.')
  if (id === beforeId) return getDocument()
  const draft = tabs.get(id)!
  const entries = [...tabs].filter(([key]) => key !== id)
  const index =
    beforeId === null
      ? entries.length
      : entries.findIndex(([key]) => key === beforeId)
  entries.splice(index, 0, [id, draft])
  tabs.clear()
  for (const [key, value] of entries) tabs.set(key, value)
  return getDocument()
}
export async function closeDeletedDocuments(
  window: BrowserWindow,
  parent: string,
  confirmed: ClosingTabs,
) {
  try {
    const versions = new Map(confirmed.versions)
    for (const draft of getOpenDocuments())
      if (!containsPath(parent, draft.file)) versions.delete(draft.tabId)
    // Trash already succeeded. Keep later edits without aborting the workspace refresh.
    return await removeTabs(window, {
      versions,
      keepChanged: (message) =>
        window.webContents.send(HISTORY_CHANNELS.notice, message),
    })
  } finally {
    // Deleted notes' kept undo history goes too, once their closing tabs
    // have sent the steps their last saves left.
    void removeUndoHistory(parent).catch((error: unknown) =>
      console.error('Could not remove undo history:', error),
    )
  }
}

function rememberLocation() {
  if (!tabsEnabled) return
  back.push(activeTab)
  if (back.length > 100) back.shift()
  forward = []
}

export async function navigateDocument(
  window: BrowserWindow,
  direction: unknown,
): Promise<DocumentState | null> {
  if (direction !== 'back' && direction !== 'forward')
    throw new Error('Choose Back or Forward to navigate.')
  const from = direction === 'back' ? back : forward
  const to = direction === 'back' ? forward : back
  if (!from.length) return null
  const destination = from.at(-1)!
  const previous = activeTab
  const result = await selectDocumentTab(window, destination, false)
  from.pop()
  to.push(previous)
  return result
}

export async function importDocument(
  window: BrowserWindow,
  content: string,
  name: string,
) {
  validateMarkdown(content)
  if (!isEmptyTab()) rememberLocation()
  if (!(await startTab(window, true))) return null
  clearDocument(window, false)
  untitledName = name
  updateDocument(content)
  refreshDirtyIndicator(window)
  return getDocument()
}

export function getDocumentPath(): string | null {
  return path ?? pendingPath
}
export function getDocumentPathForTab(id: string): string | null {
  return id === activeTab ? path : (tabs.get(id)?.path ?? null)
}
/** A named tab's file and the text last saved to it, which its undo history ends at. */
export function getSavedDocument(id: unknown) {
  if (typeof id !== 'string') return null
  const draft = id === activeTab ? snapshot() : tabs.get(id)
  return draft?.path && !draft.pendingPath
    ? { path: draft.path, saved: draft.saved }
    : null
}

export function getDocument(): DocumentState {
  const currentPath = getDocumentPath()
  const store = getDocumentSource(),
    current = store.snapshot(),
    baseline = saved
  const state: DocumentState = {
    tabId: activeTab,
    tabs: getDocumentTabs(),
    tabsEnabled,
    id: currentPath
      ? createHash('sha256').update(currentPath).digest('hex')
      : draftId,
    get markdown() {
      return textOf(current)
    },
    get savedMarkdown() {
      return textOf(baseline)
    },
    name: currentPath ? basename(currentPath) : untitledName,
    dirty: dirty(store, baseline) || !!pendingPath,
    ephemeral: !!pendingPath,
    revision,
    contentVersion: current.version,
    canAutosave: path !== null,
  }
  const opening = offeredNotePlace(store)
  if (opening) state.openingPlace = opening
  documentSources.set(state, {
    store,
    current,
    saved: baseline,
    live: () => {
      const latest =
        activeTab === state.tabId ? snapshot() : tabs.get(state.tabId)
      return (
        latest?.source === store &&
        (latest.path ?? latest.pendingPath) === currentPath &&
        latest.source.snapshot().document.revision === current.document.revision
      )
    },
    owns: () => {
      const latest =
        activeTab === state.tabId ? snapshot() : tabs.get(state.tabId)
      return (
        latest?.source === store &&
        (latest.path ?? latest.pendingPath) === currentPath &&
        store.ownsCurrentSnapshot(current) &&
        latest.saved === baseline
      )
    },
  })
  return state
}

export function getDocumentForTab(id: string): DocumentState | null {
  if (id === activeTab) return getDocument()
  const draft = tabs.get(id)
  if (!draft) return null
  const current = draft.source.snapshot()
  const file = draft.path ?? draft.pendingPath
  const baseline = draft.saved
  const state: DocumentState = {
    tabId: id,
    tabs: getDocumentTabs(),
    tabsEnabled,
    id: file ? createHash('sha256').update(file).digest('hex') : draft.draftId,
    get markdown() {
      return textOf(current)
    },
    get savedMarkdown() {
      return textOf(baseline)
    },
    name: file ? basename(file) : draft.untitledName,
    dirty: dirty(draft.source, baseline) || !!draft.pendingPath,
    ephemeral: !!draft.pendingPath,
    revision: current.document.revision,
    contentVersion: current.version,
    canAutosave: draft.path !== null,
  }
  documentSources.set(state, {
    store: draft.source,
    current,
    saved: baseline,
    live: () => {
      const latest = activeTab === id ? snapshot() : tabs.get(id)
      return (
        latest?.source === draft.source &&
        (latest.path ?? latest.pendingPath) === file &&
        latest.source.snapshot().document.revision === current.document.revision
      )
    },
    owns: () => {
      const latest = activeTab === id ? snapshot() : tabs.get(id)
      return (
        latest?.source === draft.source &&
        (latest.path ?? latest.pendingPath) === file &&
        draft.source.ownsCurrentSnapshot(current) &&
        latest.saved === baseline
      )
    },
  })
  return state
}

export function discardChanges(): void {
  storeTab()
  if (!activeTabOpen) return
  for (const [id, draft] of tabs) {
    const version =
      draft.source.snapshot().version + Number(dirty(draft.source, draft.saved))
    draft.source = SourceStore.fromSnapshot(
      draft.saved,
      { tabId: id, revision },
      version,
    )
    draft.saved = draft.source.snapshot()
    draft.pendingPath = null
  }
  dirtyTabs.clear()
  activateTab(activeTab)
  advanceRevision()
}

export function updateDocument(value: unknown): void {
  validateMarkdown(value)
  const current = source.snapshot()
  if (textOf(current) !== value)
    source = makeSource(value, activeTab, current.version + 1)
}

function isOpenInOtherTab(destination: string) {
  return getOpenDocuments().some(
    (draft) => draft.tabId !== activeTab && draft.file === destination,
  )
}

function missingFile(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error
  return null
}

async function protectPrevious(
  destination: string,
  previous: SourceSnapshot | null,
) {
  if (previous === null) return
  try {
    await recordVersions(destination, [previous], 'previous')
  } catch (error) {
    throw historyProtectionError(error)
  }
}

async function recordSaveHistory(
  window: BrowserWindow,
  destination: string,
  content: SourceSnapshot,
  automatic = false,
) {
  try {
    await recordVersions(destination, [content], automatic)
    return true
  } catch (error) {
    console.error('local history failed:', error)
    window.webContents.send(
      HISTORY_CHANNELS.notice,
      'File saved, but Hibi could not add it to version history.',
    )
    return false
  }
}

/** Says what a step of a save waits for once a program has refused it for 1.5 s. */
async function sayingWhenHeld<T>(
  window: BrowserWindow,
  path: string,
  step: (refused: () => void) => Promise<T>,
) {
  const name = basename(path)
  let since = 0,
    said = false
  try {
    return await step(() => {
      since ||= Date.now()
      // The first of these comes one retry delay after the first refusal.
      if (said || Date.now() - since < 1400) return
      said = true
      window.webContents.send(
        HISTORY_CHANNELS.notice,
        `Another program is using ${name}. Hibi keeps trying to save it.`,
        'held',
      )
    })
  } finally {
    if (said && !window.isDestroyed())
      window.webContents.send(HISTORY_CHANNELS.notice, '', 'held')
  }
}
/** A program holding a note shut refuses reads as well as the rename. */
const patiently = <T>(
  window: BrowserWindow,
  path: string,
  read: () => Promise<T>,
) =>
  sayingWhenHeld(window, path, (refused) =>
    retryRename(read, refused, undefined, PATIENT_RENAME),
  )
const heldNote = (error: unknown): never => {
  if (!fileHeldOpen(error)) throw error
  throw new Error(
    'Could not save because another program is using this file, or Windows does not allow changes to it. Your text is still here and the file is unchanged. Close the other program and save again.',
  )
}

async function assertWritableNote(file: string) {
  const root = (await import('./workspace')).workspaceRoot()
  if (root)
    await (await import('./workspace-obsidian')).assertObsidianContentPath(
      root,
      file,
    )
}

export async function saveDocument(
  window: BrowserWindow,
  saveAs = false,
  defaultPath?: string,
  automatic = false,
): Promise<DocumentState | null> {
  // Images are viewed, never written.
  if (path && isImageDocument(path)) {
    if (saveAs && !automatic)
      throw new Error(
        'Images open read-only in Hibi. Copy the file in your file manager to save it under another name.',
      )
    return null
  }
  let destination = path ?? pendingPath
  const exclusive = !!pendingPath && !saveAs
  const saving = source.snapshot(),
    content = saving
  if (!destination || saveAs) {
    if (automatic) return null
    const { workspaceRoot } = await import('./workspace')
    const { obsidianNewNotePath } = await import('./workspace-obsidian')
    const root = workspaceRoot()
    const suggested =
      !destination && root
        ? await obsidianNewNotePath(root, newNoteOrigin, untitledName)
        : null
    const result = await runFileDialog(() =>
      dialog.showSaveDialog(window, {
        defaultPath: destination ?? suggested ?? defaultPath ?? untitledName,
        filters: [
          {
            name: 'Documents',
            extensions: [
              ...new Set([
                extname(destination ?? untitledName).slice(1) || 'md',
                ...documentExtensions(),
              ]),
            ],
          },
        ],
      }),
    )
    if (result.canceled || !result.filePath) return null
    destination = result.filePath
    if (root && destination === suggested)
      await obsidianNewNotePath(root, newNoteOrigin, untitledName, true)
  }
  const chosen = destination
  destination = await realpath(chosen).catch(
    async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      const folder = await realpath(dirname(chosen)).catch(missingFile)
      if (!folder)
        throw new Error(
          `The folder for ${basename(chosen)} was moved or deleted outside Hibi. Use Save as to keep this text.`,
        )
      return join(folder, basename(chosen))
    },
  )
  if (isOpenInOtherTab(destination))
    throw new Error(
      'This file is open in another tab. Choose a different name.',
    )
  // Preserve the observation across history I/O as well as the note write.
  let observed = await stat(destination).catch(missingFile)
  let previous: SourceSnapshot | null = null
  // Another app can create a draft's planned file before its first save.
  const appeared = exclusive && !!(await lstat(destination).catch(missingFile))
  if (destination === path || appeared) {
    let unchanged =
      !appeared &&
      (await patiently(window, destination, () =>
        matchesMarkdown(destination, saved),
      )
        .catch(missingFile)
        .catch(heldNote))
    previous = unchanged
      ? saved
      : ((
          await patiently(window, destination, () => readSource(destination))
            .catch(missingFile)
            .catch(heldNote)
        )?.snapshot() ?? null)
    while (!unchanged) {
      if (automatic) return null
      const choice = await runFileDialog(() =>
        dialog.showMessageBox(window, {
          type: 'warning',
          // Tab switches ask before the tab shows, so the prompt names its file.
          message: `${basename(destination)} changed outside Hibi.`,
          detail: 'Replace the file with your current document?',
          buttons: ['Replace', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
        }),
      )
      if (choice.response !== 0) return null
      // Another app can write again while the prompt is open; ask about that text too.
      const shown = previous
      observed = await stat(destination).catch(missingFile)
      previous =
        (
          await patiently(window, destination, () => readSource(destination))
            .catch(missingFile)
            .catch(heldNote)
        )?.snapshot() ?? null
      unchanged =
        shown === null
          ? previous === null
          : previous !== null && (await sameSource(shown, previous))
    }
  } else {
    // Save as can replace an existing destination too.
    previous =
      (
        await patiently(window, destination, () => readSource(destination))
          .catch(missingFile)
          .catch(heldNote)
      )?.snapshot() ?? null
  }
  let protectedHistory = true
  try {
    await protectPrevious(destination, previous)
  } catch (error) {
    if (automatic) throw error
    const choice = await runFileDialog(() =>
      dialog.showMessageBox(window, {
        type: 'warning',
        message: `Could not keep the previous version of ${basename(destination)}.`,
        detail: `${(error as Error).message}\n\nSaving without it replaces the file with your current text. Its previous contents may not be recoverable.`,
        buttons: ['Save without keeping the previous version', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      }),
    )
    if (choice.response !== 0) return null
    protectedHistory = false
  }
  await assertWritableNote(destination)
  await sayingWhenHeld(window, destination, (refused) =>
    writeMarkdown(
      destination,
      content,
      exclusive && !appeared,
      undefined,
      PATIENT_RENAME,
      refused,
      observed,
    ),
  ).catch(heldNote)
  // A new path, or a file another app changed, keeps no copy of the text last saved.
  const replacedSaved = previous === saved
  path = destination
  pendingPath = null
  saved = saving
  // Edits made during the write were compared with the old baseline.
  updateDocumentEdited(window)
  const recorded =
    protectedHistory && (await recordSaveHistory(window, destination, content))
  let versionsKept: DocumentState['versionsKept'] = 'none'
  if (recorded) versionsKept = replacedSaved ? 'both' : 'written'
  return Object.assign(getDocument(), { versionsKept })
}

export async function autosaveDocument(
  window: BrowserWindow,
  target: unknown,
  expectedRevision: unknown,
  expectedContentVersion?: number,
  canContinue: () => boolean = () => true,
  automatic = true,
): Promise<AutosaveResult> {
  if (
    typeof target !== 'string' ||
    !target ||
    target.length > 128 ||
    !Number.isSafeInteger(expectedRevision)
  )
    return { status: 'skipped', document: null }
  const id = target
  const draft = id === activeTab ? snapshot() : tabs.get(id)
  if (
    !draft ||
    expectedRevision !== draft.source.snapshot().document.revision ||
    (expectedContentVersion !== undefined &&
      expectedContentVersion !== draft.source.snapshot().version) ||
    !draft.path ||
    !dirty(draft.source, draft.saved) ||
    !canContinue()
  )
    return { status: 'skipped', document: null }
  if (recovered.get(draft.source) === draft.source.snapshot().version)
    return {
      status: 'skipped',
      document: null,
      message: 'Autosave · waiting for an edit',
    }
  const destination = draft.path
  const saving = draft.source.snapshot()
  const content = saving
  // A kept tab's draft is the tab itself, whose saved text changes below.
  const replaced = draft.saved
  const observed = await stat(destination).catch(missingFile)
  const unchanged = await matchesMarkdown(destination, draft.saved).catch(
    missingFile,
  )
  if (!unchanged) return { status: 'conflict', document: null }
  // The source and tab may change while disk I/O is pending.
  const current = id === activeTab ? snapshot() : tabs.get(id)
  if (
    !current ||
    current.source !== draft.source ||
    current.saved !== draft.saved ||
    current.path !== destination ||
    (expectedContentVersion !== undefined &&
      (current.source.snapshot().version !== expectedContentVersion ||
        current.source.snapshot().document.revision !== expectedRevision)) ||
    !canContinue()
  )
    return { status: 'skipped', document: null }
  await assertWritableNote(destination)
  // A rename replaces a file whatever its mode: only Windows would refuse it.
  const refused = await access(destination, constants.W_OK).then(
    () => false,
    (error: NodeJS.ErrnoException) =>
      ['EACCES', 'EPERM', 'EROFS'].includes(error.code ?? ''),
  )
  if (automatic && refused) throw markedReadOnly(destination)
  try {
    await protectPrevious(destination, replaced)
    await writeMarkdown(
      destination,
      content,
      false,
      canContinue,
      BRIEF_RENAME,
      undefined,
      observed,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ECHANGED')
      return { status: 'conflict', document: null }
    throw error
  }
  if (id === activeTab) saved = saving
  else {
    const retained = tabs.get(id)
    if (retained?.source === draft.source) retained.saved = saving
  }
  updateDocumentEdited(window, id)
  const recorded = await recordSaveHistory(
    window,
    destination,
    content,
    automatic,
  )
  const state = getDocumentForTab(id)
  return {
    status: 'saved',
    document:
      state &&
      Object.assign(state, {
        versionsKept: recorded ? 'both' : 'none',
      } satisfies Pick<DocumentState, 'versionsKept'>),
  }
}

/** Saves one already-named tab without selecting it or opening a file dialog. */
export async function saveTargetDocument(
  window: BrowserWindow,
  target: unknown,
  expectedRevision: unknown,
  expectedContentVersion: unknown,
  canContinue: () => boolean,
): Promise<DocumentSaveResult> {
  if (
    typeof target !== 'string' ||
    !target ||
    target.length > 128 ||
    !Number.isSafeInteger(expectedRevision) ||
    !Number.isSafeInteger(expectedContentVersion) ||
    (expectedContentVersion as number) < 0
  )
    return { status: 'stale', document: null }
  const id = target
  const draft = id === activeTab ? snapshot() : tabs.get(id)
  if (
    !draft ||
    draft.source.snapshot().document.revision !== expectedRevision ||
    draft.source.snapshot().version !== expectedContentVersion ||
    !canContinue()
  )
    return { status: 'stale', document: null }
  if (!draft.path || draft.pendingPath)
    return { status: 'unsupported', document: null }
  if (!dirty(draft.source, draft.saved))
    return { status: 'clean', document: getDocumentForTab(id) }
  const result = await autosaveDocument(
    window,
    id,
    expectedRevision,
    expectedContentVersion as number,
    canContinue,
    false,
  )
  if (result.status === 'skipped') return { status: 'stale', document: null }
  return { status: result.status, document: result.document }
}

export async function restoreDocument(
  window: BrowserWindow,
  content: AsyncIterable<string>,
): Promise<DocumentState> {
  const previous = source.snapshot()
  const restored = await SourceStore.load(
    content,
    previous.document,
    previous.version + 1,
  )
  if (!source.ownsCurrentSnapshot(previous))
    throw new Error('The document changed while restoring. Try again.')
  source = restored
  advanceRevision()
  refreshDirtyIndicator(window)
  return getDocument()
}

/**
 * Opens text a crash left unsaved, never touching the note's file. Over the
 * text it began from, the note opens with it as unsaved edits. Otherwise it
 * opens as a separate new note, so autosave can't replace what's there now.
 */
export async function openRecovered(
  window: BrowserWindow,
  copy: Readonly<{
    path: string | null
    named: boolean
    name: string
    savedHash: string
  }>,
  text: () => AsyncIterable<string>,
): Promise<DocumentState | null> {
  const restore = async () => {
    const document = await restoreDocument(window, text())
    recovered.set(source, source.snapshot().version)
    return document
  }
  if (copy.named && copy.path) {
    const opened = await loadDocument(window, copy.path).catch(() => null)
    if (
      opened &&
      !dirty(source, saved) &&
      (await sourceHash(saved)).hash === copy.savedHash
    )
      return restore()
  }
  if (!isEmptyTab()) rememberLocation()
  if (!(await startTab(window, true))) return null
  clearDocument(window, false)
  const extension = extname(copy.name)
  untitledName = copy.named
    ? `${basename(copy.name, extension)} (recovered)${extension}`
    : basename(copy.name)
  return restore()
}

export async function confirmDiscard(window: BrowserWindow) {
  const offered = getDocumentSource().snapshot()
  if (
    !pendingPath &&
    (!dirty(source, saved) || (await sameSource(offered, saved)))
  )
    return offered
  const result = await runFileDialog(() =>
    dialog.showMessageBox(window, {
      type: 'warning',
      message: `Save changes to ${getDocument().name}?`,
      detail:
        'These changes have not been saved yet. If you do not save them, they will be lost.',
      buttons: ['Save', 'Don’t save', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    }),
  )
  if (result.response === 2) return null
  if (result.response === 1) return offered
  if (!(await saveRetained(window))) return null
  const current = source.snapshot()
  return (await sameSource(current, saved)) ? current : null
}

async function saveRetained(window: BrowserWindow) {
  const document = await saveDocument(window)
  // Retained editors take the saved baseline and file now, even if a later prompt cancels.
  if (document && !window.isDestroyed())
    window.webContents.send(DOCUMENT_CHANNELS.saved, {
      tabId: document.tabId,
      revision: document.revision,
      contentVersion: saved.version,
      id: document.id,
      name: document.name,
      ephemeral: document.ephemeral,
      canAutosave: document.canAutosave,
      versionsKept: document.versionsKept,
    } satisfies DocumentSaved)
  return document
}

export async function newDocument(
  window: BrowserWindow,
): Promise<DocumentState | null> {
  const origin = getDocumentPath()
  rememberLocation()
  if (!(await startTab(window))) return null
  clearDocument(window, false)
  newNoteOrigin = origin
  return getDocument()
}

export function clearDocument(
  window: BrowserWindow,
  remember = true,
): DocumentState {
  if (remember) rememberLocation()
  source = makeSource('')
  saved = source.snapshot()
  draftId = randomUUID()
  path = null
  pendingPath = null
  untitledName = 'untitled.md'
  newNoteOrigin = null
  advanceRevision()
  refreshDirtyIndicator(window)
  return getDocument()
}

export async function newPendingDocument(
  window: BrowserWindow,
  destination: string,
): Promise<DocumentState | null> {
  if (!(await newDocument(window))) return null
  pendingPath = destination
  refreshDirtyIndicator(window)
  return getDocument()
}

export function relocateDocument(from: string, to: string): void {
  const relocate = (current: string | null) => {
    if (!current) return null
    const child = relative(from, current)
    return child === ''
      ? to
      : !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`)
        ? join(to, child)
        : current
  }
  storeTab()
  // Notes keep their undo history under their new paths.
  void relocateUndoHistory(from, to).catch((error: unknown) =>
    console.error('Could not move undo history:', error),
  )
  if (!activeTabOpen) return
  for (const draft of tabs.values()) {
    draft.path = relocate(draft.path)
    draft.pendingPath = relocate(draft.pendingPath)
  }
  activateTab(activeTab)
}

export async function renameDocument(
  value: unknown,
  window?: BrowserWindow,
): Promise<DocumentState> {
  if (typeof value !== 'string') throw new Error('Enter a file name.')
  let name = value.trim()
  if (
    !name ||
    name === '.' ||
    name === '..' ||
    /[\\/<>:"|?*]|\p{Cc}/u.test(name) ||
    /[. ]$/.test(name)
  )
    throw new Error(
      'Enter a file name without slashes, control characters, or these symbols: < > : " | ? *. Do not end it with a period or space.',
    )
  if (!extname(name))
    name += extname(path ?? pendingPath ?? untitledName) || '.md'
  if (
    !isDocumentName(name) ||
    Buffer.byteLength(name) > 255 ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  )
    throw new Error(
      'Choose a supported file extension and a name under 256 bytes. Reserved names such as CON and NUL are not allowed.',
    )
  if (!path) {
    if (pendingPath) {
      const destination = join(dirname(pendingPath), name)
      if (isOpenInOtherTab(destination))
        throw new Error(
          'A file with that name is open. Choose a different name.',
        )
      const exists = await lstat(destination).catch(missingFile)
      if (exists)
        throw new Error(
          'A file with that name exists. Choose a different name.',
        )
      pendingPath = destination
    }
    untitledName = name
    return getDocument()
  }
  const destination = join(dirname(path), name)
  if (destination === path) return getDocument()
  if (isOpenInOtherTab(destination))
    throw new Error('A file with that name is open. Choose a different name.')
  const sourcePath = path
  const existing = await lstat(destination).catch(missingFile)
  const caseOnly =
    !!existing &&
    !existing.isSymbolicLink() &&
    (await realpath(destination)) === sourcePath
  if (existing && !caseOnly)
    throw new Error('A file with that name exists. Choose a different name.')
  const root = (await import('./workspace')).workspaceRoot()
  const updates =
    root && isPathInside(root, sourcePath) && isPathInside(root, destination)
      ? await (
          await import('./workspace-obsidian-links')
        ).prepareObsidianLinkUpdates(
          root,
          relative(root, sourcePath).split(sep).join('/'),
          relative(root, destination).split(sep).join('/'),
          getOpenDocuments,
          window,
        )
      : null
  const move = async () => {
    if (caseOnly) {
      await (await import('./workspace-case-rename')).renameCaseOnly(
        sourcePath,
        destination,
      )
      return
    }
    // Linking creates the new name atomically without replacing another file.
    try {
      await link(sourcePath, destination)
    } catch (error) {
      if (
        !['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error
      await copyFile(sourcePath, destination, constants.COPYFILE_EXCL)
    }
    try {
      await unlink(sourcePath)
    } catch (cause) {
      throw new Error(
        `Created ${name}, but could not remove the original file. Check both files before trying again.`,
        { cause },
      )
    }
  }
  const changed = updates
    ? await updates.run(move, async () => {
        if (caseOnly)
          await (await import('./workspace-case-rename')).renameCaseOnly(
            destination,
            sourcePath,
          )
        else if (
          !(
            await (
              await import('./workspace-entry-transfer')
            ).moveEntry(destination, sourcePath, false, () => true)
          ).sourceRemoved
        )
          throw new Error('Could not restore the original file.')
      })
    : await move().then(() => [])
  relocateDocument(sourcePath, destination)
  if (changed.length && root) {
    if (
      window &&
      changed.includes(relative(root, destination).split(sep).join('/'))
    )
      await selectDocumentTab(window, activeTab, false, true)
    await (await import('./workspace')).notifyWorkspaceContent(changed)
  }
  return getDocument()
}

export async function openDocument(
  window: BrowserWindow,
): Promise<DocumentState | null> {
  const current = source.snapshot()
  const result = await runFileDialog(() =>
    dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: [
        {
          name: 'Documents and images',
          extensions: [...documentExtensions(), ...imageExtensions],
        },
      ],
    }),
  )
  const selected = result.filePaths[0]
  if (result.canceled || !selected) return null
  return loadDocument(window, selected, current)
}

export async function loadDocument(
  window: BrowserWindow,
  chosen: string,
  current = source.snapshot(),
  remember = true,
): Promise<DocumentState | null> {
  // A tab can outlive its file, so a missing path may still name an open tab.
  const resolved = await realpath(chosen).catch(missingFile)
  chosen = resolved ?? chosen
  const existing = getOpenDocuments().find((draft) => draft.file === chosen)
  if (existing) {
    // Reopening asks before replacing edits whose file another app changed,
    // or a draft whose planned file another app created.
    if (
      (resolved && existing.pendingPath) ||
      (await changedOutside(existing.tabId, false))
    ) {
      if (!(await confirmTabDiscard(window, existing.tabId, confirmDiscard)))
        return null
      return selectDocumentTab(window, existing.tabId, remember, 'discard')
    }
    return selectDocumentTab(window, existing.tabId, remember, true)
  }
  if (!resolved) throw new Error(`Could not find ${basename(chosen)}.`)
  const content = await readSource(chosen)
  if (!source.ownsCurrentSnapshot(current))
    throw new Error(
      'The document changed while opening another file. Try again.',
    )
  // Opening and every save of a tab run under the file-operation lock, and a
  // tab with this file returned above, so no save of it is running. A copy that
  // cannot be removed now is tried again the next time the note opens.
  await removeUnfinishedCopies(chosen).catch(() => {})
  // Read before the tab changes, so nothing waits between the change and its state.
  const openingPlace = await notePlace(chosen, content.snapshot().utf16Length)
  if (remember && chosen !== path && !isEmptyTab()) rememberLocation()
  if (!(await startTab(window, true))) return null
  path = chosen
  pendingPath = null
  releaseMaintenance()
  source = content
  source.reidentify({ tabId: activeTab, revision })
  saved = source.snapshot()
  advanceRevision()
  refreshDirtyIndicator(window)
  offerNotePlace(source, openingPlace)
  return getDocument()
}
