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
