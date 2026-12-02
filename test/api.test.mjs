import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { iniciarServidor } from '../src/server.mjs';

const base = { unidade: 'REC', canal: 'WEB', itens: [{ produto: 'CUS', quantidade: 1 }], simulacao: 'APROVAR' };

function cliente(url) {
  async function chamar(rota, { metodo = 'GET', corpo, token, chave, tipo = 'application/json' } = {}) {
    const headers = {};
    if (corpo !== undefined) headers['Content-Type'] = tipo;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (chave) headers['Idempotency-Key'] = chave;
    const resposta = await fetch(url + rota, { method: metodo, headers,
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });
    return { http: resposta.status, corpo: await resposta.json(), reqId: resposta.headers.get('x-request-id') };
  }

  async function login(login, senha = 'somente-demo') {
    const resposta = await chamar('/api/sessoes', { metodo: 'POST', corpo: { login, senha } });
    assert.equal(resposta.http, 200);
    return resposta.corpo.token;
  }

  async function saldo(unidade = 'REC', produto = 'CUS') {
    const { http, corpo } = await chamar(`/api/cardapio?unidade=${unidade}`);
    assert.equal(http, 200);
    return corpo.itens.find((item) => item.produto === produto).saldo;
  }
  return {
    chamar, login, saldo,
    pedir: (dados = {}, chave = 'chave-pedido-001', token) => chamar('/api/pedidos',
      { metodo: 'POST', corpo: { ...base, ...dados }, chave, token }),
    acompanhar: (codigo) => chamar('/api/retiradas', { metodo: 'POST', corpo: { codigo } }),
    operar: (id, acao, token) => chamar(`/api/operacao/pedidos/${id}/${acao}`, { metodo: 'POST', token }),
  };
}

async function preparar(t) {
  const servidor = await iniciarServidor({ porta: 0 });
  t.after(servidor.fechar);
  return cliente(servidor.url);
}

test('CT01 saúde e cardápio variam por unidade', async (t) => {
  const api = await preparar(t);
  assert.deepEqual((await api.chamar('/health')).corpo, { status: 'ok' });
  assert.equal(await api.saldo('REC'), 3);
  assert.equal(await api.saldo('OLI'), 0);
  const cardapio = await api.chamar('/api/cardapio?unidade=OLI');
  assert.equal(cardapio.corpo.itens.find((item) => item.produto === 'TAP').precoCentavos, 1200);
  assert.equal((await api.chamar('/api/cardapio?unidade=OUTRA')).http, 404);
  t.diagnostic('Cuscuz REC 3 e OLI 0; tapioca OLI R$ 12,00; unidade inexistente HTTP 404.');
});

test('CT02 WEB compra dois tipos de item e recebe código', async (t) => {
  const api = await preparar(t);
  const r = await api.pedir({ itens: [{ produto: 'CUS', quantidade: 1 }, { produto: 'TAP', quantidade: 2 }] });
  assert.equal(r.http, 201);
  assert.equal(r.corpo.totalCentavos, 3450);
  assert.equal(r.corpo.status, 'CONFIRMADO');
  assert.match(r.corpo.codigoRetirada, /^[A-F0-9]{24}$/);
  assert.equal(await api.saldo(), 2);
  assert.equal(await api.saldo('REC', 'TAP'), 0);
  t.diagnostic('HTTP 201; total R$ 34,50; cuscuz REC 3→2; tapioca REC 2→0.');
});

test('CT03 APP usa o preço local e acompanha PICKUP', async (t) => {
  const api = await preparar(t);
  const pedido = await api.pedir({ unidade: 'OLI', canal: 'APP', itens: [{ produto: 'TAP', quantidade: 2 }] });
  assert.equal(pedido.http, 201);
  assert.equal(pedido.corpo.totalCentavos, 2400);
  const retirada = await api.acompanhar(pedido.corpo.codigoRetirada.toLowerCase());
  assert.equal(retirada.http, 200);
  assert.deepEqual(retirada.corpo, { unidade: 'OLI', status: 'CONFIRMADO' });
  t.diagnostic('APP OLI HTTP 201 e R$ 24,00; PICKUP HTTP 200 confirma unidade e estado.');
});

test('CT04 TOTEM e BALCAO registram apenas com sessão da loja', async (t) => {
  const api = await preparar(t);
  const token = await api.login('loja.rec');
  const totem = await api.pedir({ canal: 'TOTEM' }, 'chave-totem-001', token);
  const balcao = await api.pedir({ canal: 'BALCAO' }, 'chave-balcao-01', token);
  assert.equal(totem.http, 201);
  assert.equal(balcao.http, 201);
  assert.equal(totem.corpo.canal, 'TOTEM');
  assert.equal(balcao.corpo.canal, 'BALCAO');
  assert.equal((await api.pedir({ canal: 'TOTEM' }, 'chave-totem-002')).http, 401);
  assert.equal((await api.pedir({ canal: 'BALCAO', unidade: 'OLI' }, 'chave-balcao-02', token)).http, 403);
  t.diagnostic('TOTEM/BALCÃO HTTP 201 com loja correta; 401 sem sessão e 403 em loja diferente.');
});

test('CT05 retirada preserva isolamento e é idempotente', async (t) => {
  const api = await preparar(t);
  const { corpo: pedido } = await api.pedir();
  const rec = await api.login('loja.rec');
  const oli = await api.login('loja.oli');
  assert.equal((await api.operar(pedido.id, 'retirada')).http, 401);
  assert.equal((await api.operar(pedido.id, 'retirada', oli)).http, 403);
  assert.equal((await api.operar(pedido.id, 'retirada', rec)).http, 200);
  assert.equal((await api.operar(pedido.id, 'retirada', rec)).http, 200);
  assert.equal((await api.acompanhar(pedido.codigoRetirada)).corpo.status, 'RETIRADO');
  const { corpo: fatos } = await api.chamar('/api/auditoria', { token: rec });
  assert.equal(fatos.filter(({ evento }) => evento === 'RETIRADO').length, 1);
  t.diagnostic('HTTP 401/403/200/200; pedido RETIRADO e uma transição auditada.');
});

test('CT06 um item sem saldo impede a reserva de toda a cesta', async (t) => {
  const api = await preparar(t);
  const r = await api.pedir({ itens: [{ produto: 'BOL', quantidade: 1 }, { produto: 'CUS', quantidade: 4 }] });
  assert.equal(r.http, 409);
  assert.equal(r.corpo.codigo, 'SEM_ESTOQUE');
  assert.match(r.corpo.mensagem, /CUS indisponível/);
  assert.equal(await api.saldo('REC', 'BOL'), 1);
  t.diagnostic('HTTP 409 SEM_ESTOQUE; o bolo disponível permanece com saldo 1.');
});

test('CT07 dois canais concorrem pela última unidade sem saldo negativo', async (t) => {
  const api = await preparar(t);
  const r = await Promise.all(['APP', 'WEB'].map((canal) => api.pedir({
    canal, itens: [{ produto: 'BOL', quantidade: 1 }],
  }, `chave-unica-${canal}`)));
  assert.deepEqual(r.map(({ http }) => http).sort(), [201, 409]);
  assert.equal(await api.saldo('REC', 'BOL'), 0);
  assert.equal(await api.saldo('OLI', 'BOL'), 2);
  t.diagnostic('HTTP 201 e 409; bolo REC 0, OLI 2.');
});

test('CT08 recusa repetida libera estoque uma vez', async (t) => {
  const api = await preparar(t);
  const matriz = await api.login('matriz');
  const a = await api.pedir({ simulacao: 'RECUSAR' });
  const b = await api.pedir({ simulacao: 'RECUSAR' });
  assert.deepEqual([a.http, b.http], [422, 422]);
  assert.deepEqual(a.corpo, b.corpo);
  assert.equal(await api.saldo(), 3);
  const { corpo } = await api.chamar('/api/auditoria', { token: matriz });
  assert.equal(corpo.length, 1);
  assert.equal(corpo[0].detalhe, 'RECUSADO');
  assert.equal(corpo[0].requisicaoId, a.reqId);
  t.diagnostic('HTTP 422/422; mesmo ID; saldo 3; um evento de recusa.');
});

test('CT09 pendência, saldo e idempotência persistem após reinicialização', async (t) => {
  const raiz = await realpath(tmpdir());
  const pasta = await mkdtemp(join(raiz, 'raizes-teste-'));
  assert.equal(dirname(await realpath(pasta)), raiz);
  let segundo;
  t.after(async () => {
    await segundo?.fechar();
    await rm(pasta, { recursive: true, force: true, maxRetries: 3 });
  });
  const arquivo = join(pasta, 'raizes.sqlite');
  const primeiro = await iniciarServidor({ porta: 0, arquivo });
  let pendente;
  try {
    pendente = await cliente(primeiro.url).pedir({ simulacao: 'TIMEOUT' });
    assert.equal(pendente.http, 202);
    assert.equal(pendente.corpo.codigoRetirada, undefined);
  } finally {
    await primeiro.fechar();
  }
  segundo = await iniciarServidor({ porta: 0, arquivo });
  const api = cliente(segundo.url);
  assert.equal(await api.saldo(), 2);
  const confirmado = await api.pedir({ simulacao: 'TIMEOUT' });
  assert.equal(confirmado.http, 200);
  assert.equal(confirmado.corpo.id, pendente.corpo.id);
  assert.equal(confirmado.corpo.status, 'CONFIRMADO');
  assert.deepEqual((await api.pedir({ simulacao: 'TIMEOUT' })).corpo, confirmado.corpo);
  assert.equal(await api.saldo(), 2);
  t.diagnostic('Reinício sobre arquivo SQLite; HTTP 202→200; mesmo pedido e saldo 2.');
});

test('CT10 chave com conteúdo diferente é rejeitada', async (t) => {
  const api = await preparar(t);
  assert.equal((await api.pedir()).http, 201);
  const r = await api.pedir({ itens: [{ produto: 'TAP', quantidade: 1 }] });
  assert.equal(r.http, 409);
  assert.equal(r.corpo.codigo, 'CHAVE_CONFLITANTE');
  assert.equal(await api.saldo('REC', 'TAP'), 2);
  t.diagnostic('HTTP 409 CHAVE_CONFLITANTE; estoque da tapioca preservado.');
});

test('CT11 cancelamento pendente devolve saldo e impede retirada', async (t) => {
  const api = await preparar(t);
  const { corpo: pedido } = await api.pedir({ simulacao: 'TIMEOUT' });
  const token = await api.login('loja.rec');
  assert.equal((await api.operar(pedido.id, 'retirada', token)).http, 409);
  assert.equal((await api.operar(pedido.id, 'cancelamento', token)).corpo.status, 'CANCELADO');
  assert.equal((await api.operar(pedido.id, 'cancelamento', token)).corpo.status, 'CANCELADO');
  assert.equal(await api.saldo(), 3);
  assert.equal((await api.pedir({ simulacao: 'TIMEOUT' })).corpo.status, 'CANCELADO');
  t.diagnostic('Retirada HTTP 409 antes de pagar; cancelamento idempotente e saldo devolvido.');
});

test('CT12 fidelidade credita uma vez e consentimento é opcional e revogável', async (t) => {
  const api = await preparar(t);
  const conta = { login: 'cliente.teste', senha: 'senha-de-teste' };
  const criar = await api.chamar('/api/clientes', { metodo: 'POST', corpo: conta });
  assert.equal(criar.http, 201);
  assert.equal(criar.corpo.ofertas, false);
  assert.equal((await api.chamar('/api/clientes', { metodo: 'POST', corpo: conta })).http, 409);
  const token = await api.login(conta.login, conta.senha);
  const fidelidade = () => api.chamar('/api/clientes/me/fidelidade', { token });
  const ofertas = (ofertas) => api.chamar('/api/clientes/me/consentimento', { metodo: 'PUT', corpo: { ofertas }, token });
  assert.equal((await api.pedir({}, 'chave-cliente-1', token)).http, 201);
  assert.equal((await api.pedir({}, 'chave-cliente-1', token)).http, 200);
  assert.deepEqual((await fidelidade()).corpo, { saldo: 12, ofertas: false, versaoAviso: 'ofertas-2026-01' });
  assert.equal((await ofertas(true)).corpo.ofertas, true);
  assert.equal((await fidelidade()).corpo.ofertas, true);
  assert.equal((await ofertas(false)).corpo.ofertas, false);
  assert.equal((await fidelidade()).corpo.ofertas, false);
  assert.equal((await api.chamar('/api/relatorios/vendas', { token })).http, 403);
  t.diagnostic('Cliente com 12 pontos após replay; ofertas desativadas→ativadas→revogadas; relatórios 403.');
});

test('CT13 matriz consolida vendas e operador vê sua própria unidade', async (t) => {
  const api = await preparar(t);
  await api.pedir();
  await api.pedir({ unidade: 'OLI', itens: [{ produto: 'TAP', quantidade: 1 }] }, 'chave-olinda-1');
  await api.pedir({ simulacao: 'RECUSAR' }, 'chave-recusada-1');
  const admin = await api.login('matriz');
  const rec = await api.login('loja.rec');
  const vendas = await api.chamar('/api/relatorios/vendas', { token: admin });
  assert.deepEqual(vendas.corpo, [
    { unidade: 'OLI', regiao: 'PE', pedidos: 1, receitaCentavos: 1200 },
    { unidade: 'REC', regiao: 'PE', pedidos: 1, receitaCentavos: 1250 },
  ]);
  assert.deepEqual((await api.chamar('/api/relatorios/vendas', { token: rec })).corpo, [vendas.corpo[1]]);
  assert.equal((await api.chamar('/api/relatorios/vendas?unidade=OLI', { token: rec })).http, 403);
  t.diagnostic('Matriz HTTP 200 com REC 1250 e OLI 1200 centavos; operador bloqueado fora de REC.');
});

test('CT14 ajuste de estoque registra quem e quando sem expor segredos', async (t) => {
  const api = await preparar(t);
  const token = await api.login('loja.rec');
  const ajustar = (unidade, saldo) => api.chamar(`/api/unidades/${unidade}/estoque/CUS`,
    { metodo: 'PATCH', corpo: { saldo }, token });
  assert.equal((await ajustar('OLI', 5)).http, 403);
  assert.equal((await ajustar('REC', -1)).http, 400);
  const ajuste = await ajustar('REC', 4);
  assert.equal(ajuste.http, 200);
  assert.equal(await api.saldo(), 4);
  const [evento] = (await api.chamar('/api/auditoria', { token })).corpo;
  assert.equal(evento.evento, 'AJUSTE_ESTOQUE');
  assert.equal(evento.requisicaoId, ajuste.reqId);
  assert.match(evento.atorId, /^[a-f0-9-]{36}$/);
  assert.ok(Date.parse(evento.criadoEm));
  assert.ok(!JSON.stringify(evento).includes(token));
  t.diagnostic('Ajuste 3→4 em Recife; 403 para outra loja; auditoria correlacionada.');
});

test('CT15 entradas inválidas, sessão inválida e código inexistente', async (t) => {
  const api = await preparar(t);
  const r = await Promise.all([
    api.chamar('/api/pedidos', { metodo: 'POST', corpo: '{' }),
    api.chamar('/api/pedidos', { metodo: 'POST', corpo: {}, tipo: 'text/plain' }),
    api.pedir({ itens: [{ produto: 'CUS', quantidade: 0 }] }),
    api.chamar('/api/pedidos', { metodo: 'POST', corpo: ' '.repeat(8193) }),
    api.chamar('/api/sessoes', { metodo: 'POST', corpo: { login: 'loja.rec', senha: 'senha-errada' } }),
    api.acompanhar('A'.repeat(24)),
  ]);
  assert.deepEqual(r.map(({ http }) => http), [400, 415, 400, 413, 401, 404]);
  assert.deepEqual(r.map(({ corpo }) => corpo.codigo),
    ['JSON_INVALIDO', 'TIPO_INVALIDO', 'ITEM_INVALIDO', 'CORPO_GRANDE', 'LOGIN_INVALIDO', 'RETIRADA_INEXISTENTE']);
  t.diagnostic('HTTP 400/415/400/413/401/404 com códigos de erro específicos.');
});
