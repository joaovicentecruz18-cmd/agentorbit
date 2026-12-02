// Sondagem do servidor local: diz se a porta tem o AgentOrbit, outro programa ou nada.
import http from 'node:http';

export type ProbeResult = 'agentorbit' | 'other' | 'free';

export async function probe(port: number): Promise<ProbeResult> {
  return new Promise((done) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          done((JSON.parse(body) as { app?: unknown }).app === 'agentorbit' ? 'agentorbit' : 'other');
        } catch {
          done('other');
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      done('other');
    });
    req.on('error', (err) => done((err as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'free' : 'other'));
  });
}

export function ping(port: number): Promise<boolean> {
  return new Promise((done) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 300 }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(false));
  });
}
