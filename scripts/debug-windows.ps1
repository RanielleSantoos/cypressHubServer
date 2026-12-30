param(
    [Parameter(Mandatory)]
    [ValidateSet('Prepare', 'Api', 'Agent')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# Prefer Node 26 on PATH, then look for the latest Node 26 installed by NVS.
$candidates = @()
$onPath = Get-Command node.exe -ErrorAction SilentlyContinue
if ($onPath) { $candidates += $onPath.Source }
foreach ($root in @($env:NVS_HOME, "$env:LOCALAPPDATA/nvs") | Select-Object -Unique) {
    if (!$root) { continue }
    $versions = Get-ChildItem "$root/node/26.*" -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^26\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending
    foreach ($version in $versions) { $candidates += "$($version.FullName)/x64/node.exe" }
}
$candidates += "$PWD/.postgres-local/hub-node/node.exe"
$node = $candidates | Where-Object { (Test-Path -LiteralPath $_) -and ((& $_ -p "process.arch === 'x64' && process.versions.node") -match '^26\.') } | Select-Object -First 1
if (!$node) { throw 'Instale o Node.js 26 x64 para iniciar o Cypress Hub. No NVS, execute nvs add 26.' }
$env:Path = "$(Split-Path $node);$env:Path"

$npmCli = Join-Path (Split-Path $node) 'node_modules/npm/bin/npm-cli.js'
function Invoke-Npm {
    & $node $npmCli @args
    if ($LASTEXITCODE -ne 0) { throw "Falha em npm $args (codigo $LASTEXITCODE)." }
}

if ($Action -eq 'Api') {
    $schema = Get-Item -LiteralPath 'prisma/schema.prisma'
    $clientSchema = Get-Item -LiteralPath 'node_modules/.prisma/client/schema.prisma' -ErrorAction SilentlyContinue
    if (!$clientSchema -or $clientSchema.LastWriteTimeUtc -lt $schema.LastWriteTimeUtc) {
        Write-Host 'Gerando o cliente Prisma para a API do Hub...'
        Invoke-Npm run db:generate
    }
    & $node --env-file=.env dist/main.js
    exit $LASTEXITCODE
}
if ($Action -eq 'Agent') {
    & $node --env-file=.env.agent dist/cypress/cypress-agent.js
    exit $LASTEXITCODE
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
