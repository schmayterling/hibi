import { ArrowLeft, CircleX, ExternalLink, Search } from 'lucide-react'
import {
  Component,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { AddonState } from '../../addons/api'
import type { AppInfo } from '../../shared/desktop'
import { type DocumentView, isDocumentView } from '../../shared/document-types'
import { actions, type Hotkeys } from '../../shared/hotkeys'
import type { OutdatedAddon } from '../../shared/sideload'
import { ColorschemeSettings } from '../../ui/ColorschemeSettings'
import {
  Button,
  IconButton,
  Panel,
  PanelMessage,
  Select,
  SettingRow,
  Slider,
  TextInput,
  Toggle,
} from '../../ui/Controls'
import { DocumentNotice } from '../../ui/DocumentNotice'
import { Sidebar, type SidebarItem, type SidebarProps } from '../../ui/Sidebar'
import {
  SettingsDiscovery,
  SettingsPageVisible,
  settingsIndex,
} from '../../ui/settings-index'
import { uiCase } from '../../ui/ui-case'
import {
  type AddonInstallTarget,
  AddonMetadata,
  type AddonRequest,
  AddonSecuritySettings,
  AddonSettings,
  useAddonReadme,
} from './AddonSettings'
import { AppIconSettings } from './AppIconSettings'
import { AutosaveSettings } from './AutosaveSettings'
import { addonRegistry } from './addon-registry'
import { addons } from './addons'
import { CodeSyntaxSettings } from './CodeSyntaxSettings'
import { colorschemes } from './colorschemes'
import { DependencySettings } from './DependencySettings'
import type { CursorSettings } from './EditorCursor'
import {
  defaultLineHeight,
  defaultParagraphSpacing,
  editorPreferences,
  lineHeightRange,
  paragraphSpacingRange,
  useEditorPreference,
} from './editor-preferences'
import { FormatsSettings } from './FormatsSettings'
import { HibiSettings } from './HibiSettings'
import { HotkeySettings } from './HotkeySettings'
import { tabIndent } from './indentation'
import { LicenseSettings } from './LicenseSettings'
import { ModalEditingSettings } from './ModalEditingSettings'
import { NotificationSettings } from './NotificationSettings'
import type { StatusBarVisibility } from './StatusBar'
import { SyntaxSettings } from './SyntaxSettings'
import {
  settingsCategories,
  settingsIcon,
  settingsNavigation,
} from './settings-categories'
import { settingsCategory, settingsPages } from './settings-pages'
import { ToolbarSettings } from './ToolbarSettings'
import { UndoHistorySettings } from './UndoHistorySettings'
import { WindowControlsSettings } from './WindowControlsSettings'
import { WorkspaceSettings } from './WorkspaceSettings'

class PluginSettingsBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <DocumentNotice
        title="Settings unavailable"
        message="Could not load this addon’s settings. Try again."
      >
        <button type="button" onClick={() => this.setState({ failed: false })}>
          Retry
        </button>
      </DocumentNotice>
    ) : (
      this.props.children
    )
  }
}

function SettingsPanel({
  id,
  label,
  category,
  children,
}: {
  id: string
  label: string
  category: string
  children: ReactNode
}) {
  return (
    <section
      id={`settings-${id}`}
      role="tabpanel"
      aria-labelledby={`category-${id}`}
      aria-label={label}
      hidden={category !== id}
    >
      {children}
    </section>
  )
}

function AddonUpdating() {
  return (
    <DocumentNotice
      title="Updating addon"
      message="These settings open again when the update finishes."
      busy
    />
  )
}

export function SettingsScreen({
  statusBar,
  onStatusBar,
  zen,
  onZen,
  discover,
  selected,
  settingTarget,
  onTargetShown,
  onCategory,
  onSetting,
  onBack,
  open,
  sidebarOpen,
  overlay,
  onSidebarClose,
  padding,
  onPadding,
  hideTitlebar,
  onHideTitlebar,
  info,
  onShowIntroduction,
  hotkeys,
  onHotkeys,
  addonStates,
  outdatedAddons,
  onAddonEnabled,
  onInstallAddon,
  onRemoveAddon,
  addonRequest,
  onAddonRequestDone,
  updatingAddons,
  resize,
  cursorSettings,
  onCursorSettings,
  showLineNumbers,
  onShowLineNumbers,
  spellCheck,
  onSpellCheck,
  showMarkdownMarkers,
  onShowMarkdownMarkers,
  focusOutlines,
  onFocusOutlines,
  defaultView,
  onDefaultView,
  tabsEnabled,
  tabsBusy,
  onTabsEnabled,
  onWorkspaceChanged,
}: {
  statusBar: StatusBarVisibility
  onStatusBar: (visibility: StatusBarVisibility) => void
  zen: boolean
  onZen: (enabled: boolean) => void
  discover: boolean
  selected: string
  settingTarget?: string | null
  onTargetShown?: (target: null) => void
  onCategory: (category: string) => void
  onWorkspaceChanged: () => Promise<void>
  onSetting: (category: string, id: string) => void
  onBack: () => void
  open: boolean
  sidebarOpen: boolean
  overlay: boolean
  onSidebarClose: () => void
  padding: number
  onPadding: (padding: number) => void
  hideTitlebar: boolean
  onHideTitlebar: (hide: boolean) => void
  info: AppInfo | null
  onShowIntroduction: () => void
  hotkeys: Hotkeys
  onHotkeys: (hotkeys: Hotkeys) => void
  addonStates: AddonState[]
  /** Installs made for addon API 1 or 2, listed for update or uninstall. */
  outdatedAddons: readonly OutdatedAddon[]
  onAddonEnabled: (id: string, enabled: boolean) => Promise<void>
  onInstallAddon: (target?: AddonInstallTarget) => Promise<void>
  onRemoveAddon: (id: string) => Promise<void>
  addonRequest?: AddonRequest | null
  onAddonRequestDone?: (key: number) => void
  /** Addons being updated; their settings stay closed so a restart cannot discard edits. */
  updatingAddons: ReadonlySet<string>
  resize: NonNullable<SidebarProps['resize']>
  cursorSettings: CursorSettings
  onCursorSettings: (settings: CursorSettings) => void
  showLineNumbers: boolean
  onShowLineNumbers: (show: boolean) => void
  spellCheck: boolean
  onSpellCheck: (enabled: boolean) => void
  showMarkdownMarkers: boolean
  onShowMarkdownMarkers: (enabled: boolean) => void
  focusOutlines: boolean
  onFocusOutlines: (enabled: boolean) => void
  defaultView: DocumentView
  onDefaultView: (view: DocumentView) => void
  tabsEnabled: boolean
  tabsBusy: boolean
  onTabsEnabled: (enabled: boolean) => void
}) {
  useEffect(() => {
    if (!open || !settingTarget) return
    let frame = 0
    const reveal = () => {
      const panel = window.document.getElementById(`settings-${selected}`)
      panel?.dispatchEvent(new Event('hibi:reveal-setting', { bubbles: true }))
      const row = panel?.querySelector<HTMLElement>(
        `[data-setting-id="${CSS.escape(settingTarget)}"]`,
      )
      const target =
        panel?.querySelector<HTMLElement>(`#${CSS.escape(settingTarget)}`) ??
        row
      if (!target?.getClientRects().length) return
      observer.disconnect()
      frame = requestAnimationFrame(() => {
        ;(row ?? target).scrollIntoView({ block: 'center', behavior: 'smooth' })
        const control =
          target === row
            ? (row.querySelector<HTMLElement>(
                'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)',
              ) ?? row)
            : target
        ;(control.matches(':disabled') ? (row ?? control) : control).focus({
          preventScroll: true,
        })
        onTargetShown?.(null)
      })
    }
    const observer = new MutationObserver(reveal)
    observer.observe(window.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    })
    reveal()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [open, settingTarget, selected, onTargetShown])
  useEffect(() => {
    if (open) void addonRegistry.loadDetails().catch(console.error)
  }, [open])
  const screen = useRef<HTMLElement>(null)
  const [syncPreviewScroll, setSyncPreviewScroll] = useEditorPreference(
    editorPreferences.syncPreviewScroll,
  )
  const openReadme = useAddonReadme()
  const wasOpen = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [searchSelection, setSearchSelection] = useState<string | null>(null)
  const indexed = useSyncExternalStore(
    settingsIndex.subscribe,
    settingsIndex.snapshot,
  )
  const registered = useSyncExternalStore(
    settingsPages.subscribe,
    settingsPages.snapshot,
  )
  const enabledPages = registered.pages.filter((page) =>
    addonStates.some(
      (state) =>
        state.id === page.owner && state.enabled && !state.blockedBy?.length,
    ),
  )
  const extraPages = enabledPages.filter(
    (page) => page.category !== `${page.owner}.appearance`,
  )
  const appearanceSections = enabledPages.filter(
    (page) => page.category === `${page.owner}.appearance`,
  )
  const searchable = [
    ...indexed,
    ...actions.map(({ id, label, category }) => ({
      id: `hotkey-${id}`,
      label,
      category: 'hotkeys',
      keywords: category,
    })),
  ]
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const searching = terms.length > 0
  useLayoutEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!opening) return
    const target = sidebarOpen
      ? (screen.current?.querySelector<HTMLElement>(
          '.settings-sidebar [role="tab"][aria-selected="true"]',
        ) ?? search.current)
      : screen.current?.querySelector<HTMLElement>('.settings-content')
    target?.focus({ preventScroll: true })
  }, [open, sidebarOpen])
  const casing = useSyncExternalStore(uiCase.subscribe, uiCase.snapshot)
  const indentation = useSyncExternalStore(
    tabIndent.subscribe,
    tabIndent.snapshot,
  )
  const pluginPages = addons.filter(
    (addon) =>
      (!!addon.manifest.fileExtensions?.length || addon.Settings) &&
      addonStates.some(
        (state) =>
          state.id === addon.manifest.id &&
          state.enabled &&
          !state.blockedBy?.length,
      ),
  )
  const items: SidebarItem[] = settingsNavigation(
    [
      ...settingsCategories,
      ...pluginPages.map(({ manifest }) => ({
        id: `plugin-${manifest.id}`,
        label: manifest.name,
        icon: settingsIcon(
          manifest.settings?.icon ??
            (manifest.fileExtensions?.length ? 'file-text' : 'puzzle'),
        ),
        category: settingsCategory(
          manifest.id,
          manifest.settings?.category ?? 'addons',
        ),
      })),
      ...extraPages.map((page) => ({
        ...page,
        icon: page.icon ?? settingsIcon(),
      })),
    ],
    registered.categories,
  )
  const category = items.some((item) => item.id === selected)
    ? selected
    : selected.startsWith('plugin-') || selected.startsWith('addon-')
      ? 'addons'
      : 'workspace'
  const matches = (text: string) =>
    terms.every((term) => text.toLocaleLowerCase().includes(term))
  const results = searching
    ? items.flatMap(({ section: _section, divider: _divider, ...item }) => {
        const children = searchable
          .filter(
            (setting) =>
              setting.category === item.id &&
              matches(`${item.label} ${setting.label} ${setting.keywords}`),
          )
          .map((setting) => ({
            id: `setting:${setting.category}:${setting.id}`,
            label: setting.label,
          }))
        return matches(item.label) || children.length
          ? [{ ...item, ...(children.length ? { children } : {}) }]
          : []
      })
    : []
  const selectResult = (id: string) => {
    setSearchSelection(id)
    const setting = searchable.find(
      (setting) => `setting:${setting.category}:${setting.id}` === id,
    )
    if (setting) onSetting(setting.category, setting.id)
    else onCategory(id)
  }
  const selectCategory = (id: string) => {
    if (searching) selectResult(id)
    else onCategory(id)
    if (overlay) {
      onSidebarClose()
      if (!id.startsWith('setting:'))
        requestAnimationFrame(() =>
          screen.current
            ?.querySelector<HTMLElement>('.settings-content')
            ?.focus({ preventScroll: true }),
        )
    }
  }

  return (
    <SettingsDiscovery value={true}>
      <main
        ref={screen}
        className="settings-screen"
        data-sidebar={sidebarOpen}
        data-sidebar-overlay={overlay}
        aria-label="Settings"
        hidden={!open}
        inert={!open}
      >
        <Sidebar
          resize={{ ...resize, onCollapse: onSidebarClose }}
          open={sidebarOpen}
          overlay={overlay}
          onDismiss={onSidebarClose}
          className={`settings-sidebar${searching ? ' settings-searching' : ''}`}
          fadeEdges
          items={searching ? results : items}
          selected={searching ? (searchSelection ?? category) : category}
          onSelect={selectCategory}
          label={searching ? 'Settings search results' : 'Settings categories'}
          mode={searching ? 'tree' : 'tabs'}
          collapsible={false}
          empty={
            <Panel className="settings-search-empty">
              <PanelMessage
                icon={<Search size={32} strokeWidth={1.5} />}
                title="No matching settings"
              />
            </Panel>
          }
          idPrefix="category"
          panelPrefix="settings-"
          header={
            <>
              <div className="sidebar-items">
                <button type="button" onClick={onBack}>
                  <ArrowLeft size={16} aria-hidden />
                  <span className="sidebar-label">Back to app</span>
                </button>
              </div>
              <search className="settings-search" aria-label="Settings">
                <Search size={16} aria-hidden />
                <TextInput
                  ref={search}
                  aria-label="Search settings"
                  placeholder="Search settings…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && query) {
                      event.preventDefault()
                      event.stopPropagation()
                      setQuery('')
                    } else if (event.key === 'ArrowDown' && searching) {
                      event.preventDefault()
                      screen.current
                        ?.querySelector<HTMLElement>('[role="treeitem"]')
                        ?.focus()
                    }
                  }}
                />
                {query && (
                  <IconButton
                    aria-label="Clear settings search"
                    onClick={() => {
                      setQuery('')
                      search.current?.focus()
                    }}
                  >
                    <CircleX size={16} aria-hidden />
                  </IconButton>
                )}
              </search>
            </>
          }
          afterItems={
            !searching &&
            info && (
              <div className="settings-versions">
                <span>Hibi {info.version}</span>
                <span>Electron {info.electron}</span>
              </div>
            )
          }
        />
        <div
          className="settings-content"
          tabIndex={-1}
          inert={overlay && sidebarOpen}
        >
          <SettingsPanel id="hibi" label="About" category={category}>
            {(discover || (open && (category === 'hibi' || searching))) && (
              <HibiSettings
                info={info}
                onShowIntroduction={onShowIntroduction}
              />
            )}
          </SettingsPanel>
          <SettingsPanel id="licenses" label="Credits" category={category}>
            {/* License rows are not settings, so discovery skips their catalog read. */}
            {open && category === 'licenses' && <LicenseSettings />}
          </SettingsPanel>
          <SettingsPanel id="editor" label="Editor" category={category}>
            <h1>Editor</h1>
            <h2>Documents</h2>
            <div className="settings-group">
              <SettingRow
                id="document-tabs"
                label="Use tabs"
                description="Turn off to open one file at a time."
              >
                <Toggle
                  id="document-tabs"
                  aria-describedby="document-tabs-description"
                  checked={tabsEnabled}
                  aria-disabled={tabsBusy}
                  onChange={(event) => {
                    if (!tabsBusy) onTabsEnabled(event.target.checked)
                  }}
                />
              </SettingRow>
            </div>
            <h2>Writing</h2>
            <div className="settings-group">
              <SettingRow
                id="spell-check"
                label="Spell check"
                description="Check spelling in formatted text."
              >
                <Toggle
                  id="spell-check"
                  aria-describedby="spell-check-description"
                  checked={spellCheck}
                  onChange={(event) => onSpellCheck(event.target.checked)}
                />
              </SettingRow>
              <SettingRow
                id="markdown-markers"
                label="Show Markdown markers"
                description="Show formatting hints in the active block while editing formatted text."
              >
                <Toggle
                  id="markdown-markers"
                  aria-describedby="markdown-markers-description"
                  checked={showMarkdownMarkers}
                  onChange={(event) =>
                    onShowMarkdownMarkers(event.target.checked)
                  }
                />
              </SettingRow>
              <SettingRow
                id="tab-indent"
                label="Tab key indents"
                description="Turn off to move focus with Tab. Lists and tables keep their Tab behavior."
              >
                <Toggle
                  id="tab-indent"
                  aria-describedby="tab-indent-description"
                  checked={indentation.enabled}
                  onChange={(event) =>
                    tabIndent.set({ enabled: event.target.checked })
                  }
                />
              </SettingRow>
              <SettingRow
                id="indent-unit"
                label="Indent with"
                description="Used when a file has no indented lines yet."
              >
                <Select
                  id="indent-unit"
                  aria-describedby="indent-unit-description"
                  value={indentation.unit}
                  onChange={(event) =>
                    tabIndent.set({ unit: event.target.value })
                  }
                >
                  <option value={'\t'}>Tabs</option>
                  <option value="  ">2 spaces</option>
                  <option value="    ">4 spaces</option>
                </Select>
              </SettingRow>
            </div>
            <AutosaveSettings />
            <UndoHistorySettings />
            <h2>Layout</h2>
            <div className="settings-group">
              <SettingRow id="default-view" label="Default view">
                <Select
                  id="default-view"
                  value={defaultView}
                  onChange={(event) => {
                    const view = event.target.value
                    if (isDocumentView(view)) onDefaultView(view)
                  }}
                >
                  <option value="normal">Normal</option>
                  <option value="side-by-side">Side-by-side</option>
                  <option value="markdown">Source view</option>
                </Select>
              </SettingRow>
              <SettingRow
                id="sync-preview-scroll"
                label="Sync preview scrolling"
                description="Keep the source and preview aligned while scrolling in Side-by-side view. Turn off to scroll each pane independently. Typing and clicking in either pane still align the other pane."
              >
                <Toggle
                  id="sync-preview-scroll"
                  aria-describedby="sync-preview-scroll-description"
                  checked={syncPreviewScroll}
                  onChange={(event) =>
                    setSyncPreviewScroll(event.target.checked)
                  }
                />
              </SettingRow>
              <ReopenPlaceSetting />
              <SettingRow id="editor-padding" label="Content padding">
                <div className="setting-controls">
                  <div className="padding-control">
                    <Slider
                      id="editor-padding"
                      min="0"
                      max="96"
                      step="4"
                      value={padding}
                      onChange={(event) =>
                        onPadding(Number(event.target.value))
                      }
                    />
                    <output htmlFor="editor-padding">{padding} px</output>
                  </div>
                  <Button type="button" onClick={() => onPadding(48)}>
                    Reset to 48 px
                  </Button>
                </div>
              </SettingRow>
              <SpacingSettings />
              <SettingRow id="line-numbers" label="Show line numbers">
                <Toggle
                  id="line-numbers"
                  checked={showLineNumbers}
                  onChange={(event) => onShowLineNumbers(event.target.checked)}
                />
              </SettingRow>
            </div>
            {(discover || (open && (category === 'editor' || searching))) && (
              <ModalEditingSettings
                manifests={addons.map(({ manifest }) => manifest)}
                states={addonStates}
                openAddons={() => onCategory('addons')}
              />
            )}
          </SettingsPanel>
          <SettingsPanel id="syntax" label="Syntax" category={category}>
            <SyntaxSettings />
          </SettingsPanel>
          <SettingsPanel
            id="code-syntax"
            label="Code Highlight"
            category={category}
          >
            <CodeSyntaxSettings />
          </SettingsPanel>
          <SettingsPanel id="appearance" label="Appearance" category={category}>
            <h1>Appearance</h1>
            <h2>Interface text</h2>
            <div className="settings-group">
              <SettingRow id="lowercase-interface" label="Lowercase interface">
                <Toggle
                  id="lowercase-interface"
                  checked={casing === 'lowercase'}
                  onChange={(event) =>
                    uiCase.set(event.target.checked ? 'lowercase' : 'sentence')
                  }
                />
              </SettingRow>
            </div>
            <h2>Focus</h2>
            <div className="settings-group">
              <SettingRow
                id="focus-outlines"
                label="Focus outlines"
                description="Show a border around focused buttons, links, and navigation."
              >
                <Toggle
                  id="focus-outlines"
                  checked={focusOutlines}
                  onChange={(event) => onFocusOutlines(event.target.checked)}
                />
              </SettingRow>
            </div>
            <h2>Colors</h2>
            <ColorschemeSettings store={colorschemes} showLicense={false} />
            {appearanceSections.map(({ id, Content }) => (
              <PluginSettingsBoundary key={id}>
                <Suspense fallback={null}>
                  <Content />
                </Suspense>
              </PluginSettingsBoundary>
            ))}
            <AppIconSettings platform={info?.platform ?? 'darwin'} />
            <h2>Cursor</h2>
            <div className="settings-group">
              {(
                [
                  [
                    'style',
                    'Cursor style',
                    'Choose the cursor shape.',
                    [
                      ['bar', 'Line |'],
                      ['outline', 'Outline ▯'],
                      ['block', 'Filled ▮'],
                      ['underline', 'Underline _'],
                    ],
                  ],
                  [
                    'speed',
                    'Cursor blink',
                    'Choose how quickly the cursor blinks.',
                    [
                      ['fast', 'Fast'],
                      ['normal', 'Normal'],
                      ['slow', 'Slow'],
                    ],
                  ],
                  [
                    'animation',
                    'Cursor animation',
                    'Smooth fades and slides between positions. Blink moves instantly.',
                    [
                      ['smooth', 'Smooth'],
                      ['blink', 'Blink'],
                    ],
                  ],
                ] as const
              ).map(([key, label, description, options]) => (
                <SettingRow
                  key={key}
                  id={`cursor-${key}`}
                  label={label}
                  description={description}
                >
                  <Select
                    id={`cursor-${key}`}
                    aria-describedby={`cursor-${key}-description`}
                    value={cursorSettings[key]}
                    onChange={(event) =>
                      onCursorSettings({
                        ...cursorSettings,
                        [key]: event.target.value,
                      })
                    }
                  >
                    {options.map(([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                      </option>
                    ))}
                  </Select>
                </SettingRow>
              ))}
            </div>
            <h2>Window</h2>
            <div className="settings-group">
              {info?.platform === 'linux' && (
                <WindowControlsSettings
                  appliedHidden={info.windowControlsHidden}
                />
              )}
              <SettingRow id="status-bar" label="Status bar">
                <Select
                  id="status-bar"
                  value={statusBar}
                  onChange={(event) =>
                    onStatusBar(event.target.value as StatusBarVisibility)
                  }
                >
                  <option value="shown">Show</option>
                  <option value="auto">Auto-hide</option>
                  <option value="hidden">Hide</option>
                </Select>
              </SettingRow>
              <SettingRow
                id="zen-mode"
                label="Zen mode"
                description="Hide navigation, toolbars, and status while writing."
              >
                <Toggle
                  id="zen-mode"
                  checked={zen}
                  onChange={(event) => onZen(event.target.checked)}
                />
              </SettingRow>
              <SettingRow
                id="hide-titlebar"
                label="Hide top bar while typing"
                description="The bar returns when you pause or move your pointer to the top."
              >
                <Toggle
                  id="hide-titlebar"
                  aria-describedby="hide-titlebar-description"
                  checked={hideTitlebar}
                  onChange={(event) => onHideTitlebar(event.target.checked)}
                />
              </SettingRow>
            </div>
            <ToolbarSettings />
            <NotificationSettings />
          </SettingsPanel>
          <SettingsPanel id="hotkeys" label="Hotkeys" category={category}>
            {category === 'hotkeys' && (
              <HotkeySettings
                active={open}
                hotkeys={hotkeys}
                onChange={onHotkeys}
                platform={info?.platform ?? 'darwin'}
              />
            )}
          </SettingsPanel>
          <SettingsPanel id="addons" label="Addon Manager" category={category}>
            <AddonSettings
              addons={addons}
              states={addonStates}
              outdated={outdatedAddons}
              setEnabled={onAddonEnabled}
              install={onInstallAddon}
              remove={onRemoveAddon}
              request={addonRequest}
              onRequestDone={onAddonRequestDone}
              openSettings={onCategory}
            />
          </SettingsPanel>
          <SettingsPanel
            id="addon-security"
            label="Addon Security"
            category={category}
          >
            <AddonSecuritySettings />
          </SettingsPanel>
          <SettingsPanel
            id="dependencies"
            label="Dependencies"
            category={category}
          >
            <DependencySettings
              active={open && category === 'dependencies'}
              states={addonStates}
              openAddon={(id) =>
                onCategory(
                  items.some((item) => item.id === `plugin-${id}`)
                    ? `plugin-${id}`
                    : 'addons',
                )
              }
            />
          </SettingsPanel>
          <SettingsPanel id="formats" label="Formats" category={category}>
            <FormatsSettings
              active={open && category === 'formats'}
              addons={addons}
              states={addonStates}
              setEnabled={onAddonEnabled}
              open={onCategory}
            />
          </SettingsPanel>
          <SettingsPanel
            id="workspace"
            label="Workspace settings"
            category={category}
          >
            <WorkspaceSettings
              active={open && category === 'workspace'}
              onChanged={onWorkspaceChanged}
            />
          </SettingsPanel>
          {extraPages.map(({ id, label, Content, owner }) => (
            <SettingsPanel key={id} id={id} label={label} category={category}>
              <h1>{label}</h1>
              {updatingAddons.has(owner) ? (
                <AddonUpdating />
              ) : (
                (discover || (open && (searching || category === id))) && (
                  <SettingsPageVisible value={open && category === id}>
                    <PluginSettingsBoundary key={id}>
                      <Suspense
                        fallback={
                          <DocumentNotice title="Loading settings…" busy />
                        }
                      >
                        <Content />
                      </Suspense>
                    </PluginSettingsBoundary>
                  </SettingsPageVisible>
                )
              )}
            </SettingsPanel>
          ))}
          {pluginPages.map(({ manifest, Settings }) => (
            <SettingsPanel
              key={manifest.id}
              id={`plugin-${manifest.id}`}
              label={manifest.name}
              category={category}
            >
              <h1>
                <button
                  type="button"
                  className="plugin-readme-title"
                  aria-label={`${manifest.name} readme`}
                  aria-haspopup="dialog"
                  onClick={() => openReadme(manifest)}
                >
                  <span>{manifest.name}</span>
                  <ExternalLink size={16} aria-hidden />
                </button>
              </h1>
              <div className="plugin-summary">
                <p className="plugin-description">{manifest.description}</p>
                <AddonMetadata manifest={manifest} />
              </div>
              {!!manifest.fileExtensions?.length && (
                <>
                  <h2>Format</h2>
                  <div className="settings-group">
                    <SettingRow
                      id={`plugin-format-${manifest.id}`}
                      label="Enable format"
                      description={manifest.fileExtensions
                        .map((extension) => `.${extension}`)
                        .join(' · ')}
                    >
                      {manifest.id === 'markdown' ? (
                        <Toggle
                          id={`plugin-format-${manifest.id}`}
                          checked
                          disabled
                        />
                      ) : (
                        <Toggle
                          id={`plugin-format-${manifest.id}`}
                          checked={addonStates.some(
                            (state) =>
                              state.id === manifest.id && state.enabled,
                          )}
                          onChange={(event) =>
                            void onAddonEnabled(
                              manifest.id,
                              event.target.checked,
                            )
                          }
                        />
                      )}
                    </SettingRow>
                    <SettingRow
                      id={`plugin-controls-${manifest.id}`}
                      label="Rendering and highlighting"
                      description="Choose syntax features and code highlighting."
                    >
                      <Button onClick={() => onCategory('syntax')}>
                        Syntax
                      </Button>
                      <Button onClick={() => onCategory('code-syntax')}>
                        Code highlighting
                      </Button>
                    </SettingRow>
                  </div>
                </>
              )}
              {Settings && updatingAddons.has(manifest.id) ? (
                <AddonUpdating />
              ) : (
                Settings &&
                (discover ||
                  (open &&
                    (searching || category === `plugin-${manifest.id}`))) && (
                  <SettingsPageVisible
                    value={open && category === `plugin-${manifest.id}`}
                  >
                    <PluginSettingsBoundary key={manifest.id}>
                      <Suspense
                        fallback={
                          <DocumentNotice title="Loading settings…" busy />
                        }
                      >
                        <Settings />
                      </Suspense>
                    </PluginSettingsBoundary>
                  </SettingsPageVisible>
                )
              )}
            </SettingsPanel>
          ))}
        </div>
      </main>
    </SettingsDiscovery>
  )
}

function SpacingSettings() {
  const [lineHeight, setLineHeight] = useEditorPreference(
    editorPreferences.lineHeight,
  )
  const [paragraphSpacing, setParagraphSpacing] = useEditorPreference(
    editorPreferences.paragraphSpacing,
  )
  return (
    <>
      <SettingRow
        id="line-height"
        label="Line height"
        description="Set the height of each line in formatted text."
      >
        <div className="setting-controls">
          <div className="padding-control">
            <Slider
              id="line-height"
              aria-describedby="line-height-description"
              {...lineHeightRange}
              value={lineHeight}
              onChange={(event) => setLineHeight(Number(event.target.value))}
            />
            <output htmlFor="line-height">{lineHeight}</output>
          </div>
          <Button
            type="button"
            onClick={() => setLineHeight(defaultLineHeight)}
          >
            Reset to 1.75
          </Button>
        </div>
      </SettingRow>
      <SettingRow
        id="paragraph-spacing"
        label="Paragraph spacing"
        description="Set the space that Enter adds between paragraphs in formatted text."
      >
        <div className="setting-controls">
          <div className="padding-control">
            <Slider
              id="paragraph-spacing"
              aria-describedby="paragraph-spacing-description"
              {...paragraphSpacingRange}
              value={paragraphSpacing}
              onChange={(event) =>
                setParagraphSpacing(Number(event.target.value))
              }
            />
            <output htmlFor="paragraph-spacing">{paragraphSpacing} px</output>
          </div>
          <Button
            type="button"
            onClick={() => setParagraphSpacing(defaultParagraphSpacing)}
          >
            Reset to 8 px
          </Button>
        </div>
      </SettingRow>
    </>
  )
}

function ReopenPlaceSetting() {
  const [reopenPlace, setReopenPlace] = useEditorPreference(
    editorPreferences.reopenPlace,
  )
  return (
    <SettingRow
      id="reopen-place"
      label="Reopen notes where you left off"
      description="Open a saved note at the line you were reading, with the caret where you left it. Turn off to open notes at the top."
    >
      <Toggle
        id="reopen-place"
        aria-describedby="reopen-place-description"
        checked={reopenPlace}
        onChange={(event) => setReopenPlace(event.target.checked)}
      />
    </SettingRow>
  )
}
