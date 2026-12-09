# Implantação e operação

Este documento é destinado à equipe operadora. A entrega externa à ACCA usa [INTEGRATION.md](INTEGRATION.md), [AUTHENTICATION.md](AUTHENTICATION.md), [WEBHOOKS.md](WEBHOOKS.md), `openapi.json` e a coleção Postman. Nenhuma credencial interna deve ser enviada junto desses arquivos.

## Requisitos e configuração

Node.js 22.13+ (imagem Docker Node 24), PostgreSQL 17+ e Docker Compose v2 atualizado. Não há Redis, BullMQ ou frontend. Os serviços são aplicação, PostgreSQL, migrations e `cloudflared`. Para configurar token, domínio e regras de borda antes de iniciar, siga [CLOUDFLARE_TUNNEL.md](CLOUDFLARE_TUNNEL.md).

```powershell
Copy-Item .env.example .env
# Preencha os valores privados diretamente no ambiente seguro.
docker compose -f docker-compose.yml up --build -d
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs -f app
```

`docker-compose.yml` é a configuração canônica, permitindo também `docker compose up`. No `.env` de Docker, `DATABASE_URL` deve usar hostname `postgres`, usuário/banco `simhub` e a senha de `POSTGRES_PASSWORD`, codificada para URL. Na execução local use `localhost`. O `.env.example` contém apenas valores de desenvolvimento e campos vazios; gere senhas e segredos próprios antes da publicação.

| Variável                          | Regra/padrão                                                         |
| --------------------------------- | -------------------------------------------------------------------- |
| `DATABASE_URL`                    | Conexão PostgreSQL, obrigatória                                      |
| `POSTGRES_PASSWORD`               | Senha do banco criado pelo Compose                                   |
| `ACCA_API_KEY`                    | Aleatória, mínimo 32 caracteres; entregar à ACCA por canal seguro    |
| `ACCA_WEBHOOK_SECRET`             | Segredo HMAC independente, mínimo 32 caracteres                      |
| `SIMHUB_BASE_URL`                 | Endereço HTTPS interno da API do fornecedor                          |
| `SIMHUB_LOGIN`, `SIMHUB_PASSWORD` | Credenciais internas exclusivas; nunca entregar à ACCA               |
| `ACCA_N1_ALLOWED_TICKETS`         | Restrição opcional aos tickets; vazio permite os chamados do SimHub  |
| `PORT`                            | 3000; no Compose aplicação usa 3000 sem publicação no host           |
| `APP_ENV`                         | `homolog` ou `production`, independente de `NODE_ENV`                |
| `PUBLIC_BASE_URL`                 | Origem HTTPS pública sem `/api/v1`; obrigatória no Compose           |
| `CLOUDFLARE_TUNNEL_TOKEN`         | Token privado do Tunnel, montado como secret somente no conector     |
| `SWAGGER_ENABLED`                 | `false`; se habilitado, `/docs` permanece protegido pela API Key     |
| `RATE_LIMIT_PER_MINUTE`           | 120 por quota; inteiro de 1 a 10.000                                 |
| `HTTP_TIMEOUT_MS`                 | 10.000; máximo 60.000                                                |
| `SIMHUB_SESSION_TTL_MS`           | 900.000; máximo 86.400.000                                           |
| `SIMHUB_QUERY_CACHE_TTL_MS`       | 30.000; máximo 300.000                                               |
| `SIMHUB_SNAPSHOT_REFRESH_MS`      | 60.000; máximo 3.600.000; intervalo após cada sincronização completa |
| `SIMHUB_SNAPSHOT_MAX_AGE_MS`      | 300.000; máximo 86.400.000; deve superar o intervalo de renovação    |
| `OMADA_STATUS_MAX_AGE_MS`         | 300.000; máximo 86.400.000                                           |
| `SIMHUB_CACHE_MAX_ENTRIES`        | 200; máximo 2.000                                                    |
| `SIMHUB_MAX_QUERY_PAGES`          | 1.000; máximo 10.000                                                 |
| `SIMHUB_CHAMADOS_FILTER_MAP`      | Legado, aceito mas não usado nas cópias locais; filtros são locais   |

Todos os valores numéricos acima devem ser inteiros positivos. Alterações no ambiente exigem recriar/reiniciar a aplicação. Não há credencial interna do SimHub em exemplos públicos.

O cliente autentica na origem conforme evidência efetiva da resposta (Bearer ou cookie), guarda sessão somente em memória e renova com TTL ou 401. GET permite uma repetição após 401; POST de nota nunca é repetido automaticamente. Requisições usam HTTPS, timeout, limite de tamanho e redirects desabilitados. Homologue o formato real de login no ambiente antes de publicar.

## Rede e publicação

O Compose não publica portas no host. PostgreSQL fica na rede interna `database`; app e conector compartilham `application`, com saída à internet. A aplicação espera PostgreSQL saudável e migrations concluídas; o Tunnel espera app saudável. O contêiner runtime executa com usuário `node` sem privilégios. O job de migration usa o estágio de build com Prisma CLI; o runtime usa dependências de produção.

1. Configure um Tunnel gerenciado remotamente, token, domínio e DNS/TLS por ambiente conforme [CLOUDFLARE_TUNNEL.md](CLOUDFLARE_TUNNEL.md).
2. Configure Published Application com origem HTTP `app:3000`. Preserve `X-API-Key`, `X-Acca-*` e os bytes do JSON. Não reserialize o webhook.
3. Aceite pelo menos 2 MiB no webhook, com timeout compatível com confirmação em até 10 s esperada pela ACCA. O processamento da nota ocorre depois do recebimento.
4. Configure Bypass cache para o hostname e proteção de abuso sem CAPTCHA/desafios interativos nas rotas ACCA. Não registre headers, query, corpo ou segredos. Não publique PostgreSQL.
5. Comunique as URLs à ACCA e atualize a tabela de ambientes em `INTEGRATION.md`. Configure callback, API Key e segredo HMAC na origem.
6. Homologue leitura por ticket/INEP, snapshot Omada, nota e reentrega assinada. Use escopo de testes aprovado.

Health autenticado:

```bash
curl -H "X-API-Key: $ACCA_API_KEY" "$PUBLIC_BASE_URL/api/v1/health"
curl -H "X-API-Key: $ACCA_API_KEY" "$PUBLIC_BASE_URL/api/v1/health/ready"
```

Readiness testa PostgreSQL e a idade das cópias locais já solicitadas. Uma cópia utilizável mantém readiness em 200 mesmo durante uma pausa do SimHub; uma cópia ausente/em carregamento ou vencida retorna 503. Antes da primeira consulta, verifica somente o banco e a ausência de pausa conhecida na origem. A verificação é passiva: não consulta o SimHub e não garante disponibilidade antes da primeira carga real. `/health` e `/health/live` verificam somente o processo. Health exige API Key e não consome rate limit. Swagger fica desabilitado por padrão; habilite somente quando necessário, mantendo API Key.

Um 429 do SimHub pausa novas chamadas na mesma instância pelo `Retry-After` da origem (segundos ou data HTTP, entre 1 e 300 segundos; padrão de 60 segundos se ausente/inválido). Consultas usam a última cópia utilizável e continuam respondendo; cargas sem cópia válida e escritas afetadas respondem 503. Essa pausa é local ao processo; outras réplicas ou integrações podem consumir a quota da mesma conta.

Existem duas cópias em memória, de chamados e contatos, carregadas sob demanda na primeira consulta e depois renovadas em segundo plano. Todos os filtros, páginas, tickets, INEPs e Omada reutilizam essas cópias, sem criar entradas por consulta. A renovação de recursos ocorre em sequência, com uma carga em andamento por recurso, substituição atômica após validação completa e recuo exponencial após falhas (até cinco minutos). A API serve cópias de até `SIMHUB_SNAPSHOT_MAX_AGE_MS` desde a última carga completa; dados mais antigos retornam 503. Uma nota enviada com sucesso invalida as cópias, exigindo nova carga na consulta seguinte.

A memória cresce com o total de registros projetados e autorizados, limitada pelo máximo de páginas da origem; durante a renovação coexistem a cópia anterior e a nova. Não são retidos campos privados da resposta bruta. As cópias não sobrevivem a reinícios. Monitore `simhub_snapshot_refreshed` e `simhub_snapshot_refresh_failed`, com recurso e timestamp dos logs. A renovação ainda pode receber 429 se a própria varredura ou outros consumidores excederem a quota; ajuste o intervalo conforme o limite confirmado do fornecedor. O limite local da API permanece independente.

Diagnóstico de 502 intermitente: correlacione `requestId` com `simhub_request_failed` nos logs da aplicação. `status: 429` nesse evento indica quota da origem, enquanto o limitador local responde 429 com `X-RateLimit-*`. Confira `RestartCount`, `OOMKilled` e `StartedAt` do contêiner para investigar reinícios. Teste a mesma leitura dentro do contêiner para separar falha da aplicação de falha no túnel.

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

- Criar Tunnels e configurar domínios, DNS/TLS, Bypass cache e WAF de homologação/produção.
- Injetar credenciais do operador, eventual restrição de tickets e segredos por canal seguro.
- Homologar chamadas reais e confirmar autenticação/paginação do SimHub; nomes dos filtros nativos continuam sem confirmação e não são presumidos.
- Alinhar adoção pela ACCA do GET Omada e das consultas oferecidas; o POST Omada da API ACCA é outro contrato.
- Definir responsáveis por monitoramento, reconciliação e retenção dos dados pessoais.
- Validar build e execução dos contêineres em host com daemon Docker disponível.
