import assert from 'node:assert/strict';
import { iniciarServidor } from '../src/server.mjs';

const api = await iniciarServidor({ porta: 0 });

async function chamar(rota, metodo = 'GET', corpo, headers = {}) {
  const resposta = await fetch(api.url + rota, {
    method: metodo, headers: { 'Content-Type': 'application/json', ...headers },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { http: resposta.status, corpo: await resposta.json() };
}

try {
  const cardapio = await chamar('/api/cardapio?unidade=REC');
  const entrada = { unidade: 'REC', canal: 'WEB', itens: [{ produto: 'CUS', quantidade: 1 }], simulacao: 'TIMEOUT' };
  const cabecalho = { 'Idempotency-Key': 'demonstracao-001' };
  const pendente = await chamar('/api/pedidos', 'POST', entrada, cabecalho);
  const confirmado = await chamar('/api/pedidos', 'POST', entrada, cabecalho);
  assert.equal(pendente.http, 202);
  assert.equal(confirmado.http, 200);
  assert.equal(confirmado.corpo.id, pendente.corpo.id);
  const consulta = await chamar('/api/retiradas', 'POST', { codigo: confirmado.corpo.codigoRetirada });
  const login = await chamar('/api/sessoes', 'POST', { login: 'loja.rec', senha: 'somente-demo' });
  const operacao = '/api/operacao/pedidos/' + confirmado.corpo.id + '/retirada';
  const semSessao = await chamar(operacao, 'POST');
  const retirada = await chamar(operacao, 'POST', undefined, { Authorization: 'Bearer ' + login.corpo.token });
  assert.deepEqual([consulta.http, login.http, semSessao.http, retirada.http], [200, 200, 401, 200]);
  const depois = await chamar('/api/cardapio?unidade=REC');
  const saldo = (lista) => lista.corpo.itens.find(({ produto }) => produto === 'CUS').saldo;
  assert.deepEqual([saldo(cardapio), saldo(depois)], [3, 2]);
  console.log(JSON.stringify({
    execucaoUtc: new Date().toISOString(), node: process.version,
    cardapio: { http: cardapio.http, unidade: cardapio.corpo.unidade, saldoInicial: saldo(cardapio) },
    pedidoPendente: { http: pendente.http, ...pendente.corpo },
    pedidoConfirmado: { http: confirmado.http, id: confirmado.corpo.id, status: confirmado.corpo.status,
      totalCentavos: confirmado.corpo.totalCentavos, codigoEntregue: Boolean(confirmado.corpo.codigoRetirada) },
    consulta, semSessao, retirada, saldoFinal: saldo(depois),
  }, null, 2));
} finally {
  await api.fechar();
}
