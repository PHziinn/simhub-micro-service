# Implantação e operação

Este documento é destinado à equipe operadora. A entrega externa à ACCA usa [INTEGRATION.md](INTEGRATION.md), [AUTHENTICATION.md](AUTHENTICATION.md), [WEBHOOKS.md](WEBHOOKS.md), `openapi.json` e a coleção Postman. Nenhuma credencial interna deve ser enviada junto desses arquivos.

## Requisitos e configuração

Node.js 22.13+ (imagem Docker Node 24), PostgreSQL 17+ e Docker Compose v2. Não há Redis, BullMQ ou frontend. Os serviços são aplicação, PostgreSQL e um job temporário de migrations.

```powershell
Copy-Item .env.example .env
# Preencha os valores privados diretamente no ambiente seguro.
docker compose -f docker-compose.yml up --build -d
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs -f app
```

`docker-compose.yml` é a configuração canônica, permitindo também `docker compose up`. No `.env` de Docker, `DATABASE_URL` deve usar hostname `postgres`, usuário/banco `simhub` e a senha de `POSTGRES_PASSWORD`, codificada para URL. Na execução local use `localhost`. O `.env.example` contém apenas valores de desenvolvimento e campos vazios; gere senhas e segredos próprios antes da publicação.

| Variável                          | Regra/padrão                                                           |
| --------------------------------- | ---------------------------------------------------------------------- |
| `DATABASE_URL`                    | Conexão PostgreSQL, obrigatória                                        |
| `POSTGRES_PASSWORD`               | Senha do banco criado pelo Compose                                     |
| `ACCA_API_KEY`                    | Aleatória, mínimo 32 caracteres; entregar à ACCA por canal seguro      |
| `ACCA_WEBHOOK_SECRET`             | Segredo HMAC independente, mínimo 32 caracteres                        |
| `SIMHUB_BASE_URL`                 | Endereço HTTPS interno da API do fornecedor                            |
| `SIMHUB_LOGIN`, `SIMHUB_PASSWORD` | Credenciais internas exclusivas; nunca entregar à ACCA                 |
| `ACCA_N1_ALLOWED_INEPS`           | INEPs aprovados separados por vírgula; vazio bloqueia acesso aos dados |
| `ACCA_N1_ALLOWED_TICKETS`         | Restrição adicional opcional aos tickets, dentro dos INEPs permitidos  |
| `PORT`                            | 3000; no Compose aplicação usa 3000 e porta externa usa esta variável  |
| `SWAGGER_ENABLED`                 | `.env.example`: true; habilita `/docs` protegido pela API Key          |
| `RATE_LIMIT_PER_MINUTE`           | 120 por quota; inteiro de 1 a 10.000                                   |
| `HTTP_TIMEOUT_MS`                 | 10.000; máximo 60.000                                                  |
| `SIMHUB_SESSION_TTL_MS`           | 900.000; máximo 86.400.000                                             |
| `SIMHUB_QUERY_CACHE_TTL_MS`       | 30.000; máximo 300.000                                                 |
| `OMADA_STATUS_MAX_AGE_MS`         | 300.000; máximo 86.400.000                                             |
| `SIMHUB_CACHE_MAX_ENTRIES`        | 200; máximo 2.000                                                      |
| `SIMHUB_MAX_QUERY_PAGES`          | 1.000; máximo 10.000                                                   |
| `SIMHUB_CHAMADOS_FILTER_MAP`      | `{}`; só configurar nomes/semânticas confirmados pelo fornecedor       |

Todos os valores numéricos acima devem ser inteiros positivos. Alterações no ambiente exigem recriar/reiniciar a aplicação. Não há credencial interna do SimHub em exemplos públicos.

O cliente autentica na origem conforme evidência efetiva da resposta (Bearer ou cookie), guarda sessão somente em memória e renova com TTL ou 401. GET permite uma repetição após 401; POST de nota nunca é repetido automaticamente. Requisições usam HTTPS, timeout, limite de tamanho e redirects desabilitados. Homologue o formato real de login no ambiente antes de publicar.

## Rede e publicação

O Compose publica aplicação e PostgreSQL somente em loopback. A aplicação espera PostgreSQL saudável e migrations concluídas. O contêiner runtime executa com usuário `node` sem privilégios. O job de migration usa o estágio de build com Prisma CLI; o runtime usa dependências de produção.

1. Provisione os domínios de homologação e produção, ainda indefinidos, e certificados TLS.
2. Configure proxy HTTPS apontando para `127.0.0.1:3000` (ou a porta externa escolhida). Preserve `X-API-Key`, `X-Acca-*` e os bytes do JSON. Não reserialize o webhook.
3. Aceite pelo menos 2 MiB no webhook, com timeout compatível com confirmação em até 10 s esperada pela ACCA. O processamento da nota ocorre depois do recebimento.
4. Restrinja exposição de PostgreSQL e configure proteção de abuso na borda, inclusive contra chaves inválidas. Evite registrar headers, query, corpo ou segredos em logs do proxy.
5. Comunique as URLs à ACCA e atualize a tabela de ambientes em `INTEGRATION.md`. Configure callback, API Key e segredo HMAC na origem.
6. Homologue leitura por ticket/INEP, snapshot Omada, nota e reentrega assinada. Use escopo de testes aprovado.

Health autenticado:

```bash
curl -H "X-API-Key: $ACCA_API_KEY" http://127.0.0.1:3000/api/v1/health/live
curl -H "X-API-Key: $ACCA_API_KEY" http://127.0.0.1:3000/api/v1/health/ready
```

Readiness testa somente PostgreSQL; não autentica nem consulta SimHub. Health não consome rate limit. Swagger pode ser desabilitado por ambiente; para cumprir a disponibilização em `/docs`, mantenha habilitado no ambiente entregue.

## Atualização e recuperação

Faça backup e teste restauração antes de atualizar. Execute `docker compose -f docker-compose.yml up --build -d`; o job aplica migrations com `prisma migrate deploy` antes de iniciar app. Migrations existentes são aditivas; rollback exige imagem anterior compatível com o schema. Não reverta o banco apagando inbox/idempotência.

`docker compose -f docker-compose.yml down` preserva o volume. Não use `down -v` em ambientes com dados. Banco e backups precisam de controle de acesso, criptografia e política de retenção, pois o inbox guarda dados pessoais. Credenciais não entram na imagem e arquivos `.env` são ignorados por Git/Docker.

Logs JSON contêm método, status, duração e requestId, sem URL, corpo, headers ou exceções externas. Monitore 429/5xx, readiness e jobs `FAILED`, `NOT_FOUND`, `UNCERTAIN` e leases vencidos. Recuperação automática e reconciliação: [WEBHOOKS.md](WEBHOOKS.md). Reservas `NoteOperation` PENDING/UNCERTAIN também exigem conferir o SimHub antes de intervenção manual auditada; não há reset público.

Rate limit é coordenado entre réplicas; sessão e cache SimHub são locais. Antes de escalar, confirme se o fornecedor permite sessões concorrentes. Contagens por minuto usam o relógio PostgreSQL; assinaturas usam relógio do host.

## Validações

```powershell
npm ci
npm run build
npm run lint
npm test
npm run db:validate
npm run docs:generate
# PostgreSQL dedicado; nome deve terminar em _test.
$env:TEST_DATABASE_URL = 'postgresql://usuario:senha@localhost:5432/simhub_test'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
npm run db:deploy
npm run test:integration
docker compose -f docker-compose.yml config --quiet
```

Os testes de integração usam PostgreSQL real e SimHub simulado. Nunca aponte para produção. A geração de OpenAPI/Postman é offline, usa metadados dos controllers e não acessa serviços externos nem incorpora os segredos do ambiente.

## Critérios pendentes para liberação pública

- Provisionar domínios, DNS, TLS e proxy de homologação/produção.
- Injetar credenciais do operador, escopo N1 aprovado e segredos por canal seguro.
- Homologar chamadas reais e confirmar autenticação/paginação do SimHub; nomes dos filtros nativos continuam sem confirmação e não são presumidos.
- Alinhar adoção pela ACCA do GET Omada e das consultas oferecidas; o POST Omada da API ACCA é outro contrato.
- Definir responsáveis por monitoramento, reconciliação e retenção dos dados pessoais.
- Validar build e execução dos contêineres em host com daemon Docker disponível.
