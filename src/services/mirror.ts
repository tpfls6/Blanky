import { createCategoryRepository, createRecordRepository, createSystemRecordStore, LAYOUT_KIND, MEMO_KIND, systemTypeId } from '@blanky/api'
import { isPageLocked, type UserPage } from '../features/builder/schema.ts'
import type { CustomRecordType } from '../features/records/schema.ts'
import { deleteUserPage, upsertUserPage } from './pages/index.ts'
import type { FieldValue, Memo } from '../types/records.ts'
import { layoutFromRecord, layoutValues, memoFromRecord, memoValues, type LayoutState } from '../state/systemSync.ts'
import type { WorkspaceCategory } from '../types/work.ts'
import { getCurrentUserId } from './auth/index.ts'
import { getSupabaseClient, isSupabaseConfigured } from './supabase/client.ts'
import { createOutbox, type OutboxCoalesce, type OutboxHandlers, type OutboxStorage } from './outbox.ts'

// Local-first writes for categories, record types, records and pages. Each change is queued in a
// persistent outbox (see outbox.ts) and retried until Supabase accepts it.

type RecordPayload = { id: string; typeId: string; title: string; values: Record<string, FieldValue>; templateVersion: number }
type CategoryPatch = Partial<Pick<WorkspaceCategory, 'name' | 'color' | 'icon'>>

async function session() {
  const userId = await getCurrentUserId()
  // A queued write belongs to the user who made it; never send it under another account.
  if (!userId || userId !== outbox.userId) throw new Error('No matching session')
  return { userId, client: getSupabaseClient() }
}

function notFound(error: unknown) {
  return typeof (error as { code?: unknown })?.code === 'string' && (error as { code: string }).code.endsWith('NOT_FOUND')
}

async function ignoreMissing(work: Promise<unknown>) {
  try {
    await work
  } catch (error) {
    if (!notFound(error)) throw error
  }
}

const handlers: OutboxHandlers = {
  async 'category.create'(payload) {
    const { category, sortOrder } = payload as { category: WorkspaceCategory; sortOrder: number }
    const current = await session()
    const repo = createCategoryRepository(current.client)
    try {
      await repo.createCategory(current.userId, {
        id: category.id,
        name: category.name,
        parentId: category.parentId,
        icon: category.icon ?? null,
        color: category.color ?? null,
        sortOrder,
      })
    } catch (error) {
      // A retry after a lost response finds the row already there.
      try {
        await repo.updateCategory(category.id, { name: category.name, icon: category.icon ?? null, color: category.color ?? null })
      } catch {
        throw error
      }
    }
  },
  async 'category.update'(payload) {
    const { id, patch } = payload as { id: string; patch: CategoryPatch }
    const current = await session()
    await createCategoryRepository(current.client).updateCategory(id, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
    })
  },
  async 'category.delete'(payload) {
    const current = await session()
    await ignoreMissing(createCategoryRepository(current.client).deleteCategory((payload as { id: string }).id))
  },
  async 'category.reorder'(payload) {
    const current = await session()
    await createCategoryRepository(current.client).reorderCategories((payload as { orderedIds: string[] }).orderedIds)
  },
  async 'recordType.save'(payload) {
    const recordType = (payload as { recordType: CustomRecordType }).recordType
    const current = await session()
    const records = createRecordRepository(current.client)
    const fields = {
      name: recordType.name,
      description: recordType.description,
      icon: recordType.icon,
      color: recordType.color,
      version: recordType.version,
      blocks: recordType.blocks,
    }
    try {
      await records.updateCustomRecordType(recordType.id, fields)
    } catch {
      await records.createCustomRecordType(current.userId, { id: recordType.id, ...fields })
    }
  },
  async 'recordType.delete'(payload) {
    const current = await session()
    await ignoreMissing(createRecordRepository(current.client).deleteCustomRecordType((payload as { id: string }).id))
  },
  async 'record.save'(payload) {
    const record = (payload as { record: RecordPayload }).record
    const current = await session()
    const records = createRecordRepository(current.client)
    try {
      await records.updateCustomRecord(record.id, { title: record.title, values: record.values, templateVersion: record.templateVersion })
    } catch (error) {
      if (!notFound(error)) throw error
      await records.createCustomRecord(current.userId, {
        id: record.id,
        recordTypeId: record.typeId,
        title: record.title,
        values: record.values,
        templateVersion: record.templateVersion,
      })
    }
  },
  async 'record.delete'(payload) {
    const current = await session()
    await ignoreMissing(createRecordRepository(current.client).deleteCustomRecord((payload as { id: string }).id))
  },
  async 'page.save'(payload) {
    const { page, kind } = payload as { page: UserPage; kind: 'page' | 'template' }
    await session()
    await upsertUserPage(page, kind)
  },
  async 'page.delete'(payload) {
    await session()
    await deleteUserPage((payload as { id: string }).id)
  },
  async 'memo.save'(payload) {
    const memo = (payload as { memo: Memo }).memo
    const current = await session()
    await createSystemRecordStore(current.client, current.userId, MEMO_KIND).save(memo.id, memo.title, memoValues(memo))
  },
  async 'memo.delete'(payload) {
    const current = await session()
    await createSystemRecordStore(current.client, current.userId, MEMO_KIND).remove((payload as { id: string }).id)
  },
  async 'layout.save'(payload) {
    const state = (payload as { state: LayoutState }).state
    const current = await session()
    await createSystemRecordStore(current.client, current.userId, LAYOUT_KIND).save('page-layouts', 'Page layouts', layoutValues(state))
  },
}

/** Memos and page layouts as stored on the server for the signed-in user. */
export async function fetchSystemData(): Promise<{ memos: Memo[]; layout: LayoutState | null }> {
  const current = await session()
  const [memoRows, layoutRows] = await Promise.all([
    createSystemRecordStore(current.client, current.userId, MEMO_KIND).list(),
    createSystemRecordStore(current.client, current.userId, LAYOUT_KIND).list(),
  ])
  return { memos: memoRows.map(memoFromRecord), layout: layoutRows[0] ? layoutFromRecord(layoutRows[0]) : null }
}

/** Record type ids that hold memos and layouts; the general record merge leaves these alone. */
export function systemSyncTypeIds(userId: string): string[] {
  return [systemTypeId(userId, MEMO_KIND.salt), systemTypeId(userId, LAYOUT_KIND.salt)]
}

export const coalesceMirror: OutboxCoalesce = (queued, next) => {
  if (next.type.endsWith('.delete')) return next
  if (queued.type === 'category.create' && next.type === 'category.update') {
    const create = queued.payload as { category: WorkspaceCategory; sortOrder: number }
    const update = next.payload as { patch: CategoryPatch }
    return { type: queued.type, payload: { ...create, category: { ...create.category, ...update.patch } } }
  }
  if (queued.type === 'category.update' && next.type === 'category.update') {
    const before = queued.payload as { id: string; patch: CategoryPatch }
    const after = next.payload as { id: string; patch: CategoryPatch }
    return { type: next.type, payload: { id: after.id, patch: { ...before.patch, ...after.patch } } }
  }
  return next
}

const browserStorage: OutboxStorage = {
  read(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  write(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Storage full or blocked: the queue still lives in memory for this session.
    }
  },
}

export const outbox = createOutbox({ storage: browserStorage, handlers, coalesce: coalesceMirror })

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void outbox.retryNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void outbox.flush()
  })
}

/** Called by the library when the signed-in user changes. */
export function bindMirror(userId: string | null) {
  outbox.bind(isSupabaseConfigured ? userId : null)
  if (outbox.userId) void outbox.flush()
}

/** True while a local change to this row has not reached Supabase yet. */
export function hasPendingWrite(kind: 'page' | 'record' | 'recordType' | 'category' | 'memo' | 'layout', id: string) {
  if (kind === 'layout') return outbox.has('layout')
  return outbox.has(`${kind}:${id}`)
}

export function mirrorCategoryCreate(category: WorkspaceCategory, sortOrder: number): void {
  outbox.enqueue(`category:${category.id}`, 'category.create', { category, sortOrder })
}

export function mirrorCategoryUpdate(id: string, patch: CategoryPatch): void {
  outbox.enqueue(`category:${id}`, 'category.update', { id, patch })
}

export function mirrorCategoryDelete(id: string): void {
  outbox.enqueue(`category:${id}`, 'category.delete', { id })
}

export function mirrorCategoryReorder(orderedIds: string[]): void {
  outbox.enqueue('category:order', 'category.reorder', { orderedIds })
}

export function mirrorRecordTypeSave(recordType: CustomRecordType): void {
  outbox.enqueue(`recordType:${recordType.id}`, 'recordType.save', { recordType })
}

export function mirrorRecordTypeDelete(id: string): void {
  // The server removes the type's records with it; queued record writes would only fail.
  outbox.discard((entry) => entry.type === 'record.save' && (entry.payload as { record: RecordPayload }).record.typeId === id)
  outbox.enqueue(`recordType:${id}`, 'recordType.delete', { id })
}

export function mirrorRecordSave(record: RecordPayload): void {
  outbox.enqueue(`record:${record.id}`, 'record.save', { record })
}

export function mirrorRecordDelete(id: string): void {
  outbox.enqueue(`record:${id}`, 'record.delete', { id })
}

export function mirrorPageSave(page: UserPage, kind: 'page' | 'template' = 'page'): void {
  // Pages written by a newer app version are read-only here: saving would drop what this version can't read.
  if (isPageLocked(page)) return
  outbox.enqueue(`page:${page.id}`, 'page.save', { page, kind }, 600)
}

export function mirrorPageDelete(id: string): void {
  outbox.enqueue(`page:${id}`, 'page.delete', { id })
}

export function mirrorMemoSave(memo: Memo): void {
  // Typing autosaves often; a short delay sends one write for a burst of edits.
  outbox.enqueue(`memo:${memo.id}`, 'memo.save', { memo }, 800)
}

export function mirrorMemoDelete(id: string): void {
  outbox.enqueue(`memo:${id}`, 'memo.delete', { id })
}

export function mirrorLayoutSave(state: LayoutState): void {
  outbox.enqueue('layout', 'layout.save', { state }, 600)
}
