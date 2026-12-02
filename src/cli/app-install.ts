// `app-install`: compila o AgentOrbit.exe (csc do .NET Framework, que vem no Windows) e cria os
// atalhos na Área de Trabalho e no Menu Iniciar. `app-uninstall` desfaz tudo. Nenhum dos dois
// toca no ~/.claude/settings.json nem no banco.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { windowProfileDir } from './app.ts';

const ROOT = resolve(import.meta.dirname, '../..');
export const APP_EXE = join(ROOT, 'AgentOrbit.exe');
const LAUNCHER_SRC = join(ROOT, 'app', 'launcher.cs');
const ICON = join(ROOT, 'app', 'agentorbit.ico');
const SHORTCUT_NAME = 'AgentOrbit.lnk';
const DESCRIPTION = 'Observatório 3D dos agentes do Claude Code';

/** csc.exe do .NET Framework 4 (64 bits primeiro). */
export function findCsc(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  const win = env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows';
  const candidates = ['Framework64', 'Framework'].map((fw) => join(win, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe'));
  return candidates.find((p) => exists(p)) ?? null;
}

export function cscArgs(out: string, icon: string, source: string): string[] {
  return ['/nologo', '/preferreduilang:en-US', '/target:winexe', '/codepage:65001', '/optimize+', `/out:${out}`, `/win32icon:${icon}`, '/r:System.Windows.Forms.dll', source];
}

/**
 * Roda um script do PowerShell. Os valores vão por variáveis de ambiente (nunca interpolados
 * no script) e a saída volta em base64 de UTF-8, porque o PowerShell 5.1 escreve no código de
 * página do console e estragaria caminhos como "Área de Trabalho".
 */
function powershell(script: string, env: Record<string, string> = {}): string {
  const wrapped = `$ErrorActionPreference = 'Stop'\n$out = & {\n${script}\n}\n[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((@($out) -join "\`n")))`;
  const b64 = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', wrapped], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return Buffer.from(b64, 'base64').toString('utf8');
}

/** Caminhos dos atalhos: Área de Trabalho e Menu Iniciar do usuário (segue o OneDrive, se houver). */
export function shortcutPaths(): { desktop: string; startMenu: string } {
  const [desktop, programs] = powershell(`[Environment]::GetFolderPath('Desktop'); [Environment]::GetFolderPath('Programs')`).split('\n');
  if (!desktop || !programs) throw new Error('não consegui descobrir a Área de Trabalho e o Menu Iniciar');
  return { desktop: join(desktop, SHORTCUT_NAME), startMenu: join(programs, SHORTCUT_NAME) };
}

function shortcutTarget(lnk: string): string {
  return powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut($env:AO_LNK).TargetPath`, { AO_LNK: lnk }).trim();
}

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export function appInstall(opts: { dryRun: boolean }): number {
  if (process.platform !== 'win32') {
    console.error('O app com atalhos é só para Windows. Em outros sistemas use: agentorbit start');
    return 1;
  }
  const csc = findCsc();
  if (!csc) {
    console.error('Não achei o compilador do .NET Framework 4 (csc.exe) em %WINDIR%\\Microsoft.NET. Use o AgentOrbit.bat.');
    return 1;
  }
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) console.log('Aviso: a interface ainda não foi compilada. Rode npm run build antes de abrir o app.');
  const links = shortcutPaths();
  const plan = [`compilar ${APP_EXE}`, `criar atalho ${links.desktop}`, `criar atalho ${links.startMenu}`];
  if (opts.dryRun) {
    console.log(`[dry-run] O app-install faria:\n${plan.map((p) => `  - ${p}`).join('\n')}\n[dry-run] Nada foi gravado.`);
    return 0;
  }
  try {
    execFileSync(csc, cscArgs(APP_EXE, ICON, LAUNCHER_SRC), { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const e = err as { stdout?: string; message: string };
    console.error(`Falha ao compilar o AgentOrbit.exe:\n${(e.stdout || e.message).trim()}`);
    return 1;
  }
  powershell(
    `$ws = New-Object -ComObject WScript.Shell
foreach ($p in @($env:AO_LNK1, $env:AO_LNK2)) {
  $s = $ws.CreateShortcut($p)
  $s.TargetPath = $env:AO_EXE
  $s.WorkingDirectory = $env:AO_DIR
  $s.IconLocation = $env:AO_EXE + ',0'
  $s.Description = $env:AO_DESC
  $s.Save()
}`,
    { AO_LNK1: links.desktop, AO_LNK2: links.startMenu, AO_EXE: APP_EXE, AO_DIR: ROOT, AO_DESC: DESCRIPTION },
  );
  console.log(`App instalado:\n  ${APP_EXE}\n  ${links.desktop}\n  ${links.startMenu}`);
  console.log('Abra pelo atalho "AgentOrbit". Para fixar na barra de tarefas: botão direito no atalho do Menu Iniciar > Fixar na barra de tarefas.');
  return 0;
}

export function appUninstall(opts: { dryRun: boolean }): number {
  if (process.platform !== 'win32') {
    console.error('O app com atalhos é só para Windows.');
    return 1;
  }
  const links = shortcutPaths();
  const profile = windowProfileDir();
  const remove: string[] = [];
  const skipped: string[] = [];
  for (const lnk of [links.desktop, links.startMenu]) {
    if (!existsSync(lnk)) continue;
    // Só apaga atalho que aponta para o nosso .exe (o usuário pode ter um AgentOrbit.lnk dele).
    if (samePath(shortcutTarget(lnk), APP_EXE)) remove.push(lnk);
    else skipped.push(lnk);
  }
  if (existsSync(APP_EXE)) remove.push(APP_EXE);
  if (existsSync(profile)) remove.push(profile);
  if (opts.dryRun) {
    console.log(`[dry-run] O app-uninstall removeria:\n${remove.map((p) => `  - ${p}`).join('\n') || '  (nada)'}`);
    for (const s of skipped) console.log(`[dry-run] Manteria ${s} (aponta para outro programa).`);
    console.log('[dry-run] Nada foi apagado.');
    return 0;
  }
  let failed = 0;
  for (const p of remove) {
    try {
      rmSync(p, { recursive: true, force: true, maxRetries: 3 });
      console.log(`Removido: ${p}`);
    } catch (err) {
      failed++;
      console.error(`Não consegui remover ${p}: ${(err as Error).message}. Feche o AgentOrbit e rode de novo.`);
    }
  }
  for (const s of skipped) console.log(`Mantido: ${s} (aponta para outro programa).`);
  // A pasta %LOCALAPPDATA%\AgentOrbit só sai se ficou vazia.
  const parent = join(profile, '..');
  try {
    if (existsSync(parent) && readdirSync(parent).length === 0) rmSync(parent, { recursive: true });
  } catch {
    // sem problema: pasta vazia
  }
  if (!remove.length && !skipped.length) console.log('Nada a fazer: o app não está instalado.');
  console.log('Os dados (~/.agentorbit) e os hooks do Claude Code continuam como estavam.');
  return failed ? 1 : 0;
}
