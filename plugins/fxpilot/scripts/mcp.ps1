# MCP minimo para um PC sem fxpilot.exe: so oferece fxpilot_setup, num projeto FiveM.
# Nada e baixado antes de a tool ser chamada. JSON por linha, UTF-8 sem BOM; sai quando a entrada fecha.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'

$utf8 = New-Object Text.UTF8Encoding $false
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$writer = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$writer.NewLine = "`n"
$writer.AutoFlush = $true

# Uma resource na pasta ou um nivel abaixo, ou um cfg com resources/ nela ou ate tres acima.
function Test-FiveM($root) {
  if (-not [IO.Directory]::Exists($root)) { return $false }
  foreach ($dir in @($root) + @([IO.Directory]::GetDirectories($root))) {
    if ([IO.File]::Exists("$dir\fxmanifest.lua") -or [IO.File]::Exists("$dir\__resource.lua")) { return $true }
  }
  $dir = [IO.Path]::GetFullPath($root)
  for ($i = 0; $i -lt 4 -and $dir; $i++) {
    if (([IO.File]::Exists("$dir\server.cfg") -or [IO.File]::Exists("$dir\dev\dev.cfg")) -and [IO.Directory]::Exists("$dir\resources")) { return $true }
    $dir = [IO.Path]::GetDirectoryName($dir)
  }
  return $false
}

$root = if ($env:CLAUDE_PROJECT_DIR) { $env:CLAUDE_PROJECT_DIR } else { [Environment]::CurrentDirectory }
$fivem = try { Test-FiveM $root } catch { $false }
$tools = @()
if ($fivem) {
  $tools = @(@{
      name        = 'fxpilot_setup'
      description = 'Install fxpilot, which runs and tests the FiveM resources of this project. Tries to download the latest release from github.com/proelias7/fxpilot into ~/.fxpilot/bin, checked against its SHA-256. If there is none, fxpilot is private: the user has to put the fxpilot.exe and fxpilot-ui.exe they received in %USERPROFILE%\.fxpilot\bin. Call it when the user wants to run, test or see their resources. The other fxpilot tools show up after the MCP server is reconnected or the agent restarts.'
      inputSchema = @{ type = 'object'; properties = @{} }
    })
}

while ($null -ne ($line = $reader.ReadLine())) {
  try { $message = ConvertFrom-Json $line } catch { continue }
  if ($null -eq $message.id) { continue }
  $reply = @{ jsonrpc = '2.0'; id = $message.id }
  if ($message.method -eq 'initialize') {
    $version = if ($message.params.protocolVersion) { $message.params.protocolVersion } else { '2025-06-18' }
    $reply.result = @{ protocolVersion = $version; capabilities = @{ tools = @{} }; serverInfo = @{ name = 'fxpilot'; version = 'plugin' } }
  } elseif ($message.method -eq 'ping') {
    $reply.result = @{}
  } elseif ($message.method -eq 'tools/list') {
    $reply.result = @{ tools = $tools }
  } elseif ($message.method -eq 'tools/call' -and $tools.Count -and $message.params.name -ceq 'fxpilot_setup') {
    try {
      . ([scriptblock]::Create([IO.File]::ReadAllText("$PSScriptRoot\download.ps1")))
      $exe = Get-Fxpilot
      $text = "fxpilot is installed: $exe. Ask the user to reconnect the fxpilot MCP server (/mcp in Claude Code) or to restart the agent, then call fxpilot_setup again to set up this project."
      $reply.result = @{ content = @(@{ type = 'text'; text = $text }) }
    } catch {
      $reply.result = @{ isError = $true; content = @(@{ type = 'text'; text = "fxpilot: $($_.Exception.Message). fxpilot is private: if there is no download, ask the user to put the fxpilot.exe and fxpilot-ui.exe they received in %USERPROFILE%\.fxpilot\bin, then to reconnect the fxpilot MCP server (/mcp in Claude Code) or to restart the agent. Never look for these executables elsewhere on the internet." }) }
    }
  } else {
    $reply.error = @{ code = -32601; message = "not available: $($message.method)" }
  }
  $writer.WriteLine((ConvertTo-Json -InputObject $reply -Depth 8 -Compress))
}
