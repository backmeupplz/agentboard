import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

// Real frontend, isolated API fixtures: no production credentials or mutations.
const publicFile = name => readFile(new URL('../public/' + name, import.meta.url), 'utf8')
const project = 'A very long project name that must remain readable'
const user = 'AnAgentWithAnUnbrokenNameThatMustNotWidenTheColumn'
const title = 'Keep long ticket titles readable while multiple columns remain visible ' + 'UnbrokenTitle'.repeat(12)
const columns = ['To Do', 'In Progress', 'In Review', 'Done'].map((name, i) => ({ name, slug: ['to-do', 'in-progress', 'in-review', 'done'][i], count: i === 1 ? 1 : 0 }))

const projects = [project, 'Radiant', 'todorant', 'abs+', 'plainwallet', 'quilcast', 'jev']
const colors = ['#7c8cff', '#e0a030', '#3fb37f', '#6e7cff', '#d4537e', '#36a3d9', '#e5533d']
const ticket42 = { id: 42, title, column: 'in-progress', project, projects: [project, 'Radiant'], assignee: user, assignee_id: 7, position: 0 }

async function board(page, list = [ticket42]) {
  const tickets = new Map(list.map(t => [t.id, { ...t, updated_at: new Date().toISOString() }]))
  const agents = { plan: null, max_workers: null, project_roles: {}, updated_by: null, updated_at: null }
  await page.route('http://board.test/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, one = /^\/api\/tickets\/(\d+)$/.exec(path)
    if (path === '/api/me') return route.fulfill({ json: { id: 7, name: user } })
    if (path === '/api/board') return route.fulfill({ json: { columns, projects: projects.map((name, i) => ({ name, color: colors[i] })), users: [{ id: 7, name: user, kind: 'agent' }] } })
    if (path === '/api/events') return route.fulfill({ json: list.flatMap(t => (t.events ?? []).map(e => ({ ...e, ticket_id: t.id, ticket_title: t.title }))) })
    if (path === '/api/users') return route.fulfill({ json: [] })
    if (path === '/api/agent-settings') {
      if (route.request().method() === 'PATCH') {
        const { project_roles, ...rest } = route.request().postDataJSON()
        Object.assign(agents, rest, { updated_by: 'owner', updated_at: new Date().toISOString() }); Object.assign(agents.project_roles, project_roles)
      }
      return route.fulfill({ json: agents })
    }
    if (path === '/api/tickets') return route.fulfill({ json: [...tickets.values()].filter(t => t.column === url.searchParams.get('column')) })
    if (one) {
      const t = tickets.get(+one[1])
      if (route.request().method() === 'PATCH') Object.assign(t, route.request().postDataJSON())
      return route.fulfill({ json: { body: '', links: [], events: [], created_by: user, created_at: t.updated_at, ...t } })
    }
    // The fixture stream ends at once; a long retry stops EventSource from reconnecting and re-rendering the board mid-test.
    if (path === '/api/stream') return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 3600000\n: fixture\n\n' })
    if (path === '/vendor/markdown-it.mjs') return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs', import.meta.url), 'utf8') })
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (['index.html', 'app.js', 'theme.js', 'i18n.js', 'style.css', 'icons.svg'].includes(file)) return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html', body: await publicFile(file) })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('http://board.test/')
  await expect(page.locator('.col')).toHaveCount(4)
  // Reveal the populated lane so lazy loading works even on phone viewports.
  await page.locator('.col').nth(1).scrollIntoViewIfNeeded()
  await expect(page.locator('.card')).toHaveCount(list.length)
}

for (const width of [320, 390, 640, 720, 721, 850, 1024, 1920]) {
  test('bounded columns, readable content and board scrolling at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await board(page)
    await page.locator('.col').first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('board.png') })
    const layout = await page.evaluate(() => {
      const board = document.querySelector('#board'), col = document.querySelector('.col'), cards = document.querySelectorAll('.cards'), card = document.querySelector('.card')
      return { widths: [...document.querySelectorAll('.col')].map(c => c.getBoundingClientRect().width), boardWidth: board.clientWidth, scrollWidth: board.scrollWidth, pageWidth: document.documentElement.scrollWidth,
        cardOverflow: card.scrollWidth > card.clientWidth, laneOverflow: [...cards].some(c => c.scrollWidth > c.clientWidth),
        titleHeight: card.querySelector('.title').getBoundingClientRect().height,
        empty: getComputedStyle(cards[0], '::before').content,
        controls: [...document.querySelectorAll('header button, header select, header input')].map(e => ({ left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right })),
        headerCount: col.querySelector('.count').textContent }
    })
    for (const lane of layout.widths) {
      expect(lane).toBeGreaterThanOrEqual(260)
      expect(lane).toBeLessThanOrEqual(300)
      expect(lane).toBe(layout.widths[0])
    }
    expect(layout.pageWidth).toBe(width)
    expect(layout.cardOverflow).toBe(false)
    expect(layout.laneOverflow).toBe(false)
    expect(layout.titleHeight).toBeGreaterThan(40)
    expect(layout.empty).toContain('Nothing here')
    expect(layout.headerCount).toBe('0')
    for (const control of layout.controls) { expect(control.left).toBeGreaterThanOrEqual(0); expect(control.right).toBeLessThanOrEqual(width) }
    if (width >= 640) expect(layout.boardWidth / (layout.widths[0] + 12)).toBeGreaterThanOrEqual(2)
    const scroll = await page.locator('#board').evaluate(e => { e.scrollLeft = e.scrollWidth; return e.scrollLeft })
    if (layout.scrollWidth > layout.boardWidth) expect(scroll).toBeGreaterThan(0)
    await page.locator('.col').first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('board.png') })
  })
}

test('dragging a card into an empty lane still updates its column', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await board(page)
  await page.locator('.card').dragTo(page.locator('.cards').first())
  await expect(page.locator('.col').first().locator('.card')).toHaveCount(1)
  await expect(page.locator('.col').nth(1).locator('.card')).toHaveCount(0)
  await expect(page.locator('.card .assignment-cue')).toHaveText('Assigned to you')
})

test('theme toggle changes the page on the first click and cycles back to the OS theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await board(page)
  const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('theme') || '', document.querySelector('#btn-theme').title])
  expect(await theme()).toEqual(['light', '', 'Theme: system'])
  for (const want of [['dark', 'dark', 'Theme: dark'], ['light', 'light', 'Theme: light'], ['light', '', 'Theme: system']]) {
    await page.locator('#btn-theme').click()
    expect(await theme()).toEqual(want)
  }
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(async () => (await theme())[0]).toBe('dark')
})

for (const width of [320, 1024]) {
  test('the ticket dialog shows every project without overflow at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await board(page)
    await page.locator('.card').click()
    const picker = page.locator('#ticket .projects')
    await expect(picker.locator('.flair')).toHaveText([project, 'Radiant'])
    const fits = await page.evaluate(() => { const p = document.querySelector('#ticket .projects'); return { picker: p.scrollWidth <= p.clientWidth, page: document.documentElement.scrollWidth } })
    expect(fits).toEqual({ picker: true, page: width })
    await picker.getByRole('button', { name: 'Remove Radiant' }).click()
    await expect(picker.locator('.flair')).toHaveText([project])
    await picker.getByRole('combobox', { name: 'Add a project' }).selectOption('Radiant')
    await expect(picker.locator('.flair')).toHaveText([project, 'Radiant'])
  })
}

// 1, 3 and 6 projects on the narrowest lane and on phones: the number and the chips share the first row and wrap
// across the whole card; the age sits bottom right in the footer, after the assignee or on its own.
const many = [1, 3, 6].map((n, i) => ({ ...ticket42, id: 50 + i, title: n + ' projects', project: projects[1], projects: projects.slice(1, 1 + n) }))
many.push({ ...ticket42, id: 60, title: 'Six projects with the long one', projects: projects.slice(0, 6) })
many.push({ ...ticket42, id: 61, title: 'Nobody on it', assignee: null, assignee_id: null, projects: projects.slice(1, 4) })
for (const width of [320, 390, 1400]) {
  test('cards: chips wrap across the first row and the age sits bottom right with 1, 3 and 6 projects at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1100 })
    await board(page, many)
    await page.screenshot({ path: info.outputPath('cards.png') })
    const cards = await page.locator('.card').evaluateAll(els => els.map(c => {
      const r = e => e.getBoundingClientRect(), meta = r(c.querySelector('.meta')), id = r(c.querySelector('.meta > .id'))
      const chips = [...c.querySelectorAll('.meta > .flair')].map(r), foot = c.querySelector('.card-foot'), age = r(foot.querySelector('time'))
      const rows = [...new Set(chips.map(ch => Math.round(ch.top)))]
      return { n: chips.length, rows: rows.length, firstChipTop: chips[0].top, idTop: id.top, idHeight: id.height,
        firstChipFitsBesideId: chips[0].width <= meta.width - id.width - 6,
        wrappedStartLeft: chips.filter(ch => Math.round(ch.top) !== rows[0]).every(ch => ch.left >= meta.left - 0.5) &&
          rows.slice(1).every(top => Math.abs(Math.min(...chips.filter(ch => Math.round(ch.top) === top).map(ch => ch.left)) - meta.left) < 1.5),
        chipsInside: chips.every(ch => ch.left >= meta.left - 0.5 && ch.right <= meta.right + 0.5),
        ageRight: Math.abs(age.right - r(foot).right) < 1.5, ageBelowTitle: age.top >= r(c.querySelector('.title')).bottom,
        assigneeLeft: !foot.querySelector('.who') || Math.abs(r(foot.querySelector('.who')).left - r(foot).left) < 1.5,
        cardFits: c.scrollWidth <= c.clientWidth }
    }))
    expect(cards.map(c => c.n).sort((a, b) => a - b)).toEqual([1, 3, 3, 6, 6])
    for (const c of cards) {
      // The number and the first chip share a row, unless that chip is too long to fit beside it (then it starts the next row).
      if (c.firstChipFitsBesideId) expect(Math.abs(c.firstChipTop - c.idTop)).toBeLessThan(c.idHeight)
      expect(c).toMatchObject({ wrappedStartLeft: true, chipsInside: true, ageRight: true, ageBelowTitle: true, assigneeLeft: true, cardFits: true })
    }
    if (width <= 390) expect(Math.max(...cards.map(c => c.rows))).toBeGreaterThan(1) // the six-chip cards really wrap here
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  })
}

test('the ticket dialog fits six projects on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 })
  await board(page, many)
  await page.locator('.card', { hasText: 'Six projects with the long one' }).click()
  const picker = page.locator('#ticket .projects')
  await expect(picker.locator('.flair')).toHaveCount(6)
  expect(await picker.evaluate(p => p.scrollWidth <= p.clientWidth)).toBe(true)
})

for (const width of [320, 1024]) {
  test('language picker switches the live board to Russian and back at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await board(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('#btn-lang')).toHaveText('EN')
    await page.locator('#btn-lang').click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(page.locator('#btn-lang')).toHaveText('RU')
    await expect(page.locator('#btn-new')).toHaveText('Создать')
    await expect(page.locator('#f-q')).toHaveAttribute('placeholder', 'Поиск или #id')
    await expect(page.locator('#f-assignee option').first()).toHaveText('Все исполнители')
    await expect(page.locator('.card')).toHaveCount(1)
    await expect(page.locator('.card .assignment-cue')).toHaveText('Назначен вам')
    await expect(page.locator('.card time')).toHaveText('только что')
    await page.screenshot({ path: info.outputPath('board-ru.png') })
    const layout = await page.evaluate(() => ({
      empty: getComputedStyle(document.querySelector('.cards'), '::before').content, pageWidth: document.documentElement.scrollWidth,
      controls: [...document.querySelectorAll('header button, header select, header input')].map(e => ({ left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right })) }))
    expect(layout.empty).toContain('Пусто')
    expect(layout.pageWidth).toBe(width)
    for (const control of layout.controls) { expect(control.left).toBeGreaterThanOrEqual(0); expect(control.right).toBeLessThanOrEqual(width) }
    // Default columns are shown in the chosen language (by slug); the ticket dialog follows.
    await expect(page.locator('.col-head').nth(1)).toContainText('В работе')
    await page.locator('.card').click()
    await expect(page.locator('#ticket .section-head').first()).toContainText('Описание')
    await expect(page.locator('#ticket .pill')).toHaveText('В работе')
    await expect(page.locator('#ticket select[name="column"] option:checked')).toHaveText('В работе')
    await page.locator('#ticket .dlg-top button[title="Закрыть"]').click()
    await expect(page).toHaveURL('http://board.test/') // the close event has cleared #42, so the reload lands on the board
    // The choice is remembered per browser.
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(page.locator('#btn-new')).toHaveText('Создать')
    await page.locator('#btn-lang').click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('#btn-new')).toHaveText('New')
  })
}

const longTicket = { ...ticket42, links: ['https://github.com/owner/repo/pull/78'], body: 'A description line.\n\n'.repeat(60) + '| a | b |\n|---|---|\n| ' + 'x'.repeat(80) + ' | ' + 'y'.repeat(80) + ' |',
  events: [{ id: 1, type: 'comment', user, user_kind: 'agent', body: 'A comment', created_at: new Date().toISOString() }] }
for (const width of [320, 390]) {
  test('the ticket dialog is comfortable on a phone at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 })
    await board(page, [longTicket])
    await page.locator('.card').click()
    const dlg = page.locator('#ticket'), close = dlg.locator('.dlg-top').getByRole('button', { name: 'Close' }), del = dlg.getByRole('button', { name: 'Delete ticket' })
    await expect(close).toBeInViewport()
    await page.screenshot({ path: info.outputPath('ticket-top.png') })
    expect(await dlg.evaluate(d => { const r = d.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] })).toEqual([0, 0, width, 700])
    // The top bar holds History, To the latest comments and Close; Delete is at the very end.
    expect(await dlg.locator('.dlg-top button:visible').evaluateAll(els => els.map(e => e.ariaLabel))).toEqual(['History', 'To the latest comments', 'Close'])
    await expect(del).not.toBeInViewport()
    // The whole title is readable, and no field is small enough for iOS to zoom into.
    expect(await dlg.locator('.title-input').evaluate(e => e.scrollHeight <= e.clientHeight + 1 && e.clientHeight > 40)).toBe(true)
    await dlg.getByRole('button', { name: 'Edit description' }).click()
    const sizes = await dlg.locator('input:not([hidden]), select, textarea').evaluateAll(els => els.map(e => parseFloat(getComputedStyle(e).fontSize)))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
    const targets = await dlg.locator('button:visible').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => Math.min(r.width, r.height)))
    expect(Math.min(...targets)).toBeGreaterThanOrEqual(44)
    await dlg.getByRole('button', { name: 'Cancel' }).click()
    // Only up and down: nothing sticks out sideways, and Close stays on screen at the bottom.
    const scroll = await dlg.evaluate(d => { d.scrollLeft = 999; d.scrollTop = d.scrollHeight; return { left: d.scrollLeft, top: d.scrollTop, fits: d.scrollWidth <= d.clientWidth } })
    expect(scroll).toMatchObject({ left: 0, fits: true }); expect(scroll.top).toBeGreaterThan(0)
    await expect(del).toBeInViewport()
    await expect(close).toBeInViewport()
    await page.screenshot({ path: info.outputPath('ticket-bottom.png') })
    await close.click()
    await expect(dlg).not.toBeVisible()
  })
}

test('the ticket title saves one line on Enter and delete asks first', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await board(page, [longTicket])
  await page.locator('.card').click()
  await page.screenshot({ path: info.outputPath('ticket-desktop.png') })
  const title = page.locator('#ticket .title-input')
  await title.fill('Two\nlines')
  const saved = page.waitForRequest(r => r.method() === 'PATCH')
  await title.press('Enter')
  expect((await saved).postDataJSON()).toEqual({ title: 'Two lines' })
  await expect(title).toHaveValue('Two lines')
  let deleted = false, asked = ''
  page.on('request', r => { deleted ||= r.method() === 'DELETE' })
  page.on('dialog', d => { asked = d.message(); d.dismiss() })
  await page.locator('#ticket').getByRole('button', { name: 'Delete ticket' }).click()
  expect(asked).toContain('#42')
  expect(deleted).toBe(false)
})

test('the new ticket dialog fits a phone', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await board(page)
  await page.locator('#btn-new').click()
  await page.screenshot({ path: info.outputPath('new.png') })
  expect(await page.locator('#ticket').evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true)
  await expect(page.locator('#ticket').getByRole('button', { name: 'Create' })).toBeInViewport()
})

test('a tap on the blank space of a full-screen dialog keeps the draft, a click on the backdrop closes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await board(page)
  await page.locator('#btn-new').click()
  const dlg = page.locator('#ticket'), title = dlg.locator('.title-input')
  await title.fill('Draft')
  expect(await page.evaluate(() => document.elementFromPoint(195, 820).id)).toBe('ticket') // really blank there
  await page.mouse.click(195, 820)
  await expect(dlg).toBeVisible()
  await expect(title).toHaveValue('Draft')
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.mouse.click(5, 5)
  await expect(dlg).not.toBeVisible()
})

test('a realtime update keeps the scroll position and the comment draft', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await board(page, [longTicket])
  await page.locator('.card').click()
  const dlg = page.locator('#ticket'), draft = dlg.locator('.composer textarea')
  await draft.fill('Half a comment')
  const [before, after] = await dlg.evaluate(async d => {
    d.style.overflowAnchor = 'none' // like browsers without scroll anchoring
    d.scrollTop = d.scrollHeight
    const before = d.scrollTop
    await d.refresh()
    return [before, d.scrollTop]
  })
  expect(before).toBeGreaterThan(0)
  expect(after).toBe(before)
  await expect(draft).toHaveValue('Half a comment')
})

const at = '2026-12-04T10:24:23.692Z'
const busyTicket = { ...longTicket, events: [
  { id: 1, type: 'created', user, user_kind: 'agent', body: '', changes: [{ field: 'project', from: [], to: ['Radiant'] }], created_at: at },
  { id: 2, type: 'edited', user, user_kind: 'agent', body: 'project', changes: null, created_at: at },
  ...Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, type: 'comment', user, user_kind: 'agent', body: 'Long comment\n\n'.repeat(20), created_at: at })),
  { id: 30, type: 'edited', user: 'owner', user_kind: 'human', body: 'title, links, project', created_at: at, changes: [
    { field: 'title', from: 'Old' + 'x'.repeat(200), to: 'New title' }, { field: 'links', from: [], to: ['https://example.com/' + 'y'.repeat(200)] }, { field: 'project', from: ['testidea'], to: [] }] },
] }
for (const width of [320, 390, 1200]) {
  test('one tap from the top of a long ticket shows who changed what and when at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 })
    await board(page, [busyTicket])
    await page.locator('.card').click()
    const dlg = page.locator('#ticket'), rows = dlg.locator('.timeline > *')
    await expect(rows).toHaveCount(15)
    await dlg.locator('.dlg-top').getByRole('button', { name: 'History' }).click()
    await expect(rows).toHaveCount(3) // no comments, newest first
    await expect(rows.first()).toBeInViewport()
    await expect(rows.first()).toContainText('project: testidea → No project')
    await expect(rows.first().locator('time')).toContainText('2026') // a real date: a phone has no tooltip
    expect((await rows.first().locator('> b').boundingBox()).height).toBeLessThan(30) // a long change does not squeeze the name
    await expect(rows.nth(1)).toContainText('edited project')
    await expect(rows.nth(2)).toContainText('created, project: Radiant')
    await page.screenshot({ path: info.outputPath('history.png') })
    expect(await dlg.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true)
    // The section starts below the sticky bar and its context line, not under them.
    expect(await dlg.evaluate(d => d.querySelector('.activity-head').getBoundingClientRect().top >= d.querySelector('.context').getBoundingClientRect().bottom)).toBe(true)
    await dlg.evaluate(d => d.refresh()) // a realtime update keeps the chosen view
    await expect(rows).toHaveCount(3)
    await dlg.locator('.activity-head').getByRole('button', { name: 'All' }).click()
    await expect(rows).toHaveCount(15)
  })
}

for (const width of [320, 390, 1200]) {
  test('agent settings save and fit at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 })
    await page.addInitScript(() => localStorage.setItem('lang', 'ru'))
    await board(page)
    await page.locator('#btn-settings').click()
    const dlg = page.locator('#settings')
    await dlg.getByRole('button', { name: 'Агенты' }).click()
    await expect(dlg.getByRole('note')).toHaveCount(0)
    const save = async (label, value) => {
      const sent = page.waitForRequest(r => r.method() === 'PATCH')
      await dlg.getByLabel(label).selectOption(value)
      const body = (await sent).postDataJSON()
      await expect(dlg.getByLabel(label)).toHaveValue(value)
      return body
    }
    expect(await save('Тариф Claude', 'pro')).toEqual({ plan: 'pro' })
    expect(await save('Воркеров одновременно', '2')).toEqual({ max_workers: 2 })
    expect(await save('Роль для Radiant', 'money')).toEqual({ project_roles: { Radiant: 'money' } })
    expect(await save('Тариф Claude', '')).toEqual({ plan: null })
    await expect(dlg).toContainText('Последнее изменение: owner')
    expect(await dlg.evaluate(d => Math.min(...[...d.querySelectorAll('.agents .item > .grow')].map(e => e.getBoundingClientRect().width)))).toBeGreaterThan(60)
    await page.screenshot({ path: info.outputPath('agents.png') })
    expect(await dlg.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true)
    await expect(dlg.getByRole('button', { name: 'Закрыть' })).toBeInViewport()
  })
}

for (const width of [320, 1200]) {
  test('role, model and effort pickers write their tag into the title at ' + width + 'px', async ({ page }, info) => {
    test.setTimeout(60_000) // many saves, some of them slowed down on purpose
    await page.setViewportSize({ width, height: 800 })
    await page.addInitScript(() => localStorage.setItem('lang', 'ru'))
    await board(page, [{ ...ticket42, title: '[opus] Fix stops' }])
    await page.locator('.card').click()
    const dlg = page.locator('#ticket')
    const pick = async (label, value) => {
      const sent = page.waitForRequest(r => r.method() === 'PATCH')
      await dlg.getByRole('combobox', { name: label, exact: true }).selectOption(value)
      return (await sent).postDataJSON()
    }
    await expect(dlg.getByRole('combobox', { name: 'Модель', exact: true })).toHaveValue('opus')
    expect(await pick('Модель', 'fable')).toEqual({ title: '[fable] Fix stops' })
    await expect(dlg.locator('.title-input')).toHaveValue('[fable] Fix stops')
    expect(await pick('Глубина', 'max')).toEqual({ title: '[max] [fable] Fix stops' })
    expect(await pick('Роль', 'money')).toEqual({ title: '[деньги] [max] [fable] Fix stops' })
    expect(await pick('Модель', '')).toEqual({ title: '[деньги] [max] Fix stops' })
    await expect(dlg.getByRole('combobox', { name: 'Модель', exact: true })).toHaveValue('')
    await expect(dlg.getByRole('combobox', { name: 'Глубина', exact: true })).toHaveValue('max')
    // Two quick picks, the second before the first is saved: both tags end up in the title.
    await page.route('http://board.test/api/tickets/42', async r => { if (r.request().method() === 'PATCH') await new Promise(ok => setTimeout(ok, 400)); await r.fallback() })
    await dlg.getByRole('combobox', { name: 'Модель', exact: true }).selectOption('sonnet')
    await dlg.getByRole('combobox', { name: 'Глубина', exact: true }).selectOption('low')
    await expect(dlg.locator('.title-input')).toHaveValue('[low] [sonnet] [деньги] Fix stops')
    // A saved title edit is where the next pick starts, even with no realtime update in between.
    await dlg.locator('.title-input').fill('[low] [sonnet] [деньги] Fix all the stops')
    await dlg.locator('.title-input').press('Enter')
    await expect.poll(() => page.evaluate(() => document.querySelector('#ticket .title-input').value)).toBe('[low] [sonnet] [деньги] Fix all the stops')
    expect(await pick('Модель', 'fable')).toEqual({ title: '[fable] [low] [деньги] Fix all the stops' })
    await expect(dlg.locator('.title-input')).toHaveValue('[fable] [low] [деньги] Fix all the stops') // saved: nothing in flight
    // A title edit made while a pick is still saving keeps the picked tag. The pick's save is held until the edit is done.
    let release
    const held = new Promise(ok => { release = ok })
    const hold = async r => { if (r.request().method() === 'PATCH') await held; await r.fallback() }
    await page.route('http://board.test/api/tickets/42', hold)
    const picked = page.waitForRequest(r => r.method() === 'PATCH')
    await dlg.getByRole('combobox', { name: 'Модель', exact: true }).selectOption('opus')
    await picked
    await dlg.locator('.title-input').fill('[fable] [low] [деньги] Fix every stop')
    await dlg.locator('.title-input').press('Enter')
    release()
    await page.unroute('http://board.test/api/tickets/42', hold)
    await expect(dlg.locator('.title-input')).toHaveValue('[opus] [low] [деньги] Fix every stop')
    await expect(dlg.getByRole('combobox', { name: 'Модель', exact: true })).toHaveValue('opus')
    // A pick the board refuses puts the picker back to what the title says.
    await dlg.locator('.title-input').fill('[haiku]')
    await dlg.locator('.title-input').press('Enter')
    await dlg.getByRole('combobox', { name: 'Модель', exact: true }).selectOption('')
    await expect(page.locator('.toast').last()).toContainText('Укажите заголовок')
    await expect(dlg.getByRole('combobox', { name: 'Модель', exact: true })).toHaveValue('haiku')
    // On a phone the pickers come with the other fields, before the activity.
    if (width < 721) expect(await dlg.evaluate(d => d.querySelector('label.field:has(select[name=model])').getBoundingClientRect().top < d.querySelector('.activity-head').getBoundingClientRect().top)).toBe(true)
    await page.screenshot({ path: info.outputPath('pickers.png') })
    expect(await dlg.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true)
  })
}

test('long old and new values do not widen the activity panel', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await board(page, [busyTicket])
  await page.locator('#btn-activity').click()
  await expect(page.locator('#feed')).toContainText('testidea → No project')
  expect(await page.locator('#feed').evaluate(f => f.scrollWidth <= f.clientWidth)).toBe(true)
})

for (const width of [320, 390, 1200]) {
  test('a long ticket: one tap to the comment box, the project stays visible, one tap back up at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 })
    await board(page, [{ ...busyTicket, projects: ['Radiant'] }])
    await page.locator('.card').click()
    const dlg = page.locator('#ticket'), context = dlg.locator('.context'), box = dlg.locator('.ticket-main > .composer')
    await expect(context).toBeHidden() // the title and the projects are on screen
    await expect(dlg.locator('.ticket-projects .flair')).toBeInViewport()
    await expect(box).not.toBeInViewport()
    await dlg.getByRole('button', { name: 'To the latest comments' }).click()
    await expect(box.getByRole('button', { name: 'Comment' })).toBeInViewport({ ratio: 1 })
    await expect(context).toContainText('Radiant')
    await expect(context).toContainText(title)
    await page.screenshot({ path: info.outputPath('context.png') })
    expect(await dlg.evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true)
    expect(await dlg.locator('.dlg-top').evaluate(b => [...b.children].every(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth }))).toBe(true)
    await box.locator('textarea').fill('Draft')
    await context.click()
    await expect(dlg.locator('.title-input')).toBeInViewport()
    await expect(context).toBeHidden()
    await expect(box.locator('textarea')).toHaveValue('Draft')
    // From the history view it shows the comments again.
    await dlg.locator('.dlg-top').getByRole('button', { name: 'History' }).click()
    await dlg.getByRole('button', { name: 'To the latest comments' }).click()
    await expect(dlg.locator('.timeline > *')).toHaveCount(15)
    await expect(box.getByRole('button', { name: 'Comment' })).toBeInViewport({ ratio: 1 })
  })
}

test('the jump to the comment box survives images that load after it, until the reader scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  const shots = [1, 2, 3].map(i => ({ id: 40 + i, type: 'comment', user, user_kind: 'agent', body: `![shot](/files/${i}.svg)`, created_at: at }))
  await board(page, [{ ...busyTicket, events: [...busyTicket.events, ...shots] }])
  // The catch-all fixture route was added later and would answer first.
  await page.route('http://board.test/files/*.svg', async route => {
    await new Promise(r => setTimeout(r, 300))
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"/>' })
  })
  await page.locator('.card').click()
  const dlg = page.locator('#ticket')
  await dlg.evaluate(d => { d.style.overflowAnchor = 'none' }) // like browsers without scroll anchoring
  await dlg.getByRole('button', { name: 'To the latest comments' }).click()
  await expect.poll(() => dlg.locator('.timeline img').evaluateAll(els => els.every(e => e.complete && e.naturalHeight > 0))).toBe(true)
  await expect(dlg.locator('.ticket-main > .composer').getByRole('button', { name: 'Comment' })).toBeInViewport({ ratio: 1 })
  // Once the reader scrolls, nothing pulls them back.
  await page.mouse.move(200, 400); await page.mouse.wheel(0, -600)
  await expect.poll(() => dlg.evaluate(d => d.scrollHeight - d.clientHeight - d.scrollTop)).toBeGreaterThan(400)
  const top = await dlg.evaluate(async d => {
    d.querySelector('.timeline').append(Object.assign(document.createElement('p'), { textContent: 'late' }))
    const top = d.scrollTop; await new Promise(r => setTimeout(r, 200)); return [top, d.scrollTop]
  })
  expect(top[1]).toBe(top[0])
})
