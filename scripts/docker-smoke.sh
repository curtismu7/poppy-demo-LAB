#!/usr/bin/env bash
# Build the production image, then prove its own isolated Mock server answers. No .env, outbound gateway, credentials or existing container.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
token="$$-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
image=poppy-demo-smoke:local-$token
name=poppy-demo-smoke-$token
network=$name-net
port=5450
built=''
network_created=''
container_created=''
cleanup() {
  # Remove only resources this invocation actually created; never adopt colliding names.
  if [ -n "$container_created" ]; then docker rm --force "$name" >/dev/null 2>&1 || true; fi
  if [ -n "$network_created" ]; then docker network rm "$network" >/dev/null 2>&1 || true; fi
  if [ -n "$built" ]; then docker image rm --force "$image" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT INT TERM

docker build --pull=false -t "$image" "$root"
built=1
docker network create --internal "$network" >/dev/null
network_created=1
docker run --detach --name "$name" --network "$network" --read-only --cap-drop ALL \
  --tmpfs /tmp --tmpfs /data --env MODE=mock --env PORT="$port" --env MOCK_RECORDINGS=off \
  "$image" >/dev/null
container_created=1
printf 'Checking isolated Mock inside %s ...\n' "$name"

response=''
for _ in $(seq 1 60); do
  output=$(docker exec "$name" node --input-type=module -e "
    const base = 'http://127.0.0.1:$port';
    const health = await fetch(base + '/api/health');
    const checks = await health.json();
    if (!health.ok || checks.schema !== 'demo-health/1' || checks.state !== 'ready' || checks.runtime !== 'offline') throw new Error('unhealthy');
    const info = await fetch(base + '/api/info');
    const body = await info.json();
    if (!info.ok || body.source !== 'mock' || body.hosted !== true) throw new Error('not isolated Mock');
    const story = await fetch(base + '/api/story');
    const script = await story.json();
    if (!story.ok || script.format !== 'auto-story/1' || !Array.isArray(script.script) || !script.script.length || script.closing !== null || !script.slides?.close) throw new Error('Story script unavailable');
    const page = await fetch(base + '/');
    const html = await page.text();
    if (!page.ok || !html.includes('<div id=\"root\"></div>') || !html.includes('src=\"/assets/')) throw new Error('production page did not load');
    console.log(JSON.stringify({ health: health.status, info: info.status, story: story.status, mode: body.source, hosted: body.hosted, page: page.status, productionAssets: true }));
  " 2>&1) && { response=$output; break; }
  sleep 1
done
if [ -z "$response" ]; then
  printf 'Production smoke failed: %s\n' "${output:-no response}" >&2
  docker logs "$name"
  exit 1
fi
docker logs "$name"
printf '%s\n' "$response"
