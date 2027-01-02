// The board builds the page: robots claim the page's own tickets, and a part with data-part="N" is painted once ticket N is in Done.
const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)]
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const COLS = ['To Do', 'In Progress', 'In Review', 'Done']
const TEXT = {
  bounce: 'Sent back to To do: button contrast was weak and you forgot the proof shot.',
  merged: 'All tickets done. The crew is kicking back on Done.',
  taken: '{name} claimed your ticket and moved it straight to In progress.',
  progress: '{done} of {total} tickets shipped'
}
const board = $('.board'), list = $('.tickets'), feed = $('.feed'), status = $('[role=status]')

/* ---- tickets ---- */
const cols = [[], [], [], []], tickets = []
function adopt(el, col) {
  const t = { el, col, id: tickets.length + 1, title: $('.title', el).textContent, parts: $$(`[data-part="${tickets.length + 1}"]`), by: null, held: false }
  tickets.push(t); cols[col].push(t); grip(t)
  return t
}
function layout() {
  const rows = +getComputedStyle(board).getPropertyValue('--rows')
  cols.forEach((stack, c) => {
    stack.forEach((t, i) => {
      if (t.held) return
      t.el.style.setProperty('--c', c); t.el.style.setProperty('--i', Math.min(i, rows - 1)); t.el.classList.toggle('deep', i >= rows)
      $('.col', t.el).textContent = COLS[c]
    })
    $$('.count')[c].textContent = stack.length
  })
  for (const t of tickets) t.parts.forEach(p => p.classList.toggle('done', t.col === 3))
  const done = cols[3].length, all = done === tickets.length
  $('.score').textContent = all ? TEXT.merged : TEXT.progress.replace('{done}', done).replace('{total}', tickets.length)
  $$('.bricks i').forEach((b, i) => b.classList.toggle('on', i < Math.floor(done / tickets.length * 10)))
}
/** Puts a ticket into a column: in Done the newest is at the bottom, and `next` makes it the next one to be taken. */
function put(t, col, next = col === 3) {
  cols[t.col].splice(cols[t.col].indexOf(t), 1)
  cols[col][next ? 'unshift' : 'push'](t)
  t.col = col; t.held = false
  if (!col) t.el.classList.remove('claimed')
  t.el.classList.remove('held', 'ride', 'flash'); void t.el.offsetWidth; t.el.classList.add('flash')
  layout()
}
function claim(t, name) {
  t.el.classList.add('claimed'); $('.who span', t.el).textContent = name; $('.who .face', t.el).className = 'face ' + name.toLowerCase()
}
function say(name, html, what, said) {
  const li = document.createElement('li')
  li.className = said ? 'new said' : 'new'
  li.innerHTML = `<i class="face ${name.toLowerCase()}"></i><span><b></b> ${html}</span><span class="what"></span>`
  $('b', li).textContent = name; $('.what', li).textContent = what
  feed.prepend(li); void li.offsetWidth; li.classList.remove('new')
  while (feed.children.length > 3) feed.lastChild.remove()
}
const moved = (who, t) => say(who, `moved <b>#${t.id}</b> to ${COLS[t.col]}`, t.title)

/* ---- drag a ticket, press it, or use the arrow keys ---- */
function step(t, col) {
  if (col < 0 || col > 3 || col === t.col) return layout()
  t.by = null; put(t, col, col === 0 || col === 3); moved('owner', t); wake()
  status.textContent = `#${t.id} ${COLS[col]}`
}
function grip(t) {
  const b = $('button', t.el)
  let from = null, dragged = false
  const end = e => {
    if (!from) return
    from = null
    if (!dragged) return
    t.el.classList.remove('drag'); t.held = false
    const r = board.getBoundingClientRect()
    step(t, e.type === 'pointercancel' ? t.col : Math.max(0, Math.min(3, Math.floor((e.clientX - r.left) / r.width * 4))))
  }
  b.addEventListener('pointerdown', e => { if (!e.button) { from = { x: e.clientX, y: e.clientY }; dragged = false } })
  b.addEventListener('pointermove', e => {
    if (!from) return
    if (!dragged) {
      if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 6) return
      const r = t.el.getBoundingClientRect(), o = board.getBoundingClientRect()
      from.dx = from.x - r.left + o.left; from.dy = from.y - r.top + o.top
      dragged = true; t.by = 'hand'; t.held = true; b.setPointerCapture(e.pointerId); t.el.classList.remove('held', 'ride'); t.el.classList.add('drag')
    }
    t.el.style.setProperty('--px', e.clientX - from.dx + 'px'); t.el.style.setProperty('--py', e.clientY - from.dy + 'px')
  })
  b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end)
  b.addEventListener('click', () => { if (!dragged) step(t, (t.col + 1) % 4); dragged = false })
  b.addEventListener('keydown', e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); step(t, t.col + d) } })
}

/* ---- robots: each lives in a generator that yields once per frame ---- */
let dt = 0
function* wait(s) { while ((s -= dt) > 0) yield }
function* walk(r, x, t) {
  while (Math.abs(x - r.x) > .004) {
    if (t && t.by !== r) return false
    const d = Math.sign(x - r.x)
    r.x += d * Math.min(1.15 * dt, Math.abs(x - r.x)); r.d = d
    r.f = (t?.held ? 4 : 0) + (Math.floor(r.beat += dt * 9) % 4)
    if (t?.held) t.el.style.setProperty('--c', (r.x - r.lane).toFixed(3))
    yield
  }
  r.f = 8; r.d = 1
  return !t || t.by === r
}
function* hop(r, x, y) {
  const a = { x: r.x, y: r.y }
  for (let k = 0; k < 1; k += dt * 1.7) {
    r.x = a.x + (x - a.x) * k; r.y = a.y + (y - a.y) * k + Math.sin(k * Math.PI) * .16; r.f = 5
    yield
  }
  r.x = x; r.y = y; r.f = y ? 9 : 8
}
/** Walks to a ticket, takes it down, carries it to a column and pushes it up. False when a visitor took it away. */
function* haul(r, t, to, next) {
  if (!(yield* walk(r, t.col + r.lane, t))) return false
  r.f = 4; t.held = true; t.el.classList.add('held'); t.el.classList.remove('deep', 'flash')
  const stack = cols[t.col]; stack.push(stack.splice(stack.indexOf(t), 1)[0]); layout()
  yield* wait(.4)
  if (t.by !== r) return false
  t.el.classList.add('ride')
  if (!(yield* walk(r, to + r.lane, t))) return false
  put(t, to, next); r.f = 10
  yield* wait(.4)
  return true
}
/** The next ticket of a column: a visitor's first, then the lowest number. */
const rank = t => t.id > 10 ? 0 : t.id, free = c => cols[c].filter(t => !t.by).sort((a, b) => rank(a) - rank(b))[0]
const allDone = () => cols[3].length === tickets.length
function* rest(r) {
  if (allDone() && !r.y) { yield* walk(r, 2.27 + r.seat * .335); yield* hop(r, 2.27 + r.seat * .335, 1) }
  if (!r.y) r.f = 8
  yield* wait(.3)
}
function* land(r) { if (r.y) yield* hop(r, r.x, 0) }
function* worker(r, mine, pause) {
  yield* wait(pause)
  for (;;) {
    const t = mine || free(1) || free(0)
    mine = null
    if (!t) { yield* rest(r); continue }
    t.by = r
    yield* land(r)
    if (t.col === 0) {
      if (!(yield* haul(r, t, 1, false))) continue
      claim(t, r.name)
      if (t.asked) { const s = TEXT.taken.replace('{name}', r.name); say(r.name, `moved <b>#${t.id}</b> to ${COLS[1]}`, s, true); status.textContent = s; t.asked = false } else moved(r.name, t)
    }
    for (let s = 1.3 + Math.random(); s > 0 && t.by === r; s -= dt) { r.f = s % .5 > .25 ? 10 : 8; yield }
    if (t.by !== r || !(yield* haul(r, t, 2, false))) continue
    if (t.id === 2 && !t.bounced) t.parts[0].classList.add('weak')
    t.by = null; moved(r.name, t)
  }
}
function* reviewer(r) {
  yield* wait(.5)
  for (;;) {
    const t = free(2)
    if (!t) { yield* rest(r); continue }
    t.by = r
    yield* land(r)
    if (!(yield* walk(r, 2 + r.lane, t))) continue
    yield* wait(t.id === 1 ? .1 : .8)
    const back = t.id === 2 && !t.bounced
    if (back) { t.bounced = true; say(r.name, `moved <b>#2</b> to ${COLS[0]}`, TEXT.bounce, true) }
    if (!(yield* haul(r, t, back ? 0 : 3, true))) continue
    t.by = null
    if (!back) say(r.name, `approved <b>#${t.id}</b>`, t.title)
  }
}

$$('.ticket').forEach((el, i) => adopt(el, [2, 1][i] ?? 0))
const robots = $$('.board .robot').map((el, i) => ({ el, name: ['Pip', 'Bram', 'Nori', 'Tuck'][i], x: +el.style.getPropertyValue('--x'), y: 0, f: 8, d: 1, beat: i, seat: i, lane: [0, -.24, .24, 0][i] }))
robots[1].x = -.1
robots.forEach((r, i) => { r.life = i === 3 ? reviewer(r) : worker(r, i ? null : tickets[1], [1.1, .4, 2.6][i]) })
tickets[1].by = robots[0]
const draw = r => { for (const k of 'xyfd') if (r['_' + k] !== r[k]) r.el.style.setProperty('--' + k, r['_' + k] = r[k]) }

let seen = false, last = 0
function frame(now) {
  if (!seen) return last = 0
  dt = last ? Math.min(.05, (now - last) / 1000) : 0; last = now
  for (const r of robots) { r.life.next(); draw(r) }
  requestAnimationFrame(frame)
}
function wake() { if (seen && !last && !calm) { last = performance.now(); requestAnimationFrame(frame) } }

/* ---- a ticket of your own ---- */
const ask = $('.ask')
ask.hidden = false
ask.addEventListener('submit', e => {
  e.preventDefault()
  const input = $('input', ask), title = input.value.trim()
  if (!title) return
  const el = tickets[0].el.cloneNode(true)
  el.className = 'ticket'; $('.title', el).textContent = title; $('.id', el).textContent = '#' + (tickets.length + 1)
  list.append(el)
  const t = adopt(el, 0)
  t.asked = true; put(t, 0, true); input.value = ''
  say('owner', `created <b>#${t.id}</b>`, title); wake()
})

/* ---- further down, a part is finished when it comes into view ---- */
function finish(t, part) {
  if (!seen) for (const x of tickets) if (x.id < t.id && x.col < 3) { x.by = null; put(x, 3) }
  if (t.col === 3) return
  t.by = 'page'
  const robot = robots[t.id % 4], over = part.matches('.block') ? null : $('.hang, .printer, .ways, .tray', part)
  const end = () => { claim(t, robot.name); t.by = null; put(t, 3) }
  if (!over) return end()
  const w = document.createElement('div')
  w.className = 'robot walker ' + robot.name.toLowerCase(); w.ariaHidden = true
  w.innerHTML = `<span class="tile">#${t.id}</span>`
  part.append(w)
  part.classList.add('done')
  w.animate([{ transform: 'none' }, { transform: `translateX(${part.clientWidth}px)` }], 1500).onfinish = () => { w.remove(); end() }
}

if (calm) {
  ;[[3, 3], [0, 3], [1, 3], [2, 2], [3, 1], [4, 1]].slice(1).forEach(([i, c]) => put(tickets[i], c))
  robots.forEach((r, i) => Object.assign(r, { x: [1, .2, 2, 3][i], f: [10, 8, 8, 9][i] }) && draw(r))
  tickets.forEach(t => t.parts.forEach(p => p.classList.add('done')))
} else {
  const crew = () => setTimeout(() => document.documentElement.classList.add('crew'), 150)
  document.readyState === 'complete' ? crew() : addEventListener('load', crew)
  layout()
  const arrive = new IntersectionObserver(es => es.forEach(e => {
    const t = tickets[e.target.dataset.part - 1]
    if (e.isIntersecting && t.id > 2) finish(t, e.target)
  }), { rootMargin: '0px 0px -30% 0px' })
  $$('[data-part]').forEach(p => arrive.observe(p))
  let at = 0
  const twins = $$('.twins i'), slide = () => twins.forEach((i, k) => setTimeout(() => { i.style.setProperty('--at', at); i.classList.remove('glow'); void i.offsetWidth; i.classList.add('glow') }, k * 90))
  let timer
  new IntersectionObserver(([e]) => { clearInterval(timer); if (e.isIntersecting) timer = setInterval(() => { if (!document.hidden) { at = (at + 1) % 4; slide() } }, 1500) }).observe($('.twins'))
}
new IntersectionObserver(([e]) => {
  seen = e.isIntersecting; document.documentElement.classList.toggle('scrolled', !seen); wake()
}, { rootMargin: '-70px 0px 0px' }).observe(board)
addEventListener('resize', layout)

/* ---- two agents run for one ticket ---- */
const race = $('.race'), runners = $$('.robot', race), prize = $('.tile', race), lost = $('code', race)
prize.addEventListener('click', () => {
  runners.forEach(r => { r.style.transition = 'none'; r.style.setProperty('--x', 0); r.style.setProperty('--f', 0) })
  prize.classList.add('free'); lost.classList.add('off'); void race.offsetWidth
  const beat = setInterval(() => runners.forEach(r => r.style.setProperty('--f', (+r.style.getPropertyValue('--f') + 1) % 4)), 110)
  runners.forEach(r => { r.style.transition = ''; r.style.setProperty('--x', 1) })
  setTimeout(() => { clearInterval(beat); runners[0].style.setProperty('--f', 4); runners[1].style.setProperty('--f', 8); prize.classList.remove('free'); lost.classList.remove('off') }, calm ? 0 : 900)
})

/* ---- a filter is all it takes to focus ---- */
const flairs = $$('.flairs button')
flairs.forEach((b, i) => b.addEventListener('click', () => {
  const on = b.ariaPressed !== 'true'
  flairs.forEach(x => { x.ariaPressed = on && x === b })
  $$('.pile i').forEach(x => x.classList.toggle('out', on && +x.dataset.p !== i))
}))

/* ---- copy a command ---- */
$$('.copy').forEach(b => {
  b.hidden = !navigator.clipboard
  b.addEventListener('click', async () => {
    await navigator.clipboard.writeText($('pre', b.parentElement).textContent)
    b.classList.add('ok'); status.textContent = 'Copied'; setTimeout(() => b.classList.remove('ok'), 1500)
  })
})

/* ---- the film: a poster (loaded when it gets near) with a play button, then native controls, and back to the poster when it ends ---- */
const film = $('#film-video'), play = $('.play')
play.hidden = false
new IntersectionObserver(([e], io) => { if (e.isIntersecting) { film.poster = film.dataset.poster; io.disconnect() } }, { rootMargin: '600px' }).observe(film)
play.addEventListener('click', () => { film.controls = true; play.hidden = true; film.play() })
film.addEventListener('ended', () => { film.controls = false; play.hidden = false; film.load() })
