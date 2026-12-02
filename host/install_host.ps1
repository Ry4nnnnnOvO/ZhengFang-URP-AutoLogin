# NCNU jwxt captcha OCR host installer (Edge / Chrome native messaging)
# 1) locate a Python that already has ddddocr
# 2) write the native-messaging host manifest
# 3) register it under HKCU (no admin rights needed)
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File install_host.ps1

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$hostPy = Join-Path $here 'host.py'
$hostBat = Join-Path $here 'host.bat'
$manifestPath = Join-Path $here 'cn.edu.ncnu.jwxt.ocr.json'
$HOST_NAME = 'cn.edu.ncnu.jwxt.ocr'
$EXT_ID = 'honmnhjjcghkeanbpagfihfkajdkaaea'

function Test-Ddddocr([string]$exe) {
    if (-not $exe) { return $false }
    if (-not (Test-Path -LiteralPath $exe)) { return $false }
    $null = & $exe -c "import ddddocr" 2>&1
    return ($LASTEXITCODE -eq 0)
}

Write-Host '[1/4] locate python'
$candidates = New-Object System.Collections.ArrayList
if ($env:NCNU_PY) { [void]$candidates.Add($env:NCNU_PY) }
[void]$candidates.Add((Join-Path $root 'python\python.exe'))
[void]$candidates.Add((Join-Path $root 'python\pythonw.exe'))
[void]$candidates.Add("$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe")
[void]$candidates.Add("$env:LOCALAPPDATA\Programs\Python\Python313\python.exe")
[void]$candidates.Add("$env:LOCALAPPDATA\Programs\Python\Python312\python.exe")
[void]$candidates.Add("$env:LOCALAPPDATA\Programs\Python\Python311\python.exe")
[void]$candidates.Add("$env:LOCALAPPDATA\Programs\Python\Python310\python.exe")
[void]$candidates.Add('C:\Python312\python.exe')
[void]$candidates.Add('C:\Python311\python.exe')
[void]$candidates.Add('C:\Python310\python.exe')

$found = $null
foreach ($c in $candidates) {
    if (Test-Ddddocr $c) { $found = $c; break }
}
if (-not $found) {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Ddddocr $cmd.Source)) { $found = $cmd.Source }
}
if (-not $found) {
    Write-Host '  FAILED: no Python with ddddocr found.'
    Write-Host '  Install it first:'
    Write-Host '    python -m pip install ddddocr -i https://pypi.tuna.tsinghua.edu.cn/simple'
    Write-Host '  Then re-run this script. Custom python? set $env:NCNU_PY first.'
    exit 1
}
$pyw = $found -replace 'python\.exe$', 'pythonw.exe'
if (Test-Path -LiteralPath $pyw) { $found = $pyw }
Write-Host "  using: $found"
Set-Content -LiteralPath (Join-Path $here 'python_path.txt') -Value $found -Encoding ASCII

Write-Host '[2/4] write host manifest'
$manifest = [ordered]@{
    name            = $HOST_NAME
    description     = 'NCNU jwxt captcha OCR host (ddddocr)'
    path            = $hostBat
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$EXT_ID/")
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
Write-Host "  $manifestPath"

Write-Host '[3/4] register for Edge / Chrome'
$targets = @(
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HOST_NAME",
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HOST_NAME"
)
foreach ($t in $targets) {
    New-Item -Path $t -Force | Out-Null
    Set-ItemProperty -Path $t -Name '(default)' -Value $manifestPath
    Write-Host "  $t"
}

Write-Host '[4/4] verify'
$check = (Get-ItemProperty -Path $targets[0]).'(default)'
Write-Host "  registry -> $check"
Write-Host "  host.py  -> $(Test-Path -LiteralPath $hostPy)"
Write-Host "  host.bat -> $(Test-Path -LiteralPath $hostBat)"
Write-Host ''
Write-Host "DONE. Extension id must be: $EXT_ID"
Write-Host 'Reload the extension, then open http://jwxtxs.ncnu.edu.cn/login'
