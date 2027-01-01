#!/usr/bin/env node
// agentboard: kanban boards for AI agents and the humans watching them.
// Zero dependencies: node:http + node:sqlite + SSE.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(ROOT, 'public')
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
const FILES = path.join(DATA, 'files')
const SESSION_MS = 90 * 864e5
const MAX_UPLOAD = 25 << 20
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
// Only these are ever shown inline; every other upload is served as a download.
const INLINE_IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml', ...INLINE_IMAGES }
fs.mkdirSync(FILES, { recursive: true })

const db = new DatabaseSync(path.join(DATA, 'board.db'))
// Columns belong to a board (slugs are unique per board); a ticket's board is its column's board.
const COLUMNS_DDL = `id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, position REAL NOT NULL,
  board_id INTEGER NOT NULL DEFAULT 1 REFERENCES boards ON DELETE CASCADE, UNIQUE(board_id, slug)`
db.exec(`
PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('human','agent')),
  name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE, pass TEXT, key_hash TEXT UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, created_at INTEGER NOT NULL);
-- Board 1 is the default board: every call that names no board uses it.
CREATE TABLE IF NOT EXISTS boards(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
INSERT OR IGNORE INTO boards(id,name) VALUES (1,'main');
CREATE TABLE IF NOT EXISTS columns(${COLUMNS_DDL});
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL, repo TEXT);
CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  column_id INTEGER NOT NULL REFERENCES columns, project_id INTEGER REFERENCES projects ON DELETE SET NULL,
  assignee_id INTEGER REFERENCES users ON DELETE SET NULL, links TEXT NOT NULL DEFAULT '[]', position REAL NOT NULL,
  created_by INTEGER REFERENCES users ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS tickets_column ON tickets(column_id, position);
CREATE INDEX IF NOT EXISTS tickets_updated ON tickets(updated_at);
CREATE TABLE IF NOT EXISTS ticket_projects(ticket_id INTEGER NOT NULL REFERENCES tickets ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE, pos INTEGER NOT NULL, PRIMARY KEY(ticket_id, project_id));
CREATE INDEX IF NOT EXISTS ticket_projects_project ON ticket_projects(project_id);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, ticket_id INTEGER REFERENCES tickets ON DELETE CASCADE,
  user_id INTEGER REFERENCES users ON DELETE SET NULL, type TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_ticket ON events(ticket_id, id);
CREATE TABLE IF NOT EXISTS files(name TEXT PRIMARY KEY, original TEXT NOT NULL, size INTEGER NOT NULL,
  user_id INTEGER REFERENCES users ON DELETE SET NULL, created_at INTEGER NOT NULL);
`)
// v1: a ticket can carry several projects (ticket_projects, in order). tickets.project_id keeps the first one,
// so an older build still shows the main project after a rollback.
if (db.prepare('PRAGMA user_version').get().user_version < 1)
  db.exec('BEGIN; INSERT OR IGNORE INTO ticket_projects SELECT id, project_id, 0 FROM tickets WHERE project_id IS NOT NULL; PRAGMA user_version=1; COMMIT')
const stmts = new Map()
const q = sql => stmts.get(sql) ?? stmts.set(sql, db.prepare(sql)).get(sql)
const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e } }
const slugify = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const DEFAULT_BOARD = 1
const seedColumns = board => ['To Do', 'In Progress', 'In Review', 'External block', 'Done'].forEach((n, i) =>
  q('INSERT INTO columns(board_id,name,slug,position) VALUES (?,?,?,?)').run(board, n, slugify(n), i))
if (!q('SELECT 1 FROM columns').get()) seedColumns(DEFAULT_BOARD)
// v2: an "External block" column for tickets waiting on the outside world (store review, upstream PR, a person),
// right after In Review (or last). Added once: a human may delete or rename it afterwards.
if (db.prepare('PRAGMA user_version').get().user_version < 2)
  db.exec(`BEGIN; INSERT OR IGNORE INTO columns(name,slug,position) VALUES ('External block', 'external-block',
    coalesce((SELECT position FROM columns WHERE slug='in-review') + 0.5, (SELECT coalesce(max(position), -1) + 1 FROM columns)));
    PRAGMA user_version=2; COMMIT`)
// v3: several boards. Existing columns (and so their tickets) join the default board. SQLite can't drop the old
// UNIQUE(slug), so the columns table is rebuilt with the same ids; foreign keys must be off for that, outside the transaction.
if (db.prepare('PRAGMA user_version').get().user_version < 3) {
  const rebuild = !db.prepare("SELECT 1 FROM pragma_table_info('columns') WHERE name='board_id'").get()
  db.exec('PRAGMA foreign_keys=OFF')
  try {
    tx(() => db.exec((rebuild ? `CREATE TABLE columns_v3(${COLUMNS_DDL}); INSERT INTO columns_v3(id,name,slug,position) SELECT id,name,slug,position FROM columns;
      DROP TABLE columns; ALTER TABLE columns_v3 RENAME TO columns;` : '') + 'PRAGMA user_version=3'))
  } finally { db.exec('PRAGMA foreign_keys=ON') }
}

// v4: a ticket number can be reused, and several edits can share a millisecond.
// Keep revisions separate so migrating an existing board leaves its ticket rows intact.
tx(() => {
  if (db.prepare('PRAGMA user_version').get().user_version >= 4) return
  db.exec(`
    CREATE TABLE ticket_revisions(ticket_id INTEGER PRIMARY KEY REFERENCES tickets ON DELETE CASCADE,
      revision TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))));
    INSERT INTO ticket_revisions(ticket_id) SELECT id FROM tickets;
    CREATE TRIGGER ticket_created AFTER INSERT ON tickets BEGIN
      INSERT INTO ticket_revisions(ticket_id) VALUES (new.id);
    END;
    CREATE TRIGGER ticket_changed AFTER UPDATE ON tickets BEGIN
      UPDATE ticket_revisions SET revision=lower(hex(randomblob(16))) WHERE ticket_id=new.id;
    END;
    -- Joins can change the ticket without updating the tickets row.
    CREATE TRIGGER ticket_project_removed AFTER DELETE ON ticket_projects BEGIN
      UPDATE ticket_revisions SET revision=lower(hex(randomblob(16))) WHERE ticket_id=old.ticket_id;
    END;
    CREATE TRIGGER project_changed AFTER UPDATE OF name,repo ON projects WHEN old.name<>new.name COLLATE BINARY OR old.repo IS NOT new.repo BEGIN
      UPDATE ticket_revisions SET revision=lower(hex(randomblob(16))) WHERE ticket_id IN (SELECT ticket_id FROM ticket_projects WHERE project_id=new.id);
    END;
    CREATE TRIGGER column_renamed AFTER UPDATE OF slug ON columns WHEN old.slug<>new.slug BEGIN
      UPDATE ticket_revisions SET revision=lower(hex(randomblob(16))) WHERE ticket_id IN (SELECT id FROM tickets WHERE column_id=new.id);
    END;
    -- Only non-default tickets carry a board name.
    CREATE TRIGGER board_renamed AFTER UPDATE OF name ON boards WHEN new.id<>${DEFAULT_BOARD} AND old.name<>new.name COLLATE BINARY BEGIN
      UPDATE ticket_revisions SET revision=lower(hex(randomblob(16))) WHERE ticket_id IN
        (SELECT t.id FROM tickets t JOIN columns c ON c.id=t.column_id WHERE c.board_id=new.id);
    END;
    PRAGMA user_version=4;`)
})

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status } }
const need = (ok, status, msg) => { if (!ok) throw new HttpError(status, msg) }
const sha = s => createHash('sha256').update(s).digest('hex')
const hashPass = p => { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(p, salt, 32).toString('hex') }
const DUMMY_HASH = hashPass(randomBytes(8).toString('hex'))
// Always runs scrypt, so response time doesn't reveal whether the email exists.
const checkPass = (p, stored) => { const [salt, h] = String(stored || DUMMY_HASH).split(':'); return timingSafeEqual(scryptSync(p, salt, 32), Buffer.from(h, 'hex')) && !!stored }
const newKey = () => 'ab_' + randomBytes(24).toString('base64url')
const iso = ms => ms == null ? null : new Date(ms).toISOString()
const text = (v, name, max, required) => {
  if (v == null || v === '') { need(!required, 400, `${name} is required`); return v === '' ? '' : undefined }
  need(typeof v === 'string' && v.length <= max, 400, `${name} must be a string of at most ${max} chars`)
  return v
}

// --- lookups: writes and filters speak names (board name, column slug, project name, user name)
const boardId = v => {
  if (v == null || v === '') return DEFAULT_BOARD
  const r = q('SELECT id FROM boards WHERE name=?').get(String(v)); need(r, 400, `unknown board "${v}" (GET /api/boards lists them)`); return r.id
}
const columnId = (v, board = DEFAULT_BOARD) => {
  const r = q('SELECT id FROM columns WHERE board_id=? AND slug=?').get(board, slugify(v)); need(r, 400, `unknown column "${v}" (GET /api/board lists them)`); return r.id
}
const projectId = v => { if (!v) return null; const r = q('SELECT id FROM projects WHERE name=?').get(String(v)); need(r, 400, `unknown project "${v}"`); return r.id }
const getProject = name => { const r = q('SELECT * FROM projects WHERE name=?').get(name); need(r, 404, `project "${name}" not found`); return r }
// `projects` (a list of names) wins over `project` (one name, or null for none). Undefined when the body has neither.
function projectIds(b) {
  const v = b.projects !== undefined ? b.projects : b.project !== undefined ? (b.project ? [b.project] : []) : undefined
  if (v === undefined) return
  need(v === null || (Array.isArray(v) && v.length <= 20), 400, 'projects must be a list of at most 20 project names')
  return [...new Set((v ?? []).map(projectId).filter(Boolean))]
}
const setProjects = (ticketId, ids) => {
  q('DELETE FROM ticket_projects WHERE ticket_id=?').run(ticketId)
  ids.forEach((id, i) => q('INSERT INTO ticket_projects(ticket_id,project_id,pos) VALUES (?,?,?)').run(ticketId, id, i))
}
const projectOut = ({ name, color, repo }) => ({ name, color, repo })
function projectFields(b, cur = { color: '#6e7cff', repo: null }) {
  const name = text(b.name === undefined ? cur.name : b.name, 'name', 64, true)
  need(name.trim(), 400, 'name must not be blank')
  need(name !== '.' && name !== '..', 400, 'name must not be . or ..')
  const color = b.color === undefined ? cur.color : b.color
  need(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color), 400, 'color must be #rrggbb')
  const repo = b.repo === undefined ? cur.repo : b.repo
  need(repo === null || repo === '' || (typeof repo === 'string' && /^https?:\/\/\S+$/.test(repo) && repo.length < 2000), 400, 'repo must be an http(s) URL or null')
  if (repo) { let url; try { url = new URL(repo) } catch {} need(url?.hostname, 400, 'repo must be an http(s) URL or null') }
  return [name, color, repo || null]
}
const getBoard = name => { const r = q('SELECT id FROM boards WHERE name=?').get(name); need(r, 404, `board "${name}" not found`); return r }
// Not only dots: URLs collapse /boards/.. so such a board could never be renamed or deleted.
const boardName = v => { const name = text(v, 'name', 64, true); need(/^[\w.-]+$/.test(name) && /[^.]/.test(name), 400, 'name may contain letters, digits, _ . - only'); return name }
const userId = (v, me) => { if (!v) return null; if (v === 'me') return me.id; const r = q('SELECT id FROM users WHERE name=?').get(String(v)); need(r, 400, `unknown user "${v}"`); return r.id }
const links = v => {
  if (v == null) return undefined
  const a = Array.isArray(v) ? v : [v]
  need(a.length <= 50 && a.every(l => typeof l === 'string' && /^https?:\/\/\S+$/.test(l) && l.length < 2000), 400, 'links must be http(s) URLs')
  return JSON.stringify(a)
}

// `project` is the first of `projects`; the NULL placeholder only keeps its place in the JSON.
// `board` is only set (and sent) for tickets outside the default board, so default-board payloads stay as they were.
const TICKET_SQL = full => `SELECT t.id, t.title, ${full ? 't.body,' : ''} c.slug AS "column", NULL AS project,
  (SELECT json_group_array(p.name ORDER BY tp.pos) FROM ticket_projects tp JOIN projects p ON p.id=tp.project_id WHERE tp.ticket_id=t.id) AS projects,
  a.name AS assignee, t.assignee_id, t.links, t.position, cb.name AS created_by, t.created_at, t.updated_at, r.revision,
  CASE WHEN c.board_id<>${DEFAULT_BOARD} THEN (SELECT name FROM boards WHERE id=c.board_id) END AS board
  FROM tickets t JOIN columns c ON c.id=t.column_id JOIN ticket_revisions r ON r.ticket_id=t.id
  LEFT JOIN users a ON a.id=t.assignee_id LEFT JOIN users cb ON cb.id=t.created_by`
const ticketOut = row => {
  if (!row) return row
  const { board, ...r } = row, projects = JSON.parse(r.projects)
  return { ...r, project: projects[0] ?? null, projects, links: JSON.parse(r.links), created_at: iso(r.created_at), updated_at: iso(r.updated_at), ...(board && { board }) }
}
const getTicket = (id, full = true) => ticketOut(q(TICKET_SQL(full) + ' WHERE t.id=?').get(id))
const EVENT_SQL = `SELECT e.id, e.ticket_id, t.title AS ticket_title, u.name AS user, u.kind AS user_kind, e.type, e.body, e.created_at
  FROM events e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN tickets t ON t.id=e.ticket_id`
const eventOut = r => ({ ...r, created_at: iso(r.created_at) })
const addEvent = (ticketId, user, type, body = '') =>
  Number(q('INSERT INTO events(ticket_id,user_id,type,body,created_at) VALUES (?,?,?,?,?)').run(ticketId, user.id, type, body, Date.now()).lastInsertRowid)
const loadEvents = ids => ids.map(id => eventOut(q(EVENT_SQL + ' WHERE e.id=?').get(id)))

// --- realtime: every change is pushed to every open /api/stream
const streams = new Map() // res -> { userId, cred }
const emit = msg => { const s = `data: ${JSON.stringify(msg)}\n\n`; for (const res of streams.keys()) res.write(s) }
// Cut live streams whose credential was revoked (key rotated, user deleted, logged out).
const dropStreams = match => { for (const [res, who] of streams) if (match(who)) { streams.delete(res); res.end() } }
const ticketEvent = (id, eventIds) => ({ type: 'ticket', id, ticket: getTicket(id, false) ?? null, events: loadEvents(eventIds) })
const emitTicket = (id, eventIds) => emit(ticketEvent(id, eventIds))
setInterval(() => { for (const res of streams.keys()) res.write(': ping\n\n') }, 25e3).unref()

function filters(query, me) {
  const where = [], args = []
  if (query.project) query.project === 'none' ? where.push('NOT EXISTS (SELECT 1 FROM ticket_projects tp WHERE tp.ticket_id=t.id)')
    : (where.push('EXISTS (SELECT 1 FROM ticket_projects tp WHERE tp.ticket_id=t.id AND tp.project_id=?)'), args.push(projectId(query.project)))
  if (query.assignee) query.assignee === 'none' ? where.push('t.assignee_id IS NULL') : (where.push('t.assignee_id=?'), args.push(userId(query.assignee, me)))
  if (query.q) {
    const m = /^#?(\d+)$/.exec(query.q.trim())
    // ponytail: title LIKE scans every row (~ms at 50k); switch to FTS5 if bodies need searching
    m ? (where.push('t.id=?'), args.push(+m[1])) : (where.push("t.title LIKE ? ESCAPE '\\'"), args.push('%' + query.q.replace(/[\\%_]/g, '\\$&') + '%'))
  }
  return { where, args }
}

function listTickets(query, me) {
  const { where, args } = filters(query, me), board = boardId(query.board)
  where.push('c.board_id=?'), args.push(board)
  if (query.column) where.push('t.column_id=?'), args.push(columnId(query.column, board))
  const limit = Math.min(Math.max(+query.limit || 50, 1), 500), offset = Math.max(+query.offset || 0, 0)
  const order = query.column ? 't.position, t.id' : 't.updated_at DESC'
  return q(`${TICKET_SQL(query.full === '1')} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args, limit, offset).map(ticketOut)
}

function board(query, me) {
  const { where, args } = filters(query, me)
  // Counts are per column, so only this board's tickets show up in them.
  const counts = Object.fromEntries(q(`SELECT column_id, count(*) n FROM tickets t ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY column_id`)
    .all(...args).map(r => [r.column_id, r.n]))
  return {
    columns: q('SELECT id, name, slug FROM columns WHERE board_id=? ORDER BY position').all(boardId(query.board)).map(c => ({ slug: c.slug, name: c.name, count: counts[c.id] ?? 0 })),
    projects: q('SELECT name, color, repo FROM projects ORDER BY name').all(),
    users: q('SELECT name, kind FROM users ORDER BY kind DESC, name').all(),
  }
}

function createTicket(b, me) {
  const title = text(b.title, 'title', 500, true), body = text(b.body, 'body', 200000) ?? ''
  const board = boardId(b.board)
  const col = b.column ? columnId(b.column, board) : q('SELECT id FROM columns WHERE board_id=? ORDER BY position LIMIT 1').get(board).id
  const pids = projectIds(b) ?? []
  const row = [title, body, col, pids[0] ?? null, userId(b.assignee, me), links(b.links) ?? '[]', -Date.now(), me.id, Date.now(), Date.now()]
  const [id, ev] = tx(() => {
    const id = Number(q(`INSERT INTO tickets(title,body,column_id,project_id,assignee_id,links,position,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...row).lastInsertRowid)
    setProjects(id, pids)
    return [id, addEvent(id, me, 'created')]
  })
  emitTicket(id, [ev])
  return getTicket(id)
}

function updateTicket(id, b, me) {
  // Check both preconditions under the write lock. Broadcast only after commit.
  const [ticket, update] = tx(() => {
    const ids = patchTicket(id, b, me)
    return [getTicket(id), ids && ticketEvent(id, ids)]
  })
  if (update) emit(update)
  return ticket
}

function patchTicket(id, b, me) {
  const cur = q('SELECT * FROM tickets WHERE id=?').get(id)
  need(cur, 404, `ticket #${id} not found`)
  if (b.if_revision !== undefined) {
    need(typeof b.if_revision === 'string' && b.if_revision.length, 400, 'if_revision must be a non-empty string')
    need(q('SELECT revision FROM ticket_revisions WHERE ticket_id=?').get(id).revision === b.if_revision, 409, `ticket #${id} changed`)
  }
  const curCol = q('SELECT slug, name, board_id FROM columns WHERE id=?').get(cur.column_id)
  need(b.board === undefined || boardId(b.board) === curCol.board_id, 400, 'a ticket cannot move to another board')
  if (b.if_column != null) need(slugify(b.if_column) === curCol.slug, 409, `ticket #${id} is in "${curCol.slug}", not "${b.if_column}"`)
  const set = {}, edited = [], events = []
  const title = text(b.title, 'title', 500, false), body = text(b.body, 'body', 200000), l = links(b.links)
  if (title && title !== cur.title) set.title = title, edited.push('title')
  if (body !== undefined && body !== cur.body) set.body = body, edited.push('description')
  if (l !== undefined && l !== cur.links) set.links = l, edited.push('links')
  const pids = projectIds(b), curPids = q('SELECT project_id FROM ticket_projects WHERE ticket_id=? ORDER BY pos').all(id).map(r => r.project_id)
  const newPids = pids && pids.join() !== curPids.join() ? pids : null
  if (newPids) set.project_id = newPids[0] ?? null, edited.push('project')
  if (b.column !== undefined && columnId(b.column, curCol.board_id) !== cur.column_id) {
    set.column_id = columnId(b.column, curCol.board_id)
    events.push(['moved', `${curCol.name} → ${q('SELECT name FROM columns WHERE id=?').get(set.column_id).name}`])
    set.position = -Date.now() // moved tickets go to the top of their new column
  }
  if (b.position !== undefined) need(Number.isFinite(b.position), 400, 'position must be a number'), set.position = b.position
  if (b.assignee !== undefined && userId(b.assignee, me) !== cur.assignee_id) {
    set.assignee_id = userId(b.assignee, me)
    events.push(['assigned', set.assignee_id ? q('SELECT name FROM users WHERE id=?').get(set.assignee_id).name : ''])
  }
  if (edited.length) events.push(['edited', edited.join(', ')])
  const comment = text(b.comment, 'comment', 200000)
  if (comment) events.push(['comment', comment])
  if (!Object.keys(set).length && !events.length) return
  if (events.length) set.updated_at = Date.now()
  if (Object.keys(set).length) q(`UPDATE tickets SET ${Object.keys(set).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(set), id)
  if (newPids) setProjects(id, newPids)
  return events.map(([type, body]) => addEvent(id, me, type, body))
}

// --- users, auth
const userOut = (u, me) => ({ id: u.id, name: u.name, kind: u.kind, ...(me.kind === 'human' && { email: u.email }), has_key: !!u.key_hash, created_at: iso(u.created_at) })
const sessionToken = req => /(?:^|;\s*)ab_session=([^;]+)/.exec(req.headers.cookie || '')?.[1]
function authUser(req) {
  const h = req.headers.authorization
  if (h?.startsWith('Bearer ')) {
    const u = q('SELECT * FROM users WHERE key_hash=?').get(sha(h.slice(7).trim()))
    return u && { ...u, cred: 'key' }
  }
  const tok = sessionToken(req)
  const u = tok && q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.created_at>?').get(sha(tok), Date.now() - SESSION_MS)
  return u && { ...u, cred: 'session:' + sha(tok) }
}
function login(req, res, user) {
  const tok = randomBytes(32).toString('base64url')
  q('DELETE FROM sessions WHERE created_at<?').run(Date.now() - SESSION_MS)
  q('INSERT INTO sessions VALUES (?,?,?)').run(sha(tok), user.id, Date.now())
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `ab_session=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`)
}
// ponytail: in-memory limiter, resets on restart; fine for one process
const failures = new Map()
const LOGIN_WINDOW = 15 * 60e3, LOGIN_MAX = 10
function loginAllowed(ip) {
  const f = failures.get(ip)
  if (f && Date.now() - f.since > LOGIN_WINDOW) failures.delete(ip)
  return (failures.get(ip)?.n ?? 0) < LOGIN_MAX
}
const loginFailed = ip => { const f = failures.get(ip) ?? { n: 0, since: Date.now() }; f.n++; failures.set(ip, f) }
// Containers can create the owner from env on first start; otherwise a fresh install needs the one-time
// token printed at startup, so nobody else can claim it first.
if (!q('SELECT 1 FROM users').get() && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const local = process.env.ADMIN_EMAIL.split('@')[0].replace(/[^\w.-]/g, '')
  const name = process.env.ADMIN_NAME || (local && !['me', 'none'].includes(local.toLowerCase()) ? local.slice(0, 64) : 'admin')
  createUser({ kind: 'human', name, email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })
  console.log(`created owner ${name} <${process.env.ADMIN_EMAIL}> from ADMIN_EMAIL/ADMIN_PASSWORD`)
}
let setupToken = q('SELECT 1 FROM users').get() ? null : randomBytes(16).toString('hex')
function createUser(b) {
  need(['human', 'agent'].includes(b.kind), 400, 'kind must be "human" or "agent"')
  const name = text(b.name, 'name', 64, true)
  need(/^[\w.-]+$/.test(name) && !['me', 'none'].includes(name.toLowerCase()), 400, 'name may contain letters, digits, _ . - only')
  if (b.kind === 'human') {
    need(typeof b.email === 'string' && b.email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(b.email), 400, 'valid email required')
    need(typeof b.password === 'string' && b.password.length >= 8 && b.password.length <= 256, 400, 'password must be 8-256 chars')
    q('INSERT INTO users(kind,name,email,pass,created_at) VALUES (?,?,?,?,?)').run('human', name, b.email, hashPass(b.password), Date.now())
    return { user: q('SELECT * FROM users WHERE name=?').get(name) }
  }
  const key = newKey()
  q('INSERT INTO users(kind,name,key_hash,created_at) VALUES (?,?,?,?)').run('agent', name, sha(key), Date.now())
  return { user: q('SELECT * FROM users WHERE name=?').get(name), key }
}

// --- http plumbing
const readBody = (req, max) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0
  req.on('data', c => { size += c.length; if (size > max) { req.pause(); reject(new HttpError(413, `body over ${max} bytes`)) } else chunks.push(c) })
  req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject)
})
const json = async req => {
  const buf = await readBody(req, 1 << 20)
  if (!buf.length) return {}
  try { const v = JSON.parse(buf); need(v && typeof v === 'object' && !Array.isArray(v), 400, 'JSON body must be an object'); return v }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'invalid JSON body') }
}
const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(type === 'application/json' ? JSON.stringify(body) : body)
}
const created = (res, body) => { res.statusCode = 201; return body }
const human = me => need(me.kind === 'human', 403, 'humans only')
const ticketParam = s => { const n = +String(s).replace(/^#/, ''); need(Number.isInteger(n) && n > 0, 400, 'bad ticket id'); return n }

const routes = [
  ['GET', '/api', (req, res) => send(res, 200, fs.readFileSync(path.join(ROOT, 'API.md')), MIME['.md']), { public: true }],
  ['GET', '/api/health', () => ({ ok: true, version: VERSION }), { public: true }],
  ['POST', '/api/setup', async (req, res) => {
    const b = await json(req)
    need(setupToken, 409, 'already set up')
    need(typeof b.token === 'string' && b.token.length === setupToken.length && timingSafeEqual(Buffer.from(b.token), Buffer.from(setupToken)),
      403, 'setup token required: open the setup link printed in the server log')
    const { user } = createUser({ ...b, kind: 'human' }); setupToken = null; login(req, res, user); return userOut(user, user)
  }, { public: true }],
  ['POST', '/api/login', async (req, res) => {
    const ip = req.socket.remoteAddress
    need(loginAllowed(ip), 429, 'too many failed sign-ins; try again in 15 minutes')
    const b = await json(req), u = q("SELECT * FROM users WHERE email=? AND kind='human'").get(String(b.email ?? '').slice(0, 254))
    const ok = checkPass(String(b.password ?? '').slice(0, 256), u?.pass)
    if (!ok) loginFailed(ip)
    need(ok, 401, 'wrong email or password'); failures.delete(ip); login(req, res, u); return userOut(u, u)
  }, { public: true }],
  ['POST', '/api/logout', (req, res, me) => {
    q('DELETE FROM sessions WHERE token_hash=?').run(sha(sessionToken(req) ?? ''))
    dropStreams(w => w.cred === me.cred)
    res.setHeader('Set-Cookie', 'ab_session=; Path=/; Max-Age=0'); return { ok: true }
  }],
  ['GET', '/api/me', (req, res, me) => userOut(me, me)],
  ['GET', '/api/board', (req, res, me, p, query) => board(query, me)],
  ['GET', '/api/tickets', (req, res, me, p, query) => listTickets(query, me)],
  ['POST', '/api/tickets', async (req, res, me) => created(res, createTicket(await json(req), me))],
  ['GET', '/api/tickets/:id', (req, res, me, p) => {
    const t = getTicket(ticketParam(p.id)); need(t, 404, `ticket #${p.id} not found`)
    return { ...t, events: q(EVENT_SQL + ' WHERE e.ticket_id=? ORDER BY e.id').all(t.id).map(eventOut) }
  }],
  ['PATCH', '/api/tickets/:id', async (req, res, me, p) => updateTicket(ticketParam(p.id), await json(req), me)],
  ['POST', '/api/tickets/:id/comments', async (req, res, me, p) => {
    const id = ticketParam(p.id), body = text((await json(req)).body, 'body', 200000, true)
    need(q('SELECT 1 FROM tickets WHERE id=?').get(id), 404, `ticket #${id} not found`)
    const ev = tx(() => { q('UPDATE tickets SET updated_at=? WHERE id=?').run(Date.now(), id); return addEvent(id, me, 'comment', body) })
    emitTicket(id, [ev]); return created(res, loadEvents([ev])[0])
  }],
  ['DELETE', '/api/tickets/:id', (req, res, me, p) => {
    human(me); const t = getTicket(ticketParam(p.id), false); need(t, 404, `ticket #${p.id} not found`)
    const ev = tx(() => { q('DELETE FROM tickets WHERE id=?').run(t.id); return addEvent(null, me, 'deleted', `#${t.id} ${t.title}`) })
    emitTicket(t.id, [ev]); return { ok: true }
  }],
  ['GET', '/api/events', (req, res, me, p, query) => {
    const limit = Math.min(Math.max(+query.limit || 100, 1), 1000), args = [], where = []
    if (query.ticket) where.push('e.ticket_id=?'), args.push(ticketParam(query.ticket))
    if (query.after) where.push('e.id>?'), args.push(+query.after || 0)
    const w = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const rows = query.after ? q(`${EVENT_SQL} ${w} ORDER BY e.id LIMIT ?`).all(...args, limit)
      : q(`${EVENT_SQL} ${w} ORDER BY e.id DESC LIMIT ?`).all(...args, limit).reverse()
    return rows.map(eventOut)
  }],
  ['GET', '/api/stream', (req, res, me) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    res.write(': connected\n\n'); streams.set(res, { userId: me.id, cred: me.cred }); req.on('close', () => streams.delete(res))
  }],
  ['POST', '/api/files', async (req, res, me, p, query) => {
    // Keep a readable name, but only safe characters: it ends up in markdown and in Content-Disposition.
    const original = String(query.name || 'file').replace(/[^\w.\- ]+/g, '_').replace(/^[.\s]+/, '').slice(0, 120) || 'file'
    const ext = (/\.[a-z0-9]{1,10}$/i.exec(original)?.[0] ?? '').toLowerCase()
    const buf = await readBody(req, MAX_UPLOAD); need(buf.length, 400, 'empty upload')
    const name = randomBytes(16).toString('hex') + ext
    fs.writeFileSync(path.join(FILES, name), buf) // ponytail: files outlive deleted tickets; sweep unreferenced files if disk matters
    q('INSERT INTO files VALUES (?,?,?,?,?)').run(name, original, buf.length, me.id, Date.now())
    const url = '/files/' + name
    return created(res, { url, name: original, size: buf.length, image: ext in INLINE_IMAGES,
      markdown: ext in INLINE_IMAGES ? `![${original}](${url})` : `[${original}](${url})` })
  }],
  // --- boards (writes are humans only). Board 1 is the default; it can be renamed but not deleted.
  ['GET', '/api/boards', () => q('SELECT name FROM boards ORDER BY id').all()],
  ['POST', '/api/boards', async (req, res, me) => {
    human(me); const name = boardName((await json(req)).name)
    tx(() => seedColumns(Number(q('INSERT INTO boards(name) VALUES (?)').run(name).lastInsertRowid)))
    emit({ type: 'meta' }); return created(res, { name })
  }],
  ['PATCH', '/api/boards/:name', async (req, res, me, p) => {
    human(me); const id = getBoard(p.name).id, name = boardName((await json(req)).name)
    q('UPDATE boards SET name=? WHERE id=?').run(name, id); emit({ type: 'meta' }); return { name }
  }],
  ['DELETE', '/api/boards/:name', (req, res, me, p) => {
    human(me); const id = getBoard(p.name).id
    need(id !== DEFAULT_BOARD, 409, 'cannot delete the default board')
    const n = q('SELECT count(*) n FROM tickets t JOIN columns c ON c.id=t.column_id WHERE c.board_id=?').get(id).n
    need(!n, 409, `board still has ${n} tickets; delete them first`)
    q('DELETE FROM boards WHERE id=?').run(id); emit({ type: 'meta' }); return { ok: true }
  }],
  // --- columns (humans only), on the default board unless `board` says otherwise
  ['POST', '/api/columns', async (req, res, me) => {
    human(me); const b = await json(req), board = boardId(b.board), name = text(b.name, 'name', 64, true); need(slugify(name), 400, 'name needs a letter or digit')
    q('INSERT INTO columns(board_id,name,slug,position) VALUES (?,?,?,(SELECT coalesce(max(position),0)+1 FROM columns WHERE board_id=?))').run(board, name, slugify(name), board)
    emit({ type: 'meta' }); return created(res, { slug: slugify(name), name })
  }],
  ['PATCH', '/api/columns/:slug', async (req, res, me, p, query) => {
    human(me); const b = await json(req), board = boardId(query.board), id = columnId(p.slug, board)
    if (b.name !== undefined) { const name = text(b.name, 'name', 64, true); need(slugify(name), 400, 'name needs a letter or digit'); q('UPDATE columns SET name=?, slug=? WHERE id=?').run(name, slugify(name), id) }
    if (b.index !== undefined) {
      const ids = q('SELECT id FROM columns WHERE board_id=? AND id<>? ORDER BY position').all(board, id).map(r => r.id)
      ids.splice(Math.max(0, Math.min(+b.index || 0, ids.length)), 0, id)
      tx(() => ids.forEach((cid, i) => q('UPDATE columns SET position=? WHERE id=?').run(i, cid)))
    }
    emit({ type: 'meta' }); return q('SELECT name, slug FROM columns WHERE id=?').get(id)
  }],
  ['DELETE', '/api/columns/:slug', (req, res, me, p, query) => {
    human(me); const board = boardId(query.board), id = columnId(p.slug, board), n = q('SELECT count(*) n FROM tickets WHERE column_id=?').get(id).n
    need(!n, 409, `column still has ${n} tickets; move them first`)
    need(q('SELECT count(*) n FROM columns WHERE board_id=?').get(board).n > 1, 409, 'cannot delete the last column')
    q('DELETE FROM columns WHERE id=?').run(id); emit({ type: 'meta' }); return { ok: true }
  }],
  // --- projects (all authenticated users)
  ['GET', '/api/projects', () => q('SELECT name, color, repo FROM projects ORDER BY name').all()],
  ['GET', '/api/projects/:name', (req, res, me, p) => projectOut(getProject(p.name))],
  ['POST', '/api/projects', async (req, res) => {
    const row = projectFields(await json(req))
    q('INSERT INTO projects(name,color,repo) VALUES (?,?,?)').run(...row); emit({ type: 'meta' })
    return created(res, q('SELECT name, color, repo FROM projects WHERE name=?').get(row[0]))
  }],
  ['PATCH', '/api/projects/:name', async (req, res, me, p) => {
    const b = await json(req), cur = getProject(p.name), row = projectFields(b, cur)
    q('UPDATE projects SET name=?, color=?, repo=? WHERE id=?').run(...row, cur.id)
    emit({ type: 'meta' }); return q('SELECT name, color, repo FROM projects WHERE id=?').get(cur.id)
  }],
  ['DELETE', '/api/projects/:name', (req, res, me, p) => {
    q('DELETE FROM projects WHERE id=?').run(getProject(p.name).id); emit({ type: 'meta' }); return { ok: true }
  }],
  // --- people (writes are humans only)
  ['GET', '/api/users', (req, res, me) => q('SELECT * FROM users ORDER BY kind DESC, name').all().map(u => userOut(u, me))],
  ['POST', '/api/users', async (req, res, me) => {
    human(me); const { user, key } = createUser(await json(req)); emit({ type: 'meta' })
    return created(res, { ...userOut(user, me), ...(key && { key }) })
  }],
  ['POST', '/api/users/:name/key', (req, res, me, p) => {
    human(me); const key = newKey(), id = userId(p.name, me)
    q('UPDATE users SET key_hash=? WHERE id=?').run(sha(key), id); dropStreams(w => w.userId === id && w.cred === 'key'); return { key }
  }],
  ['DELETE', '/api/users/:name', (req, res, me, p) => {
    human(me); const id = userId(p.name, me); need(id !== me.id, 400, 'cannot delete yourself')
    q('DELETE FROM users WHERE id=?').run(id); dropStreams(w => w.userId === id); emit({ type: 'meta' }); return { ok: true }
  }],
].map(([method, pattern, fn, opts]) =>
  ({ method, fn, ...opts, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') }))

function serveFile(res, file, root, headers = {}) {
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'not found' })
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...headers })
  fs.createReadStream(file).pipe(res)
}
function serveUpload(res, name) {
  const ext = path.extname(name).toLowerCase(), row = q('SELECT original FROM files WHERE name=?').get(name)
  const filename = encodeURIComponent(row?.original ?? name)
  // Uploads are untrusted: sandboxed, never sniffed, and anything but a plain raster image is a download.
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  serveFile(res, path.join(FILES, name), FILES, ext in INLINE_IMAGES
    ? { 'Content-Type': INLINE_IMAGES[ext], 'Content-Disposition': `inline; filename*=UTF-8''${filename}`, 'Cache-Control': 'private, max-age=31536000, immutable' }
    : { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${filename}`, 'Cache-Control': 'private, no-cache' })
}
const VENDOR = { '/vendor/markdown-it.mjs': path.join(ROOT, 'node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs') }

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
  const url = new URL(req.url, 'http://x'), query = Object.fromEntries(url.searchParams)
  try {
    // CSRF: browsers always send Origin on cross-origin writes. Other *.ts.net hosts count as "same-site", so SameSite alone isn't enough.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin) {
      // X-Forwarded-Host comes from a reverse proxy (e.g. a Tailscale sidecar); a cross-site page can't set it without a CORS preflight.
      let host; try { host = new URL(req.headers.origin).host } catch {}
      need(host && [req.headers.host, req.headers['x-forwarded-host']].includes(host), 403, 'cross-origin request refused')
    }
    let pathname
    try { pathname = decodeURIComponent(url.pathname) } catch { throw new HttpError(400, 'bad url') }
    if (pathname.startsWith('/api')) {
      // Match encoded segments first: a slash inside a name is data, not a route separator.
      const route = routes.find(r => r.method === req.method && r.re.test(url.pathname))
      need(route, 404, `no route ${req.method} ${pathname} (GET /api for docs)`)
      const me = authUser(req)
      if (!route.public && !me) return send(res, 401, { error: 'unauthorized: send "Authorization: Bearer <key>"', setup: !q('SELECT 1 FROM users').get() })
      const params = Object.fromEntries(Object.entries(route.re.exec(url.pathname).groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]))
      const out = await route.fn(req, res, me, params, query)
      if (out !== undefined) send(res, res.statusCode, out)
      return
    }
    if (pathname.startsWith('/files/')) {
      if (!authUser(req)) return send(res, 401, { error: 'unauthorized' })
      return serveUpload(res, path.basename(pathname))
    }
    if (VENDOR[pathname]) return serveFile(res, VENDOR[pathname], ROOT)
    return serveFile(res, path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname), PUBLIC)
  } catch (e) {
    // Unread upload left on the socket: answer, then hang up instead of draining it.
    if (!req.complete) { res.setHeader('Connection', 'close'); res.on('finish', () => req.destroy()) }
    if (e instanceof HttpError) return send(res, e.status, { error: e.message })
    if (/UNIQUE constraint/.test(e.message)) return send(res, 409, { error: 'already exists: ' + e.message.split(': ').pop() })
    console.error(e); send(res, 500, { error: 'internal error' })
  }
})
server.listen(+(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  const base = `http://${process.env.HOST || '127.0.0.1'}:${server.address().port}`
  console.log(`agentboard on ${base}`)
  if (setupToken) console.log(`first run: create the owner account at ${base}/?setup=${setupToken}`)
})
export default server
