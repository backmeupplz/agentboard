// *Send feedback…*: the email the web app and `kb feedback` open, word for word as Plaintext writes its own (#1704).
// Only the app, the system and the language go in: never the board's address, tickets, people or keys.
export const SUPPORT = 'support@borodutch.com'

export function feedbackMail({ platform, version = '', build = '', os = '', device = '', language = '' }) {
  const v = version && ` ${version}`
  const subject = `Agentboard feedback (${platform}${v})`
  const details = [['App', `Agentboard ${platform}${v}${build && ` (${build})`}`], ['System', os], ['Device', device], ['Language', language]]
    .filter(([, x]) => x).map(([k, x]) => `${k}: ${x}\n`).join('')
  // encodeURIComponent leaves !'()* alone; mail apps differ on those, so encode them too.
  const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const body = `\n\n--\n${details}`
  return { subject, body, url: `mailto:${SUPPORT}?subject=${enc(subject)}&body=${enc(body.replace(/\n/g, '\r\n'))}`,
    text: `To: ${SUPPORT}\nSubject: ${subject}\n\n${details}` }
}

// This browser and system as the email names them, e.g. "Chrome 131 on macOS".
export function browserName(ua) {
  const b = [['Edge', /Edg\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /Firefox\/(\d+)/], ['Chrome', /Chrome\/(\d+)/], ['Safari', /Version\/(\d+)[.\d]* .*Safari/]]
    .map(([n, r]) => [n, ua.match(r)]).find(([, m]) => m)
  const os = [['Android', /Android/], ['iOS', /iPhone|iPad/], ['ChromeOS', /CrOS/], ['macOS', /Mac OS X/], ['Windows', /Windows/], ['Linux', /Linux/]].find(([, r]) => r.test(ua))
  return [b && `${b[0]} ${b[1][1]}`, os?.[0]].filter(Boolean).join(' on ')
}
