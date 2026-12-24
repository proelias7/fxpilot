aberto, apertou = false, false

RegisterCommand('painel', function()
    aberto = true
    SetNuiFocus(true, true)
    SendNUIMessage({ action = 'abrir' })
end, false)

RegisterNUICallback('sacar', function(data, cb)
    TriggerServerEvent('painel:sacar', data.valor)
    cb({ ok = true })
end)

RegisterNUICallback('fechar', function(_, cb)
    aberto = false
    SetNuiFocus(false, false)
    cb('ok')
end)

RegisterNetEvent('painel:saldo', function(saldo, texto)
    SendNUIMessage({ action = 'saldo', saldo = saldo, texto = texto })
end)

CreateThread(function()
    while true do
        if IsControlJustPressed(0, 38) then apertou = true end
        Wait(0)
    end
end)

RegisterCommand('apertou', function() LocalPlayer.state:set('apertou', apertou, false) end, false)

RegisterKeyMapping('painel', 'Abrir o painel', 'keyboard', 'F5')
