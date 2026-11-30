import assert from 'node:assert/strict'
import test from 'node:test'
import { diffMemos, layoutFromRecord, layoutValues, memoFromRecord, memoSignature, memoValues, mergeLayout, mergeMemos } from '../src/state/systemSync.ts'
import type { Memo } from '../src/types/records.ts'

const memo = (id: string, updatedAt: string, extra: Partial<Memo> = {}): Memo => ({
  id, title: 'T' + id, body: 'B' + id, categoryId: null, tags: [], createdAt: '2026-11-01T00:00:00.000Z', updatedAt, ...extra,
})
const none = () => false

test('memo values round-trip through a stored record, keeping legacy ids and favorites', () => {
  const source = memo('memo-seed', '2026-11-03T00:00:00.000Z', { favorite: true, tags: ['a'], categoryId: 'c1' })
  const back = memoFromRecord({ id: 'uuid-x', title: 'ignored', values: { ...memoValues(source), sourceId: 'memo-seed' }, createdAt: 'x', updatedAt: 'y' })
  assert.deepEqual(back, source)
  const plain = memoFromRecord({ id: 'uuid-y', title: 'T', values: { ...memoValues(memo('m', '2026-11-03T00:00:00.000Z')) }, createdAt: 'x', updatedAt: 'y' })
  assert.equal(plain.id, 'uuid-y')
  assert.equal('favorite' in plain, false)
})

test('first sync keeps every local memo and adds the server ones', () => {
  const result = mergeMemos({ local: [memo('a', '1')], remote: [memo('b', '1')], pending: none, migrated: false })
  assert.deepEqual(result.memos.map((m) => m.id), ['b', 'a'])
  assert.deepEqual(result.trashed, [])
})

test('the server copy wins unless the local one is newer or still queued', () => {
  const result = mergeMemos({
    local: [memo('a', '2'), memo('b', '1', { title: 'old' }), memo('c', '1', { title: 'queued' })],
    remote: [memo('a', '1'), memo('b', '2', { title: 'new' }), memo('c', '3', { title: 'server' })],
    pending: (id) => id === 'c',
    migrated: true,
  })
  assert.deepEqual(result.memos.map((m) => [m.id, m.title]), [['a', 'Ta'], ['b', 'new'], ['c', 'queued']])
  assert.deepEqual(result.upload.map((m) => m.id), ['a'])
})

test('equal times take the server copy, so a favorite set on another device arrives', () => {
  const result = mergeMemos({ local: [memo('a', '1')], remote: [memo('a', '1', { favorite: true })], pending: none, migrated: true })
  assert.equal(result.memos[0].favorite, true)
})

test('after the first sync a memo gone from the server moves to the trash instead of vanishing', () => {
  const result = mergeMemos({ local: [memo('a', '1'), memo('b', '1')], remote: [memo('a', '1')], pending: none, migrated: true })
  assert.deepEqual(result.memos.map((m) => m.id), ['a'])
  assert.deepEqual(result.trashed.map((m) => m.id), ['b'])
})

test('a memo deleted here but still queued is not brought back by the server copy', () => {
  const result = mergeMemos({ local: [], remote: [memo('a', '1')], pending: (id) => id === 'a', migrated: true })
  assert.deepEqual(result.memos, [])
})

test('diff finds edits, new memos and deletions once, then nothing', () => {
  const baseline = new Map([['a', memoSignature(memo('a', '1'))], ['b', memoSignature(memo('b', '1'))]])
  const first = diffMemos(baseline, [memo('a', '2', { body: 'edited' }), memo('c', '1')])
  assert.deepEqual(first.save.map((m) => m.id), ['a', 'c'])
  assert.deepEqual(first.remove, ['b'])
  const again = diffMemos(baseline, [memo('a', '2', { body: 'edited' }), memo('c', '1')])
  assert.deepEqual(again, { save: [], remove: [] })
  // Favorites change without a new updatedAt; the diff still sees them.
  assert.equal(diffMemos(baseline, [memo('a', '2', { body: 'edited', favorite: true }), memo('c', '1')]).save.length, 1)
})

test('layouts: queued or newer local wins, otherwise the server copy, never-synced local yields', () => {
  const local = { layouts: { diary: [] }, gaps: { diary: 24 }, updatedAt: '2026-11-02' }
  const remote = { layouts: {}, gaps: { diary: 8 }, updatedAt: '2026-11-01' }
  assert.deepEqual(mergeLayout(local, remote, false), { state: local, upload: true })
  assert.deepEqual(mergeLayout(local, { ...remote, updatedAt: '2026-11-03' }, false).state.gaps, { diary: 8 })
  assert.deepEqual(mergeLayout(local, { ...remote, updatedAt: '2026-11-03' }, true), { state: local, upload: false })
  assert.equal(mergeLayout({ ...local, updatedAt: '' }, remote, false).state, remote)
  assert.deepEqual(mergeLayout(local, null, false), { state: local, upload: true })
  assert.deepEqual(mergeLayout({ layouts: {}, gaps: {}, updatedAt: '' }, null, false).upload, false)
  const stored = layoutFromRecord({ id: 'r', title: 'L', values: layoutValues({ layouts: {}, gaps: { memo: 32, bogus: 3 } as never, updatedAt: 'x' }), createdAt: '', updatedAt: '' })
  assert.deepEqual(stored.gaps, { memo: 32 })
})
