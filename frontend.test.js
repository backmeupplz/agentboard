import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import markdownit from 'markdown-it'

// Small DOM double: exercise the actual app functions without a browser dependency.
class Element {
  constructor() { this.children = []; this.dataset = {}; this.className = ''; this.events = {}; this.style = { setProperty() {} } }
  addEventListener(type, fn) { (this.events[type] ||= []).push(fn) }
  async dispatch(type, event = {}) { for (const fn of this.events[type] || []) await fn(event) }
  setAttribute(k, v) { if (k === 'data-id') this.dataset.id = String(v); else this[k] = v }
  append(...kids) { for (const k of kids) { this.children.push(k); if (k instanceof Element) k.parent = this } }
  replaceChildren(...kids) { this.children.forEach(k => { if (k instanceof Element) k.parent = null }); this.children = []; this.append(...kids) }
  insertBefore(el, before) { const i = this.children.indexOf(before); assert.notEqual(i, -1); this.children.splice(i, 0, el); el.parent = this }
  replaceWith(el) { const i = this.parent.children.indexOf(this); this.parent.children[i] = el; el.parent = this.parent; this.parent = null }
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
const i18nSource = fs.readFileSync(new URL('./public/i18n.js', import.meta.url), 'utf8')
function app({ storageFails = false, languages = ['en-US'], stored = {} } = {}) {
  const nodes = new Map(), window = new Element(), document = new Element(), streams = [], writes = [], requests = []
  document.querySelector = s => { if (!nodes.has(s)) nodes.set(s, new Element()); return nodes.get(s) }
  document.createElement = document.createElementNS = () => new Element()
  document.documentElement = new Element(); document.querySelectorAll = () => []
  const saved = new Map(Object.entries(stored))
  const location = { pathname: '/', search: '?project=Demo&assignee=other', hash: '', reloads: 0, reload() { this.reloads++ }, replace(url) { this.replaced = url } }
  let response = { status: 200, data: { id: 7, name: 'viewer' } }
  const context = vm.createContext({ document, window, location, markdownit, URLSearchParams, Blob,
    crypto: {}, navigator: { languages, language: languages[0] },
    localStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => { if (storageFails) throw new Error('Storage unavailable'); writes.push([k, v]); saved.set(k, v) } },
    setInterval() {}, setTimeout() {}, clearTimeout() {},
    IntersectionObserver: class { observe() {} unobserve() {} },
    EventSource: class { constructor() { streams.push(this) } },
    fetch: async (url, options) => { requests.push([url, options]); const r = response; return { ok: r.status === 200, status: r.status, headers: { get: () => 'application/json' }, json: async () => r.data } },
  })
  // Only replace browser-only import and automatic startup; all app logic is unchanged.
  vm.runInContext(i18nSource, context) // a classic script in the page, loaded before the app module
  vm.runInContext(source.replace(/^import markdownit[^\n]*\n/, '').replace(/\nstart\(\)\s*$/, '\n') + '\nglobalThis.app = { S, card, upsert, matches, refreshIdentity, connect, showAuth, shortLink, linkIcon, switchLang, describe, time, feedItem, i18n, loadBoard, api, renderSettings, titleTag, withTag, ROLE_MODELS, AGENT_TAGS }', context)
  const api = context.app
  api.S.me = { id: 7, name: 'viewer' }; api.S.board = { projects: [], users: [] }
  api.S.f = { q: '', project: '', assignee: '' }
  return { ...api, document, window, location, streams, writes, requests, nodes, saved, respond: (status, data) => { response = { status, data } } }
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

test('language follows the saved choice, then the browser, and the picker relabels what is on screen', () => {
  assert.equal(app().i18n.lang, 'en')
  assert.equal(app({ languages: ['de-DE', 'ru-RU', 'en'] }).i18n.lang, 'ru')
  assert.equal(app({ languages: ['ru'], stored: { lang: 'en' } }).i18n.lang, 'en')
  assert.equal(app({ languages: ['ru'], stored: { lang: 'xx' } }).i18n.lang, 'ru')

  const a = app()
  const lane = new Element(); lane.append(a.card(ticket))
  assert.match(lane.textContent, /Assigned to you/)
  assert.equal(a.describe({ type: 'edited', body: 'title, description, custom' }), 'edited title, description, custom')
  a.switchLang()
  assert.equal(a.i18n.lang, 'ru')
  assert.equal(a.document.documentElement.lang, 'ru')
  assert.deepEqual(a.writes.at(-1), ['lang', 'ru'])
  assert.equal(a.nodes.get('#btn-lang').textContent, 'RU')
  assert.match(lane.textContent, /Назначен вам/)
  assert.equal(highlighted(a.S.cards.get(42).el), true)
  assert.equal(a.describe({ type: 'edited', body: 'title, description, custom' }), 'изменил(а): заголовок, описание, custom')
  assert.equal(a.describe({ type: 'assigned', body: '' }), 'снял(а) исполнителя')
  assert.equal(a.time(new Date(Date.now() - 5 * 60e3).toISOString()).textContent, '5 мин')
  assert.equal(a.nodes.get('#btn-logout').title, 'Выйти (viewer)')
  assert.equal(a.nodes.get('#live').title, 'Подключение…')
  a.switchLang()
  assert.equal(a.i18n.lang, 'en')
  assert.match(lane.textContent, /Assigned to you/)
})

test('another tab switching language relabels this one; a failing storage still switches in memory', async () => {
  const a = app()
  a.saved.set('lang', 'ru'); await a.window.dispatch('storage', { key: 'lang' })
  assert.equal(a.i18n.lang, 'ru')
  assert.equal(a.nodes.get('#btn-lang').textContent, 'RU')
  assert.equal(a.location.reloads, 0)
  assert.equal(a.writes.length, 0)
  const b = app({ storageFails: true })
  b.switchLang()
  assert.equal(b.i18n.lang, 'ru')
  assert.equal(b.document.documentElement.lang, 'ru')
  assert.equal(b.document.querySelector('#toasts').textContent, '')
})

test('the sign-in form and the activity feed follow the language; an open settings dialog is left alone', async () => {
  const a = app({ languages: ['ru-RU'] }), form = a.document.querySelector('#auth'), submit = new Element()
  form.elements = { name: {}, email: {}, password: {} }
  form.querySelector = () => submit
  a.S.me = null; a.S.board = null
  a.showAuth(true)
  assert.equal(submit.textContent, 'Создать аккаунт владельца')
  assert.match(a.document.querySelector('#auth-hint').textContent, /^Первый запуск/)
  assert.equal(a.nodes.get('#btn-lang-auth').textContent, 'RU')
  a.nodes.get('#btn-lang-auth').onclick()
  assert.equal(submit.textContent, 'Create owner account')
  assert.match(a.document.querySelector('#auth-hint').textContent, /^First run/)

  const b = app(), feed = b.document.querySelector('#feed'), settings = b.document.querySelector('#settings')
  Object.defineProperty(feed, 'lastChild', { get() { return this.children.at(-1) } })
  feed.prepend = el => { feed.children.unshift(el); el.parent = feed }
  feed.loaded = true; feed.events = []; feed.scrollTop = 40
  b.feedItem({ id: 1, type: 'created', user: 'viewer', ticket_id: 1, ticket_title: 'First', created_at: '2026-10-03T00:00:00Z' }, true)
  b.feedItem({ id: 2, type: 'moved', user: 'viewer', body: 'To Do → Done', ticket_id: 1, ticket_title: 'First', created_at: '2026-10-03T00:00:00Z' })
  assert.match(feed.children[0].textContent, /viewer moved to Done #1/)
  settings.open = true; settings.append('API key, shown once')
  const requests = b.requests.length
  b.switchLang()
  assert.deepEqual(feed.children.map(li => li.textContent.includes('переместил(а) в Готово')), [true, false])
  assert.match(feed.children[1].textContent, /viewer создал\(а\) #1/)
  assert.equal(feed.scrollTop, 40)
  assert.equal(settings.textContent, 'API key, shown once')
  assert.equal(b.requests.length, requests)
})

test('default columns show in Russian by slug, custom ones keep their names; server errors are translated', async () => {
  const a = app({ languages: ['ru-RU'] }), board = a.document.querySelector('#board')
  const columns = [{ slug: 'to-do', name: 'To Do', count: 1 }, { slug: 'backlog', name: 'Backlog', count: 0 }, { slug: 'done', name: 'Done', count: 2 }]
  a.respond(200, { columns, projects: [], users: [] })
  await a.loadBoard()
  const heads = () => board.children.map(col => col.children[0].children[0].textContent)
  assert.deepEqual(heads(), ['К выполнению', 'Backlog', 'Готово'])
  assert.deepEqual(a.S.board.columns.map(c => [c.slug, c.name]), [['to-do', 'To Do'], ['backlog', 'Backlog'], ['done', 'Done']]) // data untouched
  assert.equal(a.describe({ type: 'moved', body: 'In Progress → External block' })[1].textContent, 'Внешняя блокировка')
  assert.equal(a.describe({ type: 'moved', body: 'To Do → Backlog' })[1].textContent, 'Backlog')
  a.switchLang()
  assert.deepEqual(heads(), ['To Do', 'Backlog', 'Done'])
  assert.equal(a.describe({ type: 'moved', body: 'To Do → Done' })[1].textContent, 'Done')
  a.switchLang()
  assert.deepEqual(heads(), ['К выполнению', 'Backlog', 'Готово'])

  a.respond(409, { error: 'ticket #42 is in "in-review", not "to-do"' })
  await assert.rejects(a.api('PATCH', '/tickets/42', {}), { status: 409, message: 'Тикет #42 уже в колонке «На ревью», а не «К выполнению»' })
  a.respond(500, { error: 'disk on fire' })
  await assert.rejects(a.api('GET', '/x'), { message: 'disk on fire' })
  const en = app()
  en.respond(401, { error: 'wrong email or password' })
  await assert.rejects(en.api('POST', '/login', {}), { message: 'wrong email or password' })
})

test('settings edit the real column name; a translated default name is shown beside it, never sent', async () => {
  const a = app({ languages: ['ru'] }), sdlg = a.document.querySelector('#settings')
  const columns = [{ slug: 'to-do', name: 'To Do', count: 1 }, { slug: 'backlog', name: 'Backlog', count: 0 }]
  a.respond(200, Object.assign([], { columns, projects: [] })) // serves both GET /board and GET /users
  a.S.tab = 'columns'
  await a.renderSettings()
  const find = (el, pred, out = []) => { if (el instanceof Element) { if (pred(el)) out.push(el); el.children.forEach(k => find(k, pred, out)) } return out }
  const items = find(sdlg, el => el.className === 'item')
  assert.equal(items.length, 2)
  assert.deepEqual(items.map(i => i.children[0].value), ['To Do', 'Backlog'])
  assert.deepEqual(items.map(i => find(i, el => el.className === 'faint').map(e => e.textContent)), [['К выполнению'], []])
  const requests = a.requests.length
  await items[0].children[0].dispatch('change', { target: { value: 'To Do' } })
  assert.deepEqual(JSON.parse(a.requests[requests][1].body), { name: 'To Do' })
})

test('history shows old and new values; events without them look as before', () => {
  const a = app({ languages: ['ru'] }), text = (ev, full) => { const el = new Element(), d = a.describe(ev, full); el.append(...[d].flat()); return el.textContent }
  const edited = (...changes) => ({ type: 'edited', body: changes.map(c => c.field).join(', '), changes })
  assert.equal(text({ type: 'edited', body: 'project, title', changes: null }), 'изменил(а): проект, заголовок')
  assert.equal(text({ type: 'edited', body: 'project' }), 'изменил(а): проект')
  assert.equal(text({ type: 'created', body: '', changes: null }), 'создал(а)')
  assert.equal(text({ type: 'created', body: '', changes: [{ field: 'project', from: [], to: ['A', 'B'] }] }), 'создал(а), проект: A, B')
  assert.equal(text(edited({ field: 'project', from: ['testidea'], to: [] })), 'изменил(а) проект: testidea → Без проекта')
  assert.equal(text(edited({ field: 'title', from: 'Old', to: 'New' }, { field: 'description' })), 'изменил(а) заголовок: Old → New; описание')
  const links = edited({ field: 'links', from: ['https://a.io/1', 'https://a.io/2'], to: ['https://a.io/2', 'https://a.io/3'] })
  assert.equal(text(links, true), 'изменил(а) ссылки: добавлено https://a.io/3, убрано https://a.io/1')
  assert.equal(text(links), 'изменил(а) ссылки: добавлено a.io/3, убрано a.io/1')
  assert.equal(text(edited({ field: 'links', from: ['https://a.io/1', 'https://a.io/2'], to: ['https://a.io/2', 'https://a.io/1'] })), 'изменил(а) ссылки')
  const long = edited({ field: 'title', from: 'x'.repeat(500), to: 'y' })
  assert.ok(text(long).length < 100); assert.ok(text(long, true).includes('x'.repeat(500))) // the feed is short, the ticket complete
})

test('role, model and effort pickers read and write only their own tag in the title', () => {
  const { titleTag, withTag } = app()
  const t = '[Деньги] [2.0] Fix stops [FABLE] [opus] [xhigh]'
  assert.deepEqual(['role', 'model', 'effort'].map(k => titleTag(t, k)), ['money', 'fable', 'xhigh']) // the first one counts
  assert.deepEqual(['role', 'model', 'effort'].map(k => titleTag('Plain [ high ] x', k)), ['', '', 'high'])
  assert.equal(withTag(t, 'model', 'haiku'), '[haiku] [Деньги] [2.0] Fix stops [xhigh]') // every model tag goes, one comes back
  assert.equal(withTag(t, 'model', ''), '[Деньги] [2.0] Fix stops [xhigh]')
  assert.equal(withTag(t, 'role', 'text'), '[текст] [2.0] Fix stops [FABLE] [opus] [xhigh]')
  assert.equal(withTag(t, 'effort', 'max'), '[max] [Деньги] [2.0] Fix stops [FABLE] [opus]')
  assert.equal(withTag('Fix', 'effort', 'low'), '[low] Fix')
  assert.equal(withTag('[money] x', 'role', 'money'), '[деньги] x')
  assert.equal(withTag('a [maximum] [gpt] b', 'model', 'opus'), '[opus] a [maximum] [gpt] b') // unknown tags are text
  assert.equal(withTag('[fable] [high]', 'model', 'opus'), '[opus] [high]')
  assert.throws(() => withTag('[fable]', 'model', ''), /title/i) // an empty title is refused here, not by the server
  // Read as the dispatcher reads them (Python's strip), and nothing turns into a tag it did not mean.
  assert.equal(titleTag('[\ufefffable] x', 'model'), '')
  assert.equal(titleTag('[\x85fable] [\x1fhigh] x', 'model') + titleTag('[\x1fhigh] x', 'effort'), 'fablehigh')
  assert.equal(withTag('[\x85fable] x', 'model', ''), 'x')
  assert.throws(() => withTag('[[fable]high] x', 'model', 'opus'), /by hand/)
  assert.throws(() => withTag('[fable][[high]max] x', 'effort', ''), /by hand/)
  assert.equal(withTag('a\tb  [opus] c', 'model', 'fable'), '[fable] a\tb c') // only the spaces the tag leaves go
  assert.throws(() => withTag('[' + ' '.repeat(15) + 'urgent] fix [opus]', 'model', 'fable'), /by hand/) // would become [ urgent]
  assert.equal(withTag('[2.0  beta] [srochno] x [opus]', 'model', 'fable'), '[fable] [2.0 beta] [srochno] x') // other text may change
  for (const kind of ['role', 'model', 'effort']) for (const title of [t, 'x', '[opus] y'])
    for (const key of ['', ...Object.keys(app().AGENT_TAGS[kind])]) assert.equal(titleTag(withTag(title, kind, key), kind), key, `${kind} ${key} ${title}`)
})

test('settings list the models of every role with their tags and translated efforts', async () => {
  const a = app({ languages: ['ru'] }), sdlg = a.document.querySelector('#settings')
  a.respond(200, Object.assign([], { columns: [], projects: [], plan: null, max_workers: null, project_roles: {}, updated_at: null }))
  a.S.tab = 'agents'
  await a.renderSettings()
  const text = sdlg.textContent
  assert.match(text, /Модели по ролям/)
  assert.match(text, /Деньги: проверка\[деньги\]Fable · высокая → Opus · очень высокая/)
  assert.match(text, /Текст\[текст\]Sonnet · средняя → Haiku · средняя → Opus · низкая/)
  assert.match(text, /\[fable\] \[opus\]/)
  assert.equal(Object.keys(a.ROLE_MODELS).length, 6)
})
