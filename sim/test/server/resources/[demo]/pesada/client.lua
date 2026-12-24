local function posicao()
    return GetEntityCoords(PlayerPedId())
end

-- A cada frame sem precisar.
CreateThread(function()
    while true do
        posicao()
        Wait(0)
    end
end)

-- A cada frame, mas desenha: certo.
CreateThread(function()
    while true do
        Wait(0)
        DrawMarker(1, 0.0, 0.0, 70.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 255, 0, 0, 100, false, false, 2, false, nil, nil, false)
    end
end)

-- De vez em quando: certo.
CreateThread(function()
    while true do
        Wait(1000)
        posicao()
    end
end)

CreateThread(function()
    while true do
        for i = 1, 300 do
            GetGameTimer()
        end
        SendNUIMessage({ hora = 1 })
        TriggerServerEvent('pesada:posicao', posicao())
        Wait(20)
    end
end)
