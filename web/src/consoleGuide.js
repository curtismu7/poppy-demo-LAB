// Plain-language teaching for the shared Console. Presentation only: every request, response and token still comes from the run.
const STEPS = {
  prompt: "Your words go to Poppy—not your password or an access token.",
  "poppy-discovery": "Poppy reads poppy.json: the Company’s connection instructions, identity provider and permitted scopes.",
  par: "Poppy sends the sign-in request ahead using its public client identity and proof of its own key.",
  "redirect-sign-in": "You approve access on the identity provider’s own page. Poppy never sees your password.",
  "code-exchange": "Poppy exchanges the one-time sign-in code for the access token you approved.",
  "poppy-session-call": "GET /poppy/api/v1/me asks what the Company knows about you. Poppy-Session signs this request.",
  "agent-reply": "Poppy turns the Company’s actual response into your answer.",
};
const NODES = {
  browser: "You ask Poppy for help and choose whether to sign in.",
  agent: "Poppy is your personal agent: it follows the Company’s instructions and signs requests for you.",
  idp: "The identity provider checks who you are and issues the access you approve. Poppy never sees your password.",
  api: "The Company’s Poppy API returns your information after checking your access token and Poppy’s request signature.",
};
export const POPPY_CONSOLE_GUIDE = {
  title: "Poppy · Your personal agent",
  summary: "Ask Poppy to do something for you. It learns how to connect, lets you approve access securely, then makes a signed request to the Company’s API—without seeing your password.",
  steps: [
    { label: "You ask", text: "Choose a question about your airline trips, bookings, flight status, seats, or profile." },
    { label: "Poppy discovers", text: "The Company’s poppy.json explains how to connect and which permission to request." },
    { label: "You approve", text: "You sign in with the Company’s identity provider. Poppy never sees your password." },
    { label: "Poppy calls, signed", text: "Your access token plus a Poppy-Session signature carry the request to the Company API." },
  ],
  apis: [
    { term: "poppy.json · Discover the Company", description: "The Company’s public connection instructions: its identity provider, available permissions and protocol version. Poppy reads it before making an API call.", example: "GET https://company.example/.well-known/poppy.json" },
    { term: "client.json · Identify Poppy", description: "Poppy’s public identity. This URL tells the identity provider what Poppy is and where its public keys and sign-in callback live.", example: "GET https://agent.example/client.json" },
    { term: "jwks.json · Verify Poppy", description: "Poppy’s public keys. The Company uses them to verify Poppy’s signatures. Private signing keys never leave Poppy.", example: "GET https://agent.example/jwks.json" },
    { term: "OAuth, PAR and token exchange · Approve and obtain access", description: "Poppy pushes the sign-in request ahead with PAR (RFC 9126) and PKCE. You approve it on the identity provider’s page; Poppy then exchanges the one-time code for an access token.", example: "POST https://pf.example:9031/as/par.oauth2\nContent-Type: application/x-www-form-urlencoded\n\nresponse_type=code&client_id=https%3A%2F%2Fagent.example%2Fclient.json&code_challenge=EXAMPLE&code_challenge_method=S256" },
    { term: "GET /cb · Return from sign-in", description: "The identity provider returns a short-lived, one-time code here. Poppy exchanges it for the access token you approved.", example: "GET https://agent.example/cb?code=EXAMPLE&state=EXAMPLE" },
    { term: "Access token · Your permission", description: "The identity provider’s proof of the access you approved. Its header and claims appear under Token chain; the access token is not proof of Poppy’s identity.", example: "GET https://company.example/poppy/api/v1/me\nAuthorization: Bearer <example-access-token>" },
    { term: "Poppy-Session · Poppy’s request signature", description: "A signed proof that this request came from Poppy and was not altered. The Company verifies it using Poppy’s public keys.", example: "GET https://company.example/poppy/api/v1/me\nPoppy-Version: 1.0\nPoppy-Session: <example-signed-session>" },
    { term: "GET /poppy/api/v1/me · Your information", description: "The demo’s Company API call: ask what the Company knows about you. Your access token grants permission; Poppy-Session proves which agent made the request.", example: "GET https://company.example/poppy/api/v1/me\nAuthorization: Bearer <example-access-token>\nPoppy-Version: 1.0\nPoppy-Session: <example-signed-session>" },
  ],
  help: { href: "#why", label: "More about Poppy" },
  node: (id) => NODES[id],
  step: (hop) => STEPS[hop?.kind] || hop?.label || null,
};
