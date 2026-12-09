# Como configurar o simhub-micro-service

Faça esta configuração antes de seguir o [guia de uso](GUIA_DE_USO.md). Os exemplos usam PowerShell, dentro da pasta do projeto. Os valores entre `<...>` são marcadores e precisam ser substituídos.

## 1. Criar o arquivo .env

```powershell
if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
}
notepad .env
```

O `.env` fica na raiz, ao lado de `package.json` e `docker-compose.yml`. Se já existir, edite-o sem sobrescrever os valores atuais.

## 2. Preencher o acesso interno ao SimHub

Preencha `SIMHUB_LOGIN` e `SIMHUB_PASSWORD` com a conta de integração fornecida pelo administrador do SimHub. Confira `SIMHUB_BASE_URL` no `.env.example`: deve apontar para a API HTTPS correta, incluindo seu prefixo de versão.

```dotenv
SIMHUB_LOGIN='<login interno da integração>'
SIMHUB_PASSWORD='<senha interna da integração>'
```

Não há login manual pela API deste microserviço: ele autentica no SimHub quando precisa realizar uma consulta. A ACCA não recebe essas credenciais nem a sessão interna.

## 3. Criar a API Key e o segredo do webhook

Com Node.js instalado, execute este comando duas vezes:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Copie o primeiro resultado para `ACCA_API_KEY` e o segundo para `ACCA_WEBHOOK_SECRET`:

```dotenv
ACCA_API_KEY=<primeiro resultado>
ACCA_WEBHOOK_SECRET=<segundo resultado>
```

Cada execução gera 64 caracteres hexadecimais. Use valores diferentes para os dois campos. Se não tiver Node.js local, gere os segredos no gerenciador de senhas da equipe.

| Segredo               | Como é utilizado                                                                    |
| --------------------- | ----------------------------------------------------------------------------------- |
| `ACCA_API_KEY`        | A ACCA envia a chave pura no cabeçalho `X-API-Key`                                  |
| `ACCA_WEBHOOK_SECRET` | A ACCA calcula a assinatura `X-Acca-Signature`; o servidor verifica essa assinatura |

O segredo HMAC não é enviado como cabeçalho. Ele é combinado previamente com a ACCA por canal seguro.

## 4. Configurar o PostgreSQL

Escolha o modo de execução abaixo. A senha da URL deve corresponder à senha do usuário PostgreSQL.

### Tudo no Docker

No `.env`, configure:

```dotenv
POSTGRES_PASSWORD=<senha própria para o banco>
DATABASE_URL=postgresql://simhub:<senha codificada para URL>@postgres:5432/simhub
```

O Compose cria o usuário `simhub` e o banco `simhub`. O hostname `postgres` funciona entre os contêineres.

Use uma senha própria. Uma senha aleatória hexadecimal, gerada por uma terceira execução do comando anterior, evita caracteres reservados na URL. Não reutilize a API Key nem o segredo HMAC como senha do banco.

### NestJS local e PostgreSQL no Docker

Use os mesmos usuário, banco e senha, alterando o hostname da URL:

```dotenv
POSTGRES_PASSWORD=<senha própria para o banco>
DATABASE_URL=postgresql://simhub:<senha codificada para URL>@localhost:5432/simhub
```

### PostgreSQL já instalado

Crie previamente um banco e um usuário com acesso a ele e preencha:

```dotenv
DATABASE_URL=postgresql://<usuario>:<senha codificada para URL>@localhost:5432/<banco>
```

`POSTGRES_PASSWORD` configura somente o banco criado pelo Compose; ela não altera a senha de um PostgreSQL já existente.

Se a senha tiver caracteres como `@`, `:`, `/`, `#` ou `%`, codifique esses caracteres apenas no componente de senha de `DATABASE_URL`. Em `POSTGRES_PASSWORD`, mantenha a senha original.

## 5. Definir uma restrição opcional de tickets

A integração consulta os chamados disponíveis na API do SimHub para a conta configurada. A ACCA não precisa enviar INEP nem existe lista administrativa de INEPs.

```dotenv
ACCA_N1_ALLOWED_TICKETS=
```

Vazio disponibiliza os chamados retornados pelo SimHub. Para restringir a consulta a tickets específicos, informe os tickets separados por vírgula. O parâmetro `inep` continua disponível como filtro opcional de consulta.

Os responsáveis são vinculados às escolas dos chamados disponíveis.

## 6. Configurar porta, Swagger e limites

Para começar, mantenha:

```dotenv
PORT=3000
SWAGGER_ENABLED=false
RATE_LIMIT_PER_MINUTE=120
HTTP_TIMEOUT_MS=10000
SIMHUB_SESSION_TTL_MS=900000
SIMHUB_QUERY_CACHE_TTL_MS=30000
SIMHUB_SNAPSHOT_REFRESH_MS=60000
SIMHUB_SNAPSHOT_MAX_AGE_MS=300000
OMADA_STATUS_MAX_AGE_MS=300000
SIMHUB_CACHE_MAX_ENTRIES=200
SIMHUB_MAX_QUERY_PAGES=1000
SIMHUB_CHAMADOS_FILTER_MAP={}
```

Os valores de tempo estão em milissegundos. `RATE_LIMIT_PER_MINUTE` controla quotas independentes de API e webhook, compartilhadas entre réplicas.

`SIMHUB_SNAPSHOT_REFRESH_MS` define o intervalo entre sincronizações completas de cada recurso; `SIMHUB_SNAPSHOT_MAX_AGE_MS` limita por quanto tempo uma cópia pode ser servida após falhas da origem e deve superar o intervalo de renovação. Padrão: renovar a cada minuto e servir dados de até cinco minutos. A primeira consulta após iniciar o processo carrega os dados; as seguintes usam a memória. As cópias são locais ao processo e não sobrevivem a reinícios.

`SIMHUB_CHAMADOS_FILTER_MAP` é legado, aceito para compatibilidade. Chamados agora sempre sincronizam sem filtros de consulta e aplicam todos os filtros localmente. `SIMHUB_QUERY_CACHE_TTL_MS` e `SIMHUB_CACHE_MAX_ENTRIES` permanecem para o cache legado; as cópias de chamados/contatos usam os parâmetros `SIMHUB_SNAPSHOT_*`.

Com Docker, a aplicação usa 3000 sem publicar portas no computador. O Compose define `NODE_ENV=production` para a aplicação. Configure também `APP_ENV`, `PUBLIC_BASE_URL` e `CLOUDFLARE_TUNNEL_TOKEN`, seguindo [CLOUDFLARE_TUNNEL.md](CLOUDFLARE_TUNNEL.md). A origem remota deve ser `http://app:3000`. Para executar pelo Node.js local, mantenha `NODE_ENV=development` no `.env`.

## 7. Iniciar e aplicar o banco

### Tudo no Docker

Inicie o Docker Desktop e aguarde o engine estar disponível:

```powershell
docker compose -f docker-compose.yml config --quiet
docker compose -f docker-compose.yml up --build -d
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs --tail=100 app migrate
```

As migrations são aplicadas automaticamente antes de iniciar a aplicação. A validação do Compose confere a configuração, mas não comprova acesso ao SimHub.

### NestJS e PostgreSQL locais

Requer Node.js 22.13+, PostgreSQL local com banco já criado e `DATABASE_URL` com hostname `localhost`. O Compose de publicação não disponibiliza PostgreSQL no host:

```powershell
npm ci
npm run build
npm run db:deploy
npm run start:dev
```

O banco precisa existir antes de aplicar as migrations.

## 8. Validar a configuração

Abra outro terminal. No Compose, substitua a base abaixo por `PUBLIC_BASE_URL` seguido de `/api/v1`; localhost atende somente à execução Node local:

```powershell
$baseUrl = 'http://localhost:3000/api/v1'
$apiKey = Read-Host 'Informe a ACCA_API_KEY configurada no .env'
$headers = @{ 'X-API-Key' = $apiKey }

Invoke-RestMethod -Uri "$baseUrl/health/ready" -Headers $headers
Invoke-RestMethod -Uri "$baseUrl/chamados?page=1&limit=20" -Headers $headers |
    ConvertTo-Json -Depth 10
```

Readiness deve retornar `{ "status": "ok" }`. Isso valida acesso ao banco. A consulta de chamados exercita o SimHub para a conta configurada; uma lista vazia pode ser resultado legítimo dos filtros e do escopo.

Swagger fica desabilitado por padrão. Se habilitado com `SWAGGER_ENABLED=true`, `/docs` e seus assets exigem `X-API-Key`. Para acesso pela UI no navegador, configure um cliente/proxy local que injete esse cabeçalho. Para começar sem essa configuração, use a coleção Postman entregue e as variáveis descritas no [guia de uso](GUIA_DE_USO.md#10-usar-pelo-postman).

## 9. Configurar o lado da ACCA

Quando a URL pública existir, entregue à equipe ACCA por canal seguro:

| Configuração              | Valor a combinar                                         |
| ------------------------- | -------------------------------------------------------- |
| Base da integração        | `https://<dominio do microservico>/api/v1`               |
| Cabeçalho de autenticação | `X-API-Key`                                              |
| Chave                     | Valor de `ACCA_API_KEY`, sem prefixo Bearer              |
| Callback de finalização   | `https://<dominio do microservico>/api/v1/webhooks/acca` |
| Segredo de assinatura     | Valor de `ACCA_WEBHOOK_SECRET`                           |

Os domínios de homologação e produção ainda não estão definidos. A URL deve apontar para este microserviço. A ACCA hospedada externamente não consegue acessar o `localhost` do seu computador.

O Cloudflare Tunnel precisa preservar os cabeçalhos `X-API-Key`, `X-Acca-*` e os bytes originais do JSON. Configure Bypass cache e regras sem desafios conforme [CLOUDFLARE_TUNNEL.md](CLOUDFLARE_TUNNEL.md). O contrato de assinatura está em [WEBHOOKS.md](WEBHOOKS.md).

Não envie `.env`, login, senha, tokens ou cookies internos do SimHub à ACCA.

## 10. Aplicar alterações posteriores

Depois de editar o `.env`, execute:

```powershell
docker compose -f docker-compose.yml up --build -d
```

Na execução local, pare o processo e execute novamente `npm run start:dev`. As alterações de escopo também exigem reiniciar a aplicação.

Se o volume PostgreSQL já foi inicializado, alterar `POSTGRES_PASSWORD` no `.env` não muda a senha armazenada no banco. Nesse caso, altere a senha do usuário no PostgreSQL e atualize as configurações de forma coordenada. Preserve o volume com os dados e as reservas de idempotência.

Para conferir todas as variáveis e os procedimentos de publicação, consulte [DEPLOYMENT.md](DEPLOYMENT.md).
