# Guia de uso — simhub-micro-service

Este guia mostra como iniciar o serviço e usar a integração com a ACCA. Os comandos usam PowerShell e devem ser executados na pasta do projeto.

Para preencher cada variável do `.env` e preparar o banco, siga primeiro [Como configurar o ambiente](CONFIGURACAO.md).

O serviço consulta dados do SimHub, adiciona notas e recebe a finalização do atendimento ACCA. Ele não cria nem encerra chamados automaticamente.

## 1. Configurar o ambiente

Para executar com Docker, tenha o Docker Desktop instalado e iniciado, com contêineres Linux habilitados.

Crie o arquivo de configuração, caso ainda não exista:

```powershell
if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
}
```

Edite `.env` e preencha:

| Variável                | Como preencher                                    |
| ----------------------- | ------------------------------------------------- |
| `SIMHUB_BASE_URL`       | URL HTTPS da API SimHub fornecida ao operador     |
| `SIMHUB_LOGIN`          | Login interno da conta de integração              |
| `SIMHUB_PASSWORD`       | Senha interna dessa conta                         |
| `ACCA_API_KEY`          | Chave exclusiva que a ACCA enviará em `X-API-Key` |
| `ACCA_WEBHOOK_SECRET`   | Segredo independente para assinar o webhook       |
| `POSTGRES_PASSWORD`     | Senha do PostgreSQL criado pelo Docker Compose    |
| `DATABASE_URL`          | Conexão com o PostgreSQL, conforme exemplo abaixo |
| `ACCA_N1_ALLOWED_INEPS` | INEPs autorizados, separados por vírgula          |
| `SWAGGER_ENABLED`       | `true` para disponibilizar `/docs`                |

Para gerar uma API Key, execute:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Execute novamente para gerar o segredo do webhook. Use valores diferentes, com pelo menos 32 caracteres cada. Se não tiver Node.js no computador, gere os segredos no gerenciador de senhas da equipe.

Para Docker, o formato da conexão é:

```dotenv
DATABASE_URL=postgresql://simhub:SENHA_CODIFICADA@postgres:5432/simhub
```

Substitua `SENHA_CODIFICADA` pela senha de `POSTGRES_PASSWORD`, codificando caracteres reservados para URL. `postgres` é o hostname interno do contêiner; para rodar o NestJS fora do Docker, use `localhost`.

Exemplo de escopo, usando INEPs fictícios:

```dotenv
ACCA_N1_ALLOWED_INEPS=00123456,12345678
ACCA_N1_ALLOWED_TICKETS=
SWAGGER_ENABLED=false
RATE_LIMIT_PER_MINUTE=120
```

Substitua pelos INEPs aprovados. Sem INEPs autorizados, a listagem retorna vazia e as consultas individuais retornam 404. `ACCA_N1_ALLOWED_TICKETS` é uma restrição adicional opcional, dentro dos INEPs permitidos.

O `.env` é exclusivo do operador. Entregue à ACCA somente a API Key, o segredo do webhook e o endereço publicado, pelos canais seguros combinados. Não entregue as credenciais internas do SimHub.

## 2. Iniciar o serviço

Antes de iniciar o Compose, configure `APP_ENV`, `PUBLIC_BASE_URL`, token e Published Application do Tunnel conforme [CLOUDFLARE_TUNNEL.md](CLOUDFLARE_TUNNEL.md). A origem interna é `http://app:3000`.

```powershell
docker compose -f docker-compose.yml up --build -d
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs -f app
```

O Compose inicia PostgreSQL, aplica migrations em um job temporário, inicia o NestJS e conecta o `cloudflared`. Use `Ctrl+C` para sair da visualização dos logs; os contêineres continuam executando.

O Compose não publica portas no host. Os endereços externos usam `PUBLIC_BASE_URL` e os caminhos `/api/v1`, `/docs` e `/openapi.json`. Os endereços abaixo atendem somente à execução Node local com `PORT=3000`:

| Recurso     | Endereço                             |
| ----------- | ------------------------------------ |
| Base da API | `http://localhost:3000/api/v1`       |
| Swagger     | `http://localhost:3000/docs`         |
| OpenAPI     | `http://localhost:3000/openapi.json` |

Homologação e produção usam domínios configuráveis, ainda a provisionar. A publicação HTTPS usa Cloudflare Tunnel, sem portas públicas de entrada. Swagger vem desabilitado por padrão; quando habilitado, exige API Key.

### Alternativa: NestJS e PostgreSQL locais

Requer Node.js 22.13+ e PostgreSQL local com banco criado. Configure `DATABASE_URL` no `.env` com `localhost` no lugar de `postgres`; o banco do Compose não publica sua porta no host.

```powershell
npm ci
npm run build
npm run db:deploy
npm run start:dev
```

Escolha um dos modos de execução: duas aplicações não podem usar a mesma porta ao mesmo tempo.

## 3. Preparar as requisições

Em outro terminal PowerShell, configure a base e informe a API Key definida no `.env`. Com Docker, substitua `http://localhost:3000` pela origem HTTPS de `PUBLIC_BASE_URL`:

```powershell
$baseUrl = 'http://localhost:3000/api/v1'
$apiKey = Read-Host 'Informe a ACCA_API_KEY'
$headers = @{ 'X-API-Key' = $apiKey }
```

O arquivo `.env` é lido pela aplicação; ele não preenche automaticamente as variáveis deste terminal. Todas as chamadas abaixo usam `$headers`.

## 4. Conferir se está funcionando

```powershell
Invoke-RestMethod -Uri "$baseUrl/health/live" -Headers $headers
Invoke-RestMethod -Uri "$baseUrl/health/ready" -Headers $headers
```

Resposta esperada em ambos:

```json
{ "status": "ok" }
```

`live` confirma o processo ativo. `ready` confirma acesso ao PostgreSQL. Esses endpoints não verificam a autenticação nem a disponibilidade do SimHub.

## 5. Consultar chamados

```powershell
$resultado = Invoke-RestMethod `
    -Uri "$baseUrl/chamados?page=1&limit=20" `
    -Headers $headers

$resultado | ConvertTo-Json -Depth 10
```

Resposta ilustrativa:

```json
{
  "data": [
    {
      "id": 1183,
      "ticket": "20260091481",
      "escola_inep": "00123456",
      "escola_nome": "Escola Exemplo",
      "status_geral": "Aberto",
      "omada_resumo": null
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20,
  "totalPages": 1
}
```

Use um ticket real retornado na sua consulta nos próximos exemplos. Os identificadores deste guia são ilustrativos.

Para filtrar por INEP e paginar:

```powershell
Invoke-RestMethod `
    -Uri "$baseUrl/chamados?inep=00123456&page=1&limit=20" `
    -Headers $headers
```

Filtros disponíveis: `inep`, `ticket`, `analista_id` e `status`. São combinados por AND e usam correspondência exata. `status` corresponde ao texto de `status_geral` retornado pela API.

`page` começa em 1; `limit` aceita de 1 a 100, com padrão 20. Avance `page` até `totalPages`. Os totais incluem somente registros autorizados.

## 6. Consultar um chamado específico

```powershell
$ticket = '20260091481'
$ticketPath = [Uri]::EscapeDataString($ticket)

Invoke-RestMethod `
    -Uri "$baseUrl/chamados/$ticketPath" `
    -Headers $headers | ConvertTo-Json -Depth 10
```

A resposta é o objeto do chamado diretamente, sem envelope de paginação. Use o campo `ticket`, e não o `id` interno do SimHub, nos caminhos da API.

## 7. Consultar responsáveis por INEP

```powershell
$inep = '00123456'

Invoke-RestMethod `
    -Uri "$baseUrl/contatos/$inep" `
    -Headers $headers | ConvertTo-Json -Depth 10
```

Resposta ilustrativa:

```json
{
  "inep": "00123456",
  "escola": "Escola Exemplo",
  "pessoas": [
    {
      "id": 1,
      "nome": "Responsável Exemplo",
      "whatsapp": "+5511999999999",
      "ordem": 1
    }
  ]
}
```

O INEP deve ter oito dígitos e ser tratado como texto para preservar zeros iniciais. Os contatos precisam estar vinculados a um chamado autorizado. Números inválidos ou ambíguos retornam `whatsapp: null`.

Para listar contatos com paginação:

```powershell
Invoke-RestMethod -Uri "$baseUrl/contatos?page=1&limit=20" -Headers $headers
```

## 8. Consultar o status Omada

```powershell
Invoke-RestMethod `
    -Uri "$baseUrl/chamados/$ticketPath/omada" `
    -Headers $headers | ConvertTo-Json -Depth 10
```

Interprete `equipment_status`:

| Valor     | Significado                                                       |
| --------- | ----------------------------------------------------------------- |
| `ONLINE`  | Todos os equipamentos cadastrados estão online no snapshot válido |
| `OFFLINE` | Nenhum equipamento cadastrado está online no snapshot válido      |
| `PARTIAL` | Parte dos equipamentos está online                                |
| `UNKNOWN` | Dados ausentes, inválidos ou sem sincronização recente confiável  |

Confira também `stale`, `source_updated_at` e `consulted_at`. O serviço usa o snapshot do SimHub, sem consulta direta à controladora. Equipamentos online não comprovam acesso à internet.

## 9. Adicionar uma nota

Esta chamada grava uma nota no SimHub. Use um chamado autorizado de homologação para testar.

```powershell
$idempotencyKey = [Guid]::NewGuid().ToString()
$body = @{
    nota = 'Contato realizado com o responsável pela escola.'
    idempotency_key = $idempotencyKey
} | ConvertTo-Json

Invoke-RestMethod `
    -Method Post `
    -Uri "$baseUrl/chamados/$ticketPath/notas" `
    -Headers $headers `
    -ContentType 'application/json; charset=utf-8' `
    -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

Resposta esperada, HTTP 201:

```json
{
  "operationId": "04ab19d1-5f73-4c7f-b574-b14f06680751",
  "status": "SUCCEEDED",
  "duplicate": false
}
```

Guarde a chave junto da operação. Para repetir a mesma operação, reutilize **o mesmo `$body`**, sem gerar outro GUID. Após sucesso, a repetição retorna o mesmo identificador com `duplicate: true`.

A nota aceita até 10.000 caracteres e não pode conter apenas espaços. Reutilizar a chave com outro texto ou ticket retorna 409. Operação pendente ou incerta também retorna 409 e exige reconciliação pelo operador; não gere outra chave para contornar esse bloqueio.

## 10. Usar pelo Postman

1. Importe [postman_collection.json](../postman_collection.json).
2. Crie um ambiente privado e selecione-o.
3. Defina `baseUrl` como `http://localhost:3000/api/v1`, sem barra final.
4. Defina `apiKey` com a chave ACCA.
5. Ajuste `ticket` e `inep` para registros autorizados.
6. Para notas, escolha `idempotencyKey` e mantenha esse valor nas repetições da mesma operação.
7. Execute primeiro health e consultas; depois teste as escritas aprovadas.

A coleção já configura o cabeçalho `X-API-Key`. Não exporte os valores privados do ambiente junto da coleção.

## 11. Receber e testar o webhook de finalização

Na configuração da origem ACCA, informe:

| Configuração              | Valor                                      |
| ------------------------- | ------------------------------------------ |
| URL de retorno            | `<base pública da API>/webhooks/acca`      |
| Método                    | `POST`                                     |
| Cabeçalho de autenticação | `X-API-Key`                                |
| Valor da chave            | A API Key combinada com o operador         |
| Segredo de assinatura     | O segredo independente combinado para HMAC |

A URL pública deve incluir `/api/v1`, usar HTTPS e ser acessível pela ACCA. `localhost` serve somente para testes locais.

Para testar pela coleção Postman:

1. Defina `webhookSecret` no ambiente privado com o segredo do servidor.
2. Abra a requisição de recebimento de `chamado.finalizado`.
3. Ajuste o `ticket` no JSON do corpo para um chamado de teste autorizado.
4. Se alterar `evento_id`, altere também o cabeçalho `X-Acca-Delivery` para o mesmo valor.
5. Envie a requisição. O script da coleção calcula timestamp e assinatura sobre o corpo enviado.

O webhook exige `X-Acca-Event`, `X-Acca-Delivery`, `X-Acca-Attempt`, `X-Acca-Timestamp` e `X-Acca-Signature`, além da API Key.

Resposta esperada, HTTP 200:

```json
{
  "receiptId": "04ab19d1-5f73-4c7f-b574-b14f06680751",
  "duplicate": false
}
```

Essa resposta confirma persistência durável. A gravação da nota no SimHub ocorre em segundo plano. Reenviar o mesmo evento e os mesmos bytes retorna `duplicate: true`. Um reenvio manual com outro evento para o mesmo ticket não cria outra nota.

Pendências são recuperadas automaticamente. Escritas com resultado incerto precisam de conferência manual no SimHub. O payload completo, exemplos de assinatura e os estados de processamento estão em [WEBHOOKS.md](WEBHOOKS.md).

## 12. Consultar o Swagger

Swagger vem desabilitado. Com `SWAGGER_ENABLED=true`, a interface fica em `<PUBLIC_BASE_URL>/docs` no Compose, ou `http://localhost:3000/docs` na execução Node local.

A página, os assets e o OpenAPI exigem `X-API-Key`. Abrir a URL em um navegador comum, sem esse cabeçalho, retorna 401. Para usar a UI, configure um cliente ou proxy local para injetar a chave em todas as requisições ao host; depois preencha **Authorize** para executar chamadas.

Para consultar o contrato sem configurar o navegador, abra [openapi.json](../openapi.json) no editor ou importe esse arquivo no Postman.

## 13. Resolver erros comuns

| Situação                     | O que conferir                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------- |
| Docker não conecta ao engine | Inicie o Docker Desktop e aguarde o engine ficar disponível                      |
| Porta 3000 ou 5432 ocupada   | Verifique processos locais; para a aplicação, ajuste `PORT` no `.env`            |
| Serviço não inicia           | Confira variáveis obrigatórias e os logs de `app` e `migrate`                    |
| 400                          | Revise os parâmetros, campos do JSON e cabeçalhos do webhook                     |
| 401 nas consultas            | Confira `X-API-Key` e o valor configurado no servidor                            |
| 401 no webhook               | Confira também segredo, assinatura dos bytes originais e relógio do remetente    |
| Lista vazia ou 404           | Confira escopo de INEPs/tickets e vínculo dos contatos com chamado autorizado    |
| 409 em notas                 | Preserve a chave; confira se o conteúdo mudou ou a operação requer reconciliação |
| 413                          | Reduza o corpo: limite de 64 KiB geral e 2 MiB no webhook                        |
| 429                          | Aguarde o tempo informado no cabeçalho `Retry-After`                             |
| 502 ou 503                   | Confira dependências e logs; se houver `Retry-After`, respeite a espera          |

O limite padrão é de 120 requisições por minuto para a API e mais 120 em quota separada para o webhook. A configuração é compartilhada entre réplicas pelo PostgreSQL. Em chamados de suporte, informe o `requestId` retornado no erro.

## 14. Atualizar e parar

Depois de alterar o código ou o `.env`, recrie a aplicação:

```powershell
docker compose -f docker-compose.yml up --build -d
```

Para acompanhar problemas de inicialização:

```powershell
docker compose -f docker-compose.yml logs --tail=100 app migrate
```

Para parar os serviços preservando os dados:

```powershell
docker compose -f docker-compose.yml down
```

Não use `down -v` se precisar preservar o banco, os recibos dos webhooks e as reservas de idempotência.

## Referências do projeto

- [Contrato de integração, respostas e paginação](INTEGRATION.md)
- [Autenticação](AUTHENTICATION.md)
- [Webhook e recuperação](WEBHOOKS.md)
- [Implantação](DEPLOYMENT.md)
- [Relatório de entrega](DELIVERY.md)
