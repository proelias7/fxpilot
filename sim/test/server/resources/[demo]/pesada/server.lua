local historico = {}

RegisterNetEvent('pesada:posicao', function(onde)
    historico[#historico + 1] = { onde = onde, texto = ('x'):rep(500) .. #historico }
end)

local function nome(id)
    return MySQL.scalar.await('SELECT nome FROM itens WHERE id = ?', { id })
end

RegisterCommand('pesada_nomes', function()
    for i = 1, 20 do
        MySQL.scalar('SELECT nome FROM itens WHERE id = ' .. i, {}, function() end)
    end
end, true)

CreateThread(function()
    while true do
        nome(1)
        Wait(200)
    end
end)
