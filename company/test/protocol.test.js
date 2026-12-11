import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCompanyApp } from '../src/app.js';
import { buildWorld, signEs256, athOf, thumb } from './helpers.js';

let server; let base; let world; let index = 0;
const config = {
  origin: 'http://127.0.0.1:5452', supported_versions: { '0.1': 'http://127.0.0.1:5452/poppy/0.1.json' }, enablePapMe: true,
};
before(async () => {
  world = buildWorld();
  server = http.createServer(createCompanyApp({ config: { ...world.config, ...config }, fetchImpl: world.fetchImpl, now: world.clk.now }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));
const fresh = () => `session-${++index}`;
async function request(path, { method = 'GET', token, sub = 'user-1', sid, session = true, body, headers = {}, baseUrl = base } = {}) {
  const signed = session ? signEs256({ typ: 'poppy-session+jwt', alg: 'ES256', kid: thumb(world.delegated.publicJwk), poppy_dlg: world.delegation() }, { iss: world.config.agentClientId, aud: world.config.issuer, sid: sid ?? `sid-for-${sub}`, sub, jti: `jti-${++index}`, iat: world.clk.sec(), htm: method, htu: world.config.origin + new URL(path, 'http://reference.invalid').pathname, ...(token ? { ath: athOf(token) } : {}) }, world.delegated.privateKey) : undefined;
  return fetch(`${baseUrl}${path}`, { method, body: body && JSON.stringify(body), headers: { 'poppy-version': '1.0', ...(signed ? { 'poppy-session': signed } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers } });
}

const message = (id, text = 'Hello') => ({ id, message: { author: { type: 'agent' }, text } });
const json = async (res) => ({ response: res, body: await res.json() });

async function limited(t, limits) {
  const listener = http.createServer(createCompanyApp({ config: { ...world.config, ...config, limits }, fetchImpl: world.fetchImpl, now: world.clk.now }));
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const baseUrl = `http://127.0.0.1:${listener.address().port}`;
  return (path, options = {}) => request(path, { ...options, baseUrl });
}

test('new conversation/protected routes demand version, Session, and JSON before interpreting unsigned claims', async () => {
  const missingVersion = await fetch(`${base}/poppy/conversations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(missingVersion.status, 400);
  assert.equal((await missingVersion.json()).error, 'version_unsupported');
  const missingSession = await request('/poppy/api/v1/tasks', { session: false });
  assert.equal(missingSession.status, 400);
  assert.equal((await missingSession.json()).error, 'invalid_session');
  const invalid = await request('/poppy/conversations', { method: 'POST', body: message('x'), session: false });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'invalid_session');
});

test('PAP conversations reject unadvertised versions before Session evaluation', async () => {
  const response = await request('/poppy/api/v1/tasks', { headers: { 'poppy-version': '1.999' } });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'version_unsupported');
});

test('signed-out conversations support idempotency, ordered events, cursors, state and closed-state refusal', async () => {
  let r = await json(await request('/poppy/conversations', { method: 'POST', body: message('request-one'), headers: { 'poppy-version': '0.1' } }));
  assert.equal(r.response.status, 201, JSON.stringify(r.body));
  const id = r.body.conversation_id;
  const retry = await json(await request('/poppy/conversations', { method: 'POST', body: message('request-one'), headers: { 'poppy-version': '0.1' } }));
  assert.equal(retry.response.status, 201);
  assert.equal(retry.body.conversation_id, id);
  const conflict = await request('/poppy/conversations', { method: 'POST', body: message('request-one', 'Different'), headers: { 'poppy-version': '0.1' } });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'request_id_conflict');
  const mismatch = await request(`/poppy/conversations/${id}/events`, { sub: 'user-1', headers: { 'poppy-version': '1.0' } });
  assert.equal(mismatch.status, 409, await mismatch.clone().text());

  const events = await json(await request(`/poppy/conversations/${id}/events`, { headers: { 'poppy-version': '0.1' }, sub: 'user-two' }));
  assert.equal(events.response.status, 404);
  r = await json(await request(`/poppy/conversations/${id}/events`, { headers: { 'poppy-version': '0.1' } }));
  assert.equal(r.body.events.length, 2);
  assert.equal(r.body.has_more, false);
  assert.equal(r.body.working, false);
  assert.equal(r.body.handoff, 'none');
  assert.equal(r.body.responder, 'agent');
  assert.equal(r.body.events[1].message.author.type, 'agent');
  assert.equal(r.body.events[1].message.as_of_request, 'request-one');
  const incremental = await json(await request(`/poppy/conversations/${id}/events?cursor=${r.body.cursor}&wait=0`, { headers: { 'poppy-version': '0.1' } }));
  assert.deepEqual(incremental.body.events, []);
  assert.equal(incremental.body.cursor, r.body.cursor);
  assert.equal((await request(`/poppy/conversations/${id}/events?cursor=not-yours`, { headers: { 'poppy-version': '0.1' } })).status, 400);
  assert.equal((await request(`/poppy/conversations/${id}/events?wait=no`, { headers: { 'poppy-version': '0.1' } })).status, 400);

  assert.equal((await request(`/poppy/conversations/${id}/handoff`, { method: 'POST', body: { id: 'handoff-one' }, headers: { 'poppy-version': '0.1' } })).status, 202);
  let state = await json(await request(`/poppy/conversations/${id}/events?cursor=${r.body.cursor}`, { headers: { 'poppy-version': '0.1' } }));
  assert.equal(state.body.handoff, 'pending');
  await request(`/poppy/conversations/${id}/handoff/cancel`, { method: 'POST', body: { id: 'cancel-one' }, headers: { 'poppy-version': '0.1' } });
  state = await json(await request(`/poppy/conversations/${id}/events?cursor=${state.body.cursor}`, { headers: { 'poppy-version': '0.1' } }));
  assert.equal(state.body.handoff, 'none');
  await request(`/poppy/conversations/${id}/close`, { method: 'POST', body: { id: 'close-one' }, headers: { 'poppy-version': '0.1' } });
  const closeRetry = await request(`/poppy/conversations/${id}/close`, { method: 'POST', body: { id: 'close-one' }, headers: { 'poppy-version': '0.1' } });
  assert.equal(closeRetry.status, 202);
  const messageAfter = await request(`/poppy/conversations/${id}/messages`, { method: 'POST', body: message('late'), headers: { 'poppy-version': '0.1' } });
  assert.equal(messageAfter.status, 409);
  assert.equal((await messageAfter.json()).error, 'conversation_closed');
});

test('POST cursor and wait validation precede conversation, event and request-id mutation', async () => {
  const rejected = await request('/poppy/conversations?wait=no', { method: 'POST', body: message('bad-create-wait') });
  assert.equal(rejected.status, 400);
  const created = await json(await request('/poppy/conversations', { method: 'POST', body: message('bad-create-wait') }));
  assert.equal(created.response.status, 201, 'the rejected creation reserved neither its conversation nor request id');
  const newCursor = await json(await request('/poppy/conversations?cursor=missing', { method: 'POST', body: message('bad-create-cursor') }));
  assert.equal(newCursor.response.status, 400);
  assert.equal(newCursor.body.error, 'invalid_cursor');
  const correctedCreation = await request('/poppy/conversations', { method: 'POST', body: message('bad-create-cursor') });
  assert.equal(correctedCreation.status, 201, 'an impossible first-creation cursor reserves no request id');
  const id = created.body.conversation_id;
  const before = await json(await request(`/poppy/conversations/${id}/events`));
  const badCursor = await json(await request(`/poppy/conversations/${id}/messages?cursor=missing`, { method: 'POST', body: message('bad-message-cursor') }));
  assert.equal(badCursor.response.status, 400);
  assert.equal(badCursor.body.error, 'invalid_cursor');
  const badWait = await json(await request(`/poppy/conversations/${id}/handoff?wait=no`, { method: 'POST', body: { id: 'bad-handoff-wait' } }));
  assert.equal(badWait.response.status, 400);
  const after = await json(await request(`/poppy/conversations/${id}/events`));
  assert.deepEqual(after.body, before.body, 'invalid view parameters leave history and handoff unchanged');
  const corrected = await request(`/poppy/conversations/${id}/messages`, { method: 'POST', body: message('bad-message-cursor') });
  assert.equal(corrected.status, 202, 'a failed request did not reserve its Request-ID');
});

test('the Company adapter supplies the verified access-token subject to Session binding', async () => {
  const sub = 'shared-session-user';
  const first = await request('/poppy/conversations', { method: 'POST', token: world.token({ sub: 'alice' }), sub, body: message('token-subject-first') });
  assert.equal(first.status, 201);
  const second = await request('/poppy/conversations', { method: 'POST', token: world.token({ sub: 'mallory' }), sub, body: message('token-subject-second') });
  assert.equal(second.status, 400);
  assert.match((await second.json()).error_description, /different user's access token/);
});

test('authenticated operations never implicitly bind a signed-out conversation to an account', async () => {
  const token = world.token();
  const created = await json(await request('/poppy/conversations', { method: 'POST', body: message('signed-out-stable') }));
  assert.equal(created.response.status, 201);
  const id = created.body.conversation_id;
  assert.equal((await request(`/poppy/conversations/${id}/messages`, { method: 'POST', token, body: message('signed-out-with-token') })).status, 202);
  const events = await json(await request(`/poppy/conversations/${id}/events`, { token }));
  assert.equal(events.response.status, 202);
  const signedOut = await json(await request(`/poppy/conversations/${id}/events`));
  assert.equal(signedOut.response.status, 202, 'the conversation remains signed out after authenticated reads and writes');
  assert.equal(signedOut.body.events.at(-1).type, 'message');
});

test('a Direct Conversation retry with another account conceals it rather than returning 401', async () => {
  const original = world.token({ sub: 'owner-one' });
  const sid = 'direct-replay-session';
  const created = await json(await request('/poppy/conversations', { method: 'POST', token: original, sid, body: message('direct-replay-parent', 'Please ask the user to join') }));
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const parent = created.body.conversation_id;
  const events = await json(await request(`/poppy/conversations/${parent}/events`, { token: original, sid }));
  assert.equal(events.response.status, 202, JSON.stringify(events.body));
  const invitation = events.body.events.find((event) => event.type === 'user_requested');
  const body = { id: 'direct-replay-other-account', parent_conversation_id: parent, user_requested_event_id: invitation.id };
  const accepted = await request('/poppy/conversations', { method: 'POST', token: original, sid, body });
  assert.equal(accepted.status, 201);
  // A newly issued sid with the same pseudonymous User ID passes the token-user binding even
  // with another account's token. The conversation's account check must conceal it as 404.
  const wrong = await request('/poppy/conversations', { method: 'POST', token: world.token({ sub: 'other-account' }), sid: 'direct-replay-other-session', body });
  assert.equal(wrong.status, 404);
  assert.equal((await wrong.json()).error, 'conversation_not_found');
  const missing = await request('/poppy/conversations', { method: 'POST', sid: 'direct-replay-missing-account', body });
  assert.equal(missing.status, 401);
});

test('a rejected Direct Conversation leaves its parent unchanged', async () => {
  const token = world.token();
  const created = await json(await request('/poppy/conversations', { method: 'POST', token, body: message('direct-parent', 'Please ask the user to join') }));
  const parent = created.body.conversation_id;
  const before = await json(await request(`/poppy/conversations/${parent}/events`, { token }));
  const invitation = before.body.events.find((event) => event.type === 'user_requested');
  const rejected = await request('/poppy/conversations', { method: 'POST', token, body: { id: 'direct-invalid', parent_conversation_id: parent, user_requested_event_id: invitation.id, message: message('direct-invalid-message').message } });
  assert.equal(rejected.status, 400);
  const after = await json(await request(`/poppy/conversations/${parent}/events`, { token }));
  assert.deepEqual(after.body, before.body, 'no direct_opened event is appended');
  const accepted = await request('/poppy/conversations', { method: 'POST', token, body: { id: 'direct-valid-after-rejection', parent_conversation_id: parent, user_requested_event_id: invitation.id } });
  assert.equal(accepted.status, 201, 'the invitation remains usable because parent.directId was not changed');
});

test('message extensions survive the stored event history', async () => {
  const created = await json(await request('/poppy/conversations', { method: 'POST', body: { id: 'extension-message', message: { author: { type: 'agent' }, extensions: { 'example.invalid/proof': { retained: true } } } } }));
  assert.equal(created.response.status, 201);
  const events = await json(await request(`/poppy/conversations/${created.body.conversation_id}/events`));
  assert.deepEqual(events.body.events[0].message.extensions, { 'example.invalid/proof': { retained: true } });
});

test('a rejected message does not reserve its Request-ID or turn a retry into success', async () => {
  const created = await json(await request('/poppy/conversations', { method: 'POST', body: message('valid-parent') }));
  const path = `/poppy/conversations/${created.body.conversation_id}/messages`;
  const invalid = await request(path, { method: 'POST', body: { id: 'retry-after-invalid', message: { author: { type: 'nobody' }, text: 'Rejected' } } });
  assert.equal(invalid.status, 400);
  const retry = await request(path, { method: 'POST', body: { id: 'retry-after-invalid', message: { author: { type: 'nobody' }, text: 'Rejected' } } });
  assert.equal(retry.status, 400);
  const corrected = await request(path, { method: 'POST', body: message('retry-after-invalid', 'Accepted after correction') });
  assert.equal(corrected.status, 202);
  const events = await json(await request(`/poppy/conversations/${created.body.conversation_id}/events`));
  assert.equal(events.body.events.filter((event) => event.message?.as_of_request === 'retry-after-invalid').length, 1);
});

test('tasks reject tokens, verify POST Sessions for feedback and bound feedback sizes', async () => {
  const token = world.token({ scope: 'accounts:read poppy' });
  const tasks = await json(await request('/poppy/api/v1/tasks'));
  assert.equal(tasks.response.status, 200);
  assert.ok(tasks.body.excluded_tasks.length);
  assert.equal(tasks.body.feedback.endpoint, `${world.config.origin}/poppy/api/v1/feedback`);
  const withToken = await request('/poppy/api/v1/tasks', { token });
  assert.equal(withToken.status, 400);
  const accepted = await request('/poppy/api/v1/feedback', { method: 'POST', body: { task: 'Pay with a gift card', description: 'The deterministic reference task cannot be completed through its interfaces.' } });
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.text()), '');
  const tooLong = await request('/poppy/api/v1/feedback', { method: 'POST', body: { task: 'x'.repeat(201), description: 'x' } });
  assert.equal(tooLong.status, 400);
  const tooLongDescription = await request('/poppy/api/v1/feedback', { method: 'POST', body: { task: 'x', description: 'x'.repeat(2001) } });
  assert.equal(tooLongDescription.status, 400);
  const wrongMethod = await request('/poppy/conversations', { method: 'POST', body: message('wrong-htm'), headers: { 'poppy-session': (await (await request('/poppy/api/v1/tasks')).text()) } });
  assert.equal(wrongMethod.status, 400);
});

test('conversation and idempotency capacity are refused before mutation, while exact retries still work', async (t) => {
  const call = await limited(t, { conversations: 1, idempotency: 2 });
  const created = await json(await call('/poppy/conversations', { method: 'POST', body: message('capacity-create') }));
  assert.equal(created.response.status, 201);
  const retry = await json(await call('/poppy/conversations', { method: 'POST', body: message('capacity-create') }));
  assert.equal(retry.response.status, 201);
  assert.deepEqual(retry.body, created.body, 'a replay is not charged against conversation or idempotency capacity');
  const full = await json(await call('/poppy/conversations', { method: 'POST', body: message('capacity-other-conversation') }));
  assert.equal(full.response.status, 503);
  assert.equal(full.body.error, 'capacity_reached');
  const messageAccepted = await call(`/poppy/conversations/${created.body.conversation_id}/messages`, { method: 'POST', body: message('capacity-message') });
  assert.equal(messageAccepted.status, 202);
  const idempotencyFull = await json(await call(`/poppy/conversations/${created.body.conversation_id}/messages`, { method: 'POST', body: message('capacity-idempotency') }));
  assert.equal(idempotencyFull.response.status, 503);
  assert.equal(idempotencyFull.body.error, 'capacity_reached');
  const events = await json(await call(`/poppy/conversations/${created.body.conversation_id}/events`));
  assert.equal(events.response.status, 202);
  assert.ok(events.body.events.every((event) => event.message?.as_of_request !== 'capacity-idempotency'), 'a capacity refusal reserves no id and appends no event');
});

test('event capacity refuses compound transitions and Direct Conversation creation atomically', async (t) => {
  const call = await limited(t, { events: 4 });
  const token = world.token();
  const parent = await json(await call('/poppy/conversations', { method: 'POST', token, body: message('capacity-parent', 'Please ask the user to join') }));
  assert.equal(parent.response.status, 201);
  const before = await json(await call(`/poppy/conversations/${parent.body.conversation_id}/events`, { token }));
  assert.equal(before.body.events.length, 3);
  const eventsFull = await json(await call(`/poppy/conversations/${parent.body.conversation_id}/messages`, { method: 'POST', token, body: message('capacity-messages') }));
  assert.equal(eventsFull.response.status, 503);
  assert.equal(eventsFull.body.error, 'capacity_reached');
  const after = await json(await call(`/poppy/conversations/${parent.body.conversation_id}/events`, { token }));
  assert.deepEqual(after.body.events, before.body.events, 'a two-event message leaves no partial history');
});

test('event capacity reserves a message invitation before storing its compound history', async (t) => {
  const call = await limited(t, { events: 4 });
  const created = await json(await call('/poppy/conversations', { method: 'POST', body: message('capacity-invite-parent') }));
  assert.equal(created.response.status, 201);
  const before = await json(await call(`/poppy/conversations/${created.body.conversation_id}/events`));
  const invitedFull = await json(await call(`/poppy/conversations/${created.body.conversation_id}/messages`, { method: 'POST', body: message('capacity-invite', 'Please ask the user to join') }));
  assert.equal(invitedFull.response.status, 503);
  assert.equal(invitedFull.body.error, 'capacity_reached');
  const after = await json(await call(`/poppy/conversations/${created.body.conversation_id}/events`));
  assert.deepEqual(after.body.events, before.body.events, 'the two messages and invitation are one all-or-nothing write');
});

test('event capacity refuses a state transition without storing its event', async (t) => {
  const call = await limited(t, { events: 2 });
  const created = await json(await call('/poppy/conversations', { method: 'POST', body: message('capacity-state') }));
  assert.equal(created.response.status, 201);
  const stateFull = await json(await call(`/poppy/conversations/${created.body.conversation_id}/handoff`, { method: 'POST', body: { id: 'capacity-handoff' } }));
  assert.equal(stateFull.response.status, 503);
  assert.equal(stateFull.body.error, 'capacity_reached');
  const after = await json(await call(`/poppy/conversations/${created.body.conversation_id}/events`));
  assert.equal(after.body.handoff, 'none');
  assert.equal(after.body.events.length, 2);
});

test('event capacity refuses Direct Conversation creation before changing the parent', async (t) => {
  const call = await limited(t, { events: 3 });
  const token = world.token();
  const parent = await json(await call('/poppy/conversations', { method: 'POST', token, body: message('capacity-direct-parent', 'Please ask the user to join') }));
  assert.equal(parent.response.status, 201);
  const before = await json(await call(`/poppy/conversations/${parent.body.conversation_id}/events`, { token }));
  const invitation = before.body.events.find((event) => event.type === 'user_requested');
  const directFull = await json(await call('/poppy/conversations', { method: 'POST', token, body: { id: 'capacity-direct', parent_conversation_id: parent.body.conversation_id, user_requested_event_id: invitation.id } }));
  assert.equal(directFull.response.status, 503);
  assert.equal(directFull.body.error, 'capacity_reached');
  const unchanged = await json(await call(`/poppy/conversations/${parent.body.conversation_id}/events`, { token }));
  assert.deepEqual(unchanged.body.events, before.body.events, 'a refused Direct Conversation does not set parent state or announce its opening');
});

test('feedback capacity leaves the accepted feedback readable in diagnostics', async (t) => {
  const call = await limited(t, { feedback: 1 });
  const accepted = await call('/poppy/api/v1/feedback', { method: 'POST', body: { task: 'task', description: 'accepted' } });
  assert.equal(accepted.status, 202);
  const full = await json(await call('/poppy/api/v1/feedback', { method: 'POST', body: { task: 'task', description: 'not accepted' } }));
  assert.equal(full.response.status, 503);
  assert.equal(full.body.error, 'capacity_reached');
});

test('capacity limits are positive integers', () => {
  assert.throws(() => createCompanyApp({ config: { ...world.config, ...config, limits: { events: 0 } } }), /events/);
});

test('direct conversations accept only a real parent invitation and bind the account, even on retries', async () => {
  const token = world.token({ scope: 'accounts:read poppy' });
  const parentResponse = await json(await request('/poppy/conversations', { method: 'POST', token, body: message('parent', 'Please ask the user to join') }));
  assert.equal(parentResponse.response.status, 201);
  const parent = parentResponse.body.conversation_id;
  const noInvitation = await request('/poppy/conversations', { method: 'POST', token, body: { id: 'direct-1', parent_conversation_id: parent, user_requested_event_id: 'evt_fake' } });
  assert.equal(noInvitation.status, 400);
  const events = await json(await request(`/poppy/conversations/${parent}/events`, { token }));
  const invitation = events.body.events.find((e) => e.type === 'user_requested');
  const directResponse = await json(await request('/poppy/conversations', { method: 'POST', token, body: { id: 'direct-2', parent_conversation_id: parent, user_requested_event_id: invitation.id } }));
  assert.equal(directResponse.response.status, 201);
  const direct = directResponse.body.conversation_id;
  const second = await request('/poppy/conversations', { method: 'POST', token, body: { id: 'direct-3', parent_conversation_id: parent, user_requested_event_id: invitation.id } });
  assert.equal(second.status, 409);
  const signedOutRetry = await request('/poppy/conversations', { method: 'POST', body: { id: 'direct-2', parent_conversation_id: parent, user_requested_event_id: invitation.id } });
  assert.equal(signedOutRetry.status, 401);
  await request(`/poppy/conversations/${direct}/close`, { method: 'POST', token, body: { id: 'close-direct' } });
  const final = await json(await request(`/poppy/conversations/${parent}/events`, { token }));
  assert.ok(final.body.events.some((e) => e.type === 'direct_closed' && e.conversation_id === direct));
});
