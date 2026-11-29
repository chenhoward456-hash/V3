'use client'

import { useSyncExternalStore } from 'react'
import { SESSION_DRAFT_EVENT, draftDoneCount } from '@/lib/workout-session'

function subscribe(cb: () => void) {
  window.addEventListener(SESSION_DRAFT_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(SESSION_DRAFT_EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

/** 這天的記組草稿裡勾了幾組（0＝沒有進行中的訓練）。SSR 一律 0。 */
export function useSessionDraftCount(clientId: string | undefined, date: string | undefined): number {
  return useSyncExternalStore(
    subscribe,
    () => (clientId && date ? draftDoneCount(clientId, date) : 0),
    () => 0
  )
}
