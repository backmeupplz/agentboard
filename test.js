// End-to-end check: boots a real server on a temp DB and walks the agent workflow.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-'))
const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DATA_DIR: dir } })
let log = ''
const [base, setupToken] = await new Promise((resolve, reject) => {
  srv.stdout.on('data', d => { log += d; const m = /on (http:\/\/\S+)[\s\S]*\?setup=(\w+)/.exec(log); if (m) resolve([m[1], m[2]]) })
  srv.on('exit', reject)
})
after(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }) })

const execFileAsync = promisify(execFile)
const req = async (method, p, { auth, body, type, headers = {} } = {}) => {
  if (auth?.startsWith('ab_session=')) headers.Cookie = auth
  else if (auth) headers.Authorization = 'Bearer ' + auth
  if (body !== undefined) headers['Content-Type'] = type || 'application/json'
  const r = await fetch(base + p, { method, headers, body: body === undefined || type ? body : JSON.stringify(body) })
  const text = await r.text()
  let data; try { data = JSON.parse(text) } catch { data = text }
  return { status: r.status, data, cookie: r.headers.get('set-cookie')?.split(';')[0], headers: r.headers }
}

let human, key
test('agent workflow', async () => {
  let r = await req('GET', '/api/board')
  assert.equal(r.status, 401); assert.equal(r.data.setup, true)

  assert.equal((await req('POST', '/api/setup', { body: { name: 'nikita', email: 'n@x.io', password: 'password1' } })).status, 403)
  assert.equal((await req('POST', '/api/setup', { body: { name: 'nikita', email: 'n@x.io', password: 'password1', token: 'x'.repeat(32) } })).status, 403)
  r = await req('POST', '/api/setup', { body: { name: 'nikita', email: 'n@x.io', password: 'password1', token: setupToken } })
  assert.equal(r.status, 200); human = r.cookie
  const ownerId = r.data.id
  assert.ok(Number.isInteger(ownerId))
  assert.equal((await req('GET', '/api/me', { auth: human })).data.id, ownerId)
  assert.equal((await req('POST', '/api/setup', { body: { name: 'b', email: 'b@x.io', password: 'password1', token: setupToken } })).status, 409)
  assert.equal((await req('POST', '/api/login', { body: { email: 'n@x.io', password: 'nope' } })).status, 401)
  assert.equal((await req('POST', '/api/login', { body: { email: 'N@x.io', password: 'password1' } })).status, 200)

  ;({ key } = (await req('POST', '/api/users', { auth: human, body: { kind: 'agent', name: 'astra' } })).data)
  assert.match(key, /^ab_/)
  const agent = (await req('GET', '/api/me', { auth: key })).data
  assert.ok(Number.isInteger(agent.id)); assert.notEqual(agent.id, ownerId)
  assert.equal(agent.email, undefined)
  assert.equal((await req('GET', '/api/users', { auth: human })).data.find(u => u.name === 'astra').id, agent.id)
  assert.equal((await req('POST', '/api/projects', { auth: key, body: { name: 'Agent project' } })).status, 201)
  assert.equal((await req('POST', '/api/projects', { auth: human, body: { name: 'Veydrift', repo: 'https://github.com/o/r' } })).status, 201)
  assert.equal((await req('POST', '/api/tickets', { auth: key, body: { title: 'x', project: 'ghost' } })).status, 400)

  // live stream sees what the agent does
  const ac = new AbortController()
  const stream = await fetch(base + '/api/stream', { headers: { Authorization: 'Bearer ' + key }, signal: ac.signal })
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  const nextMessage = async () => { for (let buf = ''; ;) { buf += (await reader.read()).value; const m = /data: (.*)\n\n/.exec(buf); if (m) return JSON.parse(m[1]) } }

  r = await req('POST', '/api/tickets', { auth: key, body: { title: 'Fix login', project: 'veydrift', body: '# hi' } })
  assert.equal(r.status, 201); const id = r.data.id
  assert.deepEqual([r.data.column, r.data.project, r.data.created_by], ['to-do', 'Veydrift', 'astra'])
  assert.equal(r.data.assignee_id, null)
  const created = await nextMessage()
  assert.match(r.data.revision, /^[a-f0-9]{32}$/)
  assert.equal(created.ticket.revision, r.data.revision)
  assert.equal(created.events[0].type, 'created'); assert.equal(created.ticket.assignee_id, null)

  r = await req('PATCH', `/api/tickets/${id}`, { auth: key, body: { if_column: 'To Do', column: 'in-progress', assignee: 'me', comment: 'mine' } })
  assert.deepEqual([r.data.column, r.data.assignee], ['in-progress', 'astra'])
  assert.equal(r.data.assignee_id, agent.id)
  const m = await nextMessage()
  assert.equal(m.ticket.revision, r.data.revision)
  assert.notEqual(m.ticket.revision, created.ticket.revision)
  assert.deepEqual(m.events.map(e => e.type), ['moved', 'assigned', 'comment'])
  assert.equal(m.ticket.column, 'in-progress')
  assert.equal(m.ticket.assignee_id, agent.id)
  assert.equal((await req('GET', `/api/tickets/${id}`, { auth: human })).data.assignee_id, agent.id)
  for (const query of ['', '?assignee=astra', '?full=1']) {
    assert.equal((await req('GET', '/api/tickets' + query, { auth: human })).data.find(t => t.id === id).assignee_id, agent.id)
  }
  assert.equal((await req('PATCH', `/api/tickets/${id}`, { auth: key, body: { if_column: 'to-do', column: 'done' } })).status, 409)
  ac.abort()

  r = await req('POST', '/api/files?name=shot.png', { auth: key, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]), type: 'image/png' })
  assert.equal(r.status, 201); assert.equal(r.data.markdown, `![shot.png](${r.data.url})`)
  const img = await req('GET', r.data.url, { auth: key })
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png')
  assert.equal((await req('GET', r.data.url)).status, 401)

  assert.equal((await req('GET', '/api/tickets?column=in-progress&assignee=me', { auth: key })).data.length, 1)
  assert.equal((await req('GET', '/api/tickets?q=%23' + id, { auth: key })).data.length, 1)
  assert.equal((await req('GET', '/api/tickets?q=100%25', { auth: key })).data.length, 0)
  assert.equal((await req('GET', '/api/board?project=veydrift', { auth: key })).data.columns.find(c => c.slug === 'in-progress').count, 1)
  const evs = (await req('GET', '/api/events?after=1', { auth: key })).data
  assert.deepEqual(evs.map(e => e.type), ['moved', 'assigned', 'comment'])

  assert.equal((await req('DELETE', `/api/columns/in-progress`, { auth: human })).status, 409)
  assert.equal((await req('DELETE', `/api/tickets/${id}`, { auth: key })).status, 403)
  assert.equal((await req('DELETE', `/api/tickets/${id}`, { auth: human })).status, 200)
  assert.equal((await req('GET', `/api/tickets/${id}`, { auth: key })).status, 404)

  // Assignment identity follows changes, including clearing/deleting the assignee.
  const assigned = (await req('POST', '/api/tickets', { auth: human, body: { title: 'Identity', assignee: 'me' } })).data
  assert.equal(assigned.assignee_id, ownerId)
  assert.equal((await req('PATCH', `/api/tickets/${assigned.id}`, { auth: human, body: { assignee: 'astra' } })).data.assignee_id, agent.id)
  assert.equal((await req('PATCH', `/api/tickets/${assigned.id}`, { auth: human, body: { assignee: null } })).data.assignee_id, null)
  const other = await req('POST', '/api/users', { auth: human, body: { kind: 'human', name: 'other', email: 'other@x.io', password: 'password2' } })
  const signedIn = await req('POST', '/api/login', { body: { email: 'other@x.io', password: 'password2' } })
  assert.equal(signedIn.data.id, other.data.id); assert.notEqual(signedIn.data.id, ownerId)
  assert.equal((await req('GET', '/api/me', { auth: signedIn.cookie })).data.id, other.data.id)
  assert.equal((await req('POST', '/api/logout', { auth: signedIn.cookie })).status, 200)
  assert.equal((await req('GET', '/api/me', { auth: signedIn.cookie })).status, 401)
  await req('PATCH', `/api/tickets/${assigned.id}`, { auth: human, body: { assignee: 'other' } })
  assert.equal((await req('DELETE', '/api/users/other', { auth: human })).status, 200)
  assert.equal((await req('GET', `/api/tickets/${assigned.id}`, { auth: human })).data.assignee_id, null)

  const out = execFileSync(process.execPath, ['bin/kb.mjs', 'new', 'From', 'CLI', '--project', 'veydrift'],
    { env: { ...process.env, AGENTBOARD_URL: base, AGENTBOARD_KEY: key }, input: 'piped body' })
  assert.equal(JSON.parse(out).body, 'piped body')
})

test('conditional writes: same-column edits, comments and reused numbers invalidate old claims', async () => {
  const create = async () => (await req('POST', '/api/tickets', { auth: key, body: { title: 'Review this' } })).data
  const t = await create(), path = '/api/tickets/' + t.id
  const get = async () => (await req('GET', path, { auth: key })).data
  const patch = body => req('PATCH', path, { auth: key, body })
  const claim = { if_column: 'to-do', column: 'in-progress', assignee: 'me', comment: 'mine' }
  const refuse = async revision => {
    const current = await get()
    assert.notEqual(current.revision, revision)
    assert.equal((await patch({ ...claim, if_revision: revision })).status, 409)
    assert.deepEqual(await get(), current)
  }
  assert.equal((await get()).revision, t.revision)
  assert.equal((await req('GET', '/api/tickets', { auth: key })).data.find(x => x.id === t.id).revision, t.revision)
  for (const value of [null, '', 1]) assert.equal((await patch({ ...claim, if_revision: value })).status, 400)
  assert.equal((await patch({ if_revision: t.revision, if_column: 'done' })).status, 409)
  assert.equal((await patch({ if_revision: t.revision })).data.revision, t.revision)
  for (const change of [{ assignee: 'me' }, { body: 'new scope' }, { position: 0 }, { comment: 'wait' }]) {
    const { revision } = await get()
    assert.equal((await patch(change)).status, 200)
    await refuse(revision)
  }
  let before = await get()
  assert.equal((await req('POST', path + '/comments', { auth: human, body: { body: 'stop' } })).status, 201)
  await refuse(before.revision)
  before = await get()
  for (const column of ['done', 'to-do']) assert.equal((await patch({ column })).status, 200)
  await refuse(before.revision)
  before = await get()
  assert.equal((await req('DELETE', path, { auth: human })).status, 200)
  assert.equal((await create()).id, t.id)
  await refuse(before.revision)

  // Racing updates that leave the column unchanged still have only one winner.
  const { revision } = await get()
  const race = await Promise.all(['first', 'second'].map(comment => patch({ if_revision: revision, comment })))
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  assert.equal((await get()).events.filter(e => e.type === 'comment').length, 1)
  const result = race.find(r => r.status === 200).data
  assert.equal(result.revision, (await get()).revision)
  const cli = execFileSync(process.execPath, ['bin/kb.mjs', 'set', String(t.id), '--if-revision', result.revision, '--column', 'in-progress'],
    { env: { ...process.env, AGENTBOARD_URL: base, AGENTBOARD_KEY: key }, input: '' })
  assert.equal(JSON.parse(cli).column, 'in-progress')
  const acquired = await get()
  assert.equal((await patch({ assignee: 'me' })).status, 200)
  assert.equal((await patch({ if_column: 'in-progress', if_revision: acquired.revision, column: 'in-review', comment: 'ready' })).status, 409)
  assert.equal((await get()).column, 'in-progress')
  assert.equal((await req('DELETE', path, { auth: human })).status, 200)
})

test('a conditional patch sees the edit committed by a competing writer', async () => {
  const t = (await req('POST', '/api/tickets', { auth: key, body: { title: 'Lock test' } })).data
  const url = '/api/tickets/' + t.id
  const writer = new DatabaseSync(path.join(dir, 'board.db'))
  try {
    writer.exec('BEGIN IMMEDIATE')
    writer.prepare('UPDATE tickets SET body=? WHERE id=?').run('human edit', t.id)
    const pending = req('PATCH', url, { auth: key, body: { if_revision: t.revision, body: 'stale', comment: 'mine' } })
    await new Promise(resolve => setTimeout(resolve, 100))
    writer.exec('COMMIT')
    assert.equal((await pending).status, 409)
    const current = (await req('GET', url, { auth: human })).data
    assert.equal(current.body, 'human edit')
    assert.equal(current.events.length, 1)
  } finally { writer.close() }
  assert.equal((await req('DELETE', url, { auth: human })).status, 200)
})

test('projects: agents and humans share CRUD without changing ticket data', async () => {
  const projectPath = name => '/api/projects/' + encodeURIComponent(name)
  const snapshot = async id => (await req('GET', '/api/tickets/' + id, { auth: key })).data
  for (const [auth, name] of [[key, 'abs+'], [human, 'Human Project']]) {
    const original = { name, color: '#aAbBcC', repo: 'https://github.com/o/r' }
    assert.deepEqual(await req('POST', '/api/projects', { auth, body: original }).then(r => [r.status, r.data]), [201, original])
    assert.deepEqual((await req('GET', projectPath(name.toUpperCase()), { auth })).data, original)
    assert.ok((await req('GET', '/api/projects', { auth })).data.some(p => p.name === name))
    const ticket = await req('POST', '/api/tickets', { auth, body: {
      title: 'Keep all ticket fields', body: 'Description', project: name, column: 'in-review', assignee: 'astra', links: ['https://example.com/pr/1'],
    } })
    assert.equal(ticket.status, 201)
    const before = await snapshot(ticket.data.id)
    const renamed = name + ' / café ?#%2F'
    const updated = { name: renamed, color: '#123456', repo: 'http://example.com/repo' }
    assert.deepEqual((await req('PATCH', projectPath(name), { auth, body: updated })).data, updated)
    assert.deepEqual((await req('GET', projectPath(renamed), { auth })).data, updated)
    const changed = await snapshot(ticket.data.id)
    assert.notEqual(changed.revision, before.revision)
    assert.deepEqual(changed, { ...before, revision: changed.revision, project: renamed, projects: [renamed] })
    assert.equal((await req('GET', '/api/tickets?project=' + encodeURIComponent(renamed), { auth })).data[0].id, ticket.data.id)
    assert.equal((await req('GET', '/api/board?project=' + encodeURIComponent(renamed), { auth })).data.columns.find(c => c.slug === 'in-review').count, 1)
    assert.equal((await req('GET', projectPath(name), { auth })).status, 404)
    for (const repo of [null, '']) {
      assert.equal((await req('PATCH', projectPath(renamed), { auth, body: { repo } })).data.repo, null)
    }
    const relinked = await snapshot(ticket.data.id)
    assert.notEqual(relinked.revision, changed.revision)
    assert.deepEqual(await req('DELETE', projectPath(renamed), { auth }).then(r => [r.status, r.data]), [200, { ok: true }])
    const removed = await snapshot(ticket.data.id)
    assert.notEqual(removed.revision, relinked.revision)
    assert.deepEqual(removed, { ...before, revision: removed.revision, project: null, projects: [] })
    assert.equal((await req('GET', projectPath(renamed), { auth })).status, 404)
  }
})

test('project validation is strict and atomic', async () => {
  const auth = key, p = '/api/projects/Validation'
  const original = { name: 'Validation', color: '#6e7cff', repo: null }
  assert.deepEqual((await req('POST', '/api/projects', { auth, body: { name: original.name } })).data, original)
  assert.equal((await req('POST', '/api/projects', { auth, body: { name: 'VALIDATION' } })).status, 409)
  assert.equal((await req('POST', '/api/projects', { auth, body: { name: 'Other project' } })).status, 201)
  assert.equal((await req('PATCH', p, { auth, body: { name: 'OTHER PROJECT', color: '#112233', repo: 'https://example.com' } })).status, 409)
  assert.deepEqual((await req('GET', p, { auth })).data, original)
  const invalid = [
    ...[null, '', '   ', '.', '..', 123, [], {}, 'x'.repeat(65)].map(name => ({ name })),
    ...[null, '', '#abc', 'red', 123, ['#123456'], {}].map(color => ({ color })),
    ...[false, 0, [], ['https://example.com'], {}, 'git@example.com:r', 'https://bad url', 'https://?', 'https://[', 'https://' + 'x'.repeat(2000)].map(repo => ({ repo })),
  ]
  for (const fields of invalid) {
    assert.equal((await req('POST', '/api/projects', { auth, body: { name: 'Invalid candidate', ...fields } })).status, 400, JSON.stringify(fields))
    assert.equal((await req('PATCH', p, { auth, body: { name: 'Changed', color: '#abcdef', repo: 'https://example.com/changed', ...fields } })).status, 400, JSON.stringify(fields))
    assert.deepEqual((await req('GET', p, { auth })).data, original)
    assert.equal((await req('GET', '/api/projects/Changed', { auth })).status, 404)
    assert.equal((await req('GET', '/api/projects/Invalid%20candidate', { auth })).status, 404)
  }
  assert.equal((await req('POST', '/api/projects', { auth, body: {} })).status, 400)
  assert.deepEqual((await req('PATCH', p, { auth, body: {} })).data, original)
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    assert.equal((await req(method, '/api/projects/missing', { auth, ...(method === 'PATCH' && { body: {} }) })).status, 404)
  }
  assert.equal((await req('GET', '/api/projects/bad%escape', { auth })).status, 400)
})

test('project auth does not grant administrative privileges', async () => {
  for (const auth of [undefined, 'ab_invalid']) {
    for (const [method, p, body] of [
      ['GET', '/api/projects'], ['GET', '/api/projects/Validation'],
      ['POST', '/api/projects', { name: 'Unauthorized' }],
      ['PATCH', '/api/projects/Validation', { color: '#112233' }], ['DELETE', '/api/projects/Validation'],
    ]) assert.equal((await req(method, p, { auth, body })).status, 401)
  }
  const adminWrites = [
    ['POST', '/api/columns', { name: 'Forbidden' }], ['PATCH', '/api/columns/to-do', { name: 'Forbidden' }], ['DELETE', '/api/columns/to-do'],
    ['POST', '/api/users', { kind: 'agent', name: 'forbidden' }], ['POST', '/api/users/astra/key'], ['DELETE', '/api/users/astra'],
    ['DELETE', '/api/tickets/1'],
    ['POST', '/api/boards', { name: 'forbidden' }], ['PATCH', '/api/boards/main', { name: 'forbidden' }], ['DELETE', '/api/boards/main'],
  ]
  for (const [method, p, body] of adminWrites) {
    assert.equal((await req(method, p, { auth: key, body })).status, 403)
    assert.equal((await req(method, p, { body })).status, 401)
  }
  assert.equal((await req('POST', '/api/columns', { auth: human, body: { name: 'Human admin' } })).status, 201)
  assert.equal((await req('PATCH', '/api/columns/human-admin', { auth: human, body: { name: 'Human renamed' } })).status, 200)
  assert.equal((await req('DELETE', '/api/columns/human-renamed', { auth: human })).status, 200)
  for (const [method, p, body] of [
    ['POST', '/api/projects', { name: 'CSRF project' }],
    ['PATCH', '/api/projects/Validation', { name: 'CSRF renamed' }], ['DELETE', '/api/projects/Validation'],
  ]) assert.equal((await req(method, p, { auth: human, body, headers: { Origin: 'https://evil.example.com' } })).status, 403)
  assert.equal((await req('GET', '/api/projects/Validation', { auth: key })).data.name, 'Validation')
})

// ~70 CLI spawns: independent cases run concurrently, each case's steps stay in order.
test('project CLI is discoverable and encodes names', async () => {
  const run = (...args) => {
    const p = execFileAsync(process.execPath, ['bin/kb.mjs', ...args], { env: { ...process.env, AGENTBOARD_URL: base, AGENTBOARD_KEY: key } })
    p.child.stdin.end()
    return p.then(r => r.stdout, e => { e.status = e.code; throw e })
  }
  const cli = async (...args) => JSON.parse(await run('project', ...args))
  const fails = (args, check = () => true) => assert.rejects(cli(...args), e => e.status === 1 && check(e.stderr.toString()))
  await Promise.all([
    run('help').then(h => { assert.match(h, /project <ls\|show\|new\|set\|rename\|delete>/); assert.match(h, /all following arguments are positional/) }),
    run('project', 'help').then(h => { assert.match(h, /agents and humans/); assert.match(h, /All arguments after -- are positional/) }),
    run('project').then(h => assert.match(h, /human-only/)),
    ...['abs+', 'CLI space', 'CLI/org%2Frepo?#'].map(async name => {
      assert.deepEqual(await cli('new', name), { name, color: '#6e7cff', repo: null })
      assert.equal((await cli('show', name)).name, name)
      assert.ok((await cli('ls')).some(p => p.name === name))
      assert.equal((await cli('set', name, '--color', '#abcdef', '--repo', 'https://example.com/repo')).repo, 'https://example.com/repo')
      const renamed = name + ' renamed/slash'
      assert.equal((await cli('rename', name, renamed)).name, renamed)
      const finalName = renamed + ' final'
      assert.deepEqual(await cli('set', renamed, '--name', finalName, '--repo', 'none'), { name: finalName, color: '#abcdef', repo: null })
      assert.deepEqual(await cli('delete', finalName), { ok: true })
      await fails(['show', finalName], err => /404/.test(err))
    }),
    ...['--odd', '--', '--__proto__'].map(async name => {
      const original = { name, color: '#123456', repo: 'https://example.com/repo' }
      assert.deepEqual(await cli('new', '--color', original.color, '--repo', original.repo, '--', name), original)
      assert.deepEqual(await cli('show', '--', name), original)
      assert.deepEqual(await cli('set', '--color', '#abcdef', '--repo', 'none', '--', name), { name, color: '#abcdef', repo: null })
      const renamed = name + '-renamed'
      assert.equal((await cli('rename', '--', name, renamed)).name, renamed)
      const finalName = name + '-final'
      assert.equal((await cli('set', '--name', finalName, '--', renamed)).name, finalName)
      assert.deepEqual(await cli('delete', '--', finalName), { ok: true })
      await fails(['show', '--', finalName], err => /404/.test(err))
    }),
    // The shared parser treats everything after the sentinel as positional, not options.
    run('new', '--body', 'Sentinel body', '--', '--odd', '--color', 'red', '--').then(out => {
      const ticket = JSON.parse(out)
      assert.equal(ticket.title, '--odd --color red --')
      assert.equal(ticket.body, 'Sentinel body')
    }),
    ...[['new'], ['delete'], ['rename', 'x'], ['unknown'], ['ls', 'extra'], ['set', 'Validation', '--colr', '#123456'], ['set', '--', 'Validation', '--color', '#123456']].map(args => fails(args)),
    ...['--__proto__', '--constructor', '--toString'].map(option => fails(['set', 'Validation', option, 'ignored'], err => err.includes(`unknown option ${option}`))),
    fails(['new', 'Invalid CLI', '--color', 'red'], err => /400/.test(err)),
    fails(['new', 'VALIDATION'], err => /409/.test(err)),
  ])
  assert.deepEqual(await cli('show', 'Validation'), { name: 'Validation', color: '#6e7cff', repo: null })
})

test('project writes emit metadata events', async () => {
  const ac = new AbortController()
  try {
    const stream = await fetch(base + '/api/stream', { headers: { Authorization: 'Bearer ' + key }, signal: ac.signal })
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
    const nextMessage = async () => { for (let buf = ''; ;) { buf += (await reader.read()).value; const m = /data: (.*)\n\n/.exec(buf); if (m) return JSON.parse(m[1]) } }
    for (const [method, p, body] of [
      ['POST', '/api/projects', { name: 'Stream project' }],
      ['PATCH', '/api/projects/Stream%20project', { name: 'Stream/renamed' }],
      ['DELETE', '/api/projects/Stream%2Frenamed'],
    ]) {
      assert.ok((await req(method, p, { auth: key, body })).status < 300)
      assert.deepEqual(await nextMessage(), { type: 'meta' })
    }
  } finally { ac.abort() }
})

test('a ticket can carry several projects', async () => {
  const auth = key, names = ['Multi A', 'Multi B', 'Multi C']
  for (const name of names) assert.equal((await req('POST', '/api/projects', { auth, body: { name } })).status, 201)
  const list = async (query) => (await req('GET', '/api/tickets?' + query, { auth })).data.map(t => t.id)
  let t = (await req('POST', '/api/tickets', { auth, body: { title: 'Two projects', projects: ['multi b', 'Multi A', 'MULTI B'], column: 'in-review' } })).data
  assert.deepEqual([t.project, t.projects], ['Multi B', ['Multi B', 'Multi A']]) // names resolve case-insensitively, duplicates drop, order stays
  assert.ok((await list('project=Multi%20A')).includes(t.id)); assert.ok((await list('project=Multi%20B')).includes(t.id))
  assert.ok(!(await list('project=Multi%20C')).includes(t.id)); assert.ok(!(await list('project=none&limit=500')).includes(t.id))
  assert.equal((await req('GET', '/api/board?project=Multi%20A', { auth })).data.columns.find(c => c.slug === 'in-review').count, 1)
  const patch = async body => (await req('PATCH', '/api/tickets/' + t.id, { auth, body })).data
  assert.deepEqual((await patch({ projects: ['Multi C', 'Multi A'] })).projects, ['Multi C', 'Multi A'])
  assert.deepEqual((await patch({ project: 'Multi B' })).projects, ['Multi B']) // the single field replaces the whole list
  assert.deepEqual((await patch({ projects: ['Multi A', 'Multi B'] })).projects, ['Multi A', 'Multi B'])
  const events = (await req('GET', '/api/tickets/' + t.id, { auth })).data.events
  assert.deepEqual(events.filter(e => e.type === 'edited').map(e => e.body), ['project', 'project', 'project'])
  assert.equal((await req('PATCH', '/api/tickets/' + t.id, { auth, body: { projects: ['Multi A', 'ghost'] } })).status, 400)
  assert.equal((await req('PATCH', '/api/tickets/' + t.id, { auth, body: { projects: 'Multi A' } })).status, 400)
  assert.deepEqual((await req('GET', '/api/tickets/' + t.id, { auth })).data.projects, ['Multi A', 'Multi B']) // a refused write changes nothing
  // Deleting a project drops only that one; the next becomes the main project.
  const second = (await req('POST', '/api/tickets', { auth, body: { title: 'Secondary', projects: ['Multi B', 'Multi A'] } })).data
  assert.equal((await req('DELETE', '/api/projects/Multi%20A', { auth })).status, 200)
  const url = '/api/tickets/' + second.id
  assert.equal((await req('PATCH', url, { auth, body: { if_revision: second.revision, comment: 'stale' } })).status, 409)
  assert.equal((await req('DELETE', url, { auth: human })).status, 200)
  t = (await req('GET', '/api/tickets/' + t.id, { auth })).data
  assert.deepEqual([t.project, t.projects], ['Multi B', ['Multi B']])
  assert.deepEqual((await patch({ projects: null })).projects, [])
  assert.ok((await list('project=none&limit=500')).includes(t.id))
  // CLI: a comma-separated --project sets several; none clears them.
  const kb = (...args) => JSON.parse(execFileSync(process.execPath, ['bin/kb.mjs', ...args], { env: { ...process.env, AGENTBOARD_URL: base, AGENTBOARD_KEY: key }, input: '' }))
  const made = kb('new', 'CLI', 'projects', '--project', 'Multi C, Multi B')
  assert.deepEqual(made.projects, ['Multi C', 'Multi B'])
  assert.deepEqual(kb('set', String(made.id), '--project', 'Multi B').projects, ['Multi B'])
  assert.deepEqual(kb('set', String(made.id), '--project', 'none').projects, [])
})

test('migration: an existing board keeps every ticket\'s project and gets External block', async () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-old-'))
  try {
    // The schema before ticket_projects existed, with one ticket in a project and one without.
    const db = new DatabaseSync(path.join(old, 'board.db'))
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE, pass TEXT, key_hash TEXT UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE columns(id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, position REAL NOT NULL);
      CREATE TABLE projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL, repo TEXT);
      CREATE TABLE tickets(id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', column_id INTEGER NOT NULL REFERENCES columns,
        project_id INTEGER REFERENCES projects ON DELETE SET NULL, assignee_id INTEGER REFERENCES users ON DELETE SET NULL, links TEXT NOT NULL DEFAULT '[]',
        position REAL NOT NULL, created_by INTEGER REFERENCES users ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO columns VALUES (1, 'To Do', 'to-do', 0), (2, 'In Review', 'in-review', 1), (3, 'Done', 'done', 2); INSERT INTO projects VALUES (1, 'veydrift', '#6e7cff', NULL);
      INSERT INTO tickets(id, title, column_id, project_id, position, created_at, updated_at) VALUES (5, 'old', 1, 1, 0, 1, 1), (6, 'loose', 1, NULL, 0, 1, 1);`)
    db.close()
    for (let run = 0; run < 2; run++) { // a second start must not change anything
      const s = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DATA_DIR: old } })
      await new Promise((resolve, reject) => { s.stdout.on('data', d => /agentboard on/.test(d) && resolve()); s.on('exit', reject) })
      s.kill(); await new Promise(r => s.on('exit', r))
    }
    const after = new DatabaseSync(path.join(old, 'board.db'))
    assert.deepEqual(after.prepare('SELECT ticket_id, project_id, pos FROM ticket_projects').all().map(r => ({ ...r })), [{ ticket_id: 5, project_id: 1, pos: 0 }])
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 4)
    assert.equal(after.prepare('SELECT count(DISTINCT revision) n FROM ticket_revisions').get().n, 2)
    assert.deepEqual(after.prepare('SELECT slug FROM columns ORDER BY position').all().map(r => r.slug), ['to-do', 'in-review', 'external-block', 'done'])
    after.close()
  } finally { fs.rmSync(old, { recursive: true, force: true }) }
})

test('boards: each has its own columns and tickets, and the default board is unchanged', async () => {
  const get = async (p, auth = key) => (await req('GET', p, { auth })).data
  const status = async (method, p, body, auth = key) => (await req(method, p, { auth, body })).status
  assert.deepEqual(await get('/api/boards'), [{ name: 'main' }])
  const before = { board: await get('/api/board'), tickets: await get('/api/tickets?limit=500&full=1'), todo: await get('/api/tickets?column=to-do') }
  assert.deepEqual(await get('/api/board?board=MAIN'), before.board) // naming the default board is the same as omitting it

  // Boards, like columns, are managed by humans; a new one starts with the standard columns.
  assert.equal(await status('POST', '/api/boards', { name: 'ops' }), 403)
  assert.deepEqual(await req('POST', '/api/boards', { auth: human, body: { name: 'ops' } }).then(r => [r.status, r.data]), [201, { name: 'ops' }])
  for (const name of ['OPS', 'MAIN']) assert.equal(await status('POST', '/api/boards', { name }, human), 409)
  for (const name of [undefined, '', '.', '..', 'has space', 'a/b', 'x'.repeat(65), 5]) assert.equal(await status('POST', '/api/boards', { name }, human), 400)
  assert.deepEqual(await get('/api/boards'), [{ name: 'main' }, { name: 'ops' }])
  const ops = await get('/api/board?board=ops')
  assert.deepEqual(ops.columns, ['To Do', 'In Progress', 'In Review', 'External block', 'Done'].map((name, i) => ({ slug: ['to-do', 'in-progress', 'in-review', 'external-block', 'done'][i], name, count: 0 })))
  assert.deepEqual([ops.projects, ops.users], [before.board.projects, before.board.users]) // projects and people are shared
  assert.equal(await status('GET', '/api/board?board=nope'), 400)
  assert.equal(await status('GET', '/api/tickets?board=nope'), 400)

  // Columns of one board don't touch the other; slugs repeat across boards.
  assert.equal(await status('POST', '/api/columns', { name: 'Triage', board: 'ops' }, human), 201)
  assert.equal(await status('PATCH', '/api/columns/triage?board=ops', { index: 0 }, human), 200)
  assert.equal(await status('PATCH', '/api/columns/triage', { index: 0 }, human), 400) // not on the default board
  assert.equal(await status('POST', '/api/columns', { name: 'Triage', board: 'ops' }, human), 409)
  assert.equal(await status('DELETE', '/api/columns/to-do?board=ops', undefined, human), 200)
  assert.deepEqual((await get('/api/board?board=ops')).columns.map(c => c.slug), ['triage', 'in-progress', 'in-review', 'external-block', 'done'])
  assert.deepEqual(await get('/api/board'), before.board)

  // Tickets: created on a board, numbered globally, listed only on their board, readable and writable by number alone.
  let r = await req('POST', '/api/tickets', { auth: key, body: { title: 'Ops ticket', board: 'ops' } })
  assert.equal(r.status, 201)
  const t = r.data
  assert.deepEqual([t.column, t.board], ['triage', 'ops']) // the board's first column
  assert.ok(t.id > Math.max(...before.tickets.map(x => x.id)))
  assert.equal(await status('POST', '/api/tickets', { title: 'x', column: 'triage' }), 400) // the default board has no triage
  assert.equal(await status('POST', '/api/tickets', { title: 'x', board: 'nope' }), 400)
  assert.deepEqual(await get('/api/tickets?limit=500&full=1'), before.tickets)
  assert.deepEqual(await get('/api/tickets?column=to-do'), before.todo)
  assert.deepEqual((await get('/api/board')).columns, before.board.columns)
  assert.deepEqual((await get('/api/tickets?board=ops')).map(x => x.id), [t.id])
  assert.equal(await status('GET', '/api/tickets?board=ops&column=to-do'), 400) // ops has no to-do column any more
  assert.equal((await get('/api/tickets/' + t.id)).board, 'ops')
  r = await req('PATCH', '/api/tickets/' + t.id, { auth: key, body: { if_column: 'triage', column: 'in-progress', assignee: 'me', comment: 'mine' } })
  assert.deepEqual([r.status, r.data.column, r.data.board], [200, 'in-progress', 'ops'])
  assert.equal(await status('PATCH', '/api/tickets/' + t.id, { if_column: 'to-do', column: 'done' }), 409)
  assert.equal(await status('PATCH', '/api/tickets/' + t.id, { column: 'triage', board: 'main' }), 400) // no moves between boards
  assert.equal(await status('PATCH', '/api/tickets/' + t.id, { board: 'OPS', comment: 'same board is fine' }), 200)
  assert.equal(await status('POST', `/api/tickets/${t.id}/comments`, { body: 'hi' }), 201)
  assert.equal((await get('/api/board?board=ops')).columns.find(c => c.slug === 'in-progress').count, 1)
  const main = (await req('POST', '/api/tickets', { auth: key, body: { title: 'Main again' } })).data
  assert.ok(main.id > t.id)
  assert.ok(!('board' in main) && !('board' in (await get('/api/tickets/' + main.id))))
  assert.equal(await status('PATCH', '/api/tickets/' + main.id, { column: 'triage' }), 400) // validated against the ticket's own board
  assert.equal(await status('DELETE', '/api/tickets/' + main.id, undefined, human), 200)

  // The CLI: --board on ls, new and board, and kb boards.
  const kb = (...args) => JSON.parse(execFileSync(process.execPath, ['bin/kb.mjs', ...args], { env: { ...process.env, AGENTBOARD_URL: base, AGENTBOARD_KEY: key }, input: '' }))
  assert.deepEqual(kb('boards'), [{ name: 'main' }, { name: 'ops' }])
  const made = kb('new', 'CLI', 'ops', '--board', 'ops', '--column', 'done')
  assert.deepEqual([made.board, made.column], ['ops', 'done'])
  assert.deepEqual(kb('ls', '--board', 'ops', '--column', 'done').map(x => x.id), [made.id])
  assert.equal(kb('board', '--board', 'ops').columns.find(c => c.slug === 'done').count, 1)
  assert.deepEqual(kb('board'), before.board)

  // Renaming follows through to tickets; a board with tickets, or the default board, can't be deleted.
  const beforeRename = await get('/api/tickets/' + t.id)
  assert.equal(await status('PATCH', '/api/columns/' + beforeRename.column + '?board=ops', { name: 'Active' }, human), 200)
  assert.equal(await status('PATCH', '/api/tickets/' + t.id, { if_revision: beforeRename.revision, comment: 'stale' }), 409)
  const oldRevision = (await get('/api/tickets/' + t.id)).revision
  assert.equal(await status('PATCH', '/api/boards/ops', { name: 'ops2' }), 403)
  assert.deepEqual((await req('PATCH', '/api/boards/ops', { auth: human, body: { name: 'ops2' } })).data, { name: 'ops2' })
  assert.equal(await status('PATCH', '/api/boards/ops2', { name: 'main' }, human), 409)
  assert.equal(await status('PATCH', '/api/boards/gone', { name: 'x' }, human), 404)
  assert.equal((await get('/api/tickets/' + t.id)).board, 'ops2')
  assert.equal(await status('PATCH', '/api/tickets/' + t.id, { if_revision: oldRevision, comment: 'stale' }), 409)
  assert.equal(await status('DELETE', '/api/boards/ops2', undefined, human), 409)
  assert.equal(await status('DELETE', '/api/boards/main', undefined, human), 409)
  for (const id of [t.id, made.id]) assert.equal(await status('DELETE', '/api/tickets/' + id, undefined, human), 200)
  assert.equal(await status('DELETE', '/api/boards/ops2', undefined, human), 200)
  assert.equal(await status('GET', '/api/board?board=ops2'), 400)
  assert.deepEqual(await get('/api/boards'), [{ name: 'main' }])
  // The default board can be renamed and stays the default.
  assert.equal(await status('PATCH', '/api/boards/main', { name: 'primary' }, human), 200)
  assert.deepEqual([await get('/api/boards'), await get('/api/board')], [[{ name: 'primary' }], before.board])
  assert.equal(await status('PATCH', '/api/boards/primary', { name: 'main' }, human), 200)
  assert.deepEqual(await get('/api/tickets?limit=500&full=1'), before.tickets)
})

test('migration v3: a 0.1.13 database becomes the default board, unchanged', async () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-v2-'))
  const iso = ms => new Date(ms).toISOString()
  try {
    // The 0.1.13 schema (user_version 2), with tickets in several columns, projects, comments and an agent key.
    const db = new DatabaseSync(path.join(old, 'board.db'))
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE users(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('human','agent')), name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE, pass TEXT, key_hash TEXT UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, created_at INTEGER NOT NULL);
      CREATE TABLE columns(id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, position REAL NOT NULL);
      CREATE TABLE projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL, repo TEXT);
      CREATE TABLE tickets(id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', column_id INTEGER NOT NULL REFERENCES columns,
        project_id INTEGER REFERENCES projects ON DELETE SET NULL, assignee_id INTEGER REFERENCES users ON DELETE SET NULL, links TEXT NOT NULL DEFAULT '[]',
        position REAL NOT NULL, created_by INTEGER REFERENCES users ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX tickets_column ON tickets(column_id, position);
      CREATE TABLE ticket_projects(ticket_id INTEGER NOT NULL REFERENCES tickets ON DELETE CASCADE, project_id INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE, pos INTEGER NOT NULL, PRIMARY KEY(ticket_id, project_id));
      CREATE TABLE events(id INTEGER PRIMARY KEY, ticket_id INTEGER REFERENCES tickets ON DELETE CASCADE, user_id INTEGER REFERENCES users ON DELETE SET NULL, type TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
      CREATE TABLE files(name TEXT PRIMARY KEY, original TEXT NOT NULL, size INTEGER NOT NULL, user_id INTEGER REFERENCES users ON DELETE SET NULL, created_at INTEGER NOT NULL);
      INSERT INTO users VALUES (1, 'human', 'nikita', 'n@x.io', 'x:y', NULL, 1), (2, 'agent', 'worker', NULL, NULL, '${createHash('sha256').update('ab_old').digest('hex')}', 2);
      INSERT INTO columns VALUES (1, 'To Do', 'to-do', 0), (2, 'In Progress', 'in-progress', 1), (3, 'In Review', 'in-review', 2), (7, 'External block', 'external-block', 2.5), (4, 'Done', 'done', 3);
      INSERT INTO projects VALUES (1, 'veydrift', '#6e7cff', 'https://git.borodutch.com/o/r'), (2, 'radiant', '#b8a2ff', NULL);
      INSERT INTO tickets VALUES (40, 'Claimed', 'body', 2, 1, 2, '["https://git.borodutch.com/o/r/pulls/7"]', -5, 1, 1000, 2000),
        (41, 'Waiting', '', 7, NULL, NULL, '[]', -6, 2, 1000, 3000), (43, 'Open', '', 1, 2, NULL, '[]', -7, 1, 1000, 4000);
      INSERT INTO ticket_projects VALUES (40, 1, 0), (40, 2, 1), (43, 2, 0);
      INSERT INTO events VALUES (1, 40, 1, 'created', '', 1000), (2, 40, 2, 'moved', 'To Do → In Progress', 2000), (3, 41, 2, 'comment', '## External block', 3000);
      PRAGMA user_version=2;`)
    const dump = d => Object.fromEntries(['tickets', 'ticket_projects', 'events', 'projects', 'users'].map(t => [t, d.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all().map(r => ({ ...r }))]))
    const columns = d => d.prepare('SELECT id, name, slug, position FROM columns ORDER BY position').all().map(r => ({ ...r }))
    const data = dump(db), cols = columns(db)
    db.close()
    const boot = async () => {
      const s = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DATA_DIR: old } })
      const url = await new Promise((resolve, reject) => { s.stdout.on('data', d => { const m = /agentboard on (\S+)/.exec(d); if (m) resolve(m[1]) }); s.on('exit', reject) })
      return { url, stop: () => { s.kill(); return new Promise(r => s.on('exit', r)) } }
    }
    let previousRevision
    for (let run = 0; run < 2; run++) { // a second start must not change anything
      const s = await boot()
      const call = async p => (await fetch(s.url + p, { headers: { Authorization: 'Bearer ab_old' } })).json()
      assert.deepEqual(await call('/api/boards'), [{ name: 'main' }])
      assert.deepEqual((await call('/api/board')).columns, [['to-do', 'To Do', 1], ['in-progress', 'In Progress', 1], ['in-review', 'In Review', 0], ['external-block', 'External block', 1], ['done', 'Done', 0]]
        .map(([slug, name, count]) => ({ slug, name, count })))
      const { revision, ...ticket } = (await call('/api/tickets?column=in-progress&full=1'))[0]
      assert.match(revision, /^[a-f0-9]{32}$/)
      if (run) assert.equal(revision, previousRevision)
      previousRevision = revision
      assert.deepEqual(ticket, { id: 40, title: 'Claimed', body: 'body', column: 'in-progress', project: 'veydrift', projects: ['veydrift', 'radiant'],
        assignee: 'worker', assignee_id: 2, links: ['https://git.borodutch.com/o/r/pulls/7'], position: -5, created_by: 'nikita', created_at: iso(1000), updated_at: iso(2000) })
      assert.deepEqual((await call('/api/tickets')).map(t => t.id), [43, 41, 40])
      assert.deepEqual(Object.keys(await call('/api/tickets/41')), ['id', 'title', 'body', 'column', 'project', 'projects', 'assignee', 'assignee_id', 'links', 'position', 'created_by', 'created_at', 'updated_at', 'revision', 'events'])
      await s.stop()
    }
    const after = new DatabaseSync(path.join(old, 'board.db'))
    after.exec('PRAGMA foreign_keys=ON')
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 4)
    assert.deepEqual(after.prepare('PRAGMA foreign_key_check').all(), [])
    assert.deepEqual(dump(after), data)
    assert.deepEqual(columns(after), cols)
    assert.deepEqual(after.prepare('SELECT DISTINCT board_id FROM columns').all().map(r => r.board_id), [1])
    assert.deepEqual(after.prepare('SELECT * FROM boards').all().map(r => ({ ...r })), [{ id: 1, name: 'main' }])
    // The rebuilt table still enforces its keys: a ticket can't point at a missing column.
    assert.throws(() => after.exec("INSERT INTO tickets(title, column_id, position, created_at, updated_at) VALUES ('x', 99, 0, 1, 1)"), /FOREIGN KEY/)
    after.close()
  } finally { fs.rmSync(old, { recursive: true, force: true }) }
})

test('security', async () => {
  // Uploaded HTML/SVG never renders on our origin: forced download, sandboxed, and a sanitized name.
  for (const [name, type] of [['x.svg', 'image/svg+xml'], ['a"b\r\nSet-Cookie: x.html', 'text/html']]) {
    const up = await req('POST', '/api/files?name=' + encodeURIComponent(name), { auth: key, body: '<script>alert(1)</script>', type })
    assert.equal(up.status, 201); assert.match(up.data.name, /^[\w.\- ]+$/); assert.equal(up.data.image, false)
    const f = await req('GET', up.data.url, { auth: key })
    assert.equal(f.headers.get('content-type'), 'application/octet-stream')
    assert.match(f.headers.get('content-disposition'), /^attachment;/)
    assert.match(f.headers.get('content-security-policy'), /sandbox/)
  }
  // CSRF: cookie-authenticated writes from another origin are refused; same-origin ones pass.
  const evil = { Origin: 'http://evil.icefish-betta.ts.net' }
  assert.equal((await req('POST', '/api/tickets', { auth: human, body: { title: 'csrf' }, headers: evil })).status, 403)
  assert.equal((await req('POST', '/api/tickets', { auth: human, body: { title: 'ok' }, headers: { Origin: base } })).status, 201)
  const proxied = { Origin: 'https://agentboard.icefish-betta.ts.net', 'X-Forwarded-Host': 'agentboard.icefish-betta.ts.net' }
  assert.equal((await req('POST', '/api/tickets', { auth: human, body: { title: 'via proxy' }, headers: proxied })).status, 201)
  assert.deepEqual((await req('GET', '/api/health')).data, { ok: true, version: JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url))).version })
  // Strict CSP on the app shell.
  const csp = (await req('GET', '/')).headers.get('content-security-policy')
  assert.doesNotMatch(csp, /unsafe-inline|https:/)
  // Rotating a key cuts that key's live stream.
  const stream = await fetch(base + '/api/stream', { headers: { Authorization: 'Bearer ' + key } })
  const reader = stream.body.getReader(); await reader.read()
  assert.equal((await req('POST', '/api/users/astra/key', { auth: human })).status, 200)
  for (let r; !(r = await reader.read()).done;);
  assert.equal((await req('GET', '/api/board', { auth: key })).status, 401)
  // Brute force: 10 wrong passwords, then even the right one is refused for a while.
  for (let i = 0; i < 10; i++) assert.equal((await req('POST', '/api/login', { body: { email: 'n@x.io', password: 'wrong' + i } })).status, 401)
  assert.equal((await req('POST', '/api/login', { body: { email: 'n@x.io', password: 'password1' } })).status, 429)
})
