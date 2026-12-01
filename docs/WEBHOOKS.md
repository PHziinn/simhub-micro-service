# Webhook de finalização ACCA

Contrato oficial conferido em 30/11/2026: [documentação ACCA](https://gts-acca.homolog.gorilash.com.br/integracao), [OpenAPI oficial](https://gts-acca.homolog.gorilash.com.br/integracao/openapi.yaml) e [JSON Schema v2](https://gts-acca.homolog.gorilash.com.br/integracao/callback.schema.json). A cópia usada na validação está em `src/webhooks/contracts/acca-callback.schema.json`.

## Endereço e autenticação

`POST <BASE_URL>/webhooks/acca`, onde `BASE_URL` inclui `/api/v1`. Domínios de homologação e produção ainda a definir. Configure o endereço HTTPS publicado na origem ACCA.

| Cabeçalho          | Valor                                                 |
| ------------------ | ----------------------------------------------------- |
| `Content-Type`     | `application/json`                                    |
| `X-API-Key`        | Chave exclusiva configurada com o operador            |
| `X-Acca-Event`     | `chamado.finalizado`                                  |
| `X-Acca-Delivery`  | Exatamente o `evento_id` do corpo                     |
| `X-Acca-Attempt`   | Inteiro positivo, começando em 1                      |
| `X-Acca-Timestamp` | Unix em segundos; tolerância absoluta de 300 segundos |
| `X-Acca-Signature` | `v1=<hexadecimal minúsculo do HMAC-SHA256>`           |

A assinatura usa segredo independente, combinado por canal seguro:

```text
mensagem = bytes_UTF8(X-Acca-Timestamp + ".") + bytes_originais_do_corpo
assinatura = "v1=" + HMAC_SHA256(segredo, mensagem).hex()
```

Não decodifique nem serialize novamente o JSON para verificar a assinatura. Espaços, acentos e quebras de linha alteram os bytes assinados. Múltiplos `v1=` separados por vírgula são aceitos para rotação: um deve corresponder ao segredo ativo. O servidor usa comparação em tempo constante. Sincronize o relógio do host.

## Payload e exemplo executável

Salve o exemplo abaixo como `callback.json`. Campos nulos e arrays vazios apresentados são obrigatórios; `desfecho_n1` é opcional. O limite de corpo é 2 MiB.

```json
{
  "evento": "chamado.finalizado",
  "evento_id": "01KB5W3Q8M0N7ZC4XJ2R9T6HPD",
  "ticket": "20260091481",
  "status": "link_sem_internet",
  "desfecho_n1": "D3",
  "motivo": null,
  "horario_sugerido": null,
  "resumo": "Contato informou que continua sem internet.",
  "conclusao": "O contato informou que o reinício não resolveu.",
  "duracao_util_segundos": 60,
  "duracao_total_segundos": 60,
  "data_abertura": "2026-11-30T12:00:00Z",
  "data_conclusao": "2026-11-30T12:01:00Z",
  "chatlog": [],
  "contatos_indicados": [],
  "midias": []
}
```

Exemplo Node.js 22.13+; variáveis privadas `BASE_URL`, `ACCA_API_KEY` e `ACCA_WEBHOOK_SECRET` devem estar no ambiente. Não imprime segredos:

```javascript
const { readFileSync } = require("node:fs");
const { createHmac } = require("node:crypto");
const raw = readFileSync("callback.json");
const event = JSON.parse(raw.toString("utf8"));
const timestamp = String(Math.floor(Date.now() / 1000));
const signature =
  "v1=" +
  createHmac("sha256", process.env.ACCA_WEBHOOK_SECRET)
    .update(timestamp + ".")
    .update(raw)
    .digest("hex");
fetch(process.env.BASE_URL + "/webhooks/acca", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.ACCA_API_KEY,
    "X-Acca-Event": event.evento,
    "X-Acca-Delivery": event.evento_id,
    "X-Acca-Attempt": "1",
    "X-Acca-Timestamp": timestamp,
    "X-Acca-Signature": signature,
  },
  body: raw,
}).then(async (response) =>
  console.log(response.status, await response.json()),
);
```

O Postman entregue também calcula o HMAC antes do envio; configure `webhookSecret` no ambiente privado.

Status oficiais: `sem_contato`, `indisponivel`, `sem_energia`, `link_off`, `link_sem_internet`, `falha_controladora`, `em_reforma`, `ferias`, `normalizado`, `inconclusivo`. Conforme regra de compatibilidade oficial, campos novos são aceitos e ignorados no processamento; status novo é aceito e tratado como inconclusivo. Arrays e datas são validados pelo schema oficial.

## Confirmação e idempotência

Somente após persistir evento, job e auditoria em transação, o servidor responde **200**:

```json
{ "receiptId": "04ab19d1-5f73-4c7f-b574-b14f06680751", "duplicate": false }
```

Isso confirma recebimento durável, não aplicação da nota no SimHub. O worker processa em segundo plano, sem Redis ou fila externa. O mesmo `evento_id` e os mesmos bytes retornam o mesmo recibo com `duplicate=true`; mesmo ID com bytes diferentes retorna 409, inclusive JSON semanticamente igual com formatação diferente.

Reenvio manual ACCA pode gerar outro `evento_id`; o ticket único associa o novo recibo ao job já existente e não cria outra nota nem substitui o payload original. Nesse caso o recibo é novo (`duplicate=false`), mas o processamento do ticket continua único. Não há reinício de atendimento por esse webhook.

A ACCA documenta, por padrão, oito tentativas em 24 horas nos offsets 0, 1 min, 5 min, 30 min, 2 h, 6 h, 12 h e 24 h; essa política é configurável na origem. Respeita `Retry-After` em 429 e 503. O receptor não retorna 410 para descartar eventos. Erros e quotas: [INTEGRATION.md](INTEGRATION.md).

## Processamento e recuperação

O worker inicia com o processo e consulta pendências a cada cinco segundos, até 25 jobs por ciclo. Leases de 120 segundos e transições condicionais no PostgreSQL coordenam réplicas.

| Estado       | Tratamento                                                                   |
| ------------ | ---------------------------------------------------------------------------- |
| `PENDING`    | Retomado automaticamente ao iniciar                                          |
| `PROCESSING` | Consulta do ticket; lease vencido permite retomada                           |
| `RETRY`      | Falha de leitura; backoff a partir de 10 s, limitado a 1 h e oito tentativas |
| `WRITING`    | Intenção de envio gravada antes do POST; interrupção vira UNCERTAIN          |
| `SUCCEEDED`  | Nota aplicada e confirmação local persistida                                 |
| `NOT_FOUND`  | Ticket não localizado/autorizado; intervenção necessária                     |
| `FAILED`     | Tentativas esgotadas ou nota maior que 10.000 caracteres                     |
| `UNCERTAIN`  | Resultado do POST desconhecido; sem repetição automática                     |

O conteúdo técnico é transcrito como nota: resumo, conclusão, status, datas, durações e identificação do evento. Não há inferência técnica nem alteração automática de status, analista ou prioridade. Conversas, contatos e mídias permanecem no recibo; não são baixados nem copiados automaticamente para a nota.

Para `NOT_FOUND`/`FAILED`, o operador corrige a causa e registra auditoria junto da transição para `PENDING`, zerando tentativas, lease e reagendando a execução. Para `UNCERTAIN`, primeiro confira no SimHub o marcador `Evento:`: se a nota existe, reconcilie para `SUCCEEDED`; só volte a `PENDING` quando houver confirmação de que não foi aplicada. Faça correção e auditoria em uma transação, com worker parado durante a intervenção. Não existe endpoint público de desbloqueio.

Sem suporte de idempotência do SimHub, uma interrupção entre o POST e o commit local exige reconciliação humana. Não exclua reservas para forçar reenvio.

O inbox contém dados pessoais, conversas e URLs de mídias potencialmente assinadas. Restrinja banco e backups, use criptografia na infraestrutura e defina retenção com a organização. Não elimine deduplicação durante a janela de reentrega. Logs não contêm esses payloads.
