-- O núcleo chama fetch('https://agent_bridge/run') no contexto desta NUI pelo DevTools (porta 13172):
-- não passa pelo servidor e não depende de foco, teclado ou mouse.
-- Todo número vindo de JSON recebe "+ 0.0" antes de ir para native com parâmetro float.

local actions = {}

function actions.state()
    local ped = PlayerPedId()
    local c = GetEntityCoords(ped)
    local veh = GetVehiclePedIsIn(ped, false)
    return {
        serverId = GetPlayerServerId(PlayerId()),
        coords = { x = c.x, y = c.y, z = c.z },
        heading = GetEntityHeading(ped),
        speed = GetEntitySpeed(ped),
        health = GetEntityHealth(ped),
        armour = GetPedArmour(ped),
        dead = IsEntityDead(ped),
        vehicle = veh ~= 0 and {
            model = GetDisplayNameFromVehicleModel(GetEntityModel(veh)),
            plate = GetVehicleNumberPlateText(veh),
            driver = GetPedInVehicleSeat(veh, -1) == ped,
        } or nil,
        interior = GetInteriorFromEntity(ped),
        nuiFocused = IsNuiFocused() and true or false,
        pauseMenu = IsPauseMenuActive(),
    }
end

function actions.eval(args)
    return AgentEval(args.code)
end

function actions.command(args)
    ExecuteCommand(args.command)
    return { ok = true }
end

-- Segura controles por `ms`. controls = { { id = 31, value = -1.0 }, ... }
function actions.controls(args)
    local ped = PlayerPedId()
    local from = GetEntityCoords(ped)
    local deadline = GetGameTimer() + args.ms
    while GetGameTimer() < deadline do
        for _, c in ipairs(args.controls) do
            SetControlNormal(0, c.id, c.value + 0.0)
        end
        Wait(0)
    end
    return { ok = true, moved = #(GetEntityCoords(ped) - from) }
end

-- Anda a pé até a coordenada (ou até um ponto relativo ao ped: dx = direita, dy = frente).
function actions.go_to(args)
    local ped = PlayerPedId()
    local target = args.x and vector3(args.x + 0.0, args.y + 0.0, args.z + 0.0)
        or GetOffsetFromEntityInWorldCoords(ped, (args.dx or 0) + 0.0, (args.dy or 0) + 0.0, 0.0)
    TaskFollowNavMeshToCoord(ped, target.x, target.y, target.z, (args.speed or 2) + 0.0, -1, 0.5, 0, 40000.0)
    -- Distância no plano: o Z do alvo relativo é o do ped, não o do chão.
    local deadline = GetGameTimer() + (args.timeoutMs or 15000)
    local distance = #(GetEntityCoords(ped).xy - target.xy)
    -- Para quando chega, no timeout ou quando o ped fica 1 s parado (o navmesh desistiu ou o alvo é inalcançável).
    local lastMoving = GetGameTimer() + 500
    while distance > 1.2 and GetGameTimer() < deadline and GetGameTimer() - lastMoving < 1000 do
        Wait(50)
        if GetEntitySpeed(ped) > 0.2 then lastMoving = GetGameTimer() end
        distance = #(GetEntityCoords(ped).xy - target.xy)
    end
    ClearPedTasks(ped)
    -- O navmesh para no ponto alcançável mais próximo; até 2 m do alvo conta como chegada.
    return { ok = distance <= 2.0, distance = distance }
end

-- Espera a expressão Lua ficar verdadeira, conferindo a cada frame.
function actions.wait_until(args)
    local fn, err = load('return ' .. args.code)
    if not fn then return { ok = false, error = err } end
    local start = GetGameTimer()
    local deadline = start + (args.timeoutMs or 5000)
    while GetGameTimer() < deadline do
        local ok, value = pcall(fn)
        if not ok then return { ok = false, error = tostring(value) } end
        if value then return { ok = true, elapsedMs = GetGameTimer() - start } end
        Wait(0)
    end
    return { ok = false, error = 'timeout', elapsedMs = GetGameTimer() - start }
end

-- Captura o cenário do jogo como data URI JPEG (a NUI não entra na captura).
function actions.screenshot(args)
    local p = promise.new()
    exports['screenshot-basic']:requestScreenshot({ encoding = 'jpg', quality = (args.quality or 0.6) + 0.0 }, function(data)
        p:resolve(data)
    end)
    return { data = Citizen.Await(p) }
end

-- Mostra um texto ao player: no chat, ou no feed do GTA quando o servidor não tem o chat padrão.
function actions.say(args)
    local text = tostring(args.text or '')
    if GetResourceState('chat') == 'started' then
        TriggerEvent('chat:addMessage', { color = { 247, 129, 53 }, multiline = true, args = { 'Claude', text } })
        return { ok = true }
    end
    BeginTextCommandThefeedPost('CELL_EMAIL_BCON')
    -- Cada componente leva até 99 bytes, e um caractere UTF-8 não pode ser cortado ao meio.
    local from = 1
    while from <= #text do
        local to = math.min(from + 98, #text)
        -- 0x80 a 0xBF é a continuação de um caractere.
        while to < #text and to > from and text:byte(to + 1) >= 0x80 and text:byte(to + 1) < 0xC0 do to = to - 1 end
        AddTextComponentSubstringPlayerName(text:sub(from, to))
        from = to + 1
    end
    EndTextCommandThefeedPostTicker(false, true)
    return { ok = true }
end

RegisterNetEvent('agent_bridge:say', function(text)
    actions.say({ text = text })
end)

-- pcall: um erro na ação sem resposta deixaria o fetch do núcleo pendurado para sempre.
RegisterNUICallback('run', function(data, cb)
    local ok, result = pcall(actions[data.action], data.args or {})
    cb(ok and result or { ok = false, error = tostring(result) })
end)
