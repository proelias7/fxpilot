Entrada = { antes = GetIsLoadingScreenActive(), enviou = SendLoadingScreenMessage(json.encode({ aviso = 'quase' })) }
ShutdownLoadingScreen()
Entrada.depois = GetIsLoadingScreenActive()
exports('entrada', function() return Entrada end)
