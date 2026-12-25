# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/). Versões seguem [SemVer](https://semver.org/lang/pt-BR/).

## [Não lançado]

### Adicionado

- Interface: aba **Resources** no painel dos logs, no Emulator e no Game: todas as resources do servidor, por pasta, com iniciar, parar e reiniciar em cada uma, e parar a pasta inteira. Tem filtro, busca de resources novas no disco e, no Emulator, o tempo e a memória dos scripts de cada uma, com as mais pesadas primeiro. Parar uma leva junto quem depende dela, e o aviso diz quais; num restart, elas voltam. No Emulator, o que foi parado ali segue parado quando ele sobe de novo (`.sim/off.json`), até alguém o iniciar; o `server.cfg` não muda. Rotas `GET /resources` e `POST /resources/{start|stop|restart|refresh}`.
- Emulador: física nos veículos de rodas. Cada carro, moto e caminhão tem motor com marchas, pneus que perdem aderência, freio, freio de mão, suspensão, peso, inclinação, salto, queda, batida em parede, em objeto e em outro veículo (que é empurrado e amassa). Antes todos andavam igual, até 126 km/h. O `handling.meta` de uma resource iniciada vale para o veículo dela ou do jogo, e `SetVehicleHandlingFloat/Int/Vector/Field`, `SetVehicleEnginePowerMultiplier`, `SetVehicleEngineTorqueMultiplier`, `ModifyVehicleTopSpeed`, `SetVehicleReduceGrip` e as forças mudam o carro na hora. Sem `handling.meta`, um veículo do jogo usa a velocidade, a aceleração, o freio e a aderência dele, e o resto é o comum na classe. Só o veículo que anda gasta CPU. Barcos, aviões e helicópteros seguem com a direção simples.
- Emulador: tool `game_trace` (e `trace: true` no `game_run`), que mostra na ordem o que passa entre os scripts: eventos com quem manda e quem trata (`handled: false` no nome errado), mensagens e callbacks de NUI com a resposta, queries com linhas e erro, comandos e state bags. Desligada, não liga hook nenhum.
- Passos novos do `game_run`: `key` (tecla como a do jogador, dispara controles e RegisterKeyMapping) e `skip` (adianta até 2 horas o relógio do jogo e o `os.time`/`NOW()` dos scripts), só no Emulator, e `look_at`, que aponta a câmera para um ponto ou entidade, nos dois modos.
- Ações `clothes`, `model`, `object` e `clear` no `game_action`.
- Tool `asset_check` (Emulator): confere os arquivos de um mod de veículo, mapa, roupa, prop ou arma, com a resource iniciada ou parada: o que ele traz (nomes de spawn, props, drawables de roupa, armas, centro dos mapas, animações) e os problemas, do mais grave (arquivo ilegível, data_file que falta, memória acima de 16 MiB, textura, colisão, nome repetido), e o detalhe de um arquivo com `file`.
- Emulador: `world_look` diz em texto o que há em volta de um player: ele, a câmera e o foco da NUI, as entidades (com modelo, distância e a resource que as criou), markers, blips e textos na tela. `resource_info` resume o servidor (o que iniciou, o que não e por quê) ou detalha uma resource: manifest, arquivos, stream, exports, comandos, teclas, eventos, callbacks, entidades e erros dos logs.
- Emulador: `game_screenshot` aceita `camera`, uma câmera livre só para a foto, em volta de um alvo (frente, costas, lados, cima, três quartos; várias de uma vez) ou em coordenadas. A tela do usuário, os scripts e o ped não mudam.
- **Ask Claude** no preview: o ícone de conversa na barra de cada player abre um campo ali mesmo, sem cobrir o jogo. O pedido vai, com o player, a posição e o veículo, à conversa escolhida ao lado do campo (rota `POST /ask`), que é a mesma do desenho e dos logs, ou é colado numa janela do app do Claude. No jogo não há comando nenhum. Uma conversa com o plugin de antes do 0.1.2 aparece desabilitada (`outdated` em `GET /agents`).
- Interface: a lista de conversas (Ask Claude, logs e desenho) segue o visual do app, no lugar da lista padrão do navegador. Na barra do player ela abre entre a barra e o jogo, que encolhe enquanto isso, para não ficar atrás da janela dele.
- `user_drawing` aceita `agent`, um nome curto: o agente que usa `fxpilot call` vira um destino estável na janela, continua listado por 5 minutos entre as chamadas e recebe o pedido feito enquanto estava ocupado.
- Tools `game_action` (teleporte, cura, veículo, arma, item e dinheiro, para ox_inventory, qb/qbx, ESX e vRP), `game_action_save` (guarda em `actions.json` como o servidor faz cada uma) e `game_reply` (responde ao player no jogo).
- Emulador: as contas e os personagens que os players de teste criam ficam salvos entre reinícios e atualizações, com o que ganharam no jogo, em `.sim/players.json`; o banco real não muda. Um player de 2 a 4 sem personagem já entra com um pronto, copiado do mais completo do player 1, e a tela do servidor segue criando outros. `game_connect` com `new_account: true` entra como conta nova, sem personagem.
- Interface: no Emulator, **Add player** na lateral cria mais um player, até quatro. O preview se divide entre eles, e as divisórias mudam o tamanho de cada tela (duplo clique volta ao igual); no Game, o mesmo vale para os dois FiveM. O ícone de expandir na barra de um player, ou o do ícone dele na lateral, o põe no preview inteiro, com botões para ir aos outros e voltar. Cada player tem as abas de log e o comando dele. **Restart all** traz de volta quem estava dentro. Precisa do daemon que informa `sim.max_players`; com um mais antigo, são dois.
- Interface: iniciar e parar tudo num botão só, na barra do topo. Parado, ele mostra o play; com o Emulator, o servidor ou um FiveM rodando, mostra o pause e para tudo. Acompanha o que o agente inicia, o que ele para e o que cai sozinho, e não aceita clique enquanto algo muda de estado.
- Interface: a lateral é só uma coluna de ícones, com o estado de cada um. Clicar num ícone abre embaixo dele os botões de iniciar, reiniciar e parar (e, nos players, o de expandir).
- Interface: FPS, CPU e RAM na barra de cada player do Emulator, depois da posição, junto do Control. Nada mais fica por cima do preview. O FPS é o de cada tela; a CPU e a RAM, que só a primeira tela mostra, somam esta janela, o daemon que ela usa, o emulador e os navegadores das telas, sem contar outras cópias do fxpilot abertas no PC.
- Interface: a janela gasta menos memória: a de desenho só é criada no primeiro desenho e, com os logs recolhidos, as linhas saem da página.
- Interface: o limite de FPS do Emulator, em **Settings**, na barra do topo: 30 ou 60. Vale para todas as telas e para os scripts, como no jogo, e é um teto: num monitor de 200 Hz, 60 são 60.
- Interface: o botão de som na barra de cada player do Emulator cala só a tela dele, e a escolha fica lembrada. Os scripts não percebem: para eles, o som tocou.
- Modos Emulator (que se chamava Headless) e Game. O estado do servidor fica na barra do topo, no mesmo grupo do play (no Game, também o do banco), e a lateral mostra só os players: os do Emulator ou os FiveM. O agente escolhe o modo e a janela acompanha (`mode` no `/status`, rota `POST /mode/{emulator|game}`); trocar não inicia nem para nada.
- Emulador: a cada início copia o banco real sozinho, só lendo, sem precisar de `sim.seed`. Se o banco estiver parado, sobe só para a cópia. Quando não há cópia, o erro de quem não entra diz por que e o que fazer.
- Emulador: todas as tools de jogo, NUI, servidor, log e banco aceitam `env: "sim"` e agem num servidor simulado que roda as resources do disco sem FiveM, FXServer nem MariaDB. NUIs num navegador de verdade, numa janela WebView2 que o fxpilot põe no palco (quem testa clica, digita, arrasta e rola nela direto, e o agente usa a mesma página), dois players, banco em memória (com `sim.seed` para partir de um snapshot), relógio que corre enquanto a chamada espera o jogo, colisão lida dos mapas das resources (`.ybn` e `.ymap`) e a vista da câmera do jogo ao vivo na janela do fxpilot (linha "Simulator" e um lugar no palco): o player em terceira pessoa, peds, veículos, objetos, as paredes dos mapas das resources e o que os scripts desenham, sobre o mapa desenhado de Los Santos, baixado no primeiro uso para `~/.fxpilot/map`, ou o que vê a câmera de um script; **Map** e **City** mostram o mapa de cima (rotas `GET /sim/screen`, `POST /sim/view`, `POST /sim/connect` e `GET /map/{zoom}/{x}/{y}` do daemon). O console da janela mostra os logs do emulador e manda os comandos para ele; com o servidor de verdade também rodando, um seletor "Real / Simulator" diz de quem é (`env=sim` em `/logs`, `/command` e `/client-command`). `env_control` e `env_status` ganham `sim`. Precisa do Node 22. O motor é o FiveRunner (MIT).
- Emulador: mais de 350 natives que devolviam zero agora respondem, no client e no servidor: veículos (modelo, classe, partes, velocidade, pintura, reboque), armas e munição, queda, cenários, cenas sincronizadas, partículas, relacionamento, HUD e texto. O personagem é um boneco low poly, sem cabelo nem barba, com o rosto pintado e uma cor de pele só. O player 1 veste azul, o 2 roxo, o 3 verde-água e o 4 rosa, como nas etiquetas deles, e trocar de roupa muda só essa cor: o boneco não desenha peças, mas os scripts leem as que puseram. A garagem e a loja mostram o carro, a moto aparece com quem vai nela, e o servidor lê o que cada client fez nas entidades dele. Veículos e armas das resources saem dos `vehicles.meta` e `weapons.meta` delas.
- Emulador: ESC ou P abre o menu de pausa, que é o mapa da cidade, e de novo volta ao player. Uma interface com o foco recebe o ESC antes, e os scripts podem ver, abrir, fechar e impedir o menu, como no jogo. Um clique no mapa marca o destino (`/tpway`).
- Emulador: os players 1 e 2 lado a lado no palco (**P1 + P2**), ou só um deles. Cada tela diz de quem é num canto, em azul ou roxo, e o lado que está com o teclado fica destacado. A lateral ganha uma linha por player.
- Emulador: o mundo é desenhado umas 60 vezes por segundo, o dobro de antes. As interfaces dos scripts deixam de acompanhar monitores de 144 Hz ou mais, e o player que não está à vista não desenha o mundo e vai à metade dos quadros; os scripts dele seguem no mesmo ritmo.
- Emulador: a memória dos scripts cresce em passos maiores. Crescendo de 64 em 64 KB, cada passo disparava uma limpeza geral do Node, e com 4 players elas ocupavam mais de um núcleo do processador o tempo todo.
- Emulador: a entrada ficou mais rápida, na partida do servidor e na de cada player. O que vigia um loop sem `Wait` parava os scripts antes de cada instrução, e quase todo script ainda avisava o emulador a cada linha; agora a conferência é só nos saltos e nas chamadas, e todo loop infinito continua sendo pego, com o arquivo e a linha.
- Emulador: a cópia do banco e os mapas das resources carregam ao mesmo tempo que os scripts, e a tela do player que pediu para entrar já vai abrindo enquanto o servidor sobe.
- Emulador: a NUI com que ninguém falou nos primeiros 15 segundos, e que não pediu nem mostra nada, sai da memória e volta no primeiro uso (mensagem, foco ou uma tool de NUI). Para quem entra depois ela nem carrega. As que avisam os scripts de que estão prontas seguem carregadas.
- Emulador: com a tela de um player quieta por 10 segundos, o navegador devolve a memória que sobrou de uma carga grande, como a de um mapa ou a da entrada.
- Emulador: sem janela, a tela de um player só abre quando alguém precisa dela: uma resource com NUI ou DUI, a janela do fxpilot ou uma captura do agente. Num servidor sem interfaces, o player joga só com os scripts, sem navegador nenhum, e a tela que serviu só para uma captura fecha depois de um minuto. As ações do agente vão direto ao emulador, sem passar pela página.
- Emulador: com tudo parado, a tela espera o mundo mudar em vez de pedir e ler o mesmo 60 vezes por segundo. A primeira mudança aparece no quadro seguinte.
- Emulador: os mods das resources iniciadas só carregam quando alguém os usa, e saem da memória depois. Um modelo (veículo, objeto, arma, peça de mapa) ou uma imagem de script sai um minuto depois de sumir da tela, uma roupa 10 segundos depois de ninguém a vestir, a colisão um minuto depois de todos se afastarem, uma animação um minuto depois do último uso, e as imagens, os sons e os vídeos das interfaces 30 segundos depois de lidos. Na próxima vez tudo é lido de novo do disco. As animações exportadas do jogo só são procuradas na primeira que alguém pede.
- Um servidor sem `rcon_password` no cfg não impede mais o uso do emulador: a senha só é pedida por quem manda comandos ao servidor de verdade.
- Emulador: uma resource sem nenhuma thread na hora de acordar não gasta mais processador a cada quadro. Antes o emulador entrava duas vezes por quadro nos scripts de todas, mesmo nas que dormiam.
- Emulador: o chão com textura vai até 150 metros de quem está nele e some numa neblina da cor do horizonte, em vez de seguir até o fim do mapa. Do alto, como no noclip, ele alcança mais. O mapa do ESC e o minimapa não mudam.
- Emulador: a colisão dos mapas é lida do disco quando alguém chega perto e sai da memória onde ninguém passa (ficam uns 32 MB).
- Emulador: as telas de todos os players ficam num processo só, com um navegador só, e cada uma tem a própria sessão. Antes cada player abria um navegador inteiro. `sim.devtools` passa a ser uma porta só, com uma página por player.
- Emulador: `DrawMarker` desenha a forma de cada tipo (0 a 43), com a cor, a transparência, o tamanho, a inclinação, o giro e o balanço que o script pediu, atrás ou na frente de quem está em cena. Antes todos eram um anel. `DrawSprite`, `DrawSpritePoly` e os markers com textura mostram as imagens que o script cria (`CreateRuntimeTextureFromImage`, `CreateRuntimeTexture`); uma textura do jogo vira uma moldura com o nome dela.
- Emulador: `DrawText` e `DrawRect` saem do tamanho, na fonte, na cor (`~r~`, `~g~`...) e com o contorno que o script pediu, e o fundo de um texto 3D (`SetDrawOrigin`) fica no lugar dele. O que é desenhado na tela de um objeto (`SetTextRenderId`) não cobre mais a do player.
- Emulador: as páginas de `CreateDui` abrem e aparecem onde a textura delas é desenhada (`DrawSprite`, `DrawSpritePoly`, markers), vivas e atrás de quem está na frente. Recebem `SendDuiMessage`, `SetDuiUrl` e o mouse dos scripts, e as chamadas delas chegam ao `RegisterNUICallback`. `game_screenshot` também as mostra.
- Emulador: `HasStreamedTextureDictLoaded` responde sim. Os scripts que esperavam por uma textura num laço ficavam parados nele.
- Emulador: os objetos cujo modelo está na pasta `stream` de uma resource aparecem com a forma, o tamanho e as texturas de verdade, na inclinação certa e com as peças presas acompanhando. `GetModelDimensions` diz o tamanho deles. Dos que não têm um modelo que dê para ler, como os do jogo base, aparece só a caixa de colisão, transparente, uma para todas as peças que se encostam. Antes todos eram a mesma caixa. Um `.ydr` ou `.ytd` salvo por cima aparece no objeto em cena depois de um `refresh` ou de um `restart` da resource.
- Emulador: os prédios, chãos e interiores (MLO) dos mapas que as resources trazem aparecem com os modelos e as texturas de verdade, no lugar das paredes e dos chãos lisos da colisão, e escondem quem está atrás deles. Cada tela carrega só o que está perto da câmera (até 150 m, onde a neblina do chão os cobre) e guarda no máximo 96 MB de modelos e texturas deles. Um mapa salvo por cima aparece com um `refresh`. O que é do jogo base, está criptografado (FXAP) ou é ponteiro do Git LFS continua só com a colisão.
- Emulador: um mod de veículo aparece com o modelo de verdade: carroceria, vidros, rodas, texturas (também as dos `.ytd` ligados no `vehicles.meta`) e a cor da pintura, que nasce a do `carvariations.meta` e muda com `SetVehicleColours` e afins. Ele pousa nas rodas. As portas ainda não abrem, e as peças de tuning e as pinturas do `carcols.meta` ainda não aparecem. O que é do jogo base continua como um carro de caixas, no tamanho certo.
- Emulador: modelos, texturas, mapas, veículos e armas só entram com a resource iniciada. `ensure` os faz aparecer e `stop` os tira da tela e da memória, sem reabrir a janela.
- Emulador: os mapas das resources carregam sem parar o jogo. A leitura saiu da thread dos scripts, a forma chega antes das texturas, um pouco por quadro, e quem se afasta e volta em um minuto acha o que já estava carregado, até 96 MB a mais por tela.
- Emulador: uma parada curta com a tela a 100 ou 200 FPS não vira mais segundos de travamento. O emulador rodava todos os quadros perdidos de uma vez e se atrasava mais ainda; agora, como no jogo, o quadro atrasado só fica mais longo. A colisão e os raios (`StartShapeTestRay`, câmera) procuram bem menos triângulos.
- Interface: **Map textures**, em **Settings**, na barra do topo, tira as texturas dos mapas das resources e deixa só a forma, para carregar mais rápido. Vale para todos os players e fica lembrado.
- Emulador: `DrawSprite` e os markers mostram também as texturas dos `.ytd` das pastas `stream`, e `GetTextureResolution` diz o tamanho delas.
- Emulador: `AddReplaceTexture` troca a textura de um modelo das pastas `stream` por uma imagem ou por uma página de `CreateDui`, como as telas e lousas dos servidores: a página fica viva na face do objeto, atrás de quem está na frente. `RemoveReplaceTexture` devolve a do modelo.
- Emulador: o mapa abre mostrando uns 720 m de largura, os quarteirões em volta do player, e não aproxima além disso.
- Emulador: o minimapa do jogo no canto da tela de cada player. Gira com a câmera, deita quando o player dirige e mostra os blips, o destino e o norte. Obedece aos scripts: `DisplayRadar`, `HideHudAndRadarThisFrame`, `SetRadarZoom`, `SetMinimapComponentPosition`, `SetBigmapActive`, `LockMinimapAngle` e a máscara que o servidor põe com `AddReplaceTexture`, lida do `.ytd` dele. O lugar, o tamanho, as cores e o zoom são os medidos numa captura do FiveM. Não mostra a rota até o destino nem as barras de vida e colete.
- Emulador: até 4 players ao mesmo tempo (`player` de 1 a 4 nas tools e nos passos do `game_run`). Os players 2 a 4 são contas novas, cada uma com licença, Steam e Discord próprios. Antes havia só dois, e o 2 era o mesmo jogador do 1 e via os personagens dele. No daemon, o `/status` traz `sim.max_players` e as rotas de log vão até `client4` e `nui4` com `env=sim`. O Game continua com dois.
- Emulador: a entrada mostra a loading screen do servidor (o `loadscreen` de um fxmanifest), com o progresso, o cursor, os dados de `deferrals.handover` e as mensagens dos scripts, até eles a fecharem. Só então vêm a seleção de personagem e o spawn. Sem ninguém olhando, ela não segura a entrada.
- Emulador: as teclas do próprio jogo funcionam sem script. F entra e sai de veículos, Espaço pula (ao volante, puxa o freio de mão), Ctrl esquerdo agacha, E buzina e H muda o farol. No pulo o boneco sai do chão na tela, com animação no ar e no pouso, e os outros players também o veem pular e agachar. Onde não há mapa, players próximos pisam no mesmo chão, e os carros e NPCs que um script cria na altura do player caem até ele, em vez de ficarem flutuando. `SetVehicleOnGroundProperly` funciona. Um script que desabilita o controle, tranca o carro ou dá uma task ao ped manda mais do que a tecla. Todos os controles de teclado e mouse do GTA V chegam a `IsControlPressed` e afins; antes faltavam vários. Quem desce de um veículo por um script fica ao lado da porta, não dentro dele.
- Emulador: as armas funcionam. O botão direito mira, o esquerdo atira ou dá o golpe de mão, e R recarrega, com o dano, a cadência, o alcance e o pente de cada arma do GTA V (ou dos `weapons.meta` das resources iniciadas: `ensure` num pacote põe as armas dele, e `stop` as tira). A bala dói conforme onde pega e de que distância vem, e um player fere e mata o outro quando os scripts deixam (`NetworkSetFriendlyFireOption`, `SetCanAttackFriendly`), como no jogo. A arma na mão, a mira, o tiro, as balas que sobram e as explosões aparecem na tela de todos. Os scripts recebem `CEventNetworkEntityDamage` e `entityDamaged`, e o servidor `weaponDamageEvent` e `explosionEvent`, que `CancelEvent()` barra. `IsPedShooting`, `IsPlayerFreeAiming`, `DisablePlayerFiring`, `GetPedCauseOfDeath`, `AddExplosion` e dezenas de outras respondem por isso, e os NPCs lutam com `TaskCombatPed`.
- Emulador: as animações das resources iniciadas (`.ycd` na pasta `stream`) movem o boneco de verdade, osso por osso, em todas as telas: o corpo todo ou só da cintura para cima, com um clipe por cima do outro, como as flags de `TaskPlayAnim` pedem. O que um script prende na mão vai com ela, e `GetPedBoneCoords` dá o lugar do osso na pose. `GetAnimDuration`, `GetEntityAnimCurrentTime` e a hora em que a animação acaba usam a duração do arquivo, e `HasAnimDictLoaded` espera ele abrir. As animações do jogo base, que não estão nas resources, seguem sem desenho e contam 1 segundo.
- Emulador: a tela de um player mostra os outros como a deles. Quem está caído, desacordado, agachado, escondido, congelado ou numa animação, a roupa, e a pintura e as portas do carro chegam a todos, e as natives (`IsPedRagdoll`, `IsEntityPlayingAnim`, `IsEntityVisible`, `GetVehicleCustomPrimaryColour`...) respondem o mesmo nos dois lados. Antes, quem um servidor mantinha no chão com `SetPedToRagdoll` aparecia em pé para os outros. A munição e a mira somem com `DisplayHud(false)` e com `SetHudComponentPosition` para fora da tela.
- Emulador: as telas dos players abrem só dentro do fxpilot. No Windows ele não abre mais o Edge nem o Chrome instalados quando o `fxpilot-ui.exe` falta ou não sobe: o erro diz por quê. Quem quiser um navegador sem janela aponta um em `sim.browser`.
- Emulador: F8 abre na tela um campo para rodar um comando no client daquele player, com a resposta do console e o histórico nas setas. ESC fecha só ele.
- Emulador: cada player vê o outro andar, com o passo e sem saltos, e os scripts leem a velocidade de quem outro client move. Joelhos e braços dobram no passo, os ombros ficaram colados no corpo e o rosto tem nariz de perfil.
- Nada do fxpilot fica rodando sem uso. Fechada a janela, o emulador e as telas dos players param em segundos; sem janela, param 10 minutos depois da última tool que um agente usou, e o daemon sai quando não cuida de mais nada (nem servidor, nem banco, nem FiveM). Todos caem junto com o daemon, mesmo que ele seja morto à força.
- Emulador: as tabelas que os scripts usam e o banco real não tem são criadas só na memória, a partir de um `.sql` das resources, do `CREATE TABLE` de um script ou, sem nenhum, de um palpite pelas queries (esta só quando um script a consulta), com uma linha amarela no console do servidor. A tool nova `db_tables` as lista, mostra as que ainda esperam a primeira consulta (`pending`) e troca a estrutura delas (`define`). O banco real não muda. Desligue com `sim.create_tables = false`.
- Tool `perf_check`, só do emulador: lista as resources com problema de desempenho e onde está cada um (arquivo, linha, função e motivo), com as métricas do `resmon` por resource (ms, % do tempo, ms inclusivo e memória de Lua e JavaScript), mais pico, threads, natives, eventos e queries, no servidor e em cada client. `all` traz todas e `side` escolhe o lado. A memória de streaming não é medida aqui. O que é contagem vale no jogo; o que depende de tempo é suspeita a confirmar com o `resmon`, e o ms do emulador só serve para comparar. Na janela, a mesma lista fica na aba com o ícone de pulso, ao lado de Server, com os scripts do servidor e do client separados, e lado a lado quando há largura. No daemon, `GET /sim/perf` e `POST /sim/perf/reset`.
- Emulador: os scripts empurram o ped e o carro do player (`SetEntityVelocity`, `ApplyForceToEntity`), mudam o passo de quem anda (`SetRunSprintMultiplierForPlayer`, `SetPedMoveRateOverride`), põem NPCs para passear, fugir e dirigir até um lugar, desligam a colisão de vez (`SetEntityCompletelyDisableCollision`) e limpam áreas (`ClearArea` e as parecidas), ficando o que é de missão.
- Tool `coords_check`: diz se uma coordenada está livre, na parede, dentro de um sólido, enterrada ou no ar, pela colisão dos mapas das resources, com a altura do chão e a posição livre mais próxima. Onde não há mapa que dê para ler, responde `unknown`, nunca livre.
- Player 2 para testar multiplayer (experimental): um segundo FiveM no mesmo PC (`FiveM.exe -cl2`). Todas as tools de client aceitam `player` (1 ou 2), cada passo do `game_run` também, e `env_control`/`env_status` ganham `client2`. O player 2 só abre com o player 1 já aberto; o DevTools dele fica em `[::1]` (ou `client.devtools2`). A API do daemon ganha `client2` no `/status`, `/logs/client2`, `/logs/nui2` e `/client-command?player=2`.
- Interface: linha "FiveM, player 2" (habilitada com o player 1 aberto), os dois jogos lado a lado no palco (empilhados quando estreito), cada um com o seu Control.
- Interface: os logs podem ser divididos, com o Server de um lado e o Client (ou a NUI) do player selecionado do outro. Cada lado tem o filtro, os botões e o campo de comando dele, e a divisória entre os dois muda o tamanho. Numa lateral estreita, ficam um sobre o outro.
- Interface: o painel de logs pode ir para a esquerda, a direita ou embaixo, arrastando a barra dele ou pelos três botões no canto; a posição e o tamanho de cada uma ficam salvos. Em tela larga, o game ganha a altura toda.
- Interface: ao selecionar linhas do log, um balão ao lado delas leva o trecho e um recado ao agente (Enter), pelo mesmo caminho do desenho: a conversa aberta do Claude Code (plugin 0.1.2), a janela do app do Claude ou `user_drawing` e o resultado de qualquer tool. Rota `POST /log-excerpt`. O Ctrl+C continua copiando a seleção.
- Interface: divisória arrastável entre o preview do game e o console, para ajustar a altura dos dois; a posição fica salva e o duplo clique volta ao padrão.
- Atualização automática (Windows): ao abrir como `mcp`, `daemon` ou `ui`, o fxpilot consulta o release mais novo em segundo plano (no máximo a cada 6 h), confere o SHA-256 do `fxpilot-manifest.json` e troca os executáveis, que valem na próxima abertura. Não roda em builds do cargo nem em instalações gerenciadas pelo fxmind; desligue com `[update] auto = false` ou `FXPILOT_NO_UPDATE=1`.
- `game_connect` e `env_control` (client/all) abrem a interface junto do jogo e devolvem `interface` (`opened`, `already_open`, `disabled` ou `failed: motivo`); desligue com `client.open_ui = false`. Falta de interface não impede o jogo de abrir.
- `fxpilot --config <toml> call <tool> [json | @arquivo | -]`: roda uma tool do MCP pelo shell, para agentes sem cliente MCP. Imagens são salvas em `screenshots/`; sem tool, lista as tools.
- Comandos `version` (ou `--version`, `-V`) e `check`, que funcionam sem uma config válida. `check` só lê: valida o `fxpilot.toml`, os caminhos e o cfg do servidor, imprime um JSON com `ok` e `problems` e sai com código 0 ou 1, sem mostrar senhas.
- Interface: botão Draw, que congela a imagem do jogo para desenhar por cima e envia o resultado ao agente (e para a área de transferência). Vale para o jogo e para a tela do emulador, na câmera e no mapa, em cada player.
- MCP: tool `user_drawing`, que devolve a tela anotada pelo usuário. Desenhos ainda não vistos vão sozinhos no resultado de qualquer tool que dê certo, e `user_drawing` com `wait_s` (até 50) espera o próximo, o que atende agentes remotos, sem o plugin.
- Um `fxpilot mcp`/`call` com outro `fxpilot.toml` do mesmo `server.dir` e `daemon.listen` usa o daemon que já está no ar (token e desenhos dele), sem reiniciá-lo por diferença de versão.
- Daemon: rota `POST /drawing?player=1|2`; os desenhos ficam em `drawings/`, só os 20 mais novos.
- Plugin próprio do fxpilot para o Claude Code (`plugins/fxpilot`, `/plugin install fxpilot --marketplace proelias7/fxpilot`), que não precisa do fxmind: serve as tools do MCP, com `fxpilot_setup` para escrever o `fxpilot.toml` e baixar o fxpilot, e entrega os desenhos. Não repete as tools quando o pack FiveM do fxmind já as serve no projeto.
- Desenho com recado direto para a conversa aberta do Claude Code (plugin do fxpilot): o daemon o entrega à conversa escolhida na caixinha (campo `to` do `/drawing`, lista em `GET /agents`, rotas `POST /agent/poll` e `/agent/result`, `sent_to` na resposta de `/drawing`; a mensagem levada já conta como vista, e volta a pendente com `delivered: false`) e se anuncia em `~/.fxpilot/daemons/<porta>.json`.
- Desenho com recado para conversas na nuvem: a interface cola a imagem e o recado na janela do app do Claude escolhida na caixinha e envia (nunca por cima de um rascunho).
- A caixinha do desenho mostra para qual conversa o recado vai e deixa trocar; a escolha fica lembrada por servidor. Sem destino escolhido ou sem recado, nada é enviado.

### Alterado

- Interface: aparência de editor, em cartões arredondados. A barra do topo tem o modo (Emulator ou Game) e o Draw de um lado e iniciar (sempre em destaque), reiniciar e parar tudo do outro. A lateral virou uma coluna de ícones. O nome e a explicação de cada ícone aparecem na dica. O banco abre pelo ícone de tabela na linha Database, com ele rodando.
- Interface: um clique na posição do player a copia como `x, y, z, h`. O aviso de lugar sem colisão saiu da barra dele: segue no texto que o agente recebe com a captura, e nada mais é escrito sobre a tela.
- Interface: os logs têm a aba Server, em laranja, e uma aba por player na cor dele, que abre em Client e NUI. Ao selecionar a tela de um player (um clique nela, na barra ou no nome dele na lateral), os logs dele já aparecem. Filtro de erros, seguir e limpar viraram ícones.
- Interface: Draw é um botão só, na barra do topo. Congela todas as telas do preview de uma vez, e o agente recebe a do player em que você desenhou, ou a imagem inteira se desenhou em mais de uma. Nada mais fica por cima da tela do emulador: saíram o lápis e a etiqueta do player.
- Interface: Control saiu da lateral e foi para a barra do jogo encaixado. Ativo, mostra ao lado como sair (Ctrl+Alt).
- As tools sem `env` agora agem no emulador (`"sim"`); para o FiveM, o servidor e o banco de verdade, passe `env: "game"`.
- As descrições das tools e as instruções do MCP mandam abrir servidor e FiveM só pelo fxpilot (nunca `FiveM.exe`, `fivem://` ou o `.bat`) e conferir `interface`.
- Interface: o game aparece no palco desde o menu e o carregamento, por uma miniatura ao vivo do Windows, com a janela dele atrás do fxpilot; o encaixe de verdade continua só depois de entrar no servidor, porque antes disso trava o carregamento. "Show game window" devolve a janela para usar o menu do FiveM.
- Interface: o FiveM não aparece mais como "external" (ele sempre abre pelo shell do Windows, mesmo quando é o fxpilot que o abre).
- Argumentos sobrando depois de um comando (que não seja `call`) agora dão erro.
- `nui_click`, `nui_key` e o último passo do `game_run` (nui_click, nui_key ou command) esperam a NUI reagir (até `settle_ms`, padrão 1000; 0 desliga) e devolvem a tela nova em `screen`: o snapshot, as interfaces que abriram ou fecharam, ou "nada mudou". Poupa uma chamada de `nui_snapshot` por ação.
- Menos espera fixa: `server_command` espera no máximo 1,5 s por um comando sem saída (antes 3 s) e 60 ms depois da resposta (antes 300 ms); `nui_wait`/`nui_click` conferem o elemento a cada 20 ms (antes 50 ms); o `game_run` lê o estado e os três logs ao mesmo tempo.
- Instalação (README e prompt do site): o agente agora procura um fxpilot já instalado (passo 0) e, se achar, só configura o que falta, sem clonar, recompilar nem encerrar processos.
- Interface: o botão Control saiu de cima do jogo e foi para a barra lateral esquerda, um por jogador.

### Problemas conhecidos

- O segundo FiveM (player 2) às vezes trava ao carregar, logo depois de conectar no servidor. Se `game_connect` com player 2 demorar mais de 2 minutos, feche-o com `env_control` (target `client2`, action `stop`) e abra de novo. A causa ainda não foi encontrada.

### Corrigido

- Emulator: as roupas das atualizações do GTA (DLC) aparecem depois de exportadas para `~/.fxpilot/peds/dlc/<pacote>`, com o número que têm no jogo. A que não está em arquivo não troca mais a que o ped vestia, nem por uma peça lisa: o motivo vai para as notas do Emulator.
- Emulator: a roupa que ninguém veste mais sai da memória em até meio minuto, para quem passa por um menu de roupas inteiro.
- Emulator: quem ainda não tem o personagem escolhido, ou usa um ped sem modelo em arquivo, aparece com o corpo exportado do GTA, e não com o boneco.
- Emulator: os logs de Server, Client e NUI e as notas não citam mais o nome do motor nem chamam o fxpilot de emulador; onde o motor escrevia o próprio nome (mensagens, rastros de erro e nomes internos), agora é `fxpilot`.
- Emulador: o noclip funciona como no jogo: quem o script esconde some de verdade (na tela dos outros players também), a câmera atravessa as paredes e acompanha qualquer velocidade, o W e o S andam igual e o chão fica parado lá embaixo.
- Emulador: players perto um do outro pisam sempre no mesmo chão, também quando um é teleportado na altura dos pés do outro, e desligar o noclip no ar cai no chão que se vê.
- Com o FiveM aberto no perfil leve, o fxpilot gastava uns 40% de um núcleo só para esperar ele fechar.
- Interface: o estado dos programas chega em 0,4 s com o jogo fechado; levava mais de 1,5 s.
- Interface: numa base sem banco (`mysql_connection_string`), como a de quem faz só um mod, a janela dizia que o daemon não respondia e não mostrava o Emulator.
- Emulador: um player que saía continuava rodando escondido, com os scripts e a memória dele, e cada saída e volta somava mais uns 150 MB. Agora ele para, e a memória volta.
- Emulador: o mapa por onde o player já passou fica na memória só enquanto aparece na tela, e o chão é desenhado pela placa de vídeo.
- Emulador: o lixo que os scripts deixam ao carregar é limpo na hora, e a memória do emulador cresce menos. O Node também guarda menos memória de sobra.
- Interface: com os dois players no palco, F8 fora das telas abria o console dos dois. Agora abre só o do primeiro.
- `game_lua` e o passo `lua` ficavam sem resposta quando o script devolvia uma tabela que o JSON não carrega (lista com nomes misturados, infinito). Agora ela volta como objeto, no jogo e no emulador.
- Emulador: sem o mapa do GTA, `GetGroundZFor_3dCoord` respondia a própria altura perguntada, e quem procura o chão de cima para baixo (o spawn do ecco) deixava o personagem 10 m no ar. O chão agora é o de quem está em pé ali perto, ou a altura em que o script pediu a colisão; longe do que o jogo teria carregado, não há chão, como no jogo. `SetEntityCoords` e `CreatePed` põem os pés do ped na altura pedida quando ela é o chão.
- Emulador: `db_restore` falhava em tabelas com data ou bytes e deixava o banco pela metade.
- Emulador: o que alguém leva na mão aparecia como uma caixa que escondia o personagem.
- Emulador: quando o servidor para quem entra num cartão da tela de conexão, o erro diz o texto dele.
- Interface: com o servidor parado e a aba "Server" aberta, cada consulta ao log esperava até 90 s; elas se empilhavam, e os estados e o mapa do emulador paravam de atualizar.
- O daemon, o servidor e o banco caíam quando o app do Claude no Windows se atualizava: iniciados pelo MCP, eles faziam parte do pacote do app, e o Windows encerra o pacote inteiro na atualização. O daemon e a interface agora abrem pelo Explorer (`fxpilot-daemon.lnk` e `fxpilot-ui.lnk`, ao lado do `fxpilot.toml`), fora dele.
- Interface: com o daemon fora do ar, a janela seguia mostrando "running" e nunca o religava. Agora mostra "unknown", sobe o daemon de novo sozinha (ou por "Start it again") e recomeça o log.
- `env_control` com restart do banco podia falhar: o fxpilot subia o novo mysqld antes de o anterior terminar de sair e liberar os arquivos. Parar o banco agora espera o processo sair (até 40 s, sem matá-lo).
- Interface: depois de "Download" ou "Try again", o aviso de atualização ficava até 60 s atrasado em relação ao daemon.
- Interface: "Stop and restart", no aviso de atualização, encerrava também um banco ou servidor iniciado fora do fxpilot; agora para só os jogos e o que o fxpilot iniciou.
- A interface não abria quando a pasta tinha `[` ou `]` no nome (o PowerShell os tratava como curinga), e a falha agora traz o erro do PowerShell na hora em vez de esperar 15 s.
- Interface: o mouse ficava preso dentro do preview depois de encaixar o game ou arrastar a divisória.
- Interface: com ela já aberta, o game travava no carregamento ("Creating backbuffer") porque a janela dele era movida para trás do fxpilot logo depois de criada.
- Interface: o "Restart all" nunca aparecia, porque o campo de versão do `/status` contava como um processo parado.
- Um `fxpilot.toml` diferente usando o mesmo `daemon.listen` derrubava o daemon do outro (e com ele o dono do servidor): o 403 do token agora vira um erro explicando o conflito, sem encerrar nada.
- `game_connect` pedia a conexão ao menu antes de o FiveM terminar de inicializar, o que o derrubava com `glue.dll+96E1C`; agora espera o `INIT_CORE` no log do client (ou 60 s no menu).

## [0.1.4] - 2026-12-20

### Adicionado

- `client.light.disable_reshade` (padrão `true`): enquanto o perfil leve está ativo, as DLLs do ReShade em `FiveM.app/plugins` (nome com "reshade", ou `dxgi.dll`/`d3d11.dll` junto de `ReShade.ini`/`reshade-shaders`) são renomeadas para `*.fxpilot-off` e devolvidas quando o FiveM fecha ou na partida do daemon.
- `game_connect` e `env_control` (client/all) devolvem `light_profile` (`applied`, `created`, `disabled` ou `failed: motivo`), para o agente ver se o perfil leve funcionou.
- Interface: botão para recolher o painel de logs; recolhido, o palco do game ocupa a altura toda.
- Daemon expõe `/version` e `/shutdown`; `version` também aparece em `/status`.

### Corrigido

- Interface: o game encaixado volta para o palco quando o FiveM troca o modo de vídeo (antes ele saía com borda e não voltava).
- Daemon residente de versão antiga continuava atendendo o MCP novo, sem o perfil leve: o MCP agora compara a versão e reinicia o daemon (via `/shutdown` ou matando quem escuta na porta). Filhos do daemon antigo (servidor, banco) podem continuar de pé sem dono.
- Sem `gta5_settings.xml` o perfil leve não fazia nada: agora o arquivo é criado (a partir do `settings.xml` da Rockstar em Documentos ou de um mínimo) e apagado ao restaurar.
- O perfil leve só trocava tags existentes: agora insere `ScreenWidth`, `ScreenHeight`, `Windowed` e as tags gráficas que faltam em `<video>`/`<graphics>`.

## [0.1.3] - 2026-12-20

### Adicionado

- Tool MCP `ui_open` e comando `ui`: abrem a interface do fxpilot (`fxpilot-ui.exe`) e só respondem ok depois de ver o processo de pé, em vez de o agente iniciar só banco, servidor e jogo com `env_control` e dar a interface como aberta sem conferir. Se a interface já está aberta, devolve `already_running`.
- Perfil gráfico leve para o FiveM aberto pelo fxpilot (qualidade mínima, janela 1280x720 por padrão). O `gta5_settings.xml` do usuário é salvo antes e restaurado quando o FiveM fecha, ou na próxima partida do daemon se houve queda. Configurável em `[client.light]` (`enabled`, `width`, `height`).

## [0.1.2] - 2026-12-15

### Adicionado

- Banco embutido opcional (`db.embedded = true`): baixa o MariaDB portátil, cria a pasta de dados, o banco e o usuário do `mysql_connection_string`, sem instalar nada no Windows.
- Botão **Banco de Dados** na interface e comando `db-editor`: abrem o HeidiSQL já conectado no banco (baixa o portátil se não houver um instalado).
- CI no Windows testa o banco embutido de ponta a ponta.

- Integração com o fxmind: o pack FiveM do fxmind baixa o fxpilot, gera o `fxpilot.toml` e serve as tools pelo MCP dele (README, seção "With fxmind").

### Alterado

- As convars do servidor (`rcon_password`, `mysql_connection_string`) são lidas também nos cfg incluídos com `exec`, e vale o último `set`, como no FXServer.
- `db.bin_dir` passa a ser opcional. Os executáveis com nome `mariadb-*` (MariaDB 11+) são usados quando existem.

## [0.1.1] - 2026-12-14

### Adicionado

- CI no GitHub Actions: `cargo fmt`, `clippy` e testes em Linux e Windows.
- Workflow de release: tag `v*` compila no Windows e publica o zip automaticamente.
- README com instalação do zero e placeholders no `fxpilot.example.toml`.
- Aba Client da interface com campo de comando, que executa como no F8.
- Botão **Controlar**: passa teclado e mouse ao game encaixado; Ctrl+Alt esquerdos (ou trocar de janela) devolvem ao modo preview.

### Alterado

- Núcleo compila também em Linux (`CREATE_NO_WINDOW` só no Windows).
- Código formatado com `rustfmt` (`max_width` 140).

### Corrigido

- O FiveM travava ou fechava ao abrir com a janela do fxpilot aberta, porque o game era encaixado durante o carregamento. A interface agora espera ele entrar no servidor.

## [0.1.0] - 2026-12-14

Primeira versão pública.

### Adicionado

- Núcleo em Rust com três modos: `mcp`, `daemon` e `install`.
- Servidor MCP com tools de game (`game_state`, `game_lua`, `game_run`, `game_screenshot`, `game_connect`), NUI (`nui_list`, `nui_snapshot`, `nui_click`, `nui_type`, `nui_key`, `nui_eval`, `nui_screenshot`), ambiente (`env_status`, `env_control`, `server_command`, `logs`) e banco (`db_query`, `db_snapshot`, `db_restore`, `db_snapshots`).
- Daemon residente que supervisiona banco, FXServer e client, com API local.
- Bridge Lua (`agent_bridge`) embutida no binário.
- Interface Tauri + React com estado dos processos, logs e o game encaixado.
- Licença MIT.

[0.1.4]: https://github.com/proelias7/fxpilot/releases/tag/v0.1.4
[0.1.3]: https://github.com/proelias7/fxpilot/releases/tag/v0.1.3
[0.1.2]: https://github.com/proelias7/fxpilot/releases/tag/v0.1.2
[0.1.1]: https://github.com/proelias7/fxpilot/releases/tag/v0.1.1
[0.1.0]: https://github.com/proelias7/fxpilot/releases/tag/v0.1.0
