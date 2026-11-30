// Persistent write queue for changes that are applied locally first and sent to Supabase afterwards.
// One entry per entity key: a newer change replaces the queued one but keeps its place in line, so a
// record type created before its records is still sent first. Failed sends are retried with backoff
// and never dropped; entries that keep failing are reported as stalled but stay queued.

export type OutboxEntry = {
  key: string
  type: string
  payload: unknown
  rev: number
  attempts: number
  nextAt: number
  error?: string
}

export type OutboxStatus = { pending: number; stalled: number }

export type OutboxStorage = {
  read(key: string): string | null
  write(key: string, value: string): void
}

export type OutboxHandlers = Record<string, (payload: unknown) => Promise<void>>

/** Merges a new change into the queued one for the same key. Returns the payload to keep. */
export type OutboxCoalesce = (queued: { type: string; payload: unknown }, next: { type: string; payload: unknown }) => { type: string; payload: unknown }

// Retry delays in ms. After the last step the delay stays at the last value.
export const RETRY_DELAYS = [5_000, 30_000, 120_000, 300_000, 900_000, 1_800_000]
export const STALLED_AFTER = 4

export function retryDelay(attempts: number) {
  return RETRY_DELAYS[Math.min(Math.max(attempts, 1), RETRY_DELAYS.length) - 1]
}

export function outboxStorageKey(userId: string) {
  return `blanky.outbox.${userId}`
}

export function parseEntries(raw: string | null): OutboxEntry[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((item): item is OutboxEntry =>
      !!item && typeof item === 'object' && typeof (item as OutboxEntry).key === 'string' && typeof (item as OutboxEntry).type === 'string')
      .map((item) => ({ ...item, rev: Number(item.rev) || 0, attempts: Number(item.attempts) || 0, nextAt: Number(item.nextAt) || 0 }))
  } catch {
    return []
  }
}

export type Outbox = ReturnType<typeof createOutbox>

export function createOutbox(options: {
  storage: OutboxStorage
  handlers: OutboxHandlers
  coalesce?: OutboxCoalesce
  now?: () => number
  schedule?: (run: () => void, delay: number) => () => void
}) {
  const now = options.now ?? (() => Date.now())
  const schedule = options.schedule ?? ((run, delay) => {
    const id = setTimeout(run, delay)
    return () => clearTimeout(id)
  })
  let userId: string | null = null
  let entries: OutboxEntry[] = []
  let flushing: Promise<void> | null = null
  let again = false
  let cancelTimer: (() => void) | null = null
  let counter = 0
  const listeners = new Set<() => void>()
  let status: OutboxStatus = { pending: 0, stalled: 0 }

  const persist = () => {
    if (userId) options.storage.write(outboxStorageKey(userId), JSON.stringify(entries))
    const next = { pending: entries.length, stalled: entries.filter((item) => item.attempts >= STALLED_AFTER).length }
    if (next.pending !== status.pending || next.stalled !== status.stalled) {
      status = next
      for (const listener of listeners) listener()
    }
  }

  const arm = () => {
    cancelTimer?.()
    cancelTimer = null
    if (!userId || entries.length === 0) return
    const due = Math.min(...entries.map((item) => item.nextAt))
    cancelTimer = schedule(() => { cancelTimer = null; void flush() }, Math.max(0, due - now()))
  }

  async function runOnce() {
    const owner = userId
    const due = entries.filter((item) => item.nextAt <= now())
    for (const entry of due) {
      if (userId !== owner) return
      const handler = options.handlers[entry.type]
      let failure: string | null = null
      if (!handler) failure = `Unknown outbox type ${entry.type}`
      else {
        try {
          await handler(entry.payload)
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
        }
      }
      if (userId !== owner) return
      const index = entries.findIndex((item) => item.key === entry.key)
      if (index < 0) continue
      const current = entries[index]
      if (current.rev !== entry.rev) continue // Replaced while sending: keep the newer change queued.
      if (failure === null) entries.splice(index, 1)
      else {
        const attempts = current.attempts + 1
        entries[index] = { ...current, attempts, nextAt: now() + retryDelay(attempts), error: failure }
      }
      persist()
    }
  }

  function flush(): Promise<void> {
    if (!userId) return Promise.resolve()
    if (flushing) {
      again = true
      return flushing
    }
    flushing = (async () => {
      try {
        do {
          again = false
          await runOnce()
        } while (again)
      } finally {
        flushing = null
        arm()
      }
    })()
    return flushing
  }

  return {
    /** Switches the queue to a signed-in user (or none) and loads that user's saved entries. */
    bind(next: string | null) {
      if (next === userId) return
      cancelTimer?.()
      cancelTimer = null
      userId = next
      entries = next ? parseEntries(options.storage.read(outboxStorageKey(next))) : []
      persist()
      arm()
    },
    get userId() {
      return userId
    },
    enqueue(key: string, type: string, payload: unknown, delay = 0) {
      if (!userId) return
      const rev = ++counter + now()
      const index = entries.findIndex((item) => item.key === key)
      const at = now() + delay
      if (index >= 0) {
        const merged = options.coalesce ? options.coalesce(entries[index], { type, payload }) : { type, payload }
        entries[index] = { key, type: merged.type, payload: merged.payload, rev, attempts: 0, nextAt: at }
      } else {
        entries.push({ key, type, payload, rev, attempts: 0, nextAt: at })
      }
      persist()
      arm()
    },
    /** Removes queued entries that match, e.g. writes for rows whose parent was deleted. */
    discard(match: (entry: OutboxEntry) => boolean) {
      const before = entries.length
      entries = entries.filter((item) => !match(item))
      if (entries.length !== before) persist()
    },
    /** Retries everything now, ignoring backoff (used when the connection comes back). */
    retryNow() {
      entries = entries.map((item) => ({ ...item, nextAt: Math.min(item.nextAt, now()) }))
      return flush()
    },
    flush,
    has(key: string) {
      return entries.some((item) => item.key === key)
    },
    entries() {
      return entries.map((item) => ({ ...item }))
    },
    status() {
      return status
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
