# Projeto evologCypress

O Hub abre no projeto **evologCypress**. As telas, os casos e os agendamentos do menu lateral usam o mesmo catálogo.

## Conectar no Windows

No `.env` do backend, defina o caminho absoluto da sua cópia do Cypress.

```dotenv
CYPRESS_PROJECT_DIR=D:/projetos/evologcypress
```

Com o PostgreSQL local iniciado, encerre o backend anterior e rode no Git Bash:

```bash
npm run db:generate &&
npm run db:migrate &&
npm run build &&
npm start
```

Abra o frontend e vá a **Integrações → Sincronizar catálogo**. O Hub lê a lista de arquivos de `cypress/e2e` que seguem o padrão `*.cy.{js,jsx,ts,tsx}`. Cada pasta com specs de interface vira um grupo de tela, organizado no menu pelo módulo. Uma spec pode representar vários cenários Cypress. A sincronização registra o caminho relativo do arquivo e atualiza o catálogo sem duplicar registros.

Em **Casos de teste**, selecione **Módulo** e **Tela** para carregar os casos vinculados. Em **Telas**, filtre por módulo e alterne entre lista e grade. Ao abrir uma tela, o Hub preenche os dois campos da consulta. Specs de API sem vínculo continuam no catálogo geral do projeto.

## Execução local por agendamento

No `.env` do backend, defina `CYPRESS_RUN_ENV=qas` ou `CYPRESS_RUN_ENV=dev` e reinicie a API após aplicar as migrações. O evologCypress precisa das dependências instaladas, do binário Cypress e do navegador selecionado. Confira os destinos efetivos no repositório evologCypress, pois o projeto carrega `.env` antes de `.env-qas` ou `.env-dev`.

Em **Agendamentos**, selecione um módulo, marque uma ou mais telas e escolha **Uma vez** com um horário futuro. Escolha Chrome, Edge, Firefox ou Electron. O executor consulta a fila a cada cinco segundos e roda os specs disponíveis das telas selecionadas, um agendamento por vez. Abra uma execução na Agenda para ver os totais, os cenários que falharam, os que ficaram sem executar e o estado dos envios.

Quando a execução gera um novo relatório, **E-mail** executa `npm run report:email`. **Publicar no Jira** anexa os PDFs e comenta os totais no **Jira do Dev**. **Confluence** publica os relatórios na página do módulo e usa a mesma tarefa do Dev como referência. Informe a chave ou o link dessa tarefa para esses destinos. O **Jira do QA** é opcional e aparece no PDF de falhas junto ao campo do Dev. O envio usa as credenciais e os destinatários configurados no evologCypress e pode ocorrer mesmo quando algum teste falha.

Somente agendamentos avulsos criados após habilitar o executor entram na fila local. Agendamentos diários, semanais e anteriores continuam como planejamento. Se a API estiver parada no horário, as execuções pendentes do ambiente configurado são retomadas ao iniciar. Uma execução interrompida pelo encerramento forçado da API pode permanecer em `RUNNING`. Para evitar repetir testes com efeitos já aplicados, crie outro agendamento depois de conferir o resultado no Cypress.

Para validar um spec manualmente em homologação, o script existente aceita a variável `ENVIRONMENT` e o caminho relativo exibido no Hub.

```bash
cd /d/projetos/evologcypress
ENVIRONMENT=qas npm run cy:run -- --spec 'cypress/e2e/caminho/do-teste.cy.js'
```

O projeto carrega `.env` antes de `.env-qas`. Confirme os destinos efetivos de homologação e a autorização para executar a spec antes de iniciar. As execuções manuais no terminal são observadas no Cypress.

## Executar em duas máquinas

O Hub mantém a API, o PostgreSQL e o histórico. O agente roda ao lado do `evologcypress` e inicia as conexões HTTP. Os clientes continuam usando `POST /api/cypress/runs` e `GET /api/cypress/runs/{id}`. Os agendamentos avulsos entram na mesma fila.

Para preparar os componentes e testar o agente em loopback no Windows, siga o [passo a passo do Cypress remoto](CYPRESS-REMOTO-WINDOWS.md).

Use estas variáveis no `.env` da máquina do Hub.

```dotenv
CYPRESS_EXECUTION_MODE=remote
CYPRESS_RUN_ENV=qas
CYPRESS_AGENT_TOKEN=<mesmo-token-do-agente>
CYPRESS_AGENT_REPORT_DIR=C:/dados/cypress-agent-reports
```

Gere um token aleatório de 32 bytes e copie o mesmo valor para as duas máquinas. O diretório de relatórios é opcional e usa `.cypress-agent-reports` ao lado do processo por padrão. Use um volume persistente se o Hub for executado em um contêiner.

Publique a URL HTTPS do Hub na rede acessível ao agente. Se o portal publicar o Hub em `/cypress-hub/`, encaminhe `/cypress-hub/api/*` para `/api/*` no backend. Configure `FRONTEND_ORIGIN` com a origem HTTPS do portal, sem caminho. Em um proxy exclusivo para a VM, basta encaminhar a rota do agente, por exemplo `/cypress-hub/api/cypress/agent/*` para `/api/cypress/agent/*`. Configure o proxy para aceitar uploads de até 20 MiB. O agente usa um token Bearer e aceita HTTP somente em loopback para testes locais.

Na máquina de testes, mantenha o `evologcypress` com dependências, binário do Cypress e navegador instalados. Em uma cópia do `cypressHubServer`, execute `npm ci`, `npm run db:generate` e `npm run build`. O agente usa a dependência `typescript` para contar os casos de teste. Salve as variáveis a seguir em `.env.agent`, ao lado de `dist`.

```dotenv
CYPRESS_HUB_URL=https://portal.exemplo.interno/cypress-hub/
CYPRESS_AGENT_TOKEN=<mesmo-token-do-hub>
CYPRESS_RUN_ENV=qas
CYPRESS_PROJECT_DIR=C:/Projetos/Cypress/evologcypress
```

Inicie o Hub com `npm start`. Execute o comando abaixo na máquina de testes com Node.js 24.

```powershell
node --env-file=.env.agent dist/cypress/cypress-agent.js
```

Em uma cópia completa do backend, o comando equivalente é `npm run start:agent`. O agente sincroniza o catálogo ao iniciar e a cada minuto. O botão **Sincronizar catálogo** solicita uma atualização na próxima consulta do agente. A API responde 503 se o agente não consultar o pedido em 8 segundos ou se a sincronização não terminar em 30 segundos.

O agente mantém uma execução por vez, envia heartbeat durante o processamento e devolve o resultado do Mochawesome e o estado dos envios. PDFs novos ou atualizados durante a execução são transferidos ao Hub e ficam disponíveis na tela **Relatórios**. O limite é 20 MiB por PDF. Falhas na transferência de arquivos ficam no log do agente.

Se um agente parar enquanto roda um teste, a API marca a execução como interrompida após expirar o heartbeat. As próximas execuções pendentes podem ser assumidas por um agente ativo. Para voltar ao modo local, use `CYPRESS_EXECUTION_MODE=local` e configure `CYPRESS_PROJECT_DIR` no Hub.

## Relatórios e execuções fora da Agenda

A tela **Relatórios** lista em grade os PDFs gerados em `cypress/relatorios`, incluindo arquivos de execuções iniciadas no terminal. Clique no cartão para visualizar o documento ou em **Baixar PDF** para salvá-lo. Clique em **Atualizar relatórios** depois de gerar um PDF. A listagem considera somente essa pasta e esse formato. `browser.json` continua como metadado do navegador para o gerador de PDF. A retenção depende dos PDFs preservados pelo gerador.
