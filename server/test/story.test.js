import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildSample } from '../src/sample.js';
import os from 'node:os';
import path from 'node:path';
import { TALK_TRACK, buildStory, renderTalkTrackMarkdown } from '../src/story.js';
import { VERTICALS, DEFAULT_CAST, loadCast, unfilled, verticalFrom } from '../src/cast.js';
import { modeFrom, hostedFrom } from '../src/config.js';
import { scanHosts } from '../src/safety.js';
import { AIRLINE, findRetiredNames } from '../src/brand/airlineBrand.js';
import { DEFAULT_VERTICAL } from '../src/cast.js';

test('Auto Story route serves the generated run, its Mock wording and every override without dropping a step', async () => {
  const { storyResponse, CAPTIONS_PATH } = await import('../src/storyRoute.js');
  const { parseOverrides } = await import('../src/story/captions.js');
  const { unreadable } = await import('../src/story/hold.js');
  const { buildAutoStory } = await import('../src/story/autoScript.js');
  const site = (await import('../../web/src/site.js')).default;
  const response = storyResponse();
  assert.equal(response.status, 200);
  const api = response.body;
  assert.equal(api.format, 'auto-story/1');
  assert.deepEqual(api.problems, []);
  assert.deepEqual(api.overrides, parseOverrides(fs.readFileSync(CAPTIONS_PATH, 'utf8')));
  assert.deepEqual(api.unknownOverrides, []);
  assert.deepEqual(unreadable(api), []);
  assert.ok(api.script.some((s) => s.key === 'simulated'));
  assert.ok(api.script.some((s) => s.key === 'close'));
  assert.equal(api.closing, null, 'Auto Story names its final slide close; closing is the old handwritten route field');
  assert.ok(api.slides.close);
  const run = buildSample();
  const { hopsOf, NAMES } = await import('../src/hopsOf.js');
  const built = buildAutoStory({ site, prompts: (await import('../../web/src/agentAsk.js')).PROMPTS, runs: [hopsOf(run.steps, { source: 'mock' })], mode: 'mock', names: NAMES.mock, overrides: api.overrides });
  assert.equal(built.chosen.length, 1);
  assert.equal(built.chosen[0].outcome, 'allowed');
  assert.ok(built.steps.length > 0);
  assert.ok(built.steps.every((s) => {
    const slide = s.key === 'opening' ? api.opening : api.slides[s.key];
    const bubble = api.steps[s.key];
    return Boolean(slide || bubble);
  }));
});

test('every {{token}} in the story is defined by every vertical pack, and there are four packs', () => {
  assert.equal(Object.keys(VERTICALS).length, 4);
  assert.equal(VERTICALS.airlines.castBrand, AIRLINE.name); // PingAir Airlines, read from the vendored shared/brand
  assert.notEqual(VERTICALS.airlines.castHost, VERTICALS.travel.castHost);
  const text = JSON.stringify(TALK_TRACK);
  for (const [name, cast] of Object.entries(VERTICALS)) assert.deepEqual(unfilled(text, cast), [], name);
  assert.ok(unfilled('{{castNope}}', DEFAULT_CAST).includes('castNope'), 'an undefined token is detected');
});

test('a filled story has no token left, and each vertical changes the words', () => {
  const a = JSON.stringify(buildStory(VERTICALS.banking).talkTrack);
  const b = JSON.stringify(buildStory(VERTICALS.travel).talkTrack);
  assert.ok(!/\{\{/.test(a) && !/\{\{/.test(b));
  assert.notEqual(a, b);
  assert.match(renderTalkTrackMarkdown(VERTICALS.banking), /Fabrikam Bank/);
});

test('the story names no real host, and an unknown vertical falls back to the default', () => {
  assert.deepEqual(scanHosts(JSON.stringify(TALK_TRACK)), []);
  assert.equal(verticalFrom('nope'), 'airlines');
});

test('customer.config.json can rename the brand, and hostile values are ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pat-'));
  const f = path.join(dir, 'customer.config.json');
  fs.writeFileSync(f, JSON.stringify({ cast: { brand: 'Acme Corp', scope: 'a b', host: 'https://evil.example', agentName: 'x@evil.example' } }));
  const c = loadCast(f);
  assert.equal(c.castBrand, 'Acme Corp');
  assert.equal(c.castScope, DEFAULT_CAST.castScope);
  assert.equal(c.castHost, DEFAULT_CAST.castHost);
  assert.equal(c.castAgentName, DEFAULT_CAST.castAgentName);
  assert.equal(loadCast(path.join(dir, 'missing.json')).castBrand, DEFAULT_CAST.castBrand);
});

test('MODE=mock and PAT_HOSTED=1 are the hosted build; the default is a live local run', () => {
  assert.equal(modeFrom({}), 'live');
  assert.equal(hostedFrom({}), false);
  assert.equal(hostedFrom({ MODE: 'mock' }), true);
  assert.equal(hostedFrom({ PAT_HOSTED: '1' }), true);
  assert.equal(modeFrom({ MODE: 'anything-else' }), 'mock', 'an unknown mode fails closed');
});

test('the example run uses only reserved hosts, no private key, and says it is an example', () => {
  const sample = buildSample();
  assert.equal(sample.example, true);
  assert.deepEqual(scanHosts(JSON.stringify(sample)).filter((h) => !/\.example$/.test(h)), []);
  assert.ok(!/"d":/.test(JSON.stringify(sample)), 'no private JWK member');
  const body = sample.steps.find((step) => step.kind === 'call').response.body;
  assert.ok(Array.isArray(body.bookings) && body.bookings.length > 0, 'the example includes the bookings the agent answers with');
});

test('the airline is the default vertical: a fresh story reads PingAir Airlines and no retired airline name', () => {
  assert.equal(DEFAULT_VERTICAL, 'airlines');
  assert.equal(DEFAULT_CAST.castBrand, 'PingAir Airlines');
  assert.equal(DEFAULT_CAST.castHost, AIRLINE.host);
  const text = renderTalkTrackMarkdown(DEFAULT_CAST) + JSON.stringify(buildStory(DEFAULT_CAST));
  assert.match(text, /PingAir Airlines/);
  assert.deepEqual(findRetiredNames(text), []);
  for (const v of ['banking', 'retail', 'travel']) assert.equal(verticalFrom(v), v); // the older packs still work
});
