// Gerador de eventos do modo --simulate (desenvolvimento e medição de FPS).
// Imita a sequência real observada: Agent (PreToolUse) → SubagentStart →
// Agent (PostToolUse, async_launched) → ferramentas do subagente → SubagentStop.
// Determinístico: o mundo é uma fila de eventos agendados em tempo simulado;
// o resultado só depende da seed e dos valores passados a step(), nunca de
// Math.random nem do relógio real (exceto em start(), que só repassa Date.now()).
import type { WireEvent } from '../../hook/sanitize.mjs';
import { mulberry32 } from '../core/seed.ts';

export type SimProfile = 'normal' | 'carga';
export type SimulatorOptions = {
  emit: (ev: WireEvent) => void;
  profile?: SimProfile;
  seed?: number;
  /**
   * Prefixo único por execução nos ids (uid, sessão, agente, tool_use). Sem ele, uma
   * segunda execução sobre o mesmo simulate.db repetiria os uids e tudo viraria duplicata.
   * Padrão: relógio em base 36. Testes passam um valor fixo.
   */
  runId?: string;
};
export type Simulator = { start(intervalMs?: number): void; stop(): void; step(now: number): number };

type Kind = { name: string; inputModel?: string; resolvedModel?: string };

/** Descrições fictícias dos agentes simulados (a pasta ~/.claude/agents nunca é lida na simulação). */
export const SIM_AGENT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'sim-explorer': 'Simulação: explora o código e diz onde cada coisa fica.',
  'sim-planner': 'Simulação: planeja tarefas grandes em passos menores.',
  'sim-coder': 'Simulação: escreve e altera código seguindo o plano.',
  'sim-reviewer': 'Simulação: revisa mudanças e aponta erros e riscos.',
  'sim-tester': 'Simulação: roda os testes e conta o que falhou.',
  'sim-docs': 'Simulação: escreve e atualiza a documentação.',
  'sim-refactor': 'Simulação: reorganiza o código sem mudar o comportamento.',
  'sim-security': 'Simulação: procura falhas de segurança e dados expostos.',
  'sim-research': 'Simulação: pesquisa um assunto e resume o que achou.',
  'sim-misc': 'Simulação: faz tarefas avulsas que não cabem nos outros tipos.',
};

/**
 * Skills simuladas e suas descrições fictícias. null = sem descrição, como uma skill de plugin ou de
 * projeto de verdade (fora de ~/.claude/skills), para a interface testar o estado vazio.
 */
export const SIM_SKILL_DESCRIPTIONS: Readonly<Record<string, string | null>> = {
  'sim-pdf': 'Simulação: lê, junta e cria arquivos PDF.',
  'sim-commit': 'Simulação: escreve a mensagem e faz o commit das mudanças.',
  'sim-review': 'Simulação: revisa o código antes de integrar.',
  'sim-deploy': 'Simulação: publica a versão nova num ambiente de teste.',
  'sim-docx': 'Simulação: cria e edita documentos do Word.',
  'sim-test-plan': 'Simulação: monta um plano de testes para a mudança.',
  'sim-refactor-guide': 'Simulação: guia uma refatoração em passos seguros.',
  'sim-plugin:lint': null,
};

/** Tipos fixos, com o modelo fixo de cada um. O último não tem modelo (desconhecido). */
const KINDS: readonly Kind[] = [
  { name: 'sim-explorer', inputModel: 'haiku', resolvedModel: 'claude-haiku-5-5' },
  { name: 'sim-planner', resolvedModel: 'claude-opus-5-5' },
  { name: 'sim-coder', inputModel: 'sonnet', resolvedModel: 'claude-sonnet-5-5' },
  { name: 'sim-reviewer', resolvedModel: 'claude-opus-5-5' },
  { name: 'sim-tester', inputModel: 'haiku', resolvedModel: 'claude-haiku-5-5' },
  { name: 'sim-docs', inputModel: 'sonnet', resolvedModel: 'claude-sonnet-5-5' },
  { name: 'sim-refactor', inputModel: 'sonnet', resolvedModel: 'claude-sonnet-5-5' },
  { name: 'sim-security', resolvedModel: 'claude-opus-5-5' },
  { name: 'sim-research', inputModel: 'haiku', resolvedModel: 'claude-haiku-5-5' },
  { name: 'sim-misc' },
];

const PROJECTS = ['sim-projeto-a', 'sim-projeto-b', 'sim-projeto-c'] as const;
const TASK_TOOLS = ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'Bash', 'Skill'] as const;
const MAIN_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Bash', 'Skill', 'Skill'] as const;
/** Skills fictícias (a ferramenta Skill chamada pelo agente principal e por subagentes), na ordem do registro. */
const SKILLS: readonly string[] = Object.keys(SIM_SKILL_DESCRIPTIONS);
const FILE_TOOLS: readonly string[] = ['Read', 'Edit', 'Write'];
const BASH_DESCRIPTIONS = ['sim: rodar testes', 'sim: listar arquivos', 'sim: checar tipos', 'sim: compilar', 'sim: ver status'];
const TASK_VERBS = ['explorar', 'revisar', 'implementar', 'testar', 'documentar', 'refatorar'];
const END_REASONS = ['prompt_input_exit', 'clear', 'other'] as const;

type Params = {
  slots: number;
  tickMs: number;
  maxTypes: number;
  toolsMin: number;
  toolsMax: number;
  startLatency: [number, number];
  toolDur: [number, number];
  toolGap: [number, number];
  turnGap: [number, number];
  sessionEndChance: number;
};

const PARAMS: Record<SimProfile, Params> = {
  normal: {
    slots: 2, tickMs: 300, maxTypes: 6, toolsMin: 2, toolsMax: 12,
    startLatency: [1000, 3000], toolDur: [100, 1500], toolGap: [200, 1500], turnGap: [3000, 12000], sessionEndChance: 0.08,
  },
  carga: {
    slots: 3, tickMs: 100, maxTypes: 10, toolsMin: 8, toolsMax: 20,
    startLatency: [150, 450], toolDur: [100, 600], toolGap: [600, 1800], turnGap: [1000, 3000], sessionEndChance: 0.03,
  },
};
const CARGA_TARGET = 31;

type Session = { id: string; project: string; active: number; closing: boolean };
type Job = { ts: number; seq: number; run: (ts: number) => void };

/** Fila de prioridade por (ts, seq). */
class Heap {
  private items: Job[] = [];
  get size(): number { return this.items.length; }
  peek(): Job | undefined { return this.items[0]; }
  private less(a: Job, b: Job): boolean { return a.ts < b.ts || (a.ts === b.ts && a.seq < b.seq); }
  push(job: Job): void {
    const a = this.items;
    a.push(job);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i]!, a[p]!)) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }
  pop(): Job | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (top === undefined || last === undefined) return top;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l]!, a[m]!)) m = l;
        if (r < a.length && this.less(a[r]!, a[m]!)) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}

export function createSimulator(opts: SimulatorOptions): Simulator {
  const profile: SimProfile = opts.profile ?? 'normal';
  const P = PARAMS[profile];
  const seed = (opts.seed ?? 1) >>> 0;
  const rng = mulberry32(seed);
  const run = (opts.runId ?? Date.now().toString(36)).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'r';
  const heap = new Heap();
  let seq = 0;
  let uidN = 0;
  let idN = 0;
  let sessionN = 0;
  let clock: number | null = null;
  let emitted = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const slots: Session[] = [];
  const activeByKind = new Map<string, number>();
  let activeTotal = 0;
  let activeKinds: Kind[] = [];
  let mode: 'burst' | 'pause' = 'pause';
  let modeUntil = 0;
  let burstTarget = 0;

  const int = (min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));
  const range = (r: [number, number]): number => int(r[0], r[1]);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  const at = (ts: number, run: (ts: number) => void): void => {
    heap.push({ ts: Math.round(ts), seq: seq++, run });
  };
  const emit = (ts: number, kind: WireEvent['kind'], s: Session, extra: Partial<WireEvent> = {}): void => {
    emitted++;
    opts.emit({ v: 1, uid: `sim-${seed}-${run}-${uidN++}`, ts: Math.round(ts), kind, session: s.id, project: s.project, ...extra });
  };

  const toolFields = (tool: string): Partial<WireEvent> => {
    if (FILE_TOOLS.includes(tool)) return { target: `src/modulo-${int(1, 40)}.ts` };
    if (tool === 'Bash') return { description: pick(BASH_DESCRIPTIONS) };
    if (tool === 'Skill') return { skill: pick(SKILLS) };
    return {};
  };

  /** Uma chamada de ferramenta (start → end/error). Devolve o instante em que termina. */
  function toolCall(ts: number, s: Session, tool: string, who: Partial<WireEvent>, failChance: number): number {
    const toolUseId = `toolu_sim${seed}${run}_${idN++}`;
    const dur = range(P.toolDur);
    const fields = toolFields(tool);
    const failed = rng() < (tool === 'Skill' ? Math.max(failChance, 0.12) : failChance); // skills falham mais, para a cena ter erro
    at(ts, (t) => emit(t, 'tool_start', s, { ...who, tool, toolUseId, ...fields }));
    at(ts + dur, (t) =>
      emit(t, failed ? 'tool_error' : 'tool_end', s, { ...who, tool, toolUseId, ...fields, durationMs: dur }),
    );
    return ts + dur;
  }

  // ---- tarefas (subagentes) ----

  function spawnTask(ts: number, s: Session, kind: Kind): void {
    const n = idN++;
    const toolUseId = `toolu_sim${seed}${run}_${n}`;
    const agentId = `sim-${seed}-${run}-a${n}`;
    const total = int(P.toolsMin, P.toolsMax);
    const willFail = rng() < 0.05;
    const description = `sim: ${pick(TASK_VERBS)} modulo ${int(1, 40)}`;
    const startAt = ts + range(P.startLatency);
    const who = { agentId, agentType: kind.name };

    s.active++;
    activeTotal++;
    activeByKind.set(kind.name, (activeByKind.get(kind.name) ?? 0) + 1);

    at(ts, (t) =>
      emit(t, 'tool_start', s, {
        tool: 'Agent', toolUseId, subagentType: kind.name, description,
        ...(kind.inputModel ? { model: kind.inputModel, modelSource: 'input' as const } : {}),
      }),
    );
    at(startAt, (t) => emit(t, 'subagent_start', s, who));
    at(startAt + 20, (t) =>
      emit(t, 'tool_end', s, {
        tool: 'Agent', toolUseId, subagentType: kind.name, spawnedAgentId: agentId, spawnStatus: 'async_launched',
        durationMs: 20 + (startAt - ts),
        ...(kind.resolvedModel ? { model: kind.resolvedModel, modelSource: 'resolved' as const } : {}),
      }),
    );

    const finish = (t: number): void => {
      if (willFail) {
        emit(t, 'tool_error', s, { tool: 'Agent', toolUseId, subagentType: kind.name, durationMs: t - ts });
      }
      emit(t, 'subagent_stop', s, who);
      s.active--;
      activeTotal--;
      activeByKind.set(kind.name, (activeByKind.get(kind.name) ?? 1) - 1);
    };
    const step = (t: number, left: number): void => {
      if (left <= 0) return finish(t);
      const end = toolCall(t, s, pick(TASK_TOOLS), who, 0.03);
      const next = end + range(P.toolGap);
      at(next, (nt) => step(nt, left - 1));
    };
    at(startAt + 20 + int(100, 400), (t) => step(t, total));
  }

  // ---- diretor: decide quando lançar tarefas ----

  function chooseKinds(): void {
    const size = profile === 'carga' ? KINDS.length : int(3, P.maxTypes);
    const pool = [...KINDS];
    activeKinds = [];
    while (activeKinds.length < size) activeKinds.push(pool.splice(int(0, pool.length - 1), 1)[0]!);
  }

  function director(ts: number): void {
    let target = CARGA_TARGET;
    if (profile === 'normal') {
      if (ts >= modeUntil) {
        if (mode === 'pause') {
          mode = 'burst';
          modeUntil = ts + int(15000, 40000);
          burstTarget = int(1, 4);
          chooseKinds();
        } else {
          mode = 'pause';
          modeUntil = ts + int(4000, 12000);
        }
      }
      target = mode === 'burst' ? burstTarget : 0;
    }
    const open = slots.filter((s) => !s.closing);
    const maxNew = profile === 'carga' ? 3 : 1;
    let made = 0;
    while (open.length > 0 && activeTotal < target && made < maxNew && (profile === 'carga' || rng() < 0.5)) {
      // carga: o tipo com menos tarefas (≈3 por planeta); normal: sorteio entre os tipos ativos
      let kind: Kind;
      if (profile === 'carga') {
        const min = Math.min(...activeKinds.map((k) => activeByKind.get(k.name) ?? 0));
        kind = pick(activeKinds.filter((k) => (activeByKind.get(k.name) ?? 0) === min));
      } else {
        kind = pick(activeKinds);
      }
      spawnTask(ts, pick(open), kind);
      made++;
    }
    at(ts + P.tickMs, director);
  }

  // ---- agente principal e sessões ----

  function startSession(ts: number, index: number): void {
    const s: Session = {
      id: `sim-sess-${seed}-${run}-${sessionN++}`,
      project: PROJECTS[int(0, PROJECTS.length - 1)]!,
      active: 0,
      closing: false,
    };
    slots[index] = s;
    emit(ts, 'session_start', s, { source: 'startup', model: 'claude-opus-5-5', modelSource: 'session' });
    at(ts + int(200, 800), (t) => mainTurn(t, index, s));
  }

  function mainTurn(ts: number, index: number, s: Session): void {
    emit(ts, 'prompt', s);
    let t = ts + int(300, 1200);
    const count = int(2, 6);
    for (let i = 0; i < count; i++) {
      t = toolCall(t, s, pick(MAIN_TOOLS), {}, 0.03) + range(P.toolGap);
    }
    at(t, (st) => {
      emit(st, 'stop', s);
      if (rng() < 0.1) at(st + int(100, 600), (nt) => emit(nt, 'notification', s, { notificationType: 'idle_prompt' }));
      const othersOpen = slots.some((o, i) => i !== index && !o.closing);
      if (othersOpen && rng() < P.sessionEndChance) {
        s.closing = true;
        awaitDrain(st + 500, index, s);
      } else {
        at(st + range(P.turnGap), (nt) => mainTurn(nt, index, s));
      }
    });
  }

  function awaitDrain(ts: number, index: number, s: Session): void {
    at(ts, (t) => {
      if (s.active > 0) return awaitDrain(t + 500, index, s);
      emit(t, 'session_end', s, { reason: pick(END_REASONS) });
      at(t + int(500, 2000), (nt) => startSession(nt, index));
    });
  }

  function init(now: number): void {
    chooseKinds();
    modeUntil = now;
    for (let i = 0; i < P.slots; i++) at(now + i * 50, (t) => startSession(t, i));
    at(now + 100, director);
  }

  function step(now: number): number {
    if (clock === null) {
      clock = now;
      init(now);
    }
    if (now > clock) clock = now;
    const before = emitted;
    for (let job = heap.peek(); job !== undefined && job.ts <= now; job = heap.peek()) {
      heap.pop();
      job.run(job.ts);
    }
    return emitted - before;
  }

  return {
    step,
    start(intervalMs = 100) {
      if (timer) return;
      timer = setInterval(() => step(Date.now()), intervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
