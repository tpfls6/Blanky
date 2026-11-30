// Outbox integration test against the LOCAL Supabase stack (`supabase start`), never the project server.
// It blocks requests to Supabase to simulate an outage and checks that page changes made meanwhile
// are kept on the device, survive a reload, are not undone by the server copy and reach the server
// once it is back. It also checks that a page saved by a newer app version stays read-only.
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { pause, q, settledLibrary, startLocal } from './local-supabase-harness.mjs'

const local = await startLocal(5197)
try {
  const user = await local.createUser()
  const pageId = crypto.randomUUID()
  const lockedId = crypto.randomUUID()
  const now = new Date().toISOString()
  const lockedBlocks = [{ id: 'w1', type: 'widget', props: { widgetId: 'x' } }, { id: 't1', type: 'text', props: { text: 'Newer text' } }]
  const { error } = await local.admin.from('user_pages').insert([
    { id: pageId, user_id: user.id, name: 'Server name', icon: 'StickyNote', sort: 0, kind: 'page', schema_version: 1, blocks: [], created_at: now, updated_at: now },
    { id: lockedId, user_id: user.id, name: 'Newer page', icon: 'StickyNote', sort: 1, kind: 'page', schema_version: 2, blocks: lockedBlocks, created_at: now, updated_at: now },
  ])
  if (error) throw error
  const serverPage = async id => (await local.admin.from('user_pages').select('name, schema_version, blocks').eq('id', id).maybeSingle()).data
  const outboxKey = 'blanky.outbox.' + user.id
  const rowFor = name => `[...document.querySelectorAll('article')].find(a=>a.textContent.includes(${q(name)}))`
  const nameInput = "input[aria-label='페이지 이름']"

  const d = await local.device()
  const rename = async (from, to) => {
    await d.evaluate(`[...${rowFor(from)}.querySelectorAll('button')].find(b=>b.textContent.trim()==='편집').click()`)
    await d.wait(`document.querySelector(${q(nameInput)})`, 'rename form')
    await d.fill(nameInput, to)
    await d.evaluate(`document.querySelector(${q(nameInput)}).form.requestSubmit()`)
  }
  await d.seed(user.id, settledLibrary())
  await d.signIn(user)
  await d.navigate('/custom')
  await d.wait(rowFor('Server name'), 'server page listed')
  await d.wait(rowFor('Newer page'), 'newer page listed')

  // 1. A rename made while the server is unreachable stays queued and survives a reload.
  await d.block(true)
  await rename('Server name', 'Offline name')
  await d.wait(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]').some(e=>e.key==='page:${pageId}'&&e.attempts>0)`, 'rename queued after failed send', 100)
  assert.equal((await serverPage(pageId)).name, 'Server name', 'server not reached during outage')
  await d.navigate()
  await d.wait(rowFor('Offline name'), 'rename kept after reload')
  assert.ok((await d.evaluate(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]')`)).some(e => e.key === 'page:' + pageId), 'queue survives reload')

  // 2. When the server is back, the queue is sent and the older server copy does not undo the change.
  await d.block(false)
  await d.navigate()
  await d.wait(rowFor('Offline name'), 'local rename not replaced by server copy')
  for (let i = 0; i < 100 && (await serverPage(pageId)).name !== 'Offline name'; i++) await pause(100)
  assert.equal((await serverPage(pageId)).name, 'Offline name', 'rename reached the server')
  await d.wait(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]').length===0`, 'queue drained')

  // 3. A delete made during an outage is not brought back by the server copy on the next load.
  await d.block(true)
  await d.evaluate(`[...${rowFor('Offline name')}.querySelectorAll('button')].find(b=>b.textContent.trim()==='삭제').click()`)
  await d.wait('document.querySelector("dialog[open] .app-confirm-action")', 'confirm dialog')
  await d.evaluate('document.querySelector("dialog[open] .app-confirm-action").click()')
  await d.wait(`!${rowFor('Offline name')}`, 'page removed locally')
  await d.block(false)
  await d.navigate()
  await d.wait(rowFor('Newer page'), 'list loaded')
  await pause(1500)
  assert.equal(await d.evaluate(`Boolean(${rowFor('Offline name')})`), false, 'deleted page did not come back')
  for (let i = 0; i < 100 && (await serverPage(pageId)); i++) await pause(100)
  assert.equal(await serverPage(pageId), null, 'delete reached the server')

  // 4. A page from a newer schema opens read-only and is never saved over.
  await rename('Newer page', 'Old app rename')
  await pause(1500)
  const locked = await serverPage(lockedId)
  assert.equal(locked.name, 'Newer page', 'newer page name untouched')
  assert.equal(locked.schema_version, 2)
  assert.deepEqual(locked.blocks, lockedBlocks, 'newer page blocks untouched')
  await d.navigate('/pages/' + lockedId)
  await d.wait('document.querySelector("[data-page-locked]")', 'read-only notice')

  // 5. The server refuses an older-schema write even if a client tries one.
  const client = createClient(local.api, local.anonKey, { auth: { persistSession: false } })
  await client.auth.signInWithPassword({ email: user.email, password: user.password })
  const downgrade = await client.from('user_pages').update({ schema_version: 1, blocks: [] }).eq('id', lockedId)
  assert.ok(downgrade.error, 'server rejects lowering the schema version')
  assert.deepEqual((await serverPage(lockedId)).blocks, lockedBlocks)

  assert.deepEqual(d.errors, [])
  console.log('PASS: outage-queued, survives-reload, sent-on-reconnect, no-server-overwrite, delete-not-resurrected, newer-page-read-only, server-guard')
} finally {
  await local.stop()
}
