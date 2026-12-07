// Auto Story (shared/story): the server builds the walk's order and words from Poppy's data and its Mock run. The
// existing video/captions.md file is re-keyed to auto step keys; it supplies WORD OVERRIDES ONLY. The walk's code is
// shared code, not a lab script. Nothing here calls a tenant, an issuer or a Company.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseOverrides } from './story/captions.js';
import { buildAutoStory, toApi } from './story/autoScript.js';
import { buildSample } from './sample.js';
import { hopsOf } from './hopsOf.js';
import { NAMES } from './hopsOf.js';
import site from '../../web/src/site.js';
import { PROMPTS } from '../../web/src/agentAsk.js';

export const CAPTIONS_PATH = fileURLToPath(new URL('../../video/captions.md', import.meta.url));

/** GET /api/story: the generated walk and parsed overrides. The same data is used by the page and by a later take;
 *  the server-side run is Mock because the fixture is what a new recording reads before the viewer sends anything. */
export function storyResponse(path = CAPTIONS_PATH) {
  try {
    const bytes = readFileSync(path);
    const overrides = parseOverrides(bytes.toString('utf8'));
    const hops = hopsOf(buildSample().steps, { source: 'mock' });
    const built = buildAutoStory({ site, prompts: PROMPTS, runs: [hops], mode: 'mock', overrides, names: NAMES.mock });
    if (built.problems.length || built.unknownOverrides.length) return { status: 500, body: { error: 'Story could not be built', problems: built.problems, unknownOverrides: built.unknownOverrides } };
    return { status: 200, body: { ...toApi(built, overrides), sourceSha256: createHash('sha256').update(bytes).digest('hex') } };
  } catch (e) {
    if (e instanceof Error && e.name === 'CaptionsError') return { status: 500, body: { error: `Story wording could not be read: ${e.message}` } };
    console.error('story: the generated walk could not be read:', e instanceof Error ? e.message : e);
    return { status: 500, body: { error: 'Story could not be read: the wording file is missing or unreadable.' } };
  }
}
