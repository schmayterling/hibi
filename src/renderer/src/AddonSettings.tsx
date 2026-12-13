import { FileText, TriangleAlert } from 'lucide-react'
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { Addon, AddonManifest, AddonState } from '../../addons/api'
import { addonDefaultEnabled } from '../../shared/addon-defaults'
import type { AddonDirectoryEntry } from '../../shared/addon-directory'
import { addonPackageUrl } from '../../shared/addon-package'
import type { AddonTrustSettings } from '../../shared/addon-trust'
import { errorMessage } from '../../shared/errors'
import type { OutdatedAddon } from '../../shared/sideload'
import { sentenceCase } from '../../shared/ui-case'
import {
  Button,
  ControlRow,
  Panel,
  PanelMessage,
  SettingRow,
  Toggle,
} from '../../ui/Controls'
import { useDialogs } from '../../ui/DialogProvider'
import { SettingsFilter } from '../../ui/SettingsFilter'
import { useToasts } from '../../ui/Sonner'
import { AddonGarden, NoMatchingAddons, useAddonDirectory } from './AddonGarden'
import { addonRegistry } from './addon-registry'

const AddonReadme = lazy(() => import('./AddonReadme'))
const ObsidianCommunity = lazy(
  () => import('../../addons/obsidian/CommunityBrowser'),
)
const ObsidianInstalled = lazy(() =>
  import('../../addons/obsidian/CommunityBrowser').then((module) => ({
    default: module.InstalledObsidian,
  })),
)

export function useAddonReadme() {
  const dialogs = useDialogs()
  return (manifest: AddonManifest) =>
    dialogs.open({
      title: manifest.name,
      preserveTitleCase: true,
      size: 'wide',
      content: () => (
        <Suspense
          fallback={
            <Panel>
              <PanelMessage
                icon={<FileText size={28} />}
                title="Loading readme…"
                loading
              />
            </Panel>
          }
        >
          <AddonReadme id={manifest.id} />
        </Suspense>
      ),
    })
}

/** A state that changes what an addon can do, such as being unsigned or revoked. */
export function AddonNotice({
  tone,
  children,
}: {
  tone: 'warning' | 'danger'
  children: ReactNode
}) {
  return (
    <span className="addon-notice" data-tone={tone}>
      <TriangleAlert aria-hidden="true" size={14} />
      <span>{children}</span>
    </span>
  )
}

export function AddonMetadata({ manifest }: { manifest: AddonManifest }) {
  const unsigned = addonRegistry.trust(manifest.id) === 'unsigned'
  return (
    <>
      <span className="addon-metadata">
        <span>{sentenceCase(addonRegistry.origin(manifest.id))}</span>
        <span>{sentenceCase(manifest.kind ?? 'Extension')}</span>
        <span>v{manifest.version}</span>
        {!!manifest.network?.origins.length && (
          <span>
            {`Connects to: ${manifest.network.origins.map((origin) => new URL(origin).host).join(', ')}`}
          </span>
        )}
        {manifest.authors?.map((author) => (
          <span
            key={author.discordId ?? author.github ?? author.displayName}
            data-tooltip={
              author.discordId
                ? `Discord: ${author.discordId}`
                : author.github
                  ? `GitHub: ${author.github}`
                  : undefined
            }
            data-discord-id={author.discordId}
          >
            {author.displayName}
            {author.role ? ` · ${author.role}` : ''}
          </span>
        ))}
      </span>
      {unsigned && (
        <AddonNotice tone="warning">
          Unsigned. Hibi cannot confirm who made this addon.
        </AddonNotice>
      )}
    </>
  )
}

function matches(
  manifest: Pick<
    AddonManifest,
    'id' | 'name' | 'description' | 'kind' | 'version' | 'authors'
  >,
  query: string,
  origin = addonRegistry.origin(manifest.id),
) {
  return [
    manifest.id,
    manifest.name,
    manifest.description,
    manifest.kind,
    manifest.version,
    origin,
    ...(manifest.authors?.map((author) => author.displayName) ?? []),
  ]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase())
}

const categories = ['Features', 'Formats', 'Themes', 'Importers'] as const
type Category = (typeof categories)[number] | 'Obsidian'

function addonCategory(
  manifest: Pick<AddonManifest, 'kind' | 'fileExtensions' | 'importer'>,
): Category {
  if (manifest.kind === 'theme') return 'Themes'
  if (manifest.fileExtensions?.length) return 'Formats'
  if (manifest.importer) return 'Importers'
  return 'Features'
}

/** A `hibi://addons/…` link: reveal an addon, or offer a Hibi garden install. */
export type AddonRequest = { id: string; install: boolean; key: number }
export type AddonInstallTarget = string | { directoryId: string }

export function AddonSettings({
  addons,
  states,
  outdated = [],
  setEnabled,
  install,
  remove,
  request,
  onRequestDone,
  openSettings,
}: {
  addons: readonly Addon[]
  states: readonly AddonState[]
  /** Installs made for addon API 1 or 2, which Hibi lists but does not run. */
  outdated?: readonly OutdatedAddon[]
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  install: (target?: AddonInstallTarget) => Promise<void>
  remove: (id: string) => Promise<void>
  request?: AddonRequest | null | undefined
  onRequestDone?: ((key: number) => void) | undefined
  openSettings?: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category | null>(null)
  const [tab, setTab] = useState<AddonSource>('installed')
  const [busy, setBusy] = useState(false)
  const [obsidianCount, setObsidianCount] = useState(0)
  // Hibi garden may have an API 3 version of an outdated install.
  const { directory, retry } = useAddonDirectory(
    tab === 'garden' || outdated.length > 0,
  )
  const handled = useRef<number | null>(null)
  const restoreFocus = useRef<string | null>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const panel = toolbar.current?.closest('[role="tabpanel"]')
    const reveal = () => setCategory(null)
    panel?.addEventListener('hibi:reveal-setting', reveal)
    return () => panel?.removeEventListener('hibi:reveal-setting', reveal)
  }, [])
  useEffect(() => {
    if (!busy && restoreFocus.current) {
      const control = document.getElementById(restoreFocus.current)
      if (
        document.activeElement === document.body ||
        document.activeElement === control
      )
        control?.focus({ preventScroll: true })
      restoreFocus.current = null
    }
  })
  const dialogs = useDialogs()
  const openReadme = useAddonReadme()
  const toasts = useToasts()
  const statesById = new Map(states.map((state) => [state.id, state]))
  const manifests = new Map(
    addons.map(({ manifest }) => [manifest.id, manifest]),
  )
  const enabled = (id: string) => statesById.get(id)?.enabled ?? false
  // Revoked addons stay disabled, so Reset all leaves them alone.
  const defaultEnabled = (manifest: AddonManifest) =>
    !addonRegistry.revoked(manifest.id) &&
    addonDefaultEnabled(
      manifest.id,
      manifest.defaultEnabled,
      import.meta.env.DEV,
    )
  const changed = addons.some(
    ({ manifest }) => enabled(manifest.id) !== defaultEnabled(manifest),
  )
  const ordered = addons.toSorted(
    (a, b) =>
      a.manifest.name.localeCompare(b.manifest.name, undefined, {
        sensitivity: 'base',
      }) || a.manifest.id.localeCompare(b.manifest.id),
  )
  const garden = tab === 'garden'
  const present: Category[] = categories.filter((option) =>
    garden
      ? directory.entries.some((entry) => addonCategory(entry) === option)
      : addons.some(({ manifest }) => addonCategory(manifest) === option) ||
        outdated.some((addon) => addonCategory(addon) === option),
  )
  if (!garden) present.push('Obsidian')
  // Removing the last addon in a category falls back to the full list.
  const active = category && present.includes(category) ? category : null
  const shown = (manifest: AddonManifest) =>
    (!active ||
      (active === 'Obsidian'
        ? manifest.id.startsWith('obsidian')
        : addonCategory(manifest) === active)) &&
    matches(manifest, query)
  const shownEntry = (entry: AddonDirectoryEntry) =>
    (!active || addonCategory(entry) === active) &&
    matches(entry, query, 'third-party')
  const shownOutdated = (addon: OutdatedAddon) =>
    (!active || addonCategory(addon) === active) &&
    matches({ ...addon, description: '' }, query, 'local')
  const matching = garden
    ? directory.entries.filter(shownEntry)
    : [
        ...outdated.filter(shownOutdated),
        ...ordered.filter(({ manifest }) => shown(manifest)),
      ]
  const relation = (entry: AddonDirectoryEntry) => {
    const current = manifests.get(entry.id)
    if (!current) return 'new' as const
    if (!addonRegistry.isInstalled(entry.id)) return 'builtin' as const
    return current.version === entry.version
      ? ('installed' as const)
      : ('update' as const)
  }
  // Links from the website or other apps queue in main; each finishes before the next starts.
  useEffect(() => {
    if (!request || handled.current === request.key || busy) return
    const finish = () => onRequestDone?.(request.key)
    if (!request.install) {
      handled.current = request.key
      setTab('installed')
      if (!manifests.has(request.id))
        toasts.show({
          message: `No addon with the ID "${request.id}" is installed.`,
          variant: 'error',
        })
      finish()
      return
    }
    setTab('garden')
    if (directory.status === 'idle' || directory.status === 'loading') return
    handled.current = request.key
    const entry = directory.entries.find((item) => item.id === request.id)
    // A failed load already shows its reason and a retry in the garden panel.
    if (!entry && directory.entries.length)
      toasts.show({
        message: `Hibi garden doesn't list an addon with the ID "${request.id}".`,
        variant: 'error',
      })
    if (entry && ['new', 'update'].includes(relation(entry)))
      void run(() => install({ directoryId: entry.id })).finally(finish)
    else finish()
  })
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toasts.show({
        message: error instanceof Error ? error.message : String(error),
        variant: 'error',
      })
    } finally {
      setBusy(false)
    }
  }
  function resetEnabled() {
    void run(async () => {
      for (const { manifest } of addons)
        if (enabled(manifest.id) !== defaultEnabled(manifest))
          await setEnabled(manifest.id, defaultEnabled(manifest))
    })
  }
  async function fromUrl() {
    const value = await dialogs.prompt({
      title: 'Install from URL',
      label: 'Addon URL',
      placeholder: 'https://example.com/addon.zip',
      description:
        'Paste an HTTPS link to a public Git repository or addon ZIP file. Only install addons you trust.',
      confirmLabel: 'Download',
      validate: (value) => {
        try {
          addonPackageUrl(value)
          return null
        } catch (error) {
          return error instanceof Error ? error.message : 'Enter an HTTPS URL.'
        }
      },
    })
    if (value !== null) await run(() => install(value))
  }
  return (
    <>
      <h1>Addon Manager</h1>
      <div className="addon-manager-bar" ref={toolbar}>
        <AddonSourceTabs tab={tab} onChange={setTab} />
        <ControlRow className="addon-catalog-actions">
          <Button disabled={busy} onClick={() => void fromUrl()}>
            Install from URL
          </Button>
          <Button
            disabled={busy}
            onClick={() => void run(() => window.hibi.openAddonsFolder())}
          >
            Open addons folder
          </Button>
        </ControlRow>
      </div>
      {tab !== 'community' && (
        <SettingsFilter
          id="addon-filter"
          label="Filter addons"
          placeholder="Filter addons…"
          value={query}
          onChange={setQuery}
          disabled={busy}
          resetDisabled={!changed}
          // Reset all restores which installed addons are enabled, so the garden has nothing to reset.
          {...(!garden && { onReset: resetEnabled })}
        />
      )}
      {tab !== 'community' && present.length > 1 && (
        <ControlRow
          className="addon-categories"
          role="group"
          aria-label="Addon categories"
        >
          {[null, ...present].map((option) => (
            <Button
              key={option ?? 'all'}
              variant="ghost"
              aria-pressed={active === option}
              onClick={() => setCategory(option)}
            >
              {option ?? 'All'}
            </Button>
          ))}
        </ControlRow>
      )}
      <div
        id="addon-settings-panel"
        role="tabpanel"
        aria-labelledby={`addon-tab-${tab}`}
      >
        {tab === 'community' ? (
          <Suspense
            fallback={
              <Panel>
                <PanelMessage
                  icon={<FileText size={28} />}
                  title="Loading Obsidian community…"
                  loading
                />
              </Panel>
            }
          >
            <ObsidianCommunity
              pluginsEnabled={enabled('obsidian')}
              themesEnabled={enabled('obsidian-themes')}
              enable={(id) => setEnabled(id, true)}
            />
          </Suspense>
        ) : garden ? (
          <>
            <div className="addon-garden-bar">
              <p>
                Addons in Hibi garden are made by their authors. Hibi checks
                each package and asks before installing it.
              </p>
              <ControlRow>
                <Button
                  disabled={busy || directory.status === 'loading'}
                  onClick={retry}
                >
                  Refresh
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void run(() => window.hibi.openAddonGarden())}
                >
                  View on website
                </Button>
              </ControlRow>
            </div>
            <AddonGarden
              directory={directory}
              retry={retry}
              shown={shownEntry}
              status={relation}
              installedVersion={(entry) => manifests.get(entry.id)?.version}
              busy={busy}
              uninstall={(entry) => void run(() => remove(entry.id))}
              install={(entry) =>
                void run(() => install({ directoryId: entry.id }))
              }
            />
          </>
        ) : (
          <div className="settings-group addon-list" hidden={!matching.length}>
            {outdated.map((addon) => (
              <SettingRow
                key={addon.id}
                id={`addon-${addon.id}`}
                label={addon.name}
                hidden={!shownOutdated(addon)}
                description={
                  <>
                    <span className="addon-metadata">
                      <span>Installed</span>
                      <span>{sentenceCase(addon.kind)}</span>
                      {addon.version && <span>v{addon.version}</span>}
                    </span>
                    <AddonNotice tone="warning">
                      Made for an earlier version of Hibi, so it does not run.
                      It needs an update for addon API 3.
                    </AddonNotice>
                  </>
                }
              >
                <div className="addon-actions">
                  <Button
                    aria-label={`Uninstall ${addon.name}`}
                    disabled={busy}
                    onClick={() => void run(() => remove(addon.id))}
                  >
                    Uninstall
                  </Button>
                  {directory.entries.some((entry) => entry.id === addon.id) && (
                    <Button
                      aria-label={`Update ${addon.name}`}
                      disabled={busy}
                      onClick={() =>
                        void run(() => install({ directoryId: addon.id }))
                      }
                    >
                      Update
                    </Button>
                  )}
                </div>
              </SettingRow>
            ))}
            {ordered.map(({ manifest }) => {
              const blockedBy = statesById.get(manifest.id)?.blockedBy ?? []
              const providers = blockedBy.map((id) => manifests.get(id))
              const retry = blockedBy.every(enabled)
              const revoked = addonRegistry.revoked(manifest.id)
              const paused =
                enabled(manifest.id) && addonRegistry.paused(manifest.id)
              return (
                <SettingRow
                  key={manifest.id}
                  id={`addon-${manifest.id}`}
                  label={manifest.name}
                  details={{
                    label: `${manifest.name} readme`,
                    onOpen: () => {
                      openReadme(manifest)
                    },
                  }}
                  hidden={!shown(manifest)}
                  description={
                    <>
                      {manifest.description}
                      <AddonMetadata manifest={manifest} />
                      {paused && (
                        <span className="addon-metadata">
                          Paused while full computer access is on. Turn off full
                          access to use this addon, or disable it.
                        </span>
                      )}
                      {blockedBy.map((id, index) => {
                        const dependency = providers[index]
                        return (
                          <AddonNotice tone="warning" key={id}>
                            {enabled(id)
                              ? `Could not start ${dependency?.name ?? id}`
                              : `Requires ${dependency?.name ?? id}`}
                          </AddonNotice>
                        )
                      })}
                      {revoked && (
                        <AddonNotice tone="danger">
                          {`Hibi disabled this addon because it was revoked: ${revoked.reason}`}
                        </AddonNotice>
                      )}
                    </>
                  }
                >
                  <div className="addon-actions">
                    {paused && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const { revokeFullAccess } = await import(
                              '../../addons/obsidian/desktop-client'
                            )
                            await revokeFullAccess()
                          })
                        }
                      >
                        Turn off full computer access
                      </Button>
                    )}
                    {!revoked &&
                      blockedBy.length > 0 &&
                      providers.every(Boolean) && (
                        <Button
                          disabled={busy}
                          onClick={() =>
                            void run(() => setEnabled(manifest.id, true))
                          }
                        >
                          {blockedBy.length === 1
                            ? retry
                              ? `Retry ${providers[0]?.name}`
                              : `Enable ${providers[0]?.name} too`
                            : retry
                              ? 'Retry required addons'
                              : 'Enable required addons'}
                        </Button>
                      )}
                    {addonRegistry.isInstalled(manifest.id) && (
                      <Button
                        disabled={busy}
                        onClick={() => void run(() => remove(manifest.id))}
                      >
                        Uninstall
                      </Button>
                    )}
                    {manifest.id === 'markdown' ? (
                      <Toggle
                        id={`addon-${manifest.id}`}
                        aria-label={manifest.name}
                        checked
                        disabled
                      />
                    ) : (
                      <Toggle
                        id={`addon-${manifest.id}`}
                        aria-label={manifest.name}
                        aria-describedby={`addon-${manifest.id}-description`}
                        disabled={busy || !!revoked}
                        checked={!revoked && enabled(manifest.id)}
                        onChange={(event) => {
                          restoreFocus.current = event.target.id
                          const next = event.target.checked
                          void run(() => setEnabled(manifest.id, next))
                        }}
                      />
                    )}
                  </div>
                </SettingRow>
              )
            })}
          </div>
        )}
        {tab === 'installed' && (
          <Suspense fallback={null}>
            <ObsidianInstalled
              pluginsEnabled={enabled('obsidian')}
              themesEnabled={enabled('obsidian-themes')}
              enable={(id) => setEnabled(id, true)}
              query={query}
              category={active}
              onCount={setObsidianCount}
              openSettings={openSettings}
            />
          </Suspense>
        )}
        {!matching.length &&
          ((garden && directory.entries.length > 0) ||
            (tab === 'installed' && !obsidianCount)) && <NoMatchingAddons />}
      </div>
      <AddonSecuritySettings />
    </>
  )
}

const sources = [
  ['installed', 'Installed'],
  ['garden', 'Hibi garden'],
  ['community', 'Obsidian community'],
] as const
type AddonSource = (typeof sources)[number][0]

function AddonSourceTabs({
  tab,
  onChange,
}: {
  tab: AddonSource
  onChange: (tab: AddonSource) => void
}) {
  return (
    <div className="addon-tabs" role="tablist" aria-label="Addon sources">
      {sources.map(([value, label], index) => (
        <Button
          key={value}
          id={`addon-tab-${value}`}
          role="tab"
          variant="ghost"
          aria-selected={tab === value}
          aria-controls="addon-settings-panel"
          tabIndex={tab === value ? 0 : -1}
          onClick={() => onChange(value)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
              return
            event.preventDefault()
            const step = event.key === 'ArrowLeft' ? -1 : 1
            let position = (index + step + sources.length) % sources.length
            if (event.key === 'Home') position = 0
            if (event.key === 'End') position = sources.length - 1
            const target = sources[position]?.[0]
            if (!target) return
            onChange(target)
            document.getElementById(`addon-tab-${target}`)?.focus()
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  )
}

function AddonSecuritySettings() {
  const dialogs = useDialogs()
  const [settings, setSettings] = useState<AddonTrustSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.hibi.getAddonTrustSettings().then(
      (next) => {
        if (active) setSettings(next)
      },
      (error) => {
        if (active) setError(errorMessage(error))
      },
    )
    return () => {
      active = false
    }
  }, [])
  async function save(changes: Partial<AddonTrustSettings>) {
    // Main validates complete settings; the toggles stay disabled until these load.
    if (!settings) return
    setSaving(true)
    setError('')
    try {
      setSettings(
        await window.hibi.setAddonTrustSettings({ ...settings, ...changes }),
      )
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }
  async function allowUnsigned(allowUnsigned: boolean) {
    if (
      allowUnsigned &&
      !(await dialogs.confirm({
        title: 'Allow unsigned addons',
        description:
          'Unsigned addons can run code with access to your documents, and Hibi cannot confirm who made them. Only install unsigned addons from people you trust.',
        confirmLabel: 'Allow unsigned addons',
        destructive: true,
      }))
    )
      return
    await save({ allowUnsigned })
  }
  return (
    <>
      <h2>Security</h2>
      <div className="settings-group">
        <SettingRow
          id="allow-unsigned-addons"
          label="Allow unsigned addons"
          description="Install addons that Hibi has not signed. Unsigned addons you already installed keep working."
        >
          <Toggle
            id="allow-unsigned-addons"
            aria-describedby="allow-unsigned-addons-description"
            checked={settings?.allowUnsigned ?? false}
            disabled={!settings || saving}
            onChange={(event) => void allowUnsigned(event.target.checked)}
          />
        </SettingRow>
        <SettingRow
          id="check-revoked-addons"
          label="Check for revoked addons"
          description="Once a day, Hibi downloads a small signed list of revoked addons and disables any you have installed. It sends no information about your addons. Turning this off stops the download, but addons already on the list stay disabled."
        >
          <Toggle
            id="check-revoked-addons"
            aria-describedby="check-revoked-addons-description"
            checked={settings?.checkRevocations ?? true}
            disabled={!settings || saving}
            onChange={(event) =>
              void save({ checkRevocations: event.target.checked })
            }
          />
        </SettingRow>
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  )
}
