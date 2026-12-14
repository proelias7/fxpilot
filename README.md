# fxpilot

Ambiente local de desenvolvimento FiveM para trabalhar com agentes de IA. Sobe banco, FXServer e client, junta os logs e dá ao agente um MCP para controlar o game e as NUIs sem usar teclado, mouse nem o foco da janela.

Uso exclusivo em desenvolvimento local. A bridge executa Lua arbitrário no servidor e no client.

## Partes

| Parte | Onde | O que faz |
|---|---|---|
| Núcleo | `src/` (Rust) | Um binário com três modos: `mcp`, `daemon` e `install` |
| Bridge | `bridge/agent_bridge/` (Lua) | Resource que executa as ações no game; vai embutida no binário |
| Interface | `ui/` (Tauri + React) | Janela com estado dos processos, logs e o game encaixado |

## Como funciona

- **Ações no client:** o núcleo fala com o DevTools da NUI do FiveM (`localhost:13172`) e chama um NUI callback da bridge. Não passa pelo servidor; cerca de 10 ms por chamada.
- **Lua no servidor:** rota HTTP da bridge em `http://127.0.0.1:30120/agent_bridge/`, protegida por token e restrita a `127.0.0.1` e a `server_mode "development"`. Cerca de 50 ms.
- **NUI:** clique, tecla e leitura de DOM vão pelo DevTools, sem mover o cursor.
- **Daemon:** processo residente, dono do banco e do FXServer que ele iniciar. Expõe uma API local (`daemon.listen`) usada pelo MCP e pela interface. O MCP o inicia sozinho quando precisa.
- **Logs do servidor:** completos quando o fxpilot inicia o servidor (saída do processo, também gravada em `logs/server.log`). Com o servidor iniciado por fora, só o que a bridge capturou desde que subiu.

## Instalação (instruções para o agente)

Siga na ordem. O fxpilot só roda em Windows (usa `.exe`, PowerShell e o protocolo `fivem://`). Todos os comandos são em PowerShell, a partir da pasta do repositório, salvo quando indicado. Não versione `fxpilot.toml`: ele tem os caminhos da máquina e já está no `.gitignore`.

Nunca invente caminhos, senhas ou nomes de banco. O que não der para descobrir com os comandos abaixo, pergunte ao usuário.

### 1. Pré-requisitos

Confira cada um e instale o que faltar, pedindo permissão ao usuário antes de instalar:

| Item | Como conferir | Se faltar |
|---|---|---|
| Git | `git --version` | `winget install Git.Git` |
| Visual Studio Build Tools (C++), exigido pelo Rust no Windows | `& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath` (sem saída = falta) | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` |
| Rust | `cargo --version` | `winget install Rustlang.Rustup` |
| Node.js 20+ (só para a interface e os testes) | `node --version` | `winget install OpenJS.NodeJS.LTS` |
| Servidor FiveM local com FXServer | pergunte a pasta ao usuário (é a que tem `server.cfg` e `resources/`) | — |
| MariaDB ou MySQL | `Get-Command mysqld -ErrorAction SilentlyContinue` ou `Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mysqld.exe"`; se não achar, pergunte ao usuário | — |
| Client FiveM | `Test-Path "$env:LOCALAPPDATA\FiveM\FiveM.exe"` | — |

Depois de instalar Rust ou Node, abra um novo PowerShell para o `PATH` ser atualizado.

### 1.1 Baixar o repositório

Se ainda não estiver nele:

```powershell
git clone https://github.com/proelias7/fxpilot.git
cd fxpilot
```

### 2. Conferir o cfg do servidor

O cfg que o servidor carrega no `+exec` precisa ter estas três linhas. Não invente valores: se alguma faltar, mostre ao usuário e peça para ele definir.

```cfg
set rcon_password "uma-senha"
set mysql_connection_string "server=127.0.0.1;uid=root;password=;database=nome_do_banco;port=3306"
set server_mode "development"
```

Sem `server_mode "development"` a bridge não abre a rota de Lua no servidor. Nunca ponha essa linha num cfg de produção.

Para `game_screenshot`, o servidor precisa da resource `screenshot-basic` iniciada.

### 3. Criar o `fxpilot.toml`

```powershell
Copy-Item fxpilot.example.toml fxpilot.toml
```

Troque cada `<...>` pelo caminho real, usando `/`, e confira as demais chaves. Para converter um caminho do Windows:

```powershell
"$env:LOCALAPPDATA\FiveM\FiveM.exe" -replace '\\', '/'
```

Chaves:

| Chave | Valor |
|---|---|
| `server.dir` | pasta do servidor |
| `server.exe` | FXServer relativo a `server.dir` |
| `server.args` | os mesmos argumentos que o usuário já usa para subir o servidor (veja o `.bat`/`.cmd` dele) |
| `server.cfg` | o cfg do `+exec`, relativo a `server.dir` |
| `server.endpoint` | `127.0.0.1:<porta do endpoint_add_tcp>` |
| `server.bridge_dir` | uma pasta dentro de `resources/`; o fxpilot cria `agent_bridge` nela |
| `db.bin_dir` | pasta que contém `mysqld.exe`, `mysqldump.exe` e `mysql.exe` |
| `client.exe` | caminho completo do `FiveM.exe` |
| `client.devtools` | deixe `127.0.0.1:13172` (DevTools da NUI do FiveM) |
| `daemon.listen` | deixe `127.0.0.1:30125`, ou outra porta livre |

O fxpilot grava ao lado do `fxpilot.toml` o token (`.bridge-token`), os logs (`logs/`) e os snapshots do banco (`snapshots/`). Sem `--config`, ele procura `fxpilot.toml` na pasta atual.

### 4. Compilar

Para pular a compilação, baixe o zip da [última release](https://github.com/proelias7/fxpilot/releases/latest): ele traz `fxpilot.exe`, `fxpilot-ui.exe` e o `fxpilot.example.toml`. Extraia numa pasta, crie o `fxpilot.toml` ao lado dos executáveis e use essa pasta como `<repo>\target\release` nos passos seguintes (o `--config` aponta para o `fxpilot.toml` dela). Nesse caso Rust e Node não são necessários.

```powershell
cargo build --release
```

Interface (opcional, precisa de Node.js e do WebView2, que já vem no Windows 10/11 atualizado):

```powershell
cd ui; npm install; npm run tauri build
```

O núcleo sai em `target/release/fxpilot.exe` e a interface em `ui/src-tauri/target/release/fxpilot-ui.exe`. A interface acha o `fxpilot.toml` subindo as pastas a partir do executável, ou pela variável `FXPILOT_CONFIG`.

### 5. Registrar o MCP no Claude Code

Rode na pasta do projeto do servidor, com os caminhos absolutos deste repositório:

```powershell
claude mcp add fxpilot --scope local -- "<repo>\target\release\fxpilot.exe" --config "<repo>\fxpilot.toml" mcp
```

Troque `<repo>` pelo caminho absoluto deste repositório (`(Get-Location).Path` dentro dele).

Outros clientes MCP (transporte stdio), por exemplo num `.mcp.json`:

```json
{
  "mcpServers": {
    "fxpilot": {
      "command": "<repo>\\target\\release\\fxpilot.exe",
      "args": ["--config", "<repo>\\fxpilot.toml", "mcp"]
    }
  }
}
```

### 6. Verificar

O MCP só aparece depois de reiniciar a sessão do cliente. Então, pelas tools:

1. `env_status` — mostra banco, servidor e client.
2. Se o banco não estiver no ar, `env_control` com `target: db`, `action: start`. Depois, se o servidor não estiver no ar, `target: server`, `action: start`. (`target: all` sobe banco, servidor e client, nessa ordem.)
3. `game_connect` — abre o FiveM, conecta e instala a bridge. O usuário escolhe o personagem, ou use `nui_snapshot` e `nui_click` na tela de seleção.
4. `game_state` — deve devolver posição e vida do player.

Se o servidor já estiver rodando por fora, `fxpilot.exe --config fxpilot.toml install` só instala a bridge.

## Tools do MCP

| Grupo | Tools |
|---|---|
| Game | `game_state`, `game_lua`, `game_run`, `game_screenshot`, `game_connect` |
| NUI | `nui_list`, `nui_snapshot`, `nui_click`, `nui_type`, `nui_key`, `nui_eval`, `nui_screenshot` |
| Ambiente | `env_status`, `env_control`, `server_command`, `logs` |
| Banco | `db_query`, `db_snapshot`, `db_restore`, `db_snapshots` |

`game_run` executa vários passos numa chamada, para no primeiro que falha e devolve o estado final do player e os erros novos dos três logs.

## Cuidados

- Número vindo de JSON chega ao Lua como inteiro. Antes de passar a uma native com parâmetro float, some `+ 0.0`.
- Parar o daemon com o servidor iniciado por ele deixa o FXServer sem ter para onde escrever. Pare o servidor antes (`env_control`).
- `db_restore` sobrescreve o banco atual com o snapshot.

## Testes

```powershell
cargo test
```

```powershell
node tests/e2e.mjs --reconnect
```

`cargo test` cobre as partes puras do núcleo. `tests/e2e.mjs` exercita as tools pelo MCP e exige o ambiente no ar, com o personagem dentro do jogo. Ele foi escrito contra um servidor específico (painel, comandos e tela de login próprios): em outro servidor, parte dos testes precisa de ajuste. Com `--reconnect` ele também derruba o client pelo servidor e testa a volta, escolhendo no login o personagem de `FXPILOT_E2E_CHARACTER`.

## Releases

Atualize a versão em `Cargo.toml`, `ui/src-tauri/Cargo.toml`, `ui/src-tauri/tauri.conf.json` e `ui/package.json`, registre no `CHANGELOG.md` e crie a tag:

```powershell
git tag v0.1.1; git push origin v0.1.1
```

Ou, sem push de tag: Actions → Release → Run workflow, com `tag` = `v0.1.1` (o workflow cria a tag no commit escolhido).

O workflow `Release` compila no Windows e publica o zip com `fxpilot.exe` e `fxpilot-ui.exe`.

## Licença

[MIT](LICENSE). Contribuições são bem-vindas por issues e pull requests.
