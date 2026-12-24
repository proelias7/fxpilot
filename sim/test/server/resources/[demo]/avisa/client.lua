-- Uma NUI que diz aos scripts que está pronta, sem mostrar nada.
RegisterNUICallback('pronta', function(_, cb) cb('ok') end)
