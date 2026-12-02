import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appAutostart, cscArgs, findCsc } from '../src/cli/app-install.ts';
import { runApp, type AppOptions, type OwnedServer } from '../src/cli/app.ts';
import { appWindowArgs, browserCandidates, findBrowser } from '../src/cli/browser.ts';
import type { ProbeResult } from '../src/cli/probe.ts';
import { encodeIco, encodePng, renderIcon } from '../scripts/icone.ts';

const ENV = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' };

describe('findBrowser', () => {
  it('prefere o Chrome e cai para o Edge', () => {
    const list = browserCandidates(ENV);
    expect(list[0]).toMatch(/Chrome[\\/]Application[\\/]chrome\.exe$/);
    expect(list.at(-1)).toMatch(/msedge\.exe$/);
    const edge = list.find((p) => p.endsWith('msedge.exe'))!;
    expect(findBrowser(ENV, (p) => p === edge)).toBe(edge);
    expect(findBrowser(ENV, (p) => p === list[0] || p === edge)).toBe(list[0]);
  });

  it('AGENTORBIT_BROWSER vence quando existe e é ignorado quando não existe', () => {
    const custom = 'D:\\Navegadores\\brave.exe';
    const env = { ...ENV, AGENTORBIT_BROWSER: custom };
    expect(findBrowser(env, () => true)).toBe(custom);
    const chrome = browserCandidates(ENV)[0]!;
    expect(findBrowser(env, (p) => p === chrome)).toBe(chrome);
  });

  it('nenhum instalado → null', () => {
    expect(findBrowser(ENV, () => false)).toBeNull();
  });

  it('janela --app com perfil próprio; maximizada só na primeira vez', () => {
    const first = appWindowArgs('http://127.0.0.1:4747', 'C:\\perfil', true);
    expect(first).toContain('--app=http://127.0.0.1:4747');
    expect(first).toContain('--user-data-dir=C:\\perfil');
    expect(first).toContain('--start-maximized');
    expect(appWindowArgs('http://127.0.0.1:4747', 'C:\\perfil', false)).not.toContain('--start-maximized');
  });
});

describe('findCsc', () => {
  it('usa o Framework64 e cai para o Framework de 32 bits', () => {
    const env = { WINDIR: 'C:\\Windows' };
    const all = findCsc(env, () => true);
    expect(all).toMatch(/Framework64[\\/]v4\.0\.30319[\\/]csc\.exe$/);
    expect(findCsc(env, (p) => !p.includes('Framework64'))).toMatch(/Framework[\\/]v4\.0\.30319[\\/]csc\.exe$/);
    expect(findCsc(env, () => false)).toBeNull();
  });

  it('compila como app de janela, com ícone e fonte em UTF-8', () => {
    const args = cscArgs('C:\\a\\AgentOrbit.exe', 'C:\\a\\i.ico', 'C:\\a\\l.cs');
    expect(args).toContain('/target:winexe');
    expect(args).toContain('/codepage:65001');
    expect(args).toContain('/win32icon:C:\\a\\i.ico');
    expect(args.at(-1)).toBe('C:\\a\\l.cs');
  });
});

describe('app-autostart', () => {
  it('sem on/off: mostra o uso e não toca em nada', () => {
    for (const mode of [undefined, 'ligar', 'ON ']) expect(appAutostart({ mode, dryRun: false })).toBe(2);
  });
});

// ---------- runApp ----------

type FakeBrowser = EventEmitter & { unref(): void; unrefed: boolean };

function fakeBrowser(fail?: Error): FakeBrowser {
  const b = Object.assign(new EventEmitter(), {
    unrefed: false,
    unref() {
      b.unrefed = true;
    },
  });
  setImmediate(() => (fail ? b.emit('error', fail) : b.emit('spawn')));
  return b;
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentorbit-app-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function setup(over: Partial<AppOptions> & { probes?: ProbeResult[]; clients?: () => number } = {}) {
  const calls = { started: 0, closed: 0, launched: [] as { exe: string; args: string[] }[], logs: [] as string[] };
  const browsers: FakeBrowser[] = [];
  const probes = [...(over.probes ?? ['free'])];
  const server: OwnedServer = {
    clients: over.clients ?? (() => 0),
    close: async () => {
      calls.closed++;
    },
  };
  const opts: AppOptions = {
    port: 4747,
    uiBuilt: true,
    windowProfile: path.join(tmp, 'janela'),
    probe: async () => probes.shift() ?? 'agentorbit',
    startServer: async () => {
      calls.started++;
      return server;
    },
    findBrowser: () => 'C:\\chrome.exe',
    launch: (exe, args) => {
      calls.launched.push({ exe, args });
      const b = fakeBrowser();
      browsers.push(b);
      return b;
    },
    log: (m) => calls.logs.push(m),
    idleMs: 40,
    tickMs: 5,
    ...over,
  };
  return { opts, calls, browsers };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe('runApp', () => {
  it('porta livre: sobe o servidor, abre a janela e só encerra depois que ela fecha', async () => {
    const { opts, calls, browsers } = setup();
    const done = runApp(opts);
    await tick(30);
    expect(calls.started).toBe(1);
    expect(calls.launched[0]!.args).toContain('--app=http://127.0.0.1:4747');
    expect(calls.launched[0]!.args).toContain('--start-maximized'); // perfil ainda não existe
    expect(calls.closed).toBe(0); // janela aberta: servidor segue
    browsers[0]!.emit('exit', 0);
    const r = await done;
    expect(r).toEqual({ code: 0, owner: true });
    expect(calls.closed).toBe(1);
  });

  it('janela fechada mas uma aba ainda conectada: espera a aba sair', async () => {
    let clients = 1;
    const { opts, calls, browsers } = setup({ clients: () => clients });
    const done = runApp(opts);
    await tick(20);
    browsers[0]!.emit('exit', 0);
    await tick(100);
    expect(calls.closed).toBe(0);
    clients = 0;
    await done;
    expect(calls.closed).toBe(1);
  });

  it('servidor já no ar: só abre a janela e sai sem esperar', async () => {
    const { opts, calls, browsers } = setup({ probes: ['agentorbit'] });
    fs.mkdirSync(opts.windowProfile);
    const r = await runApp(opts);
    expect(r).toEqual({ code: 0, owner: false });
    expect(calls.started).toBe(0);
    expect(calls.launched[0]!.args).not.toContain('--start-maximized');
    expect(browsers[0]!.unrefed).toBe(true);
  });

  it('duas aberturas ao mesmo tempo: quem perde a porta usa o servidor da outra', async () => {
    const { opts, calls } = setup({ probes: ['free', 'agentorbit'], startServer: async () => 'in-use' });
    const r = await runApp(opts);
    expect(r).toEqual({ code: 0, owner: false });
    expect(calls.launched).toHaveLength(1);
  });

  it('porta com outro programa: erro claro, sem servidor nem janela', async () => {
    const { opts, calls } = setup({ probes: ['other'] });
    const r = await runApp(opts);
    expect(r.code).toBe(1);
    expect(r.message).toMatch(/ocupada por outro programa/);
    expect(calls.started + calls.launched.length).toBe(0);
  });

  it('sem navegador ou sem build: erro claro antes de subir qualquer coisa', async () => {
    const a = setup({ findBrowser: () => null });
    expect((await runApp(a.opts)).message).toMatch(/Chrome ou Edge/);
    const b = setup({ uiBuilt: false });
    expect((await runApp(b.opts)).message).toMatch(/npm run build/);
    expect(a.calls.started + b.calls.started).toBe(0);
  });

  it('navegador não abre: desliga o servidor que subiu', async () => {
    const { opts, calls } = setup({ launch: () => fakeBrowser(new Error('ENOENT')) });
    const r = await runApp(opts);
    expect(r.code).toBe(1);
    expect(r.message).toMatch(/ENOENT/);
    expect(calls.closed).toBe(1);
  });

  it('sinal de encerramento com a janela aberta: fecha o servidor', async () => {
    const ctrl = new AbortController();
    const { opts, calls } = setup({ signal: ctrl.signal, clients: () => 1 });
    const done = runApp(opts);
    await tick(20);
    ctrl.abort();
    expect((await done).code).toBe(0);
    expect(calls.closed).toBe(1);
  });
});

// ---------- ícone ----------

describe('ícone', () => {
  it('centro preto (sombra), cantos transparentes', () => {
    const px = renderIcon(32, 2);
    const at = (x: number, y: number) => Array.from(px.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
    expect(at(0, 0)[3]).toBe(0);
    expect(at(31, 31)[3]).toBe(0);
    const c = at(16, 15);
    expect(c[3]).toBe(255);
    expect(Math.max(c[0]!, c[1]!, c[2]!)).toBeLessThan(40);
  });

  it('PNG válido: assinatura, IHDR RGBA e dados que descomprimem no tamanho certo', () => {
    const png = encodePng(16, renderIcon(16, 1));
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(16);
    expect(png[25]).toBe(6);
    const idatLen = png.readUInt32BE(33);
    expect(png.subarray(37, 41).toString('ascii')).toBe('IDAT');
    expect(inflateSync(png.subarray(41, 41 + idatLen)).length).toBe(16 * (16 * 4 + 1));
  });

  it('ICO: diretório consistente, bitmap nos pequenos e PNG no 256', () => {
    const sizes = [16, 32, 256];
    const ico = encodeIco(sizes.map((size) => ({ size, rgba: renderIcon(size, 1) })));
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(sizes.length);
    let end = 6 + 16 * sizes.length;
    sizes.forEach((size, i) => {
      const e = 6 + i * 16;
      expect(ico[e]).toBe(size === 256 ? 0 : size);
      expect(ico.readUInt16LE(e + 6)).toBe(32);
      const len = ico.readUInt32LE(e + 8);
      const off = ico.readUInt32LE(e + 12);
      expect(off).toBe(end);
      end += len;
      if (size === 256) expect(ico.subarray(off, off + 4).toString('hex')).toBe('89504e47');
      else {
        expect(ico.readUInt32LE(off)).toBe(40); // BITMAPINFOHEADER
        expect(ico.readInt32LE(off + 8)).toBe(size * 2);
        expect(len).toBe(40 + size * size * 4 + Math.ceil(size / 32) * 4 * size);
      }
    });
    expect(end).toBe(ico.length);
  });
});
