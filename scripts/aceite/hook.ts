// Critério: hook sem atraso perceptível; servidor desligado não gera erro e os eventos
// entram depois pelo spool, sem perda nem duplicata.
// Mede o tempo do spawn até a saída do `node hook/agentorbit-hook.mjs` em 3 cenários.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { drainSpool } from '../../src/core/spool.ts';
import {
  check, cleanup, finish, listFiles, runHook, safePort, samplePayloads, startTestServer, stats, tempRoot, writeEvidence,
  type Check, type HookRun,
} from './_util.ts';

const N = 60;

type Sample = HookRun & { evento: string };

async function measure(home: string, cwd: string, claudeHome: string): Promise<Sample[]> {
  const out: Sample[] = [];
  let batch: Record<string, unknown>[] = [];
  for (let i = 0; i < N; i++) {
    if (i % 12 === 0) batch = samplePayloads(cwd, `sess-aceite-${i}`);
    const p = batch[i % 12] as Record<string, unknown>;
    const r = await runHook(JSON.stringify(p), { home, claudeHome });
    out.push({ ...r, evento: String(p.hook_event_name) });
  }
  return out;
}

function summarize(samples: Sample[]) {
  const porEvento: Record<string, ReturnType<typeof stats>> = {};
  for (const ev of [...new Set(samples.map((s) => s.evento))]) porEvento[ev] = stats(samples.filter((s) => s.evento === ev).map((s) => s.ms));
  return {
    ms: stats(samples.map((s) => s.ms)),
    porEvento,
    códigosDeSaída: [...new Set(samples.map((s) => s.code))],
    sinais: [...new Set(samples.map((s) => s.signal))],
    stdoutBytes: samples.reduce((a, s) => a + s.stdoutBytes, 0),
    stderrBytes: samples.reduce((a, s) => a + s.stderrBytes, 0),
  };
}

function spoolUids(spoolDir: string): string[] {
  return listFiles(spoolDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => (JSON.parse(readFileSync(join(spoolDir, f), 'utf8')) as { uid: string }).uid);
}

function countEvents(db: { prepare(sql: string): { get(): unknown } }): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
}

export async function run(): Promise<number> {
  const checks: Check[] = [];
  const root = tempRoot('hook');
  const claudeHome = join(root, 'claude');
  const cwd = join(root, 'proj-aceite');
  mkdirSync(cwd, { recursive: true });
  const dados: Record<string, unknown> = { amostrasPorCenário: N };
  const linhas: string[] = [];

  try {
    // (a) servidor no ar
    {
      const home = join(root, 'a');
      const port = await safePort();
      const srv = await startTestServer(home, port);
      const samples = await measure(home, cwd, claudeHome);
      const total = countEvents(srv.server.db);
      const spool = listFiles(srv.paths.spool).length;
      await srv.close();
      const s = summarize(samples);
      dados.servidorNoAr = { ...s, eventosNoBanco: total, arquivosNoSpool: spool };
      linhas.push(`servidor no ar:    p50 ${s.ms.p50} ms, p95 ${s.ms.p95} ms, máx ${s.ms.max} ms`);
      check(checks, '(a) todos os eventos chegaram ao banco, nada no spool', total === N && spool === 0, `banco ${total}/${N}, spool ${spool}`);
      check(checks, '(a) p95 < 500 ms', s.ms.p95 < 500, `${s.ms.p95} ms`);
      collect(checks, '(a)', s);
    }

    // (b) servidor desligado → spool → drena sem perda nem duplicata
    {
      const home = join(root, 'b');
      const port = await safePort();
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'config.json'), JSON.stringify({ port }));
      const samples = await measure(home, cwd, claudeHome);
      const s = summarize(samples);
      const spoolDir = join(home, 'spool');
      const uids = spoolUids(spoolDir);
      const backup = join(root, 'b-spool-copia');
      mkdirSync(backup, { recursive: true });
      for (const f of listFiles(spoolDir)) copyFileSync(join(spoolDir, f), join(backup, f));
      const stray = listFiles(spoolDir).filter((f) => !/^\d{13}-.+\.json$/.test(f));
      dados.servidorDesligado = { ...s, arquivosNoSpool: uids.length, uidsÚnicos: new Set(uids).size, arquivosTemporáriosSobrando: stray.length };
      linhas.push(`servidor desligado: p50 ${s.ms.p50} ms, p95 ${s.ms.p95} ms, máx ${s.ms.max} ms (spool ${uids.length} arquivos)`);
      check(checks, '(b) um arquivo de spool por evento', uids.length === N && new Set(uids).size === N && stray.length === 0, `${uids.length} arquivos, ${new Set(uids).size} uids`);
      collect(checks, '(b)', s);

      // sobe o servidor: drena ao iniciar
      const srv = await startTestServer(home, port);
      const db = srv.server.db;
      const inDb = new Set((db.prepare('SELECT event_uid FROM events').all() as { event_uid: string }[]).map((r) => r.event_uid));
      const missing = uids.filter((u) => !inDb.has(u));
      const total1 = countEvents(db);
      const left1 = listFiles(srv.paths.spool).length;
      // reenvia o mesmo spool (cópia): tem que ser tudo duplicata
      for (const f of listFiles(backup)) copyFileSync(join(backup, f), join(srv.paths.spool, f));
      const again = drainSpool(db, srv.paths.spool);
      const total2 = countEvents(db);
      const again2 = drainSpool(db, srv.paths.spool);
      const total3 = countEvents(db);
      await srv.close();
      dados.drenagem = {
        uidsGerados: uids.length, ausentesNoBanco: missing.length, eventosNoBanco: total1, spoolDepoisDeDrenar: left1,
        reenvioDoMesmoSpool: again, eventosAposReenvio: total2, terceiraDrenagem: again2, eventosAposTerceira: total3,
      };
      linhas.push(`drenagem: ${uids.length} gerados, ${missing.length} ausentes, banco ${total1}, reenvio → ${again.duplicates} duplicatas ignoradas`);
      check(checks, '(b) sem perda: todo uid gerado está no banco', missing.length === 0, `${missing.length} ausentes`);
      check(checks, '(b) sem duplicata: contagem = uids únicos', total1 === new Set(uids).size, `${total1} linhas, ${new Set(uids).size} uids`);
      check(checks, '(b) spool vazio depois do commit', left1 === 0, `${left1} arquivos`);
      check(checks, '(b) drenar de novo não muda nada', again.applied === 0 && again.duplicates === N && total2 === total1 && again2.applied === 0 && total3 === total1, JSON.stringify(again));
    }

    // (c) servidor "travado": aceita a conexão e nunca responde
    {
      const home = join(root, 'c');
      const port = await safePort();
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'config.json'), JSON.stringify({ port }));
      const sockets: net.Socket[] = [];
      const stuck = net.createServer((sock) => {
        sockets.push(sock);
        sock.on('error', () => {});
        sock.resume(); // lê tudo, nunca responde
      });
      await new Promise<void>((ok) => stuck.listen(port, '127.0.0.1', ok));
      const samples = await measure(home, cwd, claudeHome);
      const conexões = sockets.length;
      for (const sk of sockets) sk.destroy();
      await new Promise<void>((ok) => stuck.close(() => ok()));
      const s = summarize(samples);
      const uids = spoolUids(join(home, 'spool'));
      dados.servidorTravado = { ...s, conexõesAceitas: conexões, arquivosNoSpool: uids.length };
      linhas.push(`servidor travado:  p50 ${s.ms.p50} ms, p95 ${s.ms.p95} ms, máx ${s.ms.max} ms (timeout de envio 300 ms)`);
      check(checks, '(c) o hook realmente conectou no servidor travado', conexões >= N, `${conexões} conexões`);
      check(checks, '(c) nenhum evento perdido: todos foram para o spool', uids.length === N && new Set(uids).size === N, `${uids.length} arquivos`);
      check(checks, '(c) tempo limitado (máx < 1500 ms)', s.ms.max < 1500, `${s.ms.max} ms`);
      collect(checks, '(c)', s);
    }
  } finally {
    cleanup(root);
  }

  const ok = checks.every((c) => c.ok);
  const ev = writeEvidence({
    name: 'hook',
    critério: 'Hook sem atraso perceptível; servidor desligado/travado não gera erro e o spool não perde nem duplica',
    ok,
    checks,
    dados,
  });
  return finish(ev, linhas);
}

function collect(checks: Check[], tag: string, s: ReturnType<typeof summarize>): void {
  check(checks, `${tag} saída sempre 0`, s.códigosDeSaída.length === 1 && s.códigosDeSaída[0] === 0 && s.sinais.every((x) => x === null), JSON.stringify(s.códigosDeSaída));
  check(checks, `${tag} stdout e stderr vazios`, s.stdoutBytes === 0 && s.stderrBytes === 0, `${s.stdoutBytes}/${s.stderrBytes} bytes`);
}

if (import.meta.main) process.exit(await run());
