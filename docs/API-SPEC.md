# Contrato da API REST · v1

URL local `http://localhost:3000`. Use JSON em UTF-8. Os caminhos documentados em `/api` também aceitam `/api/v1`, com semântica idêntica. OpenAPI está em [Swagger UI](http://localhost:3000/api/docs) e [JSON](http://localhost:3000/api/docs-json).

| Método | Rota | Sucesso |
|---|---|---|
| GET | `/api/health` | 200 · `{"status":"ok"}` quando o processo atende requisições |
| GET | `/api/projects` | 200 · array de projetos do mais novo ao mais antigo, com desempate por ID decrescente |
| GET | `/api/projects/{id}` | 200 · projeto com UUID v4 |
| POST | `/api/projects` | 201 · projeto persistido |

O POST aceita `name` obrigatório com 1 a 120 caracteres, `description` opcional com até 1000 caracteres e `repositoryUrl` opcional com até 2048 caracteres. A URL exige HTTP ou HTTPS e rejeita credenciais embutidas. Utilize URLs sem tokens. O servidor remove espaços nas extremidades. Campos opcionais vazios, ausentes ou nulos são armazenados como `null`. Campos desconhecidos retornam 400. A resposta inclui `id`, `name`, `description`, `repositoryUrl`, `createdAt` e `updatedAt`, com datas ISO 8601 em UTC.

```powershell
$body = @{ name = 'Portal interno'; repositoryUrl = 'https://git.example.org/equipe/portal' } | ConvertTo-Json
Invoke-RestMethod http://localhost:3000/api/projects -Method Post -ContentType 'application/json' -Body $body
```

No Git Bash:

```bash
curl --fail http://localhost:3000/api/projects \
  --header 'Content-Type: application/json' \
  --data '{"name":"Portal interno","repositoryUrl":"https://git.example.org/equipe/portal"}'
```

Erros seguem o formato `{"statusCode":404,"messages":["Projeto não encontrado."]}`. Entradas ou IDs inválidos retornam 400. Um UUID válido e ausente retorna 404. Falhas de disponibilidade do banco reconhecidas pelo backend retornam 503. Falhas internas inesperadas retornam 500 com mensagem genérica.

## Área de trabalho

Use o prefixo `/api/projects/{projectId}/workspace` com o UUID do projeto. Os aliases `/api/v1` também se aplicam.

| Método | Sufixo | Entrada ou resposta |
|---|---|---|
| GET | raiz do prefixo | 200 · `{screens, tests, schedules}` |
| GET | `/screens` | 200 · telas do projeto para os filtros da consulta |
| GET | `/screens/{screenId}/tests` | 200 · casos associados à tela indicada |
| POST | `/screens` | 201 · `name` e `route` são obrigatórios |
| POST | `/tests` | 201 · `name` é obrigatório e `screenId` é opcional |
| POST | `/schedules` | 201 · `startAt` no futuro com fuso ISO 8601, `recurrence` e um tipo de alvo entre `screenIds`, `screenId` e `testId` |
| DELETE | `/tests/{id}` | 204 · remove caso de teste sem agendamento vinculado |
| DELETE | `/schedules/{id}` | 204 · cancela o planejamento |

As frequências aceitas são `ONCE`, `DAILY` e `WEEKLY`. Na consulta de casos por tela, um UUID de tela que pertence a outro projeto retorna 404. Crie um agendamento de telas com `screenIds`, uma lista não vazia de UUIDs únicos, do mesmo módulo e do mesmo projeto. Vincular telas de outro módulo ou projeto retorna 400. A resposta inclui `screenIds`. Para consultas e clientes antigos, `screenId`, `testId` e o alvo de todo o projeto continuam disponíveis. Excluir um teste vinculado a um agendamento retorna 409.

O agendamento aceita `browser` (`CHROME`, `EDGE`, `FIREFOX` ou `ELECTRON`) e `reportDestinations` (lista de valores únicos entre `EMAIL`, `JIRA` e `CONFLUENCE`). São opcionais na criação e sempre devolvidos na consulta. O padrão é `CHROME` com lista vazia. Uma lista vazia significa sem envio.

Em agendamentos locais do evologCypress, a resposta inclui `runEnvironment`, `runStatus` (`PENDING`, `RUNNING`, `PASSED` ou `FAILED`), `runStartedAt`, `runFinishedAt`, `runExitCode` e `runError`. Agendamentos sem execução local retornam esses campos com `null`. A exclusão de uma execução reservada pelo executor retorna 409.

Quando o Mochawesome gera um relatório desta execução, `runSummary` apresenta `passed`, `failed`, `notRun`, `failures` e `notRunTests`. Os campos `reportEmailStatus` e `reportPublishStatus` acompanham a entrega e são independentes do resultado dos testes. Os destinos Jira e Confluence exigem `reportJiraUrl` (tarefa do Dev). `reportQaJiraUrl` aceita opcionalmente o link da tarefa do QA para exibição no PDF de falhas.

`reportJiraAttachmentStatus` e `reportJiraCommentStatus` registram o resultado de cada etapa no Jira quando o publicador confirma a etapa ao Hub. Uma execução antiga pode apresentar apenas `reportPublishStatus`.

## Integração local do Cypress

| Método | Rota | Resultado |
|---|---|---|
| GET | `/api/cypress` | Projeto evologCypress, presença da configuração e contagem de telas e specs disponíveis |
| POST | `/api/cypress/sync` | Sincroniza as specs por caminho e devolve os totais atualizados. A origem vem do ambiente do backend. |
| POST | `/api/cypress/runs` | 202 · coloca uma execução imediata na fila local e devolve o registro com `id` e `runStatus: PENDING` |
| GET | `/api/cypress/runs/{id}` | 200 · consulta o status e o resultado da execução pelo UUID |

Após a sincronização, telas inferidas incluem `sourceDirectory` e podem ter `route` nula. Casos importados incluem `specPath`, `specAvailable` e `caseCount`. O total conta declarações `it` ou `specify`, inclusive casos registrados a partir de matrizes estáticas. `caseCount` fica nulo quando a contagem está indisponível. O catálogo preserva os registros associados quando a spec desaparece. Remover um caso importado pelo endpoint de testes retorna 409.

Para disparar pelo `POST /api/cypress/runs`, informe exatamente um alvo do catálogo (`testId`, `screenId` ou `screenIds`). Use os IDs de `GET /api/projects/{projectId}/workspace` após sincronizar o catálogo. `browser`, `reportDestinations`, `reportJiraUrl` e `reportQaJiraUrl` seguem as mesmas regras dos agendamentos. A API responde 503 se a configuração do executor estiver incompleta.

O executor verifica a fila a cada cinco segundos. O Cypress roda na máquina do backend no modo local ou na máquina do agente no modo remoto. Consulte o `id` retornado até `runStatus` chegar a `PASSED` ou `FAILED`. A resposta segue o formato dos agendamentos e inclui o resumo do Mochawesome quando disponível. [Configuração das duas máquinas](INTEGRACAO-EVOLOG.md#executar-em-duas-máquinas).

```powershell
$body = @{ testId = '<UUID do teste importado>'; browser = 'ELECTRON' } | ConvertTo-Json
$run = Invoke-RestMethod http://localhost:3000/api/cypress/runs -Method Post -ContentType 'application/json' -Body $body
Invoke-RestMethod "http://localhost:3000/api/cypress/runs/$($run.id)"
```

## Relatórios locais

- `GET /api/cypress/reports` lista os PDFs de `cypress/relatorios` com caminho relativo, horário de modificação e `filename` para exibição e download. O nome para download omite sufixos legados de geração e de cópia.
- `GET /api/cypress/reports/{id}` fornece o PDF para o visualizador da tela Relatórios. Use o identificador emitido pela listagem.
- `GET /api/cypress/reports/{id}?download=true` envia o mesmo PDF como anexo com o nome original do arquivo.

No modo remoto, essas rotas servem os PDFs transferidos pelo agente. O caminho retornado inclui o ID da execução.
## Autenticação

As rotas `/api/auth/session`, `/api/auth/login` e `/api/auth/logout` também possuem alias sob `/api/v1`. Em modo `evolog`, as rotas de negócio, incluindo PDFs, exigem cookie de sessão. Escritas também exigem que `Origin` corresponda a `FRONTEND_ORIGIN`.

| Rota | Resultado |
| --- | --- |
| `GET /api/auth/session` | `200` com `mode` (`local` ou `evolog`) e `authenticated` (booleano). |
| `POST /api/auth/login` | Recebe `email` e `password`. Retorna `204` e define o cookie, `401` se as credenciais ou a conta forem recusadas, `429` ao atingir o limite de tentativas e `503` se o serviço estiver indisponível. |
| `POST /api/auth/logout` | Revoga a sessão apresentada e expira o cookie com `204`. |

A saúde do processo é pública. As rotas do agente Cypress exigem o token do agente e o cabeçalho do ambiente.
