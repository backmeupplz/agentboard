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

// Another board, with its own columns; only used when a test passes boards.
const opsColumns = [{ name: 'Triage', slug: 'triage', count: 1 }, { name: 'Doing', slug: 'doing', count: 0 }]

// The app's own files, and the public health check that tells it its version.
async function serve(route, path) {
  if (path === '/api/health') return route.fulfill({ json: { ok: true, version: '9.9.9' } })
  if (path === '/vendor/markdown-it.mjs') return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs', import.meta.url), 'utf8') })
  const file = path === '/' ? 'index.html' : path.slice(1)
  if (['index.html', 'app.js', 'feedback.js', 'theme.js', 'style.css', 'icons.svg'].includes(file)) return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'text/html', body: await publicFile(file) })
  return route.fulfill({ status: 404, body: '' })
}

async function board(page, list = [ticket42], boards = [{ name: 'main' }]) {
  const tickets = new Map(list.map(t => [t.id, { ...t, updated_at: new Date().toISOString() }]))
  await page.route('http://board.test/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, one = /^\/api\/tickets\/(\d+)$/.exec(path), on = url.searchParams.get('board') ?? ''
    if (path === '/api/me') return route.fulfill({ json: { id: 7, name: user } })
    if (path === '/api/boards') return route.fulfill({ json: boards })
    if (path === '/api/users') return route.fulfill({ json: [{ id: 7, name: user, kind: 'agent', has_key: true }] })
    if (path === '/api/board') return route.fulfill({ json: { columns: on ? opsColumns : columns, projects: projects.map((name, i) => ({ name, color: colors[i] })), users: [{ id: 7, name: user, kind: 'agent' }] } })
    if (path === '/api/tickets') return route.fulfill({ json: [...tickets.values()].filter(t => t.column === url.searchParams.get('column') && (t.board ?? '') === on) })
    if (one) {
      const t = tickets.get(+one[1])
      if (route.request().method() === 'PATCH') Object.assign(t, route.request().postDataJSON())
      return route.fulfill({ json: { body: '', links: [], events: [], created_by: user, created_at: t.updated_at, ...t } })
    }
    // The fixture stream ends at once; a long retry stops EventSource from reconnecting and re-rendering the board mid-test.
    if (path === '/api/stream') return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 3600000\n: fixture\n\n' })
    return serve(route, path)
  })
  await page.goto('http://board.test/')
  await expect(page.locator('.col')).toHaveCount(4)
  // Reveal the populated lane so lazy loading works even on phone viewports.
  await page.locator('.col').nth(1).scrollIntoViewIfNeeded()
  await expect(page.locator('.card')).toHaveCount(list.filter(t => !t.board).length) // the default board's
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

// One board: no switcher, so the header looks as it always did. Two: a labelled switcher that fits the header,
// switches columns and tickets, and is remembered for this viewer.
for (const width of [390, 1280]) {
  test('the board switcher shows only with several boards, fits the header and is remembered at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await board(page)
    await expect(page.locator('#f-board')).toBeHidden()
    await page.unrouteAll()
    const opsTicket = { ...ticket42, id: 77, title: 'Ops ticket', column: 'triage', board: 'ops' }
    await board(page, [ticket42, opsTicket], [{ name: 'main' }, { name: 'ops' }])
    const select = page.getByRole('combobox', { name: 'Board' })
    await expect(select).toBeVisible()
    await expect(select.locator('option')).toHaveText(['main', 'ops'])
    await select.selectOption({ label: 'ops' })
    await expect(page.locator('.col-head')).toHaveText(['Triage1', 'Doing0'])
    await expect(page.locator('.card')).toHaveText(/Ops ticket/)
    expect(new URL(page.url()).searchParams.get('board')).toBe('ops')
    await page.screenshot({ path: info.outputPath('switcher.png') })
    const fits = await page.evaluate(() => ({ page: document.documentElement.scrollWidth,
      controls: [...document.querySelectorAll('header button, header select, header input')].filter(e => e.offsetParent).map(e => e.getBoundingClientRect()).map(r => [r.left, r.right]) }))
    expect(fits.page).toBe(width)
    for (const [left, right] of fits.controls) { expect(left).toBeGreaterThanOrEqual(0); expect(right).toBeLessThanOrEqual(width) }
    await page.goto('http://board.test/') // no ?board=: the last board this viewer picked
    await expect(select).toHaveValue('ops')
    await expect(page.locator('.col-head')).toHaveText(['Triage1', 'Doing0'])
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.locator('#settings').getByRole('button', { name: 'Boards' }).click()
    await expect(page.getByRole('textbox', { name: 'Board name', exact: true })).toHaveCount(2)
    await expect(page.getByRole('button', { name: 'Delete board' })).toHaveCount(1) // the default board stays
    await page.screenshot({ path: info.outputPath('settings.png') })
    expect(await page.locator('#settings').evaluate(d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth)).toBe(true)
    await page.locator('#settings').getByRole('button', { name: 'Columns' }).click()
    await expect(page.locator('#settings')).toContainText('Columns of the ops board')
    await expect(page.getByRole('textbox', { name: 'Column name', exact: true })).toHaveCount(2)
    await page.keyboard.press('Escape')
    await select.selectOption({ label: 'main' })
    await expect(page.locator('.col')).toHaveCount(4)
    expect(new URL(page.url()).search).toBe('')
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

// Feedback (#1704): never a real mailto here (it would open a mail window on the Mac running the tests), so window.open
// is stubbed and the link it got is checked.
const stubOpen = page => page.addInitScript(() => { window.opened = []; window.open = (...a) => { window.opened.push(a); return null } })
const expectFeedbackLink = ([url, target]) => {
  expect(target).toBe('_blank')
  expect(url.split('?')[0]).toBe('mailto:support@borodutch.com')
  const q = new URLSearchParams(url.split('?')[1])
  expect(q.get('subject')).toBe('Agentboard feedback (Web 9.9.9)')
  expect(q.get('body')).toMatch(/^\r\n\r\n--\r\nApp: Agentboard Web 9\.9\.9\r\nSystem: Chrome \d+ on \w+\r\nLanguage: [\w-]+\r\n$/)
  expect(url).not.toContain('board.test'); expect(url).not.toContain(user)
}

for (const width of [390, 1280]) {
  test('Feedback in the header opens the email, Copy details copies it, and Settings has it too at ' + width + 'px', async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 })
    await stubOpen(page)
    await board(page)
    const button = page.getByRole('button', { name: 'Send feedback' })
    await expect(button).toBeVisible()
    await expect(button.getByText('Feedback')).toBeVisible({ visible: width > 720 }) // phones: the icon alone, like New
    await button.click()
    expectFeedbackLink((await page.evaluate(() => window.opened))[0])
    await expect(page.locator('.toast')).toContainText('No email opened? Write to support@borodutch.com.')
    await page.screenshot({ path: info.outputPath('feedback.png') })
    // http://board.test isn't a secure context, so there's no navigator.clipboard: this is a plain-HTTP board's copy.
    await page.evaluate(() => document.addEventListener('copy', () => { window.copied = document.activeElement.value }))
    await page.getByRole('button', { name: 'Copy details' }).click()
    expect(await page.evaluate(() => window.copied)).toMatch(/^To: support@borodutch\.com\nSubject: Agentboard feedback \(Web 9\.9\.9\)\n\nApp: Agentboard Web 9\.9\.9\n/)
    await expect(page.locator('.toast').last()).toContainText('Copied. Paste it into an email to support@borodutch.com.')
    await page.locator('#btn-settings').click()
    await expect(page.locator('#settings')).toContainText('agentboard 9.9.9')
    await page.locator('#settings').getByRole('link', { name: 'Send feedback…' }).click()
    await expect(page.locator('#settings')).toBeHidden() // so the toast's Copy isn't behind the modal
    expect(await page.evaluate(() => window.opened.length)).toBe(2)
    await expect(page.getByRole('button', { name: 'Copy details' })).toHaveCount(1) // the newer toast replaced the older one
    await page.locator('.toast.action').getByRole('button', { name: 'Close' }).click()
    await expect(page.locator('.toast.action')).toHaveCount(0)
  })
}

test('the sign-in screen has Send feedback under the form', async ({ page }, info) => {
  await stubOpen(page)
  await page.route('http://board.test/**', route => {
    const path = new URL(route.request().url()).pathname
    return path === '/api/me' ? route.fulfill({ status: 401, json: { error: 'sign in first' } }) : serve(route, path)
  })
  await page.goto('http://board.test/')
  await page.getByRole('link', { name: 'Send feedback' }).click()
  expectFeedbackLink((await page.evaluate(() => window.opened))[0])
  await expect(page).toHaveURL('http://board.test/') // the link itself never navigates
  await page.screenshot({ path: info.outputPath('sign-in.png') })
})
