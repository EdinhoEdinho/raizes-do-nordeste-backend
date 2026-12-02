CREATE TABLE IF NOT EXISTS unidades (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  regiao TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS produtos (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ofertas (
  unidade_id TEXT NOT NULL REFERENCES unidades(id),
  produto_id TEXT NOT NULL REFERENCES produtos(id),
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos > 0),
  saldo INTEGER NOT NULL CHECK (saldo >= 0),
  PRIMARY KEY (unidade_id, produto_id)
) STRICT;

CREATE TABLE IF NOT EXISTS usuarios (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  papel TEXT NOT NULL CHECK (papel IN ('CLIENTE', 'OPERADOR', 'MATRIZ')),
  unidade_id TEXT REFERENCES unidades(id),
  ofertas_autorizadas INTEGER NOT NULL DEFAULT 0 CHECK (ofertas_autorizadas IN (0, 1)),
  CHECK ((papel = 'OPERADOR') = (unidade_id IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS sessoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pedidos (
  id TEXT PRIMARY KEY,
  unidade_id TEXT NOT NULL REFERENCES unidades(id),
  cliente_id TEXT REFERENCES usuarios(id),
  canal TEXT NOT NULL CHECK (canal IN ('APP', 'WEB', 'TOTEM', 'BALCAO')),
  chave TEXT NOT NULL UNIQUE,
  assinatura TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDENTE_PAGAMENTO', 'CONFIRMADO', 'RECUSADO', 'RETIRADO', 'CANCELADO')),
  total_centavos INTEGER NOT NULL CHECK (total_centavos > 0),
  simulacao TEXT NOT NULL CHECK (simulacao IN ('APROVAR', 'RECUSAR', 'TIMEOUT')),
  codigo_retirada TEXT UNIQUE,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX IF NOT EXISTS pedidos_por_unidade_e_status ON pedidos(unidade_id, status);

CREATE TABLE IF NOT EXISTS itens_pedido (
  pedido_id TEXT NOT NULL REFERENCES pedidos(id),
  produto_id TEXT NOT NULL REFERENCES produtos(id),
  quantidade INTEGER NOT NULL CHECK (quantidade BETWEEN 1 AND 5),
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos > 0),
  PRIMARY KEY (pedido_id, produto_id)
) STRICT;

CREATE TABLE IF NOT EXISTS pagamentos (
  pedido_id TEXT NOT NULL REFERENCES pedidos(id),
  tentativa INTEGER NOT NULL CHECK (tentativa > 0),
  referencia TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDENTE_PAGAMENTO', 'CONFIRMADO', 'RECUSADO')),
  PRIMARY KEY (pedido_id, tentativa)
) STRICT;

CREATE TABLE IF NOT EXISTS pontos (
  pedido_id TEXT PRIMARY KEY REFERENCES pedidos(id),
  usuario_id TEXT NOT NULL REFERENCES usuarios(id),
  valor INTEGER NOT NULL CHECK (valor >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS consentimentos (
  id INTEGER PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id),
  ofertas INTEGER NOT NULL CHECK (ofertas IN (0, 1)),
  versao_aviso TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY,
  unidade_id TEXT NOT NULL REFERENCES unidades(id),
  pedido_id TEXT REFERENCES pedidos(id),
  ator_id TEXT REFERENCES usuarios(id),
  requisicao_id TEXT NOT NULL,
  evento TEXT NOT NULL,
  detalhe TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
CREATE INDEX IF NOT EXISTS auditoria_por_unidade ON auditoria(unidade_id, id);
