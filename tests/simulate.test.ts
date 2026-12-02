import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateWireEvent, type WireEvent } from '../hook/sanitize.mjs';
import { openDb } from '../src/core/db.ts';
import { applyEvent } from '../src/core/ingest.ts';
import { createSimulator, type SimProfile } from '../src/server/simulate.ts';

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const T0 = 1_800_000_000_000;

/** Roda o simulador por `seconds` simulados, em passos de `stepMs`. */
function run(profile: SimProfile, seed: number, seconds: number, stepMs = 100): WireEvent[] {
  const events: WireEvent[] = [];
  const sim = createSimulator({ emit: (e) => events.push(e), profile, seed, runId: 't' });
  for (let t = 0; t <= seconds * 1000; t += stepMs) sim.step(T0 + t);
  return events;
}

describe('simulador', () => {
  it('execuções diferentes não repetem ids (mesmo simulate.db reaproveitado)', () => {
    const ids = (runId: string) => {
      const events: WireEvent[] = [];
      const sim = createSimulator({ emit: (e) => events.push(e), profile: 'carga', seed: 1, runId });
      for (let t = 0; t <= 5000; t += 100) sim.step(T0 + t);
      return new Set(events.flatMap((e) => [e.uid, e.session, e.agentId, e.toolUseId].filter((x): x is string => !!x)));
    };
    const a = ids('run1');
    const b = ids('run2');
    expect(a.size).toBeGreaterThan(50);
    expect([...a].filter((x) => b.has(x))).toEqual([]);
  });

  it('é determinístico e independe do tamanho dos passos', () => {
    const a = run('normal', 7, 120);
    expect(a.length).toBeGreaterThan(50);
    expect(run('normal', 7, 120)).toEqual(a);
    expect(run('normal', 7, 120, 250)).toEqual(a);
    expect(run('normal', 8, 120)).not.toEqual(a);
    const c = run('carga', 7, 20);
    expect(run('carga', 7, 20)).toEqual(c);
    expect(run('carga', 9, 20)).not.toEqual(c);
  });

  it.each<SimProfile>(['normal', 'carga'])('perfil %s: eventos válidos, ts crescente, uids únicos', (profile) => {
    const events = run(profile, 3, 120);
    expect(events.length).toBeGreaterThan(100);
    const uids = new Set<string>();
    let last = 0;
    for (const e of events) {
      expect(validateWireEvent(e)).toEqual(e);
      expect(e.ts).toBeGreaterThanOrEqual(last);
      last = e.ts;
      uids.add(e.uid);
    }
    expect(uids.size).toBe(events.length);
    const kinds = new Set(events.map((e) => e.kind));
    for (const k of ['session_start', 'prompt', 'tool_start', 'tool_end', 'subagent_start', 'subagent_stop', 'stop']) {
      expect(kinds.has(k as WireEvent['kind'])).toBe(true);
    }
  });

  it('gera tarefas que terminam, ligadas à chamada Agent, sem lua órfã', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-sim-'));
    dirs.push(dir);
    const db = openDb(path.join(dir, 'test.db'));
    // ~6 min simulados + 60 s sem novos eventos importantes para drenar o que sobrou
    const events = run('normal', 11, 360);
    for (const e of events) expect(applyEvent(db, e, e.ts)).not.toBeNull();

    const rows = db.prepare('SELECT status, tool_use_id, agent FROM tasks').all() as {
      status: string;
      tool_use_id: string | null;
      agent: string;
    }[];
    expect(rows.length).toBeGreaterThan(5);
    const running = rows.filter((r) => r.status === 'running');
    // só pode sobrar em andamento o que ainda estava no ar no instante final
    expect(running.length).toBeLessThanOrEqual(4);
    expect(rows.some((r) => r.status === 'completed')).toBe(true);
    for (const r of rows) {
      expect(r.tool_use_id).not.toBeNull();
      expect(r.agent.startsWith('sim-')).toBe(true);
    }
    const orphans = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE tool_use_id IS NULL').get() as { n: number };
    expect(orphans.n).toBe(0);
    db.close();
  });

  it('inclui tarefas com erro (Agent e ferramentas internas)', () => {
    const events = run('normal', 5, 1800);
    expect(events.some((e) => e.kind === 'tool_error' && e.tool === 'Agent')).toBe(true);
    expect(events.some((e) => e.kind === 'tool_error' && e.tool !== 'Agent' && e.agentId)).toBe(true);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-sim-'));
    dirs.push(dir);
    const db = openDb(path.join(dir, 'test.db'));
    for (const e of events) applyEvent(db, e, e.ts);
    const n = db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE status = 'error'`).get() as { n: number };
    expect(n.n).toBeGreaterThan(0);
    db.close();
  });

  it('perfil carga: 10 planetas e ~30 luas em andamento após aquecimento', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-sim-'));
    dirs.push(dir);
    const db = openDb(path.join(dir, 'test.db'));
    const events: WireEvent[] = [];
    const sim = createSimulator({ emit: (e) => events.push(e), profile: 'carga', seed: 42, runId: 't' });
    const counts: number[] = [];
    for (let t = 0; t <= 60_000; t += 100) {
      sim.step(T0 + t);
      if (t >= 30_000 && t % 5000 === 0) {
        while (events.length) {
          const e = events.shift()!;
          applyEvent(db, e, e.ts);
        }
        const running = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE status = 'running'`).get() as { n: number }).n;
        const planets = (db.prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n;
        expect(planets).toBe(10);
        counts.push(running);
        expect(running).toBeGreaterThanOrEqual(27);
        expect(running).toBeLessThanOrEqual(33);
      }
    }
    expect(counts.length).toBeGreaterThan(3);
    db.close();
  });

  it('taxa média de eventos por segundo (carga entre 20 e 60 em 60 s)', () => {
    const normal = run('normal', 1, 300).length / 300;
    const carga = run('carga', 1, 60).length / 60;
    console.log(`eventos/s: normal=${normal.toFixed(1)} carga=${carga.toFixed(1)}`);
    expect(carga).toBeGreaterThan(normal * 3);
    expect(carga).toBeGreaterThanOrEqual(20);
    expect(carga).toBeLessThanOrEqual(60);
  });

  it('start/stop com timers falsos', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const events: WireEvent[] = [];
    const sim = createSimulator({ emit: (e) => events.push(e), profile: 'carga', seed: 1, runId: 't' });
    sim.start(100);
    vi.advanceTimersByTime(2000);
    const n = events.length;
    expect(n).toBeGreaterThan(0);
    sim.stop();
    vi.advanceTimersByTime(5000);
    expect(events.length).toBe(n);
    sim.start();
    vi.advanceTimersByTime(1000);
    expect(events.length).toBeGreaterThan(n);
    sim.stop();
  });
});

describe('resetSimulateDb', () => {
  it('apaga só simulate.db (e -wal/-shm); nunca o banco real', async () => {
    const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { resetSimulateDb } = await import('../src/cli/main.ts');
    const dir = mkdtempSync(join(tmpdir(), 'agentorbit-sim-'));
    try {
      const real = join(dir, 'agentorbit.db');
      const sim = join(dir, 'simulate.db');
      for (const f of [real, sim, `${sim}-wal`, `${sim}-shm`]) writeFileSync(f, 'x');
      resetSimulateDb(real);
      expect(existsSync(real)).toBe(true);
      resetSimulateDb(sim);
      expect([sim, `${sim}-wal`, `${sim}-shm`].map(existsSync)).toEqual([false, false, false]);
      expect(existsSync(real)).toBe(true);
      expect(() => resetSimulateDb(sim)).not.toThrow(); // já ausente
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
