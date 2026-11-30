import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.generated.ts'
import { AppError } from './errors.ts'
import { createRecordRepository } from './recordRepository.ts'
import type { CustomRecord } from '../../types/src/record.ts'

// App data kept in custom_records under a per-account system record type (diary, memo, page layouts).
// The type id is derived from the account, so every device finds the same type without a lookup table.

export const MEMO_TYPE_MARKER = 'blanky:system:memo:v1'
export const LAYOUT_TYPE_MARKER = 'blanky:system:layout:v1'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Stable record type id for one account and one system kind. */
export function systemTypeId(userId: string, salt: bigint): string {
  return userId.slice(0, -12) + (BigInt('0x' + userId.slice(-12)) ^ salt).toString(16).padStart(12, '0')
}

/** Record id for a local id. UUIDs pass through; other ids (legacy browser ids) map to a stable UUID. */
export async function systemRecordId(marker: string, userId: string, id: string): Promise<string> {
  if (UUID.test(id)) return id
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(marker + '\0' + userId + '\0' + id))
  const bytes = new Uint8Array(digest).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

function missing(error: unknown, code: string): boolean {
  return error instanceof AppError && error.code === code
}

type Records = ReturnType<typeof createRecordRepository>

/** Creates the system type once per account; safe across tabs and devices racing to create it. */
export function systemTypeEnsurer(records: Records, userId: string, typeId: string, marker: string, name: string, icon: string) {
  let ready: Promise<string> | null = null
  return () => {
    if (!ready) ready = (async () => {
      try {
        const type = await records.getCustomRecordType(typeId)
        if (type.description !== marker) throw new Error(`${name} 템플릿 ID 충돌`)
      } catch (error) {
        if (!missing(error, 'CUSTOM_RECORD_TYPE_NOT_FOUND')) throw error
        try {
          await records.createCustomRecordType(userId, { id: typeId, name, description: marker, icon, color: '', blocks: [] })
        } catch (createError) {
          const existing = await records.getCustomRecordType(typeId).catch(() => { throw createError })
          if (existing.description !== marker) throw createError
        }
      }
      return typeId
    })().catch(error => { ready = null; throw error })
    return ready
  }
}

export function createSystemRecordStore(client: SupabaseClient<Database>, userId: string, kind: { marker: string; salt: bigint; name: string; icon: string }) {
  const records = createRecordRepository(client)
  const typeId = systemTypeId(userId, kind.salt)
  const ensureType = systemTypeEnsurer(records, userId, typeId, kind.marker, kind.name, kind.icon)
  return {
    typeId,
    /** All records of this kind; an account that never saved one has none (and no type is created). */
    async list(): Promise<CustomRecord[]> {
      try {
        const type = await records.getCustomRecordType(typeId)
        if (type.description !== kind.marker) throw new Error(`${kind.name} 템플릿 ID 충돌`)
      } catch (error) {
        if (missing(error, 'CUSTOM_RECORD_TYPE_NOT_FOUND')) return []
        throw error
      }
      return records.getCustomRecords(typeId)
    },
    /** Creates or replaces one record. Retrying after a lost response is safe. */
    async save(sourceId: string, title: string, values: Record<string, unknown>): Promise<void> {
      const id = await systemRecordId(kind.marker, userId, sourceId)
      const recordTypeId = await ensureType()
      const input = { title, values: { ...values, kind: kind.marker, sourceId } }
      try {
        await records.updateCustomRecord(id, input)
      } catch (error) {
        if (!missing(error, 'CUSTOM_RECORD_NOT_FOUND')) throw error
        try {
          await records.createCustomRecord(userId, { id, recordTypeId, ...input })
        } catch (createError) {
          await records.updateCustomRecord(id, input).catch(() => { throw createError })
        }
      }
    },
    async remove(sourceId: string): Promise<void> {
      const id = await systemRecordId(kind.marker, userId, sourceId)
      try {
        await records.deleteCustomRecord(id)
      } catch (error) {
        if (!missing(error, 'CUSTOM_RECORD_NOT_FOUND')) throw error
      }
    },
  }
}

export const MEMO_KIND = { marker: MEMO_TYPE_MARKER, salt: 0x3e3000000002n, name: 'Memo', icon: 'StickyNote' }
export const LAYOUT_KIND = { marker: LAYOUT_TYPE_MARKER, salt: 0x1a7000000003n, name: 'Layout', icon: 'LayoutGrid' }
