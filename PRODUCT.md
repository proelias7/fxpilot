# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Tauri 2 (janela desktop no Windows, WebView2) + React + TypeScript + Vite. Núcleo em Rust separado da interface. Decidido pelo dono: Node/Electron foi descartado por consumo de memória.

## Users

Um desenvolvedor de servidores FiveM (o dono do projeto) que programa com agentes de IA. Usa a ferramenta o dia inteiro, no mesmo monitor do editor: a janela divide a tela com o editor, então costuma ficar estreita ou em meia tela.

## Product Purpose

fxpilot gerencia o ambiente local de desenvolvimento FiveM e dá a um agente de IA o controle do game. Sobe e para banco, FXServer e client; junta os logs do servidor, do client e das NUIs; e expõe um MCP local para o agente jogar, clicar em interfaces e ler estado. Sucesso: o desenvolvedor não inicia nada à mão e o agente testa o game sem tomar o teclado, o mouse ou o foco dele.

## Positioning

O controle do game não passa pelo sistema operacional: ações vão por natives do jogo e pelo DevTools da NUI. Por isso roda com a janela do game sem foco e responde em milissegundos, em vez de segundos por ação com entrada simulada.

## Operating Context

- Roda ao lado do editor e de uma sessão de agente (Claude Code).
- O núcleo (daemon) fica em segundo plano; a interface abre só quando o desenvolvedor quer ver o game, o estado dos processos ou os logs.
- O espaço principal da janela é o game encaixado; status e logs ficam ao redor.
- Ambiente: Windows, FXServer local, MariaDB local, client FiveM.

## Capabilities and Constraints

- Processos: banco, servidor e client, cada um com estado (rodando ou parado) e origem (iniciado pelo fxpilot ou por fora).
- Ações: iniciar, parar e reiniciar cada processo ou todos.
- Logs: servidor (completo só quando o fxpilot iniciou o servidor), client e console das NUIs; leitura incremental e filtro por texto.
- Game encaixado: a janela do FiveM é posicionada sobre uma área da interface. Não validado ainda.
- Uso exclusivo em desenvolvimento local; nunca em produção.
- Termos: "bridge" (resource que executa as ações no game), "daemon" (processo residente), "snapshot" (cópia do banco para resetar um teste).

## Brand Commitments

Nome: fxpilot (FX + copiloto de IA). Interface em português do Brasil.

## Evidence on Hand

Medições reais do núcleo: 10 ms por leitura de estado, 50 ms por Lua no servidor, cerca de 11 MB de memória em repouso. Sem logotipo nem identidade visual prévia.

## Product Principles

1. O game do desenvolvedor é dele: nada toma foco, teclado ou mouse.
2. Menos passos manuais: o que pode subir, reconectar ou se reinstalar sozinho, faz isso.
3. Erro aparece sem ser procurado: toda ação devolve o que quebrou nos logs.
4. Leve o bastante para ficar aberto o dia todo.
