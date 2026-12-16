import {
  type CSSProperties,
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type {
  AppInfo,
  DocumentCommand,
  DocumentState,
} from '../../shared/desktop'
import { errorMessage } from '../../shared/errors'
import type {
  CommandExecutionContext,
  FileId,
  FileTarget,
  WorkspaceId,
  WorkspaceTarget,
} from '../../shared/foundation-contracts'
import {
  type AppCommand,
  actions,
  defaultHotkeys,
  type Hotkeys,
} from '../../shared/hotkeys'
import { isMediaFile, type MediaAttachment } from '../../shared/media'
import { runSourceHistory } from '../../shared/source-history'
import { startupMark } from '../../shared/startup'
import { workspaceSyntaxEvents } from '../../shared/workspace-syntax-events.ts'
import { DialogProvider, useDialogService } from '../../ui/DialogProvider'
import { MenuHost } from '../../ui/MenuHost'
import { ToastProvider, useToastService } from '../../ui/Sonner'
import type { ToastHandle } from '../../ui/toasts'
import type { PrepareMediaInsert } from './FormattingToolbar'
import { useLinkDestination } from './use-link-destination'
import { type PaneSide, useSplitTabs } from './use-split-tabs'
import { createWorkspaceView, type WorkspaceView } from './workspace-view'
import './styles.css'
import '../../ui/ui-case'
import { Minimize2, X } from 'lucide-react'
import { documentExtension, isDocumentView } from '../../shared/document-types'
import {
  type KnownWorkspace,
  toRecentWorkspaces,
  type WorkspaceAction,
  type WorkspaceActionResult,
  type WorkspaceEntry,
  type WorkspaceState,
} from '../../shared/workspace'
import { Button, IconButton } from '../../ui/Controls'
import { publishActivePalette } from '../../ui/colorschemes'
import { DocumentNotice } from '../../ui/DocumentNotice'
import { settingsIndex } from '../../ui/settings-index'
import {
  SIDEBAR_OVERLAY_WIDTH,
  useSidebarResize,
} from '../../ui/useSidebarResize'
import type { DocumentFlavorStatus } from './ActiveDocumentEditor'
import { AddonPanel } from './AddonPanel'
import type { AddonRequest } from './AddonSettings'
import { AddonSidebar, builtInViews, viewShortcut } from './AddonSidebar'
import { AddonTab } from './AddonTab'
import { AddonViewContent } from './AddonViewContent'
import { addonRegistry } from './addon-registry'
import { addonViews } from './addon-views'
import { addons, useAddons, useEditorAddons } from './addons'
import { useAutosave } from './autosave'
import type { PaletteCommand } from './CommandPalette'
import { colorschemes } from './colorschemes'
import {
  documentFormats,
  documentView,
  editorDocument,
} from './document-formats'
import {
  documentRuntime,
  flushUndoHistory,
  observeDocumentErrors,
} from './document-runtime'
import { subscribeDocumentShell } from './document-shell'
import { EditorToolbar } from './EditorToolbar'
import { isEditorCommandTargetCurrent } from './editor-command-targets'
import { focusEditor } from './editor-focus'
import { focusEditor as focusEditorNow } from './editor-focus-restore'
import { setEditorCommandMenu } from './editor-interaction-presence'
import { editorPreferences, useEditorPreference } from './editor-preferences'
import { editorViewRegistry } from './editor-view-api'
import { FlavorPicker } from './FlavorPicker'
import type { ViewMode } from './FormattedEditor'
import {
  automaticFlavor,
  type FlavorChoice,
  flavors,
  loadFlavor,
  selectedFlavors,
} from './flavors'
import type { HistoryResult } from './History'
import { LoadingScreen } from './LoadingScreen'
import { LikelyAddonError, likelyAddonsNotices } from './likely-addons'
import { installRendererDiagnostics } from './local-diagnostics'
import { transformMarkdown } from './markdown-projection'
import { sendNotePlaces } from './note-places'
import {
  type OutlineHeading,
  type OutlineRequest,
  OutlineSidebar,
} from './OutlineSidebar'
import { PaletteFrame } from './PaletteFrame'
import { RecoveryBoundary } from './RecoveryBoundary'
import { StartupPlaceholder } from './StartupPlaceholder'
import { StatusBar, type StatusBarVisibility } from './StatusBar'
import { settingsCategories } from './settings-categories'
import { settingsPages } from './settings-pages'
import { sourceView } from './source-view'
import { TabSplitDrop } from './TabSplitDrop'
import { Titlebar } from './Titlebar'
import { toolbar } from './toolbar'
import { viewNotifications } from './view-notifications'
import { WorkspaceSidebar } from './WorkspaceSidebar'
import { WorkspacesSidebar } from './WorkspacesSidebar'
import { type WorkspaceRename, workspaceMenuItems } from './workspace-menu'
import type { WorkspaceSessionHost } from './workspace-session'

startupMark('renderer-entry')
const stopLocalDiagnostics = installRendererDiagnostics(window.hibiDiagnostics)
import.meta.hot?.dispose(stopLocalDiagnostics)
// Registered here, not where the runtime loads: harness pages load it without the preload.
// Before tabs close or Hibi quits, main asks for what the editor has not sent:
// undo histories and where notes were left. Both finish, even if one fails,
// before main hears they were sent.
window.hibi.onUndoHistoryFlush(async () => {
  await Promise.allSettled([flushUndoHistory(), sendNotePlaces()])
})
// Only the app writes default-view, so its absence marks a profile's first launch.
// The introduction stays pending until a launch without files can show it.
if (localStorage.getItem('introduction') === null)
  localStorage.setItem(
    'introduction',
    localStorage.getItem('default-view') === null ? 'pending' : 'seen',
  )
const Introduction = lazy(() =>
  import('./Introduction').then((module) => ({
    default: module.Introduction,
  })),
)
const SettingsScreen = lazy(() =>
  import('./SettingsScreen').then((module) => ({
    default: module.SettingsScreen,
  })),
)
const History = lazy(() =>
  import('./History').then((module) => ({
    default: module.History,
  })),
)
let paletteModule: Promise<typeof import('./CommandPalette')> | undefined
const loadPalette = () => (paletteModule ??= import('./CommandPalette'))
const BacklinksSidebar = lazy(() =>
  import('./BacklinksSidebar').then((module) => ({
    default: module.BacklinksSidebar,
  })),
)
// Commands a file operation would drop wait for it instead; true marks those
// that act on the shown tab. Undo and redo act on the text as it is when they
// run, so they drop.
const waitsForOperation: Partial<
  Record<AppCommand | DocumentCommand, boolean>
> = {
  'close-tab': true,
  back: true,
  forward: true,
  'previous-tab': true,
  'next-tab': true,
  save: true,
  saveAs: true,
  new: false,
  open: false,
  'open-workspace': false,
}

function App() {
  startupMark('app-render')
  const addonViewState = useSyncExternalStore(
    addonViews.subscribe,
    addonViews.snapshot,
  )
  const [settingsCategory, setSettingsCategory] = useState('workspace')
  const [settingTarget, setSettingTarget] = useState<string | null>(null)
  const [addonRequests, setAddonRequests] = useState<AddonRequest[]>([])
  const addonRequestKey = useRef(0)
  const addonRequest = addonRequests[0] ?? null
  const registeredSettings = useSyncExternalStore(
    settingsPages.subscribe,
    settingsPages.snapshot,
  )
  const indexedSettings = useSyncExternalStore(
    settingsIndex.subscribe,
    settingsIndex.snapshot,
  )
  const themeSnapshot = useSyncExternalStore(
    colorschemes.subscribe,
    colorschemes.snapshot,
  )
  // Addon windows follow this, including colorschemes registered by addons.
  useEffect(() => {
    const publish = () => publishActivePalette(colorschemes.resolved())
    publish()
    return colorschemes.subscribe(publish)
  }, [])
  const toolbarSnapshot = useSyncExternalStore(
    toolbar.subscribe,
    toolbar.snapshot,
  )
  const notifications = useSyncExternalStore(
    viewNotifications.subscribe,
    viewNotifications.snapshot,
  )
  const dialogService = useDialogService()
  const dialogs = dialogService.api
  const toastService = useToastService()
  const toasts = toastService.api
  const [showLikelyAddons] = useState(() => likelyAddonsNotices(toastService))
  // An addon's failure is not the open document's, so each has its own
  // notice: the next document operation clears a document error only.
  const errorNotices = useRef<
    Partial<Record<'document' | 'addon', ToastHandle | null>>
  >({})
  const setError = useCallback(
    (message: string, owner: 'document' | 'addon' = 'document') => {
      errorNotices.current[owner]?.dismiss()
      // Main-process failures arrive wrapped in Electron's IPC error text.
      errorNotices.current[owner] = message
        ? toasts.show({ message: errorMessage(message), variant: 'error' })
        : null
    },
    [toasts],
  )
  const openUpdates = useRef(() => {})
  const heldNotice = useRef<ToastHandle | null>(null)
  const setNotice = useCallback(
    (message: string, target?: 'updates' | 'held') => {
      if (target === 'held') {
        heldNotice.current?.dismiss()
        heldNotice.current = message
          ? toasts.show({ message, duration: 0 })
          : null
      } else if (message)
        toasts.show({
          message,
          ...(target === 'updates' && {
            action: {
              label: 'Open update settings',
              run: () => openUpdates.current(),
            },
          }),
        })
    },
    [toasts],
  )
  const [document, setDocument] = useState<DocumentState | null>(null)
  const {
    splitTabs,
    splitTabsRef,
    focusSplitSide,
    replaceSplit,
    acceptSplitDocument,
    setSplitMode,
  } = useSplitTabs()
  const splitLeftId = splitTabs?.left
  const splitRightId = splitTabs?.right
  const focusQueue = useRef<Promise<void>>(Promise.resolve())
  const focusPending = useRef(false)
  const focusUnsafe = useRef(false)
  const [focusRecoveryNeeded, setFocusRecoveryNeeded] = useState(false)
  const setFocusUnsafe = (unsafe: boolean) => {
    focusUnsafe.current = unsafe
    setFocusRecoveryNeeded(unsafe)
  }
  // A tab's caret and history steps are its pane's: its own view's alone, or
  // those of the split pane that shows it. They follow the tab between them,
  // before its view is made again with the new id.
  const panes = useRef<Partial<Record<PaneSide, string | undefined>>>({})
  useLayoutEffect(() => {
    const before = panes.current
    const now = { left: splitLeftId, right: splitRightId }
    panes.current = now
    const move = (tabId: string, from: string | null, to: string | null) => {
      if (from && to) documentRuntime.session(tabId)?.renameView(from, to)
    }
    // The left pane leaves last: it stays when a split closes.
    for (const side of ['right', 'left'] as const) {
      const tab = before[side]
      if (tab && tab !== now[side])
        move(tab, side, documentRuntime.primaryViewId(tab))
    }
    for (const side of ['left', 'right'] as const) {
      const tab = now[side]
      if (tab && tab !== before[side])
        move(tab, documentRuntime.primaryViewId(tab), side)
    }
  }, [splitLeftId, splitRightId])
  useSyncExternalStore(documentFormats.subscribe, documentFormats.snapshot)
  const documentFormat = document
    ? documentFormats.get(document.name)
    : undefined
  const markdownDocument =
    !document || documentFormats.isMarkdown(document.name)
  const [richEditor, setRichEditor] = useState<{
    Component?: typeof import('./FormattedEditor').MarkdownEditor
    Adapter?: typeof import('./ActiveDocumentEditor').ActiveDocumentEditor
    error?: Error
  }>({})
  const needsRichEditor =
    document !== null &&
    (markdownDocument ||
      !!(
        splitTabs &&
        [splitTabs.left, splitTabs.right].some((id) => {
          const pane = documentRuntime.get(id)
          return pane && documentFormats.isMarkdown(pane.name)
        })
      ))
  useEffect(() => {
    if (
      !needsRichEditor ||
      (richEditor.Component && richEditor.Adapter) ||
      richEditor.error
    )
      return
    let active = true
    // Publish the demanded module as ordinary state: a first Suspense retry can
    // otherwise hold an already loaded editor behind React's reveal throttle.
    void Promise.all([
      import('./FormattedEditor'),
      import('./ActiveDocumentEditor'),
    ]).then(
      ([{ MarkdownEditor }, { ActiveDocumentEditor }]) => {
        if (active)
          setRichEditor({
            Component: MarkdownEditor,
            Adapter: ActiveDocumentEditor,
          })
      },
      (error: Error) => {
        if (active) setRichEditor({ error })
      },
    )
    return () => {
      active = false
    }
  }, [needsRichEditor, richEditor])
  const [formatEditor, setFormatEditor] = useState<{
    Component?: typeof import('./FormatEditor').FormatEditor
    Adapter?: typeof import('./ActiveDocumentEditor').ActiveDocumentEditor
    error?: Error
  }>({})
  const needsFormatEditor =
    document !== null &&
    (!markdownDocument ||
      !!(
        splitTabs &&
        [splitTabs.left, splitTabs.right].some((id) => {
          const pane = documentRuntime.get(id)
          return pane && !documentFormats.isMarkdown(pane.name)
        })
      ))
  useLayoutEffect(() => {
    startupMark('app-layout-effect')
    editorDocument.publish(documentRuntime.get() ?? document)
  }, [document])
  const currentDocument = useRef(document)
  const shellDocument = useRef(document)
  shellDocument.current = document
  currentDocument.current = documentRuntime.get() ?? document
  useLayoutEffect(() => {
    let checkpoints:
      | import('./document-checkpoints').DocumentCheckpoints
      | undefined
    return window.hibi.onDocumentCheckpoint(
      async (tabId) => {
        const session = documentRuntime.session(tabId),
          source = session?.snapshot()
        checkpoints ??= new (
          await import('./document-checkpoints')
        ).DocumentCheckpoints()
        return checkpoints.begin(session, source)
      },
      (request) => checkpoints!.read(request),
      (request) => checkpoints?.close(request),
    )
  }, [])
  useLayoutEffect(
    () =>
      subscribeDocumentShell(
        documentRuntime,
        shellDocument,
        setDocument,
        (next, changes) => {
          currentDocument.current = next
          editorDocument.publish(next, changes)
        },
      ),
    [],
  )
  useEffect(
    () =>
      observeDocumentErrors((error) =>
        setError(error instanceof Error ? error.message : String(error)),
      ),
    [setError],
  )
  const acceptDocument = useCallback(
    (next: DocumentState, focus = false, replaceLocal = false) => {
      const previous = currentDocument.current
      const active = focus
        ? documentRuntime.focus(next)
        : documentRuntime.activate(next, replaceLocal)
      if (!active)
        throw new Error('This pane changed while synchronizing. Try again.')
      acceptSplitDocument(next)
      if (previous?.revision !== next.revision) setOutlineTarget(null)
      currentDocument.current = active
      shellDocument.current = active
      setDocument(active)
    },
    [acceptSplitDocument],
  )
  async function acceptOperationDocument(
    next: DocumentState,
    replaceLocal = false,
  ) {
    const previous = currentDocument.current
    try {
      acceptDocument(next, false, replaceLocal)
    } catch (error) {
      if (previous && previous.tabId !== next.tabId) {
        setFocusUnsafe(true)
        try {
          await focusRetainedTab(previous.tabId)
        } catch {
          throw new Error(
            'Could not restore document focus. Editing is paused to protect unsent changes.',
          )
        }
      }
      throw error
    }
  }

  function showDocument(since?: number) {
    addonViews.selectDocument()
    if (since === undefined || !settingsOpenedSince(since))
      setSettingsOpen(false)
  }
  const availableFlavors = useSyncExternalStore(
    flavors.subscribe,
    flavors.snapshot,
  )
  const [flavorOverride, setFlavorOverride] = useState<{
    id: string
    choice: FlavorChoice
  } | null>(null)
  const flavorChoice = useMemo(
    () =>
      flavorOverride && flavorOverride.id === document?.id
        ? flavorOverride.choice
        : loadFlavor(document?.id),
    [flavorOverride, document?.id],
  )
  const chosenFlavors = selectedFlavors(flavorChoice, availableFlavors)
  const splitFlavors = useMemo(() => {
    if (!splitLeftId || !splitRightId) return null
    const forTab = (id: string) => {
      const pane = documentRuntime.get(id)
      const choice =
        flavorOverride && flavorOverride.id === pane?.id
          ? flavorOverride.choice
          : loadFlavor(pane?.id)
      const selected = selectedFlavors(choice, availableFlavors)
      return { choice, selected }
    }
    return { left: forTab(splitLeftId), right: forTab(splitRightId) }
  }, [splitLeftId, splitRightId, availableFlavors, flavorOverride])
  const [resetEditor, setResetEditor] = useState(0)
  const busyRef = useRef(false)
  const sessionSuspended = useRef(false)
  const savingCommand = useRef<Promise<boolean> | null>(null)
  const pendingSave = useRef<Promise<boolean> | null>(null)
  const saveCancellation = useRef({ canceled: false })
  const [busy, setBusy] = useState(false)
  // Saving blocks other file operations but leaves the saved tab's editors writable.
  const [savingTab, setSavingTab] = useState<string | null>(null)
  function startBusy() {
    busyRef.current = true
    setBusy(true)
  }
  function endBusy() {
    busyRef.current = focusUnsafe.current || sessionSuspended.current
    setBusy(busyRef.current)
    // Paused editing drops them; otherwise they run once the caller's cleanup ends.
    if (!busyRef.current) queueMicrotask(runWaiting)
    else {
      for (const [run] of waiting.current.values()) run(false)
      waiting.current.clear()
    }
  }
  // Commands, clicks and requests that arrive during a file operation, the
  // latest of each kind, with the tab shown when they came; they run in order
  // when it finishes. One that arrives behind a file dialog or prompt drops,
  // as main drops its commands then, and so does one while editing is paused.
  // Each runs with true, or drops with false.
  type Waiting = (go: boolean) => unknown
  const waiting = useRef(
    new Map<string | symbol, [Waiting, string | undefined]>(),
  )
  const fileDialogOpen = useRef(false)
  const runWhenIdle = useRef<() => void>(undefined)
  // The editor is writable again for this, so busy no longer holds the queue.
  const insertingMedia = useRef(false)
  const shownTab = () =>
    addonViews.snapshot().activeTab ?? currentDocument.current?.tabId
  function dropWhileBusy() {
    return (
      fileDialogOpen.current || focusUnsafe.current || sessionSuspended.current
    )
  }
  function wait(key: string | symbol, run: Waiting, forTab = false): void {
    if (dropWhileBusy()) {
      run(false)
      return
    }
    // A later one of a kind takes the first one's place in line.
    waiting.current.get(key)?.[0](false)
    waiting.current.set(key, [run, forTab ? shownTab() : undefined])
  }
  function waitFor<T>(
    key: string | symbol,
    run: () => Promise<T>,
    dropped: T,
    forTab?: boolean,
  ) {
    return new Promise<T>((resolve) =>
      wait(key, (go) => resolve(go ? run() : dropped), forTab),
    )
  }
  function runWaiting() {
    if (insertingMedia.current) return
    for (const [key, [run, tab]] of waiting.current) {
      if (busyRef.current) return
      if (pendingSave.current) break
      waiting.current.delete(key)
      // One for a tab runs only while that tab is still the one shown.
      run(tab === undefined || tab === shownTab())
    }
    // A save that follows the one just ended goes before the rest, files
    // opened from outside among them.
    if (pendingSave.current) void pendingSave.current.finally(runWaiting)
    else if (!busyRef.current) runWhenIdle.current?.()
  }
  const splitWasBusy = useRef(busy)
  // Child layout effects read the previous committed busy state first.
  useLayoutEffect(() => {
    splitWasBusy.current = busy
  }, [busy])
  const autosaveStatus = useAutosave(document, busy, toasts)
  const [defaultView, setDefaultView] = useState<ViewMode>(() => {
    const saved = localStorage.getItem('default-view')
    return saved && isDocumentView(saved) ? saved : 'normal'
  })
  const [selectedMode, setSelectedMode] = useState<ViewMode>(defaultView)
  const lastViewChoice = useRef<{
    tabId: string | undefined
    view: ViewMode
  } | null>(null)
  const setMode = useCallback(
    (view: ViewMode) => {
      lastViewChoice.current = { tabId: currentDocument.current?.tabId, view }
      setSelectedMode(view)
      setSplitMode(view)
    },
    [setSplitMode],
  )
  useEffect(() => {
    localStorage.setItem('default-view', defaultView)
  }, [defaultView])
  const [focusOutlines, setFocusOutlines] = useState(
    () => localStorage.getItem('focus-outlines') === 'true',
  )
  useLayoutEffect(() => {
    window.document.documentElement.dataset.focusOutlines =
      String(focusOutlines)
    localStorage.setItem('focus-outlines', String(focusOutlines))
  }, [focusOutlines])
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [failed, setFailed] = useState(false)
  const initialExternalPending = useRef(false)
  const editorStarted = useRef(false)
  const [typing, setTyping] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsVisible = useRef(settingsOpen)
  settingsVisible.current = settingsOpen
  const settingsIntent = useRef(0)
  const settingsLeaving = useRef(false)
  const settingsFocus = useRef<{
    intent: number
    previous: Element | null
  } | null>(null)
  const [settingsSidebarOpen, setSettingsSidebarOpen] = useState(
    () => innerWidth > SIDEBAR_OVERLAY_WIDTH,
  )
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const settingsNavigation = useRef({
    current: { open: false, category: 'workspace' },
    back: [] as { open: boolean; category: string }[],
    forward: [] as { open: boolean; category: string }[],
  })
  const recordSettings = useCallback((open: boolean, category: string) => {
    const history = settingsNavigation.current
    if (history.current.open === open && history.current.category === category)
      return
    history.back.push(history.current)
    if (history.back.length > 100) history.back.shift()
    history.forward = []
    history.current = { open, category }
  }, [])
  useEffect(() => {
    recordSettings(settingsOpen, settingsCategory)
  }, [recordSettings, settingsOpen, settingsCategory])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [PaletteBody, setPaletteBody] =
    useState<typeof import('./CommandPalette').PaletteBody>()
  useEffect(() => {
    if (PaletteBody) return
    let active = true
    const load = () => {
      const module = loadPalette()
      module.then(
        ({ PaletteBody }) => {
          if (active) setPaletteBody(() => PaletteBody)
        },
        () => {
          // Not cached, so the next open tries again.
          if (paletteModule === module) paletteModule = undefined
          if (!active || !paletteOpen) return
          setPaletteOpen(false)
          toasts.show({
            message: 'The command palette could not load. Try again.',
            variant: 'error',
          })
        },
      )
    }
    // Off the startup path, but loaded once the window is idle.
    let idle = 0
    if (paletteOpen) load()
    else idle = requestIdleCallback(load)
    return () => {
      active = false
      if (idle) cancelIdleCallback(idle)
    }
  }, [paletteOpen, PaletteBody, toasts])
  const [introductionOpen, setIntroductionOpen] = useState<
    'automatic' | 'manual' | null
  >(null)
  useEffect(() => {
    if (settingsOpen || paletteOpen) setSettingsLoaded(true)
  }, [settingsOpen, paletteOpen])
  const [findOpen, setFindOpen] = useState(false)
  const [workspace, setWorkspace] = useState<WorkspaceView | null>(null)
  const workspaceView = useMemo(
    () => createWorkspaceView(window.hibi, setWorkspace),
    [],
  )
  const refreshWorkspaceView = useCallback(() => {
    void workspaceView
      .refresh()
      .catch((error: unknown) =>
        setError(error instanceof Error ? error.message : String(error)),
      )
  }, [workspaceView, setError])
  const fileMenuTarget = useRef<{
    workspace: WorkspaceState
    file: FileTarget
  } | null>(null)
  const promptedVaults = useRef(new Set<string>())
  const [knownWorkspaces, setKnownWorkspaces] = useState<
    KnownWorkspace[] | null
  >(null)
  const recentWorkspaces = knownWorkspaces
    ? toRecentWorkspaces(knownWorkspaces)
    : null
  const showWelcome = document?.tabs.length === 0
  const [workspaceRename, setWorkspaceRename] = useState<WorkspaceRename>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarView, setSidebarView] = useState(
    () => localStorage.getItem('sidebar-view') ?? 'workspace',
  )
  const [sidebarInput, setSidebarInput] = useState<unknown>()
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false)
  const [rightSidebarView, setRightSidebarView] = useState(
    () => localStorage.getItem('right-sidebar-view') ?? 'none',
  )
  const [rightSidebarInput, setRightSidebarInput] = useState<unknown>()
  const [outline, setOutline] = useState<OutlineHeading[]>([])
  const [outlineUnavailable, setOutlineUnavailable] = useState<string | null>(
    null,
  )
  const [activeOutline, setActiveOutline] = useState<string | null>(null)
  const [outlineTarget, setOutlineTarget] = useState<OutlineRequest | null>(
    null,
  )
  const linkDestination = useLinkDestination()
  function selectSidebarView(
    view: string,
    input?: unknown,
    side: 'left' | 'right' = 'left',
  ) {
    setZen(false)
    if (side === 'right') {
      setRightSidebarView(view)
      setRightSidebarInput(input)
      localStorage.setItem('right-sidebar-view', view)
      setRightSidebarOpen(true)
      if (sidebarResize.overlay) setSidebarOpen(false)
    } else {
      setSidebarView(view)
      setSidebarInput(input)
      localStorage.setItem('sidebar-view', view)
      setSidebarOpen(true)
      if (sidebarResize.overlay) setRightSidebarOpen(false)
    }
    setSettingsOpen(false)
    showTitlebar()
  }
  const sidebarResize = useSidebarResize(
    256,
    'sidebar-width',
    rightSidebarOpen && !settingsOpen ? 0.35 : 0.6,
  )
  const rightSidebarResize = useSidebarResize(
    256,
    'right-sidebar-width',
    sidebarOpen ? 0.35 : 0.6,
  )
  const previousOverlay = useRef(sidebarResize.overlay)
  const wideSidebars = useRef({
    workspace: sidebarOpen,
    right: rightSidebarOpen,
    settings: settingsSidebarOpen,
  })
  useLayoutEffect(() => {
    if (previousOverlay.current === sidebarResize.overlay) return
    previousOverlay.current = sidebarResize.overlay
    if (sidebarResize.overlay) {
      wideSidebars.current = {
        workspace: sidebarOpen,
        right: rightSidebarOpen,
        settings: settingsSidebarOpen,
      }
      setSidebarOpen(false)
      setRightSidebarOpen(false)
      setSettingsSidebarOpen(false)
      if (window.document.activeElement?.closest('.sidebar-slot'))
        window.document
          .querySelector<HTMLElement>('.sidebar-toggle')
          ?.focus({ preventScroll: true })
    } else {
      setSidebarOpen(wideSidebars.current.workspace)
      setRightSidebarOpen(wideSidebars.current.right)
      setSettingsSidebarOpen(wideSidebars.current.settings)
    }
  }, [
    sidebarResize.overlay,
    sidebarOpen,
    rightSidebarOpen,
    settingsSidebarOpen,
  ])
  function closeRightSidebar() {
    setRightSidebarOpen(false)
    showTitlebar()
    window.document
      .querySelector<HTMLElement>('.right-sidebar-toggle')
      ?.focus({ preventScroll: true })
  }
  function toggleRightSidebar() {
    if (rightSidebarOpen && !zen && !settingsOpen) closeRightSidebar()
    else {
      setZen(false)
      setSettingsOpen(false)
      setRightSidebarOpen(true)
      if (sidebarResize.overlay) setSidebarOpen(false)
      showTitlebar()
    }
  }
  function closeSidebar(settings = settingsOpen) {
    if (settings) setSettingsSidebarOpen(false)
    else setSidebarOpen(false)
    showTitlebar()
    window.document
      .querySelector<HTMLElement>('.sidebar-toggle')
      ?.focus({ preventScroll: true })
  }
  function toggleSidebar() {
    if (sidebarResize.overlay) setRightSidebarOpen(false)
    if (zen && !settingsOpen) {
      setZen(false)
      setSidebarOpen(true)
      showTitlebar()
      return
    }
    if (settingsOpen ? settingsSidebarOpen : sidebarOpen) closeSidebar()
    else if (settingsOpen) setSettingsSidebarOpen(true)
    else setSidebarOpen(true)
    showTitlebar()
  }
  const documentSidebarResize = {
    ...sidebarResize,
    onCollapse: () => closeSidebar(false),
  }
  const documentRightSidebarResize = {
    ...rightSidebarResize,
    onCollapse: closeRightSidebar,
  }
  const [cursorSettings, setCursorSettings] = useEditorPreference(
    editorPreferences.cursor,
  )
  const [showLineNumbers, setShowLineNumbers] = useEditorPreference(
    editorPreferences.lineNumbers,
  )
  const [spellCheck, setSpellCheck] = useEditorPreference(
    editorPreferences.spellCheck,
  )
  const [showMarkdownMarkers, setShowMarkdownMarkers] = useEditorPreference(
    editorPreferences.markers,
  )
  function captureAddonCommandContext(
    source: CommandExecutionContext['source'],
  ): CommandExecutionContext {
    const active = currentDocument.current
    const document = active && documentRuntime.captureDocument(active.tabId)
    const view = documentRuntime.captureActiveView()
    return {
      source,
      ...(workspace?.id && workspace.workspaceGeneration !== undefined
        ? {
            workspace: {
              workspaceId: workspace.id as WorkspaceId,
              workspaceGeneration: workspace.workspaceGeneration,
            },
          }
        : {}),
      ...(document ? { document } : {}),
      ...(document &&
      view?.documentId === document.documentId &&
      view.documentGeneration === document.documentGeneration
        ? { view }
        : {}),
    }
  }
  function captureFileCommandContext(
    entry: WorkspaceEntry,
  ): CommandExecutionContext | null {
    if (
      !workspaceView.isCurrent(workspace) ||
      !workspace?.id ||
      workspace.workspaceGeneration === undefined
    )
      return null
    const file: FileTarget = {
      workspaceId: workspace.id as WorkspaceId,
      workspaceGeneration: workspace.workspaceGeneration,
      fileId: crypto.randomUUID() as FileId,
      path: entry.path,
      kind: entry.kind,
    }
    // ponytail: a new workspace snapshot invalidates the target until entries carry host file ids.
    fileMenuTarget.current = { workspace, file }
    return {
      source: 'menu',
      workspace: {
        workspaceId: file.workspaceId,
        workspaceGeneration: file.workspaceGeneration,
      },
      file,
    }
  }
  function isAddonCommandContextCurrent(context: CommandExecutionContext) {
    if (context.file) {
      if (context.selection) return false
      const target = fileMenuTarget.current
      return (
        !!target &&
        target.workspace === workspace &&
        target.file.fileId === context.file.fileId &&
        target.file.path === context.file.path &&
        target.file.kind === context.file.kind &&
        target.file.workspaceId === context.file.workspaceId &&
        target.file.workspaceGeneration === context.file.workspaceGeneration &&
        context.workspace?.workspaceId === context.file.workspaceId &&
        context.workspace?.workspaceGeneration ===
          context.file.workspaceGeneration
      )
    }
    if (context.selection) {
      const current = captureAddonCommandContext(context.source)
      return (
        context.workspace?.workspaceId === current.workspace?.workspaceId &&
        context.workspace?.workspaceGeneration ===
          current.workspace?.workspaceGeneration &&
        isEditorCommandTargetCurrent(context)
      )
    }
    const current = captureAddonCommandContext(context.source)
    return (
      context.workspace?.workspaceId === current.workspace?.workspaceId &&
      context.workspace?.workspaceGeneration ===
        current.workspace?.workspaceGeneration &&
      context.document?.documentId === current.document?.documentId &&
      context.document?.documentGeneration ===
        current.document?.documentGeneration &&
      (!context.view ||
        (context.view.viewId === current.view?.viewId &&
          context.view.viewGeneration === current.view.viewGeneration))
    )
  }
  const addonHost = useAddons(
    {
      captureCommandContext: captureAddonCommandContext,
      isCommandContextCurrent: isAddonCommandContextCurrent,
      openDependencySettings: () => openSetting('dependencies'),
      openAddonSettings: (id) =>
        openSetting('addons', id ? `addon-${id}` : undefined),
      settingsVisible: (id) =>
        settingsOpen &&
        (settingsCategory === `plugin-${id}` ||
          settingsCategory.startsWith(`addon-${id}.`)),
      openSidebar: selectSidebarView,
      closeSidebar: (side) => {
        if (side === 'right') {
          if (rightSidebarOpen && !settingsOpen) closeRightSidebar()
          else setRightSidebarOpen(false)
          return
        }
        if (sidebarOpen && !settingsOpen) closeSidebar(false)
        else setSidebarOpen(false)
      },
      openTab: () => {
        setZen(false)
        setSettingsOpen(false)
        showTitlebar()
      },
      focusDocument,
      isBusy: () => busyRef.current,
      getEditorDocument: () => editorDocument.get(),
      runAction: (command) => runAction(command),
      runCommand: (command) => runCommand(command),
      updateMarkdown(transform, options) {
        const document = currentDocument.current
        if (busyRef.current || !document)
          throw new Error('The document is busy. Try again in a moment.')
        const markdown = transformMarkdown(
          document.markdown,
          addonHost.markdownExtensions,
          transform,
          options,
        )
        if (markdown === null) return
        updateMarkdown(markdown)
        setResetEditor((value) => value + 1)
      },
      workspace: {
        index: () => window.hibi.getWorkspaceIndex(),
        snapshot: () => window.hibi.getWorkspaceSnapshot(),
        get: () => window.hibi.getWorkspace(),
        open: async () =>
          (await openFolder()) ? window.hibi.getWorkspace() : null,
        openFile: async (path, owner) => {
          await openFile(path, owner)
        },
      },
      invoke: async (id, method, input) => {
        if (busyRef.current)
          throw new Error(
            'Another action is still running. Try again in a moment.',
          )
        startBusy()
        try {
          const result = await window.hibi.invokeAddon(id, method, input)
          const next = await window.hibi.getDocument()
          if (next.revision !== document?.revision) {
            await acceptOperationDocument(next)
          }
          refreshWorkspaceView()
          return result
        } finally {
          endBusy()
        }
      },
      error: (error) =>
        error instanceof LikelyAddonError
          ? showLikelyAddons(error)
          : setError(
              error instanceof Error
                ? error.message
                : 'The addon could not complete this action.',
              'addon',
            ),
    },
    document?.name,
    documentFormat?.views
      ? documentView(documentFormat.views, selectedMode)
      : selectedMode,
  )
  useEffect(() => {
    if (
      !addonHost.ready ||
      !needsFormatEditor ||
      (formatEditor.Component && formatEditor.Adapter) ||
      formatEditor.error
    )
      return
    let active = true
    void Promise.all([
      import('./FormatEditor'),
      import('./ActiveDocumentEditor'),
    ]).then(
      ([{ FormatEditor }, { ActiveDocumentEditor }]) => {
        if (active)
          setFormatEditor({
            Component: FormatEditor,
            Adapter: ActiveDocumentEditor,
          })
      },
      (error: Error) => {
        if (active) setFormatEditor({ error })
      },
    )
    return () => {
      active = false
    }
  }, [addonHost.ready, needsFormatEditor, formatEditor])
  useEffect(() => {
    setEditorCommandMenu(addonHost.commands, () =>
      addonHost.captureCommandContext('menu'),
    )
  }, [addonHost.commands, addonHost.captureCommandContext])
  useEffect(
    () => () => setEditorCommandMenu([], () => ({ source: 'menu' })),
    [],
  )
  // Retain the installed schema while required addons finish registering their replacement.
  const editorConfiguration = useRef({
    flavors: chosenFlavors,
    projections: addonHost.markdownExtensions,
  })
  if (addonHost.ready)
    editorConfiguration.current = {
      flavors: chosenFlavors,
      projections: addonHost.markdownExtensions,
    }
  const availableViews = addonHost.sourceOnly
    ? ['markdown' as const]
    : documentFormats.views(document?.name ?? 'untitled.md')
  const mode: ViewMode = documentView(availableViews, selectedMode)
  useLayoutEffect(() => {
    if (settingsOpen || !settingsFocus.current) return
    const { intent, previous } = settingsFocus.current
    settingsFocus.current = null
    if (settingsIntent.current !== intent) return
    // The editor surface is no longer inert after this layout commit.
    const active = window.document.activeElement
    if (
      active !== previous &&
      active !== window.document.body &&
      !(active instanceof HTMLElement && active.closest('.settings-screen'))
    )
      return
    // A deferred focus would take control back from a pane scrolled after Settings closed.
    focusEditorNow()
  }, [settingsOpen])
  const sidebarViews = [
    ...builtInViews,
    ...addonHost.sidebarViews.map(viewShortcut),
  ]
  const addonTabs = useMemo(
    () =>
      addonViewState.instances.filter(
        (entry) => entry.definition.location === 'tab',
      ),
    [addonViewState.instances],
  )
  const activeAddonTab = addonTabs.find(
    (entry) => entry.id === addonViewState.activeTab,
  )
  const activeStartView = addonViewState.instances.find(
    (entry) => entry.id === addonViewState.activeStart,
  )
  const activeAddonView = addonHost.sidebarViews.find(
    (view) => view.id === sidebarView,
  )
  const activeRightAddonView = addonHost.sidebarViews.find(
    (view) => view.id === rightSidebarView,
  )
  useEffect(() => {
    if (
      addonHost.allReady &&
      !builtInViews.some((view) => view.id === sidebarView) &&
      !addonHost.sidebarViews.some((view) => view.id === sidebarView)
    ) {
      setSidebarView('workspace')
      localStorage.setItem('sidebar-view', 'workspace')
    }
  }, [addonHost.allReady, addonHost.sidebarViews, sidebarView])
  useEffect(() => {
    if (
      addonHost.allReady &&
      !['none', 'outline', 'backlinks'].includes(rightSidebarView) &&
      !addonHost.sidebarViews.some((view) => view.id === rightSidebarView)
    ) {
      setRightSidebarView('none')
      localStorage.setItem('right-sidebar-view', 'none')
    }
  }, [addonHost.allReady, addonHost.sidebarViews, rightSidebarView])
  useEffect(() => {
    localStorage.removeItem('sidebar-open')
    // The editor engine setting went away with the Tiptap editor.
    localStorage.removeItem('hibi:formatted-engine')
  }, [])
  useEffect(
    () => window.hibi.onWorkspaceHeaderChanged(refreshWorkspaceView),
    [refreshWorkspaceView],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: the dialog callback uses the current settings opener after a one-time vault prompt.
  useEffect(() => {
    if (!addonHost.ready || !workspace?.id || !workspace.obsidian) return
    const key = `hibi:obsidian-warning:${workspace.id}`
    if (promptedVaults.current.has(key) || localStorage.getItem(key)) return
    promptedVaults.current.add(key)
    const dialog = dialogs.open<'continue' | 'addons'>({
      title: 'Back up this Obsidian vault',
      description:
        'Hibi opens the vault in place and leaves its .obsidian settings unchanged. Make a backup before editing notes shared with Obsidian.',
      closeOnOutsideClick: false,
      content: () =>
        workspace.obsidian?.externalAddons ? (
          <p>
            This vault uses community plugins, which Hibi does not run. Notes
            with plugin content may need a matching Hibi addon, and some of that
            content shows only in Obsidian.
          </p>
        ) : null,
      footer: ({ close, signal }) => {
        const acknowledge = (choice: 'continue' | 'addons') => {
          if (signal.aborted) return
          close(choice)
          // Reload can interrupt the closing animation before the result settles.
          localStorage.setItem(key, '1')
        }
        return (
          <>
            {workspace.obsidian?.externalAddons && (
              <Button onClick={() => acknowledge('addons')}>
                Review addons
              </Button>
            )}
            <Button
              className="dialog-primary"
              onClick={() => acknowledge('continue')}
            >
              Continue
            </Button>
          </>
        )
      },
    })
    void dialog.result.then((choice) => {
      if (choice === 'addons') openSetting('addons')
    })
  }, [workspace?.id, workspace?.obsidian, addonHost.ready, dialogs])
  useEffect(() => {
    let active = true
    let changed = false
    const unsubscribe = window.hibi.onWorkspaceListChanged((known) => {
      changed = true
      setKnownWorkspaces(known)
    })
    // Preload starts this read before the renderer mounts.
    void window.hibi.bootstrap
      .knownWorkspaces()
      .then((known) => {
        if (active && !changed) setKnownWorkspaces(known)
      })
      .catch(() => {
        if (active && !changed) setKnownWorkspaces([])
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  const [hotkeys, setHotkeys] = useState<Hotkeys>(() =>
    defaultHotkeys('darwin'),
  )
  const [padding, setPadding] = useState(() => {
    const value = Number(localStorage.getItem('editor-padding') ?? 48)
    return Number.isInteger(value) && value >= 0 && value <= 96 ? value : 48
  })
  const [hideTitlebar, setHideTitlebar] = useState(
    () => localStorage.getItem('hide-titlebar') === 'true',
  )
  const [statusBar, setStatusBar] = useState<StatusBarVisibility>(() => {
    const saved = localStorage.getItem('status-bar')
    return saved === 'auto' || saved === 'hidden' ? saved : 'shown'
  })
  const [zen, setZen] = useState(false)
  useEffect(() => localStorage.setItem('status-bar', statusBar), [statusBar])
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )

  useEffect(() => () => clearTimeout(typingTimer.current), [])
  useEffect(() => {
    window.document.documentElement.style.setProperty(
      '--editor-padding',
      `${padding}px`,
    )
    localStorage.setItem('editor-padding', String(padding))
    localStorage.setItem('hide-titlebar', String(hideTitlebar))
  }, [padding, hideTitlebar])

  function showTitlebar() {
    clearTimeout(typingTimer.current)
    setTyping(false)
  }

  function noteTyping(target: EventTarget) {
    if (
      settingsOpen ||
      paletteOpen ||
      findOpen ||
      !(target instanceof HTMLElement) ||
      !target.closest('[contenteditable="true"]')
    )
      return
    clearTimeout(typingTimer.current)
    setTyping(true)
    typingTimer.current = setTimeout(() => setTyping(false), 1200)
  }

  function openPalette() {
    showTitlebar()
    setPaletteOpen(true)
  }

  function openSettings(
    category = settingsNavigation.current.current.category,
  ) {
    // An addon can open a page and go Back in the same callback.
    recordSettings(true, category)
    setSettingsCategory(category)
    settingsIntent.current++
    settingsLeaving.current = false
    settingsFocus.current = null
    showTitlebar()
    setFindOpen(false)
    settingsVisible.current = true
    setSettingsOpen(true)
  }

  function closeSettings() {
    const intent = ++settingsIntent.current
    settingsLeaving.current = false
    const previousFocus = window.document.activeElement
    showTitlebar()
    settingsVisible.current = false
    settingsFocus.current = { intent, previous: previousFocus }
    setSettingsOpen(false)
  }

  function leaveSettings() {
    if (settingsLeaving.current) return
    settingsLeaving.current = true
    const intent = ++settingsIntent.current
    const finish = () => {
      if (settingsLeaving.current && settingsIntent.current === intent)
        closeSettings()
    }
    void window.hibi.setHotkeyRecording(false).then(finish, finish)
  }

  // Settings opened while an operation was pending, such as from a new vault's
  // backup prompt, stay open when the operation finishes.
  function settingsOpenedSince(intent: number) {
    return settingsIntent.current !== intent && settingsVisible.current
  }

  function toggleSettings() {
    if (settingsLeaving.current || !settingsVisible.current) openSettings()
    else leaveSettings()
  }

  function openSetting(category: string, id?: string) {
    openSettings(category)
    setSettingTarget(id ?? null)
    if (sidebarResize.overlay) setSettingsSidebarOpen(false)
  }
  openUpdates.current = () => openSetting('hibi', 'install-update')

  function startWriting() {
    const focus = () => focusEditor()
    // Wait for a closing dialog to restore focus before moving it to the editor.
    if (!showWelcome) requestAnimationFrame(focus)
    else
      void applyDocumentOperation(
        () => window.hibi.newDocument(),
        true,
        true,
      ).then(focus)
  }

  function showIntroduction() {
    setSettingsOpen(false)
    setIntroductionOpen('manual')
  }

  function openFind() {
    if (!markdownDocument && mode === 'normal') setMode('side-by-side')
    showTitlebar()
    setPaletteOpen(false)
    if (findOpen) {
      const input =
        window.document.querySelector<HTMLInputElement>('.find-bar input')
      input?.focus()
      input?.select()
    }
    setSettingsOpen(false)
    setFindOpen(true)
  }

  const currentSession: WorkspaceSessionHost = {
    runtime: documentRuntime,
    views: editorViewRegistry,
    shell: {
      split: splitTabs,
      selectedMode,
      settings: { open: settingsOpen, category: settingsCategory },
      sidebar: { left: sidebarOpen, right: rightSidebarOpen, zen },
    },
    accept: acceptDocument,
    suspend(value) {
      sessionSuspended.current = value
      if (value) {
        setSavingTab(null)
        startBusy()
      } else endBusy()
    },
    settle: async () => {
      await Promise.all([
        savingCommand.current,
        pendingSave.current,
        focusQueue.current,
      ])
      return !focusUnsafe.current
    },
    autosaving: autosaveStatus.saving,
    error: setError,
  }
  const sessionHost = useRef(currentSession)
  sessionHost.current = currentSession
  const sessionRef = useRef<Promise<{
    bootstrap(initial: DocumentState): Promise<void>
    dispose(): void
  }> | null>(null)
  const { knownFlavors, manifests, enabledAddons } = useEditorAddons(
    addonHost,
    availableFlavors,
  )
  const sessionEnabled =
    window.hibiObsidianSession?.active || enabledAddons.has('obsidian')
  useEffect(() => {
    const bridge = window.hibiObsidianSession
    if (!bridge || !sessionEnabled) return
    const session = import('./workspace-session').then(
      ({ createWorkspaceSession }) =>
        createWorkspaceSession(
          bridge,
          () => sessionHost.current,
          (shell) => {
            replaceSplit(shell.split)
            setSelectedMode(shell.selectedMode)
            setSettingsOpen(shell.settings.open)
            setSettingsCategory(shell.settings.category)
            setSidebarOpen(shell.sidebar.left)
            setRightSidebarOpen(shell.sidebar.right)
            setZen(shell.sidebar.zen)
          },
        ),
    )
    sessionRef.current = session
    void session.catch((error: unknown) => setError(errorMessage(error)))
    return () => {
      void session.then((session) => session.dispose()).catch(() => {})
    }
  }, [sessionEnabled, setError, replaceSplit])
  useEffect(() => {
    let active = true
    startupMark('bootstrap-document-effect')
    window.hibi.bootstrap
      .document()
      .then(
        async ({ info, document, hotkeys, externalPending, introduction }) => {
          startupMark('bootstrap-document-result')
          if (active) {
            initialExternalPending.current = externalPending
            setIntroductionOpen(
              introduction && localStorage.getItem('introduction') === 'pending'
                ? 'automatic'
                : null,
            )
            void workspaceView.refresh().catch((error: unknown) => {
              if (active)
                setError(error instanceof Error ? error.message : String(error))
            })
            setInfo(info)
            // The session installer effect runs before this bootstrap effect.
            if (window.hibiObsidianSession?.pending)
              await (await sessionRef.current!).bootstrap(document)
            else acceptDocument(document)
            setHotkeys(hotkeys)
          }
        },
      )
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [acceptDocument, workspaceView, setError])

  // A file opened from outside takes over; the introduction stays pending for the next launch.
  useEffect(() => {
    if (introductionOpen !== 'automatic') return
    return window.hibi.onExternalDocuments(() => setIntroductionOpen(null))
  }, [introductionOpen])

  const documentLoaded = document !== null
  // biome-ignore lint/correctness/useExhaustiveDependencies: recovery uses live document refs; resubscribing on every render would restart the external-file drain.
  useEffect(() => {
    if (!documentLoaded) return
    let stopped = false
    let running = false
    let requested = initialExternalPending.current
    // Busy or behind a dialog, it runs once the operation ends or the dialog closes.
    const drain = async () => {
      if (stopped || running || !requested) return
      if (busyRef.current || dialogs.isOpen()) return
      requested = false
      running = true
      startBusy()
      // The startup folder can open here, so its vault prompt may open Settings first.
      const intent = settingsIntent.current
      try {
        const result = await window.hibi.openExternalDocuments()
        if (result.document) {
          await acceptOperationDocument(result.document, true)
          showDocument(intent)
          refreshWorkspaceView()
        }
        if (result.errors.length) setError(result.errors.join('\n'))
      } catch (error) {
        setError(
          error instanceof Error ? error.message : 'Could not open file.',
        )
      } finally {
        running = false
        endBusy()
        void drain()
      }
    }
    const unsubscribe = window.hibi.onExternalDocuments(() => {
      requested = true
      void drain()
    })
    // After a dialog closes, the action it was answered for starts first.
    const unsubscribeDialogs = dialogService.subscribe(() => setTimeout(drain))
    runWhenIdle.current = () => void drain()
    void drain()
    return () => {
      stopped = true
      runWhenIdle.current = undefined
      unsubscribeDialogs()
      unsubscribe()
    }
  }, [documentLoaded, dialogs, setError])

  // Text an earlier run left unsaved. Its dialog isn't part of the first load.
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening reads live refs.
  useEffect(() => {
    if (!documentLoaded) return
    void window.hibi
      .waitingRecovery()
      .then(async (waiting) => {
        if (!waiting.copies.length && !waiting.newer) return
        const { offerRecovery } = await import('./recovery-offer')
        await offerRecovery(waiting, {
          dialogs,
          toasts,
          tabsEnabled: currentDocument.current?.tabsEnabled ?? true,
          open: async (id) => {
            while (busyRef.current || dialogs.isOpen())
              await new Promise((resolve) => setTimeout(resolve, 100))
            return applyDocumentOperation(
              () => window.hibi.restoreRecovery(id),
              true,
              true,
            )
          },
          show: selectTab,
        })
      })
      .catch(setError)
  }, [documentLoaded])

  // biome-ignore lint/correctness/useExhaustiveDependencies: recovery reads live refs while this command handler must stay stable across renders.
  const performCommand = useCallback(
    async (command: DocumentCommand) => {
      if (command === 'undo' || command === 'redo') {
        // The view the user works in takes the step, as its keys do, and
        // scrolls to what it restores.
        const active = documentRuntime.captureDocument()
        const view = documentRuntime.captureActiveView()
        const surface =
          view && view.documentId === active?.documentId
            ? editorViewRegistry.surface(view)
            : null
        const editor = surface && sourceView(surface)
        return Boolean(
          editor
            ? runSourceHistory(editor, command)
            : documentRuntime.session()?.[command](),
        )
      }
      const saving = command === 'save' || command === 'saveAs'
      if (saving) saveCancellation.current = { canceled: false }
      const token = saving ? documentRuntime.beginSave() : null
      const expectedId = saving ? currentDocument.current?.id : undefined
      const source =
        saving &&
        window.document.activeElement
          ?.closest('.cm-editor')
          ?.querySelector<HTMLElement>('.cm-content')
      startBusy()
      setSavingTab(saving ? (currentDocument.current?.tabId ?? null) : null)
      setError('')
      const intent = settingsIntent.current
      try {
        const next = await (command === 'new'
          ? window.hibi.newDocument()
          : command === 'open'
            ? window.hibi.openDocument()
            : window.hibi.saveDocument(command === 'saveAs'))
        if (saving) saveCancellation.current.canceled = !next
        if (next) {
          if (saving && token)
            documentRuntime.acknowledgeSave(next, token, expectedId)
          else if (!('saveReceipt' in next))
            await acceptOperationDocument(
              next,
              command === 'new' || command === 'open',
            )
          if (command === 'new' || command === 'open') showDocument(intent)
          refreshWorkspaceView()
        }
        return Boolean(next)
      } catch (error) {
        setError(
          error instanceof Error
            ? error.message
            : 'Could not complete this file action.',
        )
        return false
      } finally {
        documentRuntime.endSave(token)
        if (source) flushSync(endBusy)
        else endBusy()
        setSavingTab(null)
        if (source)
          requestAnimationFrame(() => {
            const active = window.document.activeElement
            if (
              (!active ||
                active === window.document.body ||
                !active.isConnected) &&
              source.isConnected
            )
              source.focus()
          })
      }
    },
    [dialogs, setError, refreshWorkspaceView],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: waiting reads refs while this command handler must stay stable across renders.
  const runCommand = useCallback(
    function runCommand(command: DocumentCommand): Promise<boolean> {
      if (command === 'save' && savingCommand.current) {
        const cancellation = saveCancellation.current
        // Typing remains available during a save; later requests save its latest edits.
        pendingSave.current ??= savingCommand.current
          .catch(() => false)
          .then(() => {
            pendingSave.current = null
            if (cancellation.canceled) return false
            const document = documentRuntime.get()
            if (document?.canAutosave && !document.dirty) return true
            return runCommand('save')
          })
        return pendingSave.current
      }
      if (dialogs.isOpen()) return Promise.resolve(false)
      if (busyRef.current) {
        const forTab = waitsForOperation[command]
        return forTab === undefined
          ? Promise.resolve(false)
          : // Each new note or open asked for waits; a tab's command waits once.
            waitFor(
              forTab ? `run ${command}` : Symbol(),
              () => runCommand(command),
              false,
              forTab,
            )
      }
      const operation = performCommand(command)
      if (command === 'save' || command === 'saveAs') {
        savingCommand.current = operation
        const finished = () => {
          if (savingCommand.current === operation) savingCommand.current = null
        }
        void operation.then(finished, finished)
      }
      return operation
    },
    [performCommand, dialogs],
  )

  async function openFolder(recentId?: string): Promise<WorkspaceState | null> {
    if (busyRef.current) return null
    startBusy()
    setError('')
    const intent = settingsIntent.current
    try {
      const next = await (recentId
        ? window.hibi.openRecentWorkspace(recentId, false)
        : window.hibi.openWorkspace(false))
      if (next) {
        workspaceView.invalidate()
        refreshWorkspaceView()
        selectSidebarView('workspace')
        setWorkspaceRename(null)
        setSidebarOpen(true)
        setSettingsOpen(settingsOpenedSince(intent))
      }
      return next
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not open this workspace.',
      )
      return null
    } finally {
      endBusy()
    }
  }

  function openFileToRight(path: string, target?: WorkspaceTarget) {
    const shown = currentDocument.current
    const split = splitTabsRef.current
    const left = split?.left ?? shown?.tabId
    const choice = lastViewChoice.current
    return openFile(path, undefined, target, (next) => {
      if (!left) return
      // A file that takes the place of the empty left tab needs no second pane.
      if (next.tabId === left && left === shown?.tabId && next.id !== shown.id)
        return

      // A new pane inherits the view the user saw, including a later choice on that tab.
      const latest = lastViewChoice.current
      const visible =
        latest && latest !== choice && latest.tabId === shown?.tabId
          ? latest.view
          : mode
      const leftMode = split?.active === 'right' ? split.leftMode : visible
      const rightMode =
        split?.active === 'left' && split.right === next.tabId
          ? split.rightMode
          : visible
      showRightPane(left, next.tabId, leftMode, rightMode)
    })
  }

  async function openFile(
    path: string,
    owner?: string,
    target?: WorkspaceTarget,
    place?: (next: DocumentState) => void,
  ): Promise<boolean> {
    if (busyRef.current)
      return waitFor(
        'open-file',
        () => openFile(path, owner, target, place),
        false,
      )
    startBusy()
    setError('')
    const intent = settingsIntent.current
    try {
      const next = await window.hibi.openWorkspaceFile(path, target)
      if (next) {
        // Reopening can replace edits after the discard prompt, as Open… does.
        await acceptOperationDocument(next, true)
        place?.(next)
        const views = addonViews.snapshot()
        const selected = views.instances.find(
          (view) => view.id === views.activeTab,
        )
        if (!owner || selected?.definition.owner !== owner)
          addonViews.selectDocument()
        setSettingsOpen(settingsOpenedSince(intent))
        refreshWorkspaceView()
        if (sidebarResize.overlay) setSidebarOpen(false)
      }
      return !!next
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not open this file.',
      )
      return false
    } finally {
      endBusy()
    }
  }

  async function refreshFiles() {
    try {
      await window.hibi.refreshWorkspace(false)
      workspaceView.invalidate()
      refreshWorkspaceView()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not refresh this workspace.',
      )
    }
  }

  async function renameFile(name: string) {
    if (busyRef.current) return
    startBusy()
    setError('')
    try {
      await acceptOperationDocument(await window.hibi.renameDocument(name))
      workspaceView.invalidate()
      refreshWorkspaceView()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not rename this file.',
      )
    } finally {
      endBusy()
    }
  }

  useEffect(() =>
    window.hibi.onCommand((command) => addonHost.app.runAction(command)),
  )
  // Edit menu undo and redo. Editors cancel this event to run their session's
  // history, which the browser's own redo never reaches; other fields keep the
  // browser's undo and redo. Read-only editors take neither, as with their
  // shortcuts.
  useEffect(() =>
    window.hibi.onHistory((direction) => {
      const target = window.document.activeElement
      if (
        target instanceof HTMLElement &&
        target.hasAttribute('contenteditable')
      ) {
        const history = new InputEvent('beforeinput', {
          inputType: direction === 'undo' ? 'historyUndo' : 'historyRedo',
          bubbles: true,
          cancelable: true,
        })
        if (!target.isContentEditable || !target.dispatchEvent(history)) return
      }
      window.document.execCommand(direction)
    }),
  )
  useEffect(() => window.hibi.onOpenSettings(() => openSetting('hibi')))
  // hibi://addons/install?id= and /open?id= links; main has already validated the ID.
  useEffect(
    () =>
      window.hibi.onAddonGardenRequest(({ id, install }) =>
        setAddonRequests((queue) =>
          // ponytail: a burst of links beyond ten is dropped; raise the cap if people batch installs.
          queue.length < 10
            ? [...queue, { id, install, key: ++addonRequestKey.current }]
            : queue,
        ),
      ),
    // Subscribing drains main's pending links, so subscribe once.
    [],
  )
  const revealedAddonRequest = useRef(0)
  useEffect(() => {
    if (!addonRequest || revealedAddonRequest.current === addonRequest.key)
      return
    revealedAddonRequest.current = addonRequest.key
    openSetting(
      'addons',
      `${addonRequest.install ? 'garden' : 'addon'}-${addonRequest.id}`,
    )
  })
  useEffect(() =>
    window.hibi.onOpenRemote(() => {
      void openRemote()
    }),
  )

  useEffect(() => window.hibi.onNotice(setNotice), [setNotice])
  useEffect(
    () =>
      window.hibi.onFileDialog((open) => {
        fileDialogOpen.current = open
      }),
    [],
  )

  function updateMarkdown(
    markdown: string,
    historyGroup?: string,
    tabId?: string,
    viewId?: string,
  ) {
    try {
      documentRuntime.replace(markdown, 'visual', historyGroup, tabId, viewId)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      setResetEditor((value) => value + 1)
    }
  }

  async function runWorkspaceAction(
    action: WorkspaceAction,
  ): Promise<WorkspaceActionResult | null> {
    if (busyRef.current)
      throw new Error(
        'Another file operation is in progress. Wait for it to finish, then try again.',
      )
    startBusy()
    try {
      const result = await window.hibi.workspaceAction(action, false)
      if (result) {
        workspaceView.invalidate()
        await acceptOperationDocument(
          result.document,
          action.action === 'new-file',
        )
        refreshWorkspaceView()
        if (action.action === 'new-file') showDocument()
        if (action.action === 'new-file' || action.action === 'new-folder') {
          selectSidebarView('workspace')
          setSettingsOpen(false)
          setWorkspaceRename({
            id: result.path,
            value: result.path.split('/').at(-1) ?? '',
            selectExtension: action.action === 'new-file',
          })
        }
      }
      return result
    } finally {
      endBusy()
    }
  }

  async function attachMedia(
    files: File[] | null,
    tabId: string,
    side: PaneSide,
    prepare: PrepareMediaInsert,
  ): Promise<void> {
    if (busyRef.current || insertingMedia.current)
      return waitFor(
        // Each drop waits; a press of the picker waits once.
        files ? Symbol() : 'attach',
        () => attachMedia(files, tabId, side, prepare),
        undefined,
      )
    const target = currentDocument.current
    const split = splitTabsRef.current
    if (
      focusPending.current ||
      !target ||
      target.tabId !== tabId ||
      (split ? split[side] !== tabId || split.active !== side : side !== 'left')
    )
      return
    const insert = prepare()
    startBusy()
    let attachments: MediaAttachment[] | null = null
    try {
      const result = await window.hibi.attachMedia(files, target.revision)
      if (!result) return
      await acceptOperationDocument(result.document)
      refreshWorkspaceView()
      attachments = result.attachments
      insertingMedia.current = true
    } finally {
      // Restore editor editability before inserting at the captured selection.
      flushSync(endBusy)
    }
    // What waits, another drop among them, goes after these files are in the note.
    try {
      await insert(attachments)
    } finally {
      insertingMedia.current = false
      runWaiting()
    }
  }

  async function openDroppedFile(file: File) {
    if (busyRef.current || dialogs.isOpen()) return
    startBusy()
    const intent = settingsIntent.current
    try {
      const result = await window.hibi.openDroppedFile(file, false)
      if (result?.document) {
        if ('workspace' in result) workspaceView.invalidate()
        await acceptOperationDocument(result.document, true)
        showDocument(intent)
        refreshWorkspaceView()
        if ('workspace' in result) {
          selectSidebarView('workspace')
          setSettingsOpen(settingsOpenedSince(intent))
        }
      }
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not open the dropped file.',
      )
    } finally {
      endBusy()
    }
  }

  async function applyDocumentOperation(
    operation: () => Promise<DocumentState | null>,
    revealDocument = true,
    replaceLocal = false,
  ) {
    if (busyRef.current || dialogs.isOpen()) return
    startBusy()
    const intent = settingsIntent.current
    try {
      const next = await operation()
      if (!next) return
      await acceptOperationDocument(next, replaceLocal)
      refreshWorkspaceView()
      if (revealDocument) {
        showDocument(intent)
        if (settingsIntent.current === intent)
          settingsNavigation.current.forward = []
      }
      if (next.tabs.length === 0)
        requestAnimationFrame(() =>
          focusEditor({
            preventScroll: true,
          }),
        )
      return next.tabId
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not open this document.',
      )
    } finally {
      endBusy()
    }
  }

  function showRightPane(
    left: string,
    right: string,
    leftMode: ViewMode,
    rightMode = mode,
  ) {
    if (!tabOpen(left) || !tabOpen(right)) return
    replaceSplit({ left, right, active: 'right', leftMode, rightMode })
    setSelectedMode(rightMode)
    focusSplitSide.current = 'right'
  }

  async function splitDocumentTab(id: string) {
    const left = currentDocument.current?.tabId
    if (busyRef.current || !left || !tabOpen(left) || !tabOpen(id)) return
    if (left === id) {
      showRightPane(left, id, mode)
      return
    }
    startBusy()
    try {
      await focusRetainedTab(id)
      if (currentDocument.current?.tabId === id) showRightPane(left, id, mode)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      endBusy()
    }
  }

  async function focusRetainedTab(id: string) {
    const previous = currentDocument.current
    const expected = documentRuntime.get(id)
    if (!expected) throw new Error('This tab is no longer open.')
    // Never replace a retained source with an older main-process snapshot.
    const metadata = await window.hibi.focusDocumentTab(id, {
      contentVersion: expected.contentVersion,
      revision: expected.revision,
    })
    setFocusUnsafe(true)
    try {
      const retained = documentRuntime.focus(metadata)
      if (!retained)
        throw new Error('This pane changed while synchronizing. Try again.')
      acceptDocument(retained, true)
      setFocusUnsafe(false)
    } catch (error) {
      if (previous && previous.tabId !== id) {
        const restore = documentRuntime.get(previous.tabId)
        try {
          if (!restore) throw new Error('The previous tab closed.')
          await window.hibi.focusDocumentTab(previous.tabId, {
            contentVersion: restore.contentVersion,
            revision: restore.revision,
          })
          if (!documentRuntime.focus(restore))
            throw new Error('The previous pane changed during recovery.')
          setFocusUnsafe(false)
        } catch {
          throw new Error(
            'Could not restore document focus. Editing is paused to protect unsent changes.',
          )
        }
      }
      throw error
    }
  }

  async function retryDocumentFocus() {
    const id = currentDocument.current?.tabId
    if (!id) return false
    try {
      await focusRetainedTab(id)
      setError('')
      return true
    } catch {
      try {
        // The previous tab may have closed; preload flushes its journal first.
        acceptDocument(await window.hibi.getDocument())
        setFocusUnsafe(false)
        setError('')
        return true
      } catch (recoveryError) {
        setError(
          recoveryError instanceof Error
            ? recoveryError.message
            : String(recoveryError),
        )
        return false
      }
    } finally {
      endBusy()
    }
  }

  async function focusSplitTab(side: PaneSide) {
    const current = splitTabsRef.current
    if (
      !current ||
      (current.active === side &&
        !focusPending.current &&
        currentDocument.current?.tabId === current[side])
    )
      return
    if (busyRef.current && !focusPending.current) return
    const id = current[side]
    focusSplitSide.current = side
    replaceSplit({ ...current, active: side })
    setSelectedMode(side === 'left' ? current.leftMode : current.rightMode)
    updateFlavorStatus(
      paneFlavorStatus.current[side] ?? {
        label: 'markdown',
        unsupported: false,
      },
    )
    if (currentDocument.current?.tabId === id && !focusPending.current) return
    focusPending.current = true
    startBusy()
    const task = focusQueue.current.then(async () => {
      if (currentDocument.current?.tabId === id) return
      try {
        await focusRetainedTab(id)
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      }
    })
    focusQueue.current = task
    await task
    if (focusQueue.current === task) {
      focusPending.current = false
      endBusy()
      const latest = splitTabsRef.current
      const actual = currentDocument.current?.tabId
      if (
        latest &&
        actual &&
        (actual === latest.left || actual === latest.right) &&
        latest[latest.active] !== actual
      ) {
        const restored = actual === latest.left ? 'left' : 'right'
        replaceSplit({ ...latest, active: restored })
        setSelectedMode(
          restored === 'left' ? latest.leftMode : latest.rightMode,
        )
        focusSplitSide.current = null
      }
    }
  }

  async function closeSplit() {
    // Not when settled: replayed, it starts before what waits behind it.
    if (focusPending.current) await focusQueue.current
    const current = splitTabsRef.current
    if (!current) return
    if (focusUnsafe.current && !(await retryDocumentFocus())) return
    // A file operation, or what waited for the retry, goes first.
    if (busyRef.current) {
      wait('close-split', (go) => go && closeSplit())
      return
    }
    const active =
      current.left !== current.right &&
      currentDocument.current?.tabId === current.right
        ? 'right'
        : current.active
    if (active === 'right' && current.left !== current.right) {
      startBusy()
      try {
        await focusRetainedTab(current.left)
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
        return
      } finally {
        endBusy()
      }
    }
    setSelectedMode(current.leftMode)
    replaceSplit(null)
  }

  async function openRemote() {
    if (busyRef.current || dialogs.isOpen()) return
    const url = await dialogs.prompt({
      title: 'Open from URL',
      label: 'Markdown URL',
      placeholder: 'https://example.com/readme.md',
      description:
        'Paste a link to a Markdown file. Open it as a draft, then save it on your computer.',
      confirmLabel: 'Open',
    })
    if (url)
      await applyDocumentOperation(
        () => window.hibi.openRemoteDocument(url),
        true,
        true,
      )
  }

  async function openLink(
    href: string,
    tabId: string,
    side: PaneSide,
  ): Promise<void> {
    const { openWorkspaceLink } = await import('./workspace-subpath')
    return openWorkspaceLink(href, tabId, side, {
      busy: busyRef,
      split: splitTabsRef,
      focusPending,
      document: currentDocument,
      wait,
      focus: focusSplitTab,
      open: async (operation) => {
        await applyDocumentOperation(operation, true, true)
      },
      anchor: linkDestination.open,
      hashtags: enabledAddons.has('tags'),
      projections: addonHost.markdownExtensions,
    })
  }

  function navigateSettings(direction: 'back' | 'forward') {
    const history = settingsNavigation.current
    const from = direction === 'back' ? history.back : history.forward
    const to = direction === 'back' ? history.forward : history.back
    if (!settingsVisible.current && (direction === 'back' || !from.length))
      return false
    const destination = from.pop()
    if (destination) {
      to.push(history.current)
      // Addons can navigate twice before React commits the first page.
      history.current = destination
      settingsIntent.current++
      settingsVisible.current = destination.open
      settingsLeaving.current = false
      setSettingsCategory(destination.category)
      setSettingsOpen(destination.open)
      showTitlebar()
    } else if (direction === 'back') toggleSettings()
    return true
  }

  async function focusDocument(tabId: string) {
    if (!currentDocument.current?.tabs.some((tab) => tab.id === tabId))
      return false
    const intent = settingsIntent.current
    const split = splitTabsRef.current
    const side = split
      ? split.left === tabId && split.right === tabId
        ? split.active
        : split.left === tabId
          ? 'left'
          : split.right === tabId
            ? 'right'
            : null
      : null
    if (side) await focusSplitTab(side)
    else if (currentDocument.current.tabId !== tabId)
      await applyDocumentOperation(() => window.hibi.selectDocumentTab(tabId))
    if (currentDocument.current?.tabId !== tabId || settingsOpenedSince(intent))
      return false
    showDocument(intent)
    requestAnimationFrame(() => {
      if (
        currentDocument.current?.tabId !== tabId ||
        settingsOpenedSince(intent)
      )
        return
      focusEditor({
        preventScroll: true,
      })
    })
    return true
  }

  const tabOpen = (id: string) =>
    currentDocument.current?.tabs.some((tab) => tab.id === id)
  function selectTab(id: string, intent = settingsIntent.current): void {
    if (focusUnsafe.current) {
      if (id === currentDocument.current?.tabId) void retryDocumentFocus()
      return
    }
    if (busyRef.current) {
      wait('select', (go) => go && tabOpen(id) && selectTab(id, intent))
      return
    }
    addonViews.selectDocument()
    // Refs, since a waiting click runs after this render.
    const split = splitTabsRef.current
    if (split && (id === split.left || id === split.right)) {
      const side =
        id === split.left && id === split.right
          ? split.active
          : id === split.left
            ? 'left'
            : 'right'
      void focusSplitTab(side)
    } else if (id !== currentDocument.current?.tabId)
      void applyDocumentOperation(
        () => window.hibi.selectDocumentTab(id),
        settingsIntent.current === intent,
      )
  }

  // Like a note's tab, latest click wins; it runs while the addon tab is open.
  function selectAddonTab(id: string): void {
    if (busyRef.current) wait('select', (go) => go && selectAddonTab(id))
    else
      addonViews
        .snapshot()
        .instances.find((entry) => entry.id === id)
        ?.handle.show()
  }

  // A waiting close runs only while all of its tabs are still open.
  function closeTabs(ids: string[], preferred?: string): void {
    if (busyRef.current) {
      wait(`close ${ids}`, (go) => go && closeTabs(ids, preferred))
      return
    }
    if (ids.concat(preferred ?? []).every(tabOpen))
      void applyDocumentOperation(
        () => window.hibi.closeDocumentTabs(ids, preferred),
        false,
      )
  }

  // A key's move is worked out when it runs, so each press moves one place.
  function moveTab(id: string, before: string | null | 1 | -1): boolean {
    if (busyRef.current) {
      wait(Symbol(), (go) => go && moveTab(id, before))
      return false
    }
    const tabs = currentDocument.current?.tabs ?? []
    const index = tabs.findIndex((tab) => tab.id === id)
    if (index < 0) return false
    let beforeId: string | null
    if (before === -1) {
      const previous = tabs[index - 1]
      if (!previous) return false
      beforeId = previous.id
    } else if (before === 1) {
      if (index === tabs.length - 1) return false
      beforeId = tabs[index + 2]?.id ?? null
    } else {
      if (before && !tabOpen(before)) return false
      beforeId = before
    }
    void applyDocumentOperation(
      () => window.hibi.moveDocumentTab(id, beforeId),
      false,
    )
    return true
  }

  // Follows the tab strip order: document tabs, then addon tabs.
  function cycleTab(step: 1 | -1) {
    if (busyRef.current || settingsOpen || !document) return
    const ids = [
      ...document.tabs.map((tab) => tab.id),
      ...addonTabs.map((tab) => tab.id),
    ]
    const index = ids.indexOf(activeAddonTab?.id ?? document.tabId)
    if (index < 0 || ids.length < 2) return
    const id = ids[(index + step + ids.length) % ids.length]!
    const addon = addonTabs.find((tab) => tab.id === id)
    if (addon) addon.handle.show()
    // Leaving an addon tab hid the editor, so restore its focus too.
    else if (activeAddonTab) void focusDocument(id)
    else selectTab(id)
  }

  /** Restores a saved version History returned. */
  async function restoreChosen(chosen: HistoryResult) {
    if (!chosen.large) return chosen.restore(setError)
    const intent = settingsIntent.current
    startBusy()
    try {
      const next = await window.hibi.restoreVersion(chosen.version)
      if (!next) return
      await acceptOperationDocument(next, true)
      showDocument(intent)
    } catch (error) {
      setError(String(error))
    } finally {
      endBusy()
    }
  }
  function runAction(command: AppCommand) {
    if (dialogs.isOpen()) return
    if (command === 'palette') {
      openPalette()
      return
    }
    setPaletteOpen(false)
    if (command === 'back' || command === 'forward') {
      if (busyRef.current && dropWhileBusy()) return
      // Only document history has to wait for the file operation.
      if (navigateSettings(command)) return
    }
    const forTab = waitsForOperation[command]
    if (
      busyRef.current &&
      forTab !== undefined &&
      !(command === 'save' && savingCommand.current)
    ) {
      // A queued document shortcut must not navigate a newer Settings history.
      const intent = settingsIntent.current
      const history = command === 'back' || command === 'forward'
      wait(
        forTab ? command : Symbol(),
        (go) => {
          if (go && (!history || settingsIntent.current === intent))
            addonHost.app.runAction(command)
        },
        forTab,
      )
      return
    }
    switch (command) {
      case 'close-tab':
        if (activeAddonTab) activeAddonTab.handle.close()
        else if (document?.tabs.some((tab) => tab.id === document.tabId))
          void applyDocumentOperation(() =>
            window.hibi.closeDocumentTab(document.tabId),
          )
        break
      case 'back':
      case 'forward':
        void applyDocumentOperation(() => window.hibi.navigateDocument(command))
        break
      case 'previous-tab':
        cycleTab(-1)
        break
      case 'next-tab':
        cycleTab(1)
        break
      case 'history':
        void dialogs
          .open<HistoryResult>({
            title: 'History',
            size: 'wide',
            description:
              'Return to a saved version or to a point while you edited. Restoring is a step you can undo.',
            content: ({ close }) => (
              <Suspense fallback={<LoadingScreen />}>
                <History close={close} />
              </Suspense>
            ),
          })
          .result.then((chosen) => {
            if (!chosen) return
            // Chosen while a file operation runs, it follows that, in the
            // tab it was chosen in.
            if (busyRef.current)
              wait(
                'history-restore',
                (go) =>
                  go
                    ? restoreChosen(chosen)
                    : setError(
                        'The version wasn’t restored. Restore it again.',
                      ),
                true,
              )
            else void restoreChosen(chosen)
          })
        break
      case 'new':
      case 'open':
      case 'save':
      case 'saveAs':
        void addonHost.app.runCommand(command)
        break
      case 'open-workspace':
        void openFolder()
        break
      case 'export-pdf':
        void import('./pdf-export').then(({ exportPdf }) =>
          exportPdf(addonHost.markdownExtensions, toasts, setError),
        )
        break
      case 'import':
        void import('./ImportDialog').then(({ openImportDialog }) =>
          openImportDialog(dialogs, () => openSetting('workspace')),
        )
        break
      case 'find':
        openFind()
        break
      case 'settings':
        toggleSettings()
        break
      case 'focus-notifications': {
        const live = window.document.querySelectorAll(
          '.sonner .toast:not([data-closing="true"])',
        )
        live[live.length - 1]?.querySelector('button')?.focus()
        break
      }
      case 'normal':
      case 'side-by-side':
      case 'markdown':
        if (!availableViews.includes(command)) break
        showTitlebar()
        setSettingsOpen(false)
        setMode(command)
        break
      case 'toggle-titlebar':
        setHideTitlebar(!hideTitlebar)
        showTitlebar()
        break
      case 'toggle-sidebar':
        toggleSidebar()
        break
      case 'toggle-right-sidebar':
        toggleRightSidebar()
        break
      case 'toggle-zen':
        setZen(!zen)
        setSettingsOpen(false)
        showTitlebar()
        requestAnimationFrame(() => focusEditor())
        break
      case 'install-addon':
        void addonHost.install()
        break
    }
  }

  const [flavorStatus, setFlavorStatus] = useState<DocumentFlavorStatus>({
    label: 'markdown',
    unsupported: false,
  })
  const updateFlavorStatus = useCallback((next: DocumentFlavorStatus) => {
    setFlavorStatus((previous) =>
      previous.label === next.label && previous.unsupported === next.unsupported
        ? previous
        : next,
    )
  }, [])
  const paneFlavorStatus = useRef<
    Partial<Record<PaneSide, DocumentFlavorStatus>>
  >({})
  useEffect(() => {
    if (!splitLeftId || !splitRightId) return
    paneFlavorStatus.current = {}
  }, [splitLeftId, splitRightId])
  const activePane = useRef<PaneSide>('left')
  activePane.current = splitTabs?.active ?? 'left'
  const paneReports = useMemo(() => {
    const forSide = (side: PaneSide) => ({
      flavor: (status: DocumentFlavorStatus) => {
        paneFlavorStatus.current[side] = status
        if (activePane.current === side) updateFlavorStatus(status)
      },
      outline: (headings: OutlineHeading[]) => {
        if (activePane.current === side) setOutline(headings)
      },
      unavailable: (reason: string | null) => {
        if (activePane.current === side) setOutlineUnavailable(reason)
      },
      activeOutline: (id: string | null) => {
        if (activePane.current === side) setActiveOutline(id)
      },
    })
    return { left: forSide('left'), right: forSide('right') }
  }, [updateFlavorStatus])
  function changeFlavor(choice: FlavorChoice) {
    if (!document) return
    localStorage.setItem(`hibi:flavor:${document.id}`, JSON.stringify(choice))
    workspaceSyntaxEvents.publish()
    setFlavorOverride({ id: document.id, choice })
  }
  function openFlavors() {
    if (!markdownDocument) {
      openSetting(documentFormat ? 'formats' : 'addons')
      return
    }
    dialogs.open({
      title: 'Markdown flavor',
      description:
        'Choose which Markdown features this file uses. Automatic detection uses enabled addons.',
      content: () => (
        <FlavorPicker
          initial={flavorChoice}
          known={knownFlavors}
          onChange={changeFlavor}
          onEnable={(id) => addonHost.setEnabled(id, true)}
        />
      ),
    })
  }

  if (document) startupMark('document-available')
  if (markdownDocument && richEditor.error) throw richEditor.error
  if (addonHost.ready && needsFormatEditor && formatEditor.error)
    throw formatEditor.error
  if (!document && !failed) return <LoadingScreen full />
  startupMark('shell')
  if (addonHost.ready) {
    editorStarted.current = true
    startupMark('editing-capabilities')
  }

  const paletteCommands: PaletteCommand[] = []
  if (paletteOpen) {
    paletteCommands.push(
      ...actions
        .filter(
          ({ id, category }) =>
            id !== 'palette' &&
            !(category === 'file' && busy) &&
            (!isDocumentView(id) || availableViews.includes(id)),
        )
        .map(({ id, label, category }) => ({
          id,
          category,
          label:
            id === 'toggle-zen'
              ? zen
                ? 'Exit zen mode'
                : 'Enter zen mode'
              : id === 'settings' && settingsOpen
                ? 'Back to editor'
                : id === 'markdown' && !markdownDocument
                  ? 'Source view'
                  : id === 'toggle-titlebar'
                    ? hideTitlebar
                      ? 'Keep top bar visible'
                      : 'Hide top bar while typing'
                    : label,
          ...(id === 'history'
            ? { keywords: 'version versions saved undo' }
            : {}),
          shortcut: hotkeys[id],
          run: () => addonHost.app.runAction(id),
        })),
    )
    if (!busy)
      paletteCommands.push({
        id: 'workspace.recent',
        category: 'workspace',
        label: 'Open recent workspaces',
        children: (recentWorkspaces ?? []).map(({ id, path }) => ({
          id: `workspace.recent.${id}`,
          category: 'workspace',
          label: path.split(/[/\\]/).at(-1) ?? path,
          detail: path,
          run: () => void openFolder(id),
        })),
      })
    if (document?.tabs.length && !busy && !settingsOpen)
      paletteCommands.push({
        id: 'document.split-right',
        category: 'view',
        label: 'Split right',
        children: document.tabs.map((tab) => ({
          id: `document.split-right.${tab.id}`,
          category: 'view',
          label: tab.id === document.tabId ? document.name : tab.name,
          run: () => {
            addonViews.selectDocument()
            void splitDocumentTab(tab.id)
          },
        })),
      })
    paletteCommands.push(
      {
        id: 'submenu.sidebar',
        category: 'view',
        label: 'Show sidebar view',
        children: sidebarViews.map((view) => ({
          id: `sidebar.${view.id}`,
          category: 'view' as const,
          label: `Show ${view.label.toLowerCase()}${view.id === 'workspace' ? ' sidebar' : ''}`,
          run: () => {
            setSettingsOpen(false)
            selectSidebarView(
              view.id,
              undefined,
              addonHost.sidebarViews.find((entry) => entry.id === view.id)
                ?.side ?? 'left',
            )
          },
        })),
      },
      {
        id: 'app.introduction',
        category: 'app',
        label: 'Show introduction',
        keywords: 'welcome onboarding tour help',
        run: showIntroduction,
      },
      {
        id: 'submenu.shortcuts',
        category: 'settings',
        label: 'Edit keyboard shortcuts',
        children: actions.map(({ id, label }) => ({
          id: `shortcut.${id}`,
          category: 'settings' as const,
          label: `Shortcut: ${label}`,
          keywords: 'keyboard hotkeys rebind',
          run: () => openSetting('hotkeys', `hotkey-${id}`),
        })),
      },
      {
        id: 'submenu.flavors',
        category: 'edit',
        label: 'Markdown flavor',
        children: [
          {
            id: 'flavor.choose',
            category: 'edit',
            label: 'Change Markdown flavor…',
            run: openFlavors,
          },
          {
            id: 'flavor.auto',
            category: 'edit',
            label: 'Automatically detect Markdown flavor',
            run: () => changeFlavor(automaticFlavor),
          },
          {
            id: 'flavor.markdown',
            category: 'edit',
            label: 'Use plain Markdown flavor',
            run: () => changeFlavor({ dialect: 'markdown', syntax: [] }),
          },
          ...availableFlavors.map((flavor) => ({
            id: `flavor.${flavor.id}`,
            category: 'edit' as const,
            label: `Use ${flavor.name} flavor`,
            keywords: flavor.description,
            run: () =>
              changeFlavor(
                flavor.kind === 'dialect'
                  ? { ...flavorChoice, dialect: flavor.id }
                  : {
                      ...flavorChoice,
                      syntax: [
                        ...new Set([
                          ...(flavorChoice.syntax === 'auto'
                            ? availableFlavors
                                .filter((entry) => entry.kind === 'syntax')
                                .map((entry) => entry.id)
                            : flavorChoice.syntax),
                          flavor.id,
                        ]),
                      ],
                    },
              ),
          })),
        ],
      },
      ...settingsCategories.map(({ id, label }) => ({
        id: `settings.${id}`,
        category: 'settings' as const,
        label: id === 'licenses' ? label : `Open ${label} settings`,
        run: () => openSetting(id),
      })),
      ...registeredSettings.pages
        .filter((page) =>
          addonHost.states.some(
            (state) =>
              state.id === page.owner &&
              state.enabled &&
              !state.blockedBy?.length,
          ),
        )
        .map(({ id, label }) => ({
          id: `settings.${id}`,
          category: 'settings' as const,
          label: `Open ${label} settings`,
          run: () => openSetting(id),
        })),
      ...indexedSettings
        .filter((setting) => !setting.id.startsWith('addon-'))
        .map((setting) => ({
          id: `setting.${setting.id}`,
          category: 'settings' as const,
          label: setting.label,
          keywords: `${setting.category} ${setting.keywords}`,
          run: () => openSetting(setting.category, setting.id),
        })),
      ...addons.flatMap(({ manifest, Settings }) => {
        const enabled = addonHost.states.some(
          (state) => state.id === manifest.id && state.enabled,
        )
        return [
          ...(manifest.id === 'markdown'
            ? []
            : [
                {
                  id: `addon.toggle.${manifest.id}`,
                  category:
                    manifest.kind === 'theme'
                      ? ('themes' as const)
                      : ('extensions' as const),
                  label: `${enabled ? 'Disable' : 'Enable'} ${manifest.name}`,
                  keywords: `${manifest.id} ${manifest.description}`,
                  run: () => {
                    void addonHost.setEnabled(manifest.id, !enabled)
                  },
                },
              ]),
          ...(enabled && (Settings || manifest.fileExtensions?.length)
            ? [
                {
                  id: `addon.settings.${manifest.id}`,
                  category: 'settings' as const,
                  label: `${manifest.name} settings`,
                  keywords: manifest.description,
                  run: () => openSetting(`plugin-${manifest.id}`),
                },
              ]
            : []),
          ...(addonRegistry.isInstalled(manifest.id)
            ? [
                {
                  id: `addon.remove.${manifest.id}`,
                  category: 'extensions' as const,
                  label: `Remove ${manifest.name}`,
                  run: () => {
                    void addonHost.remove(manifest.id)
                  },
                },
              ]
            : []),
        ]
      }),
      {
        id: 'submenu.themes',
        category: 'themes',
        label: 'Choose colorscheme',
        children: themeSnapshot.schemes.map((scheme) => ({
          id: `theme.${scheme.id}`,
          category: 'themes' as const,
          label: scheme.name,
          keywords: `${scheme.appearance} ${scheme.author}`,
          run: () =>
            colorschemes.set({
              mode: scheme.appearance,
              [scheme.appearance]: scheme.id,
            }),
        })),
      },
      ...toolbarSnapshot.items
        .filter(
          (item) =>
            !item.disabled &&
            !item.hidden &&
            (!item.when ||
              (item.when === 'normal'
                ? mode !== 'markdown'
                : mode !== 'normal')),
        )
        .map((item) => ({
          id: `toolbar.${item.id}`,
          category: 'format' as const,
          label: item.label,
          run: (context?: CommandExecutionContext) => {
            void item.onClick(context ?? captureAddonCommandContext('palette'))
          },
        })),
      {
        id: 'toolbar.toggle',
        category: 'view',
        label: toolbarSnapshot.preferences.visible
          ? 'Hide toolbar'
          : 'Show toolbar',
        run: () =>
          toolbar.setPreferences({
            visible: !toolbarSnapshot.preferences.visible,
          }),
      },
      ...addonHost.commands.map((command) => ({
        id: command.id,
        label: command.label,
        category: 'addons' as const,
        keywords: command.keywords ?? '',
        run: (context?: CommandExecutionContext) => {
          void Promise.resolve()
            .then(() =>
              command.run(context ?? captureAddonCommandContext('palette')),
            )
            .catch((error) =>
              setError(
                error instanceof Error
                  ? error.message
                  : 'Could not run this command.',
              ),
            )
        },
      })),
    )

    if (workspace && !busy) {
      const create = async (action: 'new-file' | 'new-folder', path = '') => {
        await runWorkspaceAction({ action, path })
      }
      const run = (action: () => void | Promise<void>) => {
        void Promise.resolve()
          .then(action)
          .catch((error: unknown) => setError(String(error)))
      }
      paletteCommands.push(
        {
          id: 'workspace.new-file',
          category: 'file',
          label: 'New workspace file',
          run: () => run(() => create('new-file')),
        },
        {
          id: 'workspace.new-folder',
          category: 'file',
          label: 'New workspace folder',
          run: () => run(() => create('new-folder')),
        },
        {
          id: 'workspace.refresh',
          category: 'file',
          label: 'Refresh workspace',
          run: () => void refreshFiles(),
        },
      )
      if (workspace.activePath && document)
        paletteCommands.push(
          ...workspaceMenuItems(
            { path: workspace.activePath, name: document.name, kind: 'file' },
            {
              dialogs,
              onAction: runWorkspaceAction,
              create,
              rename(target) {
                setWorkspaceRename(target)
                selectSidebarView('workspace')
                setSettingsOpen(false)
              },
            },
          ).map((item) => ({
            id: `workspace.${item.id}`,
            category: 'file' as const,
            label: `${document.name}: ${item.label}`,
            run: () => run(item.onSelect),
          })),
        )
    }
    if (document && !busy)
      paletteCommands.push({
        id: 'document.rename',
        category: 'file',
        label: 'Rename document…',
        run: () => {
          void dialogs
            .prompt({
              title: 'Rename document',
              label: 'File name',
              defaultValue: document.name,
            })
            .then((name) => {
              if (name !== null) void renameFile(name)
            })
        },
      })
  }
  const renderPane = (side: PaneSide) => {
    const paneDocument = splitTabs
      ? documentRuntime.get(splitTabs[side])
      : document
    const active = !splitTabs || splitTabs.active === side
    const paneFormat = paneDocument
      ? documentFormats.get(paneDocument.name)
      : undefined
    const paneMarkdown =
      !paneDocument || documentFormats.isMarkdown(paneDocument.name)
    const PaneEditor = paneMarkdown
      ? richEditor.Component
      : formatEditor.Component
    const PaneAdapter = paneMarkdown ? richEditor.Adapter : formatEditor.Adapter
    const requestedMode = splitTabs
      ? side === 'left'
        ? splitTabs.leftMode
        : splitTabs.rightMode
      : mode
    const paneViews: readonly ViewMode[] = addonHost.sourceOnly
      ? ['markdown']
      : documentFormats.views(paneDocument?.name ?? 'untitled.md')
    const paneMode: ViewMode = documentView(paneViews, requestedMode)
    const paneChoice = splitFlavors?.[side].choice ?? flavorChoice
    const paneChosen = splitFlavors?.[side].selected ?? chosenFlavors
    const paneSourceName =
      paneFormat?.name ??
      addonHost.catalog.find((addon) =>
        addon.manifest.fileExtensions?.includes(
          documentExtension(paneDocument?.name ?? ''),
        ),
      )?.manifest.name ??
      'source'
    return (
      // biome-ignore lint/a11y/useAriaPropsSupportedByRole: tabpanel and region both support accessible names.
      <div
        className="editor-page"
        key={side}
        data-side={splitTabs ? side : undefined}
        data-active={active}
        id={active ? 'document-editor-panel' : 'split-document-editor-panel'}
        hidden={!!activeAddonTab}
        role={
          splitTabs
            ? 'region'
            : paneDocument?.tabsEnabled === false && addonTabs.length === 0
              ? 'region'
              : 'tabpanel'
        }
        aria-label={
          splitTabs
            ? `Editing ${paneDocument?.name ?? 'document'}`
            : paneDocument?.tabsEnabled === false && addonTabs.length === 0
              ? paneDocument.name
              : undefined
        }
        aria-labelledby={
          !splitTabs &&
          paneDocument &&
          (paneDocument.tabsEnabled || addonTabs.length > 0) &&
          !activeAddonTab
            ? `document-tab-${paneDocument.tabId}`
            : undefined
        }
        data-startup={!splitTabs && showWelcome}
        inert={!addonHost.ready}
        aria-busy={!addonHost.ready || addonHost.reloading}
        onPointerDown={(event) => {
          if (!splitTabs) return
          const target = event.target as Element
          if (target.closest('[aria-label="Close split"]')) return
          if (
            !busy &&
            event.button === 0 &&
            target.closest('.split-tab-heading')
          ) {
            // A later mousedown would blur the editor focused during the switch.
            event.preventDefault()
            if (active) focusEditorNow({ preventScroll: true })
            else
              window.document
                .querySelector<HTMLElement>('.document-tabs [role="tab"]:focus')
                ?.blur()
          }
          if (!active) void focusSplitTab(side)
        }}
        onFocusCapture={(event) => {
          if ((event.target as Element).closest('[aria-label="Close split"]'))
            return
          if (splitTabs && !active) void focusSplitTab(side)
        }}
      >
        {splitTabs && paneDocument && (
          <header className="split-tab-heading">
            <span>
              {paneDocument.name}
              {paneDocument.dirty ? ' •' : ''}
            </span>
            {side === 'right' && (
              <IconButton
                aria-label="Close split"
                title="Close split"
                onClick={() => void closeSplit()}
              >
                <X size={14} />
              </IconButton>
            )}
          </header>
        )}
        {(!editorStarted.current || !PaneEditor || !PaneAdapter) && (
          <LoadingScreen />
        )}
        {paneDocument && editorStarted.current && PaneEditor && PaneAdapter && (
          <Suspense fallback={<LoadingScreen />}>
            <PaneAdapter
              Component={PaneEditor}
              splitWasBusy={splitWasBusy}
              busy={busy}
              {...(splitTabs ? { viewId: side, focusSplitSide } : {})}
              focused={active}
              autoFocus={!splitTabs}
              markdown={paneMarkdown}
              knownFlavors={knownFlavors}
              chosenFlavors={paneChosen}
              flavorChoice={paneChoice}
              manifests={manifests}
              enabledAddons={enabledAddons}
              onFlavorStatus={paneReports[side].flavor}
              onOutline={paneReports[side].outline}
              onOutlineUnavailable={paneReports[side].unavailable}
              outlineActive={
                active &&
                !settingsOpen &&
                !zen &&
                ((sidebarOpen && sidebarView === 'outline') ||
                  (rightSidebarOpen && rightSidebarView === 'outline'))
              }
              onActiveOutline={paneReports[side].activeOutline}
              outlineTarget={active ? outlineTarget : null}
              takeLink={linkDestination.forPane(active, paneDocument)}
              document={paneDocument}
              format={paneFormat}
              formatName={paneSourceName}
              onAttach={(files, prepare) =>
                attachMedia(files, paneDocument.tabId, side, prepare)
              }
              onLink={(href) => void openLink(href, paneDocument.tabId, side)}
              flavors={paneChosen}
              sourceExtensions={addonHost.sourceExtensions}
              formattedExtensions={addonHost.formattedExtensions}
              documentRevision={paneDocument.revision}
              showLineNumbers={showLineNumbers}
              spellCheck={spellCheck}
              showMarkdownMarkers={showMarkdownMarkers}
              cursorSettings={cursorSettings}
              markdownExtensions={editorConfiguration.current.projections}
              key={`${paneDocument.tabId}-${paneDocument.revision}-${resetEditor}-${paneMarkdown ? 'markdown' : documentExtension(paneDocument.name)}`}
              onChange={(value, group) =>
                updateMarkdown(
                  value,
                  group,
                  paneDocument.tabId,
                  splitTabs ? side : undefined,
                )
              }
              mode={paneMode}
              disabled={
                (busy && savingTab !== paneDocument.tabId) ||
                !addonHost.ready ||
                addonHost.reloading
              }
              findOpen={findOpen && active && !settingsOpen}
              onCloseFind={() => setFindOpen(false)}
            />
          </Suspense>
        )}
        {!splitTabs &&
          showWelcome &&
          addonHost.ready &&
          (activeStartView ? (
            <section
              className="startup-placeholder addon-start-view"
              aria-label="Start writing"
            >
              <AddonViewContent entry={activeStartView} visible />
            </section>
          ) : (
            <StartupPlaceholder
              recent={recentWorkspaces}
              mode={mode}
              busy={busy}
              onOpen={(id) => void openFolder(id)}
              onOpenFile={() => void runCommand('open')}
              onOpenWorkspace={() => void openFolder()}
              onDismiss={startWriting}
            />
          ))}
        {!settingsOpen && active && (
          <StatusBar
            visibility={zen ? 'hidden' : statusBar}
            items={[
              {
                id: 'flavor',
                label: paneMarkdown ? flavorStatus.label : paneSourceName,
                tooltip: !paneMarkdown
                  ? `${paneSourceName} document · click for format settings`
                  : flavorStatus.unsupported
                    ? 'Some Markdown features are disabled. Choose a flavor or enable the addon.'
                    : `${paneChoice.dialect === 'auto' ? 'Detected' : 'Selected'} Markdown flavor · click to change`,
                onClick: openFlavors,
              },
              {
                id: 'autosave',
                ...autosaveStatus,
                onClick: () => openSetting('editor', 'autosave-enabled'),
              },
              ...addonHost.statusItems.filter(
                (item) =>
                  item.label &&
                  (item.when !== 'source' || mode !== 'normal') &&
                  (item.when !== 'normal' || mode === 'normal'),
              ),
            ]}
          />
        )}
      </div>
    )
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: OS file drops supplement the keyboard-accessible file menu.
    <div
      className="app"
      aria-busy={busy}
      style={
        {
          '--sidebar-width': `${sidebarResize.width}px`,
          '--right-sidebar-width': `${rightSidebarResize.width}px`,
        } as CSSProperties
      }
      data-platform={info?.platform}
      data-window-controls-hidden={info?.windowControlsHidden}
      data-screen={settingsOpen ? 'settings' : 'editor'}
      data-zen={zen && !settingsOpen}
      data-typing={typing && hideTitlebar}
      data-sidebar={sidebarOpen && !zen}
      data-right-sidebar={rightSidebarOpen && !zen && !settingsOpen}
      data-sidebar-overlay={sidebarResize.overlay}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDropCapture={(event) => {
        const files = Array.from(event.dataTransfer.files)
        if (!files.length) return
        if (
          !settingsOpen &&
          (event.target as HTMLElement).closest('.editor-panes') &&
          files.every(isMediaFile)
        )
          return
        event.preventDefault()
        event.stopPropagation()
        if (files.length !== 1)
          setError(
            'Drop one document or folder to open it. To attach several images or videos, drop them onto the editor.',
          )
        else void openDroppedFile(files[0]!)
      }}
      onInputCapture={(event) => noteTyping(event.target)}
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Escape' &&
          event.target instanceof HTMLInputElement &&
          event.target.closest('search') &&
          event.target.value
        )
          return
        if (
          (event.target as HTMLElement).closest(
            'dialog[open], .hotkey-recorder[aria-pressed="true"]',
          )
        )
          return
        if (
          (event.target as HTMLElement).closest(
            '.sidebar-slot[data-overlay="true"]',
          )
        )
          return
        if (
          event.key === 'Escape' &&
          sidebarResize.overlay &&
          (settingsOpen
            ? settingsSidebarOpen
            : (sidebarOpen || rightSidebarOpen) && !zen) &&
          !paletteOpen &&
          !dialogs.isOpen()
        ) {
          event.preventDefault()
          if (!settingsOpen && rightSidebarOpen) closeRightSidebar()
          else closeSidebar()
          return
        }
        if (
          event.key === 'Escape' &&
          findOpen &&
          !settingsOpen &&
          !paletteOpen
        ) {
          event.preventDefault()
          setFindOpen(false)
          return
        }
        if (
          event.key === 'Escape' &&
          settingsOpen &&
          !paletteOpen &&
          !dialogs.isOpen()
        ) {
          event.preventDefault()
          toggleSettings()
          return
        }
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          (event.key.length === 1 ||
            ['Enter', 'Backspace', 'Delete'].includes(event.key))
        )
          noteTyping(event.target)
      }}
      onPointerMove={(event) => {
        if (event.clientY <= 36) showTitlebar()
      }}
      onFocusCapture={(event) => {
        if (event.target.closest('.titlebar, .editor-toolbar')) showTitlebar()
      }}
    >
      {zen && !settingsOpen && (
        <div className="zen-bar">
          <IconButton
            aria-label="Exit zen mode"
            title="Exit zen mode"
            onClick={() => addonHost.app.runAction('toggle-zen')}
          >
            <Minimize2 size={16} aria-hidden />
          </IconButton>
        </div>
      )}
      <Titlebar
        busy={busy}
        sidebarView={sidebarView}
        sidebarViews={sidebarViews}
        onSidebarView={selectSidebarView}
        rightSidebarOpen={rightSidebarOpen}
        rightSidebarView={rightSidebarView}
        onRightSidebar={toggleRightSidebar}
        onRightSidebarView={(view) =>
          selectSidebarView(view, undefined, 'right')
        }
        onSelectTab={selectTab}
        onCloseTab={(id) => closeTabs([id])}
        onCloseTabs={closeTabs}
        onMoveTab={moveTab}
        paused={focusRecoveryNeeded}
        addonTabs={addonTabs}
        activeAddonTab={activeAddonTab?.id ?? null}
        onSelectAddonTab={selectAddonTab}
        onCloseAddonTab={(id) =>
          addonTabs.find((tab) => tab.id === id)?.handle.close()
        }
        splitTabs={splitTabs}
        sidebarOpen={settingsOpen ? settingsSidebarOpen : sidebarOpen}
        onSidebar={toggleSidebar}
        onSettings={toggleSettings}
        onBack={toggleSettings}
        sidebarOverlay={sidebarResize.overlay}
        hotkeys={hotkeys}
        platform={info?.platform ?? 'darwin'}
        document={document}
        settingsOpen={settingsOpen}
        mode={mode}
        availableViews={availableViews}
        onMode={(view) => addonHost.app.runAction(view)}
      />
      {paletteOpen && (
        // The frame takes keys at once; the rest of the palette loads into it.
        <PaletteFrame onClose={() => setPaletteOpen(false)}>
          {(frame) =>
            PaletteBody && (
              <PaletteBody
                frame={frame}
                platform={info?.platform ?? 'darwin'}
                commands={paletteCommands}
                captureContext={() => captureAddonCommandContext('palette')}
                onClose={() => setPaletteOpen(false)}
              />
            )
          }
        </PaletteFrame>
      )}
      {introductionOpen && (
        <Suspense fallback={null}>
          <Introduction
            platform={info?.platform ?? 'darwin'}
            hotkeys={hotkeys}
            defaultView={defaultView}
            onDefaultView={(view) => {
              setDefaultView(view)
              setMode(view)
            }}
            markdownMarkers={showMarkdownMarkers}
            onMarkdownMarkers={setShowMarkdownMarkers}
            spellCheck={spellCheck}
            onSpellCheck={setSpellCheck}
            tabsEnabled={document?.tabsEnabled !== false}
            tabsBusy={busy}
            onTabsEnabled={(enabled) =>
              void applyDocumentOperation(
                () => window.hibi.setTabsEnabled(enabled),
                false,
              )
            }
            addonStates={addonHost.states}
            onAddonEnabled={addonHost.setEnabled}
            onOpenWorkspace={async () => Boolean(await openFolder())}
            onOpenFile={() => runCommand('open')}
            onClose={(reason) => {
              localStorage.setItem('introduction', 'seen')
              setIntroductionOpen(null)
              if (reason === 'start') startWriting()
            }}
          />
        </Suspense>
      )}
      <WorkspaceSidebar
        overlay={sidebarResize.overlay}
        onDismiss={() => closeSidebar(false)}
        editing={workspaceRename}
        onEditing={setWorkspaceRename}
        dirty={document?.dirty ?? false}
        busy={busy}
        onAction={runWorkspaceAction}
        onError={(error) => setError(String(error))}
        resize={documentSidebarResize}
        open={
          sidebarOpen && !zen && !settingsOpen && sidebarView === 'workspace'
        }
        workspace={workspace}
        isCurrent={() => workspaceView.isCurrent(workspace)}
        onOpen={() => addonHost.app.runAction('open-workspace')}
        onFile={(path, target) => openFile(path, undefined, target)}
        {...(document?.tabsEnabled && document.tabs.length
          ? { onFileToRight: openFileToRight }
          : {})}
        platform={info?.platform ?? 'darwin'}
        tabs={document?.tabsEnabled !== false}
        onRefresh={() => void refreshFiles()}
        commands={addonHost.commands}
        captureCommandContext={captureFileCommandContext}
      />
      <WorkspacesSidebar
        overlay={sidebarResize.overlay}
        onDismiss={() => closeSidebar(false)}
        resize={documentSidebarResize}
        open={
          sidebarOpen && !zen && !settingsOpen && sidebarView === 'workspaces'
        }
        workspace={workspace}
        workspaces={knownWorkspaces}
        onOpen={(id) => void openFolder(id)}
        onError={(error) => setError(String(error))}
      />
      <OutlineSidebar
        overlay={sidebarResize.overlay}
        onDismiss={() => closeSidebar(false)}
        open={sidebarOpen && !zen && !settingsOpen && sidebarView === 'outline'}
        resize={documentSidebarResize}
        headings={outline}
        unavailable={outlineUnavailable}
        selected={activeOutline}
        onSelect={(id) => {
          if (sidebarResize.overlay) setSidebarOpen(false)
          setOutlineTarget((previous) => ({
            id,
            request: (previous?.request ?? 0) + 1,
          }))
        }}
      />
      {sidebarOpen && !zen && !settingsOpen && sidebarView === 'backlinks' && (
        <Suspense fallback={null}>
          <BacklinksSidebar
            overlay={sidebarResize.overlay}
            onDismiss={() => closeSidebar(false)}
            open
            resize={documentSidebarResize}
            workspace={workspace}
            revision={document?.contentVersion}
            hashtags={enabledAddons.has('tags')}
            projections={addonHost.markdownExtensions}
            onFile={(path) => void openFile(path)}
          />
        </Suspense>
      )}
      <AddonSidebar
        overlay={sidebarResize.overlay}
        onDismiss={() => closeSidebar(false)}
        view={activeAddonView}
        input={sidebarInput}
        open={sidebarOpen && !zen && !settingsOpen}
        resize={documentSidebarResize}
      />
      <MenuHost />
      <OutlineSidebar
        side="right"
        overlay={rightSidebarResize.overlay}
        onDismiss={closeRightSidebar}
        open={
          rightSidebarOpen &&
          !zen &&
          !settingsOpen &&
          rightSidebarView === 'outline'
        }
        resize={documentRightSidebarResize}
        headings={outline}
        unavailable={outlineUnavailable}
        selected={activeOutline}
        onSelect={(id) => {
          if (rightSidebarResize.overlay) setRightSidebarOpen(false)
          setOutlineTarget((previous) => ({
            id,
            request: (previous?.request ?? 0) + 1,
          }))
        }}
      />
      {rightSidebarOpen &&
        !zen &&
        !settingsOpen &&
        rightSidebarView === 'backlinks' && (
          <Suspense fallback={null}>
            <BacklinksSidebar
              side="right"
              overlay={rightSidebarResize.overlay}
              onDismiss={closeRightSidebar}
              open
              resize={documentRightSidebarResize}
              workspace={workspace}
              revision={document?.contentVersion}
              hashtags={enabledAddons.has('tags')}
              projections={addonHost.markdownExtensions}
              onFile={(path) => void openFile(path)}
            />
          </Suspense>
        )}
      <AddonSidebar
        side="right"
        overlay={rightSidebarResize.overlay}
        onDismiss={closeRightSidebar}
        view={activeRightAddonView}
        input={rightSidebarInput}
        open={rightSidebarOpen && !zen && !settingsOpen}
        empty={rightSidebarView === 'none'}
        resize={documentRightSidebarResize}
      />
      {(settingsLoaded || settingsOpen || paletteOpen) && (
        <Suspense fallback={settingsOpen ? <LoadingScreen full /> : null}>
          <SettingsScreen
            statusBar={statusBar}
            onStatusBar={setStatusBar}
            zen={zen}
            onZen={setZen}
            sidebarOpen={settingsSidebarOpen}
            overlay={sidebarResize.overlay}
            onSidebarClose={() => closeSidebar(true)}
            discover={paletteOpen}
            onBack={leaveSettings}
            onInstallAddon={addonHost.install}
            outdatedAddons={addonHost.outdated}
            addonRequest={addonRequest}
            onAddonRequestDone={(key) =>
              setAddonRequests((queue) =>
                queue.filter((request) => request.key !== key),
              )
            }
            onRemoveAddon={addonHost.remove}
            updatingAddons={addonHost.updating}
            selected={settingsCategory}
            settingTarget={settingTarget}
            onTargetShown={setSettingTarget}
            onCategory={(category) => {
              settingsIntent.current++
              settingsLeaving.current = false
              setSettingsCategory(category)
            }}
            onSetting={openSetting}
            onWorkspaceChanged={async () => {
              await applyDocumentOperation(
                () => window.hibi.getDocument(),
                false,
                true,
              )
            }}
            showLineNumbers={showLineNumbers}
            onShowLineNumbers={setShowLineNumbers}
            spellCheck={spellCheck}
            onSpellCheck={setSpellCheck}
            showMarkdownMarkers={showMarkdownMarkers}
            onShowMarkdownMarkers={setShowMarkdownMarkers}
            focusOutlines={focusOutlines}
            onFocusOutlines={setFocusOutlines}
            defaultView={defaultView}
            onDefaultView={(view) => {
              setDefaultView(view)
              setMode(view)
            }}
            cursorSettings={cursorSettings}
            onCursorSettings={setCursorSettings}
            resize={sidebarResize}
            addonStates={addonHost.states}
            onAddonEnabled={addonHost.setEnabled}
            open={settingsOpen}
            hotkeys={hotkeys}
            onHotkeys={setHotkeys}
            padding={padding}
            onPadding={setPadding}
            tabsEnabled={document?.tabsEnabled !== false}
            tabsBusy={busy}
            onTabsEnabled={(enabled) =>
              void applyDocumentOperation(
                () => window.hibi.setTabsEnabled(enabled),
                false,
              )
            }
            hideTitlebar={hideTitlebar}
            onHideTitlebar={(value) => {
              setHideTitlebar(value)
              showTitlebar()
            }}
            info={info}
            onShowIntroduction={showIntroduction}
          />
        </Suspense>
      )}
      <div
        className="editor-surface"
        aria-hidden={settingsOpen}
        inert={
          settingsOpen ||
          (sidebarResize.overlay && (sidebarOpen || rightSidebarOpen) && !zen)
        }
      >
        {!activeAddonTab && <EditorToolbar mode={mode} typing={typing} />}
        {!activeAddonTab &&
          (focusRecoveryNeeded || notifications.length > 0) && (
            <div className="view-notifications">
              {focusRecoveryNeeded && (
                <DocumentNotice
                  title="Could not restore document focus"
                  message="Editing is paused to protect unsent changes."
                  variant="warning"
                >
                  <Button onClick={() => void retryDocumentFocus()}>
                    Retry document focus
                  </Button>
                </DocumentNotice>
              )}
              {notifications.map(({ id, notification }) => (
                <DocumentNotice key={id} {...notification} />
              ))}
            </div>
          )}
        <div
          className="split-tab-pages"
          data-split={!!splitTabs && !activeAddonTab}
        >
          {(splitTabs ? (['left', 'right'] as const) : (['left'] as const)).map(
            renderPane,
          )}
        </div>
        {!activeAddonTab && (
          <TabSplitDrop
            disabled={busy}
            onSplit={(id) => void splitDocumentTab(id)}
          />
        )}
        <AddonTab hidden={settingsOpen} />
        <AddonPanel hidden={settingsOpen || zen || !!activeAddonTab} />
      </div>
      {failed && (
        <p role="alert">
          Could not connect to Hibi.{' '}
          <button type="button" onClick={() => location.reload()}>
            Retry
          </button>
        </p>
      )}
    </div>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('missing root element')
createRoot(root).render(
  <StrictMode>
    <RecoveryBoundary>
      <ToastProvider>
        <DialogProvider>
          <App />
        </DialogProvider>
      </ToastProvider>
    </RecoveryBoundary>
  </StrictMode>,
)
