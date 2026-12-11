// Standalone entry: node company/src/index.js. Reads COMPANY_* from the environment (and the repo .env when present).
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFrom } from './config.js';
import { createCompanyApp } from './app.js';
import { createLocalIssuer } from '../issuer/index.js';
import { localReferenceRequested, localReferenceSettings } from './localReference.js';

try { process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')); } catch { /* no .env: the environment is enough */ }

let config; let local; let settings;
try {
  const localRequested = localReferenceRequested(process.env);
  const issuerPort = process.env.COMPANY_ISSUER_PORT?.trim() || '5453';
  config = configFrom(localRequested ? { ...process.env, COMPANY_ISSUER: `http://127.0.0.1:${issuerPort}`, COMPANY_AGENT_CLIENT_ID: `${(process.env.PAT_AGENT_BASE_URL?.trim() || 'http://127.0.0.1:5450').replace(/\/$/, '')}/client.json`, COMPANY_ALLOW_LOOPBACK: '1' } : process.env);
  if (localRequested) {
    const companyOrigin = `http://127.0.0.1:${config.port}`;
    if (config.bind !== '127.0.0.1' || String(config.port) === issuerPort) throw new Error('the local reference Company must bind explicitly to 127.0.0.1 and not the issuer port');
    if (process.env.COMPANY_ORIGIN && process.env.COMPANY_ORIGIN.trim() !== companyOrigin) throw new Error('COMPANY_ORIGIN must be the loopback URL for COMPANY_PORT');
    if (process.env.COMPANY_ISSUER_ORIGIN && process.env.COMPANY_ISSUER_ORIGIN.trim() !== `http://127.0.0.1:${issuerPort}`) throw new Error('COMPANY_ISSUER_ORIGIN must be the loopback URL for COMPANY_ISSUER_PORT');
    const issuer = `http://127.0.0.1:${issuerPort}`;
    config = { ...config, origin: companyOrigin, issuer };
    settings = localReferenceSettings(process.env, config, issuer);
    config = { ...config, ...settings.overrides };
    local = createLocalIssuer(settings.issuer);
  }
} catch (err) {
  console.error(`company: ${err.message}`);
  process.exit(1);
}

const server = http.createServer(createCompanyApp({ config }));
const issuerServer = local ? http.createServer(local.handler) : null;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  local?.close();
  await Promise.all([server, issuerServer].filter(Boolean).map((listener) => new Promise((resolve) => { listener.closeAllConnections(); listener.close(resolve); })));
}
process.once('SIGINT', () => close().then(() => process.exit(0)));
process.once('SIGTERM', () => close().then(() => process.exit(0)));
if (local) config.isRevokedToken = (jti) => !local.isActiveAccessJti(jti); // Opt-in pair only: external Company policy stays unchanged.
if (issuerServer) issuerServer.listen(settings.issuer.port, config.bind);
for (const listener of [server, issuerServer].filter(Boolean)) listener.once('error', (error) => { console.error(`company: ${error.message}`); process.exit(1); });
server.listen(config.port, config.bind, () => {
  console.log(`company: ${config.origin} listening on ${config.bind}:${config.port}, issuer ${config.issuer}${local ? ' (complete local PAP reference)' : ''}`);
  if (local) console.log(`company issuer: ${config.issuer}; populate PAT_DEMO_COMPANY_ORIGIN=${config.origin} and PAT_DEMO_P1_ISSUER=${config.issuer} for the agent`);
});
