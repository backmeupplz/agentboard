#!/usr/bin/env node
// kb: tiny agentboard CLI. Env: AGENTBOARD_URL (default http://127.0.0.1:3000), AGENTBOARD_KEY.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const HELP = `kb <command>            (env: AGENTBOARD_URL, AGENTBOARD_KEY; full API: kb docs)
  board [--board b]                       columns (with counts), projects, users
  boards                                  list boards (the first is the default; --board picks another)
  project <ls|show|new|set|rename|delete>   manage projects (agents and humans; kb project help)
  ls [--board b] [--column c] [--project p] [--assignee a|me|none] [--q text] [--limit n] [--offset n]
  show <id>                               ticket + timeline
  new <title> [--board b] [--column c] [--project p[,p2]] [--assignee a] [--link url]... [--body md]   body from stdin if piped
  set <id> [--title t] [--column c] [--project p[,p2]|none] [--assignee a|none] [--link url]... [--body md] [--comment md] [--if-column c] [--if-revision r]
                                          --project a,b gives a ticket several projects (the first is its main one)
  mv <id> <column> [comment]              move (and optionally comment)
  comment <id> [markdown]                 markdown from stdin if omitted
  attach <id> <file>... [--comment md]    upload files (images show inline) and post them as one comment
  events [--after id] [--ticket id]       event log, oldest first
  watch                                   stream live changes (one JSON per line)
  api <METHOD> <path> [json]              raw call, e.g. kb api GET /api/tickets/42
  docs                                    print the API docs
  feedback                                email the agentboard developers: opens your mail app with the version and system filled in
Use -- to end options; all following arguments are positional.`

const PROJECT_HELP = `kb project <command>   (agents and humans; quote names containing spaces)
  ls                                      list projects
  show <name>                             read a project
  new <name> [--color #rrggbb] [--repo url]  create a project
  set <name> [--name new-name] [--color #rrggbb] [--repo url|none]
  rename <name> <new-name>                 rename without changing ticket associations
  delete <name>                           keep tickets, clearing only their project
  help                                    show this help
Use -- before option-shaped names, with options first:
  kb project new --color "#aabbcc" -- --odd
  kb project rename -- --odd --renamed
All arguments after -- are positional.
Boards, columns, users, API keys and ticket deletion remain human-only.`

const URL_ = (process.env.AGENTBOARD_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
const KEY = process.env.AGENTBOARD_KEY
const [cmd, ...rest] = process.argv.slice(2)
const pos = [], opt = Object.create(null)
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--') { pos.push(...rest.slice(i + 1)); break }
  const m = /^--([\w-]+)$/.exec(rest[i])
  if (!m) { pos.push(rest[i]); continue }
  const k = m[1].replace(/-/g, '_'), v = rest[++i]
  if (v === undefined) die(`--${m[1]} needs a value`)
  k === 'link' ? (opt.links ??= []).push(v) : (opt[k] = v)
}
function die(msg) { console.error(msg); process.exit(1) }
const stdin = () => process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8')
const none = v => v === 'none' ? null : v
// --project a,b → {projects: [a, b]}; one name stays {project}, which older servers understand too
const projects = v => { const a = v.split(',').map(s => s.trim()).filter(Boolean); return a.length > 1 ? { projects: a } : { project: none(a[0] ?? null) } }

async function call(method, p, body, type = 'application/json') {
  const res = await fetch(URL_ + p, { method, body: type === 'application/json' && body ? JSON.stringify(body) : body,
    headers: { ...(KEY && { Authorization: 'Bearer ' + KEY }), ...(body && { 'Content-Type': type }) } })
  const out = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text()
  if (!res.ok) die(`${res.status}: ${out.error || out}`)
  return out
}
const print = v => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const qs = o => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v != null)); return p.size ? '?' + p : '' }

const commands = {
  board: () => call('GET', '/api/board' + qs(opt)),
  boards: () => call('GET', '/api/boards'),
  project: () => {
    const [action, name, newName] = pos
    if (!action || action === 'help') return PROJECT_HELP
    const counts = { ls: 1, show: 2, new: 2, set: 2, rename: 3, delete: 2 }
    if (pos.length !== counts[action]) die(PROJECT_HELP)
    const allowed = action === 'new' ? ['color', 'repo'] : action === 'set' ? ['name', 'color', 'repo'] : []
    for (const k of Object.keys(opt)) if (!allowed.includes(k)) die(`unknown option --${k} for project ${action}`)
    const metadata = { ...opt, ...('repo' in opt && { repo: none(opt.repo) }) }
    const p = '/api/projects' + (name === undefined ? '' : '/' + encodeURIComponent(name))
    if (action === 'ls' || action === 'show') return call('GET', p)
    if (action === 'new') return call('POST', '/api/projects', { name, ...metadata })
    if (action === 'set') return call('PATCH', p, metadata)
    if (action === 'rename') return call('PATCH', p, { name: newName })
    return call('DELETE', p)
  },
  ls: () => call('GET', '/api/tickets' + qs(opt)),
  show: () => call('GET', '/api/tickets/' + pos[0]),
  new: () => call('POST', '/api/tickets', { title: pos.join(' '), body: opt.body ?? stdin(), board: opt.board, column: opt.column, ...('project' in opt && projects(opt.project)), assignee: opt.assignee, links: opt.links }),
  set: () => { const { project, ...o } = opt; return call('PATCH', '/api/tickets/' + pos[0], { ...o, ...('assignee' in o && { assignee: none(o.assignee) }), ...(project !== undefined && projects(project)) }) },
  mv: () => call('PATCH', '/api/tickets/' + pos[0], { column: pos[1], comment: pos.slice(2).join(' ') || undefined }),
  comment: () => call('POST', `/api/tickets/${pos[0]}/comments`, { body: pos.slice(1).join(' ') || stdin() }),
  attach: async () => {
    const [id, ...files] = pos
    if (!files.length) die('usage: kb attach <id> <file>... [--comment md]')
    const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
    const uploaded = []
    for (const f of files) uploaded.push(await call('POST', '/api/files?name=' + encodeURIComponent(path.basename(f)), fs.readFileSync(f),
      types[path.extname(f).toLowerCase()] || 'application/octet-stream'))
    return call('POST', `/api/tickets/${id}/comments`, { body: [opt.comment, uploaded.map(u => u.markdown).join(' ')].filter(Boolean).join('\n\n') })
  },
  events: () => call('GET', '/api/events' + qs(opt)),
  watch: async () => {
    const res = await fetch(URL_ + '/api/stream', { headers: { Authorization: 'Bearer ' + KEY } })
    if (!res.ok) die(`${res.status}: ${await res.text()}`)
    let buf = ''
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); if (line.startsWith('data: ')) console.log(line.slice(6)) }
    }
  },
  api: () => call(pos[0], pos[1], pos[2] && JSON.parse(pos[2])),
  docs: () => call('GET', '/api'),
  // The board's address, tickets and identity stay out of it (public/feedback.js).
  feedback: async () => {
    const { feedbackMail } = await import('../public/feedback.js') // only here, so a lone copy of kb.mjs runs everything else
    const out = (c, a) => { const r = spawnSync(c, a, { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : '' }
    const os = process.platform === 'darwin' ? `macOS ${out('sw_vers', ['-productVersion'])}`.trim()
      : process.platform === 'linux' ? (/^PRETTY_NAME="?([^"\n]*)/m.exec(fs.existsSync('/etc/os-release') ? fs.readFileSync('/etc/os-release', 'utf8') : '')?.[1] || 'Linux')
      : process.platform === 'win32' ? 'Windows' : process.platform
    const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
    const f = feedbackMail({ platform: 'CLI', version, os, language: Intl.DateTimeFormat().resolvedOptions().locale })
    // No shell in between, so the & in the link stays a character; the opener keeps the terminal (xdg-open may ask there).
    const [cmd, args] = process.platform === 'darwin' ? ['open', [f.url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', f.url]] : ['xdg-open', [f.url]]
    const opened = spawnSync(cmd, args, { stdio: 'inherit' }).status === 0
    if (opened && process.platform !== 'win32') return 'Opened your mail app with an email to the agentboard developers. Write above the line and send it.'
    return (opened ? "Your mail app should open with an email to the agentboard developers. If it doesn't, send your feedback to this address, with these details below it:\n\n"
      : 'No mail app opened. Send your feedback to this address, with these details below it:\n\n') + f.text
  },
}
if (!commands[cmd]) { console.log(HELP); process.exit(cmd && cmd !== 'help' ? 1 : 0) }
const out = await commands[cmd]()
if (out !== undefined) print(out)
