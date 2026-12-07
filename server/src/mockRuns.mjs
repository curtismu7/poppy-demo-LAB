// Poppy's one made-up run, as the recording scrubber and Mock-text check consume it.
// Recording fixtures are scrubber output derived from invented hop-shaped raw data, never a live run.
import { buildSample } from './sample.js';
import { hopsOf } from './hopsOf.js';
import config from '../../recordings/recordings.config.json' with { type: 'json' };

export const USE_CASE = 'poppy-demo';
export const mockCast = () => config.cast;

export function mockRuns() {
  const sample = buildSample();
  return [{ useCase: USE_CASE, params: {}, outcome: 'PERMIT', reply: 'The Company answered the signed call.', ...sample, hops: hopsOf(sample.steps, { source: 'mock' }) }];
}

export default mockRuns;
