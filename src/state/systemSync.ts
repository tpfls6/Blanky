import { normalizeLayouts, normalizePageGaps, type PageGaps, type PageLayouts } from '../features/pages/layout.ts'
import type { Memo } from '../types/records.ts'

// Merge rules for memos and built-in page layouts, which live on the device first and sync through the
// outbox (services/outbox.ts). Kept free of React and Supabase so they can be unit tested.

type StoredRecord = { id: string; title: string; values: Record<string, unknown>; createdAt: string; updatedAt: string }

export function memoValues(memo: Memo): Record<string, unknown> {
  return {
    title: memo.title,
    body: memo.body,
    categoryId: memo.categoryId ?? '',
    tags: memo.tags,
    favorite: memo.favorite === true,
    createdAt: memo.createdAt,
    updatedAt: memo.updatedAt,
  }
}

export function memoFromRecord(record: StoredRecord): Memo {
  const v = record.values
  const text = (key: string) => (typeof v[key] === 'string' ? (v[key] as string) : undefined)
  const memo: Memo = {
    id: text('sourceId') || record.id,
    title: text('title') ?? record.title,
    body: text('body') ?? '',
    categoryId: text('categoryId') || null,
    tags: Array.isArray(v.tags) ? v.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    createdAt: text('createdAt') ?? record.createdAt,
    updatedAt: text('updatedAt') ?? record.updatedAt,
  }
  if (v.favorite === true) memo.favorite = true
  return memo
}

/** Serialised form used to notice changes; key order is fixed by memoValues. */
export function memoSignature(memo: Memo): string {
  return JSON.stringify(memoValues(memo))
}

export type MemoMerge = { memos: Memo[]; trashed: Memo[]; upload: Memo[] }

/**
 * Combines this device's memos with the server's.
 * - A memo with a queued local change keeps the local version (a queued delete keeps it deleted).
 * - Otherwise the server copy wins, unless the local one is newer, which is then uploaded again.
 * - Before the first upload (`migrated` false) local-only memos are kept; they are uploaded next.
 * - After that, a local memo missing on the server was deleted on another device. It goes to this
 *   device's trash instead of disappearing, so nothing is lost.
 */
export function mergeMemos(input: { local: Memo[]; remote: Memo[]; pending: (id: string) => boolean; migrated: boolean }): MemoMerge {
  const remote = new Map(input.remote.map((memo) => [memo.id, memo]))
  const memos: Memo[] = []
  const trashed: Memo[] = []
  const upload: Memo[] = []
  const seen = new Set<string>()
  for (const local of input.local) {
    seen.add(local.id)
    const server = remote.get(local.id)
    if (input.pending(local.id)) memos.push(local)
    else if (server) {
      if (local.updatedAt > server.updatedAt) {
        memos.push(local)
        upload.push(local)
      } else memos.push(server)
    } else if (!input.migrated) memos.push(local)
    else trashed.push(local)
  }
  // Memos only on the server (made on another device) go first, newest first; local order is kept.
  const added = input.remote.filter((server) => !seen.has(server.id) && !input.pending(server.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return { memos: [...added, ...memos], trashed, upload }
}

/** Changes since the last synced state: memos to save and ids to delete. Updates the baseline. */
export function diffMemos(baseline: Map<string, string>, memos: Memo[]): { save: Memo[]; remove: string[] } {
  const save: Memo[] = []
  const current = new Set<string>()
  for (const memo of memos) {
    current.add(memo.id)
    const signature = memoSignature(memo)
    if (baseline.get(memo.id) !== signature) {
      save.push(memo)
      baseline.set(memo.id, signature)
    }
  }
  const remove: string[] = []
  for (const id of [...baseline.keys()]) {
    if (current.has(id)) continue
    remove.push(id)
    baseline.delete(id)
  }
  return { save, remove }
}

export type LayoutState = { layouts: PageLayouts; gaps: PageGaps; updatedAt: string }

export function layoutValues(state: LayoutState): Record<string, unknown> {
  return { layouts: state.layouts, gaps: state.gaps, updatedAt: state.updatedAt }
}

export function layoutFromRecord(record: StoredRecord): LayoutState {
  const v = record.values
  return {
    layouts: normalizeLayouts(v.layouts),
    gaps: normalizePageGaps(v.gaps),
    updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : record.updatedAt,
  }
}

/** Newest wins. A queued local change always wins; a local layout the server lacks is uploaded. */
export function mergeLayout(local: LayoutState, remote: LayoutState | null, pending: boolean): { state: LayoutState; upload: boolean } {
  const customised = Object.keys(local.layouts).length > 0 || Object.keys(local.gaps).length > 0
  if (pending) return { state: local, upload: false }
  if (!remote) return { state: local, upload: customised }
  // A layout saved before syncing existed has no time; another device already synced, so its copy wins.
  if (local.updatedAt && local.updatedAt > remote.updatedAt) return { state: local, upload: true }
  return { state: remote, upload: false }
}
