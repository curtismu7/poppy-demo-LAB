import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Background, BackgroundVariant, Controls, getViewportForBounds, Handle, MarkerType, Panel, Position, ReactFlow, ReactFlowProvider, useNodesInitialized, useNodesState, useReactFlow, useUpdateNodeInternals } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowNoLabel, EdgeLabels, FitOpen, Passport, PassportActions } from "../diagram-kit/DiagramKit.jsx";
import { DETOUR_SAG, boxPassport, sidePoint } from "../diagram-kit/diagramKit.js";
import "../diagram-kit/diagram-kit.css";
import { actorOf, actorsIn, laneOf, laneStroke, ranReal, stepStroke } from "../evidence/lanes";
import { useContainerFit } from "./FlowView";
import { useMediaQuery } from "./FlowControls";

// The Topology view of the evidence column: who talks to whom, drawn with the shared diagram-kit (arrow labels that never overlap,
// click a box to expand it in place). It is drawn from the run's own hops, so it can never show a box or an arrow the run did not
// have; every arrow carries its hop number, fills in as hops are revealed, and clicking a label selects that hop everywhere.
// A lab that has a diagram-studio document for the flow passes it as `graph` ({ nodes:[{id,label,group,x?,y?}], edges }) (rule 17).
const HANDLES = [["t", Position.Top], ["b", Position.Bottom], ["l", Position.Left], ["r", Position.Right]];
const nodeTypes = { box: Box };
const edgeTypes = { arrow: ArrowNoLabel };
// The wheel scrolls the PAGE over a diagram (owner, 2026-12-06): zoom with a trackpad pinch, Cmd/Ctrl + wheel or the +/- buttons.
const FIT = { padding: 0.12, maxZoom: 1 }; // never zoom a box past its own size

export function Box({ data, type: nodeType = "topology" }) {
  // The box's NAME is a real button (Tab, then Enter or Space opens its details); the details are its sibling, not its child.
  return (
    <div className={`${nodeType === "flow" ? "fnode" : "tp-node"}${data.passport ? " dk-open" : ""}`} data-on={data.on ? "true" : "false"} data-state={data.state} data-lane={data.laneName} style={{ "--lane": data.lane }} data-testid={`tp-node-${data.id}`}>
      {HANDLES.map(([k, pos]) => (
        <span key={k}>
          <Handle id={`s-${k}`} type="source" position={pos} className="tp-handle" />
          <Handle id={`t-${k}`} type="target" position={pos} className="tp-handle" />
        </span>
      ))}
      <button type="button" className="tp-node__name" aria-expanded={!!data.passport} aria-label={`${data.label}: show details`} title={data.explanation} onClick={(e) => { e.stopPropagation(); data.toggle?.(); }}>{data.label}</button>
      {nodeType === "flow" && <span className="fnode__sub">{data.sub}</span>}
      {data.passport && <Passport p={data.passport} JsonView={data.JsonView} />}
    </div>
  );
}

export const sides = (a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? ["r", "l"] : ["l", "r"]) : (dy > 0 ? ["b", "t"] : ["t", "b"]);
};

// A reply along the same pair of boxes in the opposite direction leaves from the other side of the box and its label is nudged the other way.
const isReply = (steps, i) => steps.slice(0, i).some((o) => o.from === steps[i].to && o.to === steps[i].from);
const hasReply = (steps, i) => steps.slice(i + 1).some((o) => o.from === steps[i].to && o.to === steps[i].from);

// Every arrow visible and distinct (mock v2 acceptance, 2026-12-06: ELK put four boxes in one row, so an arrow between non-neighbours ran
// straight behind the middle box and on top of its neighbours' arrows). A straight arrow is kept only when the line between the two boxes
// crosses no other box and no arrow already went that way; otherwise it detours: over the row (top to top) for a call, under it (bottom to
// bottom) for a reply, or beside a column (right, or left for a reply). Each detour over the same pair of boxes on the same side goes
// further out than the last, and a longer one further than a shorter one, so no two lie on top of each other. Routes are read from the
// boxes' live positions, so they follow a drag, the ELK layout and Reset positions.
const crosses = (a, b, c, size) => {
  const [ax, ay, bx, by] = [a.x + size.width / 2, a.y + size.height / 2, b.x + size.width / 2, b.y + size.height / 2];
  for (let k = 1; k < 24; k += 1) {
    const x = ax + ((bx - ax) * k) / 24, y = ay + ((by - ay) * k) / 24;
    if (x > c.x + 4 && x < c.x + size.width - 4 && y > c.y + 4 && y < c.y + size.height - 4) return true;
  }
  return false;
};
export function routeArrows(steps, pos, size = { width: 190, height: 56 }) {
  const straight = new Set();
  const detours = new Map();
  return steps.map((h, i) => {
    const a = pos[h.from], b = pos[h.to];
    if (!a || !b) return { s: "r", t: "l" };
    const [s, t] = sides(a, b);
    const across = s === "l" || s === "r";
    // a reply answers an earlier call between the same boxes; a step that repeats an earlier call in the same direction is a call again
    const reply = isReply(steps, i) && !steps.slice(0, i).some((o) => o.from === h.from && o.to === h.to);
    const blocked = Object.entries(pos).some(([id, c]) => id !== h.from && id !== h.to && c && crosses(a, b, c, size));
    const key = `${h.from}>${h.to}`;
    if (!reply && !blocked && !straight.has(key)) { straight.add(key); return { s, t }; }
    const side = across ? (reply ? "b" : "t") : (reply ? "l" : "r");
    const pair = `${[h.from, h.to].sort().join("|")}|${side}`;
    const k = detours.get(pair) || 0;
    detours.set(pair, k + 1);
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    // a neighbour's reply keeps the 44 px dip; every box skipped and every earlier detour on that side takes it further out
    return { s: side, t: side, sag: Math.round(DETOUR_SAG + Math.max(0, span - 400) * 0.2 + k * 30) };
  });
}

// ELK layered auto-layout (criterion 26): boxes placed left to right in the order the run reaches them, arrows routed to cross as little as
// possible. The snake below is the first paint (and the fallback if ELK fails or is slow); a supplied graph's own x/y always win.
// ELK (elkjs 0.12.2, EPL-2.0, 1.65 MB) loads only when Topology is first drawn: a lazy import, so it is a separate chunk, never in a lab's
// entry bundle. Its layout is applied only if it lands before the first arrow is drawn and before any box is dragged; otherwise the snake
// stays for this run and the layout (kept here, per cast) is used from the next run of the same cast, or on Reset positions.
// A failed chunk load is not cached (a network blip or a stale chunk after a redeploy): the next cast tries again.
let elkReady = null;
const loadElk = () => (elkReady ||= import("elkjs/lib/elk.bundled.js").then((m) => new m.default()).catch((e) => { elkReady = null; throw e; }));
const LAYOUTS = new Map();
export const clearLayoutCache = () => LAYOUTS.clear();
const BOX = { width: 190, height: 56 };
const pairsOf = (edges) => [...new Map(edges.map((e) => [`${e.source}>${e.target}`, e])).values()];
async function elkLayout(nodes, edges) {
  const elk = await loadElk();
  const pairs = pairsOf(edges);
  const g = await elk.layout({
    id: "root",
    layoutOptions: { "elk.algorithm": "layered", "elk.direction": "RIGHT", "elk.layered.spacing.nodeNodeBetweenLayers": "150", "elk.spacing.nodeNode": "70", "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP", "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF", "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST" },
    children: nodes.map((n) => ({ id: n.id, ...BOX })),
    edges: pairs.map((e, i) => ({ id: `e${i}`, sources: [e.source], targets: [e.target] })),
  });
  return Object.fromEntries(g.children.map((c) => [c.id, { x: c.x, y: c.y }]));
}

// Snake layout: the cast in order of first appearance, left to right, then the next row right to left, so neighbours in the chain stay neighbours.
function layout(cast, columns = null) {
  // A narrow Console gets two readable actors per row, not a desktop-wide graph shrunk to tiny text.
  const cols = columns || (cast.length <= 4 ? cast.length : Math.ceil(cast.length / 2));
  return Object.fromEntries(cast.map((id, i) => { const row = Math.floor(i / cols), c = i % cols; return [id, { x: (row % 2 ? cols - 1 - c : c) * 240, y: row * 150 }]; }));
}

// A supplied diagram has its own edge ids, but its passport still needs the actual run's request/response records.
export function graphWithRunHops(graph, hops) {
  if (!graph) return graph;
  const steps = hops.filter((h) => h.from !== h.to && h.verdict !== "skip");
  const available = new Set(steps);
  // h<n> wins; the remaining edges take the next unused hop on their route in run order, even when the graph is drawn in another order.
  const joined = graph.edges.map((edge) => {
    const byId = steps.find((h) => edge.id && `h${h.n}` === edge.id);
    const byRoute = steps.find((h) => available.has(h) && h.from === edge.source && h.to === edge.target);
    const hop = byId || byRoute || edge.hop;
    available.delete(hop);
    return { ...edge, hop };
  });
  return { ...graph, edges: joined };
}

function Canvas({ hops, shown, selected, onSelect, graph, JsonView, futureEdges = false, fitRoutes = false, explain = null }) {
  const [open, setOpen] = useState(null);
  const flow = useReactFlow();
  const canvasRoot = useRef(null);
  const fitSequence = useRef(0);
  const routeCount = useRef(0);
  const routeKey = useRef("");
  const fit = useCallback(async (options = {}) => {
    if (!fitRoutes) return flow.fitView(options);
    const sequence = ++fitSequence.current; // passport focus also cancels an automatic close fit
    if (options.nodes) return flow.fitView(options);
    if (canvasRoot.current) canvasRoot.current.dataset.fit = "false";
    return (async () => {
      await flow.fitView({ padding: 0.12, duration: 0, maxZoom: 1, minZoom: CONSOLE_FIT_ZOOM });
      const expectedPaths = routeCount.current;
      const key = routeKey.current;
      const isCurrent = () => sequence === fitSequence.current && key === routeKey.current && expectedPaths === routeCount.current;
      const fitted = await fitConsoleRoutes(flow, canvasRoot.current, { ...options, expectedPaths, isCurrent });
      if (canvasRoot.current && isCurrent()) canvasRoot.current.dataset.fit = String(fitted);
      return fitted;
    })();
  }, [fitRoutes, flow.fitView, flow]);
  const canvas = useContainerFit(fit);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const compact = fitRoutes && useMediaQuery("(max-width: 600px)");
  const cast = useMemo(() => actorsIn(hops), [hops]);
  const g = useMemo(() => {
    const base = graphWithRunHops(graph, hops) || {
      nodes: cast.map((id) => ({ id, label: actorOf(id, ranReal(hops, id)).label, group: actorOf(id).lane })),
      edges: hops.filter((h) => h.from !== h.to && h.verdict !== "skip").map((h) => ({ source: h.from, target: h.to, label: `${h.n}. ${h.title}`, hop: h })),
    };
    return base;
  }, [graph, cast, hops]);
  // A future edge can describe geometry, but its request/response and labels are not evidence until its hop is shown.
  const passportGraph = futureEdges ? { ...g, edges: g.edges.map((edge) => ({ ...edge, hop: shown.some((s) => s.n === edge.hop?.n) ? edge.hop : null, label: shown.some((s) => s.n === edge.hop?.n) ? edge.label : null })) } : g;
  const steps = useMemo(() => hops.filter((h) => h.from !== h.to && h.verdict !== "skip"), [hops]);
  const supplied = g.nodes.some((n) => n.x != null && n.y != null);
  const elkKey = `${g.nodes.map((n) => n.id).join("\0")}|${pairsOf(g.edges).map((e) => `${e.source}>${e.target}`).join(" ")}`;
  const placeAll = () => {
    const auto = compact ? layout(g.nodes.map((n) => n.id), 2) : LAYOUTS.get(elkKey) || layout(g.nodes.map((n) => n.id));
    return Object.fromEntries(g.nodes.map((n) => [n.id, n.x != null && n.y != null ? { x: n.x, y: n.y } : auto[n.id]]));
  };
  const positions = useMemo(placeAll, [g, compact]); // eslint-disable-line react-hooks/exhaustive-deps
  const initialNodes = useMemo(() => g.nodes.map((n) => ({
    id: n.id, type: "box", position: positions[n.id], draggable: true,
    data: { id: n.id, label: n.label },
  })), [g, positions]);
  const [flowNodes, setFlowNodes, onFlowNodesChange] = useNodesState(initialNodes);
  const layoutKey = initialNodes.map((node) => node.id).join("\0");
  // A box the visitor moved, or an arrow already drawn, means a late layout must not move anything (criterion 26).
  const dragged = useRef(false);
  const onNodesChange = useCallback((changes) => {
    if (changes.some((c) => c.type === "position" && c.dragging)) dragged.current = true;
    onFlowNodesChange(changes);
  }, [onFlowNodesChange]);
  // Selection/passports and same-cast replay keep the controlled positions. A new identity/cast
  // recomputes layout; TopologyView remounts this canvas when EvidenceColumn's runKey changes.
  const [previousLayout, setPreviousLayout] = useState(layoutKey);
  useEffect(() => {
    // A viewport change reflows only the Console's automatic positions; visitor-moved nodes stay put.
    // An effect, not a render-phase update: the completion counter belongs to this render below.
    if (!dragged.current) setFlowNodes(initialNodes);
  }, [compact]); // eslint-disable-line react-hooks/exhaustive-deps -- only intentional reflow
  if (previousLayout !== layoutKey) {
    setPreviousLayout(layoutKey);
    setFlowNodes(initialNodes);
    dragged.current = false;
  }
  // Auto-layout once per cast: the run's own arrows decide where each box goes.
  const { fitView: fitNodes } = useReactFlow();
  const fitView = fitRoutes ? fit : fitNodes;
  const drawnCount = useRef(0);
  useEffect(() => {
    if (compact || supplied || LAYOUTS.has(elkKey)) return undefined;
    let live = true;
    const key = elkKey;
    elkLayout(g.nodes, g.edges).then((pos) => {
      LAYOUTS.set(key, pos);
      if (!live || drawnCount.current > 0 || dragged.current) return; // too late for this run: kept for the next one
      setFlowNodes((ns) => ns.map((node) => (pos[node.id] ? { ...node, position: pos[node.id] } : node)));
      requestAnimationFrame(() => fitView({ ...FIT, duration: reduced ? 0 : 300 }));
    }).catch(() => { /* keep the snake */ });
    return () => { live = false; };
  }, [elkKey, compact]); // eslint-disable-line react-hooks/exhaustive-deps
  // Reset positions (criterion 26): the kept ELK layout for this cast (or the snake), a supplied graph's own x/y, then a fit at most 1:1.
  const resetPositions = () => {
    const at = placeAll();
    setOpen(null);
    dragged.current = false;
    setFlowNodes((ns) => ns.map((node) => (at[node.id] ? { ...node, position: at[node.id] } : node)));
    requestAnimationFrame(() => fitView({ ...FIT, duration: reduced ? 0 : 300 }));
  };
  const livePositions = Object.fromEntries(flowNodes.map((node) => [node.id, node.position]));
  const sel = hops.find((h) => h.n === selected);

  // Live drawing (owner, 2026-12-06): an arrow appears only once its step has happened, the newest step is lit and animated while nothing is
  // selected, and a box the run has not reached yet (every box, before the first arrow) is drawn faded and dashed. Positions come from the full cast, so nothing moves as it fills in.
  const seenSet = new Set(shown.map((s) => s.n));
  const latest = [...shown].reverse().find((s) => steps.some((h) => h.n === s.n));
  const nowN = selected ?? latest?.n;
  const reached = new Set(steps.filter((h) => seenSet.has(h.n)).flatMap((h) => [h.from, h.to]));
  const deniedAt = futureEdges && steps.find((h) => seenSet.has(h.n) && h.verdict === "deny")?.to;
  const nodes = flowNodes.map((node) => ({
    ...node, zIndex: node.id === open ? 10 : undefined,
    // The label is read from the current graph: the node state is kept across runs with the same boxes, and the names can differ.
    data: { ...node.data, id: node.id, explanation: explain?.(node.id), label: g.nodes.find((n) => n.id === node.id)?.label ?? node.data.label, lane: laneStroke(node.id), laneName: laneOf(node.id), on: !!sel && (sel.from === node.id || sel.to === node.id), state: deniedAt === node.id ? "deny" : !reached.has(node.id) ? "idle" : undefined, refused: deniedAt === node.id, toggle: () => setOpen((o) => (o === node.id ? null : node.id)), passport: node.id === open ? boxPassport(passportGraph, node.id) : null, JsonView },
  }));
  const drawn = futureEdges ? steps.map((h, i) => ({ h, i })) : steps.map((h, i) => ({ h, i })).filter(({ h }) => seenSet.has(h.n));
  const drawnForLayout = futureEdges ? steps.filter((h) => seenSet.has(h.n)) : drawn.map(({ h }) => h);
  drawnCount.current = drawnForLayout.length;
  // React Flow can measure a box's connection points before the box is laid out and then never again, and an arrow to a box with no measured
  // points is not drawn (seen 2026-12-06: labels without lines after a run). Re-measure every box whenever an arrow is added or the layout lands.
  const remeasure = useUpdateNodeInternals();
  const nodeIds = flowNodes.map((node) => node.id).join("\0");
  const placed = flowNodes.map((node) => `${Math.round(node.position.x)},${Math.round(node.position.y)}`).join(" ");
  routeCount.current = drawn.length;
  routeKey.current = `${elkKey}\0${drawn.map(({ h }) => h.n).join(",")}\0${drawnForLayout.map((h) => h.n).join(",")}\0${placed}`;
  // Routes are worked out over every step drawn so far, in run order, so an arrow never changes its route when a later one appears.
  // A later hop on an existing actor pair adds a detour, so route identity includes the ordered future sequence too.
  const allRoutes = futureEdges ? routeArrows(drawn.map(({ h }) => h), livePositions) : null;
  const routes = futureEdges ? drawn.map(({ h }, k) => seenSet.has(h.n) ? routeArrows(drawn.slice(0, k + 1).map(({ h: step }) => step), livePositions)[k] : allRoutes[k])
    : routeArrows(drawn.map(({ h }) => h), livePositions);
  const edges = drawn.map(({ h }, k) => {
    const { s: a, t: b, sag } = routes[k];
    const revealed = !futureEdges || seenSet.has(h.n);
    const now = revealed && nowN === h.n;
    return {
      // Console shows unrevealed geometry in the neutral idle colour; only a revealed hop can be lit, selected or refused.
      id: `h${h.n}`, source: h.from, target: h.to, sourceHandle: `s-${a}`, targetHandle: `t-${b}`, type: "arrow", animated: now && !reduced,
      className: `tp-edge${now ? " tp-edge--now" : ""}${!revealed ? " tp-edge--future" : ""}${revealed && (h.verdict === "deny" || h.verdict === "error") ? " tp-edge--deny" : ""}${revealed && (h.verdict === "held" || h.verdict === "obligation") ? " tp-edge--warn" : ""}`,
      style: { "--lane": revealed ? stepStroke(h) : "var(--console-unused-edge)" }, data: sag ? { sag } : undefined,
      markerEnd: { type: MarkerType.ArrowClosed, color: revealed ? stepStroke(h) : "var(--console-unused-edge)" },
    };
  });
  const labels = drawn.map(({ h, i }, k) => ({ id: `h${h.n}`, text: futureEdges && !seenSet.has(h.n) ? "" : `${h.n}. ${h.title}`, source: h.from, target: h.to, sourceHandle: edges[k].sourceHandle, targetHandle: edges[k].targetHandle, sag: routes[k].sag, active: (!futureEdges || seenSet.has(h.n)) && nowN === h.n, dim: futureEdges && !seenSet.has(h.n), style: { "--lane": futureEdges && !seenSet.has(h.n) ? "var(--console-unused-edge)" : stepStroke(h) }, prefer: routes[k].sag ? 0 : isReply(steps, i) ? 16 : hasReply(steps, i) ? -16 : 0 }));
  const actions = useMemo(() => ({
    open: (id) => setOpen(id), close: () => setOpen(null),
    link: (id) => { const u = new URL(window.location.href); u.searchParams.set("box", id); return u.toString(); },
  }), []);
  const pick = useCallback((item) => onSelect(Number(String(item.id).slice(1))), [onSelect]);
  const pickIfRevealed = (item) => seenSet.has(Number(String(item.id).slice(1))) && pick(item);

  return (
    <>
    <div ref={(node) => { canvas.current = node; canvasRoot.current = node; }} className="tp-canvas" data-compact={compact || undefined} data-testid="topology-canvas">
      <PassportActions.Provider value={actions}>
        <ReactFlow zoomOnScroll={false} preventScrolling={false} nodes={nodes} edges={edges} onNodesChange={onNodesChange} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView={!fitRoutes} fitViewOptions={fitRoutes ? { ...FIT, minZoom: CONSOLE_FIT_ZOOM } : FIT} nodesConnectable={false} nodesFocusable={false} minZoom={fitRoutes ? CONSOLE_FIT_ZOOM : 0.3}
          onNodeClick={(_, n) => setOpen((o) => (o === n.id ? null : n.id))} onPaneClick={() => setOpen(null)} proOptions={{ hideAttribution: true }}>
          <Background variant={BackgroundVariant.Dots} gap={18} />
          <Controls showInteractive={false} showFitView={!fitRoutes} fitViewOptions={FIT} />
          {fitRoutes && <Panel position="bottom-left" className="react-flow__controls react-flow__panel"><button type="button" className="react-flow__controls-button react-flow__controls-fitview" title="Fit View" aria-label="Fit View" onClick={() => fitView(FIT)}><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 30"><path d="M3.692 4.63c0-.53.4-.938.939-.938h5.215V0H4.708C2.13 0 0 2.054 0 4.63v5.216h3.692V4.631zM27.354 0h-5.2v3.692h5.17c.53 0 .984.4.984.939v5.215H32V4.631A4.624 4.624 0 0027.354 0zm.954 24.83c0 .532-.4.94-.939.94h-5.215v3.768h5.215c2.577 0 4.631-2.13 4.631-4.707v-5.139h-3.692v5.139zm-23.677.94c-.531 0-.939-.4-.939-.94v-5.138H0v5.139c0 2.577 2.13 4.707 4.708 4.707h5.138V25.77H4.631z" /></svg></button></Panel>}
          {/* with the canvas's own controls, never a row of its own (mock v2 acceptance, 2026-12-06) */}
          <Panel position="top-right" className="tp-reset-panel"><button type="button" className="tp-reset" onClick={resetPositions}>Reset positions</button></Panel>
          <EdgeLabels items={labels} pointFor={(box, handle) => sidePoint(box, String(handle).split("-")[1])} fallback={{ w: 150, h: 56 }} onSelect={futureEdges ? pickIfRevealed : pick} />
          <FitOpen open={open} closePadding={FIT.padding} fitView={fitRoutes ? fit : undefined} />
          {fitRoutes && <ConsoleRouteFit graphKey={routeKey.current} fit={fit} remeasure={remeasure} nodeIds={nodeIds} />}
          {!fitRoutes && <EdgeMeasurement remeasure={remeasure} nodeIds={nodeIds} placed={placed} count={drawnForLayout.length} />}
        </ReactFlow>
      </PassportActions.Provider>
    </div>
    </>
  );
}

// React Flow fits node boxes, not the detour curves and labels drawn above them. Console must not
// clip a real edge; its own fitting adapter and minZoom leave ordinary Evidence Topology untouched.
export const CONSOLE_FIT_ZOOM = 0.2;

// Ordinary Evidence keeps its original frame-scheduled re-measure and no route-fit state.
function EdgeMeasurement({ remeasure, nodeIds, placed, count }) {
  useEffect(() => {
    const t = requestAnimationFrame(() => remeasure(nodeIds.split("\0")));
    return () => cancelAnimationFrame(t);
  }, [count, nodeIds, placed, remeasure]);
  return null;
}

const nextFrame = () => new Promise(requestAnimationFrame);
const pathGeometry = (path) => {
  try {
    const box = path.getBBox();
    return [box.x, box.y, box.width, box.height].every(Number.isFinite) ? box : null;
  } catch { return null; }
};

// SVG getBBox is stable graph geometry (it does not change when setViewport changes zoom).
// This helper deliberately does not set data-fit: the owning, graph-keyed transaction does that
// only if the geometry was still current when its viewport write completed.
export async function fitConsoleRoutes(flow, root, options = {}) {
  if (!root) return false;
  const expected = options.expectedPaths ?? 0;
  let snapshot = null;
  // React Flow can replace a short painted path after updateNodeInternals. Require every current
  // path and consecutive, equal geometry over two painted frames, never just one nonzero path.
  for (let frame = 0; frame < 24; frame += 1) {
    if (options.isCurrent && !options.isCurrent()) return false;
    const paths = [...root.querySelectorAll(".react-flow__edge-path")];
    const geometry = paths.length === expected ? paths.map(pathGeometry) : null;
    if (geometry && geometry.every((entry) => entry && (entry.width || entry.height))) {
      const current = JSON.stringify(geometry);
      if (current === snapshot) {
        const { viewport } = routeViewport(flow, root, geometry, options);
        if (!viewport) return false;
        await flow.setViewport({ ...viewport, zoom: Math.min(1, viewport.zoom) }, { duration: options.duration ?? 0 });
        return !(options.isCurrent && !options.isCurrent());
      }
      snapshot = current;
    } else snapshot = null;
    await nextFrame();
  }
  return false;
}

function routeViewport(flow, root, svgBoxes, options) {
  const nodes = flow.getNodes().filter((node) => node.measured?.width && node.measured?.height)
    .map((node) => ({ x: node.position.x, y: node.position.y, width: node.measured.width, height: node.measured.height }));
  const { x: tx, y: ty, zoom } = flow.getViewport();
  const rootRect = root.getBoundingClientRect();
  const boxes = svgBoxes.filter((b) => b.width && b.height).concat(nodes, [...root.querySelectorAll(".dk-label")].map((label) => {
    const b = label.getBoundingClientRect();
    return { x: (b.left - rootRect.left - tx) / zoom, y: (b.top - rootRect.top - ty) / zoom, width: b.width / zoom, height: b.height / zoom };
  })).filter((b) => b.width && b.height);
  if (!boxes.length) return {};
  const bounds = { x: Infinity, y: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const b of boxes) {
    bounds.x = Math.min(bounds.x, b.x); bounds.y = Math.min(bounds.y, b.y);
    bounds.maxX = Math.max(bounds.maxX, b.x + b.width); bounds.maxY = Math.max(bounds.maxY, b.y + b.height);
  }
  const rect = { x: bounds.x, y: bounds.y, width: bounds.maxX - bounds.x, height: bounds.maxY - bounds.y };
  const viewport = getViewportForBounds(rect, root.clientWidth, root.clientHeight, CONSOLE_FIT_ZOOM, 1, options.padding ?? 0.12);
  return { viewport };
}

export function ConsoleRouteFit({ graphKey, fit, remeasure, nodeIds }) {
  const initialized = useNodesInitialized();
  const fitted = useRef("");
  useEffect(() => { fitted.current = ""; }, [initialized, graphKey]);
  useEffect(() => {
    if (!initialized || fitted.current === graphKey) return undefined;
    let live = true;
    const run = async () => {
      // The update has its own frame/store commit; these are node geometry only, never viewport fits.
      await nextFrame();
      if (!live) return;
      remeasure(nodeIds.split("\0"));
      await nextFrame();
      await nextFrame();
      if (!live) return;
      const ok = await fit({ padding: 0.12, duration: 0, maxZoom: 1 });
      if (live && ok) fitted.current = graphKey;
    };
    run();
    return () => { live = false; };
  }, [initialized, graphKey, fit, remeasure, nodeIds]);
  return null;
}

// Console-only geometry: the run's known, unrevealed arrows are data for the future-edge view.
// This changes no hook or rendering state in the five Evidence views.
export function topologyForConsole(hops = [], shown = []) {
  const seen = new Set(shown.filter(Boolean).map((h) => h.n));
  return {
    edges: hops.filter((h) => h && h.from !== h.to && h.verdict !== "skip").map((h) => ({ id: `h${h.n}`, source: h.from, target: h.to, hop: h, revealed: seen.has(h.n) })),
  };
}

export default function TopologyView({ runKey = 0, ...props }) {
  if (!props.hops.length) return <p className="empty-state" data-testid="topology-empty">Run a use case to draw who talks to whom.</p>;
  return <ReactFlowProvider key={runKey}><Canvas {...props} /></ReactFlowProvider>;
}
