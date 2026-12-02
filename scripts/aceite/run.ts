// Roda todos os scripts de aceite que não precisam de navegador, em sequência e em processos
// separados (isolamento total), e imprime a tabela final. Sai com 1 se algum falhar.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVIDENCE_DIR, ROOT } from './_util.ts';

const SCRIPTS: { arquivo: string; nome: string; critério: string }[] = [
  { arquivo: 'hook.ts', nome: 'hook', critério: 'tempo do hook + spool sem perda/duplicata' },
  { arquivo: 'robustez-hook.ts', nome: 'robustez-hook', critério: 'hook nunca imprime nem sai ≠ 0' },
  { arquivo: 'uninstall.ts', nome: 'uninstall', critério: 'uninstall byte a byte (hash)' },
  { arquivo: 'persistencia.ts', nome: 'persistencia', critério: 'reiniciar mantém tudo' },
  { arquivo: 'privacidade.ts', nome: 'privacidade', critério: 'canários + SQL + bytes; auditoria do real' },
];

function rodar(arquivo: string): Promise<number> {
  return new Promise((ok) => {
    const c = spawn(process.execPath, [join(ROOT, 'scripts', 'aceite', arquivo)], { stdio: 'inherit', cwd: ROOT });
    c.on('error', () => ok(1));
    c.on('close', (code) => ok(code ?? 1));
  });
}

const t0 = Date.now();
const linhas: { nome: string; critério: string; ok: boolean; código: number; checks: string }[] = [];
for (const s of SCRIPTS) {
  const código = await rodar(s.arquivo);
  let ok = false;
  let checks = 'sem evidência';
  const file = join(EVIDENCE_DIR, `${s.nome}.json`);
  if (existsSync(file)) {
    const ev = JSON.parse(readFileSync(file, 'utf8')) as { ok: boolean; checks: { ok: boolean }[] };
    ok = ev.ok === true && código === 0;
    checks = `${ev.checks.filter((c) => c.ok).length}/${ev.checks.length}`;
  }
  linhas.push({ nome: s.nome, critério: s.critério, ok, código, checks });
}

console.log('\n================ RESUMO DO ACEITE (sem navegador) ================');
const w = Math.max(...linhas.map((l) => l.nome.length));
for (const l of linhas) console.log(`${l.ok ? 'OK    ' : 'FALHOU'}  ${l.nome.padEnd(w)}  checks ${l.checks.padEnd(7)}  ${l.critério}`);
console.log(`duração total: ${((Date.now() - t0) / 1000).toFixed(0)} s; evidências em docs/aceite/*.json`);
process.exit(linhas.every((l) => l.ok) ? 0 : 1);
