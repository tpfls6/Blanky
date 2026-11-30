// Outbox integration test against the LOCAL Supabase stack (`supabase start`), never the project server.
// It blocks requests to Supabase to simulate an outage and checks that page changes made meanwhile
// are kept on the device, survive a reload, are not undone by the server copy and reach the server
// once it is back. It also checks that a page saved by a newer app version stays read-only.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'

const status = JSON.parse(execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'supabase.cmd status -o json'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
const api = status.API_URL
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) throw new Error('Local Supabase is not running (supabase start)')
const admin = createClient(api, status.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const base = 'http://127.0.0.1:5197'

const cache = join(homedir(), 'AppData', 'Local', 'ms-playwright')
const cached = (await readdir(cache).catch(() => [])).filter(name => name.startsWith('chromium_headless_shell-')).sort().at(-1)
const chromium = process.env.WORKSPACE_TEST_CHROMIUM ?? (cached ? join(cache, cached, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe') : null)
if (!chromium) throw new Error('Set WORKSPACE_TEST_CHROMIUM to a Chromium executable')

const email = `outbox-${crypto.randomUUID()}@example.test`
const password = crypto.randomUUID() + 'Aa!9'
const { data: created, error: createError } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
if (createError) throw createError
const userId = created.user.id
const pageId = crypto.randomUUID()
const lockedId = crypto.randomUUID()
const now = new Date().toISOString()
const lockedBlocks = [{ id: 'w1', type: 'widget', props: { widgetId: 'x' } }, { id: 't1', type: 'text', props: { text: 'Newer text' } }]
await admin.from('user_pages').insert([
  { id: pageId, user_id: userId, name: 'Server name', icon: 'StickyNote', sort: 0, kind: 'page', schema_version: 1, blocks: [], created_at: now, updated_at: now },
  { id: lockedId, user_id: userId, name: 'Newer page', icon: 'StickyNote', sort: 1, kind: 'page', schema_version: 2, blocks: lockedBlocks, created_at: now, updated_at: now },
]).then(({ error }) => { if (error) throw error })

const profile = await mkdtemp(join(tmpdir(), 'blanky-outbox-test-'))
const browser = spawn(chromium, ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1440,1000', 'about:blank'], { windowsHide: true, stdio: 'pipe' })
let browserOutput = ''
const endpoint = await new Promise((resolve, reject) => {
  browser.on('error', reject)
  browser.stderr.on('data', data => { browserOutput += data; const match = browserOutput.match(/ws:\/\/127\.0\.0\.1:\d+/); if (match) resolve(match[0].replace('ws:', 'http:')) })
})
const server = spawn(process.execPath, ['--input-type=module', '-e', 'import { createServer } from "vite"; const s = await createServer({ server: { host: "127.0.0.1", port: 5197, strictPort: true } }); await s.listen();'], {
  env: { ...process.env, VITE_SUPABASE_URL: api, VITE_SUPABASE_ANON_KEY: status.ANON_KEY }, windowsHide: true, stdio: 'pipe',
})
let serverOutput = ''
server.stdout.on('data', data => { serverOutput += data }); server.stderr.on('data', data => { serverOutput += data })

let ws
const pending = new Map()
let nextId = 0
let loadResolve = null
const errors = []
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}
async function navigate(url) {
  const loaded = new Promise(resolve => { loadResolve = resolve })
  await send(url ? 'Page.navigate' : 'Page.reload', url ? { url } : {})
  await loaded
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function wait(expression, label, tries = 300) {
  for (let i = 0; i < tries; i++) { if (await evaluate('Boolean(' + expression + ')')) return; await pause(100) }
  throw new Error('Timed out: ' + label)
}
const q = value => JSON.stringify(value)
const fill = (selector, value) => evaluate(`(()=>{const el=document.querySelector(${q(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${q(value)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`)
const outboxKey = 'blanky.outbox.' + userId
const queued = () => evaluate(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]')`)
const serverPage = async id => (await admin.from('user_pages').select('name, schema_version, blocks').eq('id', id).maybeSingle()).data
const rowFor = name => `[...document.querySelectorAll('article')].find(a=>a.textContent.includes(${q(name)}))`
const block = on => send('Network.setBlockedURLs', { urls: on ? [api + '/*'] : [] })

try {
  for (let i = 0; i < 300; i++) { try { if ((await fetch(base)).ok) break } catch { /* starting */ } await pause(100); if (i === 299) throw new Error(serverOutput) }
  const target = (await fetch(endpoint + '/json/list').then(r => r.json())).find(t => t.type === 'page')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Page.loadEventFired' && loadResolve) { loadResolve(); loadResolve = null }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    const pair = pending.get(message.id)
    if (pair) { pending.delete(message.id); message.error ? pair.reject(message.error) : pair.resolve(message.result) }
  })
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const k='blanky.library.${userId}';if(!localStorage.getItem(k))localStorage.setItem(k,JSON.stringify({settings:{locale:'ko',onboardingDone:true,onboardingPages:['memo','diary','reading','custom'],customTemplatesGuideSeen:true}}))})()` })

  await navigate(base + '/login')
  await wait('document.querySelector("input[type=email]")', 'login form')
  await fill('input[type=email]', email); await fill('input[type=password]', password)
  await evaluate('document.querySelector("button[type=submit]").click()')
  await wait('location.pathname !== "/login"', 'signed in')
  await navigate(base + '/custom')
  await wait(rowFor('Server name'), 'server page listed')
  await wait(rowFor('Newer page'), 'newer page listed')

  // 1. A rename made while the server is unreachable stays queued and survives a reload.
  await block(true)
  await evaluate(`[...${rowFor('Server name')}.querySelectorAll('button')].find(b=>b.textContent.trim()==='편집').click()`)
  await wait('document.querySelector("input[aria-label=\'페이지 이름\']")', 'rename form')
  await fill("input[aria-label='페이지 이름']", 'Offline name')
  await evaluate(`document.querySelector("input[aria-label='페이지 이름']").form.requestSubmit()`)
  await wait(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]').some(e=>e.key==='page:${pageId}'&&e.attempts>0)`, 'rename queued after failed send', 100)
  assert.equal((await serverPage(pageId)).name, 'Server name', 'server not reached during outage')
  await navigate()
  await wait(rowFor('Offline name'), 'rename kept after reload')
  assert.ok((await queued()).some(e => e.key === 'page:' + pageId), 'queue survives reload')

  // 2. When the server is back, the queue is sent and the older server copy does not undo the change.
  await block(false)
  await navigate()
  await wait(rowFor('Offline name'), 'local rename not replaced by server copy')
  for (let i = 0; i < 100 && (await serverPage(pageId)).name !== 'Offline name'; i++) await pause(100)
  assert.equal((await serverPage(pageId)).name, 'Offline name', 'rename reached the server')
  await wait(`JSON.parse(localStorage.getItem(${q(outboxKey)})||'[]').length===0`, 'queue drained')

  // 3. A delete made during an outage is not brought back by the server copy on the next load.
  await block(true)
  await evaluate(`[...${rowFor('Offline name')}.querySelectorAll('button')].find(b=>b.textContent.trim()==='삭제').click()`)
  await wait('document.querySelector("dialog[open] .app-confirm-action")', 'confirm dialog')
  await evaluate('document.querySelector("dialog[open] .app-confirm-action").click()')
  await wait(`!${rowFor('Offline name')}`, 'page removed locally')
  await block(false)
  await navigate()
  await wait(rowFor('Newer page'), 'list loaded')
  await pause(1500)
  assert.equal(await evaluate(`Boolean(${rowFor('Offline name')})`), false, 'deleted page did not come back')
  for (let i = 0; i < 100 && (await serverPage(pageId)); i++) await pause(100)
  assert.equal(await serverPage(pageId), null, 'delete reached the server')

  // 4. A page from a newer schema opens read-only and is never saved over.
  await evaluate(`[...${rowFor('Newer page')}.querySelectorAll('button')].find(b=>b.textContent.trim()==='편집').click()`)
  await wait('document.querySelector("input[aria-label=\'페이지 이름\']")', 'rename form for newer page')
  await fill("input[aria-label='페이지 이름']", 'Old app rename')
  await evaluate(`document.querySelector("input[aria-label='페이지 이름']").form.requestSubmit()`)
  await pause(1500)
  const locked = await serverPage(lockedId)
  assert.equal(locked.name, 'Newer page', 'newer page name untouched')
  assert.equal(locked.schema_version, 2)
  assert.deepEqual(locked.blocks, lockedBlocks, 'newer page blocks untouched')
  await navigate(base + '/pages/' + lockedId)
  await wait('document.querySelector("[data-page-locked]")', 'read-only notice')

  // 5. The server refuses an older-schema write even if a client tries one.
  const user = createClient(api, status.ANON_KEY, { auth: { persistSession: false } })
  await user.auth.signInWithPassword({ email, password })
  const downgrade = await user.from('user_pages').update({ schema_version: 1, blocks: [] }).eq('id', lockedId)
  assert.ok(downgrade.error, 'server rejects lowering the schema version')
  assert.deepEqual((await serverPage(lockedId)).blocks, lockedBlocks)

  assert.deepEqual(errors, [])
  console.log('PASS: outage-queued, survives-reload, sent-on-reconnect, no-server-overwrite, delete-not-resurrected, newer-page-read-only, server-guard')
} finally {
  ws?.close()
  browser.kill(); server.kill()
  await admin.auth.admin.deleteUser(userId)
  await rm(profile, { recursive: true, force: true }).catch(() => undefined)
}
