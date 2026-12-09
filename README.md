# simhub-micro-service

Camada autenticada de integração NestJS entre ACCA e SimHub. Disponibiliza consultas de chamados, responsáveis e snapshot Omada, inclusão idempotente de notas e recebimento durável de finalizações ACCA. Não gerencia chamados nem encerra ocorrências automaticamente.

## Documentação

- [Como configurar o ambiente](docs/CONFIGURACAO.md).
- [Guia de uso passo a passo](docs/GUIA_DE_USO.md).
- [Integração e exemplos externos](docs/INTEGRATION.md): ambientes, endpoints, paginação, rate limit e erros.
- [Autenticação X-API-Key](docs/AUTHENTICATION.md).
- [Webhooks e assinatura oficial X-Acca-Signature](docs/WEBHOOKS.md).
- [Implantação e operação](docs/DEPLOYMENT.md).
- [Publicação HTTPS com Cloudflare Tunnel](docs/CLOUDFLARE_TUNNEL.md): domínio, token, cache, WAF e testes externos.
- [Relatório de entrega e validações](docs/DELIVERY.md).
- [Contrato Omada](docs/acca-omada.md).
- [OpenAPI](openapi.json) e [coleção Postman](postman_collection.json).

As URLs públicas são configuradas por `PUBLIC_BASE_URL`; os domínios sugeridos `https://simhub-api-homolog.gtsnet.com.br` e `https://simhub-api.gtsnet.com.br` ainda precisam ser provisionados pelo operador. Desenvolvimento Node local: `http://localhost:3000/api/v1`. Swagger vem desabilitado; com `SWAGGER_ENABLED=true`, UI, assets e `/openapi.json` exigem API Key. O consumidor nunca recebe credenciais ou sessão internas do SimHub.

## Execução

Requer Node.js 22.13+ e PostgreSQL, ou Docker Compose. Configure `.env` com os valores privados. As consultas usam os chamados disponíveis para a conta SimHub, sem cadastro prévio de INEPs. Não compartilhe `.env`.

```powershell
Copy-Item .env.example .env
npm ci
npm run build
npm run db:deploy
npm run start:dev
```

Para testar com Docker e uma URL HTTPS temporária, configure no `.env` as credenciais SimHub, `ACCA_API_KEY` e `ACCA_WEBHOOK_SECRET` (cada um com pelo menos 32 caracteres), `POSTGRES_PASSWORD` e `DATABASE_URL` com host `postgres`. `PUBLIC_BASE_URL` e `CLOUDFLARE_TUNNEL_TOKEN` podem ficar vazios:

```powershell
docker compose -f docker-compose.quick.yml config --quiet
docker compose -f docker-compose.quick.yml up -d --build
docker compose -f docker-compose.quick.yml logs -f cloudflared
```

Copie a URL `https://....trycloudflare.com` dos logs e acrescente `/api/v1` para acessar a API, enviando `X-API-Key`. Esse Compose usa um projeto e volume de banco próprios, sem publicar portas no host. O endereço muda ao recriar o túnel e serve somente para testes. Veja [os detalhes do Quick Tunnel](docs/CLOUDFLARE_TUNNEL.md#teste-temporário-com-docker-quick-tunnel).

Para Docker com endereço fixo, use `postgres` como hostname em `DATABASE_URL`, usuário/banco `simhub` e a senha própria de `POSTGRES_PASSWORD` codificada para URL. Configure `APP_ENV=homolog` (ou `production`), `PUBLIC_BASE_URL` e o token real `CLOUDFLARE_TUNNEL_TOKEN` de um Tunnel gerenciado remotamente, seguindo [o guia Cloudflare](docs/CLOUDFLARE_TUNNEL.md). Configure a Published Application com origem **`http://app:3000`**:

```powershell
docker compose config --quiet
docker compose up -d --build
docker compose -f docker-compose.yml logs -f app
```

A composição contém NestJS (`app`), PostgreSQL, migrations e a imagem oficial `cloudflare/cloudflared`. Nenhuma porta é publicada no host. O banco fica em rede Docker interna; app e Tunnel compartilham uma rede com saída à internet. O token é montado como secret somente no conector, com reinicialização automática. Configure Bypass cache para todo o hostname e regras sem desafios de navegador no Dashboard. API Key, HMAC sobre corpo bruto e respostas `no-store` são preservados. Nenhum recurso externo é criado automaticamente.

## Endpoints

Todas as rotas abaixo têm prefixo `/api/v1` e exigem `X-API-Key`.

| Método | Rota                      | Uso                                                     |
| ------ | ------------------------- | ------------------------------------------------------- |
| GET    | `/chamados`               | Listagem autorizada, filtros e paginação                |
| GET    | `/chamados/:ticket`       | Ticket exato                                            |
| GET    | `/contatos`               | Listagem paginada de responsáveis                       |
| GET    | `/contatos/:inep`         | Responsáveis por INEP                                   |
| GET    | `/chamados/:ticket/omada` | Snapshot Omada derivado do SimHub                       |
| POST   | `/chamados/:ticket/notas` | Nota com idempotência persistida                        |
| POST   | `/webhooks/acca`          | Recebimento assinado de chamado.finalizado              |
| GET    | `/health`                 | Processo ativo                                          |
| GET    | `/health/live`            | Processo ativo                                          |
| GET    | `/health/ready`           | Banco e cópias locais utilizáveis; 503 se indisponíveis |

API e webhook têm quotas independentes, por padrão 120 requisições/minuto, compartilhadas no PostgreSQL. A recuperação de webhooks pendentes é automática; escritas com resultado incerto exigem reconciliação e nunca são repetidas automaticamente. Logs JSON e erros são sanitizados; respostas expõem apenas campos permitidos.

Chamados, filtros, tickets, Omada e contatos usam cópias locais compartilhadas em memória. A primeira consulta carrega o recurso; depois, a renovação acontece em segundo plano a cada minuto, independentemente do volume de consultas. Falhas no SimHub preservam a última cópia por até cinco minutos; após esse prazo, a consulta responde 503 até recuperar a sincronização. Intervalo e idade máxima são configuráveis. Reiniciar o processo exige carregar as cópias novamente. Notas continuam sendo enviadas ao SimHub, com idempotência e invalidação das cópias após sucesso.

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
