// Shared harness for browser tests against the LOCAL Supabase stack (`supabase start`), never the project
// server. Starts Vite with local keys and opens any number of "devices" (separate Chromium profiles).
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'

export const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
export const q = value => JSON.stringify(value)

export async function startLocal(port, root = process.cwd()) {
  const status = JSON.parse(execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'supabase.cmd status -o json'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
  const api = status.API_URL
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(api)) throw new Error('Local Supabase is not running (supabase start)')
  const admin = createClient(api, status.SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  const base = `http://127.0.0.1:${port}`
  const cache = join(homedir(), 'AppData', 'Local', 'ms-playwright')
  const cached = (await readdir(cache).catch(() => [])).filter(name => name.startsWith('chromium_headless_shell-')).sort().at(-1)
  const chromium = process.env.WORKSPACE_TEST_CHROMIUM ?? (cached ? join(cache, cached, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe') : null)
  if (!chromium) throw new Error('Set WORKSPACE_TEST_CHROMIUM to a Chromium executable')
  const servers = []
  /** Serves the app from `dir` (another worktree, e.g. the deployed version) against the same local stack. */
  async function serve(servePort, dir) {
    const url = `http://127.0.0.1:${servePort}`
    const server = spawn(process.execPath, ['--input-type=module', '-e', `import { createServer } from "vite"; const s = await createServer({ cacheDir: ".tmp/vite-cache-${servePort}", server: { host: "127.0.0.1", port: ${servePort}, strictPort: true } }); await s.listen();`], {
      cwd: dir, env: { ...process.env, VITE_SUPABASE_URL: api, VITE_SUPABASE_ANON_KEY: status.ANON_KEY }, windowsHide: true, stdio: 'pipe',
    })
    servers.push(server)
    let serverOutput = ''
    server.stdout.on('data', data => { serverOutput += data }); server.stderr.on('data', data => { serverOutput += data })
    for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break } catch { /* starting */ } await pause(100); if (i === 299) throw new Error(serverOutput) }
    return url
  }
  await serve(port, root)
  const devices = []
  const users = []

  async function createUser() {
    const email = `local-test-${crypto.randomUUID()}@example.test`
    const password = crypto.randomUUID() + 'Aa!9'
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
    if (error) throw error
    users.push(data.user.id)
    return { id: data.user.id, email, password }
  }

  async function device(appBase = base) {
    const profile = await mkdtemp(join(tmpdir(), 'blanky-local-test-'))
    const browser = spawn(chromium, ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1440,1000', 'about:blank'], { windowsHide: true, stdio: 'pipe' })
    let output = ''
    const endpoint = await new Promise((resolve, reject) => {
      browser.on('error', reject)
      browser.stderr.on('data', data => { output += data; const match = output.match(/ws:\/\/127\.0\.0\.1:\d+/); if (match) resolve(match[0].replace('ws:', 'http:')) })
    })
    const target = (await fetch(endpoint + '/json/list').then(r => r.json())).find(t => t.type === 'page')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
    const pending = new Map()
    let nextId = 0
    let loadResolve = null
    const errors = []
    ws.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data)
      if (message.method === 'Page.loadEventFired' && loadResolve) { loadResolve(); loadResolve = null }
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
      const pair = pending.get(message.id)
      if (pair) { pending.delete(message.id); message.error ? pair.reject(message.error) : pair.resolve(message.result) }
    })
    const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result.result.value
    }
    const navigate = async url => {
      const loaded = new Promise(resolve => { loadResolve = resolve })
      await send(url ? 'Page.navigate' : 'Page.reload', url ? { url: url.startsWith('http') ? url : appBase + url } : {})
      await loaded
    }
    const wait = async (expression, label, tries = 300) => {
      for (let i = 0; i < tries; i++) { if (await evaluate('Boolean(' + expression + ')')) return; await pause(100) }
      throw new Error('Timed out: ' + label)
    }
    const fill = (selector, value) => evaluate(`(()=>{const el=document.querySelector(${q(selector)});const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${q(value)});el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`)
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
    const handle = {
      send, evaluate, navigate, wait, fill, errors,
      /** Simulates the server being unreachable while the app itself still loads. */
      block: on => send('Network.setBlockedURLs', { urls: on ? [api + '/*'] : [] }),
      /** Seeds this device's local library before the app first loads for `userId`. */
      seed: (userId, library) => send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const k='blanky.library.${userId}';if(!localStorage.getItem(k))localStorage.setItem(k,${q(JSON.stringify(library))})})()` }),
      async signIn(user) {
        await navigate('/login')
        await wait('document.querySelector("input[type=email]")', 'login form')
        await fill('input[type=email]', user.email); await fill('input[type=password]', user.password)
        await evaluate('document.querySelector("button[type=submit]").click()')
        await wait('location.pathname !== "/login"', 'signed in')
      },
      close: async () => { ws.close(); browser.kill(); await rm(profile, { recursive: true, force: true }).catch(() => undefined) },
    }
    devices.push(handle)
    return handle
  }

  return {
    api, admin, anonKey: status.ANON_KEY, base, createUser, device, serve,
    async stop() {
      for (const item of devices) await item.close()
      for (const server of servers) server.kill()
      for (const id of users) await admin.auth.admin.deleteUser(id)
    },
  }
}

/** Library seed with onboarding finished, so tests land on real screens. */
export function settledLibrary(extra = {}) {
  return { settings: { locale: 'ko', onboardingDone: true, onboardingPages: ['memo', 'diary', 'reading', 'custom'], customTemplatesGuideSeen: true }, ...extra }
}
