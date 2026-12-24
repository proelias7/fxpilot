RegisterNetEvent('painel:sacar', function(valor)
    local src = source
    local saldo = MySQL.scalar.await('SELECT saldo FROM contas WHERE nome = ?', { GetPlayerName(src) })
    if saldo < valor then return TriggerClientEvent('painel:saldo', src, saldo, 'Saldo insuficiente') end
    MySQL.update.await('UPDATE contas SET saldo = saldo - ? WHERE nome = ?', { valor, GetPlayerName(src) })
    TriggerClientEvent('painel:saldo', src, saldo - valor, 'Saque feito')
end)
