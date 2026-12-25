//! Ações prontas (dar item, teleportar, curar…): receitas em Lua que o agente chama por nome. As embutidas valem para
//! os frameworks comuns; o que um servidor faz diferente é salvo em `actions.json`, ao lado do fxpilot.toml.

use crate::game::{Game, Side};
use anyhow::{Context, Result, anyhow, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Uma ação como fica no `actions.json`, sem o nome (a chave).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Saved {
    /// Começa com os argumentos entre chaves, quando há.
    pub description: String,
    pub side: Side,
    pub code: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Action {
    pub name: String,
    pub description: String,
    /// "built-in" ou "saved".
    pub origin: &'static str,
    pub side: Side,
    #[serde(skip)]
    pub code: String,
    /// Lua que roda antes, no client do player, para recusar argumentos que o servidor não sabe conferir.
    #[serde(skip)]
    check: &'static str,
}

impl Action {
    /// O nome e os argumentos, tirados do começo da descrição: `item {item, amount?}`.
    pub fn hint(&self) -> String {
        match self.description.starts_with('{').then(|| self.description.find('}')).flatten() {
            Some(end) => format!("{} {}", self.name, &self.description[..=end]),
            None => self.name.clone(),
        }
    }
}

const TELEPORT: &str = r#"
local ped = PlayerPedId()
local x, y, z = a.x, a.y, a.z
if not x or not y then
    local blip = GetFirstBlipInfoId(8)
    if blip == 0 then error('no waypoint on the map', 0) end
    local at = GetBlipInfoIdCoord(blip)
    x, y = at.x, at.y
end
x, y = x + 0.0, y + 0.0
local entity = GetVehiclePedIsIn(ped, false)
if entity == 0 then entity = ped end
if z then
    z = z + 0.0
else
    for height = 0, 1000, 50 do
        RequestCollisionAtCoord(x, y, height + 0.0)
        Wait(0)
        local found, ground = GetGroundZFor_3dCoord(x, y, height + 0.0, false)
        if found and found ~= 0 then
            z = ground
            break
        end
    end
    z = z or GetEntityCoords(ped).z
end
SetEntityCoords(entity, x, y, z, false, false, false, false)
if a.heading then SetEntityHeading(entity, a.heading + 0.0) end
local now = GetEntityCoords(ped)
return { x = now.x, y = now.y, z = now.z }
"#;

const HEAL: &str = r#"
local ped = PlayerPedId()
local dead = IsEntityDead(ped)
if dead and dead ~= 0 then
    local at = GetEntityCoords(ped)
    NetworkResurrectLocalPlayer(at.x, at.y, at.z, GetEntityHeading(ped), true, false)
    ped = PlayerPedId()
end
SetEntityHealth(ped, GetEntityMaxHealth(ped))
SetPedArmour(ped, math.floor(tonumber(a.armour) or 100))
ClearPedBloodDamage(ped)
return { health = GetEntityHealth(ped), armour = GetPedArmour(ped) }
"#;

/// O modelo só pode ser conferido no client.
const VEHICLE_CHECK: &str = r#"
if type(a.model) ~= 'string' or a.model == '' then error('missing model', 0) end
local exists = IsModelInCdimage(GetHashKey(a.model))
if not exists or exists == 0 then error('unknown vehicle model: ' .. a.model, 0) end
"#;

/// No servidor: muitas bases apagam o veículo que um client cria.
const VEHICLE: &str = r#"
local function yes(value) return value and value ~= 0 end
local function wait_for(limit, done)
    local at = GetGameTimer() + limit
    while not done() do
        if GetGameTimer() > at then return false end
        Wait(50)
    end
    return true
end
local ped = GetPlayerPed(src)
local at = GetEntityCoords(ped)
local vehicle = CreateVehicle(GetHashKey(a.model), at.x, at.y, at.z, GetEntityHeading(ped), true, true)
if not wait_for(5000, function() return yes(DoesEntityExist(vehicle)) end) then error('the vehicle was not created: ' .. a.model, 0) end
local bucket = GetPlayerRoutingBucket(src)
if bucket ~= 0 then SetEntityRoutingBucket(vehicle, bucket) end
SetPedIntoVehicle(ped, vehicle, -1)
-- Uma base que apaga o veículo o faz logo depois.
Wait(500)
if not yes(DoesEntityExist(vehicle)) then error('something in this server deleted the vehicle', 0) end
local inside = wait_for(3000, function()
    if GetVehiclePedIsIn(ped, false) == vehicle then return true end
    SetPedIntoVehicle(ped, vehicle, -1)
    return false
end)
if not inside then error('the vehicle is there, but the player did not get in', 0) end
return { model = a.model, plate = GetVehicleNumberPlateText(vehicle) }
"#;

const WEAPON: &str = r#"
if type(a.weapon) ~= 'string' or a.weapon == '' then error('missing weapon', 0) end
local name = a.weapon:upper()
if name:sub(1, 7) ~= 'WEAPON_' then name = 'WEAPON_' .. name end
local ped, hash = PlayerPedId(), GetHashKey(name)
GiveWeaponToPed(ped, hash, math.floor(tonumber(a.ammo) or 250), false, true)
local has = HasPedGotWeapon(ped, hash, false)
if not has or has == 0 then error('the game did not give ' .. name, 0) end
return { weapon = name }
"#;

/// O que `item` e `money` têm em comum: qual framework está de pé e o player nele.
const FRAMEWORK: &str = r#"
local function started(resource) return GetResourceState(resource) == 'started' end
local function character(player)
    if not player then error('the player has no character yet', 0) end
    return player
end
local function qb() return character(exports['qb-core']:GetCoreObject().Functions.GetPlayer(src)) end
local function esx() return character(exports.es_extended:getSharedObject().GetPlayerFromId(src)) end
"#;

const ITEM: &str = r#"
local item, amount = a.item, math.floor(tonumber(a.amount) or 1)
if type(item) ~= 'string' or item == '' then error('missing item', 0) end
if amount < 1 then error('amount must be at least 1', 0) end
local framework, ok, why
if started('ox_inventory') then
    framework = 'ox_inventory'
    ok, why = exports.ox_inventory:AddItem(src, item, amount)
    ok = ok and true or false
elseif started('qbx_core') or started('qb-core') then
    framework, ok = 'qb', qb().Functions.AddItem(item, amount)
elseif started('es_extended') then
    framework = 'esx'
    esx().addInventoryItem(item, amount)
elseif started('vrp') then
    framework = 'vrp'
    local passport = vRP.Passport(src)
    if passport then
        ok = vRP.GenerateItem(passport, item, amount, true)
    else
        ok = vRP.giveInventoryItem(character(vRP.getUserId(src)), item, amount, true)
    end
else
    error('no known inventory or framework is running', 0)
end
if ok == false then error(framework .. ' refused the item ' .. item .. (why and ': ' .. tostring(why) or ''), 0) end
return { framework = framework, item = item, amount = amount }
"#;

const MONEY: &str = r#"
local amount, account = math.floor(tonumber(a.amount) or 0), a.account or 'cash'
if amount < 1 then error('amount must be at least 1', 0) end
local framework, ok
if started('qbx_core') or started('qb-core') then
    framework, ok = 'qb', qb().Functions.AddMoney(account, amount)
elseif started('es_extended') then
    framework = 'esx'
    esx().addAccountMoney(account == 'cash' and 'money' or account, amount)
elseif started('vrp') then
    framework = 'vrp'
    if account ~= 'cash' and account ~= 'bank' then error('vRP has only the accounts cash and bank', 0) end
    local passport = vRP.Passport(src)
    if passport then
        if account == 'bank' then
            ok = vRP.GiveBank(passport, amount)
        else
            ok = vRP.GenerateItem(passport, 'dollars', amount, true)
        end
    else
        local id = character(vRP.getUserId(src))
        if account == 'bank' then
            ok = vRP.giveBankMoney(id, amount)
        else
            ok = vRP.giveMoney(id, amount)
        end
    end
else
    error('no known framework is running', 0)
end
if ok == false then error(framework .. ' refused the money', 0) end
return { framework = framework, account = account, amount = amount }
"#;

const CLOTHES: &str = r#"
local slot, drawable, texture = math.tointeger(a.component), math.tointeger(a.drawable), math.tointeger(a.texture or 0)
if not slot or not drawable or not texture then error('component, drawable and texture are whole numbers', 0) end
local ped, limit = PlayerPedId(), a.prop and 7 or 11
if slot < 0 or slot > limit then error((a.prop and 'prop' or 'component') .. ' goes from 0 to ' .. limit, 0) end
local count = a.prop and GetNumberOfPedPropDrawableVariations(ped, slot) or GetNumberOfPedDrawableVariations(ped, slot)
-- 1 é o que o emulador diz de um slot que nenhuma resource traz.
if drawable >= count and count > 1 then error('drawable goes from 0 to ' .. (count - 1) .. ' on this slot', 0) end
if a.prop then
    if drawable < 0 then ClearPedProp(ped, slot) else SetPedPropIndex(ped, slot, drawable, texture, true) end
    if GetPedPropIndex(ped, slot) ~= math.max(drawable, -1) then error('the game did not put the prop on', 0) end
else
    SetPedComponentVariation(ped, slot, drawable, texture, 0)
    if GetPedDrawableVariation(ped, slot) ~= drawable or GetPedTextureVariation(ped, slot) ~= texture then error('the game did not dress it', 0) end
end
return { component = slot, drawable = drawable, texture = texture, prop = a.prop and true or nil, drawables = count > 1 and count or nil }
"#;

/// Comum a `model` e `object`: o modelo precisa existir e carregar.
const LOADED: &str = r#"
local function yes(value) return value and value ~= 0 end
if type(a.model) ~= 'string' or a.model == '' then error('missing model', 0) end
local hash = GetHashKey(a.model)
if not yes(IsModelInCdimage(hash)) then error('unknown model: ' .. a.model, 0) end
RequestModel(hash)
local until_ = GetGameTimer() + 5000
while not yes(HasModelLoaded(hash)) do
    if GetGameTimer() > until_ then error('the model did not load: ' .. a.model, 0) end
    Wait(0)
end
"#;

const MODEL: &str = r#"
if yes(IsModelAVehicle(hash)) then error(a.model .. ' is a vehicle: use the action vehicle', 0) end
SetPlayerModel(PlayerId(), hash)
Wait(0)
SetModelAsNoLongerNeeded(hash)
if GetEntityModel(PlayerPedId()) ~= hash then error('the player did not change: is ' .. a.model .. ' a ped model?', 0) end
return { model = a.model }
"#;

/// No client: um prop criado no servidor muitas bases apagam.
const OBJECT: &str = r#"
local distance = (tonumber(a.distance) or 2) + 0.0
local ped = PlayerPedId()
local at = GetOffsetFromEntityInWorldCoords(ped, 0.0, distance, 0.0)
local function create(networked)
    local object = CreateObject(hash, at.x, at.y, at.z, networked, networked, false)
    if not yes(object) or not yes(DoesEntityExist(object)) then return end
    SetEntityHeading(object, GetEntityHeading(ped))
    PlaceObjectOnGroundProperly(object)
    if a.frozen then FreezeEntityPosition(object, true) end
    return object
end
local object, note = create(true), nil
-- Some servers delete what a client creates on the network; a local prop is out of their reach.
if object then Wait(600) end
if not object or not yes(DoesEntityExist(object)) then
    object = create(false)
    note = 'this server deletes networked props created by a client, so this one is local: only this player sees it'
end
SetModelAsNoLongerNeeded(hash)
if not object then error('the object was not created: ' .. a.model, 0) end
local now = GetEntityCoords(object)
return { handle = object, model = a.model, x = now.x, y = now.y, z = now.z, note = note }
"#;

const CLEAR: &str = r#"
local function yes(value) return value and value ~= 0 end
local radius = (tonumber(a.radius) or 30) + 0.0
local me = PlayerPedId()
local center, mine = GetEntityCoords(me), GetVehiclePedIsIn(me, false)
local function driven(vehicle)
    if vehicle == mine then return true end
    for _, player in ipairs(GetActivePlayers()) do
        if GetVehiclePedIsIn(GetPlayerPed(player), false) == vehicle then return true end
    end
    return false
end
local function held(entity)
    local to = yes(IsEntityAttached(entity)) and GetEntityAttachedTo(entity) or 0
    return to ~= 0 and (to == mine or yes(IsPedAPlayer(to)))
end
local function sweep(pool, keep)
    local found = {}
    for _, entity in ipairs(GetGamePool(pool)) do
        if #(GetEntityCoords(entity) - center) <= radius and not keep(entity) then
            NetworkRequestControlOfEntity(entity)
            SetEntityAsMissionEntity(entity, true, true)
            found[#found + 1] = entity
            DeleteEntity(entity)
        end
    end
    return found
end
local swept = {
    vehicles = sweep('CVehicle', driven),
    peds = sweep('CPed', function(ped) return ped == me or yes(IsPedAPlayer(ped)) end),
    objects = sweep('CObject', held),
}
Wait(100)
local out, left = {}, 0
for kind, found in pairs(swept) do
    out[kind] = 0
    for _, entity in ipairs(found) do
        if yes(DoesEntityExist(entity)) then left = left + 1 else out[kind] = out[kind] + 1 end
    end
end
if left > 0 then out.left = left end
return out
"#;

fn built_in() -> Vec<Action> {
    let action = |name: &str, side, description: &str, code: String| Action {
        name: name.into(),
        description: description.into(),
        origin: "built-in",
        side,
        code,
        check: "",
    };
    vec![
        action(
            "clear",
            Side::Client,
            "{radius?} Deletes vehicles, peds and objects around (30 m), keeping players and their vehicles.",
            CLEAR.into(),
        ),
        action(
            "clothes",
            Side::Client,
            "{component, drawable, texture?, prop?} Wears a clothing piece; with prop true, component is the prop slot and drawable -1 removes it.",
            CLOTHES.into(),
        ),
        action("heal", Side::Client, "{armour?} Full health and armour; revives a dead player.", HEAL.into()),
        action(
            "item",
            Side::Server,
            "{item, amount?} Gives an item (ox_inventory, qb/qbx, esx, vRP). Take the name from the server's own item list: vRP accepts names that do not exist.",
            format!("{FRAMEWORK}{ITEM}"),
        ),
        action("model", Side::Client, "{model} Changes the player ped model.", format!("{LOADED}{MODEL}")),
        action("money", Side::Server, "{amount, account?} Gives money; account is cash (default) or bank.", format!("{FRAMEWORK}{MONEY}")),
        action(
            "object",
            Side::Client,
            "{model, distance?, frozen?} Creates a prop on the ground in front of the player (2 m); returns its handle.",
            format!("{LOADED}{OBJECT}"),
        ),
        action("teleport", Side::Client, "{x?, y?, z?, heading?} Without x and y, goes to the map waypoint.", TELEPORT.into()),
        Action {
            check: VEHICLE_CHECK,
            ..action("vehicle", Side::Server, "{model} Spawns a vehicle and puts the player in the driver seat.", VEHICLE.into())
        },
        action("weapon", Side::Client, "{weapon, ammo?} Gives a GTA weapon; where weapons are inventory items, use item.", WEAPON.into()),
    ]
}

/// Um literal de string Lua: o que não é ASCII imprimível, mais `"` e `\`, vai como `\ddd`, e nada escapa dele.
fn lua_literal(text: &str) -> String {
    let mut out = String::from("\"");
    for byte in text.bytes() {
        if (0x20..0x7f).contains(&byte) && byte != b'"' && byte != b'\\' {
            out.push(byte as char);
        } else {
            let _ = write!(out, "\\{byte:03}");
        }
    }
    out.push('"');
    out
}

/// Tira do erro do Lua a posição (`[string "..."]:3: `), que não diz nada a quem chamou a ação.
fn reason(error: &str) -> &str {
    error.strip_prefix("[string ").and_then(|rest| rest.split_once("]:")).and_then(|(_, rest)| rest.split_once(": ")).map_or(error, |x| x.1)
}

/// Uma gravação por vez neste processo: duas juntas perderiam uma.
static WRITING: Mutex<()> = Mutex::new(());

pub struct Actions {
    path: PathBuf,
}

impl Actions {
    /// `base` é a pasta do fxpilot.toml.
    pub fn new(base: &Path) -> Self {
        Self { path: base.join("actions.json") }
    }

    /// As salvas. Um arquivo quebrado é erro: regravar por cima perderia o que a pessoa escreveu.
    fn saved(&self) -> Result<BTreeMap<String, Saved>> {
        let text = match std::fs::read(&self.path) {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
            Err(e) => return Err(e).with_context(|| format!("não li {}", self.path.display())),
        };
        serde_json::from_slice(&text).with_context(|| format!("{} está quebrado: corrija-o ou apague-o", self.path.display()))
    }

    /// Embutidas e salvas, por nome; a salva substitui a embutida de mesmo nome.
    pub fn list(&self) -> Result<Vec<Action>> {
        let mut all: BTreeMap<String, Action> = built_in().into_iter().map(|a| (a.name.clone(), a)).collect();
        for (name, Saved { description, side, code }) in self.saved()? {
            all.insert(name.clone(), Action { name, description, origin: "saved", side, code, check: "" });
        }
        Ok(all.into_values().collect())
    }

    pub fn get(&self, name: &str) -> Result<Option<Action>> {
        Ok(self.list()?.into_iter().find(|a| a.name == name))
    }

    /// Grava a ação; com `code` vazio, apaga a salva.
    pub fn save(&self, name: &str, action: Saved) -> Result<()> {
        let valid = !name.is_empty() && name.len() <= 40 && name.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'));
        ensure!(valid, "nome inválido: {name:?} (use de 1 a 40 caracteres entre a-z, 0-9 e _)");
        let _writing = WRITING.lock().unwrap();
        let mut saved = self.saved()?;
        if action.code.trim().is_empty() {
            ensure!(saved.remove(name).is_some(), "não há ação salva com o nome {name}");
        } else {
            saved.insert(name.to_string(), action);
        }
        let tmp = self.path.with_extension(format!("json.{}.tmp", std::process::id()));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&saved)?).with_context(|| format!("não gravei {}", tmp.display()))?;
        std::fs::rename(&tmp, &self.path).with_context(|| format!("não gravei {}", self.path.display()))
    }

    /// Roda a ação `name` no player de `game`, com `args` em `a` e o id de servidor dele em `src`.
    pub async fn run(&self, game: &Game, name: &str, args: &Value) -> Result<Value> {
        let action = self.get(name)?.ok_or_else(|| anyhow!("não há a ação {name}: chame game_action sem `action` para ver a lista"))?;
        let args = if args.is_null() { json!({}) } else { args.clone() };
        let args = format!("local a = json.decode({})\n", lua_literal(&args.to_string()));
        let failed = |answer: &Value| {
            let error = reason(answer["error"].as_str().unwrap_or("erro sem mensagem"));
            anyhow!(
                "{name}: {error}. Se a função não serve para este servidor, ache a certa nos scripts dele e salve com game_action_save \
                 com o mesmo nome"
            )
        };
        let src = match action.side {
            Side::Client => "GetPlayerServerId(PlayerId())".to_string(),
            Side::Server => {
                let id = game.lua(Side::Client, &format!("{args}{}\nreturn GetPlayerServerId(PlayerId())", action.check)).await?;
                if id["ok"] == false {
                    return Err(failed(&id));
                }
                id["result"].as_i64().context("não descobri o id do player no servidor")?.to_string()
            }
        };
        let answer = game.lua(action.side, &format!("{args}local src = {src}\n{}", action.code)).await?;
        if answer["ok"] == false {
            return Err(failed(&answer));
        }
        Ok(answer["result"].clone())
    }

    /// Mostra um texto ao player: pela ação `say` salva, se há uma (servidor com chat próprio), ou pela da bridge.
    pub async fn say(&self, game: &Game, text: &str) -> Result<()> {
        let args = json!({ "text": text });
        if self.get("say")?.is_some() {
            return self.run(game, "say", &args).await.map(drop);
        }
        let answer = game.client("say", args).await?;
        ensure!(answer["ok"] != false, "{}", answer["error"].as_str().unwrap_or("a bridge não mostrou o texto"));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::testing::temp;

    #[test]
    fn literal_lua_nao_deixa_escapar() {
        assert_eq!(lua_literal("abc"), r#""abc""#);
        assert_eq!(lua_literal("a\"b\\c\nd\0"), r#""a\034b\092c\010d\000""#);
        // Acentos vão byte a byte, e `]]` não fecha nada num literal entre aspas.
        assert_eq!(lua_literal("é]]"), r#""\195\169]]""#);
    }

    #[test]
    fn tira_a_posicao_do_erro_do_lua() {
        assert_eq!(reason(r#"[string "local a = json.decode(..."]:3: falhou: x"#), "falhou: x");
        assert_eq!(reason("no waypoint on the map"), "no waypoint on the map");
    }

    fn saved(code: &str) -> Saved {
        Saved { description: "{item} do servidor".into(), side: Side::Server, code: code.into() }
    }

    #[test]
    fn salva_substitui_e_apaga() {
        let dir = temp("acoes");
        let actions = Actions::new(&dir);
        let names = |a: &Actions| a.list().unwrap().into_iter().map(|a| a.name).collect::<Vec<_>>();
        let built_in = ["clear", "clothes", "heal", "item", "model", "money", "object", "teleport", "vehicle", "weapon"];
        assert_eq!(names(&actions), built_in);
        actions.save("item", saved("return 1")).unwrap();
        actions.save("colete", saved("return 2")).unwrap();
        let item = actions.get("item").unwrap().unwrap();
        assert_eq!((item.origin, item.code.as_str(), item.hint().as_str()), ("saved", "return 1", "item {item}"));
        assert_eq!(actions.list().unwrap().len(), built_in.len() + 1);
        // Legível para a pessoa editar.
        assert!(std::fs::read_to_string(dir.join("actions.json")).unwrap().contains("\n  \"colete\""));
        actions.save("item", saved(" ")).unwrap();
        assert_eq!(actions.get("item").unwrap().unwrap().origin, "built-in");
        assert!(actions.save("item", saved("")).is_err());
        for bad in ["", "Com Espaço", &"a".repeat(41)] {
            assert!(actions.save(bad, saved("return 1")).is_err(), "{bad}");
        }
    }

    #[test]
    fn arquivo_quebrado_e_erro_e_fica_como_esta() {
        let dir = temp("acoes-quebradas");
        std::fs::write(dir.join("actions.json"), "{ nada").unwrap();
        let actions = Actions::new(&dir);
        for error in [actions.list().unwrap_err(), actions.save("x", saved("return 1")).unwrap_err()] {
            assert!(format!("{error:#}").contains("actions.json"), "{error:#}");
        }
        assert_eq!(std::fs::read_to_string(dir.join("actions.json")).unwrap(), "{ nada");
    }
}
