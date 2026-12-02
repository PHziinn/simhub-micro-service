# Consulta de equipamentos Omada para a ACCA

## Compatibilidade com a documentação ACCA

Conferência em 30/11/2026: a [documentação pública](https://gts-acca.homolog.gorilash.com.br/integracao) e seu [OpenAPI](https://gts-acca.homolog.gorilash.com.br/integracao/openapi.yaml) descrevem **POST /api/v1/chamados/{ticket}/omada**, hospedado pela ACCA, para receber `{ "omada": { "status": "conectado" | "desconectado", "dispositivos": [...] } }`. O OpenAPI declara `/v1` nos paths, sob o servidor `/api`. Cada dispositivo informado exige `tipo`, `modelo` e `uptime`.

Essa documentação não define um GET hospedado pelo integrador, URL de polling nem um schema de resposta para consulta. Portanto, o GET abaixo é um **contrato oferecido por este microserviço**, cuja adoção pelo consumidor ACCA deve ser alinhada. Implementá-lo não configura automaticamente consultas na ACCA. Nenhum POST à ACCA é realizado por esta implementação.

Mantemos o formato proposto, com `consulted_at` preenchido e `stale=true` quando não é possível verificar a idade da sincronização. Não há conversão automática para `omada.status=conectado`: na documentação ACCA esse valor pode encerrar um atendimento após uma ação da pessoa. Contagens Omada não comprovam acesso à internet e não fornecem modelos ou uptime; esses dados não são inventados.

## Rota e autenticação

```http
GET /api/v1/chamados/20260091481/omada
x-api-key: <ACCA_API_KEY>
```

Use HTTPS na URL do microserviço. A chave é a configurada em `ACCA_API_KEY`, independente das credenciais SimHub, e não deve ser enviada na URL. O ticket é o identificador externo exato, não o ID interno do chamado. A consulta usa os chamados disponíveis no SimHub e, se configurada, a restrição opcional `ACCA_N1_ALLOWED_TICKETS`. Não exige cadastro prévio de INEPs. INEPs mantêm zeros iniciais.

A fonte é exclusivamente `GET https://simhub-iu.gtsnet.com.br/api/v1/chamados`, com autenticação e paginação existentes. A consulta não acessa a controladora TP-Link Omada. O cache local tem TTL `SIMHUB_QUERY_CACHE_TTL_MS` (padrão 30 segundos). `Cache-Control: no-store` evita armazenamento HTTP pelo consumidor ou proxies.

## Resposta 200

Exemplo ilustrativo: equipamentos offline, com sincronização de 30 segundos antes da consulta.

```json
{
  "ticket": "20260091481",
  "inep": "22040455",
  "status_omada": "Nao_Normalizado",
  "status_geral": "Conectada",
  "equipment_status": "OFFLINE",
  "omada_resumo": {
    "gwOnline": 0,
    "gwTotal": 1,
    "apOnline": 0,
    "apTotal": 1,
    "swOnline": 0,
    "swTotal": 0
  },
  "stale": false,
  "source_updated_at": "2026-11-30T15:00:00.000Z",
  "consulted_at": "2026-11-30T15:00:30.000Z"
}
```

| Campo                          | Regra                                                                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ticket`, `inep`               | Strings do chamado autorizado; `inep` vem de `escola_inep`.                                                                                                                                                                |
| `status_omada`, `status_geral` | Textos originais, ou `null` se ausentes/inválidos. São contexto e não substituem as contagens.                                                                                                                             |
| `equipment_status`             | Estado derivado das contagens e da validade temporal, conforme tabela abaixo.                                                                                                                                              |
| `omada_resumo`                 | Os seis contadores originais, sem campos extras; `null` se ausentes, incompletos ou inválidos. Um resumo válido antigo é preservado como contexto com `stale=true`.                                                        |
| `stale`                        | `true` se a sincronização for ausente, inválida, futura ou anterior ao limite configurado.                                                                                                                                 |
| `source_updated_at`            | `sincronizado_em` válido, com fallback para `updated_at` válido; `null` se nenhum for confiável. O fallback é apenas metadado de edição do chamado e **não** torna o dado recente: sem sincronização válida, `stale=true`. |
| `consulted_at`                 | Horário de produção desta resposta, inclusive quando há cache; não representa nova coleta.                                                                                                                                 |

Todos os campos estão presentes. Datas são normalizadas para ISO 8601 UTC. Somente datas de origem ISO 8601 com timezone explícito (`Z` ou offset, como `-03:00`) e segundos são aceitas; sem timezone, datas inexistentes e valores inválidos não comprovam frescor.

## Estados derivados

Os seis contadores devem ser inteiros seguros, não negativos, e cada `Online` deve ser menor ou igual ao respectivo `Total`. Contadores ausentes, strings numéricas, booleanos, valores fracionários ou inconsistentes produzem `UNKNOWN`, sem inferência pelos textos de status.

| Condição                                                              | `equipment_status` |
| --------------------------------------------------------------------- | ------------------ |
| Dado vencido ou sem horário confiável de sincronização                | `UNKNOWN`          |
| Resumo ausente, incompleto, inválido ou nenhum equipamento cadastrado | `UNKNOWN`          |
| Todos os equipamentos cadastrados online, com total maior que zero    | `ONLINE`           |
| Nenhum equipamento cadastrado online, com total maior que zero        | `OFFLINE`          |
| Parte dos equipamentos cadastrados online e parte offline             | `PARTIAL`          |

Uma categoria com `Total=0` e `Online=0` não pesa como offline. Por exemplo:

| gwOnline/gwTotal | apOnline/apTotal | swOnline/swTotal | Estado com dado recente               |
| ---------------- | ---------------- | ---------------- | ------------------------------------- |
| 1/1              | 1/1              | 0/0              | `ONLINE`                              |
| 0/1              | 0/1              | 0/0              | `OFFLINE`                             |
| 1/1              | 0/1              | 0/0              | `PARTIAL`                             |
| 1/1              | 0/0              | 0/0              | `ONLINE` (somente gateway cadastrado) |
| 0/0              | 0/0              | 0/0              | `UNKNOWN`                             |

**ONLINE significa equipamentos online no snapshot. Um gateway online não confirma acesso à internet.** Não feche ocorrências nem afirme restauração de internet com base apenas neste resultado.

`stale=false` também não significa consulta em tempo real: significa que `sincronizado_em` está dentro de `OMADA_STATUS_MAX_AGE_MS`, padrão 300000 ms (5 minutos), configurável de 1 a 86400000 ms. O limite exato ainda é aceito; timestamps futuros são tratados como inválidos para frescor. A validade é recalculada a cada resposta, inclusive em cache. `updated_at` recente não renova uma sincronização antiga. O limite de cinco minutos é uma política local configurável, não uma frequência de coleta confirmada com o SimHub.

Exemplo sem horário confiável, mesmo que o resumo tenha todos os equipamentos online:

```json
{
  "ticket": "20260091481",
  "inep": "22040455",
  "status_omada": "Normalizado",
  "status_geral": "Conectada",
  "equipment_status": "UNKNOWN",
  "omada_resumo": {
    "gwOnline": 1,
    "gwTotal": 1,
    "apOnline": 1,
    "apTotal": 1,
    "swOnline": 0,
    "swTotal": 0
  },
  "stale": true,
  "source_updated_at": null,
  "consulted_at": "2026-11-30T15:00:30.000Z"
}
```

## Falhas e orientação ao consumidor

| HTTP | Significado                                                                       |
| ---- | --------------------------------------------------------------------------------- |
| 400  | Ticket inválido.                                                                  |
| 401  | API Key ausente ou inválida.                                                      |
| 404  | Ticket não encontrado ou fora do escopo autorizado; sem distinguir os dois casos. |
| 502  | Timeout, falha de comunicação ou resposta/paginação inválida do SimHub.           |
| 503  | Autenticação SimHub indisponível ou limite de consulta atingido.                  |

Erros seguem o envelope `{ "statusCode": 502, "message": "Serviço temporariamente indisponível", "requestId": "..." }`, sem `equipment_status`. Falhas não são armazenadas em cache nem convertidas em `OFFLINE`. Uma resposta de cache ainda válida pode ser usada até o TTL local; após a expiração, não há fallback para dados antigos em caso de falha. A ACCA deve tratar erros e `UNKNOWN` como informação indisponível, sem concluir indisponibilidade da escola. Evite polling abaixo do TTL local; a frequência de consulta deve ser acordada com a equipe.

Exemplo cURL (variáveis preenchidas no ambiente, sem incluir segredos no código):

```bash
curl --fail-with-body \
  -H "x-api-key: ${ACCA_API_KEY}" \
  "${MICROSERVICE_BASE_URL}/api/v1/chamados/20260091481/omada"
```

Exemplo PowerShell:

```powershell
$headers = @{ 'x-api-key' = $env:ACCA_API_KEY }
$result = Invoke-RestMethod -Method Get -Headers $headers -Uri "$env:MICROSERVICE_BASE_URL/api/v1/chamados/20260091481/omada"
$result | ConvertTo-Json -Depth 4
```

Em homologação, `SWAGGER_ENABLED=true` disponibiliza o schema em `/openapi.json` e a UI em `/docs`, ambos protegidos pela mesma API Key. A cobertura automatizada usa SimHub simulado; a validação ponta a ponta com credenciais reais e a adoção do GET pela ACCA permanecem etapas de homologação.
