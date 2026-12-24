-- Converte o resultado em algo que o JSON carrega: vetores viram tabelas, funções/userdata viram texto.
local function plain(v, depth)
    local t = type(v)
    if t == 'vector2' then return { x = v.x, y = v.y } end
    if t == 'vector3' then return { x = v.x, y = v.y, z = v.z } end
    if t == 'vector4' then return { x = v.x, y = v.y, z = v.z, w = v.w } end
    -- JSON não tem infinito nem NaN.
    if t == 'number' and (v ~= v or v == math.huge or v == -math.huge) then return tostring(v) end
    if t == 'function' or t == 'userdata' or t == 'thread' then return tostring(v) end
    if t ~= 'table' then return v end
    if depth > 6 then return tostring(v) end
    -- Só a sequência 1..n é lista: o json.encode recusa chaves misturadas, e a resposta nunca chegaria.
    local n, list = #v, true
    for k in pairs(v) do
        if math.type(k) ~= 'integer' or k < 1 or k > n then
            list = false
            break
        end
    end
    local out = {}
    for k, item in pairs(v) do
        out[list and k or tostring(k)] = plain(item, depth + 1)
    end
    return out
end

-- Executa Lua vindo do núcleo. Aceita expressão ("GetEntityCoords(PlayerPedId())") ou bloco com `return`.
-- Vários valores de retorno voltam como lista.
function AgentEval(code)
    local fn, err = load('return ' .. code)
    if not fn then fn, err = load(code) end
    if not fn then return { ok = false, error = err } end
    local r = table.pack(pcall(fn))
    if not r[1] then return { ok = false, error = tostring(r[2]) } end
    if r.n <= 2 then return { ok = true, result = plain(r[2], 0) } end
    local list = {}
    for i = 2, r.n do list[i - 1] = plain(r[i], 0) end
    return { ok = true, result = list }
end
