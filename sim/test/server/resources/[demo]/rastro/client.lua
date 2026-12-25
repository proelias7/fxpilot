apertos, comandos = 0, 0

RegisterCommand('rastro', function() TriggerServerEvent('rastro:pedir', 7, { nome = 'caixa' }) end, false)
RegisterCommand('rastro_errado', function()
    -- Nomes que ninguém trata: o erro de digitação.
    TriggerServerEvent('rastro:pdeir', 1)
    TriggerEvent('rastro:loca')
    for _ = 1, 5 do TriggerEvent('rastro:repetido', 'x') end
    TriggerEvent('rastro:grande', string.rep('a', 1000))
end, false)

RegisterNetEvent('rastro:resposta', function(saldo) SendNUIMessage({ action = 'resposta', saldo = saldo }) end)
RegisterNUICallback('visto', function(data, cb) cb({ ok = true, saldo = data.saldo }) end)
RegisterCommand('rastro_conta', function() LocalPlayer.state:set('rastro_teclas', { apertos, comandos }, false) end, false)
RegisterCommand('rastro_abrir', function() SetNuiFocus(true, true) end, false)

RegisterCommand('rastro_tecla', function() comandos = comandos + 1 end, false)
RegisterKeyMapping('rastro_tecla', 'Testar a tecla', 'keyboard', 'F6')

RegisterCommand('rastro_controle', function()
    CreateThread(function()
        local until_ = GetGameTimer() + 3000
        while GetGameTimer() < until_ do
            if IsControlJustPressed(0, 38) then apertos = apertos + 1 end
            Wait(0)
        end
    end)
end, false)
