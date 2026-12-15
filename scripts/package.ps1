param([string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Encoding UTF8 -Raw | ConvertFrom-Json
if (!$OutputPath) {
    $folder = [IO.Directory]::CreateDirectory((Join-Path $root 'release'))
    $OutputPath = Join-Path $folder.FullName "mgwp-$($package.version).zip"
}
$entries = @('package.json') + @($package.files | Where-Object { $_ -ne 'server/' })
$entries += Get-ChildItem -LiteralPath (Join-Path $root 'server') -Filter '*.mjs' -File | ForEach-Object { 'server/' + $_.Name }
if (($entries -match '\.(cmd|bat)$') -join ',' -ne 'MGWP-Install.cmd') { throw 'Expected only MGWP-Install.cmd' }
$zip = [IO.Compression.ZipFile]::Open($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath), 'Create')
try {
    foreach ($name in $entries) {
        $path = Join-Path $root $name
        $entry = "mgwp/$name"
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $path, $entry)
    }
} finally {
    $zip.Dispose()
}
Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256
