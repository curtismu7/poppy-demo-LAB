<!--
  Story wording for poppy-demo-LAB. The lab serves this file at GET /api/story (the shared Story parser);
  the live Story reads that. No recorded video exists yet; when one is made it must read this same file.

  Rules for editing safely:
  - The first page has a "## Header" naming what the demo shows (rule 29): keep it on the Opening Slide and on simulated.
  - Don't rename a "# Opening Slide" / "# Closing Slide" / "# Slide: <key>" / "# Step: <key>" heading except to re-key
    it to the matching Auto Story step, and don't rename
    a "## Header" / "## Title" / "## Text" / "## Lead" / "## Verdict" / "## Column A: ..." / "## Column B: ..." heading.
  - A column heading's label IS shown on the slide; edit it freely, keep "Column A:" / "Column B:" at the line's start.
  - Keep each bullet on its own line starting with "- ".
  - Keep slide text to about 40 words.
  - Say only what the run proved. Mock wording (sample_*) says simulated; it never claims a live result.
  - Public-safe: no internal hostnames, tenant or client ids, keys, customer names. Only .example hosts.
  - "---" on its own line separates sections. Keep those.
-->

# Opening Slide

## Header
Poppy, the personal agent, in conversation

## Title
Ask your agent; watch it introduce itself

## Lead
Ask your agent; watch discovery, sign-in and the signed API call.

## Column A: What you will see
- The Agent chat: ask, and the agent acts
- The sequence and reel: each request

## Column B: What it proves
- Discovery: two public documents, no registration
- Sign-in: CIMD, PAR and PKCE
- The signed call: access token + Poppy-Session

## Verdict
Each bubble points at a request in this run.

---

# Slide: simulated

## Header
Poppy, the personal agent, in conversation

## Title
Mock: an example run

## Lead
Mock reaches no Company or authorization server. It plays an example with invented values and throwaway keys, labelled simulated.

## Column A: What is simulated
- The Company documents and the tokens
- The agent's answers and every request
- The sequence and reel show example values

## Column B: What is real
- The protocol's shape
- Nothing leaves this page

## Verdict
Simulated; no Company is called.

---

# Step: assistant

## Title
The chat is the agent

## Text
On the left, your agent: you ask in plain words, and it does the protocol for you — no forms, no client registration, no shared secret. Show details draws every request on the sequence and movie reel.

---

# Slide: verdict-1

## Title
The conversation did the protocol

## Lead
The chat made discovery, sign-in and the signed call happen, each request drawn from the run.

## Column A: What you saw
- A question answered by an agent
- Your sign-in, never the agent's
- Every request on the sequence

## Column B: The run's proof
- Every message's wire detail on the reel
- The Company answered the signed call

## Verdict
An agent names itself and proves each call.

---

# Step: ask-1

## Title
Ask about your order

## Text
The agent knows nothing yet. Press "Where's my order?" below. Before it can answer, the agent reads the Company's published documents: poppy.json and the protected-resource metadata.

---

# Step: hop-poppy-discovery-1

## Title
Discovery: two public documents

## Text
The agent read poppy.json — who the Company is, which scopes an agent may ask for, which APIs exist — and the protected-resource metadata, which names the authorization server. The origin must be exactly right: a look-alike path is refused. First message on the sequence, first card on the reel.

---

# Step: hop-par-1

## Title
Now it needs you

## Text
Your orders are not public, so the agent cannot answer alone. It has pushed its sign-in request to the authorization server ahead of the browser. Press "Go to the sign-in page" to sign in on the server's own page: the agent never sees your password.

---

# Step: hop-redirect-sign-in-1

## Title
You sign in; the agent waits

## Text
The authorization server opens its own page in this browser. The agent is identified by its metadata URL — no client id was ever registered (CIMD) — and the request travelled ahead of the browser (PAR), so nothing can be altered on the way. Sign in there, allow the read, and this page comes back by itself; the story continues when you land.

---

# Step: hop-code-exchange-1

## Title
The code became a token

## Text
Back from the authorization server, the agent exchanged the code — authenticated with its own key (private_key_jwt) — for an access token whose client_id is the agent's URL and whose scope is only what you allowed. The token names the agent, not a machine, and on its own it is not enough to make a call.

---

# Step: hop-poppy-session-call-1

## Title
The signed call

## Text
Back from your sign-in, the agent made the call you asked for, once. It carries two proofs: the access token and a Poppy-Session, a short-lived JWT that names this method, this URL, this token. A stolen token alone is not enough.

---

# Step: answer-1

## Title
The conversation did the protocol

## Text
You asked; the agent discovered, sent you to sign in, exchanged the code, and called — and the sequence beside the chat shows every request it took, each one's wire detail on the reel below. Try the Step by step tab to drive the same steps by hand.

---

# Closing Slide

## Header
Poppy, the personal agent, in conversation

## Title
One protocol, any agent, every visit identified

## Lead
Discovery, sign-in and a signed call happened in conversation, with each request drawn from the run.

## Column A: What you saw
- A question answered by an agent
- Your sign-in, never the agent's
- Every request on the sequence

## Column B: What to try next
- Reel: every message's wire detail

## Verdict
An agent that names itself and proves every call: the agreement Poppy proposes.
