# Testar o agente Cypress no Windows

Este roteiro inicia o backend, o PostgreSQL e o agente na mesma máquina. O Hub usa o modo remoto, e o agente se comunica com ele em `http://127.0.0.1:3000`. Use Node.js 26 e npm nos terminais do backend e do agente. Para preparar o evologCypress, siga os requisitos do próprio projeto.

Se tiver o Node 26 portátil neste checkout, rode esta linha nos terminais do backend e do agente para ativá-lo.

```powershell
$env:Path = "C:\Projetos\cypress\cypressHubServer\.postgres-local\hub-node;$env:Path"
```

## 1. Preparar o evologCypress

No PowerShell, instale as dependências e confira o binário do Cypress.

```powershell
Set-Location C:\Projetos\cypress\evologcypress
npm.cmd ci
node .\node_modules\cypress\bin\cypress install
node .\node_modules\cypress\bin\cypress verify
```

Confira se o `.env-qas` aponta para os serviços de homologação. Se houver também um `.env` nessa pasta, confira os dois arquivos, pois o projeto carrega o `.env` primeiro. Use Electron, verificado pelo Cypress, ou instale o navegador que pretende selecionar no Hub.

## 2. Configurar e iniciar o Hub

Na pasta `C:\Projetos\cypress\cypressHubServer`, crie o `.env` a partir de `.env.example` se ele ainda não existir. Mantenha a configuração de desenvolvimento local do exemplo e inclua estas variáveis.

```dotenv
CYPRESS_EXECUTION_MODE=remote
CYPRESS_RUN_ENV=qas
CYPRESS_AGENT_TOKEN=<token-compartilhado>
```

Se precisar gerar um token, rode `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` e copie o valor para os dois arquivos de configuração.

No primeiro terminal, execute a instalação inicial do PostgreSQL portátil, as migrações e o build do backend.

```powershell
Set-Location C:\Projetos\cypress\cypressHubServer
npm.cmd ci
npm.cmd run db:setup:windows
npm.cmd run db:migrate
npm.cmd run build
npm.cmd start
```

Mantenha o terminal aberto. Em reinícios, use `npm.cmd run db:start` para iniciar o PostgreSQL já configurado e `npm.cmd start` para iniciar a API.

## 3. Iniciar o agente

Crie o `.env.agent` na pasta do backend, ao lado do `.env`. Use o mesmo token e ambiente configurados no Hub.

```dotenv
CYPRESS_HUB_URL=http://127.0.0.1:3000
CYPRESS_PROJECT_DIR=C:/Projetos/cypress/evologcypress
CYPRESS_RUN_ENV=qas
CYPRESS_AGENT_TOKEN=<token-compartilhado>
```

Se instalou o binário com `CYPRESS_CACHE_FOLDER` personalizado, use o mesmo valor no `.env.agent` ou no terminal. Em um segundo PowerShell, execute:

```powershell
Set-Location C:\Projetos\cypress\cypressHubServer
npm.cmd run start:agent
```

Mantenha o agente aberto. Ele registra `Agente Cypress ativo para qas.` e começa a sincronizar o catálogo e a consultar a fila.

Para usar um único terminal, defina `CYPRESS_AGENT_AUTOSTART=true` no `.env` do Hub. Após compilar, inicie com `npm.cmd start`. O agente lê o `.env.agent` e inicia quando a API começa a escutar. Se já tiver iniciado o agente em outro terminal, aguarde a conclusão das execuções em andamento e encerre esse processo antes de usar a inicialização automática.

## 4. Validar no frontend

Se o frontend ainda estiver parado, inicie-o no terceiro terminal.

```powershell
Set-Location C:\Projetos\cypress\cypressHub
npm.cmd ci
npm.cmd start
```

1. Abra [Cypress Hub](http://localhost:4200) e clique em **Integrações → Sincronizar catálogo**. Confira se o total de specs aparece.
2. Em **Agendamentos**, selecione uma tela de homologação com um teste que possa executar, escolha **Uma vez** e indique um horário futuro. Selecione o navegador disponível na máquina do agente.
3. Acompanhe a execução até o resultado na tela **Execuções dos testes**. Deixe os destinos de publicação desmarcados se quiser validar somente o Cypress.

## Usar duas máquinas

Mantenha o backend e o PostgreSQL na máquina do Hub. Na máquina de testes, instale o Node.js 26 para o agente, prepare o evologCypress e mantenha uma cópia do backend. Nessa cópia, rode `npm.cmd ci`, `npm.cmd run db:generate` e `npm.cmd run build`. O agente usa a dependência `typescript` para contar os casos de teste dos specs.

Crie o `.env.agent` nessa cópia, ajuste `CYPRESS_PROJECT_DIR` e use em `CYPRESS_HUB_URL` a origem HTTPS do Hub acessível à máquina de testes. Inicie o agente com `npm.cmd run start:agent`. Consulte os [requisitos do proxy e da rede](INTEGRACAO-EVOLOG.md#executar-em-duas-máquinas).
