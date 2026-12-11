# ADR 0008 · Autenticação Evolog e sessões do Hub

**Estado** · Implementado para o contrato de validação HTTP e para persistência de sessões em Oracle ou PostgreSQL. A homologação no Oracle e o contrato corporativo de login estão pendentes.

O backend separa a validação de credenciais no `EvologAuthenticator` da criação e revogação de sessões no `AuthService`. O retorno do verificador confirma a autenticação completa, incluindo o segundo fator quando exigido, e a permissão de acesso ao Hub. O serviço de sessão pode usar Oracle via node-oracledb com parâmetros SQL, conexão TCPS e conta de escopo limitado. O Prisma atende ao PostgreSQL do Hub.

A sessão usa um token aleatório opaco em cookie `HttpOnly`, `SameSite=Strict` e, com HTTPS, `Secure` com prefixo `__Host-`. A tabela de sessão guarda o hash do token, o identificador corporativo e a expiração. O guard global usa a sessão para as rotas de negócio. As operações de escrita validam a origem. O agente remoto mantém seu guard com token de serviço e a rota de saúde é pública. Em produção a API exige autenticação configurada e desativa a documentação HTTP do Swagger.

O serviço corporativo define quem pode usar o Hub. Perfis distintos dentro do Hub e revogação sincronizada com o Evolog dependem dos requisitos de implantação.

[Contrato e instruções de homologação](../LOGIN-EVOLOG.md)
