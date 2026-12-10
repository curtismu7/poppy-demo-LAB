// Synchronous execution permission for in-flight flows. React may render a new mode after a held network reply resumes,
// so mode selection changes this reference before any state update or awaited mode request. Revocation advances the
// epoch: a Real → Mock → Real round-trip cannot revive work started under the previous permission.
export function createModePermission() {
  let permit = null;
  let revision = 0;
  return {
    confirm(next) {
      revision += 1;
      permit = next === "real" || next === "mock" ? { source: next, epoch: revision } : null;
    },
    revoke() { revision += 1; permit = null; },
    permits(next) { return permit?.source === next; },
    capture(next) { return permit?.source === next ? { source: next, epoch: permit.epoch } : null; },
    permitsEpoch(token) { return Boolean(token) && permit?.source === token.source && permit.epoch === token.epoch; },
    get current() { return permit?.source ?? null; },
  };
}
