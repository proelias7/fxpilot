import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Hook } from '../engine/src/core/hook.ts'
import { Trace, type TraceHost } from '../src/trace.ts'

/** O bastante de um processo do motor para a gravação: os hooks são os dele. */
function process_(nui: boolean) {
  const commands = new (class {
    has = (name: string) => name === 'oi'
    invokeDirect(_name: string, _args: readonly string[], _source: string): void {}
  })()
  return {
    events: { onTrigger: new Hook<[string, Uint8Array, string]>() },
    states: { onChange: new Hook<unknown[]>(), get: () => undefined },
    console: { commands },
    defaultConsole: { commands: { has: () => false } },
    nui: nui ? { onMessage: new Hook<[string, string]>() } : undefined,
    oxmysql: nui ? undefined : new (class {
      query(): boolean {
        return true
      }
      execute(): boolean {
        return true
      }
      transaction(): boolean {
        return true
      }
    })(),
    resources: [],
    currentResource: { name: 'loja' },
  }
}

function setup(idle?: number) {
  const [server, client] = [process_(false), process_(true)]
  const connection = { query: () => [{}], execute: () => ({ affectedRows: 1 }), statement: () => ({ rows: [] }), blocked: () => false, release: () => {} }
  const database = new (class {
    connection() {
      return connection
    }
  })()
  const host = { server, now: () => 0, clients: () => [{ number: 1, manager: client, player: { netId: 1 } }], database: () => database }
  const trace = new Trace(host as unknown as TraceHost, idle)
  const attached = () => [
    ...[server, client].flatMap(({ events, states, console }) => [events.onTrigger.connected, states.onChange.connected, Object.hasOwn(console.commands, 'invokeDirect')]),
    client.nui!.onMessage.connected,
    Object.hasOwn(server.oxmysql!, 'query'),
    Object.hasOwn(database, 'connection'),
  ]
  return { trace, server, client, database, attached }
}

test('desligada, nada fica ligado; ligada, tudo; e stop desfaz', () => {
  const { trace, attached } = setup()
  assert.ok(attached().every((on) => !on))
  trace.start()
  assert.ok(attached().every((on) => on))
  trace.stop()
  assert.ok(attached().every((on) => !on))
})

test('sem leitura, desliga sozinha e guarda o que gravou', async () => {
  const { trace, server, attached } = setup(20)
  trace.start()
  server.events.onTrigger.run('loja:abriu', new Uint8Array([0x90]), '')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(trace.on, false)
  assert.ok(attached().every((on) => !on))
  assert.deepEqual(trace.read().lines, [{ t: 0, kind: 'event', way: 'local server', name: 'loja:abriu', from: 'loja', handled: false }])
})

test('guarda 2000 linhas, conta as que caíram, e só junta o que ainda não foi lido', () => {
  const { trace, server, database } = setup()
  trace.start()
  for (let i = 0; i < 2100; i++) server.events.onTrigger.run(`loja:${i}`, new Uint8Array([0x90]), '')
  const all = trace.read({ limit: 5000 })
  assert.deepEqual([all.lines.length, all.dropped, all.lines[0]!.name], [2000, 100, 'loja:100'])
  for (let i = 0; i < 2; i++) database.connection().execute('UPDATE contas SET saldo = 1', [])
  const [update] = trace.read({ since: all.cursor }).lines
  assert.deepEqual([update!.affected, update!.times], [1, 2])
  database.connection().execute('UPDATE contas SET saldo = 1', [])
  assert.equal(trace.read({ since: all.cursor + 1 }).lines.length, 1)
})

test('a marca do game_run não mexe no cursor de quem já gravava', () => {
  const { trace, server, attached } = setup()
  const own = trace.mark()
  server.events.onTrigger.run('loja:a', new Uint8Array([0x90]), '')
  assert.equal(trace.since(own).lines.length, 1)
  assert.ok(attached().every((on) => !on))
  trace.start()
  const mark = trace.mark()
  server.events.onTrigger.run('loja:b', new Uint8Array([0x90]), '')
  assert.equal(trace.since(mark).lines.length, 1)
  assert.equal(trace.on, true)
  assert.equal(trace.read().lines.length, 1)
})
