// The in-memory PAP resource surface. All replies are deterministic reference-Company data, never model output or a claimed human.
import crypto from 'node:crypto';
import { CompanyError } from './jws.js';

const ID = /^[A-Za-z0-9_-]{1,256}$/;
const json = (o) => JSON.stringify(o);
const hash = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (message) => new CompanyError(400, 'invalid_request', message);
const notFound = () => new CompanyError(404, 'conversation_not_found', 'conversation was not found for this owner');
const DEFAULT_LIMITS = Object.freeze({ conversations: 128, events: 512, idempotency: 2048, feedback: 128 });

export function createProtocol({ config, papEnabled = false, access, sessions }) {
  const supplied = config.limits ?? {};
  if (!object(supplied)) throw new TypeError('capacity limits must be an object');
  const limits = Object.fromEntries(Object.entries(DEFAULT_LIMITS).map(([key, fallback]) => {
    const value = supplied[key] ?? fallback;
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${key} capacity limit must be a positive integer`);
    return [key, value];
  }));
  const conversations = new Map();
  const requests = new Map(); // Owner's request ids are independent of individual conversations.
  const feedback = [];
  let sequence = 0;
  const id = (prefix) => `${prefix}_${(++sequence).toString(36)}${crypto.randomBytes(8).toString('base64url')}`;
  const at = () => new Date().toISOString();
  const apiRoot = '/poppy/api/v1';
  const capacity = () => new CompanyError(503, 'capacity_reached', 'the deterministic local reference storage is full; reset this disposable Company before adding new state');
  const room = (count, limit, needed = 1) => { if (count + needed > limit) throw capacity(); };

  function message(input, requestId) {
    if (!object(input) || !object(input.author) || !['agent', 'human'].includes(input.author.type)) throw bad('message.author.type must be agent or human');
    if (!['text', 'data', 'context', 'extensions'].some((key) => input[key] !== undefined)) throw bad('message has no content');
    if (input.text !== undefined && (typeof input.text !== 'string' || input.text.length > 64_000)) throw bad('message.text must be a string of at most 64000 characters');
    for (const key of ['data', 'context', 'extensions']) if (input[key] !== undefined && !object(input[key])) throw bad(`message.${key} must be an object`);
    return { id: requestId, role: 'user', author: { type: input.author.type }, ...(input.text === undefined ? {} : { text: input.text }), ...(input.data === undefined ? {} : { data: input.data }), ...(input.context === undefined ? {} : { context: input.context }), ...(input.extensions === undefined ? {} : { extensions: input.extensions }) };
  }
  function event(c, type, fields = {}) {
    const e = { id: id('evt'), type, created_at: at(), ...fields };
    c.events.push(e);
    return e;
  }
  function stateEvent(c) { event(c, 'state', { handoff: c.handoff, responder: c.responder, closed: c.closed }); }
  function cursorPosition(c, url) {
    const cursor = url.searchParams.get('cursor');
    if (cursor === null) return 0;
    const start = c.events.findIndex((e) => e.id === cursor) + 1;
    if (!start) throw new CompanyError(400, 'invalid_cursor', 'cursor does not belong to this conversation');
    return start;
  }
  function validateView(c, url) {
    const wait = url.searchParams.get('wait');
    if (wait !== null && !/^\d+$/.test(wait)) throw bad('wait must be a whole number of seconds');
    if (c) cursorPosition(c, url);
  }
  const view = (c, url) => {
    validateView(c, url);
    const cursor = url.searchParams.get('cursor');
    const start = cursorPosition(c, url);
    // Request-proof caps bound one stored event, not an unbounded accumulated history.
    // Keep the usual short-history response intact. A 96 KiB event budget leaves envelope room,
    // and one large legal event is still returned so every history can be read page by page.
    let bytes = 0;
    const all = c.events.slice(start);
    const end = all.findIndex((event, index) => (bytes += Buffer.byteLength(json(event))) > 96 * 1024 && index > 0);
    const events = all.slice(0, end === -1 ? all.length : end);
    return { conversation_id: c.id, events, cursor: events.at(-1)?.id ?? cursor, has_more: start + events.length < c.events.length, working: false, handoff: c.handoff, responder: c.responder, closed: c.closed };
  }
  function eventMessage(c, input, requestId) {
    const content = message(input, requestId); // callers reserve the two-event write before invoking this append
    event(c, 'message', { message: content });
    event(c, 'message', { message: { id: c.id.startsWith('dir_') ? `msg_${requestId}` : id('msg'), role: 'company', author: { type: 'agent', name: 'Reference Company deterministic agent' }, as_of_request: requestId, text: c.id.startsWith('dir_') ? 'The reference Company received the User’s message for this direct conversation. No human has joined.' : 'This deterministic reference Company received the message. Use the account and task endpoints to exercise their protocol behavior.' } });
  }
  function publicMe(verified, token) {
    return { ...verified, ...(token ? { person: { display_name: 'PAP local example user', account_reference: token.accountId } } : { person: null }) };
  }

  return {
    get feedback() { return feedback.map((f) => ({ ...f })); },
    tasks: () => ({ excluded_tasks: [{ task: 'Send a wire transfer', alternative: { instructions: 'This reference Company intentionally provides no wire-transfer interface.' } }, { task: 'Close an account' }], feedback: { endpoint: `${config.origin}${apiRoot}/feedback` } }),
    async route({ req, res, url, rawBody }) {
      const pathname = url.pathname;
      const method = req.method;
      const isMe = pathname === `${apiRoot}/me`;
      const isTasks = pathname === `${apiRoot}/tasks`;
      const isFeedback = pathname === `${apiRoot}/feedback`;
      const match = pathname.match(/^\/poppy\/conversations(?:\/([A-Za-z0-9_-]{1,256})(\/events|\/messages|\/handoff(?:\/cancel)?|\/close)?)?$/);
      if (!isMe && !isTasks && !isFeedback && !match) return false;
      if (papEnabled) {
        const version = req.headers['poppy-version'];
        const supported = [...new Set(['1.0', ...Object.keys(config.supported_versions)])];
        if (!supported.includes(version)) throw new CompanyError(400, 'version_unsupported', 'Poppy-Version is missing or not advertised by this Company', { supported_versions: supported });
      }
      if (isTasks && method !== 'GET' || isMe && method !== 'GET' || isFeedback && method !== 'POST' || match && (match[2] === '/events' ? method !== 'GET' : method !== 'POST')) return false;
      const auth = req.headers.authorization;
      let bearer = null;
      if (auth !== undefined) {
        if (isTasks) throw new CompanyError(400, 'invalid_request', 'tasks requests carry no access token');
        if (!/^Bearer [A-Za-z0-9._~-]+$/.test(auth)) throw new CompanyError(401, 'invalid_token', 'Authorization is not a Bearer token');
        bearer = { ...await access.verify(auth.slice(7)), token: auth.slice(7) };
      } else if (isMe && config.agentClientId) {
        // Existing `/me` deliberately demonstrates signed-out account discovery with no token. Other account data is refused below.
      }
      let verified;
      try { verified = await sessions.verify({ session: req.headers['poppy-session'], bearer, method, pathname }); }
      finally { if (bearer && !verified) await access.release?.(bearer.claims); }
      if (bearer) await access.release?.(bearer.claims);
      if (isMe) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(json(publicMe(verified, bearer))); return true; }
      if (isTasks) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' }).end(json(this.tasks())); return true; }
      if (isFeedback) {
        let input; try { input = JSON.parse(rawBody); } catch { throw bad('body is not a JSON object'); }
        if (!object(input) || typeof input.task !== 'string' || !input.task.trim() || input.task.length > 200 || typeof input.description !== 'string' || !input.description.trim() || input.description.length > 2000) throw bad('feedback requires task <=200 characters and description <=2000 characters');
        room(feedback.length, limits.feedback);
        feedback.push({ ...input, sid: verified.sid, agent: verified.iss, received_at: at() });
        res.writeHead(202, { 'cache-control': 'no-store' }).end(); return true;
      }
      const isNew = match[1] === undefined;
      let input = null;
      if (method === 'POST') {
        try { input = JSON.parse(rawBody); } catch { throw bad('body is not a JSON object'); }
        if (!object(input) || !ID.test(input.id)) throw bad('request id must be 1 to 256 URL-safe base64 characters');
      }
      const owner = `${verified.iss}\0${verified.sub}`;
      // A failed view parameter is never a partially accepted command. Check wait before
      // any mutation; validate a cursor once the addressed conversation is identified.
      if (method === 'POST') validateView(null, url);
      const requestKey = input ? `${owner}\0${input.id}` : null;
      const requireAccount = (c) => {
        // A signed-out conversation has no later implicit account-binding operation. Its Session subject
        // continues to own it; a bearer may accompany the call without changing who may use it signed out.
        if (c.accountId === null) return;
        if (!bearer) throw new CompanyError(401, 'invalid_token', 'the conversation requires its original account');
        if (bearer.accountId !== c.accountId) throw notFound();
      };
      if (isNew && input?.parent_conversation_id !== undefined && !bearer) throw new CompanyError(401, 'invalid_token', 'a direct conversation requires the account');
      if (isNew && url.searchParams.has('cursor')) throw new CompanyError(400, 'invalid_cursor', 'cursor does not belong to this conversation');
      if (input && requests.has(requestKey)) {
        const previous = requests.get(requestKey);
        if (previous.path !== pathname || previous.body !== json(input)) throw new CompanyError(409, 'request_id_conflict', 'request id was already accepted with another body or path');
        const c = conversations.get(previous.conversationId);
        if (!c || c.owner !== owner) throw notFound();
        validateView(c, url);
        // Owner checks must be redone on retries; signed-out creation may stay signed out.
        requireAccount(c);
        if ((c.version && c.version !== req.headers['poppy-version']) && papEnabled) throw new CompanyError(409, 'version_mismatch', 'conversation started in another protocol version', { protocol_version: c.version });
        this.sendConversation(res, previous.status, c, url); return true;
      }
      if (input) room(requests.size, limits.idempotency);
      let c;
      if (isNew) {
        room(conversations.size, limits.conversations);
        c = { id: id('cnv'), owner, accountId: bearer?.accountId ?? null, version: req.headers['poppy-version'], handoff: 'none', responder: 'agent', closed: false, direct: false, events: [] };
        if (input.parent_conversation_id !== undefined) {
          // Reject the whole request before changing either parent or child.
          if (input.message !== undefined) throw bad('message is not sent when accepting an invitation');
          const parent = conversations.get(input.parent_conversation_id);
          if (!parent || parent.owner !== owner || parent.accountId !== c.accountId) throw notFound();
          if (parent.closed) throw new CompanyError(409, 'conversation_closed', 'parent conversation is closed');
          if (parent.direct) throw bad('a Direct Conversation cannot be a parent');
          if (parent.directId && !conversations.get(parent.directId)?.closed) throw new CompanyError(409, 'direct_conversation_open', 'a Direct Conversation is already open', { conversation_id: parent.directId });
          if (!ID.test(input.user_requested_event_id) || !parent.events.some((e) => e.type === 'user_requested' && e.id === input.user_requested_event_id)) throw bad('user_requested_event_id does not name a parent invitation');
          room(parent.events.length, limits.events); // direct_opened on the parent and the child's opening message are both needed
          c.id = c.id.replace(/^cnv/, 'dir'); c.direct = true; c.parentId = parent.id;
          parent.directId = c.id; event(parent, 'direct_opened', { conversation_id: c.id });
          event(c, 'message', { message: { id: id('msg'), role: 'company', author: { type: 'agent' }, text: 'The invited direct reference conversation is open; no human is represented as present.' } });
        } else {
          message(input.message, input.id);
          const invited = /\bplease ask the user to join\b/i.test(input.message.text ?? '');
          room(c.events.length, limits.events, invited ? 3 : 2);
          eventMessage(c, input.message, input.id);
          if (invited) event(c, 'user_requested', { reason: 'This deterministic reference flow was asked to invite the User into a direct conversation.' });
        }
      } else {
        c = conversations.get(match[1]);
        if (!c || c.owner !== owner) throw notFound();
        requireAccount(c);
        if ((c.version && c.version !== req.headers['poppy-version']) && papEnabled) throw new CompanyError(409, 'version_mismatch', 'conversation started in another protocol version', { protocol_version: c.version });
        if (method === 'POST') validateView(c, url);
        const action = match[2];
        if (c.closed && action !== '/close' && action !== '/events') throw new CompanyError(409, 'conversation_closed', 'conversation is closed');
        const parent = c.direct ? conversations.get(c.parentId) : c;
        if (!c.direct && parent.directId && !conversations.get(parent.directId).closed && action !== '/events' && action !== '/close') throw new CompanyError(409, 'direct_conversation_open', 'a Direct Conversation is open', { conversation_id: parent.directId });
        if (method === 'POST') {
          if (action === '/messages') {
            const invited = /\bplease ask the user to join\b/i.test(input.message?.text ?? '');
            message(input.message, input.id);
            room(c.events.length, limits.events, invited ? 3 : 2);
            eventMessage(c, input.message, input.id);
            if (invited) event(c, 'user_requested', { reason: 'This deterministic reference flow was asked to invite the User into a direct conversation.' });
          }
          else if (action === '/handoff') { if (c.handoff !== 'pending') { room(c.events.length, limits.events); c.handoff = 'pending'; stateEvent(c); } }
          else if (action === '/handoff/cancel') { if (c.handoff !== 'none') { room(c.events.length, limits.events); c.handoff = 'none'; stateEvent(c); } }
          else if (action === '/close' && !c.closed) {
            const parent = c.direct ? conversations.get(c.parentId) : c;
            room(c.events.length, limits.events);
            if (parent !== c) room(parent.events.length, limits.events);
            c.closed = true; c.handoff = 'none'; stateEvent(c);
            if (parent !== c) event(parent, 'direct_closed', { conversation_id: c.id });
          }
          const canonical = json(input); requests.set(requestKey, { path: pathname, body: canonical, conversationId: c.id, status: 202 });
        }
      }
      if (isNew) conversations.set(c.id, c);
      if (isNew) requests.set(requestKey, { path: pathname, body: json(input), conversationId: c.id, status: 201 });
      this.sendConversation(res, isNew ? 201 : 202, c, url); return true;
    },
    sendConversation(res, status, c, url) {
      const waiting = url.searchParams.has('wait') || url.searchParams.has('cursor') || url.pathname.endsWith('/events');
      const result = waiting ? view(c, url) : { conversation_id: c.id };
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(json(result));
    },
  };
}
