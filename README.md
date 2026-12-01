# simhub-micro-service

Camada autenticada de integração NestJS entre ACCA e SimHub. Disponibiliza consultas de chamados, responsáveis e snapshot Omada, inclusão idempotente de notas e recebimento durável de finalizações ACCA. Não gerencia chamados nem encerra ocorrências automaticamente.

## Documentação

- [Como configurar o ambiente](docs/CONFIGURACAO.md).
- [Guia de uso passo a passo](docs/GUIA_DE_USO.md).
- [Integração e exemplos externos](docs/INTEGRATION.md): ambientes, endpoints, paginação, rate limit e erros.
- [Autenticação X-API-Key](docs/AUTHENTICATION.md).
- [Webhooks e assinatura oficial X-Acca-Signature](docs/WEBHOOKS.md).
- [Implantação e operação](docs/DEPLOYMENT.md).
- [Relatório de entrega e validações](docs/DELIVERY.md).
- [Contrato Omada](docs/acca-omada.md).
- [OpenAPI](openapi.json) e [coleção Postman](postman_collection.json).

As URLs públicas de homologação e produção **ainda não foram definidas**. Desenvolvimento: `http://localhost:3000/api/v1`. Swagger em `/docs`, com `SWAGGER_ENABLED=true`; UI, assets e `/openapi.json` exigem API Key. O consumidor nunca recebe credenciais ou sessão internas do SimHub.

## Execução

Requer Node.js 22.13+ e PostgreSQL, ou Docker Compose. Configure `.env` com os valores privados e escopo de INEPs aprovado; sem escopo as consultas não disponibilizam dados. Não compartilhe `.env`.

```powershell
Copy-Item .env.example .env
npm ci
npm run build
npm run db:deploy
npm run start:dev
```

Para Docker, use `postgres` como hostname em `DATABASE_URL`, usuário/banco `simhub` e a senha de `POSTGRES_PASSWORD` codificada para URL:

```powershell
docker compose -f docker-compose.yml up --build -d
docker compose -f docker-compose.yml logs -f app
```

A composição contém NestJS, PostgreSQL e um job temporário de migrations. Sem Redis, BullMQ, frontend ou filas externas. As portas são publicadas em loopback; disponibilize à ACCA por proxy HTTPS conforme [implantação](docs/DEPLOYMENT.md).

## Endpoints

Todas as rotas abaixo têm prefixo `/api/v1` e exigem `X-API-Key`.

| Método | Rota                      | Uso                                        |
| ------ | ------------------------- | ------------------------------------------ |
| GET    | `/chamados`               | Listagem autorizada, filtros e paginação   |
| GET    | `/chamados/:ticket`       | Ticket exato                               |
| GET    | `/contatos`               | Listagem paginada de responsáveis          |
| GET    | `/contatos/:inep`         | Responsáveis por INEP                      |
| GET    | `/chamados/:ticket/omada` | Snapshot Omada derivado do SimHub          |
| POST   | `/chamados/:ticket/notas` | Nota com idempotência persistida           |
| POST   | `/webhooks/acca`          | Recebimento assinado de chamado.finalizado |
| GET    | `/health/live`            | Processo ativo                             |
| GET    | `/health/ready`           | PostgreSQL disponível                      |

API e webhook têm quotas independentes, por padrão 120 requisições/minuto, compartilhadas no PostgreSQL. A recuperação de webhooks pendentes é automática; escritas com resultado incerto exigem reconciliação e nunca são repetidas automaticamente. Logs JSON e erros são sanitizados; respostas expõem apenas campos permitidos.

## Verificação

```powershell
npm run build
npm run lint
npm test
npm run db:validate
npm run docs:generate
```

Integração: configure `TEST_DATABASE_URL` para PostgreSQL exclusivo com banco terminado em `_test`, aplique migrations com `DATABASE_URL` apontando para esse banco e execute `npm run test:integration`. Detalhes e limites da validação estão em [DEPLOYMENT.md](docs/DEPLOYMENT.md).

O contrato de assinatura foi conferido na documentação pública ACCA. Os testes usam SimHub simulado: credenciais reais, adoção dos contratos de consulta pela ACCA e publicação dos domínios continuam etapas necessárias de homologação.
