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

| Variável                          | Uso                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------- |
| `SIMHUB_BASE_URL`                 | `https://simhub-iu.gtsnet.com.br/api/v1`; HTTPS obrigatório                       |
| `SIMHUB_LOGIN`, `SIMHUB_PASSWORD` | Credenciais exclusivas do serviço, obrigatórias                                   |
| `ACCA_API_KEY`                    | Chave independente enviada pela ACCA em `x-api-key`; mínimo 32 caracteres         |
| `ACCA_WEBHOOK_SECRET`             | Segredo independente para HMAC; mínimo 32 caracteres                              |
| `PORT`                            | Porta HTTP; padrão `3000`                                                         |
| `DATABASE_URL`                    | Conexão PostgreSQL obrigatória                                                    |
| `POSTGRES_PASSWORD`               | Senha do PostgreSQL criado pelo Compose                                           |
| `HTTP_TIMEOUT_MS`                 | Timeout Axios; padrão `10000`                                                     |
| `SIMHUB_SESSION_TTL_MS`           | Limite de reutilização local da sessão; padrão `900000`                           |
| `ACCA_N1_ALLOWED_INEPS`           | INEPs autorizados pela ACCA, separados por vírgula; vazio bloqueia consultas N1   |
| `ACCA_N1_ALLOWED_TICKETS`         | Opcional: tickets separados por vírgula; restringe ainda mais os INEPs permitidos |
| `SIMHUB_QUERY_CACHE_TTL_MS`       | TTL de consultas em memória; padrão `30000`, máximo `300000`                      |
| `OMADA_STATUS_MAX_AGE_MS`         | Idade máxima da sincronização Omada; padrão `300000` (5 min), máximo `86400000`   |
| `SIMHUB_CACHE_MAX_ENTRIES`        | Máximo de entradas e de consultas distintas em andamento; padrão `200`            |
| `SIMHUB_MAX_QUERY_PAGES`          | Limite de páginas originais por varredura; padrão `1000`; excedê-lo retorna 503   |
| `SIMHUB_CHAMADOS_FILTER_MAP`      | JSON com nomes de filtros confirmados no SimHub; padrão `{}`                      |
| `SWAGGER_ENABLED`                 | `true` habilita `/api/docs` e `/api/docs-json`; padrão `false`                    |

Para gerar cada segredo da ACCA: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Use valores diferentes para chave de API e HMAC. Guarde o `.env` localmente; em implantação, injete segredos pelo ambiente/gerenciador de segredos. As credenciais do SimHub nunca são fornecidas à ACCA.

## Docker

No `.env`, configure a conexão **interna** com o hostname `postgres`, por exemplo `postgresql://simhub:SENHA_CODIFICADA@postgres:5432/simhub`, e a mesma senha em `POSTGRES_PASSWORD`. Configure `SWAGGER_ENABLED=false` em produção.

```powershell
docker compose up --build -d
docker compose logs -f app
docker compose down
```

O Compose aguarda PostgreSQL saudável, aplica migrations em um contêiner separado e inicia a aplicação como usuário sem privilégios. Os volumes são preservados no encerramento. A porta publicada usa `PORT` do ambiente; a aplicação dentro do contêiner usa 3000. As portas ficam vinculadas a loopback. Para disponibilizar à ACCA, publique por um proxy HTTPS no ambiente de implantação. Health e Swagger também exigem `x-api-key`; o healthcheck do Compose envia a chave pelo ambiente, sem inseri-la no comando. Para abrir o Swagger no navegador, utilize um cliente/proxy local que envie esse cabeçalho inclusive nos assets; não coloque a chave na URL. O Swagger não guarda autorização no navegador.

## Contrato oferecido à ACCA

Prefixo `/api/v1`. Todas as rotas exigem `x-api-key: <ACCA_API_KEY>`, incluindo health e, quando habilitados, `/api/docs`, `/api/docs-json` e `/api/docs-yaml`. O serviço não oferece endpoint para obter a sessão do SimHub.

| Método e rota                   | Comportamento                                                             |
| ------------------------------- | ------------------------------------------------------------------------- |
| `GET /chamados?page=1&limit=20` | Consulta `GET /chamados` no SimHub                                        |
| `GET /chamados/:ticket`         | Consulta pelo ticket exato, dentro do escopo N1 autorizado                |
| `GET /chamados/:ticket/omada`   | Snapshot Omada derivado do SimHub, com validade temporal e quatro estados |
| `GET /contatos/:inep`           | Responsáveis da escola vinculada a chamado autorizado                     |
| `GET /contatos?page=1&limit=20` | Lista paginada dos contatos de escolas com chamados autorizados           |
| `POST /chamados/:ticket/notas`  | Resolve ticket autorizado; recebe `nota` e `idempotency_key` no JSON      |
| `POST /webhooks/acca`           | Valida e persiste chamado.finalizado; responde 200                        |
| `GET /health/live`              | Processo ativo                                                            |
| `GET /health/ready`             | Testa PostgreSQL; 503 se indisponível                                     |

As listagens retornam `{ data, total, page, limit, totalPages }`. `page` começa em 1 e `limit` aceita 1 a 100. Os endpoints por ticket e INEP retornam um único objeto. A listagem de chamados aceita `inep` (oito dígitos, mantendo zeros iniciais), `analista_id`, `ticket` e `status`. Os filtros são exatos e combinados por AND; `status` corresponde a `status_geral`. Parâmetros desconhecidos ou inválidos retornam 400.

Exemplo: `GET /api/v1/chamados?inep=00123456&analista_id=7&status=Aberto&page=1&limit=20`, com `x-api-key`. O valor do status deve ser o texto efetivamente retornado pelo SimHub, respeitando maiúsculas e minúsculas.

Cada consulta sem cache percorre as páginas originais com `page` e `limit=20`, filtra o escopo N1 e calcula totais apenas dos registros autorizados e correspondentes aos filtros. Isso permite buscar tickets e contatos além da primeira página sem revelar contagens globais. Consultas individuais encerram a busca ao encontrar o registro. Respostas inconsistentes, páginas faltantes ou alteração dos totais durante a varredura retornam 502; o limite de páginas retorna 503, sem resultados parciais. A API original não oferece aqui um contrato de snapshot: mudanças que mantenham o mesmo total entre páginas ainda podem alterar a composição dos resultados.

Os nomes e a semântica dos filtros originais não foram fornecidos nem confirmados com credenciais reais. Por padrão, somente `page` e `limit` são enviados ao SimHub e os filtros são aplicados localmente. Após confirmar que os filtros originais fazem correspondência exata, configure, por exemplo, `SIMHUB_CHAMADOS_FILTER_MAP={"inep":"escola_inep","analista_id":"analista_id","ticket":"ticket","status":"status_geral"}` **somente se esses nomes forem confirmados pelo fornecedor**. Esse exemplo não afirma que o SimHub os suporta. A filtragem local e a autorização continuam sendo aplicadas mesmo com o mapeamento. A agenda recebe apenas os parâmetros de paginação fornecidos no contrato.

### Escopo N1 e cache

Antes de usar as consultas, configure `ACCA_N1_ALLOWED_INEPS` com a lista aprovada pela ACCA. Não há heurística que deduza autorização a partir de status, regional ou provedor. Vazio retorna listas vazias e 404 nas consultas individuais, sem consultar o SimHub. `ACCA_N1_ALLOWED_TICKETS`, quando preenchido, limita os chamados à interseção entre tickets e INEPs autorizados; um ticket nunca libera outra escola. Essas listas são configuração administrativa, não parâmetros enviados pelo consumidor. Alterações exigem reinício do processo, descartando também o cache. Ausência e falta de autorização retornam o mesmo 404.

Contatos são vinculados por igualdade exata entre `escola_inep` de um chamado autorizado e `inep` da agenda. Escola autorizada sem chamado correspondente não disponibiliza contatos. Os identificadores INEP devem vir como strings de oito dígitos na API original.

O cache temporário é local a cada processo, com TTL, limite de entradas, descarte LRU e compartilhamento de consultas simultâneas equivalentes. Guarda apenas páginas externas projetadas, resultados individuais permitidos e os INEPs dos chamados autorizados necessários ao vínculo. Páginas brutas do fornecedor são processadas uma por vez e descartadas; falhas não são armazenadas. A relação escola/chamado e o resultado de contatos têm TTLs próprios, portanto a atualização desse vínculo pode levar até duas vezes o TTL. Os dados de consulta não são gravados em PostgreSQL; o banco guarda também o inbox durável e a auditoria dos retornos ACCA.

Chamados expõem somente `id`, `ticket`, `escola_inep`, `escola_nome`, `cidade`, `uf`, `regional`, `provedor`, `status_eace`, `status_omada`, `prioridade`, `analista_id`, `falha`, `analise_inicial`, `devolutiva_tecnica`, `ultima_nota_texto`, `status_geral`, `tem_whatsapp`, `omada_resumo`, `sincronizado_em` e `updated_at`. Campos ausentes são omitidos; resumo Omada ausente é `null`. Contatos expõem `inep`, `escola`, `municipio`, `uf`, `provedor` e `pessoas`, com `id`, `titulo`, `nome`, `whatsapp`, `observacao` e `ordem`. Cabeçalhos, cookies, tokens, configurações Axios e campos extras do fornecedor não são repassados. Os dados pessoais permitidos não são registrados em logs.

O array `pessoas` mantém exatamente a ordem recebida e preserva o campo `ordem`. WhatsApp é normalizado com `libphonenumber-js/max` para E.164, usando Brasil para formatos nacionais com DDD; aceita `+55`, `0055`, `55` sem sinal e números internacionais explícitos. Não inventa DDD nem dígitos ausentes. Valores ausentes, inválidos, ambíguos ou com ramal viram `null`. A validação do formato não confirma a existência de uma conta no WhatsApp.

O `OmadaModule` projeta `omada_resumo` dos chamados (`gwOnline`, `gwTotal`, `apOnline`, `apTotal`, `swOnline`, `swTotal`) e deriva o estado dos equipamentos para `GET /api/v1/chamados/:ticket/omada`. A única fonte é o endpoint autenticado de chamados do SimHub; não há integração direta com a controladora. Veja o [contrato e os exemplos para a ACCA](docs/acca-omada.md), incluindo validade temporal, erros e diferenças em relação ao POST documentado pela ACCA. Não foram feitas chamadas de negócio com credenciais reais.

### Notas e idempotência

```http
POST /api/v1/chamados/20260091481/notas
x-api-key: <ACCA_API_KEY>
Content-Type: application/json

{"nota":"Foi realizado contato com o responsável pela unidade escolar.","idempotency_key":"identificador-unico"}
```

`nota` exige texto não vazio (nem somente espaços) de até 10.000 caracteres. `idempotency_key` é obrigatória no JSON e aceita 1 a 128 caracteres alfanuméricos, hífen e sublinhado. Campos extras são rejeitados. A API Key é validada antes da consulta. O ticket operacional é resolvido por correspondência exata dentro do escopo N1 autorizado, usando a consulta existente e seu cache temporário; ticket ausente ou não autorizado retorna 404 sem reservar chave nem enviar nota. O ID interno deve ser um inteiro positivo válido. Para `ticket: 20260091481` e `id: 1183`, o único POST ao SimHub será `POST /api/v1/chamados/1183/notas`, com apenas `{ "nota": "..." }`. A chave nunca é enviada ao fornecedor. A operação não altera status, prioridade ou analista e não encerra chamados. Resposta 201: `{ operationId, status: "SUCCEEDED", duplicate }`, sem o corpo bruto do SimHub.

A reserva da chave é gravada **antes** do POST, com unicidade no PostgreSQL. Reenvio de uma operação concluída retorna o mesmo identificador com `duplicate: true`. Uma chave reutilizada para outro chamado ou texto retorna 409. Requisições concorrentes com a mesma chave podem receber 409 enquanto a primeira está em andamento; consulte/reenvie a mesma operação depois, sem gerar outra chave.

Timeout, erro de comunicação ou falha após o envio deixam a operação `UNCERTAIN`; interrupção do processo pode deixá-la `PENDING`. Esses estados bloqueiam nova execução e exigem reconciliação manual pelo operador com as notas existentes no SimHub. Não há endpoint administrativo para desbloqueá-los. Não exclua reservas nem gere outra chave para contornar uma situação incerta. O corpo da nota não é persistido: guarda-se somente hash, ticket operacional, chave, identificador da operação, datas e estado. O cache local de consultas é descartado após sucesso para atualizar as notas nas próximas leituras. Isso evita duplicação automática; não promete entrega exatamente uma vez sem suporte do fornecedor.

### Webhook ACCA

Implementa o contrato oficial de [integração ACCA](https://gts-acca.homolog.gorilash.com.br/integracao), confirmado no [OpenAPI](https://gts-acca.homolog.gorilash.com.br/integracao/openapi.yaml) e no [JSON Schema v2](https://gts-acca.homolog.gorilash.com.br/integracao/callback.schema.json). Uma cópia do schema recebido está em `src/webhooks/contracts/acca-callback.schema.json`. O contrato anterior do microserviço (`eventId/type/ticketId/occurredAt`, assinatura `sha256=` e HTTP 202) foi substituído. Os recibos antigos de `IntegrationEvent` são mantidos como histórico e não são processados como retornos oficiais.

`POST /api/v1/webhooks/acca` recebe `evento: chamado.finalizado`, `evento_id`, `ticket`, `status`, `motivo`, `horario_sugerido`, `resumo`, `conclusao`, durações útil/total em segundos, datas de abertura/conclusão e os arrays `chatlog`, `contatos_indicados` e `midias`. `desfecho_n1` é opcional: `D1`, `D2`, `D3`, `D4`, `OK` ou `null`. Campos novos são aceitos e ignorados no processamento; um status desconhecido é tratado como inconclusivo, conforme orientação oficial. O schema valida também os objetos dos arrays, datas e campos nulos obrigatórios.

Cabeçalhos exigidos:

- `x-api-key: <ACCA_API_KEY>`: configure este nome de cabeçalho na origem ACCA. A documentação permite cabeçalho customizado; seu padrão é `Authorization: Bearer`, enquanto este serviço usa a chave pura em `x-api-key`.
- `X-Acca-Event: chamado.finalizado`.
- `X-Acca-Delivery`: igual ao `evento_id` do corpo.
- `X-Acca-Attempt`: inteiro positivo.
- `X-Acca-Timestamp`: Unix em segundos, tolerância de 300 segundos no passado e no futuro.
- `X-Acca-Signature: v1=<hexadecimal minúsculo>`: HMAC-SHA256 com `ACCA_WEBHOOK_SECRET`, calculado sobre `timestamp + "." + bytes originais do corpo`. Valores `v1=` separados por vírgula são aceitos durante rotação; basta um corresponder ao segredo configurado. A comparação usa `timingSafeEqual` por meio de hashes de tamanho fixo.

Exemplo de assinatura no produtor Node.js:

```typescript
const body = JSON.stringify(event);
const timestamp = String(Math.floor(Date.now() / 1000));
const signature =
  "v1=" +
  createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(body)
    .digest("hex");
// Enviar exatamente body como application/json, sem serializar novamente.
```

O Nest preserva `rawBody`. Assinaturas inválidas retornam 401; payload/cabeçalhos inconsistentes, 400; mesmo `evento_id` com bytes diferentes, 409; indisponibilidade de persistência, 503. O limite do webhook é 2 MiB para comportar a conversa completa (413 acima disso); as demais rotas mantêm 64 KiB. **HTTP 200 confirma apenas a gravação durável**, com `{ receiptId, duplicate }`, sem depender da disponibilidade do SimHub. Recibo, job e auditoria são gravados na mesma transação. Eventos repetidos retornam o mesmo recibo; reenvios manuais com novo `evento_id` geram outro recibo, mas compartilham um único job por `ticket`, pois a ACCA documenta uma finalização N1 por ticket.

O worker consulta a fila ao iniciar e a cada cinco segundos. Usa leases de dois minutos e transições condicionais no PostgreSQL para coordenar réplicas. O chamado é identificado por ticket exato após a persistência e confirmação HTTP, usando `ChamadosService` e o `SimHubClient` autenticado existente, dentro do escopo `ACCA_N1_ALLOWED_INEPS`/`ACCA_N1_ALLOWED_TICKETS`. A identificação assíncrona permite guardar o retorno mesmo quando o SimHub está fora do ar. O ID interno validado é usado exclusivamente em `POST chamados/{id}/notas`, com `{ nota }`.

A nota transcreve status, `desfecho_n1`, resumo, conclusão, motivo, horário sugerido, datas e durações recebidos, atribuindo os dados à ACCA. `link_sem_internet`/D3 e `falha_controladora`/D4 são preservados sem acrescentar testes ou diagnósticos. Não se infere D3/D4 quando o código não foi recebido. Nenhum status de chamado é alterado, mesmo com `normalizado`: terminar o N1 não equivale a resolver a falha. A conversa, contatos e mídias permanecem no recibo, sem inclusão automática na nota nem downloads de URLs recebidas. Notas acima de 10.000 caracteres ficam em `FAILED/NOTE_TOO_LONG`, preservando o conteúdo original para tratamento pelo operador.

Estados e recuperação:

| Estado       | Significado e ação                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `PENDING`    | Persistido, aguardando processamento; recuperado na inicialização.                                                       |
| `PROCESSING` | Consulta em andamento; lease vencido permite retomada por outro worker.                                                  |
| `RETRY`      | Consulta ao SimHub falhou; nova tentativa com espera exponencial de 10 s até uma hora, no máximo oito tentativas.        |
| `WRITING`    | Intenção de enviar a nota confirmada no banco antes do POST. Se houver interrupção, o lease vencido leva a `UNCERTAIN`.  |
| `SUCCEEDED`  | SimHub confirmou a nota e o sucesso local foi persistido.                                                                |
| `NOT_FOUND`  | Ticket inexistente ou fora do escopo autorizado; requer conferência pelo operador.                                       |
| `FAILED`     | Limite de tentativas ou nota grande demais; requer tratamento pelo operador.                                             |
| `UNCERTAIN`  | Falha/timeout no POST, interrupção durante o envio ou falha no registro do sucesso. Nunca repete a nota automaticamente. |

A auditoria em `AccaWebhookAudit` registra recebimentos, duplicatas e transições junto com cada alteração de estado; guarda identificadores e datas, sem copiar texto pessoal para logs. Consulte `AccaWebhookJob` para estado, tentativas, erro sanitizado e ID interno. Antes de reprocessar `NOT_FOUND` ou `FAILED`, corrija o vínculo/escopo ou a causa e registre a intervenção em auditoria na mesma transação da volta a `PENDING` (zerando tentativas, lease e `nextAttemptAt`).

Para `UNCERTAIN`, confira primeiro as notas reais do chamado no SimHub, procurando o identificador `Evento:` da nota. Se a nota estiver presente, registre a reconciliação em auditoria e marque `SUCCEEDED`. Somente com confirmação de que a nota não foi aplicada, registre a decisão e retorne o job a `PENDING`. Enquanto o resultado estiver incerto, mantenha o bloqueio. Não há endpoint público de desbloqueio; o operador deve executar a correção no banco em transação. Sem uma chave de idempotência documentada no SimHub, não é possível garantir entrega exatamente uma vez na janela entre o POST e a gravação local.

`AccaWebhookEvent` guarda corpo original e JSON completos para recuperação e auditoria. Esses dados incluem contatos, conversas e URLs assinadas de mídia: restrinja o acesso ao banco e aos backups e aplique a política de retenção da organização. Não remova as chaves de deduplicação dentro da janela de reentrega; remover o job permite uma nova nota para o mesmo ticket. As tabelas antigas de notas mantêm seu comportamento anterior.

Aplique a migration antes de iniciar a versão atualizada: `npm run db:deploy`. Configure `ACCA_WEBHOOK_SECRET` e combine `x-api-key` com a equipe ACCA.

## Sessão do SimHub

`SimHubAuthService` executa `POST /auth/login` com `{ login, senha }` quando necessário. A primeira chamada de negócio autentica; chamadas concorrentes compartilham a mesma promessa de login. A sessão fica somente na memória do processo, com renovação por TTL, `expires_in`, expiração de cookie ou HTTP 401.

Não há configuração que presuma Bearer ou cookie. O mecanismo é escolhido pela resposta efetivamente recebida:

- Cabeçalho `Authorization: Bearer ...`; ou JSON com `token_type: "Bearer"` e `access_token`/`token`, na raiz ou em `data`: envia `Authorization`.
- `Set-Cookie` utilizável para a API: usa cookie jar RFC, respeitando domínio, caminho, expiração e `Secure`, e incorpora rotações da sessão nas respostas.
- Campo `access_token`, `accessToken` ou `token` sem esquema explícito e sem cookie: só seleciona Bearer após confirmar uma consulta autenticada de leitura a `GET /chamados?page=1&limit=1`. Essa verificação ocorre dentro do mesmo bloqueio de login, sem persistir ou repassar a resposta.
- Resposta sem evidência reconhecida ou verificação rejeitada: falha fechada com 503. Um campo de token opaco isolado não prova o esquema de autenticação. Outros formatos e cookies que exijam um protocolo CSRF adicional dependem de confirmação do contrato.

Quando há evidência de ambos, Bearer tem precedência. O sucesso de chamadas posteriores confirma a validade da sessão. **Sem credenciais fornecidas no ambiente, o mecanismo real deste SimHub ainda não foi confirmado em execução.** Não envie credenciais pela conversa; configure-as diretamente no ambiente.

HTTP 401 invalida apenas a geração da sessão usada pela requisição. Apenas GET permite uma única nova autenticação/repetição. Um 401 atrasado não derruba uma sessão recém-renovada. Um segundo 401 encerra a tentativa. Falhas de login têm cooldown de cinco segundos; timeout e 5xx não geram retries automáticos. POST de nota nunca é repetido automaticamente, inclusive após 401. Uma nova operação poderá autenticar novamente, mas a chave da operação anterior permanece bloqueada para reconciliação em caso de resultado incerto.

Axios tem timeout, limites de tamanho, HTTPS obrigatório e redirects desabilitados para impedir que credenciais acompanhem redirecionamentos. O proxy de ambiente é desabilitado para esse cliente. Destinos são fixos e internos ao serviço, sem endpoint de proxy arbitrário. Cada réplica mantém sua própria sessão; não há coordenação de login entre processos, portanto confirme se o SimHub permite sessões concorrentes antes de escalar horizontalmente.

## Módulos e operação

`SimHubModule`, `AuthModule`, `ChamadosModule`, `ContatosModule`, `OmadaModule`, `NotasModule`, `WebhooksModule` e `HealthModule`, com um `DatabaseModule` compartilhado. Controllers tratam HTTP, serviços coordenam as operações e o `SimHubClient` concentra as requisições autenticadas. Prisma guarda recibos históricos, idempotência de notas e o inbox ACCA com jobs e auditoria.

Validação global transforma DTOs e rejeita propriedades desconhecidas nas APIs de consulta/notas. O webhook usa o JSON Schema oficial e aceita campos novos conforme esse contrato. Corpos JSON são limitados a 64 KiB nas APIs gerais e a 2 MiB no webhook ACCA. Exceções retornam mensagem sanitizada e `x-request-id` gerado pelo servidor. Logs incluem apenas eventos internos, método, status e identificador de requisição; não incluem payloads, URLs, headers ou exceções externas. Erros de inicialização também são sanitizados. Health de prontidão consulta apenas PostgreSQL e não faz login no SimHub.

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

Os testes padrão substituem dependências externas e exercitam o pipeline HTTP real: API Key inclusive no Swagger e health, DTOs, escopo N1, filtros, paginação completa e contagens autorizadas, consulta por ticket, vínculo por INEP, ordem dos responsáveis, normalização E.164, cache, HMAC, projeção segura, erros, login simultâneo, cookies, expiração, 401 e limites de retry. A suíte de PostgreSQL verifica concorrência, unicidade, reentrega e bloqueio de notas incertas em novas instâncias do serviço. Ela limpa somente os registros que criou.
