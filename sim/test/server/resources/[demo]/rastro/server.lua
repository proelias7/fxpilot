AddEventHandler('rastro:local', function() end)

RegisterNetEvent('rastro:pedir', function(valor)
    local src = source
    local saldo = MySQL.scalar.await('SELECT saldo FROM contas WHERE nome = @nome', { ['@nome'] = 'Agente' })
    pcall(MySQL.query.await, 'SELECT coluna_que_falta FROM contas WHERE id = ?', { valor })
    Player(src).state:set('rastro', valor, true)
    TriggerEvent('rastro:local', valor)
    TriggerClientEvent('rastro:resposta', src, saldo)
end)
