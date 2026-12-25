AddEventHandler('playerConnecting', function(name, _, deferrals)
    deferrals.handover({ cidade = 'Teste', quem = name })
end)
