import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { abrirBanco, hashSenha, senhaConfere } from './banco.mjs';
import { simularPagamento } from './pagamento.mjs';

const canais = ['APP', 'WEB', 'TOTEM', 'BALCAO'];
const modos = ['APROVAR', 'RECUSAR', 'TIMEOUT'];
const versaoAviso = 'ofertas-2026-01';
const horaMs = 60 * 60 * 1000;
const hashInvalido = hashSenha('referencia-local-de-tempo');
const sha256 = (valor) => createHash('sha256').update(valor).digest('hex');

export class ErroApi extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

function exigir(condicao, status, codigo, mensagem) {
  if (!condicao) throw new ErroApi(status, codigo, mensagem);
}

function credenciais({ login, senha }) {
  const valido = typeof login === 'string' && /^[a-z0-9][a-z0-9._-]{2,39}$/i.test(login)
    && typeof senha === 'string' && senha.length >= 8 && senha.length <= 72;
  exigir(valido, 400, 'CREDENCIAIS_INVALIDAS', 'Use login de 3 a 40 caracteres e senha de 8 a 72 caracteres.');
  return { login: login.toLowerCase(), senha };
}

function validarItens(itens) {
  exigir(Array.isArray(itens) && itens.length >= 1 && itens.length <= 10,
    400, 'ITENS_INVALIDOS', 'Informe entre 1 e 10 itens no pedido.');
  const normalizados = itens.map((item) => {
    exigir(item && typeof item.produto === 'string' && /^[A-Z0-9]{2,12}$/.test(item.produto)
      && Number.isInteger(item.quantidade) && item.quantidade >= 1 && item.quantidade <= 5,
    400, 'ITEM_INVALIDO', 'Cada item precisa de um produto e quantidade inteira entre 1 e 5.');
    return { produto: item.produto, quantidade: item.quantidade };
  }).sort((a, b) => a.produto.localeCompare(b.produto));
  exigir(new Set(normalizados.map(({ produto }) => produto)).size === normalizados.length,
    400, 'ITEM_REPETIDO', 'Envie cada produto uma única vez.');
  return normalizados;
}

export function criarAplicacao(arquivo) {
  const { db, transacao } = abrirBanco(arquivo);
  const lerUnidade = db.prepare('SELECT * FROM unidades WHERE id = ?');
  const lerOferta = db.prepare('SELECT * FROM ofertas WHERE unidade_id = ? AND produto_id = ?');
  const lerPedido = db.prepare('SELECT * FROM pedidos WHERE id = ?');
  const lerItens = db.prepare('SELECT * FROM itens_pedido WHERE pedido_id = ? ORDER BY produto_id');
  const mudarSaldo = db.prepare('UPDATE ofertas SET saldo = saldo + ? WHERE unidade_id = ? AND produto_id = ?');
  const evento = db.prepare(`
    INSERT INTO auditoria (unidade_id, pedido_id, ator_id, requisicao_id, evento, detalhe)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  function unidade(id) {
    const encontrada = typeof id === 'string' && lerUnidade.get(id);
    exigir(encontrada, 404, 'UNIDADE_INEXISTENTE', 'Selecione uma unidade cadastrada.');
    return encontrada;
  }

  function autenticar(header, papeis) {
    const chave = typeof header === 'string' && /^Bearer ([a-f0-9]{64})$/.exec(header)?.[1];
    const usuario = chave && db.prepare(`
      SELECT u.id, u.papel, u.unidade_id FROM sessoes s
      JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.token_hash = ? AND s.expira_em > ?
    `).get(sha256(chave), Date.now());
    exigir(usuario, 401, 'SESSAO_INVALIDA', 'Entre com uma sessão válida para continuar.');
    exigir(papeis.includes(usuario.papel), 403, 'PAPEL_NAO_AUTORIZADO', 'Seu perfil não permite esta operação.');
    return usuario;
  }

  function cadastrar(entrada) {
    const { login, senha } = credenciais(entrada);
    const id = randomUUID();
    const insercao = db.prepare(`
      INSERT INTO usuarios (id, login, senha_hash, papel) VALUES (?, ?, ?, 'CLIENTE')
      ON CONFLICT (login) DO NOTHING
    `).run(id, login, hashSenha(senha));
    exigir(insercao.changes === 1, 409, 'LOGIN_INDISPONIVEL', 'Este login já está em uso.');
    return { id, login, ofertas: false };
  }

  function entrar(entrada) {
    const { login, senha } = credenciais(entrada);
    const usuario = db.prepare('SELECT * FROM usuarios WHERE login = ?').get(login);
    const correta = senhaConfere(senha, usuario?.senha_hash ?? hashInvalido);
    exigir(correta && usuario, 401, 'LOGIN_INVALIDO', 'Login ou senha inválidos.');
    const token = randomBytes(32).toString('hex');
    const expiraEm = Date.now() + horaMs;
    transacao(() => {
      db.prepare('DELETE FROM sessoes WHERE expira_em <= ?').run(Date.now());
      db.prepare('INSERT INTO sessoes VALUES (?, ?, ?)').run(sha256(token), usuario.id, expiraEm);
    });
    return { token, expiraEm: new Date(expiraEm).toISOString(), papel: usuario.papel, unidade: usuario.unidade_id };
  }

  function cardapio(id) {
    const loja = unidade(id);
    const itens = db.prepare(`
      SELECT p.id AS produto, p.nome, o.preco_centavos AS precoCentavos, o.saldo
      FROM ofertas o JOIN produtos p ON p.id = o.produto_id
      WHERE o.unidade_id = ? ORDER BY p.id
    `).all(id);
    return { unidade: loja.id, nome: loja.nome, itens };
  }

  function liberarSaldo(pedido) {
    for (const item of lerItens.all(pedido.id)) {
      mudarSaldo.run(item.quantidade, pedido.unidade_id, item.produto_id);
    }
  }

  function registrarPagamento(pedido, ator, reqId) {
    const { proxima } = db.prepare('SELECT COUNT(*) + 1 AS proxima FROM pagamentos WHERE pedido_id = ?').get(pedido.id);
    const pagamento = simularPagamento({ pedidoId: pedido.id, modo: pedido.simulacao, tentativa: proxima });
    db.prepare('INSERT INTO pagamentos VALUES (?, ?, ?, ?)').run(pedido.id, proxima, pagamento.referencia, pagamento.status);
    const codigo = pagamento.status === 'CONFIRMADO' ? randomBytes(12).toString('hex').toUpperCase() : null;
    db.prepare('UPDATE pedidos SET status = ?, codigo_retirada = ? WHERE id = ?').run(pagamento.status, codigo, pedido.id);
    if (pagamento.status === 'RECUSADO') liberarSaldo(pedido);
    if (pagamento.status === 'CONFIRMADO' && pedido.cliente_id) {
      db.prepare('INSERT INTO pontos VALUES (?, ?, ?)').run(pedido.id, pedido.cliente_id, Math.floor(pedido.total_centavos / 100));
    }
    evento.run(pedido.unidade_id, pedido.id, ator?.id ?? null, reqId, 'PAGAMENTO_SIMULADO', pagamento.status);
    return lerPedido.get(pedido.id);
  }

  function respostaPedido(pedido, novo) {
    const dados = { id: pedido.id, unidade: pedido.unidade_id, canal: pedido.canal, status: pedido.status,
      totalCentavos: pedido.total_centavos };
    if (pedido.codigo_retirada) dados.codigoRetirada = pedido.codigo_retirada;
    if (pedido.status === 'PENDENTE_PAGAMENTO') {
      return { status: 202, dados: { ...dados, mensagem: 'Pagamento pendente. Reenvie com a mesma chave.' } };
    }
    if (pedido.status === 'RECUSADO') {
      return { status: 422, dados: { ...dados, mensagem: 'Pagamento simulado recusado. Estoque liberado.' } };
    }
    return { status: novo ? 201 : 200, dados };
  }

  function fazerPedido(entrada, chave, autorizacao, reqId) {
    const { unidade: idUnidade, canal, simulacao } = entrada;
    exigir(typeof chave === 'string' && /^[a-zA-Z0-9-]{8,80}$/.test(chave),
      400, 'CHAVE_INVALIDA', 'Informe o cabeçalho Idempotency-Key com 8 a 80 caracteres.');
    unidade(idUnidade);
    exigir(canais.includes(canal) && modos.includes(simulacao), 400,
      'PEDIDO_INVALIDO', 'Confira o canal e a simulação de pagamento.');
    const local = ['TOTEM', 'BALCAO'].includes(canal);
    const ator = local ? autenticar(autorizacao, ['OPERADOR'])
      : autorizacao === undefined ? null : autenticar(autorizacao, ['CLIENTE']);
    if (local) exigir(ator.unidade_id === idUnidade, 403, 'UNIDADE_NAO_AUTORIZADA', 'O canal pertence a outra unidade.');
    const itens = validarItens(entrada.itens);
    const assinatura = sha256(JSON.stringify([idUnidade, canal, simulacao, itens, ator?.id ?? null]));

    return transacao(() => {
      const anterior = db.prepare('SELECT * FROM pedidos WHERE chave = ?').get(chave);
      if (anterior) {
        exigir(anterior.assinatura === assinatura, 409, 'CHAVE_CONFLITANTE', 'Esta chave já corresponde a outro pedido.');
        return respostaPedido(anterior.status === 'PENDENTE_PAGAMENTO' ? registrarPagamento(anterior, ator, reqId) : anterior, false);
      }

      const precificados = itens.map((item) => {
        const oferta = lerOferta.get(idUnidade, item.produto);
        exigir(oferta && oferta.saldo >= item.quantidade, 409, 'SEM_ESTOQUE',
          `Produto ${item.produto} indisponível nesta unidade para a quantidade solicitada.`);
        return { ...item, preco: oferta.preco_centavos };
      });
      const id = randomUUID();
      const total = precificados.reduce((soma, item) => soma + item.preco * item.quantidade, 0);
      db.prepare(`
        INSERT INTO pedidos (id, unidade_id, cliente_id, canal, chave, assinatura, status, total_centavos, simulacao)
        VALUES (?, ?, ?, ?, ?, ?, 'PENDENTE_PAGAMENTO', ?, ?)
      `).run(id, idUnidade, local ? null : ator?.id ?? null, canal, chave, assinatura, total, simulacao);
      const inserirItem = db.prepare('INSERT INTO itens_pedido VALUES (?, ?, ?, ?)');
      for (const item of precificados) {
        inserirItem.run(id, item.produto, item.quantidade, item.preco);
        mudarSaldo.run(-item.quantidade, idUnidade, item.produto);
      }
      return respostaPedido(registrarPagamento(lerPedido.get(id), ator, reqId), true);
    });
  }

  function consultarRetirada({ codigo }) {
    exigir(typeof codigo === 'string' && /^[0-9a-f]{24}$/i.test(codigo.trim()),
      400, 'CODIGO_INVALIDO', 'Informe o código de retirada de 24 caracteres.');
    const pedido = db.prepare('SELECT unidade_id AS unidade, status FROM pedidos WHERE codigo_retirada = ?').get(codigo.trim().toUpperCase());
    exigir(pedido, 404, 'RETIRADA_INEXISTENTE', 'Código de retirada não encontrado.');
    return pedido;
  }

  function mudarPedido(id, acao, operador, reqId) {
    return transacao(() => {
      const pedido = lerPedido.get(id);
      exigir(pedido, 404, 'PEDIDO_INEXISTENTE', 'Pedido não encontrado.');
      exigir(pedido.unidade_id === operador.unidade_id, 403, 'UNIDADE_NAO_AUTORIZADA', 'Sua sessão pertence a outra unidade.');
      const retirada = acao === 'retirada';
      const destino = retirada ? 'RETIRADO' : 'CANCELADO';
      if (pedido.status === destino) return { id, status: destino };
      const origem = retirada ? 'CONFIRMADO' : 'PENDENTE_PAGAMENTO';
      exigir(pedido.status === origem, 409, 'ESTADO_INCOMPATIVEL',
        retirada ? 'O pagamento deve estar confirmado para concluir a retirada.' : 'Somente pedidos pendentes podem ser cancelados.');
      if (!retirada) liberarSaldo(pedido);
      db.prepare('UPDATE pedidos SET status = ? WHERE id = ?').run(destino, id);
      evento.run(pedido.unidade_id, id, operador.id, reqId, destino, origem);
      return { id, status: destino };
    });
  }

  function ajustarEstoque(id, produto, { saldo }, operador, reqId) {
    exigir(id === operador.unidade_id, 403, 'UNIDADE_NAO_AUTORIZADA', 'Sua sessão pertence a outra unidade.');
    exigir(Number.isInteger(saldo) && saldo >= 0 && saldo <= 10_000,
      400, 'SALDO_INVALIDO', 'Informe saldo inteiro entre 0 e 10000.');
    return transacao(() => {
      const oferta = lerOferta.get(id, produto);
      exigir(oferta, 404, 'OFERTA_INEXISTENTE', 'Produto não ofertado nesta unidade.');
      mudarSaldo.run(saldo - oferta.saldo, id, produto);
      evento.run(id, null, operador.id, reqId, 'AJUSTE_ESTOQUE', `${produto} ${oferta.saldo} → ${saldo}`);
      return { unidade: id, produto, saldo };
    });
  }

  function definirConsentimento({ ofertas }, cliente) {
    exigir(typeof ofertas === 'boolean', 400, 'CONSENTIMENTO_INVALIDO', 'Informe ofertas como verdadeiro ou falso.');
    return transacao(() => {
      const atual = db.prepare('SELECT ofertas_autorizadas FROM usuarios WHERE id = ?').get(cliente.id);
      if (Boolean(atual.ofertas_autorizadas) !== ofertas) {
        db.prepare('UPDATE usuarios SET ofertas_autorizadas = ? WHERE id = ?').run(Number(ofertas), cliente.id);
        db.prepare('INSERT INTO consentimentos (usuario_id, ofertas, versao_aviso) VALUES (?, ?, ?)')
          .run(cliente.id, Number(ofertas), versaoAviso);
      }
      return { ofertas, versaoAviso };
    });
  }

  function fidelidade(cliente) {
    const dados = db.prepare(`
      SELECT u.ofertas_autorizadas, COALESCE(SUM(p.valor), 0) AS saldo
      FROM usuarios u LEFT JOIN pontos p ON p.usuario_id = u.id WHERE u.id = ? GROUP BY u.id
    `).get(cliente.id);
    return { saldo: dados.saldo, ofertas: Boolean(dados.ofertas_autorizadas), versaoAviso };
  }

  function escopo(ator, filtro) {
    if (ator.papel === 'OPERADOR') {
      exigir(!filtro || filtro === ator.unidade_id, 403, 'UNIDADE_NAO_AUTORIZADA', 'Sua sessão pertence a outra unidade.');
      return ator.unidade_id;
    }
    if (filtro) unidade(filtro);
    return filtro || null;
  }

  function relatorio(ator, filtro) {
    const id = escopo(ator, filtro);
    return db.prepare(`
      SELECT u.id AS unidade, u.regiao, COUNT(p.id) AS pedidos, COALESCE(SUM(p.total_centavos), 0) AS receitaCentavos
      FROM unidades u LEFT JOIN pedidos p ON p.unidade_id = u.id AND p.status IN ('CONFIRMADO', 'RETIRADO')
      WHERE (? IS NULL OR u.id = ?) GROUP BY u.id ORDER BY u.id
    `).all(id, id);
  }

  function auditoria(ator, filtro) {
    const id = escopo(ator, filtro);
    return db.prepare(`
      SELECT unidade_id AS unidade, pedido_id AS pedidoId, ator_id AS atorId, requisicao_id AS requisicaoId,
        evento, detalhe, criado_em AS criadoEm
      FROM auditoria WHERE (? IS NULL OR unidade_id = ?) ORDER BY id DESC LIMIT 100
    `).all(id, id);
  }

  return { cadastrar, entrar, autenticar, cardapio, fazerPedido, consultarRetirada, mudarPedido, ajustarEstoque,
    definirConsentimento, fidelidade, relatorio, auditoria, fechar: () => db.close() };
}
