// The optional bundled Company + issuer. No tenant, stored identity or external HTTP is needed.
import { isLoopbackHost } from './config.js';

export function localReferenceRequested(env) {
  const value = env.COMPANY_LOCAL_REFERENCE;
  if (typeof value === 'string' && !['', '1'].includes(value.trim())) throw new Error('COMPANY_LOCAL_REFERENCE must be unset or 1');
  return typeof value === 'string' && value.trim() === '1';
}

export function localReferenceSettings(env, company, issuer) {
  const portText = env.COMPANY_ISSUER_PORT?.trim() || '5453';
  const issuerPort = /^\d+$/.test(portText) ? Number(portText) : NaN;
  if (!(issuerPort >= 5450 && issuerPort <= 5499)) throw new Error('COMPANY_ISSUER_PORT must be a number from 5450 to 5499');
  const agentBase = (env.PAT_AGENT_BASE_URL?.trim() || 'http://127.0.0.1:5450').replace(/\/$/, '');
  let agent;
  try { agent = new URL(agentBase); } catch { throw new Error('PAT_AGENT_BASE_URL must be an HTTP loopback origin for the local reference'); }
  if (agent.protocol !== 'http:' || !isLoopbackHost(agent.hostname) || agent.origin !== agentBase) throw new Error('PAT_AGENT_BASE_URL must be an HTTP loopback bare origin for the local reference');
  const agentClientId = `${agentBase}/client.json`;
  const versionDocument = `${company.origin}/.well-known/poppy.json`;
  return {
    overrides: {
      issuerJwksUri: `${issuer}/jwks`, audience: company.origin, agentJwksUri: `${agentBase}/jwks.json`, agentClientId,
      allowLocalEs256: true, discoverAgentKeys: true, enablePapResources: true, enablePapMe: true,
      supported_versions: { '1.0': versionDocument },
    },
    issuer: {
      origin: issuer, port: issuerPort, agentClientId, agentRedirectUri: `${agentBase}/cb`, audience: company.origin,
      resources: [company.origin], protectedResources: [company.origin], supportedScopes: ['accounts:read'],
    },
  };
}
