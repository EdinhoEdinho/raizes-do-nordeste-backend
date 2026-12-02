import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { criarAplicacao, ErroApi } from './aplicacao.mjs';

async function lerJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new ErroApi(415, 'TIPO_INVALIDO', 'Use Content-Type application/json.');
  }
  let tamanho = 0;
  const partes = [];
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho <= 8192) partes.push(parte);
  }
  if (tamanho > 8192) throw new ErroApi(413, 'CORPO_GRANDE', 'Reduza a solicitação para até 8192 bytes.');
  try {
    const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
    if (corpo && typeof corpo === 'object' && !Array.isArray(corpo)) return corpo;
  } catch {
    // Uma resposta única para JSON inválido ou um formato que não é objeto.
  }
  throw new ErroApi(400, 'JSON_INVALIDO', 'Envie um objeto JSON válido.');
}

function enviar(res, status, dados) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(dados));
}

export async function iniciarServidor({ porta = 3000, arquivo = ':memory:' } = {}) {
  if (arquivo !== ':memory:') await mkdir(dirname(resolve(arquivo)), { recursive: true });
  const app = criarAplicacao(arquivo);
  const servidor = createServer(async (req, res) => {
    const reqId = randomUUID();
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const { pathname, searchParams } = url;
      const autorizar = (...papeis) => app.autenticar(req.headers.authorization, papeis);
      switch (`${req.method} ${pathname}`) {
        case 'GET /health':
          return enviar(res, 200, { status: 'ok' });
        case 'POST /api/clientes':
          return enviar(res, 201, app.cadastrar(await lerJson(req)));
        case 'POST /api/sessoes':
          return enviar(res, 200, app.entrar(await lerJson(req)));
        case 'GET /api/cardapio':
          return enviar(res, 200, app.cardapio(searchParams.get('unidade')));
        case 'POST /api/pedidos': {
          const resultado = app.fazerPedido(await lerJson(req), req.headers['idempotency-key'], req.headers.authorization, reqId);
          return enviar(res, resultado.status, resultado.dados);
        }
        case 'POST /api/retiradas':
          return enviar(res, 200, app.consultarRetirada(await lerJson(req)));
        case 'GET /api/clientes/me/fidelidade':
          return enviar(res, 200, app.fidelidade(autorizar('CLIENTE')));
        case 'PUT /api/clientes/me/consentimento': {
          const cliente = autorizar('CLIENTE');
          return enviar(res, 200, app.definirConsentimento(await lerJson(req), cliente));
        }
        case 'GET /api/relatorios/vendas':
          return enviar(res, 200, app.relatorio(autorizar('OPERADOR', 'MATRIZ'), searchParams.get('unidade')));
        case 'GET /api/auditoria':
          return enviar(res, 200, app.auditoria(autorizar('OPERADOR', 'MATRIZ'), searchParams.get('unidade')));
      }

      const pedido = /^\/api\/operacao\/pedidos\/([a-f0-9-]{36})\/(retirada|cancelamento)$/.exec(pathname);
      if (req.method === 'POST' && pedido) {
        return enviar(res, 200, app.mudarPedido(pedido[1], pedido[2], autorizar('OPERADOR'), reqId));
      }
      const estoque = /^\/api\/unidades\/([A-Z0-9]+)\/estoque\/([A-Z0-9]+)$/.exec(pathname);
      if (req.method === 'PATCH' && estoque) {
        const operador = autorizar('OPERADOR');
        return enviar(res, 200, app.ajustarEstoque(estoque[1], estoque[2], await lerJson(req), operador, reqId));
      }
      return enviar(res, 404, { codigo: 'ROTA_INEXISTENTE', mensagem: 'Recurso não encontrado.' });
    } catch (erro) {
      if (erro instanceof ErroApi) return enviar(res, erro.status, { codigo: erro.codigo, mensagem: erro.message });
      console.error(`${reqId} ${erro.name} ${erro.code ?? ''}`.trim());
      return enviar(res, 500, { codigo: 'ERRO_INTERNO', mensagem: 'Não foi possível concluir a operação.' });
    }
  });

  try {
    await new Promise((resolve, rejeitar) => {
      servidor.once('error', rejeitar);
      servidor.listen(porta, '127.0.0.1', resolve);
    });
  } catch (erro) {
    app.fechar();
    throw erro;
  }
  return {
    url: `http://127.0.0.1:${servidor.address().port}`,
    fechar: () => new Promise((resolve, rejeitar) => {
      servidor.close((erro) => {
        app.fechar();
        if (erro) rejeitar(erro);
        else resolve();
      });
    }),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const api = await iniciarServidor({
    porta: Number(process.env.PORT ?? 3000),
    arquivo: process.env.RAIZES_DB || 'dados/raizes.sqlite',
  });
  console.log(`API disponível em ${api.url}`);
}
