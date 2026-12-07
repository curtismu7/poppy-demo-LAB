// Per-visitor state (rule 13): the workspace id picks one record, so one visitor's sign-in or Reset never touches another's.
// A record holds the delegated key, the chosen Company, the PKCE pair of a sign-in in progress, the token, a bounded step log, and the
// run-observability events of the current run (runObs.js).
// Private keys never leave this module's callers: nothing here is serialised to the browser.
import crypto from 'node:crypto';
import { generateEs256Key } from './jose.js';
import { freshObs } from './runObs.js';

export const MAX_STEPS = 60;

export function createSessions({ max = 500, ttlMs = 60 * 60 * 1000, now = Date.now, onEvict: notifyEvicted = () => {} } = {}) {
  let seqAll = 0;
  const map = new Map(); // id -> record; insertion order = oldest first
  // Expiry, capacity eviction and explicit Reset all release workspace-scoped raw captures through this one path.
  // onEvict is set once by createApp, including for a store injected by a test; repeated captures never replace its cleanup.
  let onEvict = notifyEvicted;
  const remove = (id) => { if (map.delete(id)) onEvict(id); };
  const sweep = () => {
    const t = now();
    for (const [id, v] of map) { if (t - v.at > ttlMs) remove(id); else break; }
    while (map.size > max) remove(map.keys().next().value);
  };
  const fresh = () => ({ at: now(), delegated: generateEs256Key(), sid: `sid-${crypto.randomBytes(16).toString('base64url')}`, config: null, discovery: null, pending: null, token: null, userIds: new Map(), steps: [], obs: freshObs() });
  return {
    get(id) {
      sweep();
      let v = map.get(id);
      if (!v) v = fresh();
      v.at = now();
      map.delete(id); map.set(id, v); sweep();
      return v;
    },
    // seq numbers every step, so a reader can ask for only the steps logged after a mark (/api/state?after=). One counter for every
    // workspace that never goes back, so a mark taken before a reset or an expiry still finds what came after it.
    log(id, step) { const v = this.get(id); seqAll += 1; v.seq = seqAll; v.steps = [...v.steps, { ...step, seq: v.seq, at: new Date(now()).toISOString() }].slice(-MAX_STEPS); return v; },
    // Spec 1.0 section 5.1: the User ID is the agent's own pseudonymous identifier for this person at one Company. It is random,
    // so it contains and derives from nothing about the person (not the login name, not the token's sub), it is stable for the
    // same Company, and the mapping stays here, in the agent. Another Company gets another ID.
    userId(id, companyId) {
      const v = this.get(id);
      let u = v.userIds.get(companyId);
      if (!u) { u = `usr-${crypto.randomBytes(16).toString('base64url')}`; v.userIds.set(companyId, u); }
      return u;
    },
    reset(id) { remove(id); },
    // A bounded read for routes that must not create a session merely to download or cancel one.
    current(id) { sweep(); const t = now(); const value = map.get(id); if (value) { value.at = t; map.delete(id); map.set(id, value); sweep(); } return map.get(id); },
    onEvict(fn) { onEvict = typeof fn === 'function' ? fn : () => {}; },
    size() { return map.size; },
  };
}
