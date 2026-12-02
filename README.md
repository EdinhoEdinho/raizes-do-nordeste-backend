# Raízes do Nordeste · API Back-end

Demonstração acadêmica com Node.js e SQLite. A API atende cardápio e estoque por loja, pedidos em quatro canais, pagamento simulado, retirada, pontos, preferências e relatórios.

Código demonstrativo preparado com assistência do OpenAI Codex. Os dados, as credenciais de teste e todos os pagamentos são fictícios.

## Executar

Requer Node.js 24 ou posterior. A API usa módulos nativos e cria a base SQLite na primeira execução.

~~~sh
npm start
~~~

O endereço local é http://127.0.0.1:3000. Consulte GET /health para verificar a inicialização. O banco padrão é dados/raizes.sqlite. As variáveis PORT e RAIZES_DB permitem escolher a porta e a base da sessão.

~~~sh
npm test
node --test --experimental-test-coverage "--test-coverage-include=src/*.mjs"
node exemplos/demonstrar.mjs
~~~

A suíte automatizada cria sua própria base de teste. A coleção em [exemplos](exemplos/raizes.postman_collection.json) pode ser importada no Postman. Execute a coleção em ordem sobre uma base nova para repetir os saldos do exemplo. A conta loja.rec representa Recife, loja.oli representa Olinda e matriz representa a franqueadora. A senha fictícia de demonstração é somente-demo.

## Endpoints

| Método e rota | Acesso e função |
| --- | --- |
| GET /health | Verifica o processo local. |
| GET /api/cardapio?unidade=REC | Consulta pública de preço e saldo local. |
| POST /api/clientes | Cria conta de fidelidade com login pseudônimo e senha. |
| POST /api/sessoes | Emite sessão Bearer com prazo de uma hora. |
| POST /api/pedidos | Valida e reserva de um a dez itens. APP e WEB admitem compra anônima. TOTEM e BALCAO exigem sessão da própria loja. |
| POST /api/retiradas | Consulta pela posse do código de retirada. |
| POST /api/operacao/pedidos/{id}/retirada | Operador da loja conclui pedido confirmado. |
| POST /api/operacao/pedidos/{id}/cancelamento | Operador da loja libera a reserva de pedido pendente. |
| PATCH /api/unidades/{unidade}/estoque/{produto} | Operador ajusta saldo disponível da própria loja. |
| GET /api/clientes/me/fidelidade | Cliente consulta saldo de pontos e escolha de ofertas. |
| PUT /api/clientes/me/consentimento | Cliente altera preferência de ofertas. |
| GET /api/relatorios/vendas | Matriz consolida a rede. Operador vê apenas sua unidade. |
| GET /api/auditoria | Eventos operacionais para matriz e operador no escopo permitido. |

O Postman demonstra o cabeçalho Idempotency-Key e o modo TIMEOUT. O primeiro envio produz HTTP 202. O reenvio dos mesmos dados com a mesma chave recupera o pedido. O uso da chave com dados diferentes retorna HTTP 409. Os modos APROVAR e RECUSAR são exercitados na suíte automatizada.

## Organização

- src/server.mjs recebe HTTP, roteia, valida a estrutura de entrada e devolve JSON.
- src/aplicacao.mjs valida negócio, controla sessões e coordena estoque, pagamentos e estados.
- src/banco.mjs e src/schema.sql definem persistência, chaves, transações e dados iniciais.
- src/pagamento.mjs implementa o simulador determinístico.
- test/api.test.mjs contém os casos reproduzíveis.

O servidor de demonstração escuta apenas em loopback. O simulador executa em processo e suas transações duráveis ficam no SQLite. Uma migração para integração real exigiria confirmação autenticada do provedor, reconciliação assíncrona, gestão de segredos e validação da operação.
