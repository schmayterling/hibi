import type { DocumentSession } from '../../shared/document-session.ts'
import type { CodeExtentPage } from '../../shared/document-worker-protocol.ts'
import {
  type ClientOptions,
  DocumentWorkerClient,
} from './document-worker-client.ts'

export type DocumentWorkerConnection = Pick<
  DocumentWorkerClient,
  | 'find'
  | 'cancelFind'
  | 'metadata'
  | 'releaseMetadata'
  | 'boundaries'
  | 'releaseBoundaries'
  | 'subscribeCodeExtents'
  | 'dispose'
>
type FindJob = {
  owner: ClientOptions
  args: Parameters<DocumentWorkerClient['find']>
}
type MetadataJob = {
  owner: ClientOptions
  args: Parameters<DocumentWorkerClient['metadata']>
}
type BoundaryJob = {
  owner: ClientOptions
  args: Parameters<DocumentWorkerClient['boundaries']>
}
const groups = new WeakMap<DocumentSession, ReturnType<typeof workerGroup>>()

/** One replica per document; panes keep separate callbacks and cancellation. */
export function connectDocumentWorker(
  session: DocumentSession,
  options: ClientOptions,
): DocumentWorkerConnection {
  let group = groups.get(session)
  if (!group) {
    group = workerGroup(session, options)
    groups.set(session, group)
  }
  return group.connect(options)
}

function workerGroup(session: DocumentSession, initial: ClientOptions) {
  const owners = new Set<ClientOptions>()
  let find: FindJob | null = null
  let highlightOwner: ClientOptions | null = null
  let metadata: MetadataJob | null = null
  let boundaries: BoundaryJob | null = null
  let findQueue: FindJob[] = []
  let metadataQueue: MetadataJob[] = []
  let boundaryQueue: BoundaryJob[] = []
  const nextFind = () => {
    if (find) return
    find = findQueue.shift() ?? null
    if (find) {
      if (highlightOwner !== find.owner) client.invalidateHighlights()
      highlightOwner = find.owner
      client.find(...find.args)
    }
  }
  const nextMetadata = () => {
    if (metadata) return
    metadata = metadataQueue.shift() ?? null
    if (metadata) client.metadata(...metadata.args)
  }
  const nextBoundaries = () => {
    if (boundaries) return
    const job = boundaryQueue.shift()
    if (!job) return
    boundaries = job
    const [config, receive, declined, from, baseVersion] = job.args
    client.boundaries(
      config,
      (page, acknowledge) => {
        if (boundaries !== job) return
        receive(page, () => {
          if (boundaries !== job) return
          acknowledge()
          if (page.done && boundaries === job) {
            boundaries = null
            client.releaseBoundaries(true)
            nextBoundaries()
          }
        })
      },
      (reason) => {
        if (boundaries !== job) return
        boundaries = null
        declined(reason)
        nextBoundaries()
      },
      from,
      baseVersion,
    )
  }
  const cancelFind = (owner: ClientOptions, releaseHighlights = true) => {
    if (releaseHighlights && highlightOwner === owner) {
      highlightOwner = null
      client.invalidateHighlights()
    }
    findQueue = findQueue.filter((job) => job.owner !== owner)
    if (find?.owner !== owner) return
    find = null
    client.cancelFind()
    nextFind()
  }
  const releaseMetadata = (owner: ClientOptions) => {
    metadataQueue = metadataQueue.filter((job) => job.owner !== owner)
    if (metadata?.owner !== owner) return
    metadata = null
    client.releaseMetadata()
    nextMetadata()
  }
  const releaseBoundaries = (owner: ClientOptions, retain = false) => {
    boundaryQueue = boundaryQueue.filter((job) => job.owner !== owner)
    if (boundaries?.owner !== owner) return
    boundaries = null
    client.releaseBoundaries(
      retain || owners.size > 1 || boundaryQueue.length > 0,
    )
    nextBoundaries()
  }
  const clear = () => {
    find = metadata = boundaries = null
    findQueue = []
    metadataQueue = []
    boundaryQueue = []
  }
  const client = new DocumentWorkerClient(session, {
    ...initial,
    changed() {
      find = null
      findQueue = []
      metadata = null
      metadataQueue = []
      client.releaseMetadata()
      for (const owner of owners) owner.changed()
    },
    pending: () => find?.owner.pending(),
    result(...args) {
      const job = find
      find = null
      job?.owner.result(...args)
      nextFind()
    },
    error(message, reason) {
      if (reason === 'unsupported') {
        const job = find
        find = null
        job?.owner.error(message, reason)
        nextFind()
        return
      }
      clear()
      client.dispose()
      if (groups.get(session) === group) groups.delete(session)
      for (const owner of owners) owner.error(message)
    },
    metadataPending: () => metadata?.owner.metadataPending?.(),
    metadataResult(...args) {
      const job = metadata
      metadata = null
      job?.owner.metadataResult?.(...args)
      nextMetadata()
    },
    metadataError(message) {
      const job = metadata
      metadata = null
      job?.owner.metadataError?.(message)
      nextMetadata()
    },
  })
  const group = {
    connect(owner: ClientOptions): DocumentWorkerConnection {
      owners.add(owner)
      const codeSubscriptions = new Map<
        (page: CodeExtentPage) => void,
        (() => void) | undefined
      >()
      let disposed = false
      let acceptsCode = true
      // Reattaching replays the retained heights even when no edit has occurred.
      const setCodeActive = (active: boolean) => {
        if (acceptsCode === active) return
        acceptsCode = active
        for (const [receive, unsubscribe] of codeSubscriptions) {
          unsubscribe?.()
          codeSubscriptions.set(
            receive,
            active ? client.subscribeCodeExtents(receive) : undefined,
          )
        }
      }
      return {
        find(...args) {
          if (disposed) return
          cancelFind(owner, false)
          findQueue.push({ owner, args })
          nextFind()
        },
        cancelFind: () => cancelFind(owner),
        metadata(...args) {
          if (disposed) return
          releaseMetadata(owner)
          metadataQueue.push({ owner, args })
          nextMetadata()
        },
        releaseMetadata: () => releaseMetadata(owner),
        boundaries(...args) {
          if (disposed) return
          releaseBoundaries(owner, true)
          setCodeActive(true)
          boundaryQueue.push({ owner, args })
          nextBoundaries()
        },
        releaseBoundaries(retain) {
          if (!retain) setCodeActive(false)
          releaseBoundaries(owner, retain)
        },
        subscribeCodeExtents(receive) {
          if (disposed) return () => {}
          const listener = (page: CodeExtentPage) => {
            if (acceptsCode && codeSubscriptions.has(listener)) receive(page)
          }
          codeSubscriptions.set(
            listener,
            acceptsCode ? client.subscribeCodeExtents(listener) : undefined,
          )
          return () => {
            codeSubscriptions.get(listener)?.()
            codeSubscriptions.delete(listener)
          }
        },
        dispose() {
          if (disposed) return
          disposed = true
          setCodeActive(false)
          codeSubscriptions.clear()
          owners.delete(owner)
          releaseMetadata(owner)
          releaseBoundaries(owner, owners.size > 0)
          cancelFind(owner)
          if (owners.size) return
          client.dispose()
          if (groups.get(session) === group) groups.delete(session)
        },
      }
    },
  }
  return group
}
