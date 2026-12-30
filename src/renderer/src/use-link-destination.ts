import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { DocumentState } from '../../shared/desktop'

type Destination = Pick<DocumentState, 'tabId' | 'revision'> & {
  anchor: string
}

/** A file link can be claimed once, even if its destination opens in two panes. */
export function useLinkDestination() {
  const [link, setLink] = useState<Destination | null>(null)
  const pending = useRef<Destination | null>(null)
  const open = (destination: Destination) => {
    pending.current = destination
    setLink(destination)
  }
  const take = useCallback(() => {
    if (!link || pending.current !== link) return null
    pending.current = null
    setLink(null)
    return link.anchor
  }, [link])
  const forPane = (active: boolean, document: DocumentState) =>
    active &&
    link?.tabId === document.tabId &&
    link.revision === document.revision
      ? take
      : null
  return { open, forPane }
}

/** User input takes precedence while the target pane or its outline loads. */
export function usePendingLink(
  take: (() => string | null) | null | undefined,
  targetReady: boolean,
  followLink: (href: string) => void,
  readingHeading: boolean,
  cancelHeading: () => void,
) {
  useLayoutEffect(() => {
    if (!take && !readingHeading) return
    const events = ['pointerdown', 'keydown', 'beforeinput', 'paste', 'cut']
    const cancel = (event: Event) => {
      if (
        event instanceof KeyboardEvent &&
        ['Alt', 'AltGraph', 'CapsLock', 'Control', 'Meta', 'Shift'].includes(
          event.key,
        )
      )
        return
      take?.()
      cancelHeading()
    }
    for (const type of events) document.addEventListener(type, cancel, true)
    return () => {
      for (const type of events)
        document.removeEventListener(type, cancel, true)
    }
  }, [take, readingHeading, cancelHeading])
  useEffect(() => {
    if (!targetReady || !take) return
    const anchor = take()
    if (anchor !== null) followLink(anchor)
  }, [take, targetReady, followLink])
}
