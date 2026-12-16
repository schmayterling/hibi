import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serialize } from 'node:v8'
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from 'electron'
import { ADDON_CHANNELS } from '../addons/api'
import type { DesktopWorkspace } from '../addons/obsidian/desktop-native'
import { ABOUT_CHANNELS, SPONSOR_URL } from '../shared/about'
import {
  type AddonGardenRequest,
  parseAddonGardenLink,
} from '../shared/addon-directory'
import {
  ADDON_HOTKEY_CHANNELS,
  type AddonHotkeyRegistration,
} from '../shared/addon-hotkeys'
import { ADDON_STORAGE_CHANNELS } from '../shared/addon-storage'
import { ADDON_TRUST_CHANNELS } from '../shared/addon-trust'
import { ADDON_WINDOW_CHANNELS } from '../shared/addon-windows'
import { ANALYSIS_CHANNELS } from '../shared/analysis'
import { APP_ICON_CHANNELS } from '../shared/app-icon'
import { AUTOSAVE_PREFERENCES_CHANNEL } from '../shared/autosave-preferences'
import { BACKGROUND_CHANNELS, QUICK_NOTE_COMMAND } from '../shared/background'
import { CLIPBOARD_CHANNELS, MAX_CLIPBOARD_TEXT } from '../shared/clipboard'
import { APPEARANCE_CHANNEL } from '../shared/colorschemes'
import { DEPENDENCY_CHANNELS } from '../shared/dependencies'
import {
  ACCESSIBILITY_CHANNELS,
  APP_INFO_CHANNEL,
  type AppInfo,
  type AutosaveResult,
  BOOTSTRAP_CHANNELS,
  DOCUMENT_CHANNELS,
} from '../shared/desktop'
import { journalHead } from '../shared/document-checkpoint'
import { createCheckpointVerifier } from '../shared/document-checkpoint-stream'
import {
  createJournalReceiver,
  MAX_JOURNAL_INSERT_UNITS,
} from '../shared/document-journal'
import { ASSOCIATION_CHANNELS } from '../shared/file-associations'
import type { AddonId, WorkspaceTarget } from '../shared/foundation-contracts'
import {
  GLOBAL_SHORTCUT_CHANNELS,
  type GlobalShortcutInvocation,
} from '../shared/global-shortcuts'
import { HISTORY_CHANNELS } from '../shared/history'
import { HOST_CREDENTIAL_CHANNELS } from '../shared/host-credentials'
import { HOST_NETWORK_CHANNELS } from '../shared/host-network'
import { HOST_SELECTED_IO_CHANNELS } from '../shared/host-selected-io'
import {
  type AppCommand,
  accelerator,
  actions,
  HOTKEY_CHANNELS,
  shortcutFromEvent,
} from '../shared/hotkeys'
import { IMPORT_CHANNELS } from '../shared/imports'
import { MEDIA_CHANNELS } from '../shared/media'
import { NOTE_PLACE_CHANNELS } from '../shared/note-place'
import { OBSIDIAN_DESKTOP } from '../shared/obsidian-desktop'
import { RECOVERY_CHANNELS } from '../shared/recovery'
import { SELECTED_TEXT_CHANNELS } from '../shared/selected-text'
import { SIDELOAD_CHANNELS } from '../shared/sideload'
import { startupMark, startupSpan } from '../shared/startup'
import { TABLE_LAYOUT_CHANNELS } from '../shared/table-layout'
import { UI_CASE_CHANNEL } from '../shared/ui-case'
import { UNDO_HISTORY_CHANNELS } from '../shared/undo-history'
import { UPDATE_CHANNELS } from '../shared/updates'
import { WINDOW_CONTROLS_CHANNELS } from '../shared/window-controls'
import { WORKSPACE_CHANNELS } from '../shared/workspace'
import { WORKSPACE_SETTINGS_CHANNELS } from '../shared/workspace-settings'
import { followAccessibilitySupport } from './accessibility-support'
import { AddonHotkeys } from './addon-hotkeys'
import { createAddonStorage } from './addon-storage'
import {
  getAddonTrustSettings,
  setAddonTrustSettings,
  startAddonRevocations,
} from './addon-trust'
import {
  addonWindowOwners,
  addonWindowSender,
  closeAddonWindow,
  closeAddonWindows,
  focusAddonWindow,
  onAddonWindowClosed,
  openAddonWindow,
  refreshAddonWindowColors,
  releaseAddonWindows,
  sendAddonWindowStates,
} from './addon-windows'
import {
  applyAddonRevocations,
  currentAddonOwner,
  enableAddon,
  getAddonActivationGeneration,
  getAddonManifests,
  getAddonStartupNotices,
  getAddonStates,
  installAddon,
  installAddonSelection,
  installDirectoryAddon,
  installedAddonResources,
  invalidateAddonActivations,
  invokeAddon,
  isAddonActivationCurrent,
  loadAddons,
  readAddonDocumentation,
  removeAddon,
  runNativeGlobalShortcut,
  setAddonDeactivationHandler,
  setAddonStatesHandler,
  setAddonWindowOwners,
  stopNativeAddons,
  windowAddonName,
} from './addons'
import { analysisService } from './analysis'
import {
  appIconState,
  applyAppIcon,
  chooseAppIcon,
  loadAppIcon,
  resetAppIcon,
  saveAppIconMode,
} from './app-icon'
import {
  appearanceColors,
  loadAppearance,
  saveAppearance,
  titleBarColors,
} from './appearance'
import { fileHeldOpen, fileReadOnly } from './atomic-rename'
import { autosavePreferences } from './autosave-preferences'
import { BackgroundMode } from './background'
import {
  autosaveDocument,
  checkClosingTabs,
  closeDocumentTab,
  closeDocumentTabs,
  confirmDiscard,
  confirmDiscardAll,
  discardChanges,
  focusDocumentTab,
  getDocument,
  getDocumentForTab,
  getDocumentPath,
  getDocumentPathForTab,
  getDocumentSource,
  getDocumentSourceFor,
  getDocumentTabs,
  getOpenDocumentVersions,
  getSavedDocument,
  getUnsavedNotes,
  hasOpenDocumentPath,
  hasUnsavedDocuments,
  loadDocument,
  loadDocumentPreferences,
  moveDocumentTab,
  navigateDocument,
  newDocument,
  openDocument,
  openRecovered,
  renameDocument,
  restoreDocument,
  saveDocument,
  saveTargetDocument,
  selectDocumentTab,
  setTabsEnabled,
  updateDocument,
  updateDocumentEdited,
} from './document'
import { createDocumentTransfers } from './document-transfer'
import { isOpenableName } from './document-types'
import { sweepSiteScratch } from './export-scratch'
import { externalFileArguments } from './external-files'
import {
  fileOperationDialogOpened,
  fileOperationHasDialog,
  onFileOperationDialog,
  withinFileOperation,
} from './file-operation-dialog'
import { GlobalShortcuts } from './global-shortcuts'
import { listVersions, previewVersion, readVersionChunks } from './history'
import { HostCredentials } from './host-credentials'
import { HostNetwork } from './host-network'
import { HostSelectedIoService } from './host-selected-io'
import { hotkeys, loadHotkeys, saveHotkeys } from './hotkeys'
import {
  readDocumentImage,
  remoteImageRequestHeaders,
  withoutSetCookie,
} from './images'
import { cancelImport, runCancellableImport } from './import-cancellation'
import { listLicenses, readLicense } from './licenses'
import {
  formatDocumentLink,
  openDocumentLink,
  openExternalDocumentLink,
  openRemoteDocument,
} from './links'
import { LocalDiagnostics } from './local-diagnostics/runtime'
import { manualFetch } from './manual-fetch'
import { attachMedia } from './media'
import { notePlacesWritten, rememberNotePlace } from './note-places'
import { exportPdf, readPdfImage } from './pdf-export'
import { beginQuit, cancelQuit, quitting } from './quit'
import {
  getKnownWorkspaces,
  getRecentWorkspaces,
  observeKnownWorkspaces,
  setKnownWorkspace,
} from './recent-workspaces'
import {
  discardRecovery,
  dismissRecovery,
  flushRecoveryJournal,
  previewRecoverySettings,
  recoveryChanged,
  recoveryOpened,
  recoverySettings,
  recoverySettled,
  recoveryText,
  recoveryWritten,
  setRecoverySettings,
  startRecoveryJournal,
  waitingCopy,
  waitingRecovery,
} from './recovery-journal'
import { refreshRemoteImage, remoteImageResponse } from './remote-images'
import {
  CONTENT_SECURITY_POLICY,
  isTrustedRendererUrl,
  resolveAssetPath,
} from './security'
import { SelectedTextService } from './selected-text'
import {
  cancelPackageInstall,
  installedAddons,
  installedAsset,
  openAddonsFolder,
  outdatedAddons,
} from './sideload'
import { getUiCase, loadUiCase, saveUiCase } from './ui-case'
import {
  acceptUndoHistoryFlushed,
  clearUndoHistory,
  flushUndoHistory,
  keepsUndoHistory,
  pruneUndoHistory,
  readUndoHistory,
  relocateUndoHistory,
  removeUndoHistory,
  setKeepUndoHistory,
  storeUndoHistory,
  undoHistoryWritten,
} from './undo-history'
import {
  cancelUpdateInstall,
  checkForUpdates,
  downloadUpdate,
  finishUpdateInstall,
  getUpdateState,
  installUpdate,
  loadUpdates,
  onUpdateInstallFailure,
  setUpdateChannel,
  setUpdateCheckFrequency,
  setUpdateStartupCheck,
  startUpdateChecks,
} from './updates'
import {
  getHideWindowControls,
  loadWindowControls,
  saveHideWindowControls,
  windowControlsHidden,
} from './window-controls'
import { createBrowserWindow } from './window-creation'
import {
  cancelWorkspaceSelection,
  currentWorkspaceTarget,
  deleteKnownWorkspace,
  documentFileChanged,
  getWorkspace,
  getWorkspaceHeader,
  indexWorkspace,
  isCurrentWorkspaceTarget,
  listWorkspaceEntryPage,
  observeWorkspace,
  openRecentWorkspace,
  openWorkspace,
  openWorkspaceFile,
  readWorkspaceViewPage,
  refreshWorkspace,
  snapshotWorkspace,
  subscribeWorkspaceChanges,
  workspaceChangeSnapshot,
  workspaceRelativePath,
  workspaceRoot,
} from './workspace'
import {
  revealWorkspaceEntry,
  workspaceAction,
  workspaceClipboardPaths,
} from './workspace-actions'
import {
  createWorkspaceBinary,
  createWorkspaceText,
  readWorkspaceBinary,
  readWorkspaceText,
  renameWorkspaceFile,
  trashWorkspaceFile,
  updateWorkspaceText,
} from './workspace-files'
import {
  readTableLayout,
  renameWithTableLayout,
  writeTableLayout,
} from './workspace-layout'
import {
  documentMedia,
  openDroppedFile,
  readDocumentMedia,
  serveDocumentMedia,
} from './workspace-media'
import {
  getWorkspaceSettings,
  openStartupWorkspace,
  startupWorkspacePending,
  updateWorkspaceSettings,
} from './workspace-settings'

const localDiagnostics = new LocalDiagnostics()
startupMark('main-entry')
app.setName('hibi')
// Let held Vim motions repeat instead of opening macOS's accent picker.
if (process.platform === 'darwin')
  systemPreferences.setUserDefault('ApplePressAndHoldEnabled', 'boolean', false)
app.enableSandbox()
// Quit waits for Chromium to finish creating two web-only sqlite stores, and a
// busy disk can stall that indefinitely: bounce-tracking mitigation (DIPS) and
// sites' declared reliability reports (DeclarativePerformanceObserver; the
// script PerformanceObserver API is separate). Chromium deletes a DIPS file an
// older profile kept. Keep any features already disabled on the command line.
app.commandLine.appendSwitch(
  'disable-features',
  [
    app.commandLine.getSwitchValue('disable-features'),
    'DIPS',
    'DeclarativePerformanceObserver',
  ]
    .filter(Boolean)
    .join(','),
)
const testing = !app.isPackaged && app.commandLine.hasSwitch('hibi-test')
const foundationsIpcBenchmark =
  testing && process.env.HIBI_FOUNDATIONS_IPC_BENCH === '1'
    ? (() => {
        const invokes = new Map<
          string,
          {
            calls: number
            requestBytesEstimate: number
            responseBytesEstimate: number
            failedCalls: number
            unavailableEstimates: number
          }
        >()
        const sends = new Map<
          string,
          {
            calls: number
            payloadBytesEstimate: number
            unavailableEstimates: number
          }
        >()
        const estimate = (value: unknown) => {
          try {
            return serialize(value).byteLength
          } catch {
            return null
          }
        }
        const invoke = (channel: string) => {
          let count = invokes.get(channel)
          if (!count) {
            count = {
              calls: 0,
              requestBytesEstimate: 0,
              responseBytesEstimate: 0,
              failedCalls: 0,
              unavailableEstimates: 0,
            }
            invokes.set(channel, count)
          }
          return count
        }
        const snapshot = () => ({
          invokes: Object.fromEntries(
            [...invokes].map(([channel, count]) => [channel, { ...count }]),
          ),
          sends: Object.fromEntries(
            [...sends].map(([channel, count]) => [channel, { ...count }]),
          ),
        })
        Object.assign(globalThis, {
          __hibiFoundationsIpcBenchmark: { snapshot },
        })
        return {
          request(channel: string, payload: unknown[]) {
            const count = invoke(channel)
            count.calls++
            const bytes = estimate(payload)
            if (bytes === null) count.unavailableEstimates++
            else count.requestBytesEstimate += bytes
          },
          response(channel: string, payload: unknown) {
            const count = invoke(channel)
            const bytes = estimate(payload)
            if (bytes === null) count.unavailableEstimates++
            else count.responseBytesEstimate += bytes
          },
          failed(channel: string) {
            invoke(channel).failedCalls++
          },
          send(channel: string, payload: unknown) {
            let count = sends.get(channel)
            if (!count) {
              count = {
                calls: 0,
                payloadBytesEstimate: 0,
                unavailableEstimates: 0,
              }
              sends.set(channel, count)
            }
            count.calls++
            const bytes = estimate([payload])
            if (bytes === null) count.unavailableEstimates++
            else count.payloadBytesEstimate += bytes
          },
        }
      })()
    : null
if (testing)
  app.on('web-contents-created', (_event, contents) =>
    contents.setAudioMuted(true),
  )
if (testing && process.platform === 'darwin')
  app.setActivationPolicy('accessory')
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'hibi-analysis',
    privileges: { standard: true, secure: true, corsEnabled: true },
  },
  { scheme: 'hibi-print', privileges: { standard: true, secure: true } },
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
])

// Keep development and test profiles separate from installed app data.
if (!app.isPackaged) {
  const testProfile = app.commandLine.getSwitchValue('user-data-dir')
  app.setPath(
    'userData',
    testProfile
      ? resolve(testProfile)
      : join(app.getPath('appData'), 'hibi-dev'),
  )
}

const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const rendererUrl = devUrl ? new URL(devUrl).href : 'app://hibi/'
const rendererRoot = join(import.meta.dirname, '../renderer')
let mainWindow: BrowserWindow | null = null
const accessibility = followAccessibilitySupport(
  () => app.isAccessibilitySupportEnabled(),
  (enabled) =>
    mainWindow?.webContents.send(ACCESSIBILITY_CHANNELS.changed, enabled),
)
let networkWindowKey: object = {}
const addonStorage = createAddonStorage(
  join(app.getPath('userData'), 'addon-storage'),
  isCurrentWorkspaceTarget,
  isAddonActivationCurrent,
)
const selectedText = new SelectedTextService(currentAddonOwner)
const selectedIo = new HostSelectedIoService(currentAddonOwner, {
  isOpenDocument: hasOpenDocumentPath,
})
async function askNetworkGrant(
  windowKey: object,
  signal: AbortSignal,
  message: string,
  detail: string,
) {
  const window = mainWindow
  if (
    !window ||
    window.isDestroyed() ||
    windowKey !== networkWindowKey ||
    signal.aborted
  )
    return false
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      buttons: ['Cancel', 'Allow once'],
      defaultId: 0,
      cancelId: 0,
      message,
      detail,
    })
    return (
      response === 1 &&
      !signal.aborted &&
      windowKey === networkWindowKey &&
      !window.isDestroyed()
    )
  } catch {
    return false
  }
}
const hostNetwork = new HostNetwork({
  currentOwner: currentAddonOwner,
  declaredOrigins: (id) =>
    getAddonManifests().find((manifest) => manifest.id === id)?.network
      ?.origins ?? [],
  userAgent: `Hibi/${app.getVersion()} (https://github.com/schmayterling/hibi)`,
  isWindowLive: (key) =>
    key === networkWindowKey &&
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed(),
  grantDestination: (grant, signal) =>
    askNetworkGrant(
      grant.windowKey,
      signal,
      grant.operation === 'post-utf8'
        ? `Allow ${grant.addonId} to upload data to this HTTPS URL?`
        : grant.credentialKey
          ? `Allow ${grant.addonId} to use a stored credential for this HTTPS URL?`
          : `Allow ${grant.addonId} to read this HTTPS URL?`,
      grant.operation === 'post-utf8'
        ? `${grant.url}\nUpload: ${grant.bodyBytes} UTF-8 bytes\nCredential: ${grant.credentialKey ? `${grant.credentialKey} (bearer token)` : 'None'}\n\nOnly this POST request is allowed. Redirects and retries are not allowed.`
        : grant.credentialKey
          ? `${grant.url}\nCredential: ${grant.credentialKey} (bearer token)\n\nOnly this GET request is allowed. Credentials are not sent to redirects.`
          : `${grant.url}\n\nOnly this GET request is allowed. Redirects ask again.`,
    ),
  grantPrivateAddress: (grant, signal) =>
    askNetworkGrant(
      grant.windowKey,
      signal,
      `Allow ${grant.addonId} to contact a local or private address?`,
      `${grant.url}\nAddress: ${grant.address}${grant.credentialKey ? `\nCredential: ${grant.credentialKey} (bearer token)` : ''}\n\nOnly this ${grant.operation === 'post-utf8' ? 'POST' : 'GET'} request is allowed.`,
    ),
  applyCredential: (owner, windowKey, key, apply) =>
    hostCredentials.applyForApprovedRequest(owner, windowKey, key, apply),
})
const hostCredentials = new HostCredentials({
  directory: join(app.getPath('userData'), 'addon-credentials'),
  storage: safeStorage,
  currentOwner: currentAddonOwner,
  isWindowLive: (key) =>
    key === networkWindowKey &&
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed(),
})
setAddonDeactivationHandler(async (id, generation) => {
  const owner = {
    addonId: id as AddonId,
    activationGeneration: generation,
  }
  analysisService.cancel(id)
  hostNetwork.stopOwner(owner)
  hostCredentials.stopOwner(owner)
  selectedText.revokeAddon(id)
  selectedIo.revokeAddon(id)
  closeAddonWindows(id)
  await addonStorage.clearSession(id)
})
let desktopWorkspace: DesktopWorkspace | undefined
let desktopWorkspaceReady: Promise<DesktopWorkspace> | undefined
setAddonStatesHandler((states) => {
  sendAddonWindowStates(states)
  if (
    desktopWorkspace ||
    states.some((state) => state.id === 'obsidian' && state.enabled)
  )
    void ensureDesktopWorkspace()
      .then((workspace) => workspace.request())
      .catch(console.error)
})
setAddonWindowOwners(addonWindowOwners)
addonStorage.subscribe((change) => {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(ADDON_STORAGE_CHANNELS.changed, change)
})
function resetAddonSessions(): void {
  const obsidianActive = getAddonActivationGeneration('obsidian') !== null
  invalidateAddonActivations()
  if (obsidianActive)
    void import('../addons/obsidian/api/network/capabilities')
      .then(({ revokeStalePluginRequestCapabilities }) =>
        revokeStalePluginRequestCapabilities(),
      )
      .catch(console.error)
  hostNetwork.stopWindow(networkWindowKey)
  hostCredentials.stopWindow(networkWindowKey)
  networkWindowKey = {}
  selectedText.clear()
  selectedIo.clear()
  void addonStorage.clearAllSessions().catch((error: unknown) => {
    console.error('Could not clear addon sessions:', error)
  })
}

let fileOperation: Promise<unknown> | null = null
const pendingFileOperations = new Set<Promise<void>>()
let closing: 'switching' | 'flushing' | 'committed' | null = null
let closeAfterSwitch = false
let windowControlsRestartRequested = false
let recordingHotkey = false
const globalShortcuts = new GlobalShortcuts(globalShortcut)
const addonHotkeys = new AddonHotkeys(
  join(app.getPath('userData'), 'addon-hotkeys.json'),
  process.platform,
  hotkeys,
)
let backgroundSettingsReady = false
let pendingBackgroundSettings = false
function deliverBackgroundSettings() {
  if (!backgroundSettingsReady || !pendingBackgroundSettings || !mainWindow)
    return
  pendingBackgroundSettings = false
  mainWindow.webContents.send(BACKGROUND_CHANNELS.settings)
}
const background = new BackgroundMode({
  open: showMainWindow,
  settings: () => {
    pendingBackgroundSettings = true
    showMainWindow()
    deliverBackgroundSettings()
  },
  hasQuickNote: () => !!addonHotkeys.command(QUICK_NOTE_COMMAND),
  quickNote: () => {
    const command = addonHotkeys.command(QUICK_NOTE_COMMAND)
    if (!command) return
    // Quick note opens its own capture window; the main window stays hidden.
    mainWindow?.webContents.send(ADDON_HOTKEY_CHANNELS.invoke, command)
  },
})
function syncAddonCommands(
  event: IpcMainInvokeEvent,
  bindingsChanged: boolean,
) {
  const bindings = addonHotkeys.bindings()
  if (bindingsChanged) {
    installMenu()
    event.sender.send(ADDON_HOTKEY_CHANNELS.changed, bindings)
  } else background.refresh()
  return bindings
}
let addonHotkeysLoading: Promise<void> | null = null
const loadAddonHotkeys = () => {
  if (!addonHotkeysLoading) {
    addonHotkeys.setCoreHotkeys(hotkeys)
    addonHotkeysLoading = addonHotkeys.load()
  }
  return addonHotkeysLoading
}
let pendingGlobalShortcut: { id: string; accelerator: string } | null = null
const externalFiles: string[] = []
const gardenRequests: AddonGardenRequest[] = []
const earlyObsidianLinks: { value: string; receivedAt: number }[] = []
let addonPreferencesLoaded = false
function queueObsidianOsLink(value: string, receivedAt: number) {
  const generation = getAddonActivationGeneration('obsidian')
  if (generation === null) return
  void import('../addons/obsidian/api/protocol/native').then(
    ({ queueObsidianProtocol }) => {
      if (
        queueObsidianProtocol(
          value,
          () => getAddonActivationGeneration('obsidian') === generation,
          receivedAt,
        ) &&
        app.isReady()
      )
        showMainWindow()
    },
  )
}
function queueAddonLinks(values: readonly string[]) {
  for (const value of values) {
    if (/^hibi:\/\/obsidian\//i.test(value)) {
      const receivedAt = Date.now()
      if (addonPreferencesLoaded) queueObsidianOsLink(value, receivedAt)
      else {
        if (earlyObsidianLinks.length === 32) earlyObsidianLinks.shift()
        earlyObsidianLinks.push({ value, receivedAt })
      }
      continue
    }
    const request = parseAddonGardenLink(value)
    if (!request) continue
    if (
      !gardenRequests.some(
        (pending) =>
          pending.id === request.id && pending.install === request.install,
      )
    ) {
      if (gardenRequests.length === 8) gardenRequests.shift()
      gardenRequests.push(request)
    }
    if (app.isReady()) {
      showMainWindow()
      mainWindow?.webContents.send(SIDELOAD_CHANNELS.gardenPending)
    }
  }
}
app.on('open-url', (event, value) => {
  event.preventDefault()
  queueAddonLinks([value])
})
function showMainWindow() {
  if (!mainWindow) createWindow()
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (testing) mainWindow.showInactive()
  else {
    mainWindow.show()
    mainWindow.focus()
  }
}
function queueExternalFiles(paths: string[]) {
  for (const path of paths) {
    if (!externalFiles.includes(path)) externalFiles.push(path)
  }
  if (!mainWindow) createWindow()
  mainWindow?.webContents.send(DOCUMENT_CHANNELS.externalPending)
  if (!testing && mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}
// Finder can deliver these before app.whenReady(). Keep them until the renderer asks.
app.on('open-file', (event, path) => {
  event.preventDefault()
  queueExternalFiles([path])
})
app.on('before-quit', () => {
  beginQuit()
  // With no main window to confirm, kept-alive addon windows must not block quitting.
  if (!mainWindow) releaseAddonWindows()
})
app.once('quit', () => {
  if (windowControlsRestartRequested) app.relaunch()
})
let devRestartRequested = false
function cancelDevRestart() {
  if (!devRestartRequested) return
  devRestartRequested = false
  process.send?.('hibi:dev-restart-cancelled')
}
if (process.env.NODE_ENV_ELECTRON_VITE === 'development')
  process.on('message', (message: unknown) => {
    if (message === 'hibi:dev-restart') {
      devRestartRequested = true
      process.send?.('hibi:dev-restart-accepted')
      app.quit()
    }
  })
let nativeStopping: Promise<void> | undefined
let nativeStopped = false
app.on('will-quit', (event) => {
  if (!nativeStopped) {
    event.preventDefault()
    if (nativeStopping) return
    nativeStopping = stopNativeAddons()
      .catch(console.error)
      .finally(() => {
        nativeStopped = true
        // Resume after Electron unwinds the prevented will-quit event.
        setImmediate(() => app.quit())
      })
    return
  }
  globalShortcuts.clear()
  background.dispose()
})

const openOwnedAddonWindow = (addonId: string, options: unknown) =>
  openAddonWindow(addonId, windowAddonName(addonId), options)

function invokeGlobalShortcut(invocation: GlobalShortcutInvocation) {
  // Native handlers can open their own window, so the main window stays put.
  void runNativeGlobalShortcut(invocation.id, openOwnedAddonWindow).then(
    (handled) => {
      if (!handled) showGlobalShortcut(invocation)
    },
    (error: unknown) => console.error('global shortcut failed:', error),
  )
}

function showGlobalShortcut(invocation: GlobalShortcutInvocation) {
  const { id, token } = invocation
  const openingWindow = !mainWindow
  if (openingWindow) {
    const registration = globalShortcuts.get(id)
    if (registration?.token !== token) return
    pendingGlobalShortcut = { id, accelerator: registration.accelerator }
    createWindow()
  }
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  if (
    !openingWindow &&
    pendingGlobalShortcut?.id !== id &&
    !mainWindow.webContents.isLoadingMainFrame()
  )
    mainWindow.webContents.send(GLOBAL_SHORTCUT_CHANNELS.invoked, invocation)
}

function trustedWindow(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
): BrowserWindow {
  if (
    !mainWindow ||
    (event.sender !== mainWindow.webContents &&
      event.sender !== desktopWorkspace?.previousWindow?.webContents) ||
    event.senderFrame !== event.sender.mainFrame ||
    !isTrustedRendererUrl(event.senderFrame.url, rendererUrl)
  ) {
    throw new Error('untrusted ipc sender')
  }
  return BrowserWindow.fromWebContents(event.sender) ?? mainWindow
}

function editingWindow(event: IpcMainInvokeEvent) {
  const window = trustedWindow(event)
  if (closing === 'committed')
    throw new Error('This window is closing and can no longer accept edits.')
  return window
}

const addonFileUnavailable = () =>
  ({
    ok: false,
    code: 'disposed',
    message: 'This addon is no longer active.',
  }) as const
function fileOwner(owner: unknown) {
  if (typeof owner !== 'string') return null
  const generation = getAddonActivationGeneration(owner)
  return generation === null ? null : { id: owner, generation }
}
function readAddonFile<T>(
  event: IpcMainInvokeEvent,
  owner: unknown,
  read: () => Promise<T>,
) {
  const activation = fileOwner(owner)
  if (!activation) return addonFileUnavailable()
  return readAfterFileOperation(event, async () => {
    const result = await read()
    return isAddonActivationCurrent(activation.id, activation.generation)
      ? result
      : addonFileUnavailable()
  })
}

function mutateAddonFile<T>(
  event: IpcMainInvokeEvent,
  owner: unknown,
  mutate: (isCurrent: () => boolean) => Promise<T>,
) {
  const activation = fileOwner(owner)
  if (!activation) return addonFileUnavailable()
  return runFileOperation(event, () =>
    mutate(() =>
      isAddonActivationCurrent(activation.id, activation.generation),
    ),
  )
}

function storageGeneration(request: unknown): number {
  if (!request || typeof request !== 'object' || Array.isArray(request))
    throw new Error('Invalid addon storage request.')
  const owner = (request as { owner?: unknown }).owner
  if (typeof owner !== 'string') throw new Error('Invalid addon storage owner.')
  const generation = getAddonActivationGeneration(owner)
  if (generation === null)
    throw new Error('Enable this addon in Settings → Addons first.')
  return generation
}

const fileOperationUnavailable = () =>
  new Error(
    'Another file operation is in progress. Wait for it to finish, then try again.',
  )

function runFileOperation<T>(
  event: IpcMainInvokeEvent,
  operation: (window: BrowserWindow) => Promise<T>,
) {
  if (closing) throw fileOperationUnavailable()
  return lockFileOperation(trustedWindow(event), () => {
    if (closing) throw fileOperationUnavailable()
    return operation(trustedWindow(event))
  })
}

let workspaceOpenIntent = 0
function runWorkspaceOpen(
  event: IpcMainInvokeEvent,
  operation: (
    window: BrowserWindow,
  ) => Promise<ReturnType<typeof getWorkspace>>,
  includeEntries = false,
) {
  trustedWindow(event)
  if (closing || fileOperationHasDialog()) throw fileOperationUnavailable()
  const intent = ++workspaceOpenIntent
  cancelWorkspaceSelection()
  return runFileOperation(event, (window) =>
    intent === workspaceOpenIntent
      ? operation(window)
      : Promise.resolve(getWorkspace(undefined, includeEntries)),
  )
}

async function lockFileOperation<T>(
  window: BrowserWindow,
  operation: (window: BrowserWindow) => Promise<T>,
) {
  let settle!: () => void
  const completed = new Promise<void>((resolve) => {
    settle = resolve
  })
  pendingFileOperations.add(completed)
  try {
    while (fileOperation) {
      if (fileOperationHasDialog()) throw fileOperationUnavailable()
      const running = fileOperation.catch(() => undefined)
      await Promise.race([running, fileOperationDialogOpened() ?? running])
    }
    const mediaPath = getDocumentPath()
    const pending = withinFileOperation(() => operation(window)).finally(() => {
      fileOperation = null
      if (mediaPath !== getDocumentPath())
        mainWindow?.webContents.send(
          MEDIA_CHANNELS.scopeChanged,
          getDocument().revision,
        )
    })
    fileOperation = pending
    return await pending
  } finally {
    pendingFileOperations.delete(completed)
    settle()
    recoverySettled()
  }
}

async function readAfterFileOperation<T>(
  event: IpcMainInvokeEvent,
  read: (window: BrowserWindow) => Promise<T>,
  window = trustedWindow(event),
) {
  while (fileOperation) await fileOperation.catch(() => undefined)
  return read(window)
}

function queuedAddonRequest(
  id: unknown,
  method: unknown,
  input: unknown,
  kind: 'invoke' | 'query',
) {
  const owner =
    typeof id === 'string' && typeof method === 'string'
      ? currentAddonOwner(id)
      : null
  const inactive = 'Enable this addon in Settings → Addons first.'
  if (!owner) throw new Error(inactive)
  return (window: BrowserWindow) => {
    if (!isAddonActivationCurrent(owner.addonId, owner.activationGeneration)) {
      if (
        kind === 'query' &&
        getAddonActivationGeneration(owner.addonId) === null
      )
        throw new Error(inactive)
      throw new Error(
        'This addon was disabled. Enable it in Settings → Addons to continue.',
      )
    }
    return invokeAddon(window, owner.addonId, method, input, kind)
  }
}

/** Remote images of the note in `tab` are kept with its workspace, or else with the app. */
const remoteImagePlace = (tab: unknown) => ({
  note: typeof tab === 'string' ? getDocumentPathForTab(tab) : null,
  workspace: workspaceRoot(),
  data: app.getPath('userData'),
})

function serveAsset(request: Request): Promise<Response> {
  return localDiagnostics.observeAsset(request.url, () =>
    serveAssetResponse(request),
  )
}

async function serveAssetResponse(request: Request): Promise<Response> {
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  try {
    const parsed = new URL(request.url)
    if (
      parsed.hostname === 'hibi' &&
      parsed.pathname.startsWith('/document-media/')
    )
      return await serveDocumentMedia(request)
    if (parsed.hostname === 'remote-image')
      // Only plain <img> loads: the app scheme doesn't check CORS, so a
      // request that sends an Origin (crossorigin, fetch) would let page
      // scripts read the image.
      return request.headers.has('origin')
        ? new Response(null, { status: 403 })
        : await remoteImageResponse(
            parsed.searchParams.get('src'),
            remoteImagePlace(parsed.searchParams.get('tab')),
            manualFetch,
          )
    if (
      ['hibi', 'obsidian-plugins'].includes(parsed.hostname) &&
      parsed.pathname.startsWith('/obsidian-plugins/')
    ) {
      const generation = getAddonActivationGeneration('obsidian')
      if (generation === null) return new Response(null, { status: 403 })
      const { obsidianPluginAsset } = await import('../addons/obsidian/native')
      const senderId = mainWindow?.webContents.id
      if (senderId === undefined) return new Response(null, { status: 403 })
      const asset = await obsidianPluginAsset(request, {
        senderId,
        isCurrent: () =>
          getAddonActivationGeneration('obsidian') === generation &&
          !!mainWindow &&
          !mainWindow.isDestroyed() &&
          mainWindow.webContents.id === senderId,
      })
      if (generation !== getAddonActivationGeneration('obsidian'))
        return new Response(null, { status: 403 })
      return asset
        ? new Response(asset.body, {
            headers: {
              'Content-Type': asset.type,
              'Cache-Control': 'no-store',
              'Content-Security-Policy': CONTENT_SECURITY_POLICY,
              'X-Content-Type-Options': 'nosniff',
              'Access-Control-Allow-Origin': devUrl
                ? new URL(devUrl).origin
                : 'app://hibi',
            },
          })
        : new Response(null, { status: 404 })
    }
    const isAddon = parsed.pathname.startsWith('/installed-addons/')
    const path = isAddon
      ? await installedAsset(request.url)
      : resolveAssetPath(request.url, rendererRoot)
    if (
      !path ||
      (isAddon &&
        getAddonActivationGeneration(parsed.pathname.split('/')[2] ?? '') ===
          null)
    )
      return new Response(null, { status: 403 })
    const response = await net.fetch(pathToFileURL(path).href)
    const headers = response.headers
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY)
    headers.set('X-Content-Type-Options', 'nosniff')
    if (isAddon) {
      headers.set(
        'Access-Control-Allow-Origin',
        devUrl ? new URL(devUrl).origin : 'app://hibi',
      )
      if (/\.m?js$/i.test(path))
        headers.set('Content-Type', 'text/javascript; charset=utf-8')
    }
    return response
  } catch {
    return new Response(null, { status: 404 })
  }
}

// Diagnostics never call stack getters, and V8 keeps every stack behind one. The
// startup callers print the error first, so its stack is already formatted and
// reading it runs no formatter; an inert copy lets its frames be recorded.
function printedError(error: unknown): unknown {
  try {
    if (!(error instanceof Error)) return error
    return Object.defineProperties(new Error(), {
      name: { value: error.name },
      message: { value: error.message },
      stack: { value: error.stack },
      ...('code' in error ? { code: { value: error.code } } : {}),
    })
  } catch {
    return error
  }
}

async function showStartupError(
  error: unknown,
  window: BrowserWindow | null = mainWindow,
): Promise<void> {
  if (quitting || closing || window?.isDestroyed()) return
  // Every "could not start" exit leaves a critical record, whatever the load error code.
  localDiagnostics.report('MAIN_STARTUP_FAILED', printedError(error), {
    role: 'main',
  })
  // The modal runs no main-process tasks: write the record before it opens.
  await localDiagnostics.flush()
  // A window closed meanwhile still ends the failed start here: on macOS,
  // closing the last window would otherwise leave Hibi running without one.
  if (quitting) return
  // Electron quits on these signals through a main-thread task the modal never
  // runs. Removing the last Node listener restores the default action: exit.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    const ignore = () => {}
    process.on(signal, ignore).off(signal, ignore)
  }
  dialog.showErrorBox(
    'Hibi could not start',
    'Restart Hibi. If it still cannot start, reinstall it.',
  )
  app.quit()
}

let windowSetupReady = false
const appendDocumentChange = createJournalReceiver(getDocumentSourceFor)
const checkpointVerifier = createCheckpointVerifier(getDocumentSourceFor)
const documentTransfers = createDocumentTransfers()
const workspaceFlushes = new Map<number, () => Promise<void>>()
async function ensureDesktopWorkspace() {
  desktopWorkspaceReady ??= import('../addons/obsidian/desktop-native').then(
    ({ DesktopWorkspace }) => {
      desktopWorkspace = new DesktopWorkspace({
        enabled: () =>
          getAddonStates().some(
            (state) => state.id === 'obsidian' && state.enabled,
          ),
        current: () => mainWindow,
        generation: () => getAddonActivationGeneration('obsidian'),
        trusted: (event) => {
          trustedWindow(event)
        },
        prepare: async (window) => {
          if (closing || quitting) throw fileOperationUnavailable()
          closing = 'switching'
          while (pendingFileOperations.size)
            await Promise.all(pendingFileOperations)
          const flush = workspaceFlushes.get(window.id)
          if (!flush)
            throw new Error(
              'Wait for the workspace to finish loading, then try again.',
            )
          await flush()
        },
        checkpoint: async (window) => {
          await flushUndoHistory(window)
          await undoHistoryWritten()
          await flushRecoveryJournal()
        },
        create: (trusted) => {
          if (closing !== 'switching' || quitting)
            throw fileOperationUnavailable()
          const previous = mainWindow
          resetAddonSessions()
          releaseAddonWindows()
          const next = createWindow(trusted, true)
          if (!next)
            throw new Error('Could not create the replacement workspace.')
          if (previous && !previous.isDestroyed()) {
            next.setBounds(previous.getBounds())
            if (previous.isMaximized()) next.maximize()
          }
          return next
        },
        activate: (window) => {
          mainWindow = window
          if (desktopWorkspace?.trusted)
            app.commandLine.removeSwitch('enable-sandbox')
          else app.commandLine.appendSwitch('enable-sandbox')
        },
        settled: () => {
          if (closing !== 'switching') return
          closing = null
          if (closeAfterSwitch) {
            closeAfterSwitch = false
            mainWindow?.close()
          }
        },
        documents: () => [
          ...new Map(
            [
              getDocument(),
              ...getDocumentTabs().flatMap(
                (tab) => getDocumentForTab(tab.id) ?? [],
              ),
            ].map((document) => [document.tabId, document]),
          ).values(),
        ],
      })
      return desktopWorkspace
    },
  )
  return desktopWorkspaceReady
}

function createWindow(
  trusted = desktopWorkspace?.trusted ?? false,
  workspaceSwap = false,
): BrowserWindow | undefined {
  if (!windowSetupReady) return
  if (!workspaceSwap) closing = null
  // Electron 45 checks this switch at each renderer launch. Keep the original
  // app-wide guard for ordinary workspaces; only a hash-granted realm lifts it.
  // Every secondary renderer also sets sandbox:true explicitly.
  if (trusted) app.commandLine.removeSwitch('enable-sandbox')
  else app.commandLine.appendSwitch('enable-sandbox')
  startupMark('window-start')
  const window = createBrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    show: false,
    // Linux cannot change focusability after creation; CI shows test windows.
    focusable: !testing || process.platform === 'linux',
    title: 'Hibi',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 12, y: 11 }, titleBarOverlay: true }
      : {
          titleBarOverlay: windowControlsHidden() ? false : titleBarColors(),
          autoHideMenuBar: true,
        }),
    backgroundColor: appearanceColors().background,
    webPreferences: {
      preload: join(
        import.meta.dirname,
        trusted ? '../preload/obsidian-desktop.cjs' : '../preload/index.cjs',
      ),
      contextIsolation: !trusted,
      sandbox: !trusted,
      ...(workspaceSwap
        ? { additionalArguments: ['--hibi-workspace-swap'] }
        : {}),
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: !testing,
    },
  })
  startupMark('window-created')
  mainWindow = window
  const stopRecording = () => {
    if (mainWindow !== window) return
    recordingHotkey = false
    if (!window.isDestroyed()) window.webContents.setIgnoreMenuShortcuts(false)
  }
  window.on('blur', stopRecording)
  accessibility.start()
  window.on('show', accessibility.sample)
  window.on('focus', accessibility.sample)
  window.webContents.on('did-start-loading', stopRecording)
  window.webContents.on('did-start-loading', () => {
    if (mainWindow !== window) return
    backgroundSettingsReady = false
    globalShortcuts.clear()
    addonHotkeys.clearRegistrations()
    installMenu()
  })
  window.webContents.on('did-start-loading', () => {
    if (mainWindow !== window) return
    analysisService.cancel()
    checkpointVerifier.clear()
    documentTransfers.clear()
  })
  window.webContents.on('render-process-gone', () => {
    if (mainWindow !== window) return
    backgroundSettingsReady = false
    stopRecording()
    globalShortcuts.clear()
    addonHotkeys.clearRegistrations()
    installMenu()
    pendingGlobalShortcut = null
    analysisService.cancel()
  })
  window.on('closed', () => {
    if (mainWindow !== window) return
    backgroundSettingsReady = false
    recordingHotkey = false
    addonHotkeys.clearRegistrations()
    installMenu()
    analysisService.cancel()
  })
  window.webContents.on('before-input-event', (event, input) => {
    if (recordingHotkey || input.type !== 'keyDown' || input.isComposing) return
    const shortcut = shortcutFromEvent({
      key: input.key,
      code: input.code,
      ctrlKey: input.control,
      metaKey: input.meta,
      altKey: input.alt,
      shiftKey: input.shift,
    })
    const action =
      shortcut && actions.find(({ id }) => hotkeys[id] === shortcut)
    if (action) {
      event.preventDefault()
      if (!input.isAutoRepeat) sendCommand(window, action.id)
      return
    }
    const addon = shortcut ? addonHotkeys.resolve(shortcut) : undefined
    if (addon) {
      event.preventDefault()
      if (!input.isAutoRepeat)
        window.webContents.send(ADDON_HOTKEY_CHANNELS.invoke, addon)
    }
  })
  let allowClose = false
  onUpdateInstallFailure(() => {
    if (mainWindow === window && closing === 'committed') closing = null
    allowClose = false
    cancelQuit()
  })
  let confirmingClose = false
  let rendererGone = false
  let navigationStarted = false
  let journalReady = false
  window.webContents.on(
    'did-start-navigation',
    (_event, _url, _inPlace, isMainFrame) => {
      if (isMainFrame) {
        journalReady = false
        // A Vite or recovery reload can replace a frame before its first finish.
        if (navigationStarted && mainWindow === window) resetAddonSessions()
        navigationStarted = true
      }
    },
  )
  let flushRequest:
    | { token: string; resolve: () => void; reject: (error: Error) => void }
    | undefined
  const flushed = (
    event: Electron.IpcMainEvent,
    token: unknown,
    error: unknown,
  ) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !isTrustedRendererUrl(event.senderFrame.url, rendererUrl)
    )
      return
    if (token === 'ready' && error === null) {
      journalReady = true
      return
    }
    if (token !== flushRequest?.token) return
    if (error === null) flushRequest?.resolve()
    else
      flushRequest?.reject(
        new Error(
          'Could not confirm the latest edits. Keep this window open and try again.',
        ),
      )
  }
  ipcMain.on(DOCUMENT_CHANNELS.flushed, flushed)
  const flushRenderer = async () => {
    if (!journalReady || rendererGone || window.webContents.isDestroyed())
      return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        const token = randomUUID()
        flushRequest = { token, resolve, reject }
        timer = setTimeout(
          () =>
            reject(
              new Error(
                'The editor did not confirm its latest changes. Try closing again when it responds.',
              ),
            ),
          5000,
        )
        window.webContents.send(DOCUMENT_CHANNELS.flush, token)
      })
    } finally {
      clearTimeout(timer)
      flushRequest = undefined
    }
  }
  workspaceFlushes.set(window.id, async () => {
    if (!journalReady || rendererGone)
      throw new Error(
        'The editor has not confirmed its latest changes. Keep this window open and try again.',
      )
    await flushRenderer()
  })
  window.on('close', (event) => {
    if (mainWindow !== window) {
      event.preventDefault()
      return
    }
    if (allowClose) return
    cancelImport(window.id)
    event.preventDefault()
    if (confirmingClose) return
    if (background.enabled && !quitting) {
      window.hide()
      return
    }
    // Only the window that survives a workspace switch can confirm the close.
    if (closing === 'switching') {
      closeAfterSwitch = true
      return
    }
    confirmingClose = true
    closing = 'flushing'
    let failureTitle = 'Could not save document'
    void (async () => {
      await flushRenderer()
      while (pendingFileOperations.size)
        await Promise.all(pendingFileOperations)
      if (
        quitting &&
        background.enabled &&
        !window.isVisible() &&
        hasUnsavedDocuments()
      )
        showMainWindow()
      const confirmed = await confirmDiscardAll(window)
      if (confirmed) {
        failureTitle = 'Could not close window'
        // Saves made in the prompts reach the notes' undo histories first.
        if (journalReady && !rendererGone) await flushUndoHistory(window)
        await undoHistoryWritten()
        await notePlacesWritten()
        checkClosingTabs(confirmed)
        const installed = finishUpdateInstall()
        if (installed === false) {
          cancelQuit()
          return
        }
        closing = 'committed'
        discardChanges()
        // Every note is saved or discarded now, and leaves no copy behind.
        recoverySettled()
        await recoveryWritten()
        allowClose = true
        if (quitting || installed) releaseAddonWindows()
        if (!installed) {
          if (quitting) app.quit()
          else window.close()
        }
      } else {
        cancelUpdateInstall()
        cancelQuit()
      }
    })()
      .catch((error: unknown) => {
        cancelUpdateInstall()
        cancelQuit()
        dialog.showErrorBox(
          failureTitle,
          error instanceof Error ? error.message : 'Try again.',
        )
      })
      .finally(() => {
        confirmingClose = false
        if (!allowClose) closing = null
        if (!quitting) {
          windowControlsRestartRequested = false
          cancelDevRestart()
        }
      })
  })
  window.once('ready-to-show', () => {
    startupMark('window-painted')
    if (testing || workspaceSwap) return
    if (!app.isPackaged && app.commandLine.hasSwitch('user-data-dir'))
      window.showInactive()
    else window.show()
  })
  window.on('closed', () => {
    workspaceFlushes.delete(window.id)
    ipcMain.removeListener(DOCUMENT_CHANNELS.flushed, flushed)
    if (mainWindow !== window) return
    resetAddonSessions()
    onUpdateInstallFailure()
    flushRequest?.reject(
      new Error('The editor closed before confirming its changes.'),
    )
    mainWindow = null
    accessibility.stop()
    if (process.platform !== 'darwin' || quitting) globalShortcuts.clear()
    // Hidden addon windows must not keep Hibi running where closing it quits.
    if (process.platform !== 'darwin') releaseAddonWindows(true)
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-frame-navigate', (event) => {
    // Recovery and Vite may reload the main frame's exact trusted entrypoint.
    if (!event.isMainFrame || !isTrustedRendererUrl(event.url, rendererUrl))
      event.preventDefault()
  })
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  window.webContents.on('render-process-gone', (_event, details) => {
    if (mainWindow !== window) return
    resetAddonSessions()
    rendererGone = true
    flushRequest?.resolve()
    console.error('renderer exited:', details.reason, details.exitCode)
    if (details.reason === 'clean-exit' || window.isDestroyed()) return
    if (background.enabled && !window.isVisible()) showMainWindow()
    void dialog
      .showMessageBox(window, {
        type: 'error',
        message: 'Hibi needs to reload.',
        detail: 'The window stopped responding. Unsaved changes may be lost.',
        buttons: ['Reload', 'Quit'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 1) app.quit()
        else if (!window.isDestroyed()) window.reload()
      })
      .catch((error: unknown) => {
        console.error(error)
        app.quit()
      })
  })
  window.webContents.on('did-finish-load', () => {
    rendererGone = false
  })
  localDiagnostics.observeWindow(window)
  void (async () => {
    await desktopWorkspace?.attach(window, trusted)
    await window.loadURL(rendererUrl)
  })().catch((error: unknown) => {
    // Vite dependency optimization can replace the initial navigation with a reload.
    if (
      !app.isPackaged &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_ABORTED'
    )
      return
    console.error('failed to load app:', error)
    // The failed document has no editor to answer journal or undo-history flushes.
    journalReady = false
    void showStartupError(error, window)
  })
  return window
}

// The renderer runs a command that arrives during a file operation once the
// operation ends. One sent while its dialog or prompt is open would run after
// that is answered, so it is dropped, as file operations are then.
function sendCommand(window: BrowserWindow | null, action: AppCommand) {
  if (!fileOperationHasDialog())
    window?.webContents.send(HOTKEY_CHANNELS.command, action)
}
// The renderer drops clicks and requests that arrive behind one too.
onFileOperationDialog((open) => {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(DOCUMENT_CHANNELS.fileDialog, open)
})

function installMenu(): void {
  const command = (action: AppCommand) => () => sendCommand(mainWindow, action)
  // The app window runs undo and redo in its focused editor; its devtools and
  // other windows keep the browser's own.
  const history =
    (
      direction: 'undo' | 'redo',
    ): NonNullable<MenuItemConstructorOptions['click']> =>
    (_item, window) => {
      if (!(window instanceof BrowserWindow)) return
      const { webContents } = window
      if (webContents.isDevToolsFocused())
        webContents.devToolsWebContents?.[direction]()
      else if (window === mainWindow)
        webContents.send(HOTKEY_CHANNELS.history, direction)
      else webContents[direction]()
    }
  // Electron's own Edit menu items, beside undo and redo.
  const editItems =
    Menu.buildFromTemplate([
      { role: 'editMenu' },
    ]).items[0]?.submenu?.items.filter(
      ({ role }) => role !== 'undo' && role !== 'redo',
    ) ?? []
  const addonItems: MenuItemConstructorOptions[] = []
  let group: string | null = null
  for (const item of addonHotkeys.menuContributions()) {
    const nextGroup = item.menu.group ?? ''
    if (group !== null && group !== nextGroup)
      addonItems.push({ type: 'separator' })
    addonItems.push({
      label: item.label,
      click: () =>
        mainWindow?.webContents.send(ADDON_HOTKEY_CHANNELS.invoke, {
          id: item.id,
          token: item.token,
          source: 'menu',
        }),
    })
    group = nextGroup
  }
  const menu: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New',
          accelerator: accelerator(hotkeys.new),
          click: command('new'),
        },
        {
          label: 'Open…',
          accelerator: accelerator(hotkeys.open),
          click: command('open'),
        },
        {
          label: 'Open from URL…',
          click: () =>
            mainWindow?.webContents.send(DOCUMENT_CHANNELS.requestRemote),
        },
        { label: 'Import into workspace…', click: command('import') },
        {
          label: 'Save',
          accelerator: accelerator(hotkeys.save),
          click: command('save'),
        },
        {
          label: 'Save as…',
          accelerator: accelerator(hotkeys.saveAs),
          click: command('saveAs'),
        },
        { label: 'Export as PDF…', click: command('export-pdf') },
        { type: 'separator' },
        {
          label: 'Close tab',
          accelerator: accelerator(hotkeys['close-tab']),
          click: command('close-tab'),
        },
        {
          role: process.platform === 'darwin' ? 'close' : 'quit',
          ...(process.platform === 'darwin'
            ? { accelerator: 'CmdOrCtrl+Shift+W' }
            : process.platform === 'win32' && background.enabled
              ? { accelerator: 'CmdOrCtrl+Q' }
              : {}),
        },
      ],
    },
    {
      label: 'Edit',
      // Editors take these shortcuts first; the menu runs them only when
      // nothing did.
      submenu: Menu.buildFromTemplate([
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: history('undo') },
        {
          label: 'Redo',
          accelerator:
            process.platform === 'win32' ? 'Control+Y' : 'Shift+CmdOrCtrl+Z',
          click: history('redo'),
        },
        ...editItems,
      ]),
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Command palette',
          accelerator: accelerator(hotkeys.palette),
          click: command('palette'),
        },
        {
          label: 'Find in document',
          accelerator: accelerator(hotkeys.find),
          click: command('find'),
        },
        {
          label: 'Settings',
          accelerator: accelerator(hotkeys.settings),
          click: command('settings'),
        },
        {
          label: 'Back',
          accelerator: accelerator(hotkeys.back),
          click: command('back'),
        },
        {
          label: 'Forward',
          accelerator: accelerator(hotkeys.forward),
          click: command('forward'),
        },
        {
          label: 'Previous tab',
          accelerator: accelerator(hotkeys['previous-tab']),
          click: command('previous-tab'),
        },
        {
          label: 'Next tab',
          accelerator: accelerator(hotkeys['next-tab']),
          click: command('next-tab'),
        },
        { type: 'separator' },
        ...(!app.isPackaged
          ? [
              { role: 'reload' as const },
              { role: 'toggleDevTools' as const },
              { type: 'separator' as const },
            ]
          : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    ...(addonItems.length ? [{ label: 'Addons', submenu: addonItems }] : []),
    { role: 'windowMenu' },
    { role: 'help', submenu: localDiagnostics.menuItems() },
  ]
  const built = Menu.buildFromTemplate(menu)
  if (getUiCase() === 'lowercase') {
    const lowercase = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        item.label = item.label.toLocaleLowerCase()
        if (item.submenu) lowercase(item.submenu.items)
      }
    }
    lowercase(built.items)
  }
  Menu.setApplicationMenu(built)
  background.refresh()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  localDiagnostics.start({
    userData: app.getPath('userData'),
    rendererUrl,
    trusted: (event) => {
      try {
        trustedWindow(event)
        return true
      } catch {
        return false
      }
    },
  })
  queueAddonLinks(process.argv)
  externalFiles.push(
    ...externalFileArguments(process.argv, process.cwd(), !app.isPackaged),
  )
  app.on('second-instance', (_event, argv, cwd) => {
    queueAddonLinks(argv)
    queueExternalFiles(externalFileArguments(argv, cwd, !app.isPackaged))
    showMainWindow()
  })
  app.on('activate', () => {
    if (!mainWindow) createWindow()
    else if (
      background.enabled &&
      BrowserWindow.getAllWindows().every((window) => !window.isVisible())
    )
      showMainWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('accessibility-support-changed', accessibility.sample)

  void app
    .whenReady()
    .then(async () => {
      startupMark('app-ready')
      void sweepSiteScratch(app.getPath('userData')).catch(console.error)
      const hotkeysReady = startupSpan('hotkeys', loadHotkeys)
      const addonsReady = startupSpan('addons', loadAddons)
      void addonsReady
        .then(() => {
          // Before preferences load, no renderer can change the persisted activation.
          addonPreferencesLoaded = true
          for (const link of earlyObsidianLinks.splice(0))
            queueObsidianOsLink(link.value, link.receivedAt)
        })
        .catch(console.error)
      const documentReady = startupSpan(
        'document-preferences',
        loadDocumentPreferences,
      )
      const workspacePending = startupSpan(
        'workspace-preferences',
        startupWorkspacePending,
      )
      const updatesReady = loadUpdates()
      const preferences = Promise.all([
        hotkeysReady,
        addonsReady,
        startupSpan('ui-case', loadUiCase),
        background.load(),
        documentReady,
        workspacePending,
      ])
      // Handle rejection immediately while appearance and renderer loading overlap it.
      void preferences.catch(() => {})
      await Promise.all([
        startupSpan('appearance', loadAppearance),
        startupSpan('window-controls', loadWindowControls),
        startupSpan('app-icon', loadAppIcon),
      ])
      applyAppIcon()
      const handle = (
        channel: string,
        listener: Parameters<typeof ipcMain.handle>[1],
        ready: Promise<unknown> = preferences,
      ) =>
        ipcMain.handle(channel, async (...args) => {
          trustedWindow(args[0])
          if (!foundationsIpcBenchmark) {
            await ready
            return documentTransfers.encode(
              args[0].sender.id,
              await listener(...args),
              channel === DOCUMENT_CHANNELS.save ||
                channel === DOCUMENT_CHANNELS.saveTarget ||
                channel === DOCUMENT_CHANNELS.autosave,
            )
          }
          foundationsIpcBenchmark.request(channel, args.slice(1))
          try {
            await ready
            const result = documentTransfers.encode(
              args[0].sender.id,
              await listener(...args),
              channel === DOCUMENT_CHANNELS.save ||
                channel === DOCUMENT_CHANNELS.saveTarget ||
                channel === DOCUMENT_CHANNELS.autosave,
            )
            foundationsIpcBenchmark.response(channel, result)
            return result
          } catch (error) {
            foundationsIpcBenchmark.failed(channel)
            throw error
          }
        })
      ipcMain.on(AUTOSAVE_PREFERENCES_CHANNEL, (event, operation, value) => {
        const reply = async () => {
          trustedWindow(event)
          return autosavePreferences(operation, value)
        }
        void reply().then(
          (preferences) => {
            event.returnValue = { preferences }
          },
          (error) => {
            event.returnValue = { error: String(error) }
          },
        )
      })
      handle(BACKGROUND_CHANNELS.settingsReady, () => {
        backgroundSettingsReady = true
        deliverBackgroundSettings()
      })
      handle(BACKGROUND_CHANNELS.get, () => background.enabled)
      handle(BACKGROUND_CHANNELS.set, async (_event, value: unknown) => {
        const enabled = await background.save(value)
        installMenu()
        if (!enabled && mainWindow && !mainWindow.isVisible()) showMainWindow()
        return enabled
      })
      handle(UPDATE_CHANNELS.get, getUpdateState, updatesReady)
      handle(
        UPDATE_CHANNELS.channel,
        (_event, channel: unknown) => setUpdateChannel(channel),
        updatesReady,
      )
      handle(
        UPDATE_CHANNELS.startup,
        (_event, enabled: unknown) => setUpdateStartupCheck(enabled),
        updatesReady,
      )
      handle(
        UPDATE_CHANNELS.frequency,
        (_event, hours: unknown) => setUpdateCheckFrequency(hours),
        updatesReady,
      )
      handle(UPDATE_CHANNELS.check, checkForUpdates, updatesReady)
      handle(UPDATE_CHANNELS.download, downloadUpdate, updatesReady)
      handle(UPDATE_CHANNELS.install, installUpdate, updatesReady)
      protocol.handle('app', serveAsset)
      session.defaultSession.setPermissionCheckHandler(() => false)
      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      )
      session.defaultSession.on('will-download', (event) =>
        event.preventDefault(),
      )

      // App pages are app://hibi, so every https image is cross-site. Notes'
      // remote images come from Hibi's image cache; images loaded straight
      // from a host give it no cookies or cache validators to follow a reader
      // with.
      session.defaultSession.webRequest.onBeforeSendHeaders(
        { urls: ['https://*/*'] },
        ({ resourceType, requestHeaders }, callback) =>
          callback({
            requestHeaders:
              resourceType === 'image'
                ? remoteImageRequestHeaders(requestHeaders)
                : requestHeaders,
          }),
      )
      const devOrigin = devUrl ? new URL(devUrl).origin : null
      const devPolicy =
        devOrigin &&
        CONTENT_SECURITY_POLICY.replace(
          "script-src 'self'",
          "script-src 'self' 'unsafe-inline'",
        ).replace(
          "connect-src 'self'",
          `connect-src 'self' ${devOrigin.replace(/^http/, 'ws')}`,
        )
      // A session keeps one onHeadersReceived listener, so it serves both.
      session.defaultSession.webRequest.onHeadersReceived(
        { urls: ['https://*/*', ...(devOrigin ? [`${devOrigin}/*`] : [])] },
        ({ resourceType, url, responseHeaders = {} }, callback) => {
          const headers =
            resourceType === 'image' && url.startsWith('https:')
              ? withoutSetCookie(responseHeaders)
              : { ...responseHeaders }
          if (devPolicy && url.startsWith(`${devOrigin}/`))
            headers['Content-Security-Policy'] = [devPolicy]
          callback({ responseHeaders: headers })
        },
      )

      const appInfo = (): AppInfo => ({
        version: app.getVersion(),
        electron: process.versions.electron,
        platform: process.platform,
        windowControlsHidden: windowControlsHidden(),
      })
      handle(
        BOOTSTRAP_CHANNELS.document,
        async () => ({
          info: appInfo(),
          document: getDocument(),
          hotkeys,
          workspace: getWorkspace(undefined, false),
          externalPending: externalFiles.length > 0 || (await workspacePending),
          // Files named at launch come first; a restored workspace doesn't defer it.
          introduction:
            (app.isPackaged ||
              app.commandLine.hasSwitch('hibi-introduction')) &&
            externalFiles.length === 0,
        }),
        Promise.all([documentReady, hotkeysReady, workspacePending]),
      )
      handle(
        BOOTSTRAP_CHANNELS.addons,
        () => ({
          states: getAddonStates(),
          packages: installedAddons(),
          outdated: outdatedAddons(),
          notices: getAddonStartupNotices(),
        }),
        addonsReady,
      )
      handle(
        APP_INFO_CHANNEL,
        (event): AppInfo => {
          trustedWindow(event)
          return appInfo()
        },
        Promise.resolve(),
      )
      handle(
        ACCESSIBILITY_CHANNELS.get,
        accessibility.sample,
        Promise.resolve(),
      )
      handle(
        SIDELOAD_CHANNELS.documentation,
        (event, id: unknown, path: unknown) => {
          trustedWindow(event)
          return readAddonDocumentation(id, path)
        },
      )
      handle(SIDELOAD_CHANNELS.link, async (event, href: unknown) => {
        trustedWindow(event)
        await openExternalDocumentLink(href)
      })
      handle(ASSOCIATION_CHANNELS.get, async (event) => {
        trustedWindow(event)
        return (await import('./file-associations')).getFileAssociations()
      })
      handle(DEPENDENCY_CHANNELS.list, async (event, owner: unknown) => {
        trustedWindow(event)
        return (await import('./dependencies')).listDependencies(owner)
      })
      handle(DEPENDENCY_CHANNELS.check, async (event, target: unknown) => {
        trustedWindow(event)
        const dependencies = await import('./dependencies')
        return dependencies.checkDependency(
          dependencies.dependencyTarget(target),
        )
      })
      handle(DEPENDENCY_CHANNELS.install, async (event, target: unknown) => {
        const window = trustedWindow(event)
        const dependencies = await import('./dependencies')
        return dependencies.installDependency(
          window,
          dependencies.dependencyTarget(target),
        )
      })
      handle(
        DEPENDENCY_CHANNELS.path,
        async (event, key: unknown, action: unknown) => {
          const window = trustedWindow(event)
          return (await import('./dependencies')).configureDependency(
            window,
            key,
            action,
          )
        },
      )
      handle(DEPENDENCY_CHANNELS.guide, async (event, key: unknown) => {
        trustedWindow(event)
        return (await import('./dependencies')).openDependencyGuide(key)
      })
      handle(ASSOCIATION_CHANNELS.set, async (event, format: unknown) => {
        trustedWindow(event)
        await (await import('./file-associations')).setFileAssociation(format)
      })
      handle(UI_CASE_CHANNEL, async (event, value: unknown) => {
        trustedWindow(event)
        if (value === getUiCase()) return
        await saveUiCase(value)
        installMenu()
      })
      handle(APPEARANCE_CHANNEL, async (event, value: unknown) => {
        const window = trustedWindow(event)
        const saved = saveAppearance(value)
        window.setBackgroundColor(appearanceColors().background)
        if (process.platform !== 'darwin' && !windowControlsHidden())
          window.setTitleBarOverlay(titleBarColors())
        refreshAddonWindowColors()
        await saved
      })
      handle(APP_ICON_CHANNELS.get, () => appIconState())
      handle(APP_ICON_CHANNELS.set, (_event, value: unknown) =>
        saveAppIconMode(value),
      )
      handle(APP_ICON_CHANNELS.choose, (event) =>
        chooseAppIcon(trustedWindow(event)),
      )
      handle(APP_ICON_CHANNELS.reset, () => resetAppIcon())
      handle(WINDOW_CONTROLS_CHANNELS.get, () => getHideWindowControls())
      handle(WINDOW_CONTROLS_CHANNELS.set, (_event, value: unknown) =>
        saveHideWindowControls(value),
      )
      handle(WINDOW_CONTROLS_CHANNELS.restart, () => {
        if (
          process.platform !== 'linux' ||
          getHideWindowControls() === windowControlsHidden()
        )
          return
        if (closing || quitting) throw fileOperationUnavailable()
        windowControlsRestartRequested = true
        app.quit()
      })
      handle(ABOUT_CHANNELS.licenses, (event) => {
        trustedWindow(event)
        return listLicenses()
      })
      handle(ABOUT_CHANNELS.license, (event, id: unknown) => {
        trustedWindow(event)
        return readLicense(id)
      })
      handle(ABOUT_CHANNELS.sponsor, (event) => {
        trustedWindow(event)
        return shell.openExternal(SPONSOR_URL)
      })
      handle(CLIPBOARD_CHANNELS.writeText, (event, text: unknown) => {
        trustedWindow(event)
        if (typeof text !== 'string' || text.length > MAX_CLIPBOARD_TEXT)
          throw new Error('Hibi could not copy this text.')
        clipboard.writeText(text)
      })
      handle(
        CLIPBOARD_CHANNELS.writeWorkspacePaths,
        (event, paths: unknown, options: unknown) => {
          trustedWindow(event)
          clipboard.writeText(workspaceClipboardPaths(paths, options))
        },
      )
      if (import.meta.env.DEV)
        handle(
          'addons:development-manifest',
          async (event, value: unknown, contract: unknown, apply: unknown) => {
            trustedWindow(event)
            const { updateDevelopmentAddon } = await import(
              './addon-development'
            )
            return updateDevelopmentAddon(value, contract, apply)
          },
        )
      handle(ADDON_CHANNELS.states, (event) => {
        trustedWindow(event)
        return getAddonStates()
      })
      handle(
        ADDON_STORAGE_CHANNELS.read,
        (_event, request: unknown) =>
          addonStorage.read(request, storageGeneration(request)),
        addonsReady,
      )
      handle(
        ADDON_STORAGE_CHANNELS.write,
        (_event, request: unknown) =>
          addonStorage.write(request, storageGeneration(request)),
        addonsReady,
      )
      handle(
        SELECTED_TEXT_CHANNELS.select,
        (event, owner: unknown) =>
          runFileOperation(event, (window) =>
            selectedText.select(window, owner),
          ),
        addonsReady,
      )
      handle(
        SELECTED_TEXT_CHANNELS.read,
        (event, owner: unknown, handle: unknown) =>
          selectedText.read(trustedWindow(event), owner, handle),
        addonsReady,
      )
      handle(
        HOST_SELECTED_IO_CHANNELS.selectImport,
        (event, owner: unknown, choice: unknown) =>
          runFileOperation(event, (window) =>
            selectedIo.selectImport(window, owner, choice),
          ),
        addonsReady,
      )
      handle(
        HOST_SELECTED_IO_CHANNELS.readImport,
        (event, owner: unknown, handle: unknown) =>
          selectedIo.readImport(trustedWindow(event), owner, handle),
        addonsReady,
      )
      handle(
        HOST_SELECTED_IO_CHANNELS.selectExport,
        (event, owner: unknown, choice: unknown) =>
          runFileOperation(event, (window) =>
            selectedIo.selectExport(window, owner, choice),
          ),
        addonsReady,
      )
      handle(
        HOST_SELECTED_IO_CHANNELS.writeExport,
        (event, owner: unknown, handle: unknown, bytes: unknown) =>
          runFileOperation(event, (window) =>
            selectedIo.writeExport(window, owner, handle, bytes),
          ),
        addonsReady,
      )
      handle(
        HOST_SELECTED_IO_CHANNELS.cancel,
        (event, owner: unknown, handle: unknown) =>
          selectedIo.cancel(trustedWindow(event), owner, handle),
        addonsReady,
      )
      handle(
        HOST_NETWORK_CHANNELS.getText,
        (event, owner: unknown, request: unknown) => {
          trustedWindow(event)
          return typeof owner === 'string'
            ? hostNetwork.request(owner, networkWindowKey, request)
            : { ok: false, code: 'invalid-request' }
        },
        addonsReady,
      )
      handle(
        HOST_NETWORK_CHANNELS.requestText,
        (event, owner: unknown, request: unknown) => {
          trustedWindow(event)
          return typeof owner === 'string'
            ? hostNetwork.requestText(owner, networkWindowKey, request)
            : { ok: false, code: 'invalid-request' }
        },
        addonsReady,
      )
      handle(
        HOST_CREDENTIAL_CHANNELS.store,
        (event, owner: unknown, request: unknown) => {
          trustedWindow(event)
          return typeof owner === 'string'
            ? hostCredentials.store(owner, networkWindowKey, request)
            : { ok: false, code: 'invalid-request' }
        },
        addonsReady,
      )
      handle(
        HOST_CREDENTIAL_CHANNELS.remove,
        (event, owner: unknown, request: unknown) => {
          trustedWindow(event)
          return typeof owner === 'string'
            ? hostCredentials.remove(owner, networkWindowKey, request)
            : { ok: false, code: 'invalid-request' }
        },
        addonsReady,
      )
      handle(
        HOST_CREDENTIAL_CHANNELS.status,
        (event, owner: unknown, request: unknown) => {
          trustedWindow(event)
          return typeof owner === 'string'
            ? hostCredentials.status(owner, networkWindowKey, request)
            : { ok: false, code: 'invalid-request' }
        },
        addonsReady,
      )
      handle(
        ANALYSIS_CHANNELS.run,
        (event, owner: unknown, projection: unknown) =>
          analysisService.run(event.sender, owner, projection),
        addonsReady,
      )
      handle(
        ANALYSIS_CHANNELS.cancel,
        (_event, owner: unknown) => {
          if (typeof owner === 'string') analysisService.cancel(owner)
        },
        Promise.resolve(),
      )
      void addonsReady
        .then(() => startAddonRevocations(applyAddonRevocations))
        .catch(console.error)
      handle(
        ADDON_TRUST_CHANNELS.get,
        (event) => {
          trustedWindow(event)
          return getAddonTrustSettings()
        },
        addonsReady,
      )
      handle(
        ADDON_TRUST_CHANNELS.set,
        (event, value: unknown) => {
          trustedWindow(event)
          return setAddonTrustSettings(value)
        },
        addonsReady,
      )
      handle(SIDELOAD_CHANNELS.list, (event) => {
        trustedWindow(event)
        return installedAddons()
      })
      handle(SIDELOAD_CHANNELS.outdated, (event) => {
        trustedWindow(event)
        return outdatedAddons()
      })
      handle(SIDELOAD_CHANNELS.resources, (_event, id: unknown) =>
        installedAddonResources(id),
      )
      handle(
        SIDELOAD_CHANNELS.install,
        (event, url: unknown, openSettings: unknown) =>
          runFileOperation(event, (window) =>
            installAddon(window, url, openSettings),
          ),
      )
      handle(SIDELOAD_CHANNELS.directory, (event, refresh: unknown) => {
        trustedWindow(event)
        return import('./addon-directory').then(({ getAddonDirectory }) =>
          getAddonDirectory(refresh === true),
        )
      })
      handle(
        SIDELOAD_CHANNELS.obsidianCommunity,
        async (event, action: unknown, input: unknown) => {
          trustedWindow(event)
          const controller = new AbortController()
          const closed = () => controller.abort()
          event.sender.once('destroyed', closed)
          try {
            const { communityAction } = await import(
              '../addons/obsidian/community-native'
            )
            return await communityAction(action, input, controller.signal)
          } finally {
            event.sender.removeListener('destroyed', closed)
          }
        },
      )
      handle(
        SIDELOAD_CHANNELS.directoryInstall,
        (event, id: unknown, openSettings: unknown) =>
          runFileOperation(event, (window) =>
            installDirectoryAddon(window, id, openSettings),
          ),
      )
      handle(SIDELOAD_CHANNELS.gardenRequests, (event) => {
        trustedWindow(event)
        return gardenRequests.splice(0)
      })
      handle(
        SIDELOAD_CHANNELS.selection,
        (event, id: unknown, keys: unknown, openSettings: unknown) =>
          runFileOperation(event, (window) =>
            installAddonSelection(window, id, keys, openSettings),
          ),
      )
      handle(SIDELOAD_CHANNELS.cancel, (event, id: unknown) =>
        cancelPackageInstall(trustedWindow(event), id),
      )
      handle(SIDELOAD_CHANNELS.folder, (event) => {
        trustedWindow(event)
        return openAddonsFolder()
      })
      handle(SIDELOAD_CHANNELS.garden, (event) => {
        trustedWindow(event)
        return shell.openExternal('https://hibi.garden/addons')
      })
      handle(SIDELOAD_CHANNELS.remove, (event, id: unknown) =>
        runFileOperation(event, async () => {
          await removeAddon(id)
        }),
      )
      handle(
        ADDON_CHANNELS.enable,
        (event, id: unknown, enabled: unknown, includeRequired: unknown) =>
          runFileOperation(event, () =>
            enableAddon(id, enabled, includeRequired),
          ),
      )
      handle(
        ADDON_CHANNELS.invoke,
        (event, id: unknown, method: unknown, input: unknown) => {
          const invoke = queuedAddonRequest(id, method, input, 'invoke')
          const { tabId, revision } = getDocumentSource().snapshot().document
          const workspace = currentWorkspaceTarget()
          return runFileOperation(event, async (window) => {
            const current = getDocumentSource().snapshot().document
            if (
              current.tabId !== tabId ||
              current.revision !== revision ||
              currentWorkspaceTarget() !== workspace
            )
              throw new Error(
                'The document or workspace changed. Try the action again.',
              )
            return invoke(window)
          })
        },
      )
      handle(
        ADDON_CHANNELS.query,
        (event, id: unknown, method: unknown, input: unknown) => {
          const query = queuedAddonRequest(id, method, input, 'query')
          return readAfterFileOperation(event, () =>
            query(trustedWindow(event)),
          )
        },
      )
      handle(
        ADDON_CHANNELS.profile,
        (event, id: unknown, method: unknown, input: unknown) => {
          if (closing) throw fileOperationUnavailable()
          const operation = invokeAddon(
            trustedWindow(event),
            id,
            method,
            input,
            'profile',
          )
          const completed = operation.then(
            () => {},
            () => {},
          )
          pendingFileOperations.add(completed)
          void completed.then(() => pendingFileOperations.delete(completed))
          return operation
        },
      )
      handle(
        ADDON_WINDOW_CHANNELS.open,
        (_event, addonId: unknown, options: unknown) =>
          openAddonWindow(addonId as string, windowAddonName(addonId), options),
      )
      handle(ADDON_WINDOW_CHANNELS.focus, (_event, addonId: unknown, id) => {
        windowAddonName(addonId)
        focusAddonWindow(addonId as string, id)
      })
      handle(ADDON_WINDOW_CHANNELS.close, (_event, addonId: unknown, id) => {
        if (typeof addonId === 'string') closeAddonWindow(addonId, id)
      })
      handle(ADDON_WINDOW_CHANNELS.owners, addonWindowOwners)
      onAddonWindowClosed((addonId, id) =>
        mainWindow?.webContents.send(ADDON_WINDOW_CHANNELS.closed, addonId, id),
      )
      // Addon windows reach only their owner's native handlers.
      ipcMain.handle(ADDON_WINDOW_CHANNELS.context, (event) => {
        const {
          addonId,
          id,
          input,
          title,
          titleBar,
          platform,
          windowControlsHidden,
        } = addonWindowSender(event)
        return {
          addonId,
          id,
          input,
          title,
          titleBar,
          platform,
          windowControlsHidden,
        }
      })
      ipcMain.handle(ADDON_WINDOW_CHANNELS.states, (event) => {
        addonWindowSender(event)
        return getAddonStates()
      })
      ipcMain.handle(ADDON_WINDOW_CHANNELS.closeSelf, (event) => {
        addonWindowSender(event).window.close()
      })
      ipcMain.handle(
        ADDON_WINDOW_CHANNELS.query,
        (event, method: unknown, input: unknown) => {
          const { window, addonId } = addonWindowSender(event)
          const query = queuedAddonRequest(addonId, method, input, 'query')
          return readAfterFileOperation(
            event,
            () => query(addonWindowSender(event).window),
            window,
          )
        },
      )
      ipcMain.handle(
        ADDON_WINDOW_CHANNELS.invoke,
        (event, method: unknown, input: unknown) => {
          const { window, addonId } = addonWindowSender(event)
          const invoke = queuedAddonRequest(addonId, method, input, 'invoke')
          return lockFileOperation(window, () =>
            invoke(addonWindowSender(event).window),
          )
        },
      )
      handle(HOTKEY_CHANNELS.get, (event) => {
        trustedWindow(event)
        return hotkeys
      })
      handle(ADDON_HOTKEY_CHANNELS.get, async () => {
        await loadAddonHotkeys()
        return addonHotkeys.bindings()
      })
      handle(ADDON_HOTKEY_CHANNELS.register, async (event, value: unknown) => {
        await loadAddonHotkeys()
        const previousBindings = addonHotkeys.bindings()
        addonHotkeys.register(value as AddonHotkeyRegistration)
        const registration = value as AddonHotkeyRegistration
        return syncAddonCommands(
          event,
          !registration.runnableOnly ||
            previousBindings.some(({ id }) => id === registration.id),
        )
      })
      handle(
        ADDON_HOTKEY_CHANNELS.unregister,
        (event, id: unknown, token: unknown) => {
          if (typeof id !== 'string' || typeof token !== 'string') return
          const hadBinding = addonHotkeys
            .bindings()
            .some((binding) => binding.id === id)
          if (!addonHotkeys.unregister(id, token)) return
          syncAddonCommands(event, hadBinding)
        },
      )
      handle(
        ADDON_HOTKEY_CHANNELS.save,
        async (event, id: unknown, shortcut: unknown) => {
          await loadAddonHotkeys()
          if (typeof id !== 'string' || typeof shortcut !== 'string')
            throw new Error('Choose a supported key combination.')
          const bindings = await addonHotkeys.setOverride(id, shortcut)
          event.sender.send(ADDON_HOTKEY_CHANNELS.changed, bindings)
          return bindings
        },
      )
      handle(ADDON_HOTKEY_CHANNELS.reset, async (event, id: unknown) => {
        await loadAddonHotkeys()
        if (typeof id !== 'string')
          throw new Error('This addon command is not available.')
        const bindings = await addonHotkeys.resetOverride(id)
        event.sender.send(ADDON_HOTKEY_CHANNELS.changed, bindings)
        return bindings
      })
      handle(
        GLOBAL_SHORTCUT_CHANNELS.register,
        (event, id: unknown, accelerator: unknown, token: unknown) => {
          globalShortcuts.register(id, accelerator, token, invokeGlobalShortcut)
          const pending = pendingGlobalShortcut
          if (
            pending &&
            pending.id === id &&
            pending.accelerator === accelerator
          ) {
            pendingGlobalShortcut = null
            event.sender.send(GLOBAL_SHORTCUT_CHANNELS.invoked, { id, token })
          }
        },
      )
      handle(
        GLOBAL_SHORTCUT_CHANNELS.unregister,
        (_event, id: unknown, token: unknown) => {
          globalShortcuts.unregister(id, token)
        },
      )
      handle(HOTKEY_CHANNELS.save, async (event, value: unknown) => {
        trustedWindow(event)
        const next = await saveHotkeys(value)
        addonHotkeys.setCoreHotkeys(next)
        installMenu()
        event.sender.send(
          ADDON_HOTKEY_CHANNELS.changed,
          addonHotkeys.bindings(),
        )
        return next
      })
      handle(HOTKEY_CHANNELS.record, (event, value: unknown) => {
        const window = trustedWindow(event)
        if (typeof value !== 'boolean')
          throw new Error('Could not record this shortcut. Try again.')
        recordingHotkey = value
        window.webContents.setIgnoreMenuShortcuts(value)
      })
      handle(DOCUMENT_CHANNELS.transferOpen, (event, id: unknown) => {
        if (typeof id !== 'string' || !id || id.length > 128)
          throw new Error('Invalid document transfer identity.')
        const document = getDocumentForTab(id)
        if (!document)
          throw new Error('The document source is not loaded. Try again.')
        return documentTransfers.encode(event.sender.id, document, false, true)
      })
      handle(DOCUMENT_CHANNELS.transferRead, (event, request: unknown) =>
        documentTransfers.read(event.sender.id, request),
      )
      handle(DOCUMENT_CHANNELS.transferFinish, (event, request: unknown) =>
        documentTransfers.finish(event.sender.id, request),
      )
      handle(DOCUMENT_CHANNELS.transferAbort, (event, request: unknown) =>
        documentTransfers.abort(event.sender.id, request),
      )
      handle(DOCUMENT_CHANNELS.get, (event) => {
        trustedWindow(event)
        return getDocument()
      })
      handle(DOCUMENT_CHANNELS.selectTab, (event, id: unknown) =>
        runFileOperation(event, (window) => selectDocumentTab(window, id)),
      )
      handle(
        DOCUMENT_CHANNELS.focusTab,
        (event, id: unknown, expected: unknown) =>
          readAfterFileOperation(event, (window) =>
            focusDocumentTab(window, id, expected, (prompt) =>
              runFileOperation(event, prompt),
            ),
          ),
      )
      handle(DOCUMENT_CHANNELS.closeTab, (event, id: unknown) =>
        runFileOperation(event, (window) => closeDocumentTab(window, id)),
      )
      handle(
        DOCUMENT_CHANNELS.closeTabs,
        (event, ids: unknown, preferred: unknown) =>
          runFileOperation(event, (window) =>
            closeDocumentTabs(window, ids, preferred),
          ),
      )
      handle(
        DOCUMENT_CHANNELS.moveTab,
        (event, id: unknown, beforeId: unknown) =>
          runFileOperation(event, async () => moveDocumentTab(id, beforeId)),
      )
      handle(DOCUMENT_CHANNELS.tabsEnabled, (event, enabled: unknown) =>
        runFileOperation(event, (window) => setTabsEnabled(window, enabled)),
      )
      startRecoveryJournal(getUnsavedNotes, (message) =>
        mainWindow?.webContents.send(HISTORY_CHANNELS.notice, message),
      )
      handle(RECOVERY_CHANNELS.list, () => waitingRecovery())
      handle(RECOVERY_CHANNELS.later, () => dismissRecovery())
      handle(RECOVERY_CHANNELS.discard, (_event, id: unknown) =>
        discardRecovery(id),
      )
      handle(RECOVERY_CHANNELS.restore, (event, id: unknown) =>
        runFileOperation(event, async (window) => {
          const copy = await waitingCopy(id)
          if (!copy) throw new Error('This recovery copy is no longer here.')
          let opened: Awaited<ReturnType<typeof openRecovered>>
          try {
            opened = await openRecovered(window, copy, () => recoveryText(copy))
          } catch (error) {
            // A note's tab or a new one may be showing by now: the window follows.
            console.error('Could not open a recovery copy:', error)
            window.webContents.send(
              HISTORY_CHANNELS.notice,
              'Hibi could not read this recovery copy. It stays waiting.',
            )
            return getDocument()
          }
          // The text is open now. A copy that can't be written says so at its next try.
          if (opened)
            await recoveryOpened(copy.id, opened.tabId).catch(
              (error: unknown) =>
                console.error('Could not write a recovery copy:', error),
            )
          return opened
        }),
      )
      handle(RECOVERY_CHANNELS.settings, () => recoverySettings())
      handle(RECOVERY_CHANNELS.preview, (_event, next: unknown) =>
        previewRecoverySettings(next),
      )
      handle(RECOVERY_CHANNELS.setSettings, (_event, next: unknown) =>
        setRecoverySettings(next),
      )
      handle(HISTORY_CHANNELS.list, (event) =>
        readAfterFileOperation(event, () => listVersions(getDocumentPath())),
      )
      handle(HISTORY_CHANNELS.preview, (event, id: unknown) =>
        readAfterFileOperation(event, () =>
          previewVersion(getDocumentPath(), id),
        ),
      )
      handle(HISTORY_CHANNELS.restore, (event, id: unknown) =>
        runFileOperation(event, async (window) => {
          const content = readVersionChunks(getDocumentPath(), id)
          if (!(await confirmDiscard(window))) return null
          return restoreDocument(window, content)
        }),
      )
      // Not a file operation: tab closes wait on these.
      handle(
        UNDO_HISTORY_CHANNELS.store,
        (event, tabId: unknown, history: unknown) => {
          trustedWindow(event)
          const document = getSavedDocument(tabId)
          return document
            ? storeUndoHistory(document.path, document.saved, history)
            : undefined
        },
      )
      handle(
        NOTE_PLACE_CHANNELS.remember,
        (event, tabId: unknown, place: unknown) => {
          trustedWindow(event)
          const document = getSavedDocument(tabId)
          if (!document || typeof tabId !== 'string') return
          const store = getDocumentSourceFor(tabId)
          return rememberNotePlace(store, document.path, place)
        },
      )
      handle(UNDO_HISTORY_CHANNELS.flushed, (event, token: unknown) => {
        trustedWindow(event)
        acceptUndoHistoryFlushed(token)
      })
      handle(
        UNDO_HISTORY_CHANNELS.read,
        (event, tabId: unknown, version: unknown) =>
          readAfterFileOperation(event, async () => {
            const document = getSavedDocument(tabId)
            return document && document.saved.version === version
              ? readUndoHistory(document.path, document.saved)
              : null
          }),
      )
      handle(UNDO_HISTORY_CHANNELS.keep, (event) => {
        trustedWindow(event)
        return keepsUndoHistory()
      })
      handle(UNDO_HISTORY_CHANNELS.setKeep, (event, keep: unknown) => {
        trustedWindow(event)
        return setKeepUndoHistory(keep)
      })
      handle(UNDO_HISTORY_CHANNELS.clear, (event) => {
        trustedWindow(event)
        return clearUndoHistory()
      })
      handle(DOCUMENT_CHANNELS.pdfImage, (event, source, revision) => {
        trustedWindow(event)
        return readPdfImage(source, revision)
      })
      handle(
        DOCUMENT_CHANNELS.image,
        async (event, source: unknown, revision: unknown) => {
          trustedWindow(event)
          if (typeof source !== 'string' || revision !== getDocument().revision)
            return null
          const path = getDocumentPath()
          const image = await readDocumentImage(source, path, workspaceRoot())
          return revision === getDocument().revision &&
            path === getDocumentPath()
            ? image
            : null
        },
      )
      let legacyWorkspaceListeners = false
      handle(WORKSPACE_CHANNELS.legacySubscribe, (event, enabled: unknown) => {
        trustedWindow(event)
        legacyWorkspaceListeners = enabled === true
      })
      handle(WORKSPACE_CHANNELS.get, (event) => {
        trustedWindow(event)
        return getWorkspace(undefined, true)
      })
      handle(WORKSPACE_CHANNELS.header, (event) => {
        trustedWindow(event)
        return getWorkspaceHeader()
      })
      handle(WORKSPACE_CHANNELS.viewPage, (event, request: unknown) =>
        readAfterFileOperation(event, async () =>
          readWorkspaceViewPage(
            request as import('../shared/workspace-view').WorkspaceViewPageRequest,
          ),
        ),
      )
      handle(
        MEDIA_CHANNELS.attach,
        (event, files: unknown, revision: unknown) =>
          runFileOperation(event, (window) =>
            attachMedia(window, files, revision, workspaceRoot()),
          ),
      )
      handle(
        MEDIA_CHANNELS.formatLink,
        (event, href: unknown, label: unknown) => {
          trustedWindow(event)
          return formatDocumentLink(href, label)
        },
      )
      handle(
        MEDIA_CHANNELS.open,
        (event, path: unknown, includeEntries: unknown) =>
          runFileOperation(event, (window) =>
            openDroppedFile(window, path, includeEntries !== false),
          ),
      )
      handle(
        MEDIA_CHANNELS.read,
        (event, source: unknown, revision: unknown) => {
          trustedWindow(event)
          if (typeof source !== 'string' || typeof revision !== 'number')
            return null
          return readDocumentMedia(source, revision)
        },
      )
      handle(
        MEDIA_CHANNELS.resolve,
        (event, source: unknown, revision: unknown, request: unknown) => {
          trustedWindow(event)
          if (
            typeof source !== 'string' ||
            typeof revision !== 'number' ||
            typeof request !== 'string' ||
            !request ||
            request.length > 128
          )
            return null
          return documentMedia.resolve(source, revision, request)
        },
      )
      handle(MEDIA_CHANNELS.cancel, (event, request: unknown) => {
        trustedWindow(event)
        if (typeof request === 'string' && request.length <= 128)
          documentMedia.cancel(request)
      })
      handle(
        MEDIA_CHANNELS.refreshRemote,
        (event, source: unknown, tab: unknown) => {
          trustedWindow(event)
          return refreshRemoteImage(source, remoteImagePlace(tab), manualFetch)
        },
      )
      handle(WORKSPACE_CHANNELS.snapshot, (event) =>
        readAfterFileOperation(event, snapshotWorkspace),
      )
      handle(WORKSPACE_CHANNELS.changeSnapshot, (event) =>
        readAfterFileOperation(event, async () => workspaceChangeSnapshot()),
      )
      handle(
        WORKSPACE_CHANNELS.listPage,
        (event, owner: unknown, request: unknown) => {
          const activation = fileOwner(owner)
          if (!activation) return addonFileUnavailable()
          return readAfterFileOperation(event, async () => {
            const result = listWorkspaceEntryPage(
              request as import('../shared/workspace').WorkspaceEntryPageRequest,
            )
            return isAddonActivationCurrent(
              activation.id,
              activation.generation,
            )
              ? result
              : addonFileUnavailable()
          })
        },
      )
      handle(
        WORKSPACE_CHANNELS.readText,
        (event, owner: unknown, target: unknown, path: unknown) =>
          readAddonFile(event, owner, () =>
            readWorkspaceText(target as WorkspaceTarget, path),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.readBinary,
        (event, owner: unknown, target: unknown, path: unknown) =>
          readAddonFile(event, owner, () =>
            readWorkspaceBinary(target as WorkspaceTarget, path),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.createText,
        (
          event,
          owner: unknown,
          target: unknown,
          path: unknown,
          markdown: unknown,
        ) =>
          mutateAddonFile(event, owner, (isCurrent) =>
            createWorkspaceText(
              target as WorkspaceTarget,
              path,
              markdown,
              isCurrent,
            ),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.createBinary,
        (
          event,
          owner: unknown,
          target: unknown,
          path: unknown,
          bytes: unknown,
        ) =>
          mutateAddonFile(event, owner, (isCurrent) =>
            createWorkspaceBinary(
              target as WorkspaceTarget,
              path,
              bytes,
              isCurrent,
            ),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.updateText,
        (
          event,
          owner: unknown,
          target: unknown,
          path: unknown,
          expectedVersion: unknown,
          markdown: unknown,
          options: unknown,
        ) =>
          mutateAddonFile(event, owner, (isCurrent) =>
            updateWorkspaceText(
              target as WorkspaceTarget,
              path,
              expectedVersion,
              markdown,
              options,
              isCurrent,
            ),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.renameFile,
        (
          event,
          owner: unknown,
          target: unknown,
          sourcePath: unknown,
          destinationPath: unknown,
          expectedVersion: unknown,
        ) =>
          mutateAddonFile(event, owner, async (isCurrent) => {
            const root = workspaceRoot()
            const result = await renameWorkspaceFile(
              target as WorkspaceTarget,
              sourcePath,
              destinationPath,
              expectedVersion,
              isCurrent,
            )
            // A note an addon moves keeps its undo history, as one Hibi
            // moves does; a move that kept both names moved nothing. It goes
            // by the note's real path, whatever case the addon spelled it in.
            if (root && result.ok && result.value.sourceRemoved) {
              const moved = join(root, result.value.destinationPath)
              void relocateUndoHistory(
                join(root, result.value.path),
                await realpath(moved).catch(() => moved),
              ).catch((error: unknown) =>
                console.error('Could not move undo history:', error),
              )
            }
            return result
          }),
      )
      handle(
        WORKSPACE_CHANNELS.trashFile,
        (
          event,
          owner: unknown,
          target: unknown,
          path: unknown,
          expectedVersion: unknown,
        ) =>
          mutateAddonFile(event, owner, (isCurrent) =>
            trashWorkspaceFile(
              target as WorkspaceTarget,
              path,
              expectedVersion,
              async (file) => {
                // Kept histories go by the note's real path, whatever case
                // the addon spelled it in.
                const note = await realpath(file).catch(() => file)
                await shell.trashItem(file)
                // Open notes aren't trashed here, so no tab sends steps later.
                void removeUndoHistory(note).catch((error: unknown) =>
                  console.error('Could not remove undo history:', error),
                )
              },
              isCurrent,
            ),
          ),
      )
      handle(WORKSPACE_CHANNELS.index, (event, verifyAll: unknown) =>
        readAfterFileOperation(event, () => indexWorkspace(verifyAll === true)),
      )
      handle(WORKSPACE_CHANNELS.queryReferences, (event, request: unknown) =>
        readAfterFileOperation(event, () =>
          import('./workspace-metadata-query').then((module) =>
            module.queryWorkspaceReferences(
              request,
              getOpenDocumentVersions,
              String(event.sender.id),
            ),
          ),
        ),
      )
      const tableLayoutTarget = (tabId: unknown) => {
        if (typeof tabId !== 'string' || !tabId || tabId.length > 128)
          throw new Error('Invalid document identity.')
        const root = workspaceRoot()
        const path = workspaceRelativePath(getDocumentPathForTab(tabId))
        return root && path ? { root, path } : null
      }
      handle(TABLE_LAYOUT_CHANNELS.read, (event, tabId: unknown) =>
        readAfterFileOperation(event, async () => {
          const target = tableLayoutTarget(tabId)
          return target ? readTableLayout(target.root, target.path) : null
        }),
      )
      handle(
        TABLE_LAYOUT_CHANNELS.write,
        (event, tabId: unknown, tables: unknown) =>
          readAfterFileOperation(event, async () => {
            const target = tableLayoutTarget(tabId)
            if (target) await writeTableLayout(target.root, target.path, tables)
          }),
      )
      handle(
        WORKSPACE_CHANNELS.action,
        (event, input: unknown, includeEntries: unknown) =>
          runFileOperation(event, (window) =>
            workspaceAction(window, input, includeEntries !== false),
          ),
      )
      handle(
        WORKSPACE_CHANNELS.reveal,
        (event, path: unknown, target: unknown) => {
          trustedWindow(event)
          return revealWorkspaceEntry(path, target)
        },
      )
      handle(WORKSPACE_CHANNELS.open, (event, includeEntries: unknown) =>
        runWorkspaceOpen(
          event,
          (window) => openWorkspace(window, includeEntries !== false),
          includeEntries !== false,
        ),
      )
      handle(IMPORT_CHANNELS.list, (event) => {
        trustedWindow(event)
        return import('./imports').then((module) => module.listImporters())
      })
      handle(IMPORT_CHANNELS.cancel, (event) => {
        cancelImport(trustedWindow(event).id)
      })
      handle(IMPORT_CHANNELS.run, (event, request: unknown) =>
        runCancellableImport(trustedWindow(event).id, (signal) =>
          runFileOperation(event, (window) =>
            import('./imports').then((module) =>
              module.importIntoWorkspace(window, request, signal),
            ),
          ),
        ),
      )
      handle(WORKSPACE_SETTINGS_CHANNELS.get, (event) =>
        readAfterFileOperation(event, getWorkspaceSettings),
      )
      handle(WORKSPACE_SETTINGS_CHANNELS.update, (event, input: unknown) =>
        runFileOperation(event, (window) =>
          updateWorkspaceSettings(window, input),
        ),
      )
      handle(
        WORKSPACE_CHANNELS.recent,
        (event) => {
          trustedWindow(event)
          return getRecentWorkspaces()
        },
        Promise.resolve(),
      )
      handle(
        WORKSPACE_CHANNELS.openRecent,
        (event, id: unknown, includeEntries: unknown) =>
          runWorkspaceOpen(
            event,
            () => openRecentWorkspace(id, includeEntries !== false),
            includeEntries !== false,
          ),
      )
      handle(WORKSPACE_CHANNELS.known, (event) => {
        trustedWindow(event)
        return getKnownWorkspaces()
      })
      handle(
        WORKSPACE_CHANNELS.setKnown,
        (event, id: unknown, action: unknown) => {
          trustedWindow(event)
          return setKnownWorkspace(id, action)
        },
      )
      handle(WORKSPACE_CHANNELS.deleteKnown, (event, id: unknown) =>
        runFileOperation(event, (window) => deleteKnownWorkspace(window, id)),
      )
      handle(WORKSPACE_CHANNELS.refresh, (event, includeEntries: unknown) => {
        trustedWindow(event)
        return refreshWorkspace(null, includeEntries !== false)
      })
      handle(
        WORKSPACE_CHANNELS.openFile,
        (event, path: unknown, target: unknown) =>
          runFileOperation(event, (window) =>
            openWorkspaceFile(window, path, target),
          ),
      )
      observeWorkspace((change) => {
        documentMedia.invalidate(change)
        mainWindow?.webContents.send(WORKSPACE_CHANNELS.headerChanged, change)
        if (legacyWorkspaceListeners)
          mainWindow?.webContents.send(
            WORKSPACE_CHANNELS.changed,
            getWorkspace(undefined, true),
            change,
          )
      })
      subscribeWorkspaceChanges((change) => {
        const contents = mainWindow?.webContents
        if (!contents) return
        contents.send(WORKSPACE_CHANNELS.changedV2, change)
        foundationsIpcBenchmark?.send(WORKSPACE_CHANNELS.changedV2, change)
      }, false)
      observeKnownWorkspaces((known) =>
        mainWindow?.webContents.send(WORKSPACE_CHANNELS.listChanged, known),
      )
      handle(DOCUMENT_CHANNELS.update, (event, value: unknown) => {
        const window = editingWindow(event)
        if (
          typeof value !== 'string' ||
          value.length > MAX_JOURNAL_INSERT_UNITS
        )
          throw new Error('Invalid document change.')
        updateDocument(value)
        updateDocumentEdited(window)
        recoveryChanged()
      })
      handle(DOCUMENT_CHANNELS.append, (event, change: unknown) => {
        const window = editingWindow(event)
        const ack = appendDocumentChange(change)
        updateDocumentEdited(window, ack.tabId)
        recoveryChanged()
        return ack
      })
      handle(DOCUMENT_CHANNELS.recoveryHead, (event, tabId: unknown) => {
        trustedWindow(event)
        if (typeof tabId !== 'string' || !tabId || tabId.length > 128)
          throw new Error('Invalid document recovery identity.')
        return journalHead(getDocumentSourceFor(tabId))
      })
      handle(
        DOCUMENT_CHANNELS.verifyCheckpoint,
        (event, checkpoint: unknown) => {
          trustedWindow(event)
          return checkpointVerifier.begin(checkpoint)
        },
      )
      handle(DOCUMENT_CHANNELS.checkpointChunk, (event, chunk: unknown) => {
        trustedWindow(event)
        return checkpointVerifier.append(chunk)
      })
      handle(DOCUMENT_CHANNELS.checkpointFinish, (event, request: unknown) => {
        trustedWindow(event)
        return checkpointVerifier.finish(request)
      })
      handle(DOCUMENT_CHANNELS.checkpointAbort, (event, request: unknown) => {
        trustedWindow(event)
        checkpointVerifier.abort(request)
      })
      handle(DOCUMENT_CHANNELS.open, (event) =>
        runFileOperation(event, openDocument),
      )
      handle(DOCUMENT_CHANNELS.external, (event) =>
        runFileOperation(event, async (window) => {
          let document = null
          const errors: string[] = []
          try {
            const hadWorkspace = Boolean(workspaceRoot())
            await openStartupWorkspace(window, externalFiles.length > 0)
            if (!hadWorkspace && workspaceRoot()) document = getDocument()
          } catch (error) {
            errors.push(
              error instanceof Error
                ? error.message
                : 'Could not open the startup workspace.',
            )
          }
          // Cancel keeps one note as it is; the other files still open,
          // and another name for the kept note does not ask again.
          const kept = new Set<string>()
          for (const path of externalFiles.splice(0)) {
            try {
              if (!isOpenableName(path))
                throw new Error('Unsupported document format.')
              const file = await realpath(path).catch(() => path)
              if (kept.has(file)) continue
              const opened = await loadDocument(window, path)
              if (opened) document = opened
              else kept.add(file)
            } catch (error) {
              const message =
                error instanceof Error ? error.message : 'Could not open file.'
              // A message that already names the file is not prefixed with it.
              errors.push(
                message.includes(basename(path))
                  ? message
                  : `${basename(path)}: ${message}`,
              )
            }
          }
          return { document, errors }
        }),
      )
      handle(DOCUMENT_CHANNELS.navigate, (event, direction: unknown) =>
        runFileOperation(event, (window) =>
          navigateDocument(window, direction),
        ),
      )
      handle(
        DOCUMENT_CHANNELS.link,
        (event, href: unknown, revision: unknown) =>
          runFileOperation(event, (window) =>
            openDocumentLink(window, href, revision),
          ),
      )
      handle(DOCUMENT_CHANNELS.remote, (event, url: unknown) =>
        runFileOperation(event, (window) => openRemoteDocument(window, url)),
      )
      handle(DOCUMENT_CHANNELS.new, (event) =>
        runFileOperation(event, newDocument),
      )
      handle(DOCUMENT_CHANNELS.save, (event, saveAs: unknown) => {
        if (typeof saveAs !== 'boolean')
          throw new Error('Could not read the save request. Try saving again.')
        return runFileOperation(event, async (window) => {
          const previous = getDocumentPath()
          const pending = getDocument().ephemeral
          const saved = await saveDocument(
            window,
            saveAs,
            join(workspaceRoot() ?? '', getDocument().name),
          )
          if (saved)
            await documentFileChanged(
              window,
              previous,
              getDocumentPath(),
              pending || previous !== getDocumentPath(),
            )
          return saved
        })
      })
      handle(
        DOCUMENT_CHANNELS.saveTarget,
        (
          event,
          owner: unknown,
          tabId: unknown,
          revision: unknown,
          contentVersion: unknown,
        ) => {
          const activation = fileOwner(owner)
          if (!activation) return { status: 'stale', document: null }
          return runFileOperation(event, async (window) => {
            const path =
              typeof tabId === 'string' ? getDocumentPathForTab(tabId) : null
            const result = await saveTargetDocument(
              window,
              tabId,
              revision,
              contentVersion,
              () =>
                isAddonActivationCurrent(activation.id, activation.generation),
            )
            if (result.status === 'saved' && path)
              await documentFileChanged(window, path, path, false)
            return result
          })
        },
      )
      handle(
        DOCUMENT_CHANNELS.autosave,
        (event, tabId: unknown, revision: unknown) => {
          trustedWindow(event)
          // Closing refuses file operations until its prompts are answered.
          if (fileOperation || closing)
            return { status: 'skipped', document: null }
          return runFileOperation(event, async (window) => {
            const target =
              typeof tabId === 'string' ? getDocumentPathForTab(tabId) : null
            let result: AutosaveResult
            try {
              result = await autosaveDocument(window, tabId, revision)
            } catch (error) {
              if (fileReadOnly(error))
                return {
                  status: 'held',
                  document: null,
                  message: (error as Error).message,
                }
              if ((error as NodeJS.ErrnoException).code === 'EHISTORY')
                return {
                  status: 'held',
                  document: null,
                  message: (error as Error).message,
                }
              if (!fileHeldOpen(error)) throw error
              return { status: 'held', document: null }
            }
            if (result.status === 'saved')
              await documentFileChanged(window, target, target, false)
            return result
          })
        },
      )
      handle(
        DOCUMENT_CHANNELS.exportPdf,
        (event, tabId: unknown, html: unknown) =>
          runFileOperation(event, (window) => exportPdf(window, tabId, html)),
      )
      handle(DOCUMENT_CHANNELS.rename, (event, name: unknown) =>
        runFileOperation(event, async (window) => {
          const previous = getDocumentPath()
          const pending = getDocument().ephemeral
          const root = workspaceRoot()
          const renamed = await renameWithTableLayout(
            () => renameDocument(name, window),
            () =>
              pending || previous === getDocumentPath()
                ? null
                : [
                    root,
                    workspaceRelativePath(previous),
                    workspaceRelativePath(getDocumentPath()),
                  ],
          )
          if (previous !== getDocumentPath())
            await documentFileChanged(
              window,
              previous,
              getDocumentPath(),
              !pending,
            )
          return renamed
        }),
      )
      // Hibi's own appearance hides macOS appearance changes from nativeTheme.
      if (process.platform === 'darwin') {
        const subscription = systemPreferences.subscribeNotification(
          'AppleInterfaceThemeChangedNotification',
          applyAppIcon,
        )
        app.once('will-quit', () =>
          systemPreferences.unsubscribeNotification(subscription),
        )
      }
      nativeTheme.on('updated', () => {
        applyAppIcon()
        mainWindow?.setBackgroundColor(appearanceColors().background)
        if (process.platform !== 'darwin' && !windowControlsHidden())
          mainWindow?.setTitleBarOverlay(titleBarColors())
        refreshAddonWindowColors()
      })
      // Only an existing plugin profile can carry a persisted full-access grant.
      // This is a readiness hint; the store still verifies every hash and grant below.
      if (existsSync(join(app.getPath('userData'), 'obsidian', 'global')))
        await addonsReady
      if (
        getAddonStates().some(
          (state) => state.id === 'obsidian' && state.enabled,
        )
      ) {
        const workspace = await ensureDesktopWorkspace()
        await workspace.initialize()
      }
      handle(OBSIDIAN_DESKTOP.restore, (event) => {
        const restored = desktopWorkspace?.restore(event)
        return restored
          ? {
              ...restored,
              documents: restored.documents.map((document) =>
                documentTransfers.encode(
                  event.sender.id,
                  document,
                  false,
                  true,
                ),
              ),
            }
          : null
      })
      handle(OBSIDIAN_DESKTOP.ready, (event) => desktopWorkspace?.ready(event))
      windowSetupReady = true
      createWindow()
      await preferences
      installMenu()
      await updatesReady
      startUpdateChecks()
      // Once a launch, after it settles: notes missing for 30 days let go of
      // their kept undo history.
      setTimeout(
        () =>
          void pruneUndoHistory().catch((error: unknown) =>
            console.error('Could not prune undo history:', error),
          ),
        15_000,
      ).unref()
    })
    .catch((error: unknown) => {
      console.error('startup failed:', error)
      void showStartupError(error)
    })
}
