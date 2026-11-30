import assert from 'node:assert/strict'
import test from 'node:test'
import { coercePage, isPageLocked, SCHEMA_VERSION } from '../src/features/builder/schema.ts'

const newer = {
  id: 'p1',
  name: 'Board',
  icon: 'StickyNote',
  sort: 0,
  schemaVersion: SCHEMA_VERSION + 1,
  blocks: [
    { id: 'b1', type: 'text', props: { text: 'kept' } },
    { id: 'b2', type: 'widget', props: { widgetId: 'w1', futureProp: 3 } },
  ],
  widgets: { w1: { type: 'task.list', config: { limit: 5 } } },
  layouts: { desktop: [{ id: 'w1', x: 0, y: 0, w: 4, h: 3 }] },
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
}

test('pages from the current schema are not locked and carry no raw copy', () => {
  const page = coercePage({ ...newer, schemaVersion: SCHEMA_VERSION })
  assert.ok(page)
  assert.equal(isPageLocked(page), false)
  assert.equal(page.raw, undefined)
})

test('a page from a newer schema is locked and keeps everything it stored', () => {
  const page = coercePage(newer)
  assert.ok(page)
  assert.equal(isPageLocked(page), true)
  // Shown best-effort with the blocks this version knows.
  assert.deepEqual(page.blocks.map((block) => block.id), ['b1'])
  assert.deepEqual(page.raw?.widgets, newer.widgets)
  assert.deepEqual(page.raw?.blocks, newer.blocks)
})

test('a locked page survives a local save and reload without losing data', () => {
  const page = coercePage(newer)
  const reloaded = coercePage(JSON.parse(JSON.stringify(page)))
  assert.ok(reloaded)
  assert.equal(isPageLocked(reloaded), true)
  assert.deepEqual(reloaded.raw?.layouts, newer.layouts)
  assert.deepEqual(reloaded.raw?.blocks, newer.blocks)
})
