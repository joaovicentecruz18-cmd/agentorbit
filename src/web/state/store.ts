// Estado do cliente: espelho do servidor montado a partir do snapshot (hello)
// e dos deltas (event/update/stats). Puro (sem DOM): testado em tests/web-store.test.ts.
import { agentStatus, type AgentStatus } from '../../core/state-machine.ts';
import type {
  AgentView,
  CatalogEntry,
  ClientConfig,
  FeedEvent,
  ServerMessage,
  SessionView,
  SkillView,
  TaskView,
} from '../../shared/protocol.ts';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

export type TaskChange = { task: TaskView; previous: TaskView | undefined };

export type StoreEvent =
  /** Snapshot novo (primeira conexão ou reconexão): reconstruir tudo sem animação. */
  | { type: 'reset' }
  | {
      type: 'event';
      event: FeedEvent;
      replay: boolean;
      tasks: TaskChange[];
      agents: AgentView[];
      newAgents: string[];
      /** Skills que o evento mudou (uso começou/terminou) e as que apareceram agora pela primeira vez. */
      skills: SkillView[];
      newSkills: string[];
    }
  | { type: 'update'; tasks: TaskChange[]; agents: AgentView[] }
  | { type: 'stats'; eventsPerMin: number }
  /** Lista de agentes instalados mudou: o cinturão e a lista do HUD devem se refazer. */
  | { type: 'catalog' }
  /** Lista de skills mudou (instalada ou removida): o arco e a lista do HUD devem se refazer. */
  | { type: 'skills' }
  | { type: 'connection'; state: ConnectionState }
  /** Ajustes do servidor mudaram (modo estrito, ociosidade). persisted = false na simulação. */
  | { type: 'config'; persisted: boolean }
  /** Filtro de projeto mudou: luas, listas e feed devem se refazer. */
  | { type: 'filter'; project: string | null };

export const FEED_LIMIT = 200;
export const FINISHED_TASK_LIMIT = 300;
/** Constante de tempo da média móvel da atividade (ms). */
export const ACTIVITY_TAU_MS = 5000;
/** Sessão sem evento há mais que isso deixa de ser cometa (ms). */
export const LIVE_SESSION_MS = 30 * 60_000;

const DEFAULT_CONFIG: ClientConfig = { idleAfterMs: 30_000, errorFlashMs: 4000, strict: false, maxMoonsPerPlanet: 8 };

export class Store {
  agents = new Map<string, AgentView>();
  /** Agentes instalados em ~/.claude/agents (usados ou não). */
  catalog = new Map<string, CatalogEntry>();
  /** Skills instaladas em ~/.claude/skills ou já usadas. */
  skills = new Map<string, SkillView>();
  tasks = new Map<string, TaskView>();
  sessions = new Map<string, SessionView>();
  feed: FeedEvent[] = [];
  projects: string[] = [];
  config: ClientConfig = DEFAULT_CONFIG;
  simulate = false;
  eventsPerMin = 0;
  connection: ConnectionState = 'connecting';
  /** serverTime - relógio local (mesma máquina: ~0). */
  clockOffset = 0;
  /** Já recebeu pelo menos um snapshot. */
  ready = false;
  /** Filtro de projeto da interface (null = todos). Só afeta a visualização. */
  projectFilter: string | null = null;

  private listeners = new Set<(e: StoreEvent) => void>();
  private activityValue = 0;
  private activityAt = 0;

  subscribe(fn: (e: StoreEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setProjectFilter(project: string | null): void {
    if (project === this.projectFilter) return;
    this.projectFilter = project;
    this.emit({ type: 'filter', project });
  }

  setConnection(state: ConnectionState): void {
    if (state === this.connection) return;
    this.connection = state;
    this.emit({ type: 'connection', state });
  }

  apply(msg: ServerMessage, localNow: number = Date.now()): void {
    switch (msg.type) {
      case 'hello': {
        const s = msg.snapshot;
        this.agents = new Map(s.agents.map((a) => [a.name, a]));
        this.catalog = new Map((s.catalog ?? []).map((c) => [c.name, c]));
        this.skills = new Map((s.skills ?? []).map((k) => [k.name, k]));
        this.tasks = new Map(s.tasks.map((t) => [t.id, t]));
        this.sessions = new Map(s.sessions.map((x) => [x.id, x]));
        this.feed = s.feed.slice(-FEED_LIMIT);
        this.projects = [...s.projects];
        this.config = s.config;
        this.simulate = s.simulate;
        this.clockOffset = s.serverTime - localNow;
        this.eventsPerMin = s.eventsPerMin;
        if (!this.ready) {
          this.activityValue = s.eventsPerMin;
          this.activityAt = localNow;
        }
        this.ready = true;
        this.emit({ type: 'reset' });
        this.setConnection('live');
        break;
      }
      case 'event': {
        const newAgents = msg.agents.filter((a) => !this.agents.has(a.name)).map((a) => a.name);
        for (const a of msg.agents) this.agents.set(a.name, a);
        for (const s of msg.sessions) this.sessions.set(s.id, s);
        const skills = msg.skills ?? [];
        const newSkills = skills.filter((k) => !this.skills.has(k.name)).map((k) => k.name);
        for (const k of skills) this.skills.set(k.name, k);
        const tasks = this.mergeTasks(msg.tasks);
        this.feed.push(msg.event);
        if (this.feed.length > FEED_LIMIT) this.feed.splice(0, this.feed.length - FEED_LIMIT);
        const p = msg.event.project;
        if (p && !this.projects.includes(p)) this.projects = [...this.projects, p].sort();
        this.pruneFinished();
        this.emit({ type: 'event', event: msg.event, replay: msg.replay, tasks, agents: msg.agents, newAgents, skills, newSkills });
        break;
      }
      case 'update': {
        for (const a of msg.agents) this.agents.set(a.name, a);
        const tasks = this.mergeTasks(msg.tasks);
        this.emit({ type: 'update', tasks, agents: msg.agents });
        break;
      }
      case 'stats':
        this.activity(localNow); // integra até agora com o valor antigo
        this.eventsPerMin = msg.eventsPerMin;
        this.clockOffset = msg.serverTime - localNow;
        this.emit({ type: 'stats', eventsPerMin: msg.eventsPerMin });
        break;
      case 'catalog':
        this.catalog = new Map(msg.catalog.map((c) => [c.name, c]));
        this.emit({ type: 'catalog' });
        break;
      case 'skills':
        this.skills = new Map(msg.skills.map((k) => [k.name, k]));
        this.emit({ type: 'skills' });
        break;
      case 'config':
        this.config = msg.config;
        this.emit({ type: 'config', persisted: msg.persisted });
        break;
    }
  }

  /**
   * Cinturão: agentes instalados que ainda não viraram planeta, por beltSlot. Um agente sai
   * daqui no mesmo evento em que entra em `agents` (o `event` traz o planeta novo em newAgents).
   */
  beltAgents(): CatalogEntry[] {
    return [...this.catalog.values()].filter((c) => !this.agents.has(c.name)).sort((a, b) => a.beltSlot - b.beltSlot);
  }

  /**
   * Sessões abertas (cometas): sem SessionEnd e com evento nos últimos LIVE_SESSION_MS (uma sessão
   * que caiu sem SessionEnd some sozinha). Respeita o filtro de projeto. Ordem estável: início.
   */
  liveSessions(localNow: number = Date.now(), windowMs: number = LIVE_SESSION_MS): SessionView[] {
    const now = localNow + this.clockOffset;
    const out: SessionView[] = [];
    for (const s of this.sessions.values()) {
      if (s.endedAt !== null || now - s.lastEventAt > windowMs) continue;
      if (this.projectFilter !== null && s.project !== this.projectFilter) continue;
      out.push(s);
    }
    return out.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  }

  /** Skills na ordem do arco (slot). */
  skillsBySlot(): SkillView[] {
    return [...this.skills.values()].sort((a, b) => a.slot - b.slot);
  }

  /** Planetas na ordem das órbitas (slot). */
  agentsBySlot(): AgentView[] {
    return [...this.agents.values()].sort((a, b) => a.orbitSlot - b.orbitSlot);
  }

  /** Tarefas em execução de um agente (no projeto filtrado, por padrão), da mais antiga para a mais nova. */
  runningTasks(agent: string, project: string | null = this.projectFilter): TaskView[] {
    const out: TaskView[] = [];
    for (const t of this.tasks.values()) {
      if (t.agent === agent && t.status === 'running' && (project === null || t.project === project)) out.push(t);
    }
    return out.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  }

  /** Estado visual do planeta (ativo, múltiplas tarefas, ocioso, erro). */
  agentStatus(name: string, localNow: number = Date.now()): AgentStatus {
    const a = this.agents.get(name);
    if (!a) return 'idle';
    return agentStatus({
      running: a.running,
      lastEventAt: a.lastEventAt,
      lastErrorAt: a.lastErrorAt,
      now: localNow + this.clockOffset,
      idleAfterMs: this.config.idleAfterMs,
      errorFlashMs: this.config.errorFlashMs,
    });
  }

  /** Eventos/min suavizados (média móvel exponencial) para a intensidade do buraco negro. */
  activity(localNow: number = Date.now()): number {
    const dt = Math.max(0, localNow - this.activityAt);
    const k = this.activityAt === 0 ? 1 : 1 - Math.exp(-dt / ACTIVITY_TAU_MS);
    this.activityValue += (this.eventsPerMin - this.activityValue) * k;
    this.activityAt = localNow;
    return this.activityValue;
  }

  private mergeTasks(rows: TaskView[]): TaskChange[] {
    return rows.map((task) => {
      const previous = this.tasks.get(task.id);
      this.tasks.set(task.id, task);
      return { task, previous };
    });
  }

  private pruneFinished(): void {
    let finished = 0;
    for (const t of this.tasks.values()) if (t.status !== 'running') finished++;
    if (finished <= FINISHED_TASK_LIMIT) return;
    const old = [...this.tasks.values()]
      .filter((t) => t.status !== 'running')
      .sort((a, b) => (a.endedAt ?? a.lastEventAt) - (b.endedAt ?? b.lastEventAt));
    for (const t of old.slice(0, finished - FINISHED_TASK_LIMIT)) this.tasks.delete(t.id);
  }

  private emit(e: StoreEvent): void {
    for (const fn of this.listeners) fn(e);
  }
}
