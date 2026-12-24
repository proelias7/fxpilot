-- Tabelas que a cópia do banco de teste não tem: o emulador as cria.
exports('dar', function(uid, skin, expira)
    return MySQL.insert.await('INSERT INTO skins_timed_grants (uid, skin_ref, expires_at) VALUES (?, ?, ?)', { uid, skin, expira })
end)
exports('vencidas', function(agora)
    return MySQL.query.await('SELECT id, uid, skin_ref FROM skins_timed_grants WHERE expires_at <= ? LIMIT 50', { agora })
end)
exports('tirar', function(id)
    MySQL.query.await('DELETE FROM skins_timed_grants WHERE id = ?', { id })
    MySQL.query.await('DELETE FROM skins_timed_grants WHERE uid = ? AND (skin_ref = ? OR skin_ref = ? OR skin_ref = ?)', { 0, 'a', 'b', 'c' })
end)
exports('loja', function()
    return MySQL.query.await('SELECT item, preco, dono FROM loja')
end)
exports('montada', function()
    local prefixo = 'mont'
    return MySQL.query.await('SELECT id, nome FROM ' .. prefixo .. 'ada WHERE nome = ?', { 'x' })
end)
exports('apelido', function(apelido)
    local coluna = 'apelido'
    MySQL.update.await('UPDATE skins_timed_grants SET ' .. coluna .. ' = ?', { apelido })
    return MySQL.scalar.await('SELECT ' .. coluna .. ' FROM skins_timed_grants LIMIT 1')
end)
exports('semid', function()
    local tabela = 'sem' .. 'id'
    MySQL.insert.await('INSERT INTO ' .. tabela .. ' (a) VALUES (?)', { 'x' })
    MySQL.insert.await('INSERT INTO ' .. tabela .. ' (a) VALUES (?)', { 'y' })
    return MySQL.scalar.await('SELECT a FROM ' .. tabela .. ' WHERE id = ?', { 2 })
end)
exports('palpite', function()
    return MySQL.query.await('SELECT valor FROM so_palpite WHERE chave = ?', { 'x' })
end)
exports('transacao', function()
    local tabela = 'em' .. 'transacao'
    return MySQL.transaction.await({
        { 'INSERT INTO skins_timed_grants (uid, skin_ref, expires_at) VALUES (?, ?, ?)', { 99, 'transacao', 1 } },
        { 'INSERT INTO ' .. tabela .. ' (n) VALUES (?)', { 5 } },
    })
end)

exports('log', function()
    return MySQL.query.await('SELECT nota FROM loja_log')
end)
-- A definição está num script que ninguém chama.
exports('criarAdiada', function()
    MySQL.query.await('CREATE TABLE IF NOT EXISTS adiada (id INT PRIMARY KEY, n INT NOT NULL DEFAULT 3)')
end)
exports('adiada', function()
    return MySQL.query.await('SELECT n FROM adiada')
end)
-- Integração que este servidor não usa.
exports('esx', function(identifier)
    return MySQL.query.await('SELECT identifier, money FROM users WHERE identifier = ?', { identifier })
end)
RegisterCommand('montada', function()
    local prefixo = 'mont'
    print(select(2, pcall(MySQL.query.await, 'SELECT * FROM ' .. prefixo .. 'ada')))
end, true)

CreateThread(function()
    if not pcall(MySQL.query.await, 'SELECT 1 FROM propria') then
        MySQL.query.await('CREATE TABLE propria (id INT AUTO_INCREMENT PRIMARY KEY, n VARCHAR(20))')
        MySQL.insert.await('INSERT INTO propria (n) VALUES (?)', { 'inicial' })
    end
end)
