import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function hashSenha(senha) {
  const sal = randomBytes(16).toString('hex');
  return sal + ':' + scryptSync(senha, sal, 64).toString('hex');
}

export function senhaConfere(senha, hash) {
  const [sal, esperado] = hash.split(':');
  return timingSafeEqual(scryptSync(senha, sal, 64), Buffer.from(esperado, 'hex'));
}

export function abrirBanco(arquivo) {
  const db = new DatabaseSync(arquivo);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));

  function transacao(executar) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const valor = executar();
      db.exec('COMMIT');
      return valor;
    } catch (erro) {
      db.exec('ROLLBACK');
      throw erro;
    }
  }

  transacao(() => {
    if (db.prepare('SELECT 1 FROM unidades LIMIT 1').get()) return;
    db.exec(`
      INSERT INTO unidades VALUES ('REC', 'Recife Centro', 'PE'), ('OLI', 'Olinda', 'PE');
      INSERT INTO produtos VALUES ('CUS', 'Cuscuz com queijo'), ('TAP', 'Tapioca de coco'), ('BOL', 'Bolo de macaxeira');
      INSERT INTO ofertas VALUES
        ('REC', 'CUS', 1250, 3), ('REC', 'TAP', 1100, 2), ('REC', 'BOL', 850, 1),
        ('OLI', 'CUS', 1250, 0), ('OLI', 'TAP', 1200, 3), ('OLI', 'BOL', 850, 2);
    `);
    const inserir = db.prepare('INSERT INTO usuarios (id, login, senha_hash, papel, unidade_id) VALUES (?, ?, ?, ?, ?)');
    inserir.run(randomUUID(), 'loja.rec', hashSenha('somente-demo'), 'OPERADOR', 'REC');
    inserir.run(randomUUID(), 'loja.oli', hashSenha('somente-demo'), 'OPERADOR', 'OLI');
    inserir.run(randomUUID(), 'matriz', hashSenha('somente-demo'), 'MATRIZ', null);
  });
  return { db, transacao };
}
