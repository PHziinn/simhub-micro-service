# Integração SimHub para a ACCA

## Ambientes

| Ambiente              | URL base da API                                                  |
| --------------------- | ---------------------------------------------------------------- |
| Homologação           | **A definir: domínio ainda não provisionado**. Sufixo `/api/v1`. |
| Produção              | **A definir: domínio ainda não provisionado**. Sufixo `/api/v1`. |
| Desenvolvimento local | `http://localhost:3000/api/v1`                                   |

Não há domínio público confirmado para este microserviço. A equipe operadora deve comunicar as duas URLs após publicar DNS, TLS e proxy. URLs da ACCA e do SimHub não são URLs desta API. Nos exemplos, `BASE_URL` representa a URL completa incluindo `/api/v1`.

Swagger: `/docs`, no mesmo host, com `SWAGGER_ENABLED=true`. Contrato completo: [openapi.json](../openapi.json). Coleção importável: [postman_collection.json](../postman_collection.json). Autenticação: [X-API-Key](AUTHENTICATION.md). Exemplos abaixo são fictícios.

## Endpoints

| Método | Caminho relativo à base    | Resposta de sucesso                                        |
| ------ | -------------------------- | ---------------------------------------------------------- |
| GET    | `/chamados`                | 200, lista paginada autorizada                             |
| GET    | `/chamados/{ticket}`       | 200, chamado por ticket exato                              |
| GET    | `/contatos`                | 200, lista paginada de responsáveis                        |
| GET    | `/contatos/{inep}`         | 200, responsáveis por INEP                                 |
| GET    | `/chamados/{ticket}/omada` | 200, snapshot Omada                                        |
| POST   | `/chamados/{ticket}/notas` | 201, recibo idempotente                                    |
| POST   | `/webhooks/acca`           | 200, persistência durável do retorno                       |
| GET    | `/health/live`             | 200, processo ativo                                        |
| GET    | `/health/ready`            | 200, banco e cópias locais utilizáveis; 503 caso contrário |

Não há criação, edição ou encerramento próprio de chamados. O webhook registra uma nota técnica no SimHub; `normalizado` não fecha automaticamente o chamado.

## Consultas e paginação

```bash
curl -H "X-API-Key: $ACCA_API_KEY" "$BASE_URL/chamados?inep=00123456&page=1&limit=20"
curl -H "X-API-Key: $ACCA_API_KEY" "$BASE_URL/chamados/20260091481"
curl -H "X-API-Key: $ACCA_API_KEY" "$BASE_URL/contatos/00123456"
curl -H "X-API-Key: $ACCA_API_KEY" "$BASE_URL/contatos?page=1&limit=20"
```

Resposta ilustrativa da listagem de chamados:

```json
{
  "data": [
    {
      "id": 1183,
      "ticket": "20260091481",
      "escola_inep": "00123456",
      "escola_nome": "Escola Exemplo",
      "status_geral": "Aberto",
      "status_eace": "Em_analise",
      "omada_resumo": null
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20,
  "totalPages": 1
}
```

O chamado específico retorna o objeto de `data` diretamente. Somente os campos permitidos no OpenAPI são expostos; campos ausentes na origem podem ser omitidos. INEP é string de oito dígitos e mantém zeros iniciais.

Resposta por INEP:

```json
{
  "inep": "00123456",
  "escola": "Escola Exemplo",
  "municipio": "Cidade Exemplo",
  "uf": "SP",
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

A ordem dos responsáveis é preservada. Telefone inválido ou ambíguo retorna `whatsapp: null`. A normalização E.164 não confirma conta WhatsApp.

`page`: inteiro de 1 a 1.000.000, padrão 1. `limit`: inteiro de 1 a 100, padrão 20. Listas vazias têm `total=0`, `totalPages=0`; página além do fim retorna `data=[]`, mantendo os totais. Chamados aceitam também `inep`, `ticket`, `analista_id` (inteiro positivo como string) e `status` (valor exato de `status_geral`). Filtros combinados por AND; texto diferencia maiúsculas de minúsculas. Parâmetros desconhecidos retornam 400.

A listagem `GET /chamados` retorna somente registros com `status_eace` exatamente igual a `Em_analise`. O filtro é aplicado antes da paginação; os totais consideram apenas esses registros, os filtros opcionais e a restrição opcional de tickets. Não existe lista administrativa de INEPs e a ACCA pode consultar `/chamados` sem informar INEP. Contatos exigem vínculo com um chamado disponível. Registros inexistentes ou excluídos pela restrição de tickets retornam 404.

A primeira consulta carrega uma cópia local completa do recurso, percorrendo as páginas da origem. Filtros e paginação usam essa cópia; consultas por ticket e snapshot Omada compartilham os chamados, e consultas por INEP compartilham os contatos. A renovação acontece em segundo plano a cada minuto, por padrão, sem depender das consultas dos consumidores. Somente uma varredura completa e validada substitui a cópia anterior; não há garantia de snapshot transacional na origem.

Se a renovação falhar, a API continua respondendo com a última cópia por até cinco minutos contados desde a última sincronização completa. Após essa idade, responde 503 até sincronizar novamente. O estado Omada continua calculando a idade original de `sincronizado_em`, inclusive ao servir a cópia local. Respostas HTTP usam `Cache-Control: no-store`. Inclusões de notas continuam sendo enviadas ao SimHub e podem ser afetadas pela quota da origem; consultas em memória continuam sujeitas ao limite local de 120 requisições/minuto.

## Omada

```bash
curl -H "X-API-Key: $ACCA_API_KEY" "$BASE_URL/chamados/20260091481/omada"
```

```json
{
  "ticket": "20260091481",
  "inep": "00123456",
  "status_omada": "Normalizado",
  "status_geral": "Aberto",
  "equipment_status": "ONLINE",
  "omada_resumo": {
    "gwOnline": 1,
    "gwTotal": 1,
    "apOnline": 1,
    "apTotal": 1,
    "swOnline": 0,
    "swTotal": 0
  },
  "stale": false,
  "source_updated_at": "2026-11-30T15:00:00.000Z",
  "consulted_at": "2026-11-30T15:00:30.000Z"
}
```

Estados: `ONLINE`, `OFFLINE`, `PARTIAL`, `UNKNOWN`. Dados sem sincronização confiável ou mais antigos que cinco minutos, por padrão, retornam `stale=true` e `UNKNOWN`. Equipamentos online não comprovam acesso à internet. A fonte é o snapshot SimHub; não há consulta direta à controladora. Veja [detalhes e compatibilidade ACCA](acca-omada.md). O GET é contrato oferecido por este serviço; a documentação oficial ACCA descreve um POST hospedado pela própria ACCA. A adoção do GET precisa ser homologada.

## Notas e idempotência

```bash
curl -X POST -H "X-API-Key: $ACCA_API_KEY" -H 'Content-Type: application/json' \
  --data '{"nota":"Contato realizado com o responsável.","idempotency_key":"acca-nota-001"}' \
  "$BASE_URL/chamados/20260091481/notas"
```

```json
{
  "operationId": "04ab19d1-5f73-4c7f-b574-b14f06680751",
  "status": "SUCCEEDED",
  "duplicate": false
}
```

`nota`: 1 a 10.000 caracteres, contendo algum caractere não branco. `idempotency_key`: obrigatória no JSON, 1 a 128 caracteres, letras ASCII, números, `_` ou `-`. Reenvie a mesma chave com o mesmo ticket e texto: após sucesso retorna 201 com o mesmo `operationId` e `duplicate=true`. A chave é global na integração, não por ticket; conteúdo diferente ou operação pendente/incerta retorna 409.

A reserva acontece antes do envio ao SimHub e não expira automaticamente. O ticket externo é resolvido para o ID interno pelo servidor. Timeout ou interrupção pode deixar o resultado incerto: o operador precisa conferir a nota na origem. Nunca gere outra chave para contornar uma operação incerta. Sem idempotência do fornecedor, não há garantia de entrega exatamente uma vez.

Webhooks deduplicam por `evento_id` e, adicionalmente, por ticket para reenvios manuais. Veja [WEBHOOKS.md](WEBHOOKS.md).

## Rate limit

Padrão: **120 requisições por minuto**, janela fixa de minuto UTC, compartilhada entre réplicas no PostgreSQL. Configurável pelo operador em `RATE_LIMIT_PER_MINUTE`. Há uma quota para a API de negócio e outra independente para o webhook. As consultas e notas compartilham a quota de negócio. Duplicatas e requisições autenticadas inválidas também consomem quota. Health e assets Swagger não consomem quota. Chaves inválidas retornam 401 e devem ter proteção contra abuso também no proxy de publicação.

As respostas de negócio incluem `X-RateLimit-Limit` e `X-RateLimit-Remaining`. Excesso retorna 429 com `Retry-After` em segundos até a próxima janela. Indisponibilidade do controle retorna 503 com `Retry-After: 5`. Aguarde esse tempo, mantendo a chave de idempotência em operações de escrita.

## Erros

```json
{
  "statusCode": 502,
  "message": "Serviço temporariamente indisponível",
  "requestId": "04ab19d1-5f73-4c7f-b574-b14f06680751"
}
```

| HTTP | Significado                                                                               |
| ---- | ----------------------------------------------------------------------------------------- |
| 400  | Parâmetros, JSON, payload ou cabeçalhos do evento inválidos                               |
| 401  | API Key ausente/incorreta ou assinatura/timestamp inválidos                               |
| 404  | Registro inexistente ou fora do escopo autorizado                                         |
| 409  | Chave/evento reutilizado com conteúdo diferente ou nota pendente/incerta                  |
| 413  | Corpo acima de 64 KiB na API ou 2 MiB no webhook                                          |
| 429  | Rate limit excedido; aguardar Retry-After                                                 |
| 500  | Falha interna sanitizada; informar requestId ao suporte                                   |
| 502  | Falha, timeout ou resposta inválida do SimHub                                             |
| 503  | Autenticação, persistência, capacidade ou quota SimHub indisponível; aguardar Retry-After |

Erros 4xx usam mensagem genérica `Requisição rejeitada`; 5xx usam `Serviço temporariamente indisponível`. Não são expostos payloads, cabeçalhos, cookies, tokens ou exceções internas. Não interprete falha de consulta como escola offline.
