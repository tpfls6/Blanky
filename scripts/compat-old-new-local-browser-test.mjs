// Old and new app versions against the same LOCAL Supabase stack (never the project server).
// The old app is the deployed build checked out in another worktree (COMPAT_OLD_ROOT, default
// ../Blanky-compat-old). Checks that data the new app writes (memo/layout system records, device rows)
// does not break or show up in the old app, that page edits cross versions both ways, and that an old
// app cannot overwrite a page saved with a newer schema.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { pause, q, settledLibrary, startLocal } from './local-supabase-harness.mjs'

const oldRoot = resolve(process.env.COMPAT_OLD_ROOT ?? '../Blanky-compat-old')
if (!existsSync(resolve(oldRoot, 'package.json'))) throw new Error('Old app checkout missing: ' + oldRoot)
const local = await startLocal(5200)
const cleanups = []
try {
  const oldBase = await local.serve(5201, oldRoot)
  const user = await local.createUser()
  const key = 'blanky.library.' + user.id
  const until = async (check, label) => { for (let i = 0; i < 150; i++) { if (await check()) return; await pause(100) } throw new Error('Timed out: ' + label) }
  const page = async id => (await local.admin.from('user_pages').select('name, schema_version, blocks').eq('id', id).maybeSingle()).data
  const now = new Date().toISOString()
  const pageId = crypto.randomUUID()
  const newerId = crypto.randomUUID()
  const newerBlocks = [{ id: 'w1', type: 'widget', props: { widgetId: 'x' } }]
  await local.admin.from('user_pages').insert([
    { id: pageId, user_id: user.id, name: 'Shared page', icon: 'StickyNote', sort: 0, kind: 'page', schema_version: 1, blocks: [], created_at: now, updated_at: now },
    { id: newerId, user_id: user.id, name: 'Newer page', icon: 'StickyNote', sort: 1, kind: 'page', schema_version: 2, blocks: newerBlocks, created_at: now, updated_at: now },
  ]).then(({ error }) => { if (error) throw error })

  // 1. New app: uploads local memos, stores a layout and reports its device.
  const fresh = await local.device()
  const memo = { id: crypto.randomUUID(), title: 'New-app memo', body: 'b', categoryId: null, tags: [], createdAt: now, updatedAt: now }
  await fresh.seed(user.id, settledLibrary({ items: [], categories: [], memos: [memo] }))
  await fresh.signIn(user)
  await until(async () => ((await local.admin.from('custom_records').select('values').eq('user_id', user.id)).data ?? []).some(r => r.values?.sourceId === memo.id), 'memo uploaded by new app')
  await fresh.navigate('/custom?tab=layout')
  await fresh.wait('document.querySelector("select.field.select")', 'gap control')
  await fresh.fill('select.field.select', '24')
  await until(async () => ((await local.admin.from('custom_records').select('values').eq('user_id', user.id)).data ?? []).some(r => r.values?.gaps?.schedule === 24), 'layout uploaded')
  const devices = (await local.admin.from('client_devices').select('platform, app_version').eq('user_id', user.id)).data
  assert.equal(devices.length, 1, 'new app reports its device')
  assert.match(devices[0].app_version, /^\d{4}\.\d{2}\.\d{2}\+\w+$/)

  // 2. Old app: loads the same account without errors and shows none of the new system records.
  const old = await local.device(oldBase)
  await old.seed(user.id, settledLibrary({ items: [], categories: [] }))
  await old.signIn(user)
  await old.navigate('/schedule')
  await old.wait('document.getElementById("app-sidebar")', 'old app shell')
  await pause(2500)
  const sidebar = await old.evaluate('document.getElementById("app-sidebar").innerText')
  assert.ok(!/\bMemo\b|\bLayout\b/.test(sidebar), 'system record types stay out of the old sidebar: ' + sidebar)
  await old.navigate('/settings/records')
  await pause(1500)
  const recordsPage = await old.evaluate('document.querySelector("main")?.innerText ?? ""')
  assert.ok(!recordsPage.includes('blanky:system'), 'no system marker shown in old settings')

  // 3. Page edits cross versions: old renames, new sees it; the newer-schema page is not overwritten.
  await old.navigate('/custom')
  const rowFor = name => `[...document.querySelectorAll('article')].find(a=>a.textContent.includes(${q(name)}))`
  await old.wait(rowFor('Shared page'), 'page listed in old app')
  for (const [from, to] of [['Shared page', 'Renamed by old app'], ['Newer page', 'Old app overwrite']]) {
    await old.evaluate(`[...${rowFor(from)}.querySelectorAll('button')].find(b=>b.textContent.trim()==='편집').click()`)
    await old.wait(`document.querySelector("input[aria-label='페이지 이름']")`, 'rename form')
    await old.fill("input[aria-label='페이지 이름']", to)
    await old.evaluate(`document.querySelector("input[aria-label='페이지 이름']").form.requestSubmit()`)
    await pause(1500)
  }
  await until(async () => (await page(pageId)).name === 'Renamed by old app', 'old app rename reached the server')
  const newer = await page(newerId)
  assert.equal(newer.name, 'Newer page', 'old app could not overwrite a newer-schema page')
  assert.deepEqual(newer.blocks, newerBlocks)
  assert.equal(newer.schema_version, 2)
  await fresh.navigate('/custom')
  await fresh.wait(rowFor('Renamed by old app'), 'new app shows the old app rename')

  // 4. The memo uploaded by the new app is still on the server after the old app ran.
  assert.ok(((await local.admin.from('custom_records').select('values').eq('user_id', user.id)).data ?? []).some(r => r.values?.sourceId === memo.id), 'memo kept on the server')

  // 5. Paid themes: the new app lists them through store_paid_themes() without their package; the old app
  //    reads the themes table directly, where a paid row is now hidden, so it simply does not list it.
  const paidId = crypto.randomUUID()
  cleanups.push(() => local.admin.from('themes').delete().eq('id', paidId))
  const inserted = await local.admin.from('themes').insert({ id: paidId, creator_name: 'Blanky', name: 'Paid compat theme', visibility: 'public', pricing_type: 'paid', price: 2000, theme_config: { mode: 'light' }, custom_css: '[data-theme-slot=app]{color:red}' })
  if (inserted.error) throw inserted.error
  await fresh.navigate('/store')
  await fresh.wait('document.querySelector("main")?.innerText.includes("Paid compat theme")', 'paid theme listed by new app')
  const member = createClient(local.api, local.anonKey, { auth: { persistSession: false } })
  await member.auth.signInWithPassword({ email: user.email, password: user.password })
  assert.equal((await member.from('themes').select('custom_css').eq('id', paidId)).data.length, 0, 'paid package columns are not readable')
  await old.navigate('/store')
  await pause(2000)
  assert.equal(await old.evaluate('document.querySelector("main")?.innerText.includes("Paid compat theme") ?? false'), false, 'old app does not list paid themes (none exist in production)')

  assert.deepEqual(fresh.errors, [], 'new app errors')
  assert.deepEqual(old.errors, [], 'old app errors')
  console.log('PASS: new-app memo/layout/device sync, old app loads cleanly without system records, cross-version page rename, newer-schema page protected')
} finally {
  for (const run of cleanups) await run()
  await local.stop()
}
