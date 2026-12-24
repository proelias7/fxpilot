import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { drawingPrompt, EMPTY_NOTE, parseDaemon, sameProject, SCAN_MS } from './register'

const HOME = 'C:/Users/ana'
const IMAGE = 'F:/x/fxpilot/drawings/shot.jpg'
const DAEMON = { url: 'http://127.0.0.1:30125', token: 't0k', config_dir: 'F:/x/fxpilot', server_dir: 'F:/x/server' }
const MESSAGE = { id: 'shot', player: 2, note: '  fix this door  ', path: IMAGE, at: '2026-12-23T00:00:00Z' }

type Setup = { cwd?: string; surfaces?: string[]; env?: Record<string, string>; daemon?: object | null; status?: number; drop?: boolean; message?: unknown }

/** O que há por baixo do mod: a sessão, a pasta de descoberta e o daemon, que entrega a mensagem uma vez só. */
function engine(on: On, { cwd = 'F:\\x\\server', surfaces = ['desktop'], env = {}, daemon = DAEMON, status = 200, drop = false, message = MESSAGE }: Setup = {}) {
  const seen = { polls: [] as Record<string, unknown>[], results: [] as unknown[], submitted: [] as { text: string; origin: { kind: string } }[], toasts: [] as string[], tokens: [] as string[] }
  let waiting: unknown = message
  mock.store(on)
  mock.env(on, { USERPROFILE: HOME, ...env })
  const clock = mock.clock(on, { now: 1000 })
  on('session.start', (_$, e) => ({ cwd: e.cwd }) as never)
  on('command.register', () => ({ value: undefined }) as never)
  on('session.surfaces', () => ({ value: surfaces }) as never)
  on('session.cwd', () => ({ value: cwd }))
  on('session.root', () => ({ value: cwd }) as never)
  on('session.id', () => ({ value: 's1' }) as never)
  on('fs.exists', (_$, e) => ({ value: daemon !== null && String(e.path).endsWith('.fxpilot/daemons') }))
  on('fs.list', () => ({ value: [{ name: '30125.json', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }) as never)
  on('fs.read', (_$, e) => ({ value: String(e.path).endsWith('30125.json') ? JSON.stringify(daemon) : '' }) as never)
  on('http.fetch', (_$, e) => {
    const body = JSON.parse(String(e.init?.body))
    let answer: unknown = { ok: true }
    if (e.url.endsWith('/agent/poll')) {
      seen.polls.push(body)
      seen.tokens.push(String(e.init?.headers?.['x-fxpilot-token']))
      answer = { message: waiting }
      waiting = null
    } else if (e.url.endsWith('/agent/result')) seen.results.push(body)
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify(answer) } }
  })
  on('prompt.submit', (_$, e) => {
    seen.submitted.push({ text: e.text, origin: e.origin })
    return drop && e.origin.kind === 'plugin' ? { drop: 'no' } : { text: e.text }
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(String((e as { text?: unknown }).text))
    return { value: undefined } as never
  })
  return { seen, clock }
}

const start = ($: Engine) => $.session.start({ cwd: '.', surface: 'desktop', isInteractive: false } as never)

describe('fxpilot rules', () => {
  test('a session is a daemon\'s when its folder is, is inside or holds one of the daemon\'s', () => {
    const dirs = ['F:/x/fxpilot', 'F:/x/server']
    expect(sameProject(['f:\\X\\Server\\'], dirs, HOME)).toBe(true)
    expect(sameProject(['F:/x/server/resources/a'], dirs, HOME)).toBe(true)
    expect(sameProject(['F:/x'], dirs, HOME)).toBe(true)
    expect(sameProject(['F:/x/server2'], dirs, HOME)).toBe(false)
    expect(sameProject(['D:/other', 'F:/x/server'], dirs, HOME)).toBe(true)
  })

  test('a drive root, / and the home folder never match by holding', () => {
    expect(sameProject(['F:\\'], ['F:/x/server'], HOME)).toBe(false)
    expect(sameProject(['/'], ['/srv/server'], '/home/ana')).toBe(false)
    expect(sameProject([HOME], [`${HOME}/server`], HOME)).toBe(false)
    expect(sameProject([HOME], [HOME], HOME)).toBe(true)
  })

  test('only a daemon on this machine is kept', () => {
    expect(parseDaemon(JSON.stringify(DAEMON))?.url).toBe(DAEMON.url)
    for (const url of ['http://10.0.0.2:30125', 'https://127.0.0.1:1', 'http://127.0.0.1.evil.com:1', 'http://localhost:1@evil.com'])
      expect(parseDaemon(JSON.stringify({ ...DAEMON, url }))).toBeUndefined()
    expect(parseDaemon('nonsense')).toBeUndefined()
  })

  test('an empty note still says what to do', () => {
    expect(drawingPrompt({ id: 'a', player: 1, note: '  ', path: IMAGE }).startsWith(`${EMPTY_NOTE}\n\n[Sent from fxpilot`)).toBe(true)
  })
})

describe('fxpilot drawings', () => {
  test('a message is submitted once, as the person\'s, and the daemon told it got in', async ($, on) => {
    const { seen, clock } = engine(on)
    await start($)
    await clock.advance(3000)
    expect(seen.submitted.length).toBe(1)
    expect(seen.submitted[0]?.text).toBe(`fix this door\n\n[Sent from fxpilot: my drawing over the game screen (player 2) is in the image "${IMAGE}". Read it before answering. The marks are mine, not part of the game.]`)
    expect(seen.submitted[0]?.origin).toMatchObject({ kind: 'plugin', asUser: true })
    expect(seen.results).toEqual([{ id: 'shot', delivered: true }])
    expect(seen.polls.length).toBe(3)
    expect(seen.tokens[0]).toBe('t0k')
    expect(seen.polls[0]).toEqual({ session: 's1', title: 'server', active_at: 1000, logs: true })
  })

  test('a second session start stacks no second loop', async ($, on) => {
    const { seen, clock } = engine(on)
    await start($)
    await start($)
    await clock.advance(2000)
    expect(seen.polls.length).toBe(2)
  })

  test('a dropped submit is reported undelivered, with a toast', async ($, on) => {
    const { seen, clock } = engine(on, { drop: true })
    await start($)
    await clock.advance(1000)
    expect(seen.results).toEqual([{ id: 'shot', delivered: false }])
    expect(seen.toasts.join()).toContain('user_drawing')
  })

  const LOG = { id: 'lines', kind: 'log', player: 1, note: 'why?', path: 'F:/x/fxpilot/drawings/lines.txt', text: 'why?\n\n[Sent from fxpilot: ...]\nboom\n[End of the log lines]' }

  test('a log message is submitted as it came, as the person\'s', async ($, on) => {
    const { seen, clock } = engine(on, { message: LOG })
    await start($)
    await clock.advance(3000)
    expect(seen.submitted.map(s => s.text)).toEqual([LOG.text])
    expect(seen.submitted[0]?.origin).toMatchObject({ kind: 'plugin', asUser: true })
    expect(seen.results).toEqual([{ id: 'lines', delivered: true }])
  })

  test('a dropped log is reported undelivered, with its own toast', async ($, on) => {
    const { seen, clock } = engine(on, { message: LOG, drop: true })
    await start($)
    await clock.advance(1000)
    expect(seen.results).toEqual([{ id: 'lines', delivered: false }])
    expect(seen.toasts.join()).toContain('your message did not get into the chat')
  })

  test('the desktop app, which reports no surface, gets the drawing', async ($, on) => {
    const { seen, clock } = engine(on, { surfaces: [], env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } })
    await start($)
    await clock.advance(1000)
    expect(seen.submitted.length).toBe(1)
    expect(seen.results).toEqual([{ id: 'shot', delivered: true }])
  })

  for (const [name, setup] of [
    ['nothing draws the session', { surfaces: [] }],
    ['it is a script run', { surfaces: [], env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } }],
    ['a conversation of the app started it', { surfaces: [], env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDECODE: '1' } }],
    ['no daemon is of this folder', { cwd: 'D:/elsewhere' }],
    ['there is no discovery folder', { daemon: null }],
  ] as const)
    test(`no poll when ${name}`, async ($, on) => {
      const { seen, clock } = engine(on, setup as Setup)
      await start($)
      await clock.advance(3000)
      expect(seen.polls).toEqual([])
      expect(seen.submitted).toEqual([])
    })

  test('a daemon that answers no is left until the next discovery read', async ($, on) => {
    const { seen, clock } = engine(on, { status: 404 })
    await start($)
    await clock.advance(SCAN_MS)
    expect(seen.polls.length).toBe(1)
    await clock.advance(1000)
    expect(seen.polls.length).toBe(2)
  })

  test('active_at moves on the person\'s prompts, not on the plugin\'s own', async ($, on) => {
    const { seen, clock } = engine(on)
    await start($)
    await clock.advance(2000)
    expect(seen.polls.at(-1)?.active_at).toBe(1000)
    await $.prompt.submit({ text: 'hello', wait: false, origin: { kind: 'composer' } })
    await clock.advance(1000)
    expect(seen.polls.at(-1)?.active_at).toBe(3000)
  })

  test('Read is allowed for the delivered image alone, and a deny beneath stands', async ($, on) => {
    let beneath: 'ask' | 'deny' = 'ask'
    const { clock } = engine(on)
    on('tool.check', () => ({ decision: beneath }))
    const check = async (tool: string, file_path: string) => (await $.tool.check({ tool, input: { file_path } })).decision
    expect(await check('Read', IMAGE)).toBe('ask')
    await start($)
    await clock.advance(1000)
    expect(await check('Read', 'f:\\x\\fxpilot\\drawings\\SHOT.jpg')).toBe('allow')
    expect(await check('Read', 'F:/x/fxpilot/drawings/other.jpg')).toBe('ask')
    expect(await check('Edit', IMAGE)).toBe('ask')
    beneath = 'deny'
    expect(await check('Read', IMAGE)).toBe('deny')
  })

  test('a path that is no local image is never submitted', async ($, on) => {
    const { seen, clock } = engine(on, { message: { ...MESSAGE, path: 'C:/Users/ana/.ssh/id_rsa' } })
    await start($)
    await clock.advance(2000)
    expect(seen.submitted).toEqual([])
  })
})
