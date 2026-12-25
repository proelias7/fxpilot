-- POST http://127.0.0.1:30120/agent_bridge/<rota>, corpo JSON, header x-agent-token = convar agent_bridge_token
-- (o núcleo define o convar ao instalar). Só responde a 127.0.0.1 e com server_mode "development".
-- As ações do client não passam por aqui: vão pelo NUI callback em client.lua.

local lines, seq, partial = {}, 0, {}

-- Guarda as últimas 2000 linhas do console do servidor. Não usar print aqui dentro: entraria em laço.
RegisterConsoleListener(function(channel, message)
    local text = (partial[channel] or '') .. message
    for line in text:gmatch('([^\n]*)\n') do
        seq = seq + 1
        lines[seq] = { seq = seq, channel = channel, message = line }
        lines[seq - 2000] = nil
    end
    partial[channel] = text:match('([^\n]*)$')
end)

local routes = {}

function routes.eval(data)
    return AgentEval(data.code)
end

function routes.logs(data)
    local out = {}
    for i = math.max((data.since or 0) + 1, seq - 1999), seq do
        out[#out + 1] = lines[i]
    end
    return { lines = out, cursor = seq }
end

-- O /ai do jogo: quem digita espera aqui até o núcleo buscar pela rota `asks` (um long poll).
local asks, waiting, heard = {}, 0, nil

local function say(to, text)
    TriggerClientEvent('agent_bridge:say', to, text)
end

local function ask(source, _, raw)
    if source == 0 then return end
    local text = raw:match('^%s*%S+%s*(.-)%s*$')
    if text == '' then return say(source, 'Type /ai and what you need, e.g. /ai give me a rifle') end
    if waiting == 0 and (not heard or GetGameTimer() - heard > 5000) then
        return say(source, 'fxpilot is not listening. Is its window open?')
    end
    if #asks >= 20 then return say(source, 'Too many requests waiting. Try again.') end
    asks[#asks + 1] = { src = source, name = GetPlayerName(source), text = text }
end

function routes.asks(data)
    local deadline = GetGameTimer() + (data.wait_ms or 10000)
    waiting = waiting + 1
    while #asks == 0 and GetGameTimer() < deadline do Wait(100) end
    waiting = waiting - 1
    heard = GetGameTimer()
    local out = asks
    asks = {}
    return { asks = out }
end

function routes.say(data)
    say(data.to, data.text)
    return { ok = true }
end

-- `vRP.Funcao(...)` no Lua do servidor vindo do núcleo, só pelos eventos do Proxy do vRP.
local calls, rid = {}, 0

AddEventHandler('vRP:agent_bridge:proxy_res', function(id, rets)
    local answer = calls[id]
    if answer then
        calls[id] = nil
        answer(rets or {})
    end
end)

vRP = setmetatable({}, {
    __index = function(_, name)
        return function(...)
            if GetResourceState('vrp') ~= 'started' then error('vRP is not running', 0) end
            rid = rid + 1
            local id, p, rets = rid, promise.new(), nil
            calls[id] = function(value)
                rets = value
                p:resolve(value)
            end
            TriggerEvent('vRP:proxy', name, { ... }, 'agent_bridge', id)
            -- O vRP pode responder na hora ou depois.
            if not rets then
                SetTimeout(10000, function()
                    if calls[id] then
                        calls[id] = nil
                        p:resolve(false)
                    end
                end)
                rets = Citizen.Await(p)
                if not rets then error('vRP did not answer ' .. name, 0) end
            end
            local last = 0
            for index in pairs(rets) do
                last = math.max(last, math.floor(tonumber(index) or 0))
            end
            return table.unpack(rets, 1, last)
        end
    end,
})

if GetConvar('server_mode', '') == 'development' then
    RegisterCommand('ai', ask, false)

    SetHttpHandler(function(req, res)
        local token = GetConvar('agent_bridge_token', '')
        local route = routes[req.path:sub(2)]
        if token == '' or req.headers['x-agent-token'] ~= token or req.address:sub(1, 10) ~= '127.0.0.1:' or not route then
            res.writeHead(403)
            return res.send('forbidden')
        end

        req.setDataHandler(function(body)
            CreateThread(function()
                res.send(json.encode(route(json.decode(body))))
            end)
        end)
    end)
end
