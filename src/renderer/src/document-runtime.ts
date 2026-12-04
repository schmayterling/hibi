import type {
  DocumentFocus,
  DocumentSaveReply,
  DocumentState,
} from '../../shared/desktop.ts'
import { sourceChange } from '../../shared/document-journal.ts'
import { DocumentSession } from '../../shared/document-session.ts'
import type { DocumentMetadata } from '../../shared/document-transfer.ts'
import type {
  DocumentId,
  DocumentTarget,
  ViewId,
  ViewTarget,
} from '../../shared/foundation-contracts.ts'
import { type SourceSnapshot, SourceStore } from '../../shared/source-buffer.ts'
import type {
  RawEdit,
  SourceOperation,
} from '../../shared/source-operations.ts'
import {
  documentSnapshot,
  loadedDocument,
  releaseDocuments,
  sourceDocument,
} from './document-transfer.ts'
import { editorPreferences } from './editor-preferences.ts'

type RuntimeOptions = {
  /** Combined retained history across open tabs; payload bytes are estimated. */
  historyBytes?: number
  historyGroups?: number
  admit?: (operation: SourceOperation) => void
  enqueue: (operation: SourceOperation) => void
  onError: (error: unknown) => void
  /** A named tab opened as saved: undo steps kept for its file may follow. */
  opened?: (tabId: string, session: DocumentSession) => void
  /** A tab's save was acknowledged: its undo steps up to it can be kept. */
  saved?: (tabId: string) => void
}
type Listener = (
  document: DocumentState,
  changes: readonly RawEdit[] | null,
) => void
export type DocumentSaveToken = Readonly<{
  target: DocumentTarget
  sequence: number
  epoch: number
}>
export const sameTabs = (a: DocumentState['tabs'], b: DocumentState['tabs']) =>
  a.length === b.length &&
  a.every(
    (tab, index) =>
      tab.id === b[index]?.id &&
      tab.name === b[index].name &&
      tab.dirty === b[index].dirty,
  )

/** Per-tab source/history ownership. React and legacy addons receive immutable read facades. */
export class DocumentRuntime {
  readonly #sessions = new Map<string, DocumentSession>()
  readonly #documentTargets = new Map<string, DocumentTarget>()
  readonly #targetSessions = new Map<DocumentId, DocumentSession>()
  readonly #primaryViewIds = new Map<string, ViewId>()
  readonly #saves = new Map<
    string,
    {
      next: number
      acknowledged: number
      epoch: number
      pending: Map<number, Map<number, SourceSnapshot>>
    }
  >()
  readonly #views = new Map<ViewId, ViewTarget>()
  #generation = 0
  #activeView: ViewId | null = null
  readonly #listeners = new Set<Listener>()
  readonly #documentListeners = new Set<Listener>()
  readonly #catalogListeners = new Set<() => void>()
  readonly #viewListeners = new Set<() => void>()
  readonly #options: RuntimeOptions
  readonly #history = new Map<
    DocumentSession,
    { bytes: number; groups: number }
  >()
  readonly #historySubscriptions = new Map<DocumentSession, () => void>()
  readonly #historyLimits: { bytes: number; groups: number }
  #historySize = { bytes: 0, groups: 0 }
  #active: DocumentSession | null = null
  #activeId: string | null = null
  readonly #metadata = new Map<
    string,
    Omit<DocumentState, 'markdown' | 'savedMarkdown'>
  >()
  readonly #cached = new Map<string, DocumentState>()
  readonly #openingLengths = new Map<
    string,
    { revision: number; units: number }
  >()
  readonly #cachedState = new Map<
    string,
    ReturnType<DocumentSession['state']>
  >()
  readonly #savedText = new Map<
    string,
    { snapshot: SourceSnapshot; value?: string }
  >()
  readonly #changes = new Map<string, readonly RawEdit[] | null>()
  readonly #detach = new Map<string, (() => void)[]>()
  #updating = false

  constructor(options: RuntimeOptions) {
    this.#historyLimits = {
      bytes: options.historyBytes ?? 32 * 1024 * 1024,
      groups: options.historyGroups ?? 512,
    }
    if (
      !Object.values(this.#historyLimits).every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      )
    )
      throw new Error('Invalid combined document history limits.')
    this.#options = options
  }
  session = (id: string | null = this.#activeId) =>
    id ? (this.#sessions.get(id) ?? null) : null
  captureDocument = (id: string | null = this.#activeId) =>
    id && this.#sessions.has(id)
      ? (this.#documentTargets.get(id) ?? null)
      : null
  primaryViewId = (tabId: string) => this.#primaryViewIds.get(tabId) ?? null
  beginSave(id: string | null = this.#activeId): DocumentSaveToken | null {
    const target = this.captureDocument(id),
      progress = id ? this.#saves.get(id) : null
    if (!target || !progress) return null
    const sequence = ++progress.next
    this.session(id)!.sealHistory()
    const snapshot = this.session(id)!.snapshot()
    progress.pending.set(sequence, new Map([[snapshot.version, snapshot]]))
    return Object.freeze({ target, sequence, epoch: progress.epoch })
  }
  endSave(token: DocumentSaveToken | null) {
    if (!token) return
    const session = this.resolveDocument(token.target)
    const progress =
      session && this.#saves.get(session.snapshot().document.tabId)
    if (progress?.epoch === token.epoch) progress.pending.delete(token.sequence)
  }
  resolveDocument = (target: DocumentTarget) => {
    const session = this.#targetSessions.get(target.documentId)
    if (!session) return null
    const id = session.state().document.tabId
    return this.#sessions.get(id) === session &&
      this.#documentTargets.get(id)?.documentGeneration ===
        target.documentGeneration
      ? session
      : null
  }
  registerView(
    tabId: string,
    viewId: ViewId,
    beforeNotify?: (view: ViewTarget) => void,
  ) {
    const document = this.captureDocument(tabId)
    if (!document || this.#views.has(viewId))
      throw new Error('This editor view is unavailable.')
    const target = Object.freeze({
      ...document,
      viewId,
      viewGeneration: ++this.#generation,
    })
    this.#views.set(viewId, target)
    this.#activeView ??= viewId
    beforeNotify?.(target)
    this.#notifyViews()
    return () => {
      if (this.#views.get(viewId) !== target) return
      this.#views.delete(viewId)
      if (this.#activeView === viewId) this.#activeView = null
      this.#notifyViews()
    }
  }
  focusView(viewId: ViewId) {
    if (this.#views.has(viewId) && this.#activeView !== viewId) {
      this.#activeView = viewId
      this.#notifyViews()
    }
  }
  captureView = (viewId: ViewId) => {
    const target = this.#views.get(viewId)
    return target && this.resolveDocument(target) ? target : null
  }
  captureActiveView = () =>
    this.#activeView ? this.captureView(this.#activeView) : null
  listViews = () =>
    Object.freeze(
      [...this.#views.keys()].flatMap(
        (viewId) => this.captureView(viewId) ?? [],
      ),
    )
  subscribeViews = (listener: () => void) => {
    this.#viewListeners.add(listener)
    return () => {
      this.#viewListeners.delete(listener)
    }
  }
  #notifyViews() {
    for (const listener of [...this.#viewListeners]) {
      try {
        listener()
      } catch (error) {
        this.#options.onError(error)
      }
    }
  }
  isLiveView = (target: ViewTarget) => {
    const registered = this.#views.get(target.viewId)
    return (
      !!registered &&
      registered.viewGeneration === target.viewGeneration &&
      registered.documentId === target.documentId &&
      registered.documentGeneration === target.documentGeneration &&
      this.resolveDocument(registered) !== null
    )
  }
  hasMountedView(target: DocumentTarget) {
    for (const view of this.#views.values())
      if (
        view.documentId === target.documentId &&
        view.documentGeneration === target.documentGeneration
      )
        return true
    return false
  }
  retainedHistory = () => ({
    ...this.#historySize,
    sessions: this.#history.size,
  })
  #forgetHistory(session: DocumentSession) {
    const previous = this.#history.get(session)
    if (!previous) return
    this.#historySize.bytes -= previous.bytes
    this.#historySize.groups -= previous.groups
    this.#history.delete(session)
  }
  #discardSession(id: string, session: DocumentSession) {
    const target = this.#documentTargets.get(id)
    let removedView = false
    if (target) {
      this.#targetSessions.delete(target.documentId)
      for (const [viewId, view] of this.#views)
        if (view.documentId === target.documentId) {
          this.#views.delete(viewId)
          removedView = true
          if (this.#activeView === viewId) this.#activeView = null
        }
    }
    if (removedView) this.#notifyViews()
    this.#documentTargets.delete(id)
    this.#primaryViewIds.delete(id)
    this.#saves.delete(id)
    this.#openingLengths.delete(id)
    for (const detach of this.#detach.get(id) ?? []) detach()
    this.#detach.delete(id)
    this.#metadata.delete(id)
    this.#cached.delete(id)
    this.#cachedState.delete(id)
    this.#savedText.delete(id)
    this.#changes.delete(id)
    this.#historySubscriptions.get(session)?.()
    this.#historySubscriptions.delete(session)
    this.#forgetHistory(session)
    session.dispose()
  }
  #retainHistory(current = this.#active) {
    if (!current) return
    this.#forgetHistory(current)
    const usage = current.historySize()
    if (usage.groups) {
      this.#history.set(current, usage)
      this.#historySize.bytes += usage.bytes
      this.#historySize.groups += usage.groups
    }
    while (
      this.#historySize.bytes > this.#historyLimits.bytes ||
      this.#historySize.groups > this.#historyLimits.groups
    ) {
      // Each session fits by itself; evict less recently used history first.
      const [oldest, before] = this.#history.entries().next().value!
      oldest.limitHistory(
        Math.max(
          0,
          before.bytes -
            Math.max(0, this.#historySize.bytes - this.#historyLimits.bytes),
        ),
        Math.max(
          0,
          before.groups -
            Math.max(0, this.#historySize.groups - this.#historyLimits.groups),
        ),
        (after) => {
          this.#historySize.bytes += after.bytes - before.bytes
          this.#historySize.groups += after.groups - before.groups
          if (after.groups) this.#history.set(oldest, after)
          else this.#history.delete(oldest)
        },
      )
    }
  }
  /** Restores a tab's kept undo steps into the session that asked for them. */
  restoreHistory(
    tabId: string,
    session: DocumentSession,
    ...restore: Parameters<DocumentSession['restoreHistory']>
  ) {
    if (
      this.#sessions.get(tabId) !== session ||
      !session.restoreHistory(...restore)
    )
      return false
    this.#retainHistory(session)
    return true
  }
  /** Forgets every open tab's undo steps. */
  clearHistory() {
    for (const session of this.#sessions.values()) {
      session.limitHistory(0, 0)
      this.#forgetHistory(session)
    }
  }
  sourceFor = (document: DocumentState) => documentSnapshot(document)
  openingLength = (document: DocumentState) => {
    const opening = this.#openingLengths.get(document.tabId)
    return opening?.revision === document.revision
      ? opening.units
      : (this.sourceFor(document)?.utf16Length ?? 0)
  }
  subscribe = (listener: Listener) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
  subscribeDocument = (listener: Listener) => {
    this.#documentListeners.add(listener)
    return () => {
      this.#documentListeners.delete(listener)
    }
  }
  subscribeCatalog = (listener: () => void) => {
    this.#catalogListeners.add(listener)
    return () => {
      this.#catalogListeners.delete(listener)
    }
  }
  documents = () =>
    [...this.#sessions.keys()].flatMap((id) => this.get(id) ?? [])
  get = (id: string | null = this.#activeId): DocumentState | null => {
    const session = this.session(id),
      metadata = id ? this.#metadata.get(id) : null
    if (!session || !metadata) return null
    const state = session.state()
    const cached = this.#cached.get(id!)
    if (cached && this.#cachedState.get(id!) === state) return cached
    const snapshot = session.snapshot(),
      saved = session.savedSnapshot()
    if (this.#savedText.get(id!)?.snapshot !== saved)
      this.#savedText.set(id!, { snapshot: saved })
    const document = sourceDocument(
      {
        ...metadata,
        revision: snapshot.document.revision,
        contentVersion: snapshot.version,
        dirty: state.dirty || metadata.ephemeral,
      },
      snapshot,
      saved,
      this.#savedText.get(id!)!,
    )
    this.#cached.set(id!, document)
    this.#cachedState.set(id!, state)
    return document
  }
  #publish = (id: string) => {
    if (this.#updating) return
    const previousActive = id === this.#activeId ? null : this.get()
    const metadata = this.#metadata.get(id)
    const session = this.session(id)
    if (
      this.#changes.get(id) &&
      metadata?.tabs.length === 0 &&
      session?.snapshot().utf16Length
    ) {
      const { tabId, name } = metadata
      this.#metadata.set(id, {
        ...metadata,
        tabs: [{ id: tabId, name, dirty: true }],
      })
      this.#cached.delete(id)
    }
    const activeMetadata = this.#activeId
      ? this.#metadata.get(this.#activeId)
      : null
    if (activeMetadata?.tabs.length) {
      const tabs = activeMetadata.tabs.map((tab) => {
        const retained = this.session(tab.id)
        const info = this.#metadata.get(tab.id)
        const dirty = retained
          ? retained.state().dirty || !!info?.ephemeral
          : tab.dirty
        const name = tab.id === id && info ? info.name : tab.name
        return dirty === tab.dirty && name === tab.name
          ? tab
          : { ...tab, name, dirty }
      })
      if (tabs.some((tab, index) => tab !== activeMetadata.tabs[index])) {
        for (const [tabId, info] of this.#metadata) {
          this.#metadata.set(tabId, { ...info, tabs })
          this.#cached.delete(tabId)
        }
      }
    }
    const document = this.get(id),
      changes = this.#changes.get(id) ?? null
    this.#changes.delete(id)
    if (!document) return
    for (const listener of [...this.#documentListeners])
      listener(document, changes)
    if (id === this.#activeId)
      for (const listener of [...this.#listeners]) listener(document, changes)
    else {
      const active = this.get()
      if (active && active !== previousActive)
        for (const listener of [...this.#listeners]) listener(active, null)
    }
  }
  ownsMetadata(metadata: DocumentFocus) {
    const source = this.session(metadata.tabId)?.snapshot()
    return (
      !!source &&
      this.#metadata.get(metadata.tabId)?.sourceId === metadata.sourceId &&
      source.version === metadata.contentVersion &&
      source.document.revision <= metadata.revision
    )
  }
  metadataDocument(metadata: DocumentMetadata): DocumentState {
    const session = this.session(metadata.tabId)
    if (!session || metadata.replaced !== false)
      throw new Error('The document source is not loaded. Try again.')
    const current = session.snapshot()
    if (!this.ownsMetadata(metadata))
      throw new Error(
        'This tab has local edits waiting to synchronize. Try again.',
      )
    let saved = session.savedSnapshot()
    if (!metadata.dirty) saved = current
    else
      for (const versions of this.#saves
        .get(metadata.tabId)
        ?.pending.values() ?? []) {
        const owned = versions.get(metadata.savedVersion)
        if (owned) {
          saved = owned
          break
        }
      }
    return sourceDocument(metadata, current, saved)
  }
  activate(document: DocumentState | DocumentMetadata, replaceLocal = false) {
    const metadataOnly = 'documentMetadata' in document
    if (
      !metadataOnly &&
      document === this.get(document.tabId) &&
      this.#activeId === document.tabId
    )
      return document
    this.#updating = true
    try {
      const prepared = metadataOnly ? undefined : loadedDocument(document)
      const {
        tabId,
        tabs,
        tabsEnabled,
        id,
        ephemeral,
        name,
        dirty,
        revision,
        contentVersion,
        canAutosave,
        sourceId,
      } = document
      const metadata = {
        sourceId,
        tabId,
        tabs,
        tabsEnabled,
        id,
        ephemeral,
        name,
        dirty,
        revision,
        contentVersion,
        canAutosave,
      }
      let session = this.#sessions.get(document.tabId)
      const local = session?.snapshot()
      if (
        (metadataOnly &&
          (document.replaced !== false || !this.ownsMetadata(document))) ||
        (session && prepared && document.replaced !== true)
      )
        throw new Error(
          'This tab has local edits waiting to synchronize. Try again.',
        )
      if (
        session &&
        local &&
        (document.replaced === true ||
          (!metadataOnly &&
            (local.version !== document.contentVersion ||
              (!prepared && local.materialize() !== document.markdown))))
      ) {
        const retained = session.state()
        if (
          !replaceLocal &&
          (retained.dirty ||
            retained.document.revision > document.revision ||
            (retained.document.revision === document.revision &&
              local.version >= document.contentVersion))
        )
          throw new Error(
            'This tab has local edits waiting to synchronize. Try again.',
          )
        this.#discardSession(document.tabId, session)
        session = undefined
      }
      if (!session) {
        if (metadataOnly)
          throw new Error('The document source is not loaded. Try again.')
        session = new DocumentSession(
          prepared
            ? prepared.store.ownsCurrentSnapshot(prepared.current)
              ? prepared.store
              : SourceStore.fromSnapshot(
                  prepared.current,
                  document,
                  document.contentVersion,
                )
            : document.markdown,
          document,
          document.contentVersion,
          {
            ...this.#options,
            historyBytes: Math.min(8 * 1024 * 1024, this.#historyLimits.bytes),
            historyGroups: Math.min(128, this.#historyLimits.groups),
          },
        )
        this.#sessions.set(document.tabId, session)
        const opening =
          'openingPlace' in document ? document.openingPlace : undefined
        if (opening && editorPreferences.reopenPlace.get())
          session.openingPlace = opening
        const target = Object.freeze({
          documentId: crypto.randomUUID() as DocumentId,
          documentGeneration: ++this.#generation,
        })
        this.#documentTargets.set(document.tabId, target)
        this.#targetSessions.set(target.documentId, session)
        this.#primaryViewIds.set(document.tabId, crypto.randomUUID() as ViewId)
        this.#saves.set(document.tabId, {
          next: 0,
          acknowledged: 0,
          epoch: 0,
          pending: new Map(),
        })
        const retained = session
        this.#historySubscriptions.set(
          session,
          session.subscribeOperations(() => this.#retainHistory(retained)),
        )
        const id = document.tabId
        this.#detach.set(id, [
          session.subscribeOperations((prepared) => {
            this.#changes.set(id, prepared.operation.changes)
            const pending = this.#saves.get(id)?.pending
            if (!pending?.size) return
            // A save waiting behind another file operation writes the version
            // there is when its turn comes, so it may take any of these.
            retained.sealHistory()
            for (const versions of pending.values())
              versions.set(prepared.after.version, prepared.after)
          }),
          session.subscribe(() => this.#publish(id)),
          session.subscribeStorage(() => {
            this.#cached.delete(id)
            this.#cachedState.delete(id)
            this.#savedText.delete(id)
          }),
        ])
        session.importSaved(
          prepared
            ? prepared.saved === prepared.current
              ? session.snapshot()
              : prepared.saved
            : document.savedMarkdown,
        )
        if (!session.state().dirty && document.canAutosave)
          this.#options.opened?.(document.tabId, session)
      } else {
        if (session.snapshot().document.revision !== document.revision)
          session.reidentify(document)
        const progress = this.#saves.get(document.tabId)
        if (progress && !metadataOnly) {
          progress.epoch++
          progress.pending.clear()
        }
      }
      if (
        this.#activeId !== document.tabId ||
        this.#openingLengths.get(document.tabId)?.revision !== document.revision
      )
        this.#openingLengths.set(document.tabId, {
          revision: document.revision,
          units: session.snapshot().utf16Length,
        })
      this.#active = session
      this.#activeId = document.tabId
      this.#metadata.set(document.tabId, metadata)
      this.#cached.delete(document.tabId)
      this.#cachedState.delete(document.tabId)
      this.#changes.delete(document.tabId)
      const open = new Set([
        document.tabId,
        ...document.tabs.map((tab) => tab.id),
      ])
      for (const [id, retained] of this.#sessions)
        if (!open.has(id)) {
          this.#discardSession(id, retained)
          this.#sessions.delete(id)
          releaseDocuments(id)
        }
      this.#retainHistory()
    } finally {
      this.#updating = false
    }
    for (const listener of [...this.#catalogListeners]) listener()
    const active = this.get()!
    for (const listener of [...this.#documentListeners]) listener(active, null)
    return active
  }
  focus(document: DocumentFocus) {
    const session = this.session(document.tabId)
    if (
      !session ||
      session.snapshot().version !== document.contentVersion ||
      session.snapshot().document.revision !== document.revision
    )
      return null
    const previous = this.#metadata.get(document.tabId)
    const unchanged =
      previous &&
      previous.id === document.id &&
      previous.name === document.name &&
      previous.ephemeral === document.ephemeral &&
      previous.canAutosave === document.canAutosave &&
      previous.tabsEnabled === document.tabsEnabled &&
      sameTabs(previous.tabs, document.tabs)
    this.#active = session
    this.#activeId = document.tabId
    if (!unchanged) {
      this.#metadata.set(document.tabId, {
        ...document,
        sourceId: document.sourceId ?? previous?.sourceId,
      })
      this.#cached.delete(document.tabId)
    }
    return this.get()!
  }
  acknowledgeSave(
    document: DocumentSaveReply | DocumentFocus,
    token?: DocumentSaveToken,
    expectedId?: string,
  ) {
    const current = this.get(document.tabId),
      session = this.session(document.tabId),
      progress = this.#saves.get(document.tabId)
    if (
      !current ||
      !session ||
      !progress ||
      !token ||
      this.resolveDocument(token.target) !== session ||
      token.epoch !== progress.epoch ||
      token.sequence <= progress.acknowledged ||
      current.revision !== document.revision
    )
      return null
    this.#updating = true
    try {
      if ('saveReceipt' in document) {
        const saved = progress.pending
          .get(token.sequence)
          ?.get(document.savedVersion)
        if (!saved || saved.document.tabId !== document.tabId)
          throw new Error(
            'The saved document version is not owned by this request.',
          )
        session.markSaved(saved, document.versionsKept ?? 'none')
      } else if ('savedMarkdown' in document) {
        const prepared = loadedDocument(document)
        session.importSaved(prepared ? prepared.saved : document.savedMarkdown)
      }
      this.#options.saved?.(document.tabId)
      progress.pending.delete(token.sequence)
      progress.acknowledged = token.sequence
      if (current.id === expectedId)
        this.#metadata.set(document.tabId, {
          ...this.#metadata.get(document.tabId)!,
          id: document.id,
          name: document.name,
          ephemeral: document.ephemeral,
          canAutosave: document.canAutosave,
        })
      this.#cached.delete(document.tabId)
    } finally {
      this.#updating = false
    }
    this.#publish(document.tabId)
    return this.get(document.tabId)
  }
  #replacement(source: string, id: string | null = this.#activeId) {
    const session = this.session(id)
    if (!session) return null
    const snapshot = session.snapshot(),
      change = sourceChange(this.get(id)!.markdown, source)
    if (!change) return null
    // Whole-source compatibility can change CRLF spelling. Own complete pairs.
    let { from, to, insert } = change
    if (!snapshot.isEditBoundary(from)) {
      from--
      insert = snapshot.sliceRaw(from, from + 1) + insert
    }
    if (!snapshot.isEditBoundary(to)) {
      insert += snapshot.sliceRaw(to, to + 1)
      to++
    }
    return { session, changes: [{ from, to, insert }] }
  }
  /** Explicit whole-source compatibility transform. Incremental surfaces use session.edit. */
  replace(
    source: string,
    origin: SourceOperation['origin'] = 'addon',
    group: string = crypto.randomUUID(),
    id?: string,
    viewId = 'default',
  ) {
    const edit = this.#replacement(source, id)
    return (
      edit?.session.edit(
        edit.changes,
        origin,
        group,
        undefined,
        undefined,
        viewId,
      ) ?? null
    )
  }
  beginReplace(source: string, group: string, id?: string, viewId = 'default') {
    const edit = this.#replacement(source, id)
    return (
      edit?.session.beginEdit(
        edit.changes,
        'visual',
        group,
        undefined,
        viewId,
      ) ?? null
    )
  }
  dispose() {
    for (const [id, session] of this.#sessions) {
      this.#discardSession(id, session)
      releaseDocuments(id)
    }
    this.#sessions.clear()
    this.#views.clear()
    this.#activeView = null
    this.#notifyViews()
    this.#viewListeners.clear()
    this.#history.clear()
    this.#historySize = { bytes: 0, groups: 0 }
    this.#listeners.clear()
    this.#documentListeners.clear()
    this.#active = null
    this.#activeId = null
    for (const listener of [...this.#catalogListeners]) listener()
    this.#catalogListeners.clear()
  }
}

const errors = new Set<(error: unknown) => void>()
const reportError = (error: unknown) => {
  for (const listener of errors) listener(error)
}
let undoHistory: Promise<typeof import('./undo-history.ts')> | undefined
const keptHistory = () => (undoHistory ??= import('./undo-history.ts'))
export const documentRuntime = new DocumentRuntime({
  admit: (operation) => {
    try {
      window.hibi.admitSourceOperation(operation)
    } catch (error) {
      reportError(error)
      throw error
    }
  },
  enqueue: (operation) => {
    // The preload holds the admitted operation: only its id crosses again.
    void window.hibi
      .appendSourceOperation(operation.operationId)
      .catch(reportError)
  },
  onError: reportError,
  opened: (tabId, session) => {
    void keptHistory().then((kept) => kept.restore(tabId, session))
  },
  saved: (tabId) => {
    void keptHistory().then((kept) => kept.keep(tabId))
  },
})
export const flushUndoHistory = async () => {
  await (await undoHistory)?.flush()
}
export const observeDocumentErrors = (listener: (error: unknown) => void) => {
  errors.add(listener)
  return () => {
    errors.delete(listener)
  }
}
