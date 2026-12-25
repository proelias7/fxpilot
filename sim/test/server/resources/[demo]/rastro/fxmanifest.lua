fx_version 'cerulean'
game 'gta5'
lua54 'yes'

-- Fora do server.cfg: só os testes de "rastro:" a sobem.
ui_page 'web/index.html'
files { 'web/*' }

client_script 'client.lua'
server_scripts { '@oxmysql/lib/MySQL.lua', 'server.lua' }
dependency 'oxmysql'
