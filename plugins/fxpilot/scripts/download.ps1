# Baixa o fxpilot para ~/.fxpilot/bin conferindo o manifest, como o instala/src/release.rs. Windows PowerShell 5.1.
# Usado pelo scripts/install.ps1 e pelo mcp.ps1. So define a funcao e nao escreve nada: no mcp.ps1 a saida e o protocolo.

function Get-Fxpilot {
  $ErrorActionPreference = 'Stop'
  $releases = 'https://github.com/proelias7/fxpilot/releases'
  # Trocar o endereco so vale para um servidor de teste nesta maquina.
  if ($env:FXPILOT_RELEASES -cmatch '^http://127\.0\.0\.1:[0-9]+$') { $releases = $env:FXPILOT_RELEASES }

  $dir = Join-Path $env:USERPROFILE '.fxpilot\bin'
  $exe = Join-Path $dir 'fxpilot.exe'
  # Um fxpilot.exe que ja esta la fica: ele se atualiza sozinho.
  if ([IO.File]::Exists($exe)) {
    $file = [IO.File]::OpenRead($exe)
    try { $mz = $file.ReadByte() -eq 0x4D -and $file.ReadByte() -eq 0x5A } finally { $file.Dispose() }
    if ($mz) { return $exe }
  }

  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  function Get-Bytes($url) {
    $client = New-Object Net.WebClient
    try { return , $client.DownloadData($url) }
    catch { throw "download failed: $($_.Exception.GetBaseException().Message) ($url)" }
    finally { $client.Dispose() }
  }
  function Get-Sha($bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([byte[]]$bytes)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
  }

  $json = [Text.Encoding]::UTF8.GetString((Get-Bytes "$releases/latest/download/fxpilot-manifest.json")).TrimStart([char]0xFEFF)
  try { $manifest = ConvertFrom-Json $json } catch { throw 'the fxpilot release manifest is invalid' }
  $tag = [string]$manifest.tag
  if ($tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$' -or [string]$manifest.archive -cne "fxpilot-$tag-windows-x64.zip") { throw 'the fxpilot release manifest is invalid' }
  $zip = Get-Bytes "$releases/download/$tag/$($manifest.archive)"
  if ((Get-Sha $zip) -cne [string]$manifest.archiveSHA) { throw 'the fxpilot download does not match its SHA-256' }

  # O fxpilot.exe por ultimo: e ele que diz que a instalacao esta completa.
  $names = 'fxpilot-ui.exe', 'fxpilot.exe'
  $found = @{}
  Add-Type -AssemblyName System.IO.Compression
  $archive = New-Object IO.Compression.ZipArchive((New-Object IO.MemoryStream(, [byte[]]$zip)))
  try {
    foreach ($entry in $archive.Entries) {
      if ($names -cnotcontains $entry.Name) { continue }
      $data = New-Object IO.MemoryStream
      $stream = $entry.Open()
      try { $stream.CopyTo($data) } finally { $stream.Dispose() }
      $found[$entry.Name] = $data.ToArray()
    }
  } finally { $archive.Dispose() }
  # Os dois conferidos antes de gravar qualquer um.
  foreach ($name in $names) {
    if (-not $found[$name] -or (Get-Sha $found[$name]) -cne [string]$manifest.files.$name) { throw "$name does not match its SHA-256" }
  }

  [void][IO.Directory]::CreateDirectory($dir)
  $temps = @{}
  try {
    foreach ($name in $names) {
      $temps[$name] = Join-Path $dir "$name.$PID.tmp"
      [IO.File]::WriteAllBytes($temps[$name], $found[$name])
    }
    foreach ($name in $names) {
      try { Move-Item -LiteralPath $temps[$name] -Destination (Join-Path $dir $name) -Force }
      catch { throw "could not replace $name in $dir (is fxpilot running?): $($_.Exception.Message)" }
    }
  } finally {
    foreach ($temp in $temps.Values) { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
  }
  return $exe
}
