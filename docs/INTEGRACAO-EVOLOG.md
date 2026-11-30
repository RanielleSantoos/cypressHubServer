# Projeto evologCypress

O Hub abre no projeto **evologCypress**. As telas, os casos, a documentação e os agendamentos do menu lateral usam o mesmo catálogo.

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

Quando a execução gera um novo relatório, **E-mail** executa `npm run report:email`. **Anexo no Jira** e **Confluence** executam `npm run report:publish` apenas para os destinos marcados. Informe o link da tarefa do Jira ao selecionar um desses destinos. O envio usa as credenciais e os destinatários configurados no evologCypress e pode ocorrer mesmo quando algum teste falha.

Somente agendamentos avulsos criados após habilitar o executor entram na fila local. Agendamentos diários, semanais e anteriores continuam como planejamento. Se a API estiver parada no horário, as execuções pendentes do ambiente configurado são retomadas ao iniciar. Uma execução interrompida pelo encerramento forçado da API pode permanecer em `RUNNING`. Para evitar repetir testes com efeitos já aplicados, crie outro agendamento depois de conferir o resultado no Cypress.

Para validar um spec manualmente em homologação, o script existente aceita a variável `ENVIRONMENT` e o caminho relativo exibido no Hub.

```bash
cd /d/projetos/evologcypress
ENVIRONMENT=qas npm run cy:run -- --spec 'cypress/e2e/caminho/do-teste.cy.js'
```

O projeto carrega `.env` antes de `.env-qas`. Confirme os destinos efetivos de homologação e a autorização para executar a spec antes de iniciar. As execuções manuais no terminal são observadas no Cypress.

## Integração do worker

O modelo de execução isola código Cypress e navegador em um worker Docker. A API envia à fila o identificador do agendamento ou da execução manual, ambiente aprovado, navegador e caminho relativo da spec. O worker usa a configuração do repositório e recebe os segredos por ambiente. Ele reporta duração, status e evidências à API. A fila Redis/BullMQ, o disparo recorrente e o histórico fazem parte dessa etapa de execução. Dashboard e Relatórios usam os dados retornados pelo worker.

Consulte as decisões de infraestrutura e dados em [Implantação](DEPLOYMENT-SPEC.md) e [Checklist de go-live](GO-LIVE-CHECKLIST.md).

## Relatórios e execuções fora da Agenda

A tela **Relatórios** lista em grade os PDFs gerados em `cypress/relatorios`, incluindo arquivos de execuções iniciadas no terminal. Clique no cartão para visualizar o documento ou em **Baixar PDF** para salvá-lo. Clique em **Atualizar relatórios** depois de gerar um PDF. A listagem considera somente essa pasta e esse formato. `browser.json` continua como metadado do navegador para o gerador de PDF. A retenção depende dos PDFs preservados pelo gerador.
