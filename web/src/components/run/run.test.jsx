import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../../App";
import RunPanel from "../RunPanel";
import { createModePermission } from "../../modePermission.js";
import { setJsonView } from "../JsonPane";
import { buildRows, decodeForm, latestSession, WHY } from "./callRows";

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const CO = "https://company.example";
const PF = "https://pf.example:9031";
const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const ASSERTION = `${b64({ typ: "client-authentication+jwt", alg: "ES256", kid: "k1" })}.${b64({ iss: "https://agent.example/client.json", aud: PF, exp: 1800000060 })}.sig`;
const PAR_BODY = new URLSearchParams({ response_type: "code", client_id: "https://agent.example/client.json", scope: "accounts:read", login_hint: "demouser", client_assertion: ASSERTION }).toString();
const STEPS = [
  { kind: "discover", request: { urls: [`${CO}/.well-known/poppy.json`] }, response: { checks: [] } },
  { kind: "par", request: { method: "POST", url: `${PF}/as/par.oauth2`, body: PAR_BODY }, response: { status: 201, body: { request_uri: "urn:ietf:params:oauth:request_uri:abc", expires_in: 60 } } },
  { kind: "authorize", request: { url: `${PF}/as/authorization.oauth2?client_id=x&request_uri=urn%3Aabc` } },
  { kind: "token", request: { method: "POST", url: `${PF}/as/token.oauth2`, body: "grant_type=authorization_code" }, response: { status: 200, body: { token_type: "Bearer" } } },
  { kind: "call", request: { method: "GET", url: `${CO}/poppy/api/v1/me`, headers: { authorization: "Bearer t", "poppy-session": "s".repeat(60), "poppy-version": "1.0" }, session: { header: { typ: "poppy-session+jwt", poppy_dlg: "d" }, payload: { sub: "usr-abc123", sid: "sid-1", htm: "GET" } }, delegation: { header: { typ: "poppy-delegation+jwt" }, payload: { iss: "https://agent.example/client.json" } } }, response: { status: 200, body: { state: "signed_in", user_id: "person-1" } } },
];
const STATE = { workspace: "w", config: { origin: CO, issuer: PF, scope: "accounts:read", parEndpoint: `${PF}/as/par.oauth2` }, discovery: { ok: true, checks: [{ id: "par", ok: true, note: "issuer metadata lists a pushed_authorization_request_endpoint" }], poppy: { protocol_version: "1.0", auth: { scopes: { "accounts:read": "Read" } } }, resource: { resource: CO } }, signedIn: true, token: { access_token: "opaque", claims: { sub: "person-1", client_id: "https://agent.example/client.json" } }, steps: STEPS };

function mockApi({ state = STATE, info = { hosted: false, configured: true, agentClientId: "https://agent.example/client.json", source: "real", realAvailable: true } } = {}) {
  globalThis.fetch = vi.fn((url) => {
    if (url === "/api/info") return json(info);
    if (url === "/api/state") return json(state);
    if (url.startsWith("/api/story")) return json({ verticals: ["banking"], cast: {}, talkTrack: [] });
    if (url === "/api/discover") return json({ error: "upstream", message: "Poppy could not reach the Company to read it (step 1). Check that the Company is running and its address is correct, then retry." }, 502);
    return json({ error: "nope" }, 404);
  });
}

// The tester is the "Step by step" tab (#steps); the Agent run tab is the default.
beforeEach(() => { window.history.replaceState(null, "", "/#steps"); setJsonView("raw"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("buildRows", () => {
  it("lists the five calls before anything ran, with no PAR row and no status", () => {
    const rows = buildRows({ steps: [], config: null, discovery: null });
    expect(rows.map((r) => r.id)).toEqual(["poppy", "resource", "authorize", "token", "call"]);
    expect(rows.every((r) => r.status == null && r.raw.length === 0)).toBe(true);
  });
  it("adds the PAR row as soon as the issuer lists the endpoint, even before it ran", () => {
    const rows = buildRows({ steps: [], config: { origin: CO, parEndpoint: `${PF}/as/par.oauth2` }, discovery: null });
    const par = rows.find((r) => r.id === "par");
    expect(par.path).toBe("/as/par.oauth2");
    expect(par.status).toBeNull();
  });
  it("fills statuses, hosts and the Poppy-Version header from the live steps", () => {
    const rows = Object.fromEntries(buildRows(STATE).map((r) => [r.id, r]));
    expect(rows.par.status).toBe(201);
    expect(rows.par.tone).toBe("ok");
    expect(rows.authorize.status).toBe("browser");
    expect(rows.token.status).toBe(200);
    expect(rows.call.kv).toContainEqual(["Poppy-Version", "1.0"]);
    expect(rows.call.path).toBe("/poppy/api/v1/me");
    expect(rows.poppy.raw[0].value.protocol_version).toBe("1.0");
  });
  it("a form body is shown as its fields, the client assertion opened into header and claims, the exact bytes kept as sent", () => {
    const rows = Object.fromEntries(buildRows(STATE).map((r) => [r.id, r]));
    const [fields, sent] = rows.par.raw;
    expect(fields.decoded).toBe(true);
    expect(fields.value.client_id).toBe("https://agent.example/client.json");
    expect(fields.value.login_hint).toBe("demouser");
    expect(fields.value.client_assertion.header.typ).toBe("client-authentication+jwt");
    expect(fields.value.client_assertion.claims.aud).toBe(PF);
    expect(fields.value.client_assertion.jwt).toBe(ASSERTION);
    expect(sent.value).toBe(PAR_BODY);
    expect(rows.token.raw[0].value).toEqual({ grant_type: "authorization_code" });
    expect(decodeForm("client_assertion=not-a-jwt").client_assertion).toBe("not-a-jwt");
  });
  it("a refused call is a warning tone, and the newest step of a kind wins", () => {
    const later = { ...STEPS[4], response: { status: 400, body: { error: "version_unsupported" } } };
    const rows = Object.fromEntries(buildRows({ ...STATE, steps: [...STEPS, later] }).map((r) => [r.id, r]));
    expect(rows.call.status).toBe(400);
    expect(rows.call.tone).toBe("warn");
  });
  it("teaches PAR in three reasons and says plainly that this tester sends no DPoP", () => {
    expect(WHY.par).toHaveLength(3);
    expect(WHY.par.join(" ")).toMatch(/FAPI 2\.0/);
    expect(WHY.par.join(" ")).toMatch(/does not send DPoP/);
  });
  it("latestSession decodes nothing itself: it hands back what the server decoded", () => {
    expect(latestSession(STATE).payload.sid).toBe("sid-1");
    expect(latestSession({ steps: [] })).toBeNull();
  });
});

describe("RunPanel mode permission", () => {
  beforeEach(() => {
    window.location.hash = "#steps";
    globalThis.sessionStorage.setItem("pat-mode-seen-mock", "1");
    globalThis.sessionStorage.setItem("pat-mode-seen-real", "1");
  });
  const INFO = { source: "real", realAvailable: true, defaults: { origin: CO, issuer: PF } };
  it("after a held discovery, sync revocation blocks the continued flow, successor approval and state painting", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const permission = createModePermission();
    permission.confirm("real");
    const fetchMock = vi.fn((url) => {
      if (url === "/api/discover") return held.then(() => json({ ok: true, poppy: { auth: { scopes: { "accounts:read": "Read" } } } }));
      if (url === "/api/state") return json({ ...STATE, config: { origin: CO, issuer: PF }, discovery: { ok: true, checks: [] }, steps: STEPS });
      return json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<RunPanel info={INFO} realAvailable realSelected modePermission={permission} />);
    await screen.findByTestId("one-click");
    fireEvent.click(screen.getByTestId("one-click"));
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => url)).toContain("/api/discover"));
    permission.revoke();
    rerender(<RunPanel info={{ source: "mock" }} realAvailable realSelected={false} modePermission={permission} />);
    release();
    await act(async () => { await held; });
    expect(fetchMock).not.toHaveBeenCalledWith("/api/authorize", expect.anything());
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/state", "/api/discover"]); // no continuation or follow-up refresh
    expect(screen.queryByTestId("row-token")).not.toBeInTheDocument();
    expect(screen.getByTestId("one-click")).toBeDisabled();
  });
});

describe("upstream recovery", () => {
  it("uses the server's safe discovery sentence without adding the typed URLs", async () => {
    mockApi();
    render(<App />);
    await waitFor(() => expect(screen.getByTestId("mode-real")).toHaveAttribute("aria-pressed", "true"));
    fireEvent.change(screen.getByLabelText("Company origin"), { target: { value: CO } });
    fireEvent.change(screen.getByLabelText("Authorization server issuer"), { target: { value: PF } });
    fireEvent.click(screen.getByLabelText("Take it step by step"));
    fireEvent.click(screen.getByTestId("discover"));
    const error = await screen.findByTestId("msg");
    expect(error).toHaveTextContent("Poppy could not reach the Company to read it (step 1). Check that the Company is running and its address is correct, then retry.");
    expect(error).not.toHaveTextContent(CO);
    expect(error).not.toHaveTextContent(PF);
  });
});

describe("the three pages", () => {
  it("one primary per page: Start flow is the one primary on the agent and calls pages (Next is plain there)", async () => {
    mockApi();
    render(<App />);
    const primaries = () => [...document.querySelectorAll("main button.primary")].map((x) => x.dataset.testid);
    expect(primaries()).toEqual(["one-click"]);
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(primaries()).toEqual(["one-click"]);
  });
  it("opens on the agent, and Next / Prev / the dots move between pages", async () => {
    mockApi();
    render(<App />);
    expect(screen.getByTestId("agent-steps")).toBeInTheDocument();
    expect(screen.getByTestId("intro-clients").textContent).toMatch(/PingOne has no CIMD.*registered client_id.*PAT_P1_CLIENT_ID and PAT_DEMO_P1_ISSUER/);
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(screen.getByRole("heading", { name: "The calls" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(screen.getByRole("heading", { name: "Token & session" })).toBeInTheDocument();
    expect(screen.queryByTestId("pager-next")).toBeNull();
    fireEvent.click(screen.getByTestId("pager-prev"));
    expect(screen.getByRole("heading", { name: "The calls" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Page 1 of 3/ }));
    expect(screen.getByTestId("agent-steps")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Page 1 of 3/ })).toHaveAttribute("aria-current", "page");
  });
  it("coming back from the authorization server (?signin=ok) lands on the calls page with the result", async () => {
    window.history.replaceState(null, "", "/?signin=ok#steps");
    mockApi();
    render(<App />);
    expect(screen.getByRole("heading", { name: "The calls" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("msg").textContent).toMatch(/Signed in/));
  });
  it("the calls page shows each live request as a row with its reason, including PAR and the Poppy-Version header", async () => {
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    await waitFor(() => expect(screen.getByTestId("row-par")).toBeInTheDocument());
    for (const id of ["poppy", "resource", "par", "authorize", "token", "call"]) expect(screen.getByTestId(`row-${id}`)).toBeInTheDocument();
    for (const row of document.querySelectorAll(".rp-call > details")) expect(row.open).toBe(false);
    fireEvent.click(screen.getByTestId("row-call"));
    const call = screen.getByTestId("row-call").closest("details");
    expect(call.open).toBe(true);
    expect(within(screen.getByTestId("row-par")).getByText("201")).toBeInTheDocument();
    expect(call.textContent).toMatch(/Poppy-Version/);
    expect(call.textContent).toMatch(/Why this call/);
    fireEvent.click(screen.getByTestId("row-par"));
    expect(screen.getByTestId("row-par").closest("li").textContent).toMatch(/request_uri/);
    const fields = within(screen.getByTestId("row-par").closest("li")).getByText("Request: the form fields").closest("details");
    expect(fields.open).toBe(true);
    expect(fields.textContent).toMatch(/demouser/);
  });
  it("an honest-gaps box names PingFederate, PingOne and the allow-list", () => {
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    const box = screen.getByText(/What's missing here/).closest("div");
    expect(box.textContent).toMatch(/PingFederate:.*manual/);
    expect(box.textContent).toMatch(/PingOne:.*registered client/);
    expect(box.textContent).toMatch(/allow-lists/);
  });
  it("the authorization-server radios preselect the issuer the deployment configured, and a missing one is disabled", async () => {
    const info = { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: CO, issuer: PF, p1Issuer: "https://p1.example/as", scope: "" } };
    mockApi({ info, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    await waitFor(() => expect(screen.getByLabelText(/Authorization server issuer/).value).toBe(PF));
    fireEvent.click(await screen.findByRole("radio", { name: /PingOne/ }));
    expect(screen.getByLabelText(/Authorization server issuer/).value).toBe("https://p1.example/as");
    fireEvent.click(screen.getByRole("radio", { name: /PingFederate/ }));
    expect(screen.getByLabelText(/Authorization server issuer/).value).toBe(PF);
    cleanup();
    mockApi({ info: { ...info, defaults: { ...info.defaults, p1Issuer: "" } }, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(await screen.findByRole("radio", { name: /PingOne/ })).toBeDisabled();
  });
  it("PingOne is described honestly: registered client_id, no CIMD, the two settings it needs, and what happens without them", async () => {
    const base = { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: CO, issuer: PF, p1Issuer: "https://p1.example/ENV/as", scope: "" } };
    mockApi({ info: { ...base, registered: { available: true, issuer: "https://p1.example/ENV/as", clientId: "app-1234" } }, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    const gap = screen.getByText(/What's missing here/).closest("div");
    expect(gap.textContent).toMatch(/PingOne:.*registered client_id.*PAT_P1_CLIENT_ID and PAT_DEMO_P1_ISSUER/);
    expect(gap.textContent).toMatch(/not configured here/);
    await waitFor(() => expect(screen.getByTestId("p1-status").textContent).toBe("preconfigured"));
    expect(screen.queryByTestId("p1-note")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /PingOne/ }));
    expect(screen.getByTestId("p1-note").textContent).toMatch(/registered client_id app-1234 \(no CIMD, no client\.json\)/);
    fireEvent.click(screen.getByRole("radio", { name: /PingFederate/ }));
    expect(screen.queryByTestId("p1-note")).toBeNull();
    cleanup();
    // the issuer is set but there is no client id: say so, never "preconfigured"
    mockApi({ info: { ...base, registered: { available: false, issuer: null, clientId: null } }, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    await waitFor(() => expect(screen.getByTestId("p1-status").textContent).toMatch(/PAT_P1_CLIENT_ID missing/));
    fireEvent.click(screen.getByRole("radio", { name: /PingOne/ }));
    expect(screen.getByTestId("p1-note").textContent).toMatch(/PAT_P1_CLIENT_ID is not set.*registered_client_missing/);
    cleanup();
    // no PingOne issuer at all
    mockApi({ info: { ...base, defaults: { ...base.defaults, p1Issuer: "" } }, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    await waitFor(() => expect(screen.getByTestId("p1-status").textContent).toBe("not configured here"));
  });
  it("finding: invalid registered settings are named as that, never as a missing client id", async () => {
    const problem = 'PAT_P1_ASSERTION_AUD must be "endpoint" or "issuer" (got "bogus")';
    const base = { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: CO, issuer: PF, p1Issuer: "https://p1.example/ENV/as", scope: "" } };
    mockApi({ info: { ...base, registered: { available: false, issuer: null, clientId: null, problem } }, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    await waitFor(() => expect(screen.getByTestId("p1-status").textContent).toMatch(/registered settings invalid/));
    expect(screen.getByTestId("p1-status").textContent).not.toMatch(/PAT_P1_CLIENT_ID/);
    fireEvent.click(screen.getByRole("radio", { name: /PingOne/ }));
    const note = screen.getByTestId("p1-note").textContent;
    expect(note).toContain(problem);
    expect(note).not.toMatch(/PAT_P1_CLIENT_ID is not set/);
    expect(note).toMatch(/registered_config_invalid/);
  });
  it("finding: the PingOne note follows the issuer in the field, not the radio", async () => {
    const info = { hosted: false, configured: true, source: "real", realAvailable: true, defaults: { origin: CO, issuer: PF, p1Issuer: "https://p1.example/ENV/as", scope: "" }, registered: { available: true, issuer: "https://p1.example/ENV/as", clientId: "app-1234", problem: null } };
    mockApi({ info, state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(await screen.findByRole("radio", { name: /PingOne/ }));
    expect(screen.getByTestId("p1-note").textContent).toMatch(/registered client_id app-1234/);
    // The visitor edits the field to another server: the radio still says PingOne, the note must go.
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: PF } });
    expect(screen.queryByTestId("p1-note")).toBeNull();
    // Typing the PingOne issuer with a trailing slash is still the PingOne issuer.
    fireEvent.click(screen.getByRole("radio", { name: /PingFederate/ }));
    fireEvent.change(screen.getByLabelText(/Authorization server issuer/), { target: { value: "https://p1.example/ENV/as/" } });
    expect(screen.getByTestId("p1-note").textContent).toMatch(/registered client_id app-1234/);
  });
  it("finding: the agent URL hint does not claim every sign-in needs an https URL PingFederate can reach", async () => {
    mockApi({ info: { hosted: false, configured: false, source: "real", realAvailable: false, defaults: {} } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    const t = (await screen.findByTestId("not-configured")).textContent;
    expect(t).toMatch(/PAT_AGENT_BASE_URL/);
    expect(t).not.toMatch(/the https URL PingFederate can reach/);
    expect(t).toMatch(/PingOne/);
  });
  it("the first page and the standards say who the client is for PingFederate and for PingOne", () => {
    mockApi();
    render(<App />);
    expect(screen.getByTestId("intro-clients").textContent).toMatch(/PingOne has no CIMD.*registered client_id.*PAT_P1_CLIENT_ID and PAT_DEMO_P1_ISSUER/);
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(screen.getByText(/PingOne does not take a metadata document/)).toBeInTheDocument();
    expect(screen.getByText(/key registered on the application \(PingOne\)/)).toBeInTheDocument();
  });
  it("the token page shows the access token claims, the Poppy-Session claims, its delegation and the four standards", async () => {
    mockApi();
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(screen.getByTestId("pager-next"));
    await screen.findByLabelText("Poppy-Session claims");
    expect(screen.getByLabelText("Poppy-Session claims").textContent).toMatch(/"sid": "sid-1"/);
    expect(screen.getByLabelText("Delegation").textContent).toMatch(/poppy-delegation\+jwt/);
    expect(screen.getByLabelText("Token claims").textContent).toMatch(/person-1/);
    for (const name of [/CIMD/, /private_key_jwt/, /Pushed Authorization Requests/, /Resource indicator/]) expect(screen.getByText(name)).toBeInTheDocument();
  });
  it("the token page names the person twice: the token's sub, and the agent's own User ID in the session", async () => {
    mockApi(); render(<App />);
    fireEvent.click(screen.getByTestId("pager-next")); fireEvent.click(screen.getByTestId("pager-next"));
    const who = await screen.findByTestId("who-is-this");
    expect(who.textContent).toMatch(/person-1/);
    expect(who.textContent).toMatch(/usr-abc123/);
    expect(who.textContent).toMatch(/random User ID/);
  });
  it("without a call yet the who-is-this note shows only the token's name for the person", async () => {
    const noCall = STEPS.filter((x) => x.kind !== "call");
    mockApi({ state: { ...STATE, steps: noCall } }); render(<App />);
    fireEvent.click(screen.getByTestId("pager-next")); fireEvent.click(screen.getByTestId("pager-next"));
    const who = await screen.findByTestId("who-is-this");
    expect(who.textContent).toMatch(/person-1/);
    expect(who.textContent).not.toMatch(/usr-/);
  });
  it("before a run the token page says what is missing instead of showing empty boxes", async () => {
    mockApi({ state: { workspace: "w", config: null, discovery: null, signedIn: false, token: null, steps: [] } });
    render(<App />);
    fireEvent.click(screen.getByTestId("pager-next"));
    fireEvent.click(screen.getByTestId("pager-next"));
    expect(await screen.findByTestId("no-token")).toBeInTheDocument();
    expect(screen.getByTestId("no-session")).toBeInTheDocument();
  });
});
