# Login e persistência do Cypress Hub no Evolog

O Cypress Hub usa o PostgreSQL local em desenvolvimento. A persistência de sessões pode usar o Oracle do Evolog com o driver node-oracledb em modo Thin. Em modo `evolog`, a API verifica as credenciais por HTTPS com um serviço interno autorizado a consultar as contas do Evolog. A API cria a sessão do Hub quando recebe a confirmação de que a autenticação terminou e a conta tem acesso ao Hub.

No Logística Reversa, o login corporativo valida reCAPTCHA, acesso ao módulo e, quando exigido, um segundo fator. Use o fluxo corporativo completo para fornecer o resultado da autenticação ao Hub. A integração pronta no Hub recebe apenas o resultado final. Se a equipe optar pelo login corporativo com redirecionamento ou desafio interativo, será necessário adaptar a tela e o provedor ao contrato oficial.

## O que pedir à equipe do Evolog

1. **Identidade e autorização.** Peça o contrato de login do Evolog para o Hub, incluindo reCAPTCHA, segundo fator e a permissão do módulo. Confirme se o identificador estável será `IDS001`, usado no Logística Reversa, e como será convertido para string pelo validador. Todas as contas autorizadas pelo serviço têm acesso às mesmas operações do Hub, incluindo execuções e agendamentos.
2. **Banco e dados.** Solicite ao DBA a versão do Oracle, o serviço de homologação, o schema e os privilégios de execução. A tabela `CYPRESS_HUB_SESSION` armazena os dados de sessão. Com `HUB_DATABASE=oracle`, aplique também o [DDL operacional](../oracle/002_cypress_hub.sql) no mesmo schema. A conta precisa de SELECT, INSERT, UPDATE e DELETE nas tabelas CH_PROJECT, CH_SCREEN, CH_TEST e CH_SCHEDULE. Cada disparo do Hub e cada agendamento registra o usuário da sessão em CREATED_BY. O cancelamento registra CANCELLED_BY e CANCELLED_MS. O banco armazena os horários em milissegundos UTC, o estado da fila, o resumo dos testes e o resultado das entregas. Os PDFs ficam no volume de relatórios do Hub. O histórico do PostgreSQL local exige migração separada.
3. **Rede e segredos.** Solicite a origem HTTPS de homologação, o endpoint TCPS do Oracle e o wallet, se exigido. O acesso do backend ao validador e ao Oracle usa credenciais próprias fornecidas pelo cofre. O frontend usa apenas o endereço da API do Hub.

## Contrato do serviço validador

O backend envia um `POST` com `Content-Type: application/json`, a credencial de serviço em `Authorization: Bearer` e um corpo com `email` e `password`. A senha deve chegar ao verificador corporativo por TLS. O backend do Hub aguarda até cinco segundos.

| Resposta do Evolog | Comportamento do Hub |
| --- | --- |
| `200` e `{"userId":"identificador-estavel","authenticationComplete":true,"hubAccess":true}` | Cria a sessão se `userId` for uma string válida de até 200 caracteres. O validador só deve confirmar `authenticationComplete` depois de concluir todos os fatores exigidos. |
| `401`, `403` ou resposta `200` sem as duas confirmações | Exibe uma mensagem genérica de credenciais ou acesso inválidos. A credencial de serviço deve ser verificada e monitorada pelo validador. |
| Falha de conexão, tempo esgotado ou outra resposta | Retorna `503` e informa a indisponibilidade da autenticação. |

O serviço deve usar a verificação de senha e as regras de acesso oficiais do Evolog. Configure a limitação por cliente e por origem de rede no gateway e o controle de tentativas no validador corporativo. Desabilite a captura de corpos de requisição do login e de cabeçalhos `Authorization`, `Cookie` e `Set-Cookie` em proxies, APM e logs. O Hub limita a dez tentativas por e-mail em cinco minutos por instância. Sessões existentes expiram em oito horas e podem ser revogadas no banco pelo identificador do usuário se a conta for desativada antes disso.

## Preparação para homologação

1. Peça ao DBA para revisar e aplicar o [DDL da tabela de sessões](../oracle/001_cypress_hub_session.sql) no schema aprovado em homologação. A conta de execução precisa de `SELECT`, `INSERT` e `DELETE` nessa tabela. O driver usa node-oracledb 6.10.0 em modo Thin com TCPS e validação do certificado. Confirme com o DBA a compatibilidade de versão, autenticação da conta e formato do wallet. O script `npm run db:migrate` destina-se ao PostgreSQL local. O Oracle requer o procedimento de DDL do DBA.
2. Publique o Angular e encaminhe `/api` ao NestJS pela mesma origem HTTPS. Injete as variáveis abaixo no backend. Use um endpoint TCPS no formato mostrado. Se for necessário um wallet PEM do cliente, forneça o caminho pelo segredo/configuração `ORACLE_SESSION_WALLET_LOCATION` e, conforme a política, `ORACLE_SESSION_WALLET_PASSWORD`.

   ```dotenv
   NODE_ENV=production
   FRONTEND_ORIGIN=https://hub.homologacao.exemplo.interno
   HUB_AUTH_MODE=evolog
   HUB_SESSION_STORE=oracle
   EVOLOG_AUTH_URL=https://identidade.homologacao.exemplo.interno/hub/login
   EVOLOG_AUTH_TOKEN=<segredo-do-servico>
   ORACLE_SESSION_SCHEMA=CYPRESS_HUB
   ORACLE_SESSION_CONNECT_STRING=tcps://oracle.homologacao.exemplo.interno:2484/servico
   ORACLE_SESSION_USER=<conta-de-execucao-oracle>
   ORACLE_SESSION_PASSWORD=<segredo-oracle>
   HUB_DATABASE=oracle
   CYPRESS_EXECUTION_MODE=remote
   CYPRESS_RUN_ENV=qas
   CYPRESS_AGENT_TOKEN=<segredo-compartilhado-com-a-vm>
   ```

3. Em PowerShell, execute `npm ci` em cada repositório. Na pasta do backend, use Node.js 26 e execute `npm run db:generate` e `npm run build`. Na pasta do frontend, use a versão definida no `package.json` do frontend e execute `npm run build`. Implante os artefatos e inicie o backend com `npm start` após provisionar o banco.
4. Teste uma conta autorizada, uma sem permissão de módulo e uma com segundo fator pendente. Confira a gravação do hash, do identificador e da expiração no Oracle, além da recusa de dados e PDFs sem sessão. Valide a expiração, a invalidação após sair e a sessão após reiniciar o Hub. Confira também agendamentos e o agente remoto, quando utilizado.

Para desenvolvimento, use `HUB_AUTH_MODE=local` com `HOST=127.0.0.1`. Com o PostgreSQL local iniciado, execute `npm run db:generate`, `npm run db:migrate`, `npm run build` e `npm start` no backend. Em outro terminal, execute `npm start` no frontend. Em produção o backend exige o modo `evolog` com origem HTTPS e o Swagger fica desativado.
