import { useCallback, useRef, useState } from 'react'
import type { DocumentState } from '../../shared/desktop'
import type { DocumentView } from '../../shared/document-types'
import type { WorkspaceShell } from './workspace-session'

export type SplitTabs = NonNullable<WorkspaceShell['split']>
export type PaneSide = SplitTabs['active']

export function useSplitTabs() {
  const [splitTabs, setSplitTabs] = useState<SplitTabs | null>(null)
  const splitTabsRef = useRef(splitTabs)
  splitTabsRef.current = splitTabs
  const focusSplitSide = useRef<PaneSide | null>(null)

  // A waiting tab click can run before React commits the split.
  const replaceSplit = useCallback((next: SplitTabs | null) => {
    splitTabsRef.current = next
    setSplitTabs(next)
  }, [])

  const acceptSplitDocument = useCallback((next: DocumentState) => {
    setSplitTabs((current) => {
      if (!current) return null
      const ids = new Set(next.tabs.map((tab) => tab.id))
      if (
        !next.tabsEnabled ||
        !ids.has(current.left) ||
        !ids.has(current.right)
      )
        return null
      if (next.tabId === current[current.active]) return current
      if (next.tabId === current.left) return { ...current, active: 'left' }
      if (next.tabId === current.right) return { ...current, active: 'right' }
      return { ...current, [current.active]: next.tabId }
    })
  }, [])

  const setSplitMode = useCallback((view: DocumentView) => {
    setSplitTabs((current) => {
      if (!current) return null
      if (current.active === 'left') return { ...current, leftMode: view }
      return { ...current, rightMode: view }
    })
  }, [])

  return {
    splitTabs,
    splitTabsRef,
    focusSplitSide,
    replaceSplit,
    acceptSplitDocument,
    setSplitMode,
  }
}
