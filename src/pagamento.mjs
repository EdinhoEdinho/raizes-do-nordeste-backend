export function simularPagamento({ pedidoId, modo, tentativa }) {
  const referencia = `mock-${pedidoId}`;
  if (modo === 'RECUSAR') return { referencia, status: 'RECUSADO' };
  if (modo === 'TIMEOUT' && tentativa === 1) return { referencia, status: 'PENDENTE_PAGAMENTO' };
  return { referencia, status: 'CONFIRMADO' };
}
