-- Uma tela de personagem com cada tipo de controle que uma NUI usa, sobre a câmera do próprio script.
local cam

RegisterCommand('controles', function()
    local ped = PlayerPedId()
    local at = GetOffsetFromEntityInWorldCoords(ped, 0.0, 2.6, 0.5)
    SetEntityVisible(ped, false, false)
    cam = CreateCam('DEFAULT_SCRIPTED_CAMERA', true)
    SetCamCoord(cam, at.x, at.y, at.z)
    PointCamAtEntity(cam, ped, 0.0, 0.0, 0.1, true)
    RenderScriptCams(true, false, 0, true, true)
    SetNuiFocus(true, true)
    SendNUIMessage({ action = 'abrir' })
end, false)

RegisterNUICallback('fechar', function(_, cb)
    SetEntityVisible(PlayerPedId(), true, false)
    RenderScriptCams(false, false, 0, true, true)
    DestroyCam(cam, true)
    SetNuiFocus(false, false)
    cb('ok')
end)
