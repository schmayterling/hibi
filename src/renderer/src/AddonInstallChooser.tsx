import { BadgeCheck, Globe, TriangleAlert, UserRound } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  AddonInstallResult,
  AddonInstallSession,
} from '../../shared/sideload'
import { Button } from '../../ui/Controls'
import type { DialogApi } from '../../ui/dialogs'

export async function reviewAddonInstall(
  dialogs: DialogApi,
  session: AddonInstallSession,
  openSettings: readonly string[] = [],
): Promise<void> {
  let operation: Promise<AddonInstallResult[]> | undefined
  let cancellation: Promise<void> | undefined
  const cancel = () => {
    if (cancellation) return
    cancellation = window.hibi.cancelAddonInstall(session.id)
    void cancellation.catch(() => {})
  }
  const install = (keys: string[]) => {
    operation = window.hibi
      .installAddonSelection(session.id, keys, openSettings)
      .catch((error): AddonInstallResult[] =>
        keys.map((key) => ({
          key,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        })),
      )
    return operation
  }
  const footer = `addon-install-${session.id}-footer`
  try {
    const candidate = session.candidates[0]
    if (
      session.candidates.length === 1 &&
      candidate?.manifest &&
      candidate.trust?.status === 'signed'
    ) {
      const { manifest, replaces } = candidate
      const accepted = await dialogs.open<boolean>({
        title: `Install ${manifest.name} ${manifest.version}?`,
        preserveTitleCase: true,
        description: manifest.description,
        closeOnOutsideClick: false,
        content: () => (
          <div className="addon-install-review">
            <p className="addon-install-signed">
              <BadgeCheck aria-hidden="true" size={16} />
              Signed by Hibi
            </p>
            <div className="addon-install-origin">
              {!!manifest.authors?.length && (
                <p>
                  <UserRound aria-hidden="true" size={16} />
                  <span>
                    By{' '}
                    {manifest.authors
                      .map((author) => author.displayName)
                      .join(', ')}
                  </span>
                </p>
              )}
              {session.host && (
                <p>
                  <Globe aria-hidden="true" size={16} />
                  <span>Downloaded from {session.host}</span>
                </p>
              )}
            </div>
            {replaces && (
              <p>
                Replaces {replaces.version} ({replaces.source}).
              </p>
            )}
            {manifest.network && (
              <p>Connects to: {manifest.network.origins.join(', ')}</p>
            )}
            {manifest.kind === 'extension' && (
              <p className="addon-notice" data-tone="warning">
                Extensions can run code and read or edit documents in Hibi. Only
                install addons you trust.
              </p>
            )}
            <p>
              {replaces?.keepsSetting
                ? 'Its access is unchanged, so it keeps its current setting.'
                : 'This addon will stay disabled until you enable it.'}
            </p>
          </div>
        ),
        footer: ({ close }) => (
          <div className="dialog-actions">
            <Button onClick={() => close(false)}>Cancel</Button>
            <Button className="dialog-primary" onClick={() => close(true)}>
              {replaces ? 'Replace addon' : 'Install'}
            </Button>
          </div>
        ),
      }).result
      if (!accepted) return
      const [result] = await install([candidate.key])
      if (result?.status !== 'installed')
        throw new Error(result?.error ?? 'Could not install the addon.')
      return
    }
    await dialogs.open({
      title: 'Install addons',
      size: 'wide',
      closeOnOutsideClick: false,
      description:
        'Review each addon before installing. New addons stay disabled until you enable them. A replacement keeps its current setting unless its access changes.',
      content: ({ close, signal }) => (
        <AddonInstallChooser
          session={session}
          signal={signal}
          cancel={cancel}
          install={install}
          close={() => close(null)}
          footer={footer}
        />
      ),
      footer: () => <div id={footer} className="dialog-actions" />,
    }).result
  } finally {
    cancel()
    await operation
    await cancellation
  }
}

function AddonInstallChooser({
  session,
  signal,
  cancel,
  install,
  close,
  footer,
}: {
  session: AddonInstallSession
  signal: AbortSignal
  cancel: () => void
  install: (keys: string[]) => Promise<AddonInstallResult[]>
  close: () => void
  footer: string
}) {
  const id = useId()
  const closeButton = useRef<HTMLButtonElement>(null)
  const [actions, setActions] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setActions(document.getElementById(footer))
  }, [footer])
  const [selected, setSelected] = useState(
    () =>
      new Set(
        session.candidates
          .filter((candidate) => candidate.status === 'installable')
          .map((candidate) => candidate.key),
      ),
  )
  const [busy, setBusy] = useState(false)
  const [canceled, setCanceled] = useState(false)
  const [results, setResults] = useState<AddonInstallResult[] | null>(null)
  const completed = new Set(
    results
      ?.filter((result) => result.status === 'installed')
      .map(({ key }) => key),
  )
  const providers = new Map(
    session.providers.map((manifest) => [manifest.id, manifest]),
  )
  for (const candidate of session.candidates)
    if (
      candidate.manifest &&
      (completed.has(candidate.key) ||
        (candidate.status === 'installable' && selected.has(candidate.key)))
    )
      providers.set(candidate.manifest.id, candidate.manifest)
  const missing = new Map(
    session.candidates.map((candidate) => {
      const pending = [...(candidate.manifest?.requires?.addons ?? [])]
      const visited = new Set<string>()
      const unavailable: string[] = []
      for (const dependency of pending) {
        if (dependency.optional || visited.has(dependency.id)) continue
        visited.add(dependency.id)
        const provider = providers.get(dependency.id)
        if (provider) pending.push(...(provider.requires?.addons ?? []))
        else unavailable.push(dependency.id)
      }
      return [candidate.key, unavailable]
    }),
  )
  const remaining = session.candidates.filter(
    (candidate) =>
      candidate.status === 'installable' && !completed.has(candidate.key),
  )
  const keys = remaining
    .filter(
      (candidate) =>
        selected.has(candidate.key) && !missing.get(candidate.key)?.length,
    )
    .map((candidate) => candidate.key)
  useEffect(() => {
    if (results) closeButton.current?.focus()
  }, [results])
  useEffect(() => {
    if (signal.aborted) cancel()
    signal.addEventListener('abort', cancel, { once: true })
    return () => signal.removeEventListener('abort', cancel)
  }, [signal, cancel])
  async function submit() {
    if (busy || canceled || !keys.length || signal.aborted) return
    setBusy(true)
    const next = await install(keys)
    if (signal.aborted) return
    setResults((previous) => [
      ...(previous ?? []).filter((result) => !keys.includes(result.key)),
      ...next,
    ])
    setBusy(false)
  }
  return (
    <>
      <ul className="addon-install-list">
        {session.candidates.map((candidate, index) => {
          const manifest = candidate.manifest
          const details = `${id}-${index}-details`
          const result = results?.find((item) => item.key === candidate.key)
          const unavailable = missing.get(candidate.key) ?? []
          const required = manifest?.requires?.addons?.filter(
            (provider) => !provider.optional,
          )
          return (
            <li key={candidate.key}>
              <label className="addon-install-label">
                <input
                  type="checkbox"
                  checked={selected.has(candidate.key) && !unavailable.length}
                  disabled={
                    busy ||
                    canceled ||
                    completed.has(candidate.key) ||
                    candidate.status !== 'installable' ||
                    !!unavailable.length
                  }
                  aria-describedby={details}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setSelected((current) => {
                      const next = new Set(current)
                      if (checked) next.add(candidate.key)
                      else next.delete(candidate.key)
                      return next
                    })
                  }}
                />
                <strong>{manifest?.name ?? candidate.folder}</strong>
              </label>
              <div id={details} className="addon-install-details">
                {manifest && (
                  <p>{`${manifest.id} · v${manifest.version} · ${manifest.kind ?? 'extension'}`}</p>
                )}
                {candidate.trust?.status === 'signed' && !candidate.revoked && (
                  <p className="addon-install-signed">
                    <BadgeCheck aria-hidden="true" size={14} />
                    Signed by Hibi
                  </p>
                )}
                {candidate.trust?.status === 'unsigned' && (
                  <p className="addon-notice" data-tone="warning">
                    <TriangleAlert aria-hidden="true" size={14} />
                    Unsigned
                  </p>
                )}
                <p>{`Folder: ${candidate.folder}`}</p>
                <p>
                  {session.source === 'local'
                    ? 'Source: local folder'
                    : `Source: third-party · ${session.host ?? ''}`}
                </p>
                {manifest?.kind === 'extension' && (
                  <>
                    <p>
                      Can run code and read or edit your documents. Only install
                      extensions you trust.
                    </p>
                    <p>
                      {manifest.capabilities
                        ? manifest.capabilities.length
                          ? `SDK capabilities: ${manifest.capabilities.join(', ')}`
                          : 'SDK capabilities: document helpers only'
                        : 'SDK capabilities: all'}
                    </p>
                  </>
                )}
                {manifest?.kind === 'theme' && <p>Color data only.</p>}
                {!!manifest?.network?.origins.length && (
                  <p>{`Network origins: ${manifest.network.origins.join(', ')}`}</p>
                )}
                {!!required?.length && (
                  <p>
                    Requires:{' '}
                    {required
                      .map((provider) => {
                        const paths = session.candidates
                          .filter((item) => item.manifest?.id === provider.id)
                          .map((item) => item.folder)
                        return paths.length
                          ? `${provider.id} (${paths.join(', ')})`
                          : provider.id
                      })
                      .join('; ')}
                  </p>
                )}
                {candidate.replaces && (
                  <p>
                    {`Replaces v${candidate.replaces.version} (${candidate.replaces.source}) with v${manifest?.version} (${session.source}). ${candidate.replaces.keepsSetting ? 'Its access is unchanged, so it keeps its current setting.' : 'Its access changed, so it stays disabled until you enable it.'}`}
                  </p>
                )}
                {candidate.status !== 'installable' && (
                  <p>
                    {candidate.revoked
                      ? 'Revoked package'
                      : candidate.trust?.status === 'invalid'
                        ? 'Invalid signature'
                        : candidate.status === 'invalid'
                          ? 'Invalid package'
                          : 'Blocked package'}
                  </p>
                )}
                {!!unavailable.length && candidate.status === 'installable' && (
                  <p>{`Select required providers: ${unavailable.join(', ')}`}</p>
                )}
                {candidate.reasons.map((reason) => (
                  <p key={reason}>{reason}</p>
                ))}
              </div>
              <p aria-live="polite" aria-atomic="true">
                {busy && keys.includes(candidate.key)
                  ? 'Installing…'
                  : result
                    ? result.status === 'installed'
                      ? candidate.replaces?.keepsSetting
                        ? 'Installed — setting kept'
                        : 'Installed — disabled'
                      : `Failed: ${result.error ?? 'Could not install this addon.'}`
                    : results && candidate.status === 'installable'
                      ? 'Not selected'
                      : null}
              </p>
            </li>
          )
        })}
      </ul>
      {actions &&
        createPortal(
          <>
            <Button
              ref={closeButton}
              onClick={() => {
                if (busy) {
                  setCanceled(true)
                  cancel()
                } else close()
              }}
            >
              {busy || !results ? 'Cancel' : 'Close'}
            </Button>
            {!canceled && !!remaining.length && (
              <Button
                className="dialog-primary"
                disabled={busy || !keys.length}
                onClick={() => void submit()}
              >
                {busy ? 'Installing…' : `Install selected (${keys.length})`}
              </Button>
            )}
          </>,
          actions,
        )}
    </>
  )
}
