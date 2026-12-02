// Hook do Claude Code para o AgentOrbit. Roda async, uma vez por evento.
// Regras: só módulos nativos; nunca escreve em stdout/stderr; sempre sai com 0.
// Lê o payload, filtra pela allowlist (sanitize.mjs) e envia ao servidor local;
// se não der, grava no spool para o servidor ler depois.

const ts = Date.now();
process.stdout.write = () => true;
process.stderr.write = () => true;
process.on('uncaughtException', () => process.exit(0));
process.on('unhandledRejection', () => process.exit(0));
setTimeout(() => process.exit(0), 1500).unref();

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Import dinâmico: imports estáticos rodam antes do silenciamento acima, e um
// erro ao carregar o módulo sairia com código 1 e mensagem no stderr.
/** @type {typeof import('./sanitize.mjs')} */
let sanitize;

const MAX_STDIN = 32 * 1024 * 1024;
const SEND_TIMEOUT_MS = 300;
const DEFAULT_PORT = 4747;
const DEFAULT_SPOOL_MAX = 20000;
const SPOOL_NAME = /^\d{13}-.+\.json$/;

/** @returns {Promise<string | null>} */
function readStdin() {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    process.stdin.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_STDIN) {
        chunks.length = 0;
        resolve(null);
        process.stdin.destroy();
        return;
      }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(null));
  });
}

/** @param {string} home */
function readConfig(home) {
  let port = DEFAULT_PORT;
  let strict = false;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    if (cfg && typeof cfg === 'object') {
      if (Number.isInteger(cfg.port) && cfg.port > 0 && cfg.port < 65536) port = cfg.port;
      if (cfg.strict === true) strict = true;
    }
  } catch {
    // ausente ou inválida: padrões
  }
  const envPort = Number(process.env.AGENTORBIT_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) port = envPort;
  return { port, strict };
}

/**
 * Lê o `model:` do frontmatter (primeiros 4 KB, só o bloco entre os dois `---`).
 * @param {string} file
 * @param {string} [wantName] se informado, exige `name: <wantName>`
 * @returns {{ model: string | undefined } | null}
 */
function readFrontmatter(file, wantName) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    const lines = buf.toString('utf8', 0, n).split(/\r?\n/);
    if (lines[0]?.trim() !== '---') return null;
    let name;
    let model;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (line.trim() === '---') {
        if (wantName !== undefined && name !== wantName) return null;
        return { model };
      }
      const m = /^(name|model)\s*:\s*(.*)$/.exec(line);
      if (!m) continue;
      const value = (m[2] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
      if (m[1] === 'name') name = value;
      else model = value;
    }
    return null; // bloco não fechado nos 4 KB
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignora
      }
    }
  }
}

/**
 * @param {string} agentType
 * @param {unknown} cwd
 * @returns {string | undefined}
 */
function modelFromFrontmatter(agentType, cwd) {
  try {
    const claudeHome = process.env.AGENTORBIT_CLAUDE_HOME || path.join(os.homedir(), '.claude');
    /** @type {string[]} */
    const dirs = [];
    if (typeof cwd === 'string' && cwd.trim()) dirs.push(path.join(cwd, '.claude', 'agents'));
    dirs.push(path.join(claudeHome, 'agents'));
    const pick = (/** @type {{ model: string | undefined } | null} */ fm) => {
      const model = fm ? sanitize.cleanId(fm.model) : undefined;
      return model && model !== 'inherit' ? model : undefined;
    };
    const safeName = /^[A-Za-z0-9_.-]+$/.test(agentType) && !agentType.includes('..');
    let found = false;
    if (safeName) {
      for (const dir of dirs) {
        const file = path.join(dir, `${agentType}.md`);
        if (!fs.existsSync(file)) continue;
        const fm = readFrontmatter(file);
        if (fm) {
          found = true;
          const model = pick(fm);
          if (model) return model;
          break;
        }
      }
    }
    if (found) return undefined;
    let scanned = 0;
    for (const dir of dirs) {
      let names;
      try {
        names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'));
      } catch {
        continue;
      }
      for (const f of names) {
        if (++scanned > 200) return undefined;
        const fm = readFrontmatter(path.join(dir, f), agentType);
        if (fm) return pick(fm);
      }
    }
  } catch {
    // ignora
  }
  return undefined;
}

/**
 * @param {number} port
 * @param {string} body
 * @returns {Promise<boolean>}
 */
function send(port, body) {
  return new Promise((resolve) => {
    let done = false;
    /** @type {http.ClientRequest | undefined} */
    let req;
    const finish = (/** @type {boolean} */ ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!ok) req?.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), SEND_TIMEOUT_MS);
    try {
      req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/ingest',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-agentorbit': '1',
            'content-length': Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          finish(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
        },
      );
      req.on('error', () => finish(false));
      req.end(body);
    } catch {
      finish(false);
    }
  });
}

/**
 * @param {string} home
 * @param {string} uid
 * @param {string} body
 */
function spool(home, uid, body) {
  const dir = path.join(home, 'spool');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-${uid}`);
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, path.join(dir, `${String(ts).padStart(13, '0')}-${uid}.json`));
  try {
    const max = Number(process.env.AGENTORBIT_SPOOL_MAX) || DEFAULT_SPOOL_MAX;
    const names = fs.readdirSync(dir);
    const files = names.filter((n) => SPOOL_NAME.test(n)).sort();
    for (const n of files.slice(0, Math.max(0, files.length - max))) {
      try {
        fs.unlinkSync(path.join(dir, n));
      } catch {
        // ignora
      }
    }
    const now = Date.now();
    for (const n of names) {
      if (!n.startsWith('.tmp-')) continue;
      try {
        const file = path.join(dir, n);
        if (now - fs.statSync(file).mtimeMs > 60_000) fs.unlinkSync(file);
      } catch {
        // ignora
      }
    }
  } catch {
    // ignora
  }
}

async function main() {
  sanitize = await import('./sanitize.mjs');
  const home = process.env.AGENTORBIT_HOME || path.join(os.homedir(), '.agentorbit');
  const { port, strict } = readConfig(home);
  const raw = await readStdin();
  if (raw === null) return;
  /** @type {unknown} */
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  const uid = crypto.randomUUID();
  const ev = sanitize.extractEvent(payload, { uid, ts, strict });
  if (!ev) return;
  if (ev.kind === 'subagent_start' && ev.agentType && !ev.model) {
    const cwd = /** @type {Record<string, unknown>} */ (payload).cwd;
    const model = modelFromFrontmatter(ev.agentType, cwd);
    if (model) {
      ev.model = model;
      ev.modelSource = 'frontmatter';
    }
  }
  const body = JSON.stringify(ev);
  if (await send(port, body)) return;
  spool(home, uid, body);
}

try {
  await main();
} catch {
  // nunca falha
}
process.exit(0);
