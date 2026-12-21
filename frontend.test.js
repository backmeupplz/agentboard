import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import markdownit from 'markdown-it'
import * as feedback from './public/feedback.js'

// Small DOM double: exercise the actual app functions without a browser dependency.
class Element {
  constructor() { this.children = []; this.dataset = {}; this.className = ''; this.events = {}; this.style = { setProperty() {} } }
  addEventListener(type, fn) { (this.events[type] ||= []).push(fn) }
  async dispatch(type, event = {}) { for (const fn of this.events[type] || []) await fn(event) }
  setAttribute(k, v) { if (k === 'data-id') this.dataset.id = String(v); else this[k] = v }
  append(...kids) { for (const k of kids) { this.children.push(k); if (k instanceof Element) k.parent = this } }
  replaceChildren(...kids) { this.children.forEach(k => { if (k instanceof Element) k.parent = null }); this.children = []; this.append(...kids) }
  insertBefore(el, before) { const i = this.children.indexOf(before); assert.notEqual(i, -1); this.children.splice(i, 0, el); el.parent = this }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null } }
  get textContent() { return this.children.map(k => k instanceof Element ? k.textContent : String(k)).join('') }
  set textContent(v) { this.replaceChildren(String(v)) }
  get classList() { return {
    contains: c => this.className.split(' ').includes(c),
    add: c => { if (!this.classList.contains(c)) this.className += ' ' + c },
    remove: c => { this.className = this.className.split(' ').filter(x => x !== c).join(' ') },
  } }
}
const source = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8')
function app({ storageFails = false } = {}) {
  const nodes = new Map(), window = new Element(), document = new Element(), streams = [], writes = [], requests = []
  document.querySelector = s => { if (!nodes.has(s)) nodes.set(s, new Element()); return nodes.get(s) }
  document.createElement = document.createElementNS = () => new Element()
  const location = { pathname: '/', search: '?project=Demo&assignee=other', hash: '', reloads: 0, reload() { this.reloads++ }, replace(url) { this.replaced = url } }
  let response = { status: 200, data: { id: 7, name: 'viewer' } }
  const context = vm.createContext({ document, window, location, markdownit, ...feedback, URLSearchParams, Blob,
    crypto: {}, localStorage: { getItem: () => null, setItem: (k, v) => { if (storageFails) throw new Error('Storage unavailable'); writes.push([k, v]) } },
    setInterval() {}, setTimeout() {}, clearTimeout() {},
    IntersectionObserver: class { observe() {} unobserve() {} },
    EventSource: class { constructor() { streams.push(this) } },
    fetch: async (url, options) => { requests.push([url, options]); const r = url === '/api/boards' ? { status: 200, data: [{ name: 'main' }] } : response; return { ok: r.status === 200, status: r.status, headers: { get: () => 'application/json' }, json: async () => r.data } },
  })
  // Only replace browser-only imports and automatic startup; all app logic is unchanged.
  vm.runInContext(source.replace(/^import [^\n]*\n/gm, '').replace(/\nstart\(\)\s*$/, '\n') + '\nglobalThis.app = { S, card, upsert, matches, refreshIdentity, connect, showAuth, shortLink, linkIcon }', context)
  const api = context.app
  api.S.me = { id: 7, name: 'viewer' }; api.S.board = { projects: [], users: [] }
  api.S.f = { q: '', project: '', assignee: '' }
  return { ...api, document, window, location, streams, writes, requests, nodes, respond: (status, data) => { response = { status, data } } }
}
const ticket = { id: 42, title: 'Example', column: 'to-do', project: null, assignee: 'viewer', assignee_id: 7, position: 0, updated_at: '2026-10-03T00:00:00Z' }
const highlighted = el => el.classList.contains('assigned-to-me')

test('cards use stable numeric viewer identity, never names or selected filters', () => {
  const a = app()
  for (const assignee of ['', 'viewer', 'other', 'none']) {
    a.S.f = { q: 'unrelated', project: 'another', assignee }
    const mine = a.card({ ...ticket, assignee: 'renamed-viewer' })
    assert.equal(highlighted(mine), true)
    assert.match(mine.textContent, /Assigned to you/)
    for (const id of [8, null, undefined, '7']) {
      const other = a.card({ ...ticket, assignee_id: id })
      assert.equal(highlighted(other), false)
      assert.doesNotMatch(other.textContent, /Assigned to you/)
    }
  }
  a.S.me = null
  assert.equal(highlighted(a.card({ ...ticket, assignee: null, assignee_id: null })), false)
})

test('Forgejo and GitHub links shorten to owner/repo #n with forge icons', () => {
  const { shortLink, linkIcon } = app()
  for (const [u, short, icon] of [
    ['https://git.borodutch.com/backmeupplz/agentboard/pulls/13', 'backmeupplz/agentboard #13', 'git-pull-request'],
    ['https://git.borodutch.com/backmeupplz/agentboard/issues/4#issuecomment-9', 'backmeupplz/agentboard #4', 'link'],
    ['https://git.borodutch.com/Borodutch/veydrift', 'Borodutch/veydrift', 'folder-git-2'],
    ['https://git.borodutch.com/Borodutch/veydrift.git', 'Borodutch/veydrift', 'folder-git-2'],
    ['https://github.com/BigWhaleLabs/eggs-frontend/pull/16', 'BigWhaleLabs/eggs-frontend #16', 'git-pull-request'],
    ['https://github.com/o/r/', 'o/r', 'folder-git-2'],
    ['https://example.com/x', 'example.com/x', 'link'],
  ]) {
    assert.equal(shortLink(u), short, u)
    assert.equal(linkIcon(u), icon, u)
  }
})

test('upsert replaces assignment styling and honors filters independently', () => {
  const a = app(), cards = new Element(), more = new Element()
  cards.append(more)
  const col = { cards, more, done: true, offset: 0 }
  a.S.cols.set('to-do', col)
  for (const id of [7, 8, null, 7]) {
    const previous = a.S.cards.get(42)?.el
    a.upsert({ ...ticket, assignee_id: id, assignee: id === 7 ? 'viewer' : id === 8 ? 'other' : null }, true)
    const el = a.S.cards.get(42).el
    assert.equal(highlighted(el), id === 7)
    assert.equal(el.textContent.includes('Assigned to you'), id === 7)
    assert.equal(col.offset, 1); assert.equal(cards.children.length, 2)
    if (previous) assert.equal(previous.parent, null)
  }
  a.S.f.assignee = 'other'
  a.upsert(ticket)
  assert.equal(a.S.cards.has(42), false); assert.equal(col.offset, 0)
  a.upsert({ ...ticket, assignee: 'other', assignee_id: 8 })
  assert.equal(highlighted(a.S.cards.get(42).el), false)
  a.S.f.assignee = 'none'
  a.upsert({ ...ticket, assignee: null, assignee_id: null })
  assert.equal(highlighted(a.S.cards.get(42).el), false)
})

test('session checks reload on identity change or expiry, not a rename or network error', async () => {
  const a = app()
  a.respond(200, { id: 7, name: 'renamed' }); await a.refreshIdentity()
  assert.equal(a.location.reloads, 0)
  a.respond(200, { id: 8, name: 'viewer' }); await a.window.dispatch('focus')
  assert.equal(a.location.reloads, 1)
  assert.equal(a.location.search, '?project=Demo&assignee=other')
  a.respond(401, { error: 'sign in' }); await a.refreshIdentity()
  assert.equal(a.location.reloads, 2)
  a.S.me = null; await a.refreshIdentity()
  assert.equal(a.location.reloads, 2)
  a.respond(200, { id: 7 }); await a.refreshIdentity()
  assert.equal(a.location.reloads, 3)
  a.respond(503, { error: 'offline' }); await assert.rejects(a.refreshIdentity(), /offline/)
  assert.equal(a.location.reloads, 3)
  await a.window.dispatch('storage', { key: 'activity' })
  assert.equal(a.location.reloads, 3)
  await a.window.dispatch('storage', { key: 'auth-change' })
  assert.equal(a.location.reloads, 4)
})

test('visibility and stream reconnection recheck identity; sign-in/out notify tabs', async () => {
  const a = app()
  a.document.hidden = true; await a.document.dispatch('visibilitychange')
  assert.equal(a.requests.length, 0)
  a.document.hidden = false; await a.document.dispatch('visibilitychange')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.requests[0][0], '/api/me')
  a.connect(); const stream = a.streams[0]
  stream.onopen(); assert.equal(a.requests.length, 1)
  stream.onerror(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.requests.at(-1)[0], '/api/me')
  a.respond(200, { id: 7, projects: [], users: [], columns: [] })
  stream.onopen(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.requests.filter(([url]) => url === '/api/me').length, 3)
  const form = a.document.querySelector('#auth')
  form.elements = { name: { value: 'viewer' }, email: { value: 'v@example.test' }, password: { value: 'password' } }
  form.querySelector = () => new Element()
  a.showAuth(false); await form.onsubmit({ preventDefault() {} })
  assert.equal(a.requests.at(-1)[0], '/api/login')
  assert.equal(a.writes.at(-1)[0], 'auth-change')
  assert.equal(typeof a.writes.at(-1)[1], 'string')
  assert.equal(a.location.replaced, '/')
  await a.nodes.get('#btn-logout').onclick()
  assert.equal(a.requests.at(-1)[0], '/api/logout')
  assert.equal(a.writes.length, 2); assert.equal(a.location.reloads, 1)
  assert.notEqual(a.writes[0][1], a.writes[1][1])
})

test('successful login and logout still navigate when storage fails without randomUUID', async () => {
  const a = app({ storageFails: true }), form = a.document.querySelector('#auth')
  form.elements = { name: { value: 'viewer' }, email: { value: 'v@example.test' }, password: { value: 'password' } }
  form.querySelector = () => new Element()
  a.showAuth(false); await form.onsubmit({ preventDefault() {} })
  assert.equal(a.requests.at(-1)[0], '/api/login')
  assert.equal(a.location.replaced, '/')
  assert.equal(a.document.querySelector('#auth-error').textContent, '')
  await a.nodes.get('#btn-logout').onclick()
  assert.equal(a.requests.at(-1)[0], '/api/logout')
  assert.equal(a.location.reloads, 1)
  assert.equal(a.document.querySelector('#toasts').textContent, '')
  assert.equal(a.writes.length, 0)
})

test('cards only show on their own board, even where column slugs repeat', () => {
  const a = app(), cards = new Element(), more = new Element()
  cards.append(more)
  a.S.cols.set('to-do', { cards, more, done: true, offset: 0 })
  a.upsert({ ...ticket, board: 'ops' })
  assert.equal(a.S.cards.has(42), false)
  a.upsert(ticket)
  assert.equal(a.S.cards.has(42), true)
  a.S.f.board = 'ops'
  assert.equal(a.matches(ticket), false)
  assert.equal(a.matches({ ...ticket, board: 'ops' }), true)
})

test('filters and flairs cover every project on a ticket, and older single-project payloads', () => {
  const a = app()
  a.S.board = { projects: [{ name: 'Radiant', color: '#112233' }, { name: 'Todorant', color: '#445566' }], users: [] }
  const both = { ...ticket, project: 'Radiant', projects: ['Radiant', 'Todorant'] }
  for (const [project, want] of [['', true], ['todorant', true], ['RADIANT', true], ['other', false], ['none', false]]) {
    a.S.f = { q: '', project, assignee: '' }
    assert.equal(a.matches(both), want, project)
  }
  a.S.f = { q: '', project: 'radiant', assignee: '' }
  assert.equal(a.matches({ ...ticket, project: 'Radiant' }), true) // no `projects` field
  a.S.f = { q: '', project: 'none', assignee: '' }
  assert.equal(a.matches({ ...ticket, projects: [] }), true)
  assert.match(a.card(both).textContent, /RadiantTodorant/)
})

test('feedback email: subject, then two empty lines, --, and only the app, system and language', () => {
  const f = feedback.feedbackMail({ platform: 'Web', version: '0.1.15', os: 'Chrome 131 on macOS', language: 'en-US' })
  assert.equal(f.subject, 'Agentboard feedback (Web 0.1.15)')
  assert.equal(f.body, '\n\n--\nApp: Agentboard Web 0.1.15\nSystem: Chrome 131 on macOS\nLanguage: en-US\n')
  assert.equal(f.url, 'mailto:support@borodutch.com?subject=Agentboard%20feedback%20%28Web%200.1.15%29'
    + '&body=%0D%0A%0D%0A--%0D%0AApp%3A%20Agentboard%20Web%200.1.15%0D%0ASystem%3A%20Chrome%20131%20on%20macOS%0D%0ALanguage%3A%20en-US%0D%0A')
  assert.equal(f.text, 'To: support@borodutch.com\nSubject: Agentboard feedback (Web 0.1.15)\n\nApp: Agentboard Web 0.1.15\nSystem: Chrome 131 on macOS\nLanguage: en-US\n')
  const cli = feedback.feedbackMail({ platform: 'CLI', version: '0.1.15', build: '7', os: 'macOS 26.1', device: 'arm64', language: 'de-DE' })
  assert.equal(cli.body, '\n\n--\nApp: Agentboard CLI 0.1.15 (7)\nSystem: macOS 26.1\nDevice: arm64\nLanguage: de-DE\n')
  // No version yet (the health check hasn't answered): the subject still reads cleanly.
  assert.equal(feedback.feedbackMail({ platform: 'Web' }).subject, 'Agentboard feedback (Web)')
  for (const [ua, name] of [
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome 131 on macOS'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'Safari 18 on iOS'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox 133 on Linux'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge 131 on Windows'],
  ]) assert.equal(feedback.browserName(ua), name)
})
