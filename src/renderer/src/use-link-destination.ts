import { useEffect, useRef, useState } from 'react'
import type { DocumentState } from '../../shared/desktop'

type Destination = Pick<DocumentState, 'tabId' | 'revision'> & {
  anchor: string
}

/** A link to a file belongs to the revision that the link opened. */
export function useLinkDestination() {
  const [link, open] = useState<Destination | null>(null)
  const forPane = (active: boolean, document: DocumentState) =>
    active &&
    link?.tabId === document.tabId &&
    link.revision === document.revision
      ? link
      : null
  return { open, forPane }
}

export function usePendingLink(
  linkAnchor: { anchor: string } | null | undefined,
  targetReady: boolean,
  followLink: (href: string) => void,
) {
  // A file link can arrive before the new editor registers its selection.
  // Keep the destination until the pane that will move the caret is ready.
  const followedAnchor = useRef<typeof linkAnchor>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each link is followed once, when its note shows.
  useEffect(() => {
    if (!linkAnchor || !targetReady || followedAnchor.current === linkAnchor)
      return
    followedAnchor.current = linkAnchor
    followLink(linkAnchor.anchor)
  }, [linkAnchor, targetReady])
}
