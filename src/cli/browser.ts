// Acha o Chrome ou o Edge instalado e monta os argumentos da janela própria do app
// (--app: sem abas nem barra de endereço). Usado pelo comando `app` e pelos scripts de aceite.
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Caminhos onde o Chrome e o Edge costumam ficar no Windows, na ordem de preferência. */
export function browserCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const pf = env.ProgramFiles ?? 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA;
  return [
    path.join(pf, 'Google/Chrome/Application/chrome.exe'),
    path.join(pf86, 'Google/Chrome/Application/chrome.exe'),
    ...(local ? [path.join(local, 'Google/Chrome/Application/chrome.exe')] : []),
    path.join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
    path.join(pf, 'Microsoft/Edge/Application/msedge.exe'),
  ];
}

/** AGENTORBIT_BROWSER (se existir) vence; senão o primeiro candidato instalado. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  const custom = env.AGENTORBIT_BROWSER;
  if (custom && exists(custom)) return custom;
  return browserCandidates(env).find((p) => exists(p)) ?? null;
}

/**
 * Janela do app: perfil próprio (não mistura com o navegador do usuário) e, na primeira vez,
 * maximizada; depois o navegador lembra o tamanho e a posição.
 */
export function appWindowArgs(url: string, profileDir: string, firstRun: boolean): string[] {
  return [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    ...(firstRun ? ['--start-maximized'] : []),
  ];
}
