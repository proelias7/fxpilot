local bag, bank = {}, 0
local api = {
    Passport = function() return 7 end,
    GenerateItem = function(id, item, amount)
        bag[#bag + 1] = { id, item, amount }
        return item ~= 'nada'
    end,
    -- Responde depois, como as funções que esperam o banco.
    GiveBank = function(_, amount)
        Wait(100)
        bank = bank + amount
    end,
}

AddEventHandler('vRP:proxy', function(member, args, identifier, rid)
    CreateThread(function()
        local rets = {}
        if api[member] then rets = { api[member](table.unpack(args)) } end
        TriggerEvent('vRP:' .. identifier .. ':proxy_res', rid, rets)
    end)
end)

exports('bag', function() return { bag = bag, bank = bank } end)
