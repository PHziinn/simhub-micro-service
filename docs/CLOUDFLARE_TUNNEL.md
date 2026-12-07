# Publicação HTTPS com Cloudflare Tunnel

O Compose mantém os serviços `app` (NestJS), `postgres`, `migrate` e `cloudflared`. O nome Docker da aplicação existente foi preservado: a origem do Tunnel é **`http://app:3000`**. Não use `localhost`, IP de container ou o hostname público como origem.

Fluxo: ACCA → HTTPS Cloudflare → Tunnel com conexões de saída → `cloudflared` → HTTP `app:3000` → PostgreSQL. Nenhum serviço publica portas no host. O NestJS já escuta em `0.0.0.0:3000`. `app` e `cloudflared` compartilham a rede bridge `application`, com saída à internet; somente `app`, `migrate` e `postgres` acessam a rede `database`, marcada `internal: true`. A aplicação continua acessando o SimHub via HTTPS.

## Teste temporário com Docker (Quick Tunnel)

Use o arquivo independente `docker-compose.quick.yml` para obter uma URL HTTPS temporária sem conta Cloudflare, domínio ou token. Requer Docker Engine ativo e Compose v2. Ele inicia banco, migrations, API e conector; a origem interna é `http://app:3000`, sem publicar portas no host.

No `.env`, preencha credenciais SimHub, `ACCA_API_KEY` e `ACCA_WEBHOOK_SECRET` (cada um com pelo menos 32 caracteres). Configure `POSTGRES_PASSWORD` e `DATABASE_URL` com host `postgres`, usuário/banco `simhub` e a mesma senha codificada para URL. `PUBLIC_BASE_URL` e `CLOUDFLARE_TUNNEL_TOKEN` podem ficar vazios nesse modo.

```powershell
docker compose -f docker-compose.quick.yml config --quiet
docker compose -f docker-compose.quick.yml up -d --build
docker compose -f docker-compose.quick.yml logs -f cloudflared
```

Copie dos logs a URL `https://....trycloudflare.com`. A API usa essa origem seguida de `/api/v1`; por exemplo, `/api/v1/chamados`, sempre com `X-API-Key`. O webhook usa `/api/v1/webhooks/acca` e mantém a exigência de assinatura. Sair dos logs com Ctrl+C mantém os containers em execução.

O projeto Compose `simhub-micro-service-quick` possui seu próprio volume PostgreSQL. Para parar os serviços, preservando o banco:

```powershell
docker compose -f docker-compose.quick.yml down
```

O endereço muda quando um novo túnel é criado; atualize os consumidores que o utilizam. Caso preencha `PUBLIC_BASE_URL` para identificar o endereço nos contratos gerados, use a origem recebida e recrie somente a API com `docker compose -f docker-compose.quick.yml up -d --no-deps app`, preservando o conector.

Quick Tunnels servem para testes e desenvolvimento, sem garantia de disponibilidade. Para endereço estável, siga a configuração com token nas seções seguintes. [Documentação oficial de Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

## Preparar os ambientes

Requer Docker Engine ativo, Docker Compose v2 atualizado (com secrets provenientes de variáveis de ambiente), conta Cloudflare e zona DNS sob gestão da conta. Nenhum recurso Cloudflare é criado por este repositório.

Crie `.env` a partir de `.env.example` e preencha em editor seguro:

| Variável                  | Configuração                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `CLOUDFLARE_TUNNEL_TOKEN` | Token real do Tunnel do ambiente; obrigatório para conectar                              |
| `PUBLIC_BASE_URL`         | Origem HTTPS pública, sem `/api/v1`, credenciais, query ou fragmento                     |
| `APP_ENV`                 | `homolog` ou `production`; também aceita `development` e `test`                          |
| `SWAGGER_ENABLED`         | `false` por padrão; se necessário, `true` mantém API Key na UI, assets e especificação   |
| `DATABASE_URL`            | Host `postgres`, porta `5432`, usuário/banco `simhub`, senha própria codificada para URL |
| `POSTGRES_PASSWORD`       | A mesma senha própria do banco, sem codificação de URL                                   |
| `ACCA_API_KEY`            | Chave privada de pelo menos 32 caracteres, entregue à ACCA por canal seguro              |
| `ACCA_WEBHOOK_SECRET`     | Segredo HMAC independente, de pelo menos 32 caracteres                                   |

Preencha também credenciais SimHub e escopo N1 aprovado, conforme [CONFIGURACAO.md](CONFIGURACAO.md). `PUBLIC_BASE_URL` identifica o endereço a fornecer à ACCA; não provisiona DNS nem configura a rota remota. `APP_ENV` identifica o ambiente; não seleciona automaticamente banco, Tunnel ou credenciais. A URL pública pode ficar vazia somente na execução Node local; o Compose a exige.

Sugestões **ainda não provisionadas nem verificadas**:

| Ambiente    | Origem sugerida                            | `APP_ENV`    |
| ----------- | ------------------------------------------ | ------------ |
| Homologação | `https://simhub-api-homolog.gtsnet.com.br` | `homolog`    |
| Produção    | `https://simhub-api.gtsnet.com.br`         | `production` |

Use Tunnels, tokens, API Keys, segredos HMAC, bancos, volumes e escopos distintos. Preferencialmente use hosts ou diretórios de implantação separados, cada qual com seu `.env`. Se compartilhar um host, use projetos Compose distintos (`docker compose -p simhub-homolog ...` e `docker compose -p simhub-production ...`); o `name` padrão é igual e não separa os ambientes sozinho. Não use o token de homologação em produção.

## Criar o Tunnel e obter o token

1. No Dashboard Cloudflare, acesse **Networking → Tunnels → Create Tunnel**. Na interface Zero Trust, a opção também pode aparecer em **Networks → Connectors → Cloudflare Tunnels**.
2. Escolha o conector **Cloudflared**, gerenciado remotamente, e dê um nome identificando o ambiente.
3. Na instalação do conector, selecione **Docker**. Copie somente o token do comando sugerido para `CLOUDFLARE_TUNNEL_TOKEN` no `.env`. Não execute o comando Docker sugerido: o Compose já gerencia o conector.
4. Para recuperar o token posteriormente, abra o Tunnel e selecione **Add a replica / Install connector**. O token não é uma API Key da Cloudflare nem a chave ACCA.

O Compose lê essa variável e monta um secret somente em `/run/secrets/cloudflare_tunnel_token` no `cloudflared`. O comando usa `--token-file`; o token não aparece nos argumentos do processo. `app` e `migrate` sobrescrevem essa variável com vazio apesar do `env_file` compartilhado. Não há `cert.pem`, login local ou arquivo de ingress local: as rotas são gerenciadas no Dashboard.

Referências oficiais: [criação e publicação](https://developers.cloudflare.com/tunnel/get-started/), [tokens](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/), [parâmetros do conector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/).

## Configurar domínio e Published Application

1. No Tunnel do ambiente, abra **Routes → Add route → Published application** (também chamado **Published application routes / Public Hostname**).
2. Informe o subdomínio escolhido e a zona DNS correspondente. O hostname deve corresponder a `PUBLIC_BASE_URL`.
3. Deixe **Path** vazio para encaminhar todos os caminhos sem reescrita.
4. Em **Service**, escolha **HTTP** e URL **`app:3000`**, equivalente a `http://app:3000`. O HTTPS externo termina na Cloudflare; o trecho HTTP é restrito à rede Docker. Não selecione HTTPS para essa origem.
5. Salve e confira o registro DNS criado para o hostname, apontando ao Tunnel (`<UUID>.cfargotunnel.com`). Resolva conflitos com registros existentes antes de salvar; não aponte para o IP público do servidor.
6. Confirme certificado de borda ativo para o hostname e use somente a URL HTTPS na ACCA. Não publique PostgreSQL nem uma aplicação TCP para ele.

## Cache, assinatura, WAF e documentação

Antes de liberar acesso, na zona do domínio crie uma **Cache Rule** com condição **Hostname equals o hostname deste ambiente**, ação **Cache eligibility → Bypass cache**, abrangendo todo o host, inclusive Swagger e erros. Repita para o outro ambiente. Revise a ordem e elimine regras conflitantes que voltem a tornar as respostas elegíveis; remova Cache Everything, Edge TTL que ignore o cache-control e caches de Workers para esses hosts. Se já houve publicação com cache, purgue as entradas existentes.

A aplicação retorna `Cache-Control: no-store` e `Cloudflare-CDN-Cache-Control: no-store`. A regra explícita é necessária porque autenticação usa `X-API-Key` e regras de borda podem sobrepor cabeçalhos. Nunca dependa de proteção automática destinada ao header `Authorization`. Chamados, contatos, Omada, notas, webhooks e documentação não devem ser armazenados no cache compartilhado. [Configurar Bypass cache](https://developers.cloudflare.com/cache/how-to/cache-rules/create-dashboard/).

Preserve `X-API-Key`, todos os `X-Acca-*`, `Content-Type` e os **bytes originais do corpo**. Não adicione Workers, Snippets ou transformações que leiam e reserializem JSON, alterem espaços, acentos, codificação ou quebras de linha; não reescreva o caminho do webhook. Envie JSON UTF-8 sem `Content-Encoding`. Inspeção WAF não exige reserialização. O NestJS mantém `rawBody: true` e valida HMAC-SHA256 de `timestamp + "." + corpo bruto`, com tolerância de 300 segundos. Sincronize o relógio do host. Garanta limite de pelo menos 2 MiB na borda para o callback.

Nas rotas `/api/v1/*` consumidas pela ACCA, **não aplique Managed Challenge, JavaScript Challenge, CAPTCHA, Under Attack Mode ou redirecionamento para login interativo**. Revise WAF, rate limiting e proteções de bots existentes. Se uma proteção exigir exceção, limite-a ao hostname/caminhos da integração e à regra causadora; mantenha proteção de abuso compatível com clientes de servidor. Recursos de bots que não admitem exceções precisam ser desativados para a integração ou substituídos por regras compatíveis. Teste com cliente HTTP sem navegador antes da liberação.

Swagger vem desabilitado. Se habilitado, `/docs`, `/api/docs`, seus assets e as especificações JSON/YAML exigem `X-API-Key`; a interface de autorização do Swagger só aparece depois de autenticar o carregamento dos arquivos. Não passe a chave por query string nem a grave no navegador. Para consultar o contrato autenticado, prefira um cliente HTTP que injete o header ou o artefato offline `openapi.json`.

### Cloudflare Access opcional

Esta implantação não exige Access. Se adotado, configure uma aplicação Access para o hostname e uma política **Service Auth** com um **Service Token** exclusivo da ACCA. Não use política com login de navegador nessas rotas. Confirme que a ACCA consegue enviar, em **todas** as requisições, inclusive callback:

```text
CF-Access-Client-Id: <Client ID real do Service Token>
CF-Access-Client-Secret: <Client Secret real do Service Token>
X-API-Key: <API Key ACCA>
```

Os cabeçalhos Access são adicionais; o webhook continua exigindo HMAC e `X-Acca-*`. Não use o token do Tunnel como Service Token. Defina expiração/rotação e teste sem cookies. [Service tokens e Service Auth](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/).

## Iniciar e verificar conectividade

No firewall, permita saída DNS para o resolvedor e **7844 UDP (QUIC) e TCP (HTTP/2)** aos destinos Cloudflare documentados; permita HTTPS de saída para SimHub e serviços necessários. Não abra portas de entrada. Não marque a rede `application` como `internal`. [Regras de saída oficiais](https://developers.cloudflare.com/tunnel/configuration/#firewall-rules).

```powershell
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
docker compose logs --tail 100 app cloudflared
```

`migrate` deve concluir com código 0, PostgreSQL e app devem ficar saudáveis, e o conector deve aparecer **Healthy/Active** no Dashboard. O Tunnel aguarda o healthcheck da aplicação. O nível `warn` reduz logs; ausência de mensagens não comprova conexão. Não habilite `debug`: ele pode registrar headers e credenciais. A imagem oficial pode não conter shell/curl.

Teste o HTTP interno a partir do container da aplicação, usando o nome de serviço:

```powershell
docker compose exec app node -e "fetch('http://app:3000/api/v1/health',{headers:{'X-API-Key':process.env.ACCA_API_KEY}}).then(r=>{console.log(r.status);process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"
```

Confira com `docker compose ps` que não há mapeamentos `0.0.0.0:...`, `127.0.0.1:...` ou `[::]:...`; portas apenas listadas como `3000/tcp` ou `5432/tcp` são internas. Não é necessário instalar Nginx, Traefik ou Redis.

## Testar os endpoints externos

Com Node.js 22.13+, execute no diretório do projeto. O cliente carrega o `.env` sem imprimir chaves nem dados pessoais; `PUBLIC_BASE_URL` precisa estar configurada. Se Access estiver ativo, injete também `CF_ACCESS_CLIENT_ID` e `CF_ACCESS_CLIENT_SECRET` privados no ambiente e acrescente seus headers ao cliente.

```powershell
@'
const headers = { 'X-API-Key': process.env.ACCA_API_KEY };
if (process.env.CF_ACCESS_CLIENT_ID) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}
const base = process.env.PUBLIC_BASE_URL;
// Substitua ticket/INEP por registros autorizados de homologação.
for (const path of ['/api/v1/health', '/api/v1/chamados',
  '/api/v1/chamados/TICKET_AUTORIZADO', '/api/v1/contatos/INEP_AUTORIZADO',
  '/api/v1/chamados/TICKET_AUTORIZADO/omada']) {
  for (let i = 0; i < 2; i++) {
    const r = await fetch(base + path, { headers, redirect: 'manual' });
    console.log(path, r.status, r.headers.get('cache-control'),
      r.headers.get('cf-cache-status'), r.headers.get('age'));
  }
}
const rejected = await fetch(base + '/api/v1/chamados', { redirect: 'manual' });
console.log('Sem credenciais:', rejected.status);
'@ | node --env-file=.env --input-type=module
```

Espere 200 com registros válidos; sem chave, 401 (ou rejeição Access, quando habilitado). Confira `Cache-Control: no-store`, `CF-Cache-Status: BYPASS` ou `DYNAMIC`, nunca `HIT`, `STALE`, `UPDATING`, `REVALIDATED` ou `MISS` de cache elegível, e ausência de `Age` crescente. Repita com credenciais inválidas após uma consulta válida: nunca deve receber conteúdo autenticado. Redirecionamentos, HTML e desafios indicam regra de borda incompatível. Com Swagger desabilitado, suas rotas devem retornar 404; habilitado, 401 sem chave.

Para testar a escrita `POST /api/v1/chamados/:ticket/notas`, use ticket de homologação aprovado e o corpo `{ "nota": "Teste aprovado de integração", "idempotency_key": "<identificador único do teste>" }`, `Content-Type: application/json` e os mesmos headers. Use o mesmo identificador no reenvio e confirme idempotência conforme [INTEGRATION.md](INTEGRATION.md). Esse teste grava uma nota real.

## Testar o webhook HTTPS

O teste válido persiste o callback e pode gerar uma nota no SimHub pelo worker. Use somente ticket autorizado para testes e evento novo. Salve o payload completo de [WEBHOOKS.md](WEBHOOKS.md) em `callback.json`, ajustando ticket, `evento_id` e datas. O arquivo está ignorado no Git/Docker. Não envie dados reais para ferramentas públicas de teste.

```powershell
@'
const { readFileSync } = await import('node:fs');
const { createHmac } = await import('node:crypto');
const raw = readFileSync('callback.json');
const event = JSON.parse(raw.toString('utf8'));
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = 'v1=' + createHmac('sha256', process.env.ACCA_WEBHOOK_SECRET)
  .update(timestamp + '.').update(raw).digest('hex');
const headers = {
  'Content-Type': 'application/json', 'X-API-Key': process.env.ACCA_API_KEY,
  'X-Acca-Event': 'chamado.finalizado', 'X-Acca-Delivery': event.evento_id,
  'X-Acca-Attempt': '1', 'X-Acca-Timestamp': timestamp,
  'X-Acca-Signature': signature,
};
if (process.env.CF_ACCESS_CLIENT_ID) {
  headers['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
  headers['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}
for (const body of [raw, raw, Buffer.concat([raw, Buffer.from('\n')])]) {
  const r = await fetch(process.env.PUBLIC_BASE_URL + '/api/v1/webhooks/acca', {
    method: 'POST', headers, body, redirect: 'manual',
  });
  console.log('Webhook:', r.status);
}
'@ | node --env-file=.env --input-type=module
```

Resultados esperados: **200, 200, 401**. Primeiro aceite durável, depois duplicata idempotente, por último rejeição de bytes alterados usando a mesma assinatura. A assinatura é calculada sobre o mesmo Buffer enviado; a resposta 200 confirma que o corpo assinado chegou intacto pela borda. Inspecione recibo/auditoria em ambiente seguro para confirmar a duplicata. Valide também assinatura ausente/incorreta, timestamp vencido e API Key inválida: 401, sem persistência. O sucesso de entrega não confirma sucesso posterior da nota; acompanhe os jobs conforme [WEBHOOKS.md](WEBHOOKS.md).

## Proteger, rotacionar e atualizar

Mantenha `.env` e backups sob acesso restrito/gestor de segredos; não coloque token em Git, imagem, linha de comando, screenshots, tickets ou mensagens para a ACCA. Use `docker compose config --quiet`, pois o modo normal pode revelar outros segredos do `env_file`. Secrets do Compose restringem a montagem por serviço, mas não substituem criptografia e controle de acesso do host/Docker. Preserve logs sanitizados e não habilite captura de headers/corpos na Cloudflare.

Para rotacionar: no Tunnel correto, selecione **Rotate token**, obtenha o novo token em **Add replica**, atualize o `.env` por canal seguro e recrie o conector:

```powershell
docker compose up -d --force-recreate cloudflared
```

Confirme Healthy/Active e repita health e teste HMAC. A rotação invalida novas conexões com o token anterior; conexões existentes podem continuar até serem encerradas. Em comprometimento, além de rotacionar, desconecte todas as conexões antigas pela administração Cloudflare e restabeleça somente os conectores autorizados. Não rotacione API Key e HMAC implicitamente junto do Tunnel; são credenciais independentes. [Procedimento oficial](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/).

O Compose usa a imagem oficial `cloudflare/cloudflared:latest`, com atualização automática do binário desativada. Atualize de forma controlada com `docker compose pull cloudflared` e `docker compose up -d cloudflared`, após validação em homologação. Para releases reproduzíveis, fixe o digest oficial validado pelo operador e promova o mesmo digest entre ambientes.

## Diagnosticar 502, 503 e 1033

| Erro                               | Diagnóstico e ação                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **502 Bad Gateway**                | Tunnel conectado, mas origem inacessível: confira `http://app:3000`, tipo HTTP, rede `application`, app saudável e migrations. `localhost:3000` no conector é incorreto. Verifique logs sem aumentar para debug.                                                                                                                                                             |
| **503 Service Unavailable**        | Identifique quem respondeu: JSON sanitizado com `x-request-id` sugere app, por exemplo PostgreSQL indisponível em readiness/rate limit ou SimHub indisponível. Confira app, banco e `Retry-After`. HTML Cloudflare exige verificar regras/Workers, estado do serviço na borda e eventual resposta `http_status:503` na rota remota. Não trate todo 503 como falha de Tunnel. |
| **1033 (frequentemente HTTP 530)** | Cloudflare não encontra conector saudável: confira token correto/não revogado, container reiniciando, saída DNS/7844, Tunnel ativo e hostname/DNS associado ao Tunnel correto. Reinicie/recrie após corrigir configuração.                                                                                                                                                   |

Use `docker compose ps -a`, `docker compose logs --tail 100 postgres migrate app cloudflared`, estado do Tunnel no Dashboard e o teste HTTP interno acima para distinguir as camadas. Não altere a origem para HTTPS nem desabilite verificação TLS para corrigir um serviço que escuta HTTP. [Troubleshooting oficial](https://developers.cloudflare.com/tunnel/troubleshooting/).

## Liberação manual no Dashboard

Criar um Tunnel por ambiente, cadastrar os hostnames escolhidos e `http://app:3000`, obter tokens privados, conferir DNS/TLS, criar regras de Bypass cache e revisar regras WAF/bots sem desafios. Configurar Service Auth somente se Access for adotado. Depois de conectar os containers, testar autenticação, ausência de cache, endpoints e HMAC externo; somente então fornecer à ACCA as URLs `/api/v1` e `/api/v1/webhooks/acca` e suas credenciais por canal seguro.
