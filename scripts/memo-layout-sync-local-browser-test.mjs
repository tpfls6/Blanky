// Memo and built-in layout sync between two devices, against the LOCAL Supabase stack only.
// Device A starts with memos that only ever lived in its browser storage (one with a legacy id); they
// must reach the server once, stay in A's storage, and show up on device B. A layout gap set on A must
// reach B, and a memo deleted on B must land in A's trash rather than vanish.
import assert from 'node:assert/strict'
import { pause, q, settledLibrary, startLocal } from './local-supabase-harness.mjs'

const MEMO_MARKER = 'blanky:system:memo:v1'
const LAYOUT_MARKER = 'blanky:system:layout:v1'
const local = await startLocal(5198)
try {
  const user = await local.createUser()
  const key = 'blanky.library.' + user.id
  const stored = device => device.evaluate(`JSON.parse(localStorage.getItem(${q(key)})||'{}')`)
  const serverRecords = async marker => (await local.admin.from('custom_records').select('id, values').eq('user_id', user.id)).data.filter(row => row.values?.kind === marker)
  const until = async (check, label) => { for (let i = 0; i < 150; i++) { if (await check()) return; await pause(100) } throw new Error('Timed out: ' + label) }

  const kept = { id: crypto.randomUUID(), title: 'Kept memo', body: 'stays everywhere', categoryId: null, tags: ['x'], createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }
  const legacy = { id: 'memo-legacy-1', title: 'Legacy memo', body: 'old browser id', categoryId: null, tags: [], favorite: true, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' }

  // 1. Device A uploads the memos it had before syncing and keeps its own copy.
  const a = await local.device()
  await a.seed(user.id, settledLibrary({ items: [], categories: [], memos: [kept, legacy] }))
  await a.signIn(user)
  await until(async () => (await serverRecords(MEMO_MARKER)).length === 2, 'memos uploaded')
  const uploaded = await serverRecords(MEMO_MARKER)
  assert.ok(uploaded.some(row => row.values.sourceId === 'memo-legacy-1' && /^[0-9a-f-]{36}$/.test(row.id)), 'legacy id mapped to a UUID record')
  assert.deepEqual((await stored(a)).memos.map(m => m.id).sort(), [kept.id, 'memo-legacy-1'].sort(), 'local memos untouched')
  await until(async () => (await a.evaluate(`JSON.parse(localStorage.getItem('blanky.outbox.${user.id}')||'[]').length`)) === 0, 'queue drained')

  // 2. A layout gap chosen on device A is stored on the server.
  await a.navigate('/custom?tab=layout')
  await a.wait('document.querySelector("select.field.select")', 'gap control')
  await a.fill('select.field.select', '32')
  await until(async () => (await serverRecords(LAYOUT_MARKER))[0]?.values?.gaps?.schedule === 32, 'layout uploaded')

  // 3. Device B (fresh browser, same account) receives memos with their original ids and the layout.
  const b = await local.device()
  await b.seed(user.id, settledLibrary({ items: [], categories: [] }))
  await b.signIn(user)
  await b.wait(`JSON.parse(localStorage.getItem(${q(key)})||'{}').memos?.length===2`, 'memos on device B')
  const onB = (await stored(b)).memos
  assert.deepEqual(onB.find(m => m.id === 'memo-legacy-1'), legacy, 'legacy memo arrives unchanged')
  assert.deepEqual(onB.find(m => m.id === kept.id), kept)
  await b.wait(`JSON.parse(localStorage.getItem(${q(key)})||'{}').pageGaps?.schedule===32`, 'layout on device B')

  // 4. A memo deleted on B goes to A's trash on A's next load.
  await b.navigate('/memo')
  await b.wait(`document.querySelector('[aria-label=${q('Kept memo 삭제')}]')`, 'memo row on B')
  await b.evaluate(`document.querySelector('[aria-label=${q('Kept memo 삭제')}]').click()`)
  await pause(300)
  if (await b.evaluate('Boolean(document.querySelector("dialog[open] .app-confirm-action"))')) await b.evaluate('document.querySelector("dialog[open] .app-confirm-action").click()')
  await until(async () => (await serverRecords(MEMO_MARKER)).length === 1, 'delete reached the server')
  await a.navigate('/memo')
  await a.wait(`JSON.parse(localStorage.getItem(${q(key)})||'{}').memos?.length===1`, 'memo removed on A')
  const afterA = await stored(a)
  assert.equal(afterA.memos[0].id, 'memo-legacy-1')
  assert.ok(afterA.trash.some(item => item.kind === 'memo' && JSON.stringify(item).includes(kept.id)), 'deleted memo kept in A\'s trash')
  await pause(1200)
  assert.equal((await serverRecords(MEMO_MARKER)).length, 1, 'A did not upload the deleted memo again')

  assert.deepEqual([...a.errors, ...b.errors], [])
  console.log('PASS: first-upload, local-copy-kept, legacy-id, layout-up, cross-device-memos, cross-device-layout, remote-delete-to-trash')
} finally {
  await local.stop()
}
