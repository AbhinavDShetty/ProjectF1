# Sets everything up on first run, then serves the site at http://127.0.0.1:3000
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { py -3.12 -m venv .venv; if ($LASTEXITCODE) { throw 'Python 3.12 is needed' } }
& $py -m pip install -q --disable-pip-version-check -r backend\requirements.txt
if ($LASTEXITCODE) { throw 'Installing Python packages failed' }
if (-not (Test-Path backend\.env)) { Copy-Item backend\.env.example backend\.env }

$api = Start-Process $py -ArgumentList '-m uvicorn app.main:app --timeout-keep-alive 75 --port 8000' -WorkingDirectory backend -NoNewWindow -PassThru
try {
    Set-Location frontend
    if (-not (Test-Path node_modules)) { npm ci; if ($LASTEXITCODE) { throw 'Installing site packages failed' } }
    npm run build
    if ($LASTEXITCODE) { throw 'Building the site failed' }
    Write-Output 'Open http://127.0.0.1:3000 (Ctrl+C to stop)'
    npm start
} finally {
    # The venv launcher starts a child Python, so stop the whole tree.
    taskkill /PID $api.Id /T /F | Out-Null
    Set-Location $PSScriptRoot
}
