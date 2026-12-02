# Relatório de entrega — 30/11/2026

Implementação e validação local concluídas. Publicação externa depende de infraestrutura e homologação com os sistemas reais.

## Funcionalidades

- Integração autenticada com SimHub, consultas aos chamados disponíveis para a conta SimHub e projeção de campos permitidos.
- Autenticação ACCA pelo cabeçalho `X-API-Key`.
- Swagger em `/docs`, protegido pela API Key; especificação em `/openapi.json`. Alias anterior `/api/docs` preservado.
- Consultas de chamados, chamado por ticket, responsáveis por INEP e snapshot Omada.
- Inclusão de notas com reserva de idempotência no PostgreSQL e bloqueio de resultados incertos.
- Webhook oficial `chamado.finalizado`, com HMAC, persistência transacional, deduplicação e auditoria.
- Recuperação de pendências e leases vencidos; falhas de leitura têm backoff e escritas incertas exigem reconciliação.
- Rate limit atômico no PostgreSQL entre réplicas: 120/minuto por padrão, quotas independentes de API e webhook, resposta 429 com Retry-After.
- Health de liveness/readiness autenticado, logs JSON com requestId e erros sanitizados.
- Dockerfile com usuário sem privilégios e healthcheck; Compose com NestJS, PostgreSQL e job temporário de migrations.
- Documentação externa, OpenAPI e Postman regeneráveis offline, sem credenciais internas.
- ESLint configurado e dependência transitiva `effect` fixada em 3.22.5 para corrigir vulnerabilidade apontada pelo npm audit.

## Endpoints

Prefixo `/api/v1`, todos autenticados:

| Método | Caminho |
| --- | --- |
| GET | `/chamados` |
| GET | `/chamados/{ticket}` |
| GET | `/contatos` |
| GET | `/contatos/{inep}` |
| GET | `/chamados/{ticket}/omada` |
| POST | `/chamados/{ticket}/notas` |
| POST | `/webhooks/acca` |
| GET | `/health/live` |
| GET | `/health/ready` |

## Contratos confirmados

A documentação pública, OpenAPI e JSON Schema oficiais da ACCA foram obtidos por HTTPS. A cópia local do callback foi comparada ao schema publicado e é semanticamente idêntica.

- Assinatura `X-Acca-Signature: v1=<hex HMAC-SHA256>` sobre timestamp, ponto e bytes originais do corpo.
- Tolerância de 300 segundos e suporte a múltiplas assinaturas durante rotação.
- Cabeçalhos de evento, delivery igual ao evento_id e número de tentativa positivo.
- Autenticação por cabeçalho customizado com chave pura, permitindo `X-API-Key`.
- Confirmação 2xx, evento_id estável em reentregas automáticas e novo evento_id no reenvio manual.
- Campos novos aceitos e status desconhecido tratado como inconclusivo.

Fontes: [documentação ACCA](https://gts-acca.homolog.gorilash.com.br/integracao), [OpenAPI oficial](https://gts-acca.homolog.gorilash.com.br/integracao/openapi.yaml), [schema oficial](https://gts-acca.homolog.gorilash.com.br/integracao/callback.schema.json).

Os contratos de consulta oferecidos por este microserviço estão documentados e testados, mas sua adoção pela ACCA ainda precisa ser homologada. O GET Omada oferecido não equivale ao POST Omada hospedado pela ACCA. Os testes não confirmam autenticação nem semântica do SimHub real.

## Testes e verificações

| Verificação | Resultado |
| --- | --- |
| `npm run build` | Aprovado: geração Prisma e compilação TypeScript |
| `npm run lint` | Aprovado |
| `npm test` | 205 testes aprovados em oito suítes |
| `npm run test:integration` | 18 testes aprovados em quatro suítes, com PostgreSQL 18 real e isolado |
| `npm run db:validate` | Schema Prisma válido |
| `npm run db:deploy` | Três migrations aplicadas; execução posterior sem pendências |
| `npm run docs:generate` | OpenAPI e Postman gerados |
| Validação estrutural OpenAPI | `openapi.json is valid` |
| OpenAPI externo versus HTTP | Igualdade integral confirmada por teste de integração |
| Docker Compose config | Configuração validada usando `.env.example`, sem resolução de env_file |
| `npm audit` | Zero vulnerabilidades reportadas |
| `git diff --check` | Aprovado |

Cobertura inclui pipeline HTTP NestJS, validação de API Key antes do consumo de quota, escopo N1, filtros, paginação, projeção segura, HMAC, idempotência, concorrência de réplicas, recuperação após interrupção, bloqueio de escritas incertas, isolamento das quotas e recebimento durável do webhook. Os testes de integração usam SimHub simulado e banco exclusivo terminado em `_test`.

O daemon Docker está indisponível neste ambiente: build da imagem e execução dos contêineres não foram validados. Uma checagem adicional de inicialização direta do processo compilado por helper local foi rejeitada pela política automática do ambiente, sem justificativa específica além de bloqueio por política. A execução HTTP com aplicação NestJS e PostgreSQL real foi validada nas suítes de integração.

## Implantação e pendências

1. Provisionar URLs públicas de homologação e produção, ainda inexistentes segundo o responsável, com DNS, TLS e proxy HTTPS.
2. Preencher `.env` por canal seguro, incluindo credenciais internas, API Key, segredo HMAC, banco e eventual restrição opcional de tickets. No Docker, a URL do banco usa hostname `postgres`.
3. Em host com daemon Docker ativo, executar `docker compose -f docker-compose.yml up --build -d`. A aplicação aguarda banco saudável e migrations concluídas.
4. Conferir `/api/v1/health/ready` com API Key e configurar callback HTTPS na ACCA.
5. Homologar autenticação e paginação reais do SimHub, consultas ACCA, nota e reentrega assinada. Filtros nativos do fornecedor permanecem sem confirmação; o padrão continua aplicando filtros localmente.
6. Definir monitoramento, operadores de reconciliação, retenção de dados pessoais, backup e restauração.

Procedimentos completos: [DEPLOYMENT.md](DEPLOYMENT.md). Contrato externo: [INTEGRATION.md](INTEGRATION.md). Nenhum domínio público foi inventado e nenhuma credencial interna foi incluída nos artefatos externos.
