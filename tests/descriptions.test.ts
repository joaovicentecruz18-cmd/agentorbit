// Descrições de agentes e skills: leitura do frontmatter, saneamento, só em memória, protocolo 4,
// mensagens catalog/skills/update quando a descrição muda e descrições da simulação.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '../hook/sanitize.mjs';
import {
  agentDescription,
  catalogViews,
  cleanDescription,
  DESCRIPTION_MAX,
  parseFrontmatter,
  readCatalogDir,
  readCatalogFile,
  readSkillFile,
  readSkillsDir,
  setAgentDescriptions,
  skillViews,
  syncCatalog,
  syncSkills,
} from '../src/core/catalog.ts';
import { applyEvent } from '../src/core/ingest.ts';
import { resolvePaths } from '../src/core/paths.ts';
import { DEFAULT_CONFIG } from '../src/server/config.ts';
import { createServer, type AgentOrbitServer } from '../src/server/server.ts';
import { createSimulator, SIM_AGENT_DESCRIPTIONS, SIM_SKILL_DESCRIPTIONS } from '../src/server/simulate.ts';
import { agentViews, buildSnapshot } from '../src/server/state.ts';
import { PROTOCOL_VERSION, type ServerMessage, type Snapshot } from '../src/shared/protocol.ts';
import { ev, tempDb, tempDir } from './helpers.ts';

const fm = (body: string) => `---\n${body}\n---\ncorpo do arquivo\n`;
const desc = (body: string) => parseFrontmatter(fm(body)).description;

describe('leitura da descrição no frontmatter', () => {
  it('valor numa linha, com e sem aspas', () => {
    expect(desc('name: a\ndescription: Planeja tarefas grandes')).toBe('Planeja tarefas grandes');
    expect(desc('description:    espaços em volta   ')).toBe('espaços em volta');
    expect(desc(`description: "Texto com aspas duplas"`)).toBe('Texto com aspas duplas');
    expect(desc(`description: 'Texto com aspas simples'`)).toBe('Texto com aspas simples');
    expect(desc(`description: 'It''s aqui'`)).toBe("It's aqui");
    expect(desc('description: "Diz \\"oi\\" e segue"')).toBe('Diz "oi" e segue');
    expect(desc('description: C# e ação: sem cortar nada')).toBe('C# e ação: sem cortar nada');
  });

  it('aspas duplas com \\n literal (comum em agentes) viram espaço', () => {
    expect(desc('description: "Use quando precisar.\\n\\nExemplo: abrir o arquivo"')).toBe('Use quando precisar. Exemplo: abrir o arquivo');
    expect(desc('description: "acentua\\u00e7\\u00e3o"')).toBe('acentuação');
  });

  it('bloco > e | (e variantes) com linhas indentadas; a chave seguinte não entra', () => {
    expect(desc('name: a\ndescription: >\n  Linha um\n  linha dois\nmodel: haiku')).toBe('Linha um linha dois');
    expect(desc('description: >-\n  Dobrado\n  sem quebra final\n\nmodel: haiku')).toBe('Dobrado sem quebra final');
    expect(desc('description: |\n  Literal um\n  literal dois\nname: a')).toBe('Literal um literal dois');
    expect(desc('description: |+\n    Indentação maior\n\n  e menor\n')).toBe('Indentação maior e menor');
    const parsed = parseFrontmatter(fm('description: >\n  Texto\n\nmodel: haiku\nname: "x"'));
    expect(parsed).toEqual({ name: 'x', model: 'haiku', description: 'Texto' });
  });

  it('várias linhas sem bloco (texto simples e entre aspas)', () => {
    expect(desc('description: Começa aqui\n  e continua ali\ntools: Read')).toBe('Começa aqui e continua ali');
    expect(desc('description:\n  Só na linha de baixo\nname: a')).toBe('Só na linha de baixo');
    expect(desc('description: "Aberta aqui\n  e fechada ali"\nname: a')).toBe('Aberta aqui e fechada ali');
  });

  it('ausente, vazia ou sem frontmatter = null; só chaves no início da linha', () => {
    expect(desc('name: a\nmodel: haiku')).toBeNull();
    expect(desc('description:')).toBeNull();
    expect(desc('description: ""')).toBeNull();
    expect(desc('description: >\nname: a')).toBeNull();
    expect(desc('description:   \n  \nname: a')).toBeNull();
    expect(desc('descriptions: plural\ndescription_x: outra')).toBeNull();
    expect(desc('metadata:\n  description: aninhada')).toBeNull();
    expect(parseFrontmatter('description: sem frontmatter').description).toBeNull();
    // fora do bloco (no corpo) nunca é lido
    expect(parseFrontmatter('---\nname: a\n---\ndescription: no corpo\n').description).toBeNull();
  });

  it('CRLF e BOM', () => {
    expect(parseFrontmatter('﻿---\r\nname: a\r\ndescription: >\r\n  um\r\n  dois\r\nmodel: opus\r\n---\r\n')).toEqual({
      name: 'a',
      model: 'opus',
      description: 'um dois',
    });
  });

  it('descrição longa: máximo de 400 caracteres, cortada com "…"', () => {
    const long = desc(`description: ${'palavra '.repeat(200)}`) as string;
    expect(long).toHaveLength(DESCRIPTION_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(desc(`description: ${'x'.repeat(400)}`)).toHaveLength(400);
    expect(desc(`description: ${'x'.repeat(400)}`)?.endsWith('…')).toBe(false);
    expect(desc(`description: ${'x'.repeat(401)}`)).toHaveLength(400);
    const emoji = cleanDescription('😀'.repeat(500)) as string;
    expect([...emoji]).toHaveLength(400); // corta em caracteres inteiros, sem metade de par
    expect(emoji.endsWith('…')).toBe(true);
  });

  it('controles, invisíveis, espaços e quebras', () => {
    expect(cleanDescription('a\u0007b\tc​d  \n\n e‮')).toBe('a b cd e');
    expect(cleanDescription('  \u0000\u001f  ')).toBeNull();
    expect(cleanDescription(42)).toBeNull();
    expect(cleanDescription(undefined)).toBeNull();
    expect(desc('description: "linha\\u0007com\\u0000controle"')).toBe('linha com controle');
  });

  it('privacidade do próprio texto: segredos e query de URL são mascarados', () => {
    const out = cleanDescription('Use sk-abcdef123456 e Bearer abc.def.ghi em https://exemplo.com/p?token=segredo#x') as string;
    expect(out).not.toContain('abcdef123456');
    expect(out).not.toContain('abc.def.ghi');
    expect(out).not.toContain('token=segredo');
    expect(out).toContain('https://exemplo.com/p');
  });

  it('limite de 4 KB: só o começo do arquivo é lido', () => {
    const dir = join(tempDir('agentorbit-desc-'), 'agents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cedo.md'), fm(`name: cedo\ndescription: ${'texto '.repeat(2000)}`));
    writeFileSync(join(dir, 'tarde.md'), `---\nname: tarde\n${'# c\n'.repeat(1500)}description: depois dos 4 KB\n---\n`);
    const cedo = readCatalogFile(join(dir, 'cedo.md'), 'cedo');
    expect(cedo?.description).toHaveLength(400);
    expect(readCatalogFile(join(dir, 'tarde.md'), 'tarde')).toEqual({ name: 'tarde', model: null, description: null });
  });
});

describe('leitura das pastas', () => {
  it('agentes: nome, modelo e descrição; o corpo nunca aparece', () => {
    const dir = join(tempDir('agentorbit-desc-'), 'agents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.md'), '---\nname: alfa\nmodel: sonnet\ndescription: Faz o alfa\n---\nCORPO_SECRETO_1\n');
    writeFileSync(join(dir, 'b.md'), '---\nname: beta\n---\nCORPO_SECRETO_2\n');
    const defs = readCatalogDir(dir)!;
    expect(defs).toEqual([
      { name: 'alfa', model: 'sonnet', description: 'Faz o alfa' },
      { name: 'beta', model: null, description: null },
    ]);
    expect(JSON.stringify(defs)).not.toContain('CORPO_SECRETO');
  });

  it('skills: SKILL.md com bloco > e sem name (usa a pasta)', () => {
    const dir = join(tempDir('agentorbit-desc-'), 'skills');
    mkdirSync(join(dir, 'minha-skill'), { recursive: true });
    writeFileSync(join(dir, 'minha-skill', 'SKILL.md'), '---\ndescription: >\n  Faz isso\n  e aquilo.\n---\nCORPO_SECRETO_3\n');
    expect(readSkillFile(join(dir, 'minha-skill', 'SKILL.md'), 'minha-skill')).toEqual({ name: 'minha-skill', description: 'Faz isso e aquilo.' });
    const defs = readSkillsDir(dir)!;
    expect(defs).toEqual([{ name: 'minha-skill', description: 'Faz isso e aquilo.' }]);
    expect(JSON.stringify(defs)).not.toContain('CORPO_SECRETO');
  });
});

describe('descrições só em memória', () => {
  it('syncCatalog e syncSkills: mudar só a descrição conta como mudança; igual não', () => {
    const t = tempDb();
    try {
      expect(syncCatalog(t.db, [{ name: 'a', model: null, description: 'um' }], 1)).toBe(true);
      expect(syncCatalog(t.db, [{ name: 'a', model: null, description: 'um' }], 2)).toBe(false);
      expect(syncCatalog(t.db, [{ name: 'a', model: null, description: 'dois' }], 3)).toBe(true);
      expect(catalogViews(t.db)[0]?.description).toBe('dois');
      expect(syncCatalog(t.db, [{ name: 'a', model: null }], 4)).toBe(true);
      expect(catalogViews(t.db)[0]?.description).toBeNull();

      expect(syncSkills(t.db, [{ name: 's', description: 'x' }], 5)).toBe(true);
      expect(syncSkills(t.db, [{ name: 's', description: 'x' }], 6)).toBe(false);
      expect(syncSkills(t.db, [{ name: 's', description: 'y' }], 7)).toBe(true);
      expect(skillViews(t.db)[0]?.description).toBe('y');
    } finally {
      t.cleanup();
    }
  });

  it('skill usada e depois removida da pasta perde a descrição; nunca instalada é null', () => {
    const t = tempDb();
    try {
      syncSkills(t.db, [{ name: 'pdf', description: 'Lê PDFs' }], 1);
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'pdf', toolUseId: 'a' }));
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'de-plugin', toolUseId: 'b' }));
      expect(skillViews(t.db).map((s) => [s.name, s.installed, s.description])).toEqual([
        ['pdf', true, 'Lê PDFs'],
        ['de-plugin', false, null],
      ]);
      expect(skillViews(t.db, ['pdf'])[0]?.description).toBe('Lê PDFs');
      syncSkills(t.db, [], 2);
      expect(skillViews(t.db).map((s) => [s.name, s.installed, s.description])).toEqual([
        ['pdf', false, null],
        ['de-plugin', false, null],
      ]);
    } finally {
      t.cleanup();
    }
  });

  it('cada banco tem as suas descrições', () => {
    const a = tempDb();
    const b = tempDb();
    try {
      setAgentDescriptions(a.db, [['x', 'só no A']]);
      expect(agentDescription(a.db, 'x')).toBe('só no A');
      expect(agentDescription(b.db, 'x')).toBeNull();
    } finally {
      a.cleanup();
      b.cleanup();
    }
  });

  it('AgentView e SkillView do snapshot trazem description (null sem catálogo)', () => {
    const t = tempDb();
    try {
      applyEvent(t.db, ev('subagent_start', { agentId: 'A1', agentType: 'instalado' }));
      applyEvent(t.db, ev('subagent_start', { agentId: 'A2', agentType: 'Explore' }));
      applyEvent(t.db, ev('tool_start', { tool: 'Skill', skill: 'pdf', toolUseId: 'a' }));
      syncCatalog(t.db, [{ name: 'instalado', model: 'haiku', description: 'Agente instalado' }, { name: 'nunca-rodou', model: null, description: null }], 1);
      syncSkills(t.db, [{ name: 'pdf', description: 'Lê PDFs' }], 1);
      const snap: Snapshot = buildSnapshot(t.db, { simulate: false, config: { ...DEFAULT_CONFIG }, now: 2_000_000 });
      expect(snap.agents.map((a) => [a.name, a.description])).toEqual([
        ['instalado', 'Agente instalado'],
        ['Explore', null],
      ]);
      expect(snap.catalog.map((c) => [c.name, c.description])).toEqual([
        ['instalado', 'Agente instalado'],
        ['nunca-rodou', null],
      ]);
      expect(snap.skills.map((s) => [s.name, s.description])).toEqual([['pdf', 'Lê PDFs']]);
      for (const a of snap.agents) expect(a).toHaveProperty('description');
      expect(agentViews(t.db, ['instalado'])[0]?.description).toBe('Agente instalado');
    } finally {
      t.cleanup();
    }
  });
});

describe('servidor (protocolo 4)', () => {
  const servers: AgentOrbitServer[] = [];
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.close();
    for (const s of servers.splice(0)) await s.close();
  });

  async function boot(simulate: boolean, claudeHome: string, simulator?: (emit: (e: WireEvent) => void) => { start(): void; stop(): void; step(n: number): number }) {
    const home = tempDir('agentorbit-srv-');
    const paths = resolvePaths({ home, simulate });
    const srv = createServer({
      paths,
      port: 0,
      simulate,
      config: { ...DEFAULT_CONFIG },
      staticDir: join(home, 'sem-dist'),
      claudeHome,
      catalogIntervalMs: 30,
      drainIntervalMs: 3_600_000,
      reapIntervalMs: 3_600_000,
      statsIntervalMs: 3_600_000,
      simulator: simulator ?? ((_emit) => ({ start: () => undefined, stop: () => undefined, step: () => 0 })),
    });
    servers.push(srv);
    const { port } = await srv.listen();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
    sockets.push(ws);
    const messages: ServerMessage[] = [];
    ws.onmessage = (m) => messages.push(JSON.parse(String(m.data)) as ServerMessage);
    await new Promise<void>((done, fail) => {
      ws.onopen = () => done();
      ws.onerror = () => fail(new Error('conexão recusada'));
    });
    const waitFor = async <T extends ServerMessage['type']>(type: T, skip = 0): Promise<Extract<ServerMessage, { type: T }>> => {
      const t0 = Date.now();
      for (;;) {
        const found = messages.filter((m) => m.type === type)[skip];
        if (found) return found as Extract<ServerMessage, { type: T }>;
        if (Date.now() - t0 > 3000) throw new Error(`timeout esperando ${type}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agentorbit': '1' }, body: JSON.stringify(body) });
    const snapshot = async (): Promise<Snapshot> => (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json() as Promise<Snapshot>;
    return { srv, paths, messages, waitFor, post, snapshot };
  }

  it('hello, evento, mudança de descrição e privacidade do banco', async () => {
    expect(PROTOCOL_VERSION).toBe(4);
    const claude = tempDir('agentorbit-claude-');
    const agents = join(claude, 'agents');
    const skills = join(claude, 'skills');
    mkdirSync(agents);
    mkdirSync(join(skills, 'sk'), { recursive: true });
    writeFileSync(join(agents, 'um.md'), '---\nname: um\nmodel: haiku\ndescription: >\n  Faz coisas\n  do agente um.\n---\nCORPO_SECRETO_9\n');
    writeFileSync(join(skills, 'sk', 'SKILL.md'), '---\nname: sk\ndescription: "Faz a skill sk"\n---\nCORPO_SECRETO_9\n');
    const c = await boot(false, claude);
    const hello = await c.waitFor('hello');
    expect(hello.protocol).toBe(4);
    expect(hello.snapshot.catalog).toMatchObject([{ name: 'um', model: 'haiku', description: 'Faz coisas do agente um.' }]);
    expect(hello.snapshot.skills).toMatchObject([{ name: 'sk', installed: true, description: 'Faz a skill sk' }]);
    expect(JSON.stringify(hello)).not.toContain('CORPO_SECRETO');

    // planeta que roda: a descrição vem do catálogo pelo nome; skill usada fora da pasta = null
    const base = { v: 1, ts: Date.now(), session: 's1' };
    expect((await c.post({ ...base, uid: 'd-1', kind: 'subagent_start', agentId: 'A1', agentType: 'um' })).status).toBe(204);
    expect((await c.waitFor('event')).agents[0]).toMatchObject({ name: 'um', description: 'Faz coisas do agente um.' });
    await c.post({ ...base, uid: 'd-2', kind: 'tool_start', tool: 'Skill', toolUseId: 't1', skill: 'sk' });
    await c.post({ ...base, uid: 'd-3', kind: 'tool_start', tool: 'Skill', toolUseId: 't2', skill: 'so-de-plugin' });
    await c.waitFor('event', 2);
    const events = c.messages.filter((m): m is Extract<ServerMessage, { type: 'event' }> => m.type === 'event');
    expect(events[1]?.skills[0]).toMatchObject({ name: 'sk', description: 'Faz a skill sk' });
    expect(events[2]?.skills[0]).toMatchObject({ name: 'so-de-plugin', installed: false, description: null });
    const snap = await c.snapshot();
    expect(snap.agents[0]?.description).toBe('Faz coisas do agente um.');

    // sem mudança nada é reenviado, mesmo com várias releituras
    await new Promise((r) => setTimeout(r, 150));
    expect(c.messages.some((m) => m.type === 'catalog' || m.type === 'skills' || m.type === 'update')).toBe(false);

    // mudou só a descrição: catalog, skills e update (do planeta) saem de novo
    writeFileSync(join(agents, 'um.md'), '---\nname: um\nmodel: haiku\ndescription: Nova descrição do um\n---\n');
    writeFileSync(join(skills, 'sk', 'SKILL.md'), '---\nname: sk\ndescription: Nova descrição da sk\n---\n');
    expect((await c.waitFor('catalog')).catalog[0]?.description).toBe('Nova descrição do um');
    const update = await c.waitFor('update');
    expect(update.tasks).toEqual([]);
    expect(update.agents).toMatchObject([{ name: 'um', description: 'Nova descrição do um' }]);
    expect((await c.waitFor('skills')).skills.find((s) => s.name === 'sk')?.description).toBe('Nova descrição da sk');
    await new Promise((r) => setTimeout(r, 120));
    expect(c.messages.filter((m) => m.type === 'catalog')).toHaveLength(1);
    expect(c.messages.filter((m) => m.type === 'skills')).toHaveLength(1);
    expect(c.messages.filter((m) => m.type === 'update')).toHaveLength(1);

    // agente removido da pasta: descrição some do planeta
    rmSync(join(agents, 'um.md'));
    const gone = await c.waitFor('update', 1);
    expect(gone.agents[0]).toMatchObject({ name: 'um', description: null });

    // nada disso foi para o banco
    c.srv.db.exec('PRAGMA wal_checkpoint(FULL)');
    const dir = dirname(c.paths.db);
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile()) continue;
      const bytes = readFileSync(join(dir, f.name));
      for (const text of ['Faz coisas', 'Faz a skill', 'Nova descrição', 'CORPO_SECRETO']) expect(bytes.includes(text)).toBe(false);
    }
  });

  it('simulação: pasta real nunca é lida e os agentes e skills simulados têm descrição', async () => {
    const claude = tempDir('agentorbit-claude-');
    mkdirSync(join(claude, 'agents'));
    writeFileSync(join(claude, 'agents', 'real.md'), '---\nname: real\ndescription: DESCRICAO_REAL_NUNCA\n---\n');
    mkdirSync(join(claude, 'skills', 'real'), { recursive: true });
    writeFileSync(join(claude, 'skills', 'real', 'SKILL.md'), '---\nname: real\ndescription: DESCRICAO_REAL_NUNCA\n---\n');
    let emit: (e: WireEvent) => void = () => undefined;
    const c = await boot(true, claude, (e) => {
      emit = e;
      return { start: () => undefined, stop: () => undefined, step: () => 0 };
    });
    await c.waitFor('hello');
    emit(ev('subagent_start', { agentId: 'A1', agentType: 'sim-planner' }));
    emit(ev('subagent_start', { agentId: 'A2', agentType: 'sem-descricao-sim' }));
    emit(ev('tool_start', { tool: 'Skill', skill: 'sim-pdf', toolUseId: 'k1' }));
    emit(ev('tool_start', { tool: 'Skill', skill: 'sim-plugin:lint', toolUseId: 'k2' }));
    await new Promise((r) => setTimeout(r, 100));
    const snap = await c.snapshot();
    expect(snap.simulate).toBe(true);
    expect(snap.catalog).toEqual([]);
    const byAgent = new Map(snap.agents.map((a) => [a.name, a.description]));
    expect(byAgent.get('sim-planner')).toBe('Simulação: planeja tarefas grandes em passos menores.');
    expect(byAgent.get('sem-descricao-sim')).toBeNull();
    const bySkill = new Map(snap.skills.map((s) => [s.name, s.description]));
    expect(bySkill.get('sim-pdf')).toBe(SIM_SKILL_DESCRIPTIONS['sim-pdf']);
    expect(bySkill.get('sim-plugin:lint')).toBeNull();
    // o evento ao vivo também carrega a descrição
    const live = c.messages.filter((m): m is Extract<ServerMessage, { type: 'event' }> => m.type === 'event');
    expect(live[0]?.agents[0]).toMatchObject({ name: 'sim-planner', description: SIM_AGENT_DESCRIPTIONS['sim-planner'] });
    expect(JSON.stringify([snap, c.messages])).not.toContain('DESCRICAO_REAL_NUNCA');
    expect(c.messages.some((m) => m.type === 'catalog' || m.type === 'skills')).toBe(false);
  });
});

describe('simulação: descrições fictícias', () => {
  it('todo agente e toda skill que o simulador usa tem entrada, e as de agente têm texto em português', () => {
    const agents = new Set<string>();
    const skills = new Set<string>();
    const sim = createSimulator({
      emit: (e) => {
        if (e.kind === 'subagent_start' && e.agentType) agents.add(e.agentType);
        if (e.tool === 'Skill' && e.skill) skills.add(e.skill);
      },
      profile: 'carga',
      seed: 7,
      runId: 'd',
    });
    let now = 1_700_000_000_000;
    for (let i = 0; i < 6000; i++) {
      sim.step(now);
      now += 200;
    }
    expect(agents.size).toBe(10);
    expect(skills.size).toBe(Object.keys(SIM_SKILL_DESCRIPTIONS).length);
    for (const name of agents) {
      expect(SIM_AGENT_DESCRIPTIONS[name], name).toMatch(/^Simulação: .{10,}\.$/);
      expect(SIM_AGENT_DESCRIPTIONS[name]?.length).toBeLessThanOrEqual(100);
    }
    for (const name of skills) expect(name in SIM_SKILL_DESCRIPTIONS, name).toBe(true);
    // só a skill de plugin fica sem descrição (estado vazio da interface)
    expect(Object.entries(SIM_SKILL_DESCRIPTIONS).filter(([, d]) => d === null).map(([n]) => n)).toEqual(['sim-plugin:lint']);
    for (const d of Object.values(SIM_SKILL_DESCRIPTIONS)) if (d !== null) expect(d).toMatch(/^Simulação: .{10,}\.$/);
  });
});
