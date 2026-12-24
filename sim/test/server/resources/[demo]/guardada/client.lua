local aberta = false

-- Uma NUI calada: nada fala com ela até o comando.
RegisterCommand('guardada', function()
    aberta = not aberta
    SetNuiFocus(aberta, aberta)
    SendNUIMessage({ aberta = aberta, vezes = 7 })
end, false)
