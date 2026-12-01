# Autenticação ACCA

Todas as rotas de negócio e health exigem a chave exclusiva da integração:

```http
X-API-Key: <chave entregue por canal seguro>
```

Não use `Bearer`, query string ou corpo para enviar esta chave. Cabeçalhos HTTP não distinguem maiúsculas e minúsculas. Ausência ou valor incorreto retorna `401`, antes de qualquer consulta ao fornecedor. A comparação usa hashes de tamanho fixo e comparação em tempo constante.

O operador gera uma chave aleatória com pelo menos 32 caracteres e configura `ACCA_API_KEY` no servidor. Exemplo de geração local:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Configure na origem ACCA o nome de cabeçalho `X-API-Key` e a chave pura. A documentação oficial permite cabeçalho customizado; seu padrão `Authorization: Bearer` precisa ser alterado para esta integração.

O webhook também exige assinatura com segredo independente; veja [WEBHOOKS.md](WEBHOOKS.md). Nunca reutilize a API Key como segredo HMAC. Rotacione as chaves por canal seguro e reinicie o serviço após atualizar o ambiente; o serviço aceita uma API Key ativa por vez. Não exporte ambientes do Postman com segredos.

Use HTTPS na publicação. O serviço não fornece credenciais, tokens ou cookies internos do SimHub. O consumidor recebe somente campos permitidos e os erros sanitizados, com `X-Request-Id` para suporte.

Quando habilitados, `/docs`, `/openapi.json`, `/docs-yaml` e seus assets também exigem `X-API-Key`. Para navegar na UI, use um proxy ou cliente local que injete esse cabeçalho em todas as requisições ao host. Depois preencha **Authorize** para as chamadas da UI. A autorização não é persistida no navegador. A coleção Postman e o arquivo `openapi.json` podem ser utilizados diretamente.
