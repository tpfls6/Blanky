import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

const started = new Date().toISOString()
const evidenceDir = resolve(process.env.BLANKY_AUDIT_DIR ?? '.tmp/test-evidence', 'workspace-builder')
await mkdir(evidenceDir, { recursive: true })
const logLines = [`started ${started}`]
function log(line) {
  logLines.push(`${new Date().toISOString()} ${line}`)
  console.log(line)
}

const base = process.env.WORKSPACE_TEST_URL ?? 'http://127.0.0.1:5199'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('Test URL must be on loopback')
const cache = join(homedir(), 'AppData', 'Local', 'ms-playwright')
const cached = (await readdir(cache).catch(() => [])).filter((name) => name.startsWith('chromium_headless_shell-')).sort().at(-1)
const chromium = process.env.WORKSPACE_TEST_CHROMIUM ?? (cached ? join(cache, cached, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe') : null)
if (!chromium) throw new Error('Set WORKSPACE_TEST_CHROMIUM to an installed Chromium executable')
const profile = await mkdtempSafe()
async function mkdtempSafe() {
  const { mkdtemp } = await import('node:fs/promises')
  return mkdtemp(join(tmpdir(), 'blanky-workspace-test-'))
}

const browser = spawn(chromium, ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1440,1000', 'about:blank'], { windowsHide: true, stdio: 'pipe' })
let browserOutput = ''
const browserEndpoint = await new Promise((resolvePromise, reject) => {
  browser.on('error', reject)
  browser.stderr.on('data', (data) => {
    browserOutput += data
    const match = browserOutput.match(/ws:\/\/127\.0\.0\.1:\d+/)
    if (match) resolvePromise(match[0].replace('ws:', 'http:'))
  })
  browser.on('exit', (code) => reject(new Error('Chromium exited: ' + code + ' ' + browserOutput)))
})
const server = spawn(process.execPath, ['--input-type=module', '-e', 'import { createServer } from "vite"; const server = await createServer({ server: { host: "127.0.0.1", port: ' + new URL(base).port + ', strictPort: true, watch: { ignored: ["**/.tmp/**"] } } }); await server.listen(); server.printUrls();'], { env: { ...process.env, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' }, windowsHide: true, stdio: 'pipe' })
let serverOutput = ''
server.stdout.on('data', (data) => { serverOutput += data })
server.stderr.on('data', (data) => { serverOutput += data })
for (let i = 0; i < 150; i++) {
  try { if ((await fetch(base)).ok) break } catch {}
  await new Promise((r) => setTimeout(r, 200))
  if (i === 149) throw new Error(serverOutput || 'vite did not start on ' + base)
}
let targets
for (let i = 0; i < 50; i++) {
  try { targets = await fetch(browserEndpoint + '/json/list').then((r) => r.json()); break } catch {}
  await new Promise((r) => setTimeout(r, 100))
  if (i === 49) throw new Error(browserOutput)
}
const target = targets.find((item) => item.type === 'page')
if (!target) throw new Error('No disposable browser test page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolvePromise, reject) => {
  ws.addEventListener('open', resolvePromise, { once: true })
  ws.addEventListener('error', reject, { once: true })
})
let nextId = 0
let loadResolve = null
const pending = new Map()
const errors = []
ws.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data)
  if (message.method === 'Page.loadEventFired' && loadResolve) { loadResolve(); loadResolve = null }
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
  const pair = pending.get(message.id)
  if (pair) { pending.delete(message.id); message.error ? pair.reject(message.error) : pair.resolve(message.result) }
})
function send(method, params = {}) {
  return new Promise((resolvePromise, reject) => {
    const id = ++nextId
    pending.set(id, { resolve: resolvePromise, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}
async function navigate(url) {
  const loaded = new Promise((resolvePromise) => { loadResolve = resolvePromise })
  const result = await send(url ? 'Page.navigate' : 'Page.reload', url ? { url } : {})
  if (result.errorText) throw new Error(result.errorText)
  await loaded
}
const pause = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
async function wait(expression, label) {
  for (let i = 0; i < 80; i++) {
    if (await evaluate('Boolean(' + expression + ')')) return
    await pause(100)
  }
  throw new Error('Timed out: ' + label)
}
async function shot(name) {
  const result = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(evidenceDir, name + '.png'), Buffer.from(result.data, 'base64'))
  log('screenshot ' + name + '.png')
}
const q = (value) => JSON.stringify(value)

// Builder pages as the app makes them today: there is no creation wizard any more. A page comes from a
// .blankytpl package (커스텀 템플릿 → 새 템플릿 → file import → 페이지 생성하기) or from the store.
// Import, preview and package conflicts are covered by template-package-browser-test; diary, reading and
// memo page types by custom-page-features-browser-test; delete/restore by custom-page-trash-browser-test.
// This test covers what is left: block pages with a collection, data isolation between two pages made from
// one package, renaming on desktop and in the phone ⋯ sheet, and that built-in pages stay untouched.
const owner = '11111111-1111-4111-8111-111111111111'
const library = 'blanky.library.' + owner
const packagePath = resolve('examples/workout-record.blankytpl')
const lib = (expression) => `(() => { const lib = JSON.parse(localStorage.getItem(${q(library)})); return ${expression} })()`

async function finish(ok, extra) {
  const payload = { started, ended: new Date().toISOString(), ok, log: logLines, errors, extra: extra ?? null, serverTail: serverOutput.slice(-1500) }
  await writeFile(join(evidenceDir, 'result.json'), JSON.stringify(payload, null, 2))
  await writeFile(join(evidenceDir, 'log.txt'), logLines.join('\n') + '\n')
}

async function clickText(text, scope = 'document') {
  const ok = await evaluate(`(() => {
    const node = [...${scope}.querySelectorAll("button,a")].find((el) => el.textContent.replace(/\\s+/g, " ").trim() === ${q(text)})
    node?.click()
    return Boolean(node)
  })()`)
  assert.equal(ok, true, 'missing click target ' + text)
}

async function setInput(selector, value) {
  await evaluate(`(() => { const el = document.querySelector(${q(selector)}); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${q(value)}); el.dispatchEvent(new Event("input", { bubbles: true })) })()`)
}

async function upload(file) {
  const doc = await send('DOM.getDocument')
  const found = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'main input[type=file]' })
  assert.ok(found.nodeId, 'import input')
  await send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [file] })
}

const installedCards = '[...document.querySelectorAll("main article")].filter(el => el.querySelector("h2")?.textContent === "운동 기록")'

async function openMaker() {
  await navigate(base + '/custom')
  await wait('document.querySelector("[data-tour=new-page]")', 'custom hub')
  await evaluate('document.querySelector("[data-tour=new-page]").click()')
  await wait('document.querySelector("main input[type=file]")', 'template maker')
}

// Installed packages are listed in the hub with a live preview and 페이지 생성하기.
async function createFromPackage() {
  await navigate(base + '/custom')
  await wait(installedCards + '.length === 1', 'installed package card')
  await evaluate(`[...${installedCards}[0].querySelectorAll("button")].find(b => b.textContent.trim() === "페이지 생성하기").click()`)
  await wait('location.pathname.startsWith("/pages/")', 'page created')
  await wait('document.body.innerText.includes("세트")', 'collection rendered')
  return evaluate('location.pathname.split("/")[2]')
}

try {
  await send('Page.enable')
  await send('Runtime.enable')
  await send('DOM.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + (() => {
      if (!location.hostname || localStorage.getItem('workspace-test-seeded')) return
      const owner = '11111111-1111-4111-8111-111111111111'
      localStorage.setItem('blanky.accounts.v1', JSON.stringify([{ id: owner, name: 'Test', nickname: 'Test', email: 'test@example.test', password: 'test-only', avatar: null }]))
      localStorage.setItem('blanky.session.v1', owner)
      localStorage.setItem('blanky.library.' + owner, JSON.stringify({
        categories: [], items: [], customPages: [], pageTemplates: [], recordTypes: [], records: [],
        settings: { locale: 'ko', onboardingDone: true, onboardingPages: ['memo', 'diary', 'reading', 'custom'], customTemplatesGuideSeen: true },
      }))
      localStorage.setItem('workspace-test-seeded', '1')
    }).toString() + ')()',
  })

  // 1. Install the example package once and make two pages from it.
  await openMaker()
  log('logged in as seeded local user')
  await upload(packagePath)
  await wait('document.querySelector(".theme-import-review")', 'import review')
  await clickText('템플릿 추가')
  await wait('document.querySelector("main").innerText.includes("내 템플릿에 저장했습니다")', 'installed')
  await shot('01-template-maker')
  const first = await createFromPackage()
  await wait('document.querySelector("main h1, main h2")', 'page heading')
  await shot('02-builder-page')
  const second = await createFromPackage()
  assert.notEqual(first, second)
  log('pages ' + first + ' ' + second)

  // 2. Each page has its own collection; a record added on one page does not appear on the other.
  const collections = await evaluate(lib(`[${q(first)}, ${q(second)}].map(id => lib.customPages.find(p => p.id === id).blocks.find(b => b.type === "collection").props.collectionId)`))
  assert.notEqual(collections[0], collections[1], 'pages share no collection')
  assert.ok(await evaluate(lib(`${q(collections)}.every(id => lib.recordTypes.some(t => t.id === id))`)), 'both collections exist')
  await navigate(base + '/pages/' + first)
  await wait('document.body.innerText.includes("세트")', 'first page')
  await clickText('추가')
  await wait('document.querySelector("main form.mt-4 input")', 'record form')
  await setInput('main form.mt-4 input', '런지 테스트')
  await evaluate('document.querySelector("main form.mt-4").requestSubmit()')
  await wait(lib(`lib.records.some(r => r.typeId === ${q(collections[0])} && r.title === "런지 테스트")`), 'record saved in first page')
  assert.equal(await evaluate(lib(`lib.records.filter(r => r.typeId === ${q(collections[1])}).length`)), 0, 'second page stays empty')
  await navigate(base + '/pages/' + second)
  await wait('document.body.innerText.includes("세트")', 'second page')
  assert.equal(await evaluate('document.querySelector("main").innerText.includes("런지 테스트")'), false, 'record not shown on second page')

  // 3. Rename on desktop: the card's 편집 form, the sidebar and a reload agree.
  await navigate(base + '/custom')
  const firstCard = `[...document.querySelectorAll("main article")].find(a => a.querySelector('a[href="/pages/${first}"]'))`
  await wait(firstCard, 'page card')
  await evaluate(`[...${firstCard}.querySelectorAll("button")].find(b => b.textContent.trim() === "편집").click()`)
  await wait('document.querySelector(\'input[aria-label="페이지 이름"]\')', 'rename form')
  await setInput('input[aria-label="페이지 이름"]', '하체 루틴')
  await evaluate('document.querySelector(\'input[aria-label="페이지 이름"]\').form.requestSubmit()')
  await wait('document.getElementById("app-sidebar").innerText.includes("하체 루틴")', 'sidebar renamed')
  await navigate()
  await wait(lib(`lib.customPages.find(p => p.id === ${q(first)}).name === "하체 루틴"`), 'rename kept after reload')
  await wait(lib(`lib.records.some(r => r.title === "런지 테스트")`), 'record kept after reload')
  await shot('03-renamed')

  // 4. Built-in pages are untouched by custom pages.
  for (const [route, selector] of [['/memo', '.memo-layout, .memo-phone'], ['/diary', '.diary-page'], ['/reading', '.reading-page'], ['/schedule', '[data-theme-slot=calendar], [data-schedule-mobile]']]) {
    await navigate(base + route)
    await wait(`document.querySelector(${q(selector)})`, 'builtin ' + route)
  }
  assert.equal(await evaluate(lib('lib.diaries?.length ?? 0')), 0, 'custom records did not leak into the built-in diary')
  log('builtin memo diary reading schedule ok')

  // 5. Phone: rows open the ⋯ sheet with 정보 수정, and the hub has no horizontal overflow.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await navigate(base + '/custom')
  await wait('document.querySelector(\'[aria-label="하체 루틴 동작 더보기"]\')', 'phone row menu')
  await evaluate('document.querySelector(\'[aria-label="하체 루틴 동작 더보기"]\').click()')
  await wait('[...document.querySelectorAll("button")].some(b => b.textContent.includes("정보 수정"))', 'phone sheet')
  await clickText('정보 수정')
  await wait('document.querySelector(\'input[aria-label="페이지 이름"]\')', 'phone rename form')
  await setInput('input[aria-label="페이지 이름"]', '하체 루틴 2')
  await evaluate('document.querySelector(\'input[aria-label="페이지 이름"]\').form.requestSubmit()')
  await wait(lib(`lib.customPages.find(p => p.id === ${q(first)}).name === "하체 루틴 2"`), 'phone rename saved')
  const overflow = await evaluate('Math.max(document.scrollingElement.scrollWidth - document.documentElement.clientWidth, (document.querySelector("main")?.scrollWidth ?? 0) - (document.querySelector("main")?.clientWidth ?? 0))')
  assert.ok(overflow <= 1, 'phone overflow ' + overflow)
  await shot('04-phone-hub')

  assert.equal(errors.length, 0, errors.join('\n'))
  await finish(true, { first, second, collections })
  log('PASS builder pages from package, collection isolation, desktop and phone rename, builtins untouched')
} catch (error) {
  log('FAIL ' + (error instanceof Error ? error.message : String(error)))
  await finish(false, { error: error instanceof Error ? error.stack : String(error) }).catch(() => undefined)
  throw error
} finally {
  ws.close()
  server.kill()
  const stopped = new Promise((resolvePromise) => browser.once('exit', resolvePromise))
  browser.kill()
  await stopped
  if (resolve(profile).startsWith(resolve(tmpdir()) + '\\') && profile.includes('blanky-workspace-test-')) await rm(profile, { recursive: true, force: true }).catch(() => undefined)
}
