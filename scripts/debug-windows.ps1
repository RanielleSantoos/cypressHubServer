param(
    [Parameter(Mandatory)]
    [ValidateSet('Prepare', 'Api', 'Agent')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# NVS installs side-by-side versions. Pick the latest installed 24.x x64.
$candidates = @()
$onPath = Get-Command node.exe -ErrorAction SilentlyContinue
if ($onPath) { $candidates += $onPath.Source }
foreach ($root in @($env:NVS_HOME, "$env:LOCALAPPDATA/nvs") | Select-Object -Unique) {
    if (!$root) { continue }
    $versions = Get-ChildItem "$root/node/24.*" -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^24\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending
    foreach ($version in $versions) { $candidates += "$($version.FullName)/x64/node.exe" }
}
$candidates += "$PWD/.postgres-local/hub-node/node.exe"
$node = $candidates | Where-Object { (Test-Path -LiteralPath $_) -and ((& $_ --version) -match '^v24\.') } | Select-Object -First 1
if (!$node) { throw 'Instale o Node.js 24 x64 pelo NVS para iniciar o Cypress Hub.' }
$env:Path = "$(Split-Path $node);$env:Path"

if ($Action -eq 'Api') {
    & $node --env-file=.env dist/main.js
    exit $LASTEXITCODE
}
if ($Action -eq 'Agent') {
    & $node --env-file=.env.agent dist/cypress/cypress-agent.js
    exit $LASTEXITCODE
}

$npmCli = Join-Path (Split-Path $node) 'node_modules/npm/bin/npm-cli.js'
function Invoke-Npm {
    & $node $npmCli @args
    if ($LASTEXITCODE -ne 0) { throw "Falha em npm $args (codigo $LASTEXITCODE)." }
}

if (!(Test-Path .env)) { Copy-Item .env.example .env }
& $node --env-file=.env -e "const port = Number(process.env.PORT || 3000); require('node:net').createServer().once('error', e => { console.error('Porta ' + port + ' indisponivel para a API (' + e.code + ').'); process.exitCode = 1 }).listen(port, process.env.HOST || '127.0.0.1', function () { this.close() })"
if ($LASTEXITCODE -ne 0) { throw 'Confira a porta configurada antes de iniciar outra API.' }
$stamp = 'node_modules/.hub-debug-lock'
$lockHash = (Get-FileHash package-lock.json).Hash
function Test-HubDependencies {
    & $node -e "try { require('rxjs/operators'); require('@nestjs/common') } catch { process.exit(1) }"
    return $LASTEXITCODE -eq 0
}
if (!(Test-Path $stamp) -or (Get-Content $stamp -Raw).Trim() -ne $lockHash -or !(Test-HubDependencies)) {
    Invoke-Npm ci
    if (!(Test-HubDependencies)) { throw 'Falha ao carregar rxjs/operators ou @nestjs/common depois do npm ci.' }
    Set-Content $stamp $lockHash
}
Invoke-Npm run db:setup:windows
Invoke-Npm run db:migrate
Invoke-Npm run build
