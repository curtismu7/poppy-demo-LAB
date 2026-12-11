import assert from 'node:assert/strict';

export async function completeLocalSignIn(authorization) {
  const consent = await fetch(authorization.url, { redirect: 'manual' });
  let callback = consent.headers.get('location');
  if (!callback && consent.status === 200) {
    const page = await consent.text();
    const action = page.match(/<form[^>]*action=["']([^"']+)/i)?.[1];
    const fields = new URLSearchParams([...page.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (!action && !fields.has('request_uri')) assert.fail(`issuer returned ${consent.status}: ${page.slice(0, 200)}`);
    fields.set('consent', 'yes');
    const submitted = await fetch(action || authorization.url, { method: 'POST', body: fields, redirect: 'manual' });
    callback = submitted.headers.get('location');
    if (!callback) assert.fail(`issuer consent POST returned ${submitted.status}`);
  }
  assert.ok(callback, `authorization ${consent.status}`);
  const response = await fetch(callback, { redirect: 'manual' });
  assert.match(response.headers.get('location'), /signin=ok/);
  return response;
}
