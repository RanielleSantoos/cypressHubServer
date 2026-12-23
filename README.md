# Cypress Hub · Backend

API local de projetos, com NestJS 11.2.10, TypeScript 5.9.3, Prisma 6.19.3 e PostgreSQL 18.6. A documentação interativa usa NestJS Swagger 11.4.8. As dependências ficam fixadas no `package-lock.json`. Use Node.js 24 LTS e npm 11. Validação realizada com Node.js 24.22.3 e npm 11.9.0.

A área de trabalho de cada projeto registra telas, casos de teste e horários planejados. O executor local pode disparar o Cypress para agendamentos avulsos do evologCypress.

O frontend abre no projeto evologCypress. Configure a origem e importe os specs pelo [guia de integração local](docs/INTEGRACAO-EVOLOG.md).

O login corporativo pode gravar as sessões do Hub no Oracle com node-oracledb 6.10.0 em modo Thin. Consulte os requisitos do serviço de identidade, a tabela e a configuração no [guia de login e persistência no Evolog](docs/LOGIN-EVOLOG.md).

## Configurar o Oracle do Evolog

Use o [roteiro de configuração Oracle](ORACLE-EVOLOG.txt) para criar as tabelas manualmente, preparar o ambiente do backend com o [modelo de variáveis](oracle/backend.env.example) e verificar a conexão antes de iniciar a API.

## Iniciar o backend com F5 no Windows

Abra a pasta `cypressHubServer` no VS Code. Em **Executar e Depurar**, selecione **Cypress Hub (API e agente)** e pressione **F5**. Use essa opção com o modo remoto configurado no `.env` e o agente local configurado no `.env.agent`. Para usar o executor interno ou um agente em outra máquina, selecione **Cypress Hub (somente API)**. O frontend continua sendo iniciado pelo projeto `cypressHub`.

O F5 localiza o Node 24 no PATH, no NVS ou na instalação portátil do checkout. Na primeira execução, instala as dependências e copia `.env.example` se o `.env` ainda não existir. A cada início, prepara o PostgreSQL portátil, aplica as migrações pendentes e compila o backend. O VS Code abre os terminais dos processos selecionados após a compilação. **Shift+F5** encerra a sessão de depuração.

Antes de trocar a inicialização manual pelo F5, aguarde as execuções Cypress em andamento terminarem e encerre a API e o agente anteriores.

## Iniciar o agente junto com `npm start`

Quando a API e o agente rodam na mesma máquina, defina `CYPRESS_AGENT_AUTOSTART=true` no `.env`, junto com `CYPRESS_EXECUTION_MODE=remote`. Configure o `.env.agent` com a URL da API, o caminho do evologCypress e os mesmos valores de `CYPRESS_RUN_ENV` e `CYPRESS_AGENT_TOKEN` do Hub. Depois de compilar, `npm start` inicia o agente assim que a API estiver escutando. Os logs dos dois processos aparecem no mesmo terminal.

Para iniciar um agente em outra máquina, mantenha a opção desativada e use `npm run start:agent` na máquina dos testes. O F5 continua usando a configuração selecionada no VS Code. Veja o [roteiro do agente Windows](docs/CYPRESS-REMOTO-WINDOWS.md).

## Iniciar no Git Bash com PostgreSQL portátil

Use este roteiro quando as dependências já estiverem instaladas, o `.env` estiver configurado e as migrações já tiverem sido aplicadas. Se for a primeira instalação, siga o [guia do PostgreSQL portátil](docs/POSTGRES-WINDOWS-SEM-DOCKER.md).

Os comandos abaixo usam as pastas locais `C:\Projetos\Cypress\cypressHubServer` e `C:\Projetos\Cypress\cypressHub`. A linha `export PATH` ativa o Node 24.22.3 instalado pelo NVS naquele terminal. Se `node -v` já mostrar Node 24, pode pular essa linha.

### Terminal 1 — Backend e PostgreSQL

```bash
cd /c/Projetos/Cypress/cypressHubServer
export PATH="$(cygpath -u "$LOCALAPPDATA")/nvs/node/24.22.3/x64:$PATH"
npm run db:start && npm start
```

Mantenha o terminal aberto e confira se a API responde em [Swagger](http://localhost:3000/api/docs). Se você alterou o código do backend, rode `npm run build` antes de iniciar. Se aparecer `EADDRINUSE`, verifique se a API já está rodando na porta 3000 antes de iniciar outra instância.

### Terminal 2 — Frontend

```bash
cd /c/Projetos/Cypress/cypressHub
export PATH="$(cygpath -u "$LOCALAPPDATA")/nvs/node/24.22.3/x64:$PATH"
npm start
```

Abra o [Cypress Hub](http://localhost:4200). O catálogo sincronizado fica salvo no PostgreSQL. Para importar ou atualizar os specs, use **Integrações → Sincronizar catálogo**.

### Rodar um agendamento na mesma máquina

Confira o ambiente de teste e o navegador no evologCypress e defina `CYPRESS_RUN_ENV=qas` ou `CYPRESS_RUN_ENV=dev` no `.env` do backend, junto com `CYPRESS_PROJECT_DIR`. Instale as dependências e o binário do Cypress no repositório evologCypress.

Após atualizar o backend, encerre a instância anterior e execute no Terminal 1.

```bash
npm run db:generate && npm run db:start && npm run db:migrate && npm run build && npm start
```

No Hub, sincronize o catálogo, selecione uma tela em **Agendamentos**, marque **Uma vez** e informe um horário futuro. Mantenha a API rodando e abra a execução em **Execuções dos testes** para ver os totais, os motivos das falhas e os envios de relatório. Veja os [detalhes da execução local](docs/INTEGRACAO-EVOLOG.md#execução-local-por-agendamento).

Para disparar o Cypress sob demanda, envie `POST /api/cypress/runs` com o ID de uma tela ou teste do catálogo. Consulte o resultado em `GET /api/cypress/runs/{id}`. No modo padrão, o Cypress roda na máquina da API. [Exemplo de chamada](docs/API-SPEC.md#integração-local-do-cypress).

Para instalar o Hub e o Cypress em máquinas diferentes, use o [modo remoto com agente](docs/INTEGRACAO-EVOLOG.md#executar-em-duas-máquinas).

### Encerrar a execução

Pressione **Ctrl+C** no terminal do frontend e depois no terminal do backend. Para parar também o PostgreSQL portátil, execute o comando abaixo no Git Bash após encerrar a API.

```bash
cd /c/Projetos/Cypress/cypressHubServer
./.postgres-local/native/bin/pg_ctl.exe stop -D .postgres-local/data -m fast -w
```

Os dados e o catálogo sincronizado ficam salvos. Na próxima execução, `npm run db:start && npm start` inicia o banco e a API novamente.

## Executar no Windows

Abra esta pasta no VS Code e inicie o Docker Desktop. No Git Bash:

```bash
test -e .env || cp .env.example .env
npm ci
npm run db:generate
docker compose up -d --wait
docker compose ps
npm run db:migrate
npm run build
npm start
```

No PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd ci
npm.cmd run db:generate
docker compose up -d --wait
docker compose ps
npm.cmd run db:migrate
npm.cmd run build
npm.cmd start
```

O servidor escuta em `127.0.0.1:3000`. A origem padrão autorizada no navegador é `http://localhost:4200`. Consulte [Swagger](http://localhost:3000/api/docs) e [OpenAPI JSON](http://localhost:3000/api/docs-json). Rotas REST de projetos e saúde também estão disponíveis sob `/api/v1`.

```bash
curl --fail http://localhost:3000/api/health
curl --fail http://localhost:3000/api/projects
```

```powershell
Invoke-RestMethod http://localhost:3000/api/health
Invoke-RestMethod http://localhost:3000/api/projects
```

A etapa `db:migrate` aplica migrações já registradas somente ao banco local `cypress_hub_dev`. O processo da API não aplica migrações ao iniciar. Para parar o banco preservando o volume, use `docker compose down`.

## Build e testes

No Git Bash:

```bash
npm run db:generate
npm run build
npm test
```

No PowerShell:

```powershell
npm.cmd run db:generate
npm.cmd run build
npm.cmd test
```

A suíte HTTP usa a aplicação NestJS com substituto de Prisma e cobre saúde, CORS, Swagger, cadastro, listagem, consulta e erros. Para validar migração e persistência no PostgreSQL, siga o roteiro de [verificação integrada](docs/LOCAL-SETUP-WINDOWS.md#verificação-integrada).

Com as migrations aplicadas no banco local, execute `npm run test:integration` no Git Bash ou `npm.cmd run test:integration` no PowerShell. O teste cria registros de verificação, testa o isolamento entre projetos e remove os dados que criou ao terminar.

Se a geração falhar no download, verifique o acesso a `binaries.prisma.sh` e a configuração de proxy da rede. Consulte também a [arquitetura](docs/ARCHITECTURE.md), o [contrato REST](docs/API-SPEC.md), o [modelo de dados](docs/DATA-MODEL.md) e a [documentação de implantação](docs/DEPLOYMENT-SPEC.md).

## Notebook Windows sem Docker

A primeira configuração do PostgreSQL local pode ser feita com `npm run db:setup:windows`. Consulte o [guia do banco portátil](docs/POSTGRES-WINDOWS-SEM-DOCKER.md).
