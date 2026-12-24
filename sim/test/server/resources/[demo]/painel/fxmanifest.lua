fx_version 'cerulean'
game 'gta5'
lua54 'yes'

ui_page 'web/index.html'
files { 'web/*' }

client_script 'client.lua'
server_scripts { '@painel/Lib/Util.lua', '@oxmysql/lib/MySQL.lua', 'server.lua' }
dependency 'oxmysql'
