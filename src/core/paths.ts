// Caminhos de dados do AgentOrbit. AGENTORBIT_HOME isola testes do ~/.agentorbit real.
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Paths = {
  home: string;
  db: string;
  spool: string;
  config: string;
  backups: string;
};

export function agentorbitHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENTORBIT_HOME || join(homedir(), '.agentorbit');
}

/** Modo simulação usa um banco separado; os dois nunca se misturam. */
export function resolvePaths(opts: { home?: string; simulate?: boolean } = {}): Paths {
  const home = opts.home ?? agentorbitHome();
  return {
    home,
    db: join(home, opts.simulate ? 'simulate.db' : 'agentorbit.db'),
    spool: join(home, 'spool'),
    config: join(home, 'config.json'),
    backups: join(home, 'backups'),
  };
}
