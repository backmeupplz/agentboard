import markdownit from '/vendor/markdown-it.mjs'

// html:false escapes raw HTML; markdown-it's validateLink blocks javascript:/data: URLs.
const md = markdownit({ html: false, linkify: true, breaks: true })
const defaultLink = md.renderer.rules.link_open || ((t, i, o, e, s) => s.renderToken(t, i, o))
md.renderer.rules.link_open = (tokens, i, o, e, self) => {
  if (!tokens[i].attrGet('href').startsWith('/files/')) tokens[i].attrSet('target', '_blank'), tokens[i].attrSet('rel', 'noopener noreferrer')
  return defaultLink(tokens, i, o, e, self)
}

// ---------- i18n: tables and tr() live in i18n.js (a classic script, loaded before this module)
const i18n = window.i18n, tr = i18n.t
// Default columns (by slug) show in the UI language; the server's slug and name are never changed.
const colName = c => i18n.column(c.slug, c.name)

// ---------- tiny DOM kit
const $ = s => document.querySelector(s)
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'style') Object.entries(v).forEach(([p, x]) => el.style.setProperty(p, x)) // CSSOM, allowed by the strict CSP
    else if (k === 'value') continue
    else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat().filter(k => k != null && k !== false))
  if ('value' in attrs) el.value = attrs.value ?? ''
  return el
}
const icon = name => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', '/icons.svg#' + name); svg.append(use)
  return svg
}
const btn = (iconName, label, onclick, cls = 'ghost icon') =>
  h('button', { type: 'button', class: 'btn ' + cls, title: label, 'aria-label': label, onclick }, icon(iconName))
const options = (list, value) => list.map(([v, label]) => h('option', { value: v, selected: v === (value ?? '') }, label))
const qs = o => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)); return p.size ? '?' + p : '' }
const ago = t => { const s = (Date.now() - new Date(t)) / 1e3; return s < 60 ? tr('ago.now') : s < 3600 ? tr('ago.m', { n: s / 60 | 0 }) : s < 86400 ? tr('ago.h', { n: s / 3600 | 0 }) : tr('ago.d', { n: s / 86400 | 0 }) }
const when = t => new Date(t).toLocaleString(i18n.locale)
const time = t => h('time', { 'data-time': t, datetime: t, title: when(t) }, ago(t))
const store = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch {} } }
// Repo, PR and issue links on the Forgejo (git.borodutch.com) or GitHub web UI
const FORGE = /^https?:\/\/(?:git\.borodutch\.com|github\.com)\/([^/]+\/[^/#?]+?)(?:\.git)?(?:\/(?:pulls?|issues)\/(\d+))?(?=[/#?]|$)/
const shortLink = u => {
  const m = FORGE.exec(u)
  return m ? m[1] + (m[2] ? ' #' + m[2] : '') : u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 70)
}
const linkIcon = u => /\/pulls?\/\d+/.test(u) ? 'git-pull-request' : /^https?:\/\/(?:git\.borodutch\.com|github\.com)\/[^/]+\/[^/]+\/?$/.test(u) ? 'folder-git-2' : 'link'

function toast(msg, bad = true) {
  const el = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, msg)
  $('#toasts').append(el); setTimeout(() => el.remove(), 4000)
}
const attempt = fn => async (...a) => { try { return await fn(...a) } catch (e) { toast(e.message) } }

async function api(method, url, body) {
  const raw = body instanceof Blob
  const r = await fetch('/api' + url, { method, body: raw ? body : body && JSON.stringify(body),
    headers: raw ? { 'Content-Type': body.type || 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {} })
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text()
  if (!r.ok) {
    if (r.status === 401 && S.me) location.reload()
    throw Object.assign(new Error(i18n.error(data.error || r.statusText)), { status: r.status, data })
  }
  return data
}

const S = { me: null, board: null, cols: new Map(), cards: new Map(), gen: 0, tab: 'columns', newKind: 'agent', live: 'connecting', auth: null,
  f: Object.fromEntries(['q', 'project', 'assignee'].map(k => [k, new URLSearchParams(location.search).get(k) || ''])) }

// ---------- people & projects
const userKind = name => S.board?.users.find(u => u.name === name)?.kind
const project = name => S.board.projects.find(p => p.name === name)
const hue = name => [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)
const avatar = (name, kind = userKind(name)) => kind === 'agent'
  ? h('span', { class: 'avatar agent', title: tr('agent.title', { name }) }, icon('bot'))
  : h('span', { class: 'avatar', style: { '--h': `hsl(${hue(name)} 45% 38%)` }, title: name }, name[0].toUpperCase())
const who = name => name ? h('span', { class: 'who' }, avatar(name), name) : h('span', { class: 'who faint' }, tr('someone'))
const flair = name => { const p = project(name); return p && h('span', { class: 'flair', style: { '--c': p.color } }, p.name) }
const projectsOf = t => t.projects ?? (t.project ? [t.project] : [])

// ---------- auth
// Cookies are shared across tabs. Recheck on return/reconnect and notify other tabs
// after sign-in/out; reload only when identity changes, preserving the URL filters.
const authChanged = () => store.set('auth-change', `${Date.now()}-${Math.random()}`)
async function refreshIdentity() {
  try {
    const me = await api('GET', '/me')
    if (me.id !== S.me?.id) location.reload()
  } catch (e) {
    if (e.status !== 401) throw e
  }
}
window.addEventListener('storage', e => { if (e.key === 'auth-change') location.reload() })
window.addEventListener('focus', attempt(refreshIdentity))
document.addEventListener('visibilitychange', () => { if (!document.hidden) attempt(refreshIdentity)() })

async function start() {
  try { S.me = await api('GET', '/me') } catch (e) { return showAuth(e.data?.setup) }
  $('#app').hidden = false
  relabel()
  $('#f-q').value = S.f.q
  connect()
  await loadBoard()
  if (store.get('activity') === '1') attempt(toggleActivity)()
  route()
}
function showAuth(setup) {
  const f = $('#auth'), el = f.elements, token = new URLSearchParams(location.search).get('setup')
  f.hidden = false; S.auth = { setup }
  relabel()
  el.name.hidden = !setup; el.name.required = !!setup
  f.onsubmit = async e => {
    e.preventDefault()
    try {
      await api('POST', setup ? '/setup' : '/login', { name: el.name.value, email: el.email.value, password: el.password.value, token })
      authChanged()
      location.replace(location.pathname)
    } catch (err) { $('#auth-error').textContent = err.message }
  }
}

// ---------- board
const matches = t => {
  const { q, project, assignee } = S.f, eq = (a, b) => (a || '').toLowerCase() === b.toLowerCase()
  const id = /^#?(\d+)$/.exec(q.trim())
  return (!project || (project === 'none' ? !projectsOf(t).length : projectsOf(t).some(p => eq(p, project))))
    && (!assignee || (assignee === 'none' ? !t.assignee : eq(t.assignee, assignee)))
    && (!q || (id ? t.id === +id[1] : t.title.toLowerCase().includes(q.toLowerCase())))
}
const byPos = (a, b) => a.position - b.position || a.id - b.id
const observer = new IntersectionObserver(entries => entries.forEach(e => e.isIntersecting && loadMore(e.target.col)))

async function loadBoard() {
  const gen = ++S.gen
  const board = await api('GET', '/board' + qs(S.f))
  if (gen !== S.gen) return
  S.board = board
  renderFilters()
  S.cols.forEach(c => observer.unobserve(c.more)); S.cols.clear(); S.cards.clear()
  $('#board').replaceChildren(...board.columns.map(c => {
    const col = { slug: c.slug, offset: 0, done: false, loading: false, gen }
    col.count = h('span', { class: 'count' }, c.count)
    col.more = h('div', { class: 'more' }); col.more.col = col
    col.cards = h('div', { class: 'cards', 'data-empty': tr('board.empty'),
      ondragover: e => { if (e.dataTransfer.types.includes('text/plain')) { e.preventDefault(); col.cards.classList.add('drop') } },
      ondragleave: e => { if (!col.cards.contains(e.relatedTarget)) col.cards.classList.remove('drop') },
      ondrop: e => drop(e, col) }, col.more)
    col.head = h('span', {}, colName(c)); col.name = c.name
    S.cols.set(c.slug, col)
    return h('section', { class: 'col' }, h('div', { class: 'col-head' }, col.head, col.count), col.cards)
  }))
  S.cols.forEach(c => observer.observe(c.more))
}

async function loadMore(col) {
  if (col.loading || col.done || col.gen !== S.gen) return
  col.loading = true
  try {
    const list = await api('GET', '/tickets' + qs({ ...S.f, column: col.slug, offset: col.offset, limit: 60 }))
    if (col.gen !== S.gen) return
    col.offset += list.length; col.done = list.length < 60
    for (const t of list) if (!S.cards.has(t.id)) col.cards.insertBefore(card(t), col.more)
  } finally { col.loading = false }
  if (!col.done) { observer.unobserve(col.more); observer.observe(col.more) } // re-check: sentinel may still be visible
}

function card(t) {
  const mine = S.me?.id != null && t.assignee_id === S.me.id
  const el = h('article', { class: 'card' + (mine ? ' assigned-to-me' : ''), draggable: 'true', 'data-id': t.id, tabindex: 0,
    onclick: () => { location.hash = t.id }, onkeydown: e => { if (e.key === 'Enter') location.hash = t.id },
    ondragstart: e => { e.dataTransfer.setData('text/plain', t.id); el.classList.add('dragging') },
    ondragend: () => el.classList.remove('dragging') },
    h('div', { class: 'meta' }, h('span', { class: 'id' }, '#' + t.id), projectsOf(t).map(flair)),
    h('div', { class: 'title' }, t.title),
    h('div', { class: 'card-foot' }, t.assignee && who(t.assignee),
      mine && h('span', { class: 'assignment-cue' }, tr('card.mine')), time(t.updated_at)))
  S.cards.set(t.id, { t, el })
  return el
}

// Place a ticket from the realtime stream (or a local edit) where the server would list it.
function upsert(t, flash) {
  const old = S.cards.get(t.id)
  if (old) { old.el.remove(); S.cards.delete(t.id); const c = S.cols.get(old.t.column); if (c) c.offset-- }
  const col = matches(t) && S.cols.get(t.column)
  if (!col) return
  const next = [...col.cards.children].find(el => el.dataset.id && byPos(t, S.cards.get(+el.dataset.id).t) < 0)
  if (!next && !col.done) return // belongs past the loaded page; pagination will bring it
  const el = card(t); col.cards.insertBefore(el, next || col.more); col.offset++
  if (flash) { el.classList.add('flash'); el.addEventListener('animationend', () => el.classList.remove('flash'), { once: true }) }
}

async function drop(e, col) {
  e.preventDefault(); col.cards.classList.remove('drop')
  const id = +e.dataTransfer.getData('text/plain'), moving = S.cards.get(id)
  if (!moving) return
  const cards = [...col.cards.querySelectorAll('.card')].filter(c => +c.dataset.id !== id)
  const i = cards.findIndex(c => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2 })
  const pos = el => S.cards.get(+el.dataset.id).t.position
  const position = !cards.length ? undefined : i === 0 ? pos(cards[0]) - 1 : i === -1 ? pos(cards.at(-1)) + 1 : (pos(cards[i - 1]) + pos(cards[i])) / 2
  attempt(async () => upsert(await api('PATCH', '/tickets/' + id, { column: col.slug, position })))()
}
// Dropping a file outside a composer must not navigate away from the board.
window.addEventListener('dragover', e => e.dataTransfer.types.includes('Files') && e.preventDefault())
window.addEventListener('drop', e => e.dataTransfer.types.includes('Files') && e.preventDefault())

let countsTimer
const refreshCounts = () => { clearTimeout(countsTimer); countsTimer = setTimeout(attempt(async () => {
  const b = await api('GET', '/board' + qs(S.f))
  b.columns.forEach(c => { const col = S.cols.get(c.slug); if (col) col.count.textContent = c.count })
}), 300) }

function renderFilters() {
  $('#f-project').replaceChildren(...options([['', tr('filter.allProjects')], ['none', tr('filter.noProject')], ...S.board.projects.map(x => [x.name, x.name])], S.f.project))
  $('#f-assignee').replaceChildren(...options([['', tr('filter.anyone')], ['none', tr('unassigned')], ...S.board.users.map(u => [u.name, u.name])], S.f.assignee))
}
function setFilter(k, v) {
  S.f[k] = v
  history.replaceState(null, '', location.pathname + qs(S.f) + location.hash)
  loadBoard()
}
let qTimer
$('#f-q').oninput = e => { clearTimeout(qTimer); qTimer = setTimeout(() => setFilter('q', e.target.value), 250) }
$('#f-project').onchange = e => setFilter('project', e.target.value)
$('#f-assignee').onchange = e => setFilter('assignee', e.target.value)
setInterval(() => document.querySelectorAll('[data-time]').forEach(el => { el.textContent = ago(el.dataset.time) }), 60e3)

// ---------- language: the picker cycles through i18n.LANGS; relabel() redraws everything already on screen.
// Open dialogs keep their language until reopened, so a switch in another tab never eats a draft or a one-time API key.
const setLive = state => { S.live = state; $('#live').classList[state === 'on' ? 'add' : 'remove']('on'); $('#live').title = tr('live.' + state) }
function relabel() {
  i18n.apply(document)
  for (const b of [$('#btn-lang'), $('#btn-lang-auth')]) {
    const label = tr('lang.label', { name: i18n.NAMES[i18n.lang] })
    b.textContent = i18n.lang.toUpperCase(); b.title = label; b.setAttribute('aria-label', label)
  }
  showTheme()
  $('#live').title = tr('live.' + S.live)
  if (S.auth) {
    const token = new URLSearchParams(location.search).get('setup')
    $('#auth').querySelector('button').textContent = tr(S.auth.setup ? 'auth.create' : 'auth.signin')
    $('#auth-hint').textContent = S.auth.setup ? tr(token ? 'auth.setup' : 'auth.setupLink') : ''
  }
  if (S.me) $('#btn-logout').title = tr('signout.name', { name: S.me.name })
  if (S.board) {
    renderFilters()
    S.cols.forEach(c => { c.cards.setAttribute('data-empty', tr('board.empty')); c.head.textContent = colName(c) })
    S.cards.forEach(({ t: ticket, el }) => {
      const fresh = card(ticket), focused = document.activeElement === el
      fresh.className = el.className; fresh.classList.remove('flash'); el.replaceWith(fresh)
      if (focused) fresh.focus()
    })
  }
  document.querySelectorAll('[data-time]').forEach(el => { el.textContent = ago(el.dataset.time); el.title = when(el.dataset.time) })
  const feed = $('#feed')
  if (feed.loaded) { const evs = feed.events, top = feed.scrollTop; feed.events = []; feed.replaceChildren(); evs.forEach(ev => feedItem(ev, true)); feed.scrollTop = top }
}
const switchLang = () => { i18n.set(i18n.LANGS[(i18n.LANGS.indexOf(i18n.lang) + 1) % i18n.LANGS.length]); relabel() }
$('#btn-lang').onclick = $('#btn-lang-auth').onclick = switchLang
window.addEventListener('storage', e => { if (e.key === 'lang') { i18n.sync(); relabel() } }) // other tabs

// ---------- realtime
function connect() {
  const es = new EventSource('/api/stream')
  let dropped = false
  es.onopen = () => { setLive('on'); if (dropped) { dropped = false; attempt(refreshIdentity)(); loadBoard(); refreshTicket() } }
  es.onerror = () => { setLive('reconnecting'); dropped = true; attempt(refreshIdentity)() }
  es.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.type === 'meta') return loadBoard()
    if (m.ticket) upsert(m.ticket, true)
    else { const old = S.cards.get(m.id); if (old) { old.el.remove(); S.cards.delete(m.id) } }
    refreshCounts()
    m.events.forEach(ev => feedItem(ev))
    if (openId === m.id) m.ticket ? refreshTicket() : dlg.close()
  }
}

// ---------- events (feed + timeline)
const EVENTS = {
  created: ['plus', ev => [tr('ev.created'), ...(ev.changes ?? []).flatMap(c => [', ', fieldName(c.field), ': ', h('b', {}, c.to.join(', '))])]],
  comment: ['message-square', () => tr('ev.comment')],
  moved: ['arrow-right', ev => [tr('ev.moved'), h('b', {}, i18n.columnName(ev.body.split(' → ').pop()))]], // the server stores column names
  assigned: ['user', ev => ev.body ? [tr('ev.assigned'), h('b', {}, ev.body)] : tr('ev.unassigned')],
  edited: ['pencil', (ev, full) => ev.changes ? [tr('ev.changed'), ...ev.changes.flatMap((c, i) => [i ? '; ' : '', ...change(c, full)])]
    : tr('ev.edited', { what: ev.body.split(', ').map(fieldName).join(', ') })], // from before the board kept the values
  deleted: ['trash-2', ev => [tr('ev.deleted'), h('b', {}, ev.body)]],
}
// The server names edited fields in English; unknown names pass through.
const fieldName = f => { const key = 'field.' + f, s = tr(key); return s === key ? f : s }
// One changed field with its old and new value. full = the ticket's own history; the feed gets short values and no links.
const clip = (s, full) => full || s.length <= 60 ? s : s.slice(0, 59) + '…'
function change({ field, from, to }, full) {
  const name = fieldName(field)
  if (to === undefined) return [name]
  if (field === 'links') {
    const url = u => full ? h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, u) : clip(shortLink(u))
    const list = (label, urls) => urls.length ? [label, ...urls.flatMap((u, i) => [i ? ', ' : '', url(u)])] : []
    const added = list(tr('ev.linksAdded'), to.filter(u => !from.includes(u))), removed = list(tr('ev.linksRemoved'), from.filter(u => !to.includes(u)))
    return added.length || removed.length ? [name, ': ', ...added, added.length && removed.length ? ', ' : '', ...removed] : [name]
  }
  const show = v => clip(Array.isArray(v) ? v.join(', ') || tr('filter.noProject') : v, full)
  return [name, ': ', show(from), ' → ', h('b', {}, show(to))]
}
const describe = (ev, full) => (EVENTS[ev.type] || ['activity', () => ev.type])[1](ev, full)
// One-line plain-text preview of a markdown comment.
const plain = src => src.replace(/!?\[([^\]]*)\]\(\/files\/[^)]*\)/g, '📎 $1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+|\[[ x]\]\s*/gim, '').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160)
function feedItem(ev, append) {
  const feed = $('#feed'); if (!feed.loaded) return
  const li = h('li', { onclick: () => ev.ticket_id && (location.hash = ev.ticket_id) },
    ev.user ? avatar(ev.user, ev.user_kind) : h('span'),
    h('div', { class: 'meta' }, h('span', { class: 'what' }, h('b', {}, ev.user || tr('someone')), ' ', describe(ev),
      ev.ticket_id && [' ', h('b', {}, '#' + ev.ticket_id)]), h('span', { class: 'grow' }), time(ev.created_at)),
    ev.ticket_title && h('div', { class: 'snippet' }, ev.type === 'comment' ? plain(ev.body) : ev.ticket_title))
  append ? (feed.append(li), feed.events.push(ev)) : (feed.prepend(li), feed.events.unshift(ev))
  while (feed.children.length > 300) feed.lastChild.remove(), feed.events.pop()
}
async function toggleActivity() {
  const a = $('#activity'), open = a.classList.toggle('open'); store.set('activity', open ? '1' : '0')
  if (open && !$('#feed').loaded) { const evs = await api('GET', '/events?limit=100'); Object.assign($('#feed'), { loaded: true, events: [] }); evs.reverse().forEach(ev => feedItem(ev, true)) }
}
$('#btn-activity').onclick = $('#btn-activity-close').onclick = attempt(toggleActivity)

// ---------- markdown + attachments
function mdEl(src) {
  const el = h('div', { class: 'md' }); el.innerHTML = md.render(src || '')
  el.querySelectorAll('a[href^="/files/"]').forEach(a => { a.classList.add('file'); a.prepend(icon('paperclip')) })
  el.querySelectorAll('img').forEach(img => { img.loading = 'lazy' })
  return el
}
const lightbox = $('#lightbox')
lightbox.onclick = () => lightbox.close()
document.addEventListener('click', e => {
  if (e.target.tagName === 'IMG' && e.target.closest('.md')) { lightbox.querySelector('img').src = e.target.src; lightbox.showModal() }
})

// A markdown box with multi-file attachments (button, paste or drop). Files upload immediately; markdown is appended on submit.
function composer({ value = '', placeholder, rows = 3, label, iconName = 'send', onSubmit, onCancel }) {
  const ta = h('textarea', { rows, placeholder, value }), tray = h('div', { class: 'tray' }), pending = []
  const remove = item => { item.chip.remove(); const i = pending.indexOf(item); if (i >= 0) pending.splice(i, 1) }
  const add = file => {
    const chip = h('div', { class: 'chip loading' }, file.type.startsWith('image/') ? h('img', { src: URL.createObjectURL(file), alt: '' }) : icon('file-text'),
      h('span', { class: 'name' }, file.name || tr('file')))
    const item = { chip }
    item.done = api('POST', '/files?name=' + encodeURIComponent(file.name || 'file'), file)
      .then(r => { item.file = r; chip.classList.remove('loading') }, e => { remove(item); toast(`${file.name}: ${e.message}`) })
    chip.append(btn('x', tr('file.remove', { name: file.name || tr('file') }), () => remove(item), 'ghost icon sm'))
    pending.push(item); tray.append(chip)
  }
  const addAll = files => [...files].forEach(add)
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { addAll(input.files); input.value = '' } })
  ta.addEventListener('paste', e => { if (e.clipboardData.files.length) { e.preventDefault(); addAll(e.clipboardData.files) } })
  let busy = false
  const submit = async () => {
    if (busy) return; busy = true
    try {
      await Promise.all(pending.map(p => p.done))
      const files = pending.filter(p => p.file).map(p => p.file)
      const text = [ta.value.trim(), files.filter(f => f.image).map(f => f.markdown).join(' '), files.filter(f => !f.image).map(f => f.markdown).join(' ')]
        .filter(Boolean).join('\n\n')
      if (!text && !onCancel) return
      await onSubmit(text)
      ta.value = ''; pending.splice(0); tray.replaceChildren()
    } catch (e) { toast(e.message) } finally { busy = false }
  }
  ta.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit() }
  const el = h('div', { class: 'composer',
    ondragover: e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); el.classList.add('over') } },
    ondragleave: e => { if (!el.contains(e.relatedTarget)) el.classList.remove('over') },
    ondrop: e => { el.classList.remove('over'); if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); addAll(e.dataTransfer.files) } } },
    ta, tray, h('div', { class: 'bar' }, input, btn('paperclip', tr('file.attach'), () => input.click()), h('span', { class: 'faint hint' }, '⌘↵'),
      h('span', { class: 'grow' }), onCancel && h('button', { type: 'button', class: 'btn ghost', onclick: onCancel }, tr('cancel')),
      h('button', { type: 'button', class: 'btn primary', onclick: submit }, icon(iconName), label)))
  return { el, ta }
}

// ---------- ticket dialog
let openId = null
const dlg = $('#ticket')
dlg.addEventListener('close', () => { openId = null; if (location.hash) history.replaceState(null, '', location.pathname + location.search) })
// Only a click on the backdrop closes: on a phone the dialog fills the screen, and the blank space under a short form is the dialog too.
dlg.addEventListener('click', e => {
  const r = dlg.getBoundingClientRect()
  if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close()
})
for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) dlg.addEventListener(type, () => { dlg.follow = null }, { passive: true, capture: true })
window.addEventListener('hashchange', route)
function route() { const id = +location.hash.slice(1); id ? openTicket(id) : dlg.open && dlg.close() }
const fitTitle = () => {
  const el = dlg.querySelector('textarea.title-input')
  if (!el) return
  const top = dlg.scrollTop // measuring shrinks the title for a moment, which would move a dialog scrolled to its end
  el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px' // + the borders
  dlg.scrollTop = top
}
window.addEventListener('resize', fitTitle)
const field = (label, ...kids) => h('label', { class: 'field' }, h('span', {}, label), ...kids)
const selects = (t, onchange) => ({
  column: h('select', { name: 'column', onchange }, options(S.board.columns.map(c => [c.slug, colName(c)]), t.column)),
  assignee: h('select', { name: 'assignee', onchange }, options([['', tr('unassigned')], ...S.board.users.map(u => [u.name, (u.kind === 'agent' ? '◆ ' : '') + u.name])], t.assignee)),
})
// Tags in a ticket title that choose how the dispatcher runs its agents (~/agent-ops/dispatcher/roles.py), e.g.
// "[деньги][fable][high] Fix stops". Per kind the first known tag counts; the first word of each list is the one written.
const AGENT_TAGS = {
  role: { money: ['деньги', 'money'], analysis: ['анализ', 'analysis'], release: ['сборка', 'release'], code: ['код', 'code'], text: ['текст', 'text'] },
  model: { fable: ['fable'], opus: ['opus'], sonnet: ['sonnet'], haiku: ['haiku'] },
  effort: { low: ['low'], medium: ['medium'], high: ['high'], xhigh: ['xhigh'], max: ['max'] },
}
const TAG_RE = /\[([^[\]]{1,20})\]/g // as roles.title_tags
// Python's str.strip() set, which differs from JS trim() (control characters, U+0085, no U+FEFF).
const PY_SPACE = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g
const tagKey = (kind, word) => Object.keys(AGENT_TAGS[kind]).find(k => AGENT_TAGS[kind][k].includes(word.replace(PY_SPACE, '').toLowerCase()))
const URGENT = ['срочно', 'urgent'] // roles.URGENT
// Every tag the dispatcher acts on, except those of one kind, in order.
const meaningful = (title, except) => [...title.matchAll(TAG_RE)].map(m => m[1].replace(PY_SPACE, '').toLowerCase())
  .filter(w => URGENT.includes(w) || Object.keys(AGENT_TAGS).some(k => k !== except && tagKey(k, w))).join('\n')
const titleTag = (title, kind) => { for (const m of title.matchAll(TAG_RE)) { const k = tagKey(kind, m[1]); if (k) return k } return '' }
// Drops every tag of this kind and puts the chosen one first; the rest of the title is left as it was.
function withTag(title, kind, key) {
  const rest = title.replace(TAG_RE, (m, word) => tagKey(kind, word) ? ' ' : m).replace(/ {2,}/g, ' ').trim()
  const next = ((key ? `[${AGENT_TAGS[kind][key][0]}] ` : '') + rest).trim()
  if (!next) throw new Error(tr('new.titleRequired')) // the title was only this tag
  // Odd brackets such as "[[fable]high]" can turn into another tag once one is removed: then leave it to a hand edit.
  if (titleTag(next, kind) !== key || meaningful(next, kind) !== meaningful(title, kind)) throw new Error(tr('ticket.tagByHand'))
  return next
}
// What each role runs on with the Max plan, first choice first (roles.ROLES). On Pro Fable moves to the end of each list.
const ROLE_MODELS = {
  money: [['opus', 'high'], ['fable', 'high']], moneyReview: [['fable', 'high'], ['opus', 'xhigh']],
  analysis: [['fable', 'high'], ['opus', 'high'], ['sonnet', 'high']], release: [['opus', 'high'], ['fable', 'medium'], ['sonnet', 'high']],
  code: [['opus', 'medium'], ['sonnet', 'high'], ['fable', 'medium'], ['haiku', 'high']], text: [['sonnet', 'medium'], ['haiku', 'medium'], ['opus', 'low']],
}
const MODEL_NAMES = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }
const agentPicks = onpick => ({
  role: h('select', { name: 'role', onchange: e => onpick('role', e.target.value) }, options([['', tr('agents.auto')], ...Object.keys(AGENT_TAGS.role).map(k => [k, tr('role.' + k)])])),
  model: h('select', { name: 'model', onchange: e => onpick('model', e.target.value) }, options([['', tr('agents.auto')], ...Object.entries(MODEL_NAMES)])),
  effort: h('select', { name: 'effort', onchange: e => onpick('effort', e.target.value) }, options([['', tr('agents.auto')], ...Object.keys(AGENT_TAGS.effort).map(k => [k, tr('effort.' + k)])])),
})
// A ticket's projects: a flair per project with a remove button, then a picker that adds one. A div, not a <label>:
// a label would forward clicks on its text to the first remove button.
function projectPicker(list, onchange) {
  const el = h('div', { class: 'field' }, h('span', {}, tr('ticket.projects'))), box = h('div', { class: 'projects' })
  let pick
  const draw = () => {
    pick = h('select', { 'aria-label': tr('ticket.addProject'), onchange: e => e.target.value && update([...list, e.target.value]) },
      options([['', list.length ? tr('ticket.addProjectOption') : tr('ticket.noProjects')], ...S.board.projects.filter(p => !list.includes(p.name)).map(p => [p.name, p.name])], ''))
    box.replaceChildren(...list.map(name => h('span', { class: 'project' }, flair(name) ?? name,
      btn('x', tr('file.remove', { name }), () => update(list.filter(n => n !== name)), 'ghost icon sm'))), pick)
  }
  const update = next => { list = next; draw(); onchange(next) }
  draw(); el.append(box)
  return { el, get: () => list, set: next => { if (document.activeElement !== pick) { list = next; draw() } } }
}

async function openTicket(id) {
  openId = id
  let t
  try { t = await api('GET', '/tickets/' + id) } catch (e) { openId = null; return toast(e.message) }
  if (openId !== id) return
  // The reply has no events; the rest of it is the ticket as saved, so the next change starts from it.
  const patch = async body => { const fresh = await api('PATCH', '/tickets/' + id, body); t = { ...t, ...fresh }; upsert(fresh) }
  const sel = selects(t, attempt(e => patch({ [e.target.name]: e.target.value || null })))
  const projects = projectPicker(projectsOf(t), attempt(next => patch({ projects: next })))
  // Title saves run one at a time, each from the title the previous one saved: a pick must not undo an edit or another pick.
  let saving = Promise.resolve()
  const inTurn = fn => { saving = saving.then(attempt(fn)) }
  const showTags = (force) => Object.values(agent).forEach(s => { if (force || s !== document.activeElement) s.value = titleTag(t.title, s.name) })
  const agent = agentPicks((kind, key) => {
    inTurn(async () => { try { await patch({ title: withTag(t.title, kind, key) }); await dlg.refresh() } finally { showTags(true) } })
  })
  // A textarea, so a long title wraps instead of being cut off; it still holds one line of text, and Enter saves it.
  const title = h('textarea', { class: 'title-input', rows: 1, 'aria-label': tr('ticket.title'), oninput: () => fitTitle(),
    onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); title.blur() } },
    onchange: () => {
      const text = title.value.replace(/\s+/g, ' ').trim(), base = title.dataset.was // read now: a redraw may replace the box before its turn
      if (!text) return
      title.value = title.dataset.was = text; fitTitle()
      inTurn(async () => {
        // A pick saved after this draft began, whose tag the draft left alone, stays: an edit must not undo a pick.
        let next = text
        for (const k of Object.keys(AGENT_TAGS)) {
          const saved = titleTag(t.title, k)
          if (titleTag(text, k) === titleTag(base, k) && titleTag(next, k) !== saved) try { next = withTag(next, k, saved) } catch {}
        }
        await patch({ title: next })
        if (title !== document.activeElement) { title.value = title.dataset.was = t.title; fitTitle() }
        showTags()
      })
    } })
  const pill = h('span', { class: 'pill' }), createdBy = h('div', { class: 'dim' }), repo = h('div')
  projects.el.append(repo); projects.el.classList.add('ticket-projects')
  const desc = h('div', { class: 'about' }), linkList = h('div', { class: 'links' }), timeline = h('div', { class: 'timeline' })
  // Once the title has scrolled away, this line under the top bar says which ticket it is; a tap goes back up.
  const context = h('button', { type: 'button', class: 'context', hidden: true, title: tr('ticket.toTop'), onclick: () => { dlg.scrollTop = 0; dlg.querySelector('.to-history').focus({ preventScroll: true }) } })
  const showContext = () => { context.hidden = title.getBoundingClientRect().bottom > context.parentElement.getBoundingClientRect().bottom }
  let editing = false, seen = null, onlyHistory = false
  // Everything, or only who changed what and when: without the comments, newest first, with full dates.
  const modes = h('div', { class: 'tabs' }), activityHead = h('div', { class: 'section-head activity-head' }, tr('activity'), h('span', { class: 'grow' }), modes)
  const showHistory = on => {
    onlyHistory = on
    modes.replaceChildren(...[[false, tr('ticket.all')], [true, tr('ticket.history')]].map(([v, label]) =>
      h('button', { type: 'button', class: 'btn' + (v === on ? ' on' : ''), 'aria-pressed': String(v === on), onclick: () => showHistory(v) }, label)))
    drawTimeline()
  }
  const drawTimeline = () => {
    const fresh = ev => seen && !seen.has(ev.id) ? ' enter' : '' // animate only what arrived since the last render
    const events = onlyHistory ? t.events.filter(ev => ev.type !== 'comment').reverse() : t.events
    timeline.replaceChildren(...events.map(ev => ev.type === 'comment'
      ? h('div', { class: 'comment' + fresh(ev) }, h('div', { class: 'meta' }, who(ev.user), time(ev.created_at)), mdEl(ev.body))
      : h('div', { class: 'ev' + fresh(ev) }, icon(EVENTS[ev.type]?.[0] || 'activity'), h('b', {}, ev.user || tr('someone')), h('span', {}, describe(ev, true)),
        onlyHistory ? h('time', { datetime: ev.created_at }, when(ev.created_at)) : time(ev.created_at))))
    seen = new Set(t.events.map(ev => ev.id))
  }
  const showDesc = () => desc.replaceChildren(h('div', { class: 'desc' }, mdEl(t.body || tr('ticket.noDescription'))))
  const editDesc = () => {
    editing = true
    const c = composer({ value: t.body, rows: 10, label: tr('ticket.save'), iconName: 'check', placeholder: tr('ticket.descriptionPlaceholder'),
      onSubmit: async text => { await patch({ body: text }); editing = false; refreshTicket() }, onCancel: () => { editing = false; showDesc() } })
    desc.replaceChildren(c.el); c.ta.focus()
  }
  const linkAdd = h('input', { placeholder: tr('ticket.linkPlaceholder'), type: 'url' })
  linkAdd.onkeydown = attempt(async e => { if (e.key === 'Enter' && linkAdd.value.trim()) { await patch({ links: [...t.links, linkAdd.value.trim()] }); linkAdd.value = '' } })
  // Redraws everything the user isn't touching, so realtime updates never eat a draft.
  const render = fresh => {
    t = fresh
    if (title !== document.activeElement || title.value === title.dataset.was) title.value = title.dataset.was = t.title
    fitTitle()
    Object.values(sel).forEach(s => { if (s !== document.activeElement) s.value = t[s.name] || '' })
    showTags()
    const col = S.board.columns.find(c => c.slug === t.column)
    pill.textContent = col ? colName(col) : t.column
    createdBy.replaceChildren(who(t.created_by), h('div', { class: 'faint' }, tr('ticket.created'), time(t.created_at), tr('ticket.updated'), time(t.updated_at)))
    projects.set(projectsOf(t))
    context.replaceChildren(icon('arrow-up'), h('span', { class: 'flairs' }, projectsOf(t).length ? projectsOf(t).map(n => flair(n) ?? n) : h('span', { class: 'faint' }, tr('filter.noProject'))),
      h('span', { class: 'context-title' }, t.title), ...(t.assignee ? [avatar(t.assignee)] : []))
    repo.replaceChildren(...[...new Set(projectsOf(t).map(n => project(n)?.repo).filter(Boolean))].map(r =>
      h('a', { class: 'link', href: r, target: '_blank', rel: 'noopener noreferrer' }, icon('folder-git-2'), shortLink(r))))
    if (!editing) showDesc()
    linkList.replaceChildren(...t.links.map((u, i) => h('div', { class: 'link' }, icon(linkIcon(u)), h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', title: u }, shortLink(u)),
      btn('x', tr('ticket.removeLink'), attempt(() => patch({ links: t.links.filter((_, j) => j !== i) })), 'ghost icon sm'))))
    drawTimeline()
  }
  const comment = composer({ placeholder: tr('ticket.commentPlaceholder'), label: tr('ticket.comment'),
    onSubmit: text => api('POST', `/tickets/${id}/comments`, { body: text }) })
  // Images in comments load only once near the screen and push the box down, so stay with it until the reader does something.
  const toComment = () => comment.el.scrollIntoView({ block: 'end' })
  dlg.follow = null
  new ResizeObserver(() => dlg.follow === toComment && toComment()).observe(timeline)
  render(t)
  showHistory(false)
  dlg.replaceChildren(
    h('div', { class: 'dlg-top' }, h('span', { class: 'id' }, '#' + id), pill, h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn ghost to-history', 'aria-label': tr('ticket.history'), onclick: () => { showHistory(true); activityHead.scrollIntoView({ block: 'start' }) } }, icon('history'), h('span', {}, tr('ticket.history'))),
      btn('arrow-down', tr('ticket.toComment'), () => { if (onlyHistory) showHistory(false); dlg.follow = toComment; toComment() }),
      btn('x', tr('close'), () => dlg.close()), context),
    h('div', { class: 'dlg-body' }, title, h('div', { class: 'ticket-grid' },
      h('div', { class: 'ticket-main' },
        h('div', { class: 'section-head about' }, tr('ticket.description'), btn('pencil', tr('ticket.editDescription'), editDesc, 'ghost icon sm')), desc,
        activityHead, timeline, comment.el),
      h('div', { class: 'side' }, field(tr('ticket.column'), sel.column), projects.el, field(tr('ticket.assignee'), sel.assignee),
        ...[[tr('ticket.role'), agent.role], [tr('ticket.model'), agent.model], [tr('ticket.effort'), agent.effort]].map(([label, s]) => Object.assign(field(label, s), { title: tr('ticket.agentHint') })),
        h('div', { class: 'field' }, h('span', {}, tr('ticket.links')), linkList, linkAdd), h('div', { class: 'field' }, h('span', {}, tr('ticket.createdBy')), createdBy)),
      // Far from the close button, so a slip of the thumb can't hit it.
      h('div', { class: 'ticket-delete' }, h('button', { type: 'button', class: 'btn ghost danger',
        onclick: attempt(async () => { if (confirm(tr('ticket.deleteConfirm', { id, title: t.title }))) await api('DELETE', '/tickets/' + id) }) }, icon('trash-2'), tr('ticket.delete'))))))
  // A reply that left before a save and arrived after it is older than what the dialog holds: drop it.
  dlg.refresh = async () => { const fresh = await api('GET', '/tickets/' + id); if (openId === id && !(fresh.updated_at < t.updated_at)) { render(fresh); showContext() } }
  dlg.onscroll = showContext
  if (!dlg.open) dlg.showModal()
  fitTitle() // it has a height only once it is on screen
  showContext()
}
function refreshTicket() { if (openId && dlg.refresh) attempt(dlg.refresh)() }

$('#btn-new').onclick = () => {
  openId = null; dlg.onscroll = null
  const title = h('input', { class: 'title-input', placeholder: tr('new.title'), 'aria-label': tr('ticket.title') })
  const sel = selects({ column: S.board.columns[0]?.slug, assignee: S.f.assignee !== 'none' ? S.f.assignee : '' })
  const projects = projectPicker(S.f.project && S.f.project !== 'none' ? [S.f.project] : [], () => {})
  const c = composer({ rows: 6, label: tr('new.create'), iconName: 'plus', placeholder: tr('new.descriptionPlaceholder'),
    onSubmit: async body => {
      if (!title.value.trim()) { title.focus(); throw new Error(tr('new.titleRequired')) }
      const made = await api('POST', '/tickets', { title: title.value.trim(), body, column: sel.column.value, projects: projects.get(), assignee: sel.assignee.value || null })
      upsert(made, true); location.hash = made.id
    }, onCancel: () => dlg.close() })
  dlg.replaceChildren(h('div', { class: 'dlg-top' }, h('b', {}, tr('new.heading')), h('span', { class: 'grow' }), btn('x', tr('close'), () => dlg.close())),
    h('div', { class: 'dlg-body ticket-main' }, title, h('div', { class: 'row' }, field(tr('ticket.column'), sel.column), projects.el, field(tr('ticket.assignee'), sel.assignee)), c.el))
  dlg.showModal(); title.focus()
}

// ---------- settings
const sdlg = $('#settings')
sdlg.addEventListener('click', e => { if (e.target === sdlg) sdlg.close() })
$('#btn-settings').onclick = attempt(async () => { await renderSettings(); sdlg.showModal() })
$('#btn-logout').onclick = attempt(async () => { await api('POST', '/logout'); authChanged(); location.reload() })

// ---------- theme: system → opposite of the OS → same as the OS → system, so the first click always changes the page
// (theme.js applies it before first paint; an empty saved value means follow the OS)
const THEMES = { '': ['sun-moon', 'theme.system'], light: ['sun', 'theme.light'], dark: ['moon', 'theme.dark'] }
const showTheme = () => {
  const [name, key] = THEMES[store.get('theme') || ''] || THEMES[''], label = tr(key)
  Object.assign($('#btn-theme'), { title: label, ariaLabel: label }); $('#btn-theme').replaceChildren(icon(name))
}
const syncTheme = () => { window.applyTheme(); showTheme() }
$('#btn-theme').onclick = () => {
  const os = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark', flip = t => t === 'light' ? 'dark' : 'light'
  const t = store.get('theme')
  store.set('theme', !t ? flip(os) : t === os ? '' : flip(t))
  syncTheme()
}
window.addEventListener('storage', e => { if (e.key === 'theme') syncTheme() }) // other tabs
showTheme()
const randomColor = () => '#' + [0, 0, 0].map(() => (96 + Math.random() * 144 | 0).toString(16)).join('')

async function renderSettings(keyNotice) {
  const current = S.tab
  const [board, users, agents] = await Promise.all([api('GET', '/board'), api('GET', '/users'), current === 'agents' && api('GET', '/agent-settings')])
  if (S.tab !== current) return // another tab was picked meanwhile
  const act = fn => attempt(async (...a) => { await fn(...a); await renderSettings() })
  const addForm = (onsubmit, ...fields) => h('form', { class: 'add', onsubmit: e => { e.preventDefault(); onsubmit() } }, ...fields, h('button', { class: 'btn primary' }, icon('plus'), tr('settings.add')))
  const tab = (key, iconName, label) => h('button', { type: 'button', class: 'btn' + (S.tab === key ? ' on' : ''), onclick: () => { S.tab = key; renderSettings() } }, icon(iconName), label)
  const enc = encodeURIComponent
  let body
  if (S.tab === 'columns') {
    const name = h('input', { placeholder: tr('settings.newColumn'), required: true })
    body = [h('div', { class: 'list' }, board.columns.map((c, i) => h('div', { class: 'item' },
      // The input edits the real name (renaming changes the slug agents use), so a translated default name is shown beside it.
      h('input', { class: 'ghost-input grow', value: c.name, 'aria-label': tr('settings.columnName'), onchange: act(e => api('PATCH', '/columns/' + c.slug, { name: e.target.value })) }),
      colName(c) !== c.name && h('span', { class: 'faint', title: tr('settings.columnShown', { name: colName(c) }) }, colName(c)),
      h('span', { class: 'count' }, c.count),
      h('div', { class: 'actions' },
        btn('chevron-left', tr('settings.moveLeft'), act(() => api('PATCH', '/columns/' + c.slug, { index: i - 1 })), 'ghost icon sm'),
        btn('chevron-right', tr('settings.moveRight'), act(() => api('PATCH', '/columns/' + c.slug, { index: i + 1 })), 'ghost icon sm'),
        btn('trash-2', tr('settings.deleteColumn'), act(() => api('DELETE', '/columns/' + c.slug)), 'ghost icon sm danger'))))),
      addForm(act(() => api('POST', '/columns', { name: name.value })), name)]
  } else if (S.tab === 'projects') {
    const name = h('input', { placeholder: tr('settings.newProject'), required: true })
    const repoUrl = v => v.trim() ? v.trim().replace(/^(?!https?:\/\/)/, 'https://') : null
    body = [h('div', { class: 'list' }, board.projects.map(p => h('div', { class: 'item' },
      h('input', { type: 'color', class: 'swatch', value: p.color, 'aria-label': tr('settings.color'), onchange: act(e => api('PATCH', '/projects/' + enc(p.name), { color: e.target.value })) }),
      h('input', { class: 'ghost-input', value: p.name, size: 14, 'aria-label': tr('settings.projectName'), onchange: act(e => api('PATCH', '/projects/' + enc(p.name), { name: e.target.value })) }),
      h('input', { class: 'ghost-input grow', value: p.repo, placeholder: 'git.borodutch.com/owner/repo', 'aria-label': tr('settings.repoUrl'),
        onchange: act(e => api('PATCH', '/projects/' + enc(p.name), { repo: repoUrl(e.target.value) })) }),
      h('div', { class: 'actions' }, btn('trash-2', tr('settings.deleteProject'), act(() => confirm(tr('settings.deleteProjectConfirm', { name: p.name })) && api('DELETE', '/projects/' + enc(p.name))), 'ghost icon sm danger'))))),
      addForm(act(() => api('POST', '/projects', { name: name.value, color: randomColor() })), name)]
  } else if (S.tab === 'agents') {
    // Redrawn after a refused save too, so the form always shows what the board holds.
    const save = body => attempt(async () => { try { await api('PATCH', '/agent-settings', body) } finally { await renderSettings() } })()
    const pick = (label, value, list, onpick) => h('select', { 'aria-label': label, onchange: e => onpick(e.target.value || null) }, options([['', tr('agents.unset')], ...list], value ?? ''))
    const roles = [['money', tr('role.money')], ['analysis', tr('role.analysis')], ['release', tr('role.release')], ['code', tr('role.code')], ['text', tr('role.text')]]
    const row = (label, hint, control) => h('div', { class: 'item' }, h('div', { class: 'grow' }, label, hint && h('div', { class: 'faint' }, hint)), control)
    body = [h('div', { class: 'list agents' },
        row(tr('agents.plan'), tr('agents.planHint'), pick(tr('agents.plan'), agents.plan, [['auto', tr('agents.planAuto')], ['max', 'Max'], ['pro', 'Pro']], v => save({ plan: v }))),
        row(tr('agents.workers'), tr('agents.workersHint'), pick(tr('agents.workers'), agents.max_workers && String(agents.max_workers), ['1', '2', '3', '4'].map(n => [n, n]), v => save({ max_workers: v && +v }))),
        h('div', { class: 'section-head' }, tr('agents.roles')), h('p', { class: 'faint' }, tr('agents.rolesHint')),
        board.projects.map(p => row(flair(p.name) ?? p.name, null, pick(tr('agents.roleOf', { name: p.name }), agents.project_roles[p.name], roles, v => save({ project_roles: { [p.name]: v } })))),
        h('div', { class: 'section-head' }, tr('agents.models')), h('p', { class: 'faint' }, tr('agents.modelsHint')),
        Object.entries(ROLE_MODELS).map(([role, chain]) => row(role === 'moneyReview' ? tr('agents.review', { role: tr('role.money') }) : tr('role.' + role),
          `[${AGENT_TAGS.role[role === 'moneyReview' ? 'money' : role][0]}]`, h('span', { class: 'chain' }, chain.map(([m, e]) => `${MODEL_NAMES[m]} · ${tr('effort.' + e)}`).join(' → ')))),
        h('p', { class: 'faint' }, tr('agents.tagsHint'))),
      agents.updated_at && h('p', { class: 'faint' }, tr('agents.updated', { name: agents.updated_by || tr('someone'), when: when(agents.updated_at) }))]
  } else {
    const agent = S.newKind === 'agent'
    const name = h('input', { placeholder: tr(agent ? 'settings.agentName' : 'settings.username'), required: true, pattern: '[\\w.\\-]+', title: tr('settings.namePattern') })
    const email = h('input', { type: 'email', placeholder: tr('settings.email'), required: true }), password = h('input', { type: 'password', placeholder: tr('settings.password'), minlength: 8, required: true })
    const showKey = (n, key) => renderSettings(h('div', { class: 'keybox' }, icon('key-round'),
      h('div', { class: 'grow' }, h('div', { class: 'dim' }, tr('settings.keyShown', { name: n })), h('code', {}, key)), btn('copy', tr('settings.copyKey'), () => copy(key))))
    body = [keyNotice, h('div', { class: 'list' }, users.map(u => h('div', { class: 'item' },
      h('span', { class: 'who grow' }, avatar(u.name, u.kind), u.name, h('span', { class: 'faint' }, u.email || (u.has_key ? tr('settings.apiKey') : ''))),
      h('div', { class: 'actions' },
        btn('key-round', tr('settings.newKey'), attempt(async () => confirm(tr('settings.newKeyConfirm', { name: u.name })) && showKey(u.name, (await api('POST', `/users/${enc(u.name)}/key`)).key)), 'ghost icon sm'),
        u.name !== S.me.name && btn('trash-2', tr('settings.deleteUser'), act(() => confirm(tr('settings.deleteUserConfirm', { name: u.name })) && api('DELETE', '/users/' + enc(u.name))), 'ghost icon sm danger'))))),
      h('div', { class: 'tabs kind' }, ...[['agent', 'bot', tr('settings.agent')], ['human', 'user', tr('settings.human')]].map(([k, i, l]) =>
        h('button', { type: 'button', class: 'btn' + (S.newKind === k ? ' on' : ''), onclick: () => { S.newKind = k; renderSettings() } }, icon(i), l))),
      agent
        ? addForm(attempt(async () => showKey(name.value, (await api('POST', '/users', { kind: 'agent', name: name.value })).key)), name)
        : addForm(act(() => api('POST', '/users', { kind: 'human', name: name.value, email: email.value, password: password.value })), name, email, password)]
  }
  sdlg.replaceChildren(
    h('div', { class: 'dlg-top' }, h('div', { class: 'tabs' }, tab('columns', 'columns-3', tr('settings.columns')), tab('projects', 'folder-git-2', tr('settings.projects')), tab('people', 'users', tr('settings.people')), tab('agents', 'bot', tr('settings.agents'))),
      h('span', { class: 'grow' }), btn('x', tr('close'), () => sdlg.close())),
    h('div', { class: 'dlg-body' }, body,
      h('p', { class: 'faint footnote' }, tr('settings.footnote'), h('a', { href: '/api', target: '_blank' }, location.origin + '/api'))))
}
function copy(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => toast(tr('copy.done'), false), () => toast(tr('copy.failed')))
  const r = document.createRange(); r.selectNodeContents(sdlg.querySelector('.keybox code')); getSelection().removeAllRanges(); getSelection().addRange(r)
  toast(document.execCommand('copy') ? tr('copy.done') : tr('copy.manual'), false)
}

start()
