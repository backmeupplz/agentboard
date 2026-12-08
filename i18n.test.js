import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const read = name => fs.readFileSync(new URL('./public/' + name, import.meta.url), 'utf8')
function load({ languages = ['en-US'], stored = null } = {}) {
  const window = {}, document = { documentElement: {} }
  vm.runInNewContext(read('i18n.js'), { window, document, navigator: { languages, language: languages[0] }, localStorage: { getItem: () => stored, setItem() {} } })
  return { ...window, i18n: window.i18n, document }
}
const { STRINGS, NAMES, LANGS, ATTRS, COLUMNS, ERRORS } = load().i18n
const placeholders = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()

test('every English key has a translation in every other language, and nothing extra', () => {
  const en = Object.keys(STRINGS.en).sort()
  assert.ok(LANGS.includes('ru'))
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(STRINGS[lang]).sort(), en, lang + ' keys')
    assert.ok(NAMES[lang], lang + ' has a display name')
    for (const key of en) {
      assert.equal(typeof STRINGS[lang][key], 'string', `${lang} ${key}`)
      assert.notEqual(STRINGS[lang][key].trim(), '', `${lang} ${key} is empty`)
      assert.deepEqual(placeholders(STRINGS[lang][key]), placeholders(STRINGS.en[key]), `${lang} ${key} placeholders`)
      // Leading/trailing spaces glue a phrase to a following element; they must survive translation.
      assert.equal(/^\s/.test(STRINGS[lang][key]), /^\s/.test(STRINGS.en[key]), `${lang} ${key} leading space`)
      assert.equal(/\s$/.test(STRINGS[lang][key]), /\s$/.test(STRINGS.en[key]), `${lang} ${key} trailing space`)
    }
  }
})

test('every key the frontend uses exists, and every key is used', () => {
  const app = read('app.js'), html = read('index.html')
  const used = new Set()
  for (const m of html.matchAll(new RegExp(`data-i18n(?:-(?:${ATTRS.join('|')}))?="([^"]*)"`, 'g'))) used.add(m[1])
  // Literal keys: tr('key', …) and both arms of tr(cond ? 'a' : 'b').
  const K = "'([A-Za-z]+(?:\\.[A-Za-z]+)*)'"
  for (const m of app.matchAll(new RegExp(`\\btr\\((?:[^'(),]*\\? )?${K}(?: : ${K})?`, 'g'))) { used.add(m[1]); if (m[2]) used.add(m[2]) }
  for (const key of used) assert.ok(Object.hasOwn(STRINGS.en, key), 'unknown key ' + key)
  for (const m of app.matchAll(/'(theme\.[a-z]+)'/g)) used.add(m[1]) // looked up through the THEMES table
  // Keys built at runtime: 'live.' + state, 'field.' + name, 'role.' + role, 'effort.' + effort.
  const dynamic = [...new Set([...app.matchAll(/\btr\('([a-z]+\.)' \+/g), ...app.matchAll(/const key = '([a-z]+\.)' \+/g)].map(m => m[1]))]
  assert.deepEqual(dynamic.sort(), ['effort.', 'field.', 'live.', 'role.'])
  // i18n.js itself looks up the default column names by slug and the server error messages through its ERRORS table.
  for (const slug of COLUMNS) used.add('col.' + slug)
  for (const [, key] of ERRORS) { assert.ok(Object.hasOwn(STRINGS.en, key), 'unknown key ' + key); used.add(key) }
  for (const key of Object.keys(STRINGS.en)) {
    assert.ok(used.has(key) || dynamic.some(p => key.startsWith(p)), 'unused key ' + key)
  }
  assert.ok(used.size > 80)
})

test('static markup keeps its English text in sync with the table', () => {
  const html = read('index.html')
  for (const m of html.matchAll(/data-i18n="([^"]+)">([^<]*)</g)) assert.equal(m[2], STRINGS.en[m[1]])
  for (const a of ATTRS) for (const m of html.matchAll(new RegExp(`<[^>]*data-i18n-${a}="([^"]+)"[^>]*>`, 'g'))) {
    assert.ok(m[0].includes(` ${a}="${STRINGS.en[m[1]]}"`), `${a} of ${m[1]}`)
  }
  assert.match(html, /<script src="\/i18n\.js"><\/script>/)
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/) // the CSP forbids inline scripts
})

test('detection, interpolation and fallbacks', () => {
  assert.equal(load().i18n.lang, 'en')
  assert.equal(load().document.documentElement.lang, 'en')
  assert.equal(load({ languages: ['ru-RU', 'en'] }).i18n.lang, 'ru')
  assert.equal(load({ languages: ['ru-RU'] }).document.documentElement.lang, 'ru')
  assert.equal(load({ languages: ['uk', 'RU'] }).i18n.lang, 'ru')
  assert.equal(load({ languages: ['fr'] }).i18n.lang, 'en')
  assert.equal(load({ languages: [] }).i18n.lang, 'en')
  assert.equal(load({ languages: ['ru'], stored: 'en' }).i18n.lang, 'en')
  assert.equal(load({ languages: ['en'], stored: 'ru' }).i18n.lang, 'ru')
  assert.equal(load({ languages: ['en'], stored: 'constructor' }).i18n.lang, 'en')

  const { i18n } = load({ languages: ['ru'] })
  assert.equal(i18n.t('signout.name', { name: 'Аня' }), 'Выйти (Аня)')
  assert.equal(i18n.t('ticket.deleteConfirm', { id: 7, title: '$& {id}' }), 'Удалить #7 «$& {id}»?')
  assert.equal(i18n.t('signout.name', {}), 'Выйти ({name})')
  assert.equal(i18n.t('no.such.key'), 'no.such.key')
  assert.equal(i18n.t('toString'), 'toString')
  assert.equal(i18n.set('en'), 'en'); assert.equal(i18n.t('close'), 'Close')
  assert.equal(i18n.set('de'), 'en')
  // Date formatting keeps the browser's regional variant of the UI language.
  assert.equal(load({ languages: ['en-GB', 'ru'] }).i18n.locale, 'en-GB')
  assert.equal(load({ languages: ['de-DE'] }).i18n.locale, 'en')
  assert.equal(load({ languages: ['en-GB', 'ru-RU'], stored: 'ru' }).i18n.locale, 'ru-RU')
})

test('default columns are translated by slug on screen; custom columns and English keep their names', () => {
  const ru = load({ languages: ['ru'] }).i18n, en = load().i18n
  // The server creates exactly these defaults (server.js); their slugs are what agents use.
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8')
  const defaults = JSON.parse('[' + /\[('To Do'[^\]]*)\]\.forEach/.exec(server)[1].replaceAll("'", '"') + ']')
  assert.deepEqual(defaults.map(ru.slugify), [...COLUMNS])
  assert.deepEqual([...COLUMNS].map(slug => ru.column(slug, 'server name')), ['К выполнению', 'В работе', 'На ревью', 'Внешняя блокировка', 'Готово'])
  assert.deepEqual(defaults.map(ru.columnName), ['К выполнению', 'В работе', 'На ревью', 'Внешняя блокировка', 'Готово'])
  assert.equal(ru.column('backlog', 'Backlog'), 'Backlog')
  assert.equal(ru.columnName('Backlog'), 'Backlog')
  assert.equal(ru.columnName('Бэклог'), 'Бэклог')
  assert.equal(ru.column('constructor', 'Constructor'), 'Constructor')
  assert.equal(en.column('to-do', 'To-do!'), 'To-do!') // English shows the name the owner chose
  assert.equal(en.columnName('In Progress'), 'In Progress')
})

test('known server errors are translated, unknown ones and English pass through', () => {
  const ru = load({ languages: ['ru'] }).i18n, en = load().i18n
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8')
  const cases = {
    'wrong email or password': 'Неверная эл. почта или пароль',
    'too many failed sign-ins; try again in 15 minutes': 'Слишком много неудачных попыток входа; попробуйте через 15 минут',
    'setup token required: open the setup link printed in the server log': 'Нужен токен настройки: откройте ссылку для настройки из лога сервера',
    'ticket #42 is in "in-progress", not "to-do"': 'Тикет #42 уже в колонке «В работе», а не «К выполнению»',
    'ticket #42 is in "backlog", not "done"': 'Тикет #42 уже в колонке «backlog», а не «Готово»',
    'ticket #7 not found': 'Тикет #7 не найден',
    'column still has 3 tickets; move them first': 'В колонке ещё есть тикеты (3); сначала переместите их',
    'title is required': 'Заполните поле «заголовок»',
    'name is required': 'Заполните поле «название»',
    'body must be a string of at most 200000 chars': 'Поле «описание»: не длиннее 200000 символов',
    'weird is required': 'Заполните поле «weird»',
    'color must be #rrggbb': 'Цвет должен быть в формате #rrggbb',
    'name needs a letter or digit': 'В названии нужна хотя бы одна латинская буква или цифра',
    'unknown column "x" (GET /api/board lists them)': 'Неизвестная колонка «x»',
    'project "testidea" has an agent role: only a human can rename or delete it': 'У проекта «testidea» задана роль агентов: переименовать или удалить его может только человек',
    'already exists: users.email': 'Уже существует: users.email',
    'unauthorized: send "Authorization: Bearer <key>"': 'Нужно войти',
  }
  for (const [msg, want] of Object.entries(cases)) {
    assert.equal(ru.error(msg), want, msg)
    assert.equal(en.error(msg), msg)
  }
  assert.equal(ru.error('something new went wrong'), 'something new went wrong')
  assert.equal(ru.error('wrong email or password!'), 'wrong email or password!') // matched whole only
  assert.equal(ru.error(undefined), '')
  // Every fixed (placeholder-free) English message in the table is one the server actually sends.
  for (const [re, key] of ERRORS) if (!/\{/.test(STRINGS.en[key])) {
    assert.ok(re.test(STRINGS.en[key]), key + ' pattern matches its English text')
    assert.ok(server.includes(`'${STRINGS.en[key]}'`) || server.includes(`'${STRINGS.en[key]}:`), key + ' is a server message')
  }
})
