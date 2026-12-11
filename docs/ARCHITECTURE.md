# Arquitetura · Etapa 1

```mermaid
flowchart LR
    Browser["Angular · localhost:4200"]
    API["NestJS · REST /api · localhost:3000"]
    DB[("PostgreSQL local · 127.0.0.1:5432")]
    Browser -->|HTTP JSON| API
    API -->|Prisma| DB
```

O Angular carrega as rotas do menu sob demanda. Um serviço tipado centraliza HTTP. O dashboard consulta a saúde do processo e os totais do catálogo evologCypress separadamente. Integrações dispara a descoberta local de specs. Execuções aguarda os resultados do worker. Relatórios consulta os PDFs locais por uma rota REST e carrega cada documento quando o usuário o abre ou baixa.

No backend, controladores NestJS recebem os DTOs, o serviço de projetos concentra as operações e o Prisma acessa o banco. A validação rejeita campos desconhecidos. O filtro global padroniza erros e evita devolver mensagens de infraestrutura. O logger em JSON registra falhas internas sem incluir o corpo do pedido ou a URL do banco. CORS permite a origem configurada e o servidor usa loopback por padrão. Em modo Evolog, o backend valida as credenciais com um serviço corporativo HTTPS e usa uma sessão persistida no banco do Hub para autorizar as rotas de negócio.

Os repositórios têm instalação, lockfiles e builds independentes. O Compose provisiona o banco de desenvolvimento e o healthcheck do contêiner mede a disponibilidade do PostgreSQL. A aplicação possui um endpoint separado de saúde do processo. A versão `/api/v1` e os aliases `/api` compartilham os mesmos handlers.

A API REST atende às operações síncronas desta etapa. A etapa de monitoramento pode adicionar um canal WebSocket separado para eventos de execução, com contrato de mensagens e autorização próprios.

- [ADR 0001 · Repositórios e contrato REST](adr/0001-repositorios-e-rest.md)
- [ADR 0002 · Persistência e migrações locais](adr/0002-persistencia-local.md)
- [ADR 0003 · Área de trabalho por projeto](adr/0003-area-de-trabalho.md)
- [ADR 0004 · Catálogo local do evologCypress](adr/0004-catalogo-local-evolog.md)
- [ADR 0005 · Consulta e agendamento por tela](adr/0005-consulta-e-agendamento-por-tela.md)

- [ADR 0006 · Leitura dos relatórios Cypress locais](adr/0006-relatorios-cypress-locais.md)
- [ADR 0008 · Autenticação Evolog e sessões do Hub](adr/0008-autenticacao-evolog.md)
