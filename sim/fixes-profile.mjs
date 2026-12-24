// O que o motor conta a src/profile.ts, para as medidas de desempenho. Entram no pacote como os outros FIXES de
// build.mjs: um trecho que não existe mais derruba o build.
//
// Cada thread leva a origem dela (a função do script, com arquivo e linha). O motor já saía do Lua ao entrar e ao sair
// de uma thread; aqui essas duas chamadas passam a dizer também de quem ela é, sem uma travessia a mais.
export const PROFILE_FIXES = {
  'core/engine/manager.ts': [
    [`    this.#ticks++\n`, `    this.#ticks++\n    this.profile?.tick()\n`],
    [
      `    this.#calls.push({ resource, runtime, start: null, end: null })\n`,
      `    this.#calls.push({ resource, runtime, start: null, end: null })\n    this.profile?.push(resource)\n`,
    ],
    [`    this.#countTime()\n    this.#calls.pop()\n`, `    this.#countTime()\n    this.#calls.pop()\n    this.profile?.pop()\n`],
    [`    this.#lastCall = now\n`, `    this.#lastCall = now\n    this.profile?.charge(now)\n`],
    [
      `    this.#ticking.push(resource)\n`,
      `    this.#ticking.push(resource)\n    this.profile?.started(resource)\n  }

  /** De dentro para fora, as linhas dos scripts que estão rodando agora. */
  frames() {
    const found = []
    for (let i = this.#calls.length - 1; i >= 0; i--) {
      const { runtime, start, end } = this.#calls[i]!
      try {
        for (const { file, line } of runtime?.walkStack({ start, end }) ?? []) found.push({ file, line })
      } catch {
        // Sem a linha: a contagem não depende dela.
      }
    }
    return found
`,
    ],
  ],
  'core/engine/resource.ts': [
    [
      `      submitBoundary: (which, id) => manager.submitBoundary(which, id),\n`,
      `      submitBoundary: (which, id) => manager.submitBoundary(which, id),\n      profile: manager.profile?.scripts(this),\n`,
    ],
  ],
  'core/natives/registry.ts': [
    [`      const native = this.#byHash.get(hash)\n      const mock`, `      const native = this.#byHash.get(hash)\n      if (native !== undefined) this.counted?.(native)\n      const mock`],
    [`    const mock = this.#mocks.get(native.hash)\n    return invokeDirectly(`, `    this.counted?.(native)\n    const mock = this.#mocks.get(native.hash)\n    return invokeDirectly(`],
  ],
  'core/engine/natives/oxmysql.ts': [
    [`        const callback = (given: JsValue, isPromise`, `        manager.profile?.query(method, values)\n        const callback = (given: JsValue, isPromise`],
  ],
  'core/scripting/javascript.ts': [
    [
      `  get lua(): LuaRuntime {\n    throw`,
      `  /** Os bytes que os scripts usam. Percorre a memória toda: 20 ms com 30 MB. */
  get heapUsed(): number {
    return Number(/^memory used +\\d+ +(\\d+)/m.exec(this.#runtime.dumpMemoryUsage())?.[1] ?? 0)
  }

  get lua(): LuaRuntime {\n    throw`,
    ],
  ],
  'core/scripting/runtime.ts': [
    [
      `      'stackFrame',\n`,
      `      'enterThread',
      state.hostFunction((args) => {
        host.submitBoundary('start', args.integer(1))
        host.profile?.enter(Number(args.get(2)))
      }),
      'leaveThread',
      state.hostFunction((args) => {
        host.profile?.leave(Number(args.get(1)))
        host.submitBoundary('start', null)
      }),
      'siteOf',
      state.hostFunction((args) => {
        const [kind, name, source, line] = args.all()
        return host.profile?.site(String(kind), String(name), String(source), Number(line)) ?? 0
      }),
      'waitsAt',
      state.hostFunction((args) => {
        const [site, file, line] = args.all()
        host.profile?.waitsAt(Number(site), String(file), Number(line))
      }),
      'stackFrame',\n`,
    ],
  ],
  'core/scripting/lua/scheduler.lua': [
    [
      `local stackFrame = host.stackFrame\n`,
      `local stackFrame = host.stackFrame
local enterThread, leaveThread, siteOf, waitsAt = host.enterThread, host.leaveThread, host.siteOf, host.waitsAt
local debug_getupvalue = debug.getupvalue\n`,
    ],
    [
      `local function newThread(fn)\n`,
      `
-- A origem de cada função que vira thread, pelo número que o host deu a ela: 0 para as que não têm uma.
local sites, known = setmetatable({}, { __mode = 'k' }), {}
local givenFn, givenKind, givenName

-- Um evento ou uma chamada embrulha a função do script em outra: a origem da próxima thread é a de \`fn\`.
function fiverunner.from(fn, kind, name)
    givenFn, givenKind, givenName = fn, kind, name
end

local function siteFor(fn, kind)
    local name = ''
    if givenFn ~= nil then
        fn, kind, name = givenFn, givenKind, givenName or ''
        givenFn = nil
    end
    if type(fn) ~= 'function' then
        return 0
    end
    local site = sites[fn]
    if site then
        return site
    end
    local info = debug_getinfo(fn, 'S')
    if string_sub(info.source, 1, 2) ~= '@@' then
        -- O callback de uma NUI vem dentro de uma função do scheduler.
        for i = 1, 8 do
            local upvalue, value = debug_getupvalue(fn, i)
            if upvalue == nil then
                break
            end
            if type(value) == 'function' then
                local inner = debug_getinfo(value, 'S')
                if string_sub(inner.source, 1, 2) == '@@' then
                    info, kind = inner, 'nui'
                    break
                end
            end
        end
    end
    local source = string_sub(info.source, 1, 2) == '@@' and string_sub(info.source, 3) or ''
    local key = kind .. ':' .. source .. ':' .. info.linedefined
    site = known[key]
    if not site then
        site = siteOf(kind, name, source, info.linedefined)
        known[key] = site
    end
    sites[fn] = site
    return site
end

local function newThread(fn, kind)\n`,
    ],
    [`        id = lastId,\n`, `        id = lastId,\n        site = siteFor(fn, kind or 'thread'),\n        turns = 0,\n`],
    [
      `-- Handles the outcome of resuming a thread, as FiveM does. Returns whether\n`,
      `-- Quanto a última thread que parou pediu para esperar, em ms: -1 se acabou ou espera outra coisa.
local waited = -1

-- Em que linha uma thread que volta logo faz o Wait dela, que o host guarda.
local function locateWait(thread)
    for level = 0, 8 do
        local info = debug_getinfo(thread.co, level, 'Sl')
        if info == nil then
            return
        end
        if string_sub(info.source, 1, 2) == '@@' then
            return waitsAt(thread.site, string_sub(info.source, 3), info.currentline)
        end
    end
end

local function sleeps(thread, ms)
    waited = ms < 1e9 and ms or 1e9
    if waited < 50 then
        thread.turns = thread.turns + 1
        if thread.turns == 20 then
            locateWait(thread)
        end
    end
end

-- Handles the outcome of resuming a thread, as FiveM does. Returns whether\n`,
    ],
    [`    local co = thread.co\n    if not ok then\n`, `    local co = thread.co\n    waited = -1\n    if not ok then\n`],
    [`        enqueue(thread, -toInt64(wait))\n`, `        enqueue(thread, -toInt64(wait))\n        sleeps(thread, wait)\n`],
    [`    elseif kind == 'nil' then\n        enqueue(thread, 0)\n`, `    elseif kind == 'nil' then\n        enqueue(thread, 0)\n        sleeps(thread, 0)\n`],
    [`    submitBoundaryStart(thread.boundary)\n    local yielded`, `    enterThread(thread.boundary, thread.site)\n    local yielded`],
    [`    clearBoundaryStart()\n    runningThreads[`, `    leaveThread(waited)\n    runningThreads[`],
    [`    local thread = newThread(fn)\n    local delay`, `    local thread = newThread(fn, 'timeout')\n    local delay`],
  ],
  'core/scripting/lua/events.lua': [
    [`                    Citizen.CreateThreadNow(function()\n`, `                    fiverunner.from(fn, 'event', eventName)\n                    Citizen.CreateThreadNow(function()\n`],
  ],
  'core/scripting/lua/refs.lua': [
    [`    local waited = Citizen.CreateThreadNow(function()\n`, `    fiverunner.from(ref, 'call')\n    local waited = Citizen.CreateThreadNow(function()\n`],
  ],
}
