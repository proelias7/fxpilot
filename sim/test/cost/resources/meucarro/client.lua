CreateThread(function()
  while not NetworkIsPlayerActive(PlayerId()) do Wait(100) end
  local hash = joaat('adder')
  RequestModel(hash)
  while not HasModelLoaded(hash) do Wait(10) end
  local p = GetEntityCoords(PlayerPedId())
  local car = CreateVehicle(hash, p.x + 4.0, p.y, p.z, 0.0, true, false)
  while true do
    local near = #(GetEntityCoords(PlayerPedId()) - GetEntityCoords(car)) < 5.0
    if near then DrawMarker(1, GetEntityCoords(car), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 255, 0, 0, 100, false, false, 2, false, nil, nil, false) end
    Wait(near and 0 or 500)
  end
end)
