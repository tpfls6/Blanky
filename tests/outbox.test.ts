import assert from 'node:assert/strict'
import test from 'node:test'
import { createOutbox, outboxStorageKey, retryDelay, STALLED_AFTER, type OutboxStorage } from '../src/services/outbox.ts'

function memoryStorage(seed: Record<string, string> = {}): OutboxStorage & { data: Record<string, string> } {
  const data = { ...seed }
  return { data, read: (key) => data[key] ?? null, write: (key, value) => { data[key] = value } }
}

function harness(handlers: Record<string, (payload: unknown) => Promise<void>>, storage = memoryStorage()) {
  let time = 1_000
  const outbox = createOutbox({
    storage,
    handlers,
    now: () => time,
    schedule: () => () => undefined, // Tests drive flushing by hand.
    coalesce: (queued, next) => next.type === 'merge' ? { type: queued.type, payload: { ...(queued.payload as object), ...(next.payload as object) } } : next,
  })
  return { outbox, storage, advance: (ms: number) => { time += ms } }
}

test('queued writes survive a reload and are sent in order', async () => {
  const sent: string[] = []
  const first = harness({ save: async (payload) => { sent.push(String(payload)) } })
  first.outbox.bind('u1')
  first.outbox.enqueue('a', 'save', 'A')
  first.outbox.enqueue('b', 'save', 'B')
  assert.equal(JSON.parse(first.storage.data[outboxStorageKey('u1')]).length, 2)

  const second = harness({ save: async (payload) => { sent.push(String(payload)) } }, first.storage)
  second.outbox.bind('u1')
  await second.outbox.flush()
  assert.deepEqual(sent, ['A', 'B'])
  assert.equal(second.outbox.status().pending, 0)
  assert.equal(JSON.parse(second.storage.data[outboxStorageKey('u1')]).length, 0)
})

test('a failed write stays queued, backs off and is retried until it succeeds', async () => {
  let fail = true
  const { outbox, advance } = harness({ save: async () => { if (fail) throw new Error('offline') } })
  outbox.bind('u1')
  outbox.enqueue('a', 'save', 'A')
  await outbox.flush()
  assert.equal(outbox.entries()[0].attempts, 1)
  assert.equal(outbox.entries()[0].error, 'offline')
  // Not due yet: flushing again does nothing.
  await outbox.flush()
  assert.equal(outbox.entries()[0].attempts, 1)
  advance(retryDelay(1))
  fail = false
  await outbox.flush()
  assert.equal(outbox.entries().length, 0)
})

test('entries that keep failing are reported as stalled but never dropped', async () => {
  const { outbox, advance } = harness({ save: async () => { throw new Error('down') } })
  outbox.bind('u1')
  outbox.enqueue('a', 'save', 'A')
  for (let i = 0; i < STALLED_AFTER + 3; i += 1) {
    await outbox.flush()
    advance(retryDelay(i + 1))
  }
  assert.equal(outbox.status().pending, 1)
  assert.equal(outbox.status().stalled, 1)
  await outbox.retryNow()
  assert.equal(outbox.entries().length, 1)
})

test('a newer change for the same key replaces the queued one but keeps its place', async () => {
  const sent: string[] = []
  const { outbox } = harness({ save: async (payload) => { sent.push(JSON.stringify(payload)) }, delete: async (payload) => { sent.push('del ' + String(payload)) } })
  outbox.bind('u1')
  outbox.enqueue('type', 'save', { v: 1 })
  outbox.enqueue('record', 'save', { r: 1 })
  outbox.enqueue('type', 'merge', { w: 2 })
  await outbox.flush()
  assert.deepEqual(sent, ['{"v":1,"w":2}', '{"r":1}'])
  sent.length = 0
  outbox.enqueue('record', 'save', { r: 2 })
  outbox.enqueue('record', 'delete', 'record')
  await outbox.flush()
  assert.deepEqual(sent, ['del record'])
})

test('a change made while its older version is being sent is kept for the next send', async () => {
  const sent: unknown[] = []
  let release: () => void = () => undefined
  const { outbox } = harness({ save: async (payload) => { sent.push(payload); if (sent.length === 1) await new Promise<void>((resolve) => { release = resolve }) } })
  outbox.bind('u1')
  outbox.enqueue('a', 'save', 1)
  const running = outbox.flush()
  await Promise.resolve()
  outbox.enqueue('a', 'save', 2)
  release()
  await running
  await outbox.flush()
  assert.deepEqual(sent, [1, 2])
  assert.equal(outbox.entries().length, 0)
})

test('queues are kept per user and nothing is queued while signed out', async () => {
  const sent: string[] = []
  const { outbox, storage } = harness({ save: async (payload) => { sent.push(String(payload)) } })
  outbox.enqueue('a', 'save', 'ignored')
  assert.equal(outbox.entries().length, 0)
  outbox.bind('u1')
  outbox.enqueue('a', 'save', 'mine')
  outbox.bind('u2')
  assert.equal(outbox.entries().length, 0)
  await outbox.flush()
  assert.deepEqual(sent, [])
  outbox.bind('u1')
  assert.equal(outbox.entries().length, 1)
  assert.ok(storage.data[outboxStorageKey('u1')].includes('mine'))
})

test('discard removes matching entries and corrupt storage loads as empty', () => {
  const { outbox } = harness({}, memoryStorage({ [outboxStorageKey('u1')]: '{not json' }))
  outbox.bind('u1')
  assert.equal(outbox.entries().length, 0)
  outbox.enqueue('r1', 'record.save', { typeId: 't' })
  outbox.enqueue('r2', 'record.save', { typeId: 'x' })
  outbox.discard((entry) => (entry.payload as { typeId: string }).typeId === 't')
  assert.deepEqual(outbox.entries().map((entry) => entry.key), ['r2'])
})
