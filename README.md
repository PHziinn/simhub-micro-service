# simhub-micro-service

Camada de integração entre SimHub GTSNet e ACCA para o atendimento automatizado N1 do Projeto EACE Aprender Conectado. NestJS, TypeScript, Axios, Swagger, class-validator, class-transformer, ConfigModule, PostgreSQL, Prisma, Docker e Jest.

Não contém IA, frontend, chatbot, envio de WhatsApp nem gerenciamento próprio de chamados. O telefone existente na agenda é apenas um dado de contato.

## Execução local

Requer Node.js 22.13+ e PostgreSQL. O Dockerfile usa Node.js 24.

```powershell
cd simhub-micro-service
Copy-Item .env.example .env
npm ci
# Preencher credenciais e segredos no .env antes de iniciar.
npm run build
npm run db:deploy
npm run start:dev
```

`DATABASE_URL` deve apontar para um banco existente. Em desenvolvimento, `docker compose up -d postgres` disponibiliza PostgreSQL na porta 5432. A senha deve coincidir com `POSTGRES_PASSWORD` do `.env`. Codifique caracteres reservados da senha na URL.

| Variável                          | Uso                                                                       |
| --------------------------------- | ------------------------------------------------------------------------- |
| `SIMHUB_BASE_URL`                 | `https://simhub-iu.gtsnet.com.br/api/v1`; HTTPS obrigatório               |
| `SIMHUB_LOGIN`, `SIMHUB_PASSWORD` | Credenciais exclusivas do serviço, obrigatórias                           |
| `ACCA_API_KEY`                    | Chave independente enviada pela ACCA em `x-api-key`; mínimo 32 caracteres |
| `ACCA_WEBHOOK_SECRET`             | Segredo independente para HMAC; mínimo 32 caracteres                      |
| `PORT`                            | Porta HTTP; padrão `3000`                                                 |
| `DATABASE_URL`                    | Conexão PostgreSQL obrigatória                                            |
| `POSTGRES_PASSWORD`               | Senha do PostgreSQL criado pelo Compose                                   |
| `HTTP_TIMEOUT_MS`                 | Timeout Axios; padrão `10000`                                             |
| `SIMHUB_SESSION_TTL_MS`           | Limite de reutilização local da sessão; padrão `900000`                   |
| `SWAGGER_ENABLED`                 | `true` habilita `/api/docs` e `/api/docs-json`; padrão `false`            |

Para gerar cada segredo da ACCA: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Use valores diferentes para chave de API e HMAC. Guarde o `.env` localmente; em implantação, injete segredos pelo ambiente/gerenciador de segredos. As credenciais do SimHub nunca são fornecidas à ACCA.

## Docker

No `.env`, configure a conexão **interna** com o hostname `postgres`, por exemplo `postgresql://simhub:SENHA_CODIFICADA@postgres:5432/simhub`, e a mesma senha em `POSTGRES_PASSWORD`. Configure `SWAGGER_ENABLED=false` em produção.

```powershell
docker compose up --build -d
docker compose logs -f app
docker compose down
```

O Compose aguarda PostgreSQL saudável, aplica migrations em um contêiner separado e inicia a aplicação como usuário sem privilégios. Os volumes são preservados no encerramento. A porta publicada usa `PORT` do ambiente; a aplicação dentro do contêiner usa 3000. As portas ficam vinculadas a loopback. Para disponibilizar à ACCA, publique por um proxy HTTPS autenticado no ambiente de implantação. O Swagger, quando habilitado, é público e não guarda autorização no navegador.

## Contrato oferecido à ACCA

Prefixo `/api/v1`. Todas as operações de integração exigem `x-api-key: <ACCA_API_KEY>`. Health é público. O serviço não oferece endpoint para obter a sessão do SimHub.

| Método e rota                   | Comportamento                                                |
| ------------------------------- | ------------------------------------------------------------ |
| `GET /chamados?page=1&limit=20` | Consulta `GET /chamados` no SimHub                           |
| `GET /contatos?page=1&limit=20` | Consulta `GET /agenda-contatos` no SimHub                    |
| `POST /chamados/:id/notas`      | Envia `{ "nota": "..." }` ao SimHub; exige `Idempotency-Key` |
| `POST /webhooks/acca`           | Valida e persiste o recebimento de evento; responde 202      |
| `GET /health/live`              | Processo ativo                                               |
| `GET /health/ready`             | Testa PostgreSQL; 503 se indisponível                        |

As consultas retornam `{ data, total, page, limit, totalPages }`. `page` começa em 1 e `limit` aceita 1 a 100. Apenas esses parâmetros são aceitos; filtros extras dependem de confirmação do contrato do SimHub. Não são percorridas todas as páginas automaticamente.

Chamados expõem uma lista explícita de campos necessários ao N1: identificadores, escola, localização, provedor, status, prioridade, datas, falha, análise, devolutiva e resumo Omada. Contatos expõem escola e responsáveis com identificador, título, nome, telefone e ordem. Cabeçalhos, cookies, tokens, configurações Axios e campos extras do fornecedor não são repassados. Os dados pessoais permitidos não são registrados em logs.

O `OmadaModule` projeta exclusivamente `omada_resumo` dos chamados (`gwOnline`, `gwTotal`, `apOnline`, `apTotal`, `swOnline`, `swTotal`). Não há chamada direta a uma API Omada porque esse endpoint não foi fornecido. Os contratos usados são as rotas e amostras fornecidas nesta solicitação; não foram feitas chamadas de negócio com credenciais reais.

### Notas e idempotência

```http
POST /api/v1/chamados/1183/notas
x-api-key: <ACCA_API_KEY>
Idempotency-Key: acca-nota-1183-001
Content-Type: application/json

{"nota":"Tentativa de contato sem retorno."}
```

`nota` exige texto não vazio de até 10.000 caracteres. O ID é um inteiro positivo representado como string; a chave de idempotência aceita 8 a 128 caracteres alfanuméricos, hífen e sublinhado. Resposta 201: `{ operationId, status: "SUCCEEDED", duplicate }`, sem o corpo bruto do SimHub.

A reserva da chave é gravada **antes** do POST, com unicidade no PostgreSQL. Reenvio de uma operação concluída retorna o mesmo identificador com `duplicate: true`. Uma chave reutilizada para outro chamado ou texto retorna 409. Requisições concorrentes com a mesma chave podem receber 409 enquanto a primeira está em andamento; consulte/reenvie a mesma operação depois, sem gerar outra chave.

Timeout, erro de comunicação ou falha após o envio deixam a operação `UNCERTAIN`; interrupção do processo pode deixá-la `PENDING`. Esses estados bloqueiam nova execução e exigem reconciliação manual pelo operador com as notas existentes no SimHub. Não há endpoint administrativo para desbloqueá-los. Não exclua reservas nem gere outra chave para contornar uma situação incerta. O corpo da nota não é persistido: guarda-se somente hash, referência ao chamado e estado. Isso evita duplicação automática; não promete entrega exatamente uma vez sem suporte do fornecedor.

### Webhook ACCA

Este é um contrato de entrada **definido pelo microserviço**; sua adoção pelo produtor ACCA precisa ser acordada. Ele registra recebimento, sem atualizar chamados ou disparar atendimento. Tipos de evento são rótulos opacos, sem automação associada.

```json
{
  "eventId": "acca-evento-001",
  "type": "n1.atendimento.atualizado",
  "ticketId": "1183",
  "occurredAt": "2026-11-30T12:00:00Z"
}
```

Além de `x-api-key`, envie `x-acca-timestamp` com Unix timestamp em segundos e `x-acca-signature` como `sha256=<hexadecimal minúsculo>`. A assinatura é HMAC-SHA256 com `ACCA_WEBHOOK_SECRET` sobre `timestamp + "." + bytes originais do JSON`. Tolerância: cinco minutos para mais ou para menos. Cada reentrega fora dessa janela deve ser assinada novamente, mantendo `eventId`.

Exemplo do cálculo no produtor Node.js:

```typescript
const body = JSON.stringify(event);
const timestamp = String(Math.floor(Date.now() / 1000));
const signature =
  "sha256=" +
  createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(body)
    .digest("hex");
// Enviar exatamente a string body, sem serializar novamente.
```

Eventos são únicos por origem e `eventId`. Duplicatas equivalentes retornam o mesmo recibo com `duplicate: true`; conteúdo divergente com o mesmo identificador retorna 409. Persistem-se apenas os campos validados e um hash, sem payload arbitrário ou segredos. Não há prazo automático de exclusão das chaves; apagar registros permite reentregas serem aceitas novamente. Planeje retenção conforme a janela de reentrega da integração.

## Sessão do SimHub

`SimHubAuthService` executa `POST /auth/login` com `{ login, senha }` quando necessário. A primeira chamada de negócio autentica; chamadas concorrentes compartilham a mesma promessa de login. A sessão fica somente na memória do processo, com renovação por TTL, `expires_in`, expiração de cookie ou HTTP 401.

Não há configuração que presuma Bearer ou cookie. O mecanismo é escolhido pela resposta efetivamente recebida:

- Cabeçalho `Authorization: Bearer ...`; ou JSON com `token_type: "Bearer"` e `access_token`/`token`, na raiz ou em `data`: envia `Authorization`.
- `Set-Cookie` utilizável para a API: usa cookie jar RFC, respeitando domínio, caminho, expiração e `Secure`, e incorpora rotações da sessão nas respostas.
- Campo `access_token`, `accessToken` ou `token` sem esquema explícito e sem cookie: só seleciona Bearer após confirmar uma consulta autenticada de leitura a `GET /chamados?page=1&limit=1`. Essa verificação ocorre dentro do mesmo bloqueio de login, sem persistir ou repassar a resposta.
- Resposta sem evidência reconhecida ou verificação rejeitada: falha fechada com 503. Um campo de token opaco isolado não prova o esquema de autenticação. Outros formatos e cookies que exijam um protocolo CSRF adicional dependem de confirmação do contrato.

Quando há evidência de ambos, Bearer tem precedência. O sucesso de chamadas posteriores confirma a validade da sessão. **Sem credenciais fornecidas no ambiente, o mecanismo real deste SimHub ainda não foi confirmado em execução.** Não envie credenciais pela conversa; configure-as diretamente no ambiente.

HTTP 401 invalida apenas a geração da sessão usada pela requisição e permite uma única nova autenticação/repetição. Um 401 atrasado não derruba uma sessão recém-renovada. Um segundo 401 encerra a tentativa. Falhas de login têm cooldown de cinco segundos; timeout e 5xx não geram retries automáticos. A repetição de POST após 401 depende de o fornecedor rejeitar a operação antes de produzir efeitos, conforme a semântica de autenticação HTTP.

Axios tem timeout, limites de tamanho, HTTPS obrigatório e redirects desabilitados para impedir que credenciais acompanhem redirecionamentos. O proxy de ambiente é desabilitado para esse cliente. Destinos são fixos e internos ao serviço, sem endpoint de proxy arbitrário. Cada réplica mantém sua própria sessão; não há coordenação de login entre processos, portanto confirme se o SimHub permite sessões concorrentes antes de escalar horizontalmente.

## Módulos e operação

`SimHubModule`, `AuthModule`, `ChamadosModule`, `ContatosModule`, `OmadaModule`, `NotasModule`, `WebhooksModule` e `HealthModule`, com um `DatabaseModule` compartilhado. Controllers tratam HTTP, serviços coordenam as operações e o `SimHubClient` concentra as requisições autenticadas. Prisma acessa diretamente os dois modelos necessários: recibos de eventos e idempotência de notas.

Validação global transforma DTOs e rejeita propriedades desconhecidas. Corpos JSON são limitados a 64 KiB. Exceções retornam mensagem sanitizada e `x-request-id` gerado pelo servidor. Logs incluem apenas eventos internos, método, status e identificador de requisição; não incluem payloads, URLs, headers ou exceções externas. Erros de inicialização também são sanitizados. Health de prontidão consulta apenas PostgreSQL e não faz login no SimHub.

## Verificação

```powershell
npm run build
npm run db:validate
npm test
# Opcional: PostgreSQL real e exclusivo de testes, com nome terminado em _test:
$env:TEST_DATABASE_URL = 'postgresql://usuario:senha@localhost:5432/simhub_test'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
npm run db:deploy
npm run test:integration
```

Os testes padrão substituem somente dependências externas e exercitam o pipeline HTTP real: autenticação ACCA, DTOs, HMAC sobre bytes originais, projeção segura, erros, Swagger, login simultâneo, cookies, expiração, 401 e limites de retry. A suíte de PostgreSQL verifica concorrência, unicidade, reentrega e bloqueio de notas incertas em novas instâncias do serviço. Ela limpa somente os registros que criou.
