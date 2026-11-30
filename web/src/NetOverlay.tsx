import { useMemo, useState } from 'react';
import type { NetDefinition, Point, RunningFiring, Selection, Snapshot } from './types';
import { colorOf, firingValues, isTemplate, type PlaceKind, render } from './net';
import { seconds } from './time';

/**
 * The Petri net drawn on top of the layout photo: every transition that moves a workpiece
 * between two pictured places becomes a bar between them, with arcs from the place it takes the
 * workpiece from to the place it puts it. Arcs whose place is a request parameter (${start},
 * ${end}) are drawn dashed for every place the API accepts, but only while the transition or one
 * of its places is in focus; while such a step runs, the place it really uses lights up. Machine (resource) arcs appear when a transition is in focus.
 */

interface Props {
  net: NetDefinition;
  kinds: Record<string, PlaceKind>;
  snapshot: Snapshot;
  now: number;
  selection: Selection | null;
  highlight: string | null;
  onSelect: (selection: Selection) => void;
}

interface FlowArc {
  /** the place as written in the YAML, possibly a template such as ${start} */
  fromTemplate: string;
  toTemplate: string;
  from: string;
  to: string;
  /** one of several places a request parameter allows */
  possible: boolean;
}

interface Bar {
  name: string;
  point: Point;
  /** direction of the workpiece flow, in degrees */
  angle: number;
  arcs: FlowArc[];
  /** pictured machine places the transition takes or gives back */
  machines: string[];
}

const PLACE_GAP = 18;
const BAR_W = 9;
const BAR_H = 30;

export function NetOverlay(props: Props) {
  const { net, kinds, snapshot } = props;
  const positions = net.image?.positions ?? {};
  const bars = useMemo(() => layoutBars(net, kinds, positions), [net, kinds, positions]);
  const [hover, setHover] = useState<string | null>(null);

  const running = new Map(snapshot.running.map((f) => [f.transition, f]));
  const focusPlace = props.selection?.kind === 'place' ? props.selection.name : null;
  const inFocus = (bar: Bar) =>
    hover === bar.name || props.highlight === bar.name
    || (props.selection?.kind === 'transition' && props.selection.name === bar.name)
    || (focusPlace !== null && bar.arcs.some((a) => a.from === focusPlace || a.to === focusPlace))
    || (props.highlight !== null && bar.arcs.some((a) => a.from === props.highlight || a.to === props.highlight));

  // draw quiet bars first so the active and focused ones sit on top
  const ordered = [...bars].sort((a, b) => rank(a) - rank(b));
  function rank(bar: Bar) {
    return running.has(bar.name) ? 2 : inFocus(bar) ? 1 : 0;
  }

  return (
    <g className="net-overlay">
      <defs>
        {(['quiet', 'focus', 'active'] as const).map((state) => (
          <marker key={state} id={`net-arrow-${state}`} viewBox="0 0 10 10" refX={8.5} refY={5}
                  markerWidth={6} markerHeight={6} orient="auto-start-reverse" markerUnits="strokeWidth">
            <path d="M0,1 L9,5 L0,9 z" className={`net-arrowhead ${state}`} />
          </marker>
        ))}
      </defs>
      {ordered.map((bar) => {
        const firing = running.get(bar.name);
        const focused = inFocus(bar);
        const live = firing ? liveArcs(bar, firing) : null;
        const state = firing ? 'active' : focused ? 'focus' : 'quiet';
        return (
          <g key={bar.name} className={`net-transition ${state}`}
             onMouseEnter={() => setHover(bar.name)} onMouseLeave={() => setHover(null)}>
            {(focused || firing) && bar.machines.map((machine) => (
              <line key={machine} className="net-arc machine" {...trim(positions[machine], bar.point, 12, 8)} />
            ))}
            {bar.arcs.map((arc, i) => {
              const isLive = live?.has(i) ?? false;
              // the many routes a request parameter allows only show when asked for
              if (arc.possible && !isLive && !focused) return null;
              // while a step runs, the arcs it does not use step back
              const arcState = isLive ? 'active' : firing ? 'quiet' : state;
              return <ArcPair key={i} from={positions[arc.from]} to={positions[arc.to]} via={bar.point}
                              state={arcState} possible={arc.possible && !isLive} />;
            })}
            <g transform={`translate(${bar.point.x} ${bar.point.y}) rotate(${bar.angle})`}
               onClick={() => props.onSelect({ kind: 'transition', name: bar.name })}>
              <rect className="net-bar-hit" x={-14} y={-BAR_H / 2 - 6} width={28} height={BAR_H + 12} />
              <rect className="net-bar" x={-BAR_W / 2} y={-BAR_H / 2} width={BAR_W} height={BAR_H} rx={2} />
            </g>
            {firing && <Traveller bar={bar} firing={firing} live={live!} positions={positions} now={props.now} />}
            <text className="photo-label net-label" x={bar.point.x} y={bar.point.y - BAR_H / 2 - 10} textAnchor="middle">
              {bar.name}
            </text>
            <title>{`transition ${bar.name}`}</title>
          </g>
        );
      })}
    </g>
  );
}

export function NetOverlayLegend() {
  return (
    <>
      <span><i className="lg net-bar" /> transition</span>
      <span><i className="lg net-arc" /> arc</span>
      <span><i className="lg net-arc possible" /> possible route (hover)</span>
    </>
  );
}

/** Two arrows: place → transition → place. */
function ArcPair(props: { from: Point | undefined; to: Point | undefined; via: Point; state: string; possible?: boolean }) {
  const cls = `net-arc ${props.state} ${props.possible ? 'possible' : ''}`;
  const segments = [
    props.from && trim(props.from, props.via, PLACE_GAP, BAR_W),
    props.to && trim(props.via, props.to, BAR_W, PLACE_GAP),
  ].filter((s): s is ReturnType<typeof trim> => Boolean(s));
  return (
    <>
      {/* a dark casing under each arc keeps it readable on a busy photo */}
      {segments.map((line, i) => <line key={`c${i}`} className={`net-casing ${props.state} ${props.possible ? 'possible' : ''}`} {...line} />)}
      {segments.map((line, i) => <line key={i} className={cls} markerEnd={`url(#net-arrow-${props.state})`} {...line} />)}
    </>
  );
}

/** The workpiece of a running step, moving along its arcs as time passes. */
function Traveller(props: { bar: Bar; firing: RunningFiring; live: Set<number>; positions: Record<string, Point>; now: number }) {
  const { bar, firing, positions } = props;
  const index = [...props.live][0];
  const arc = index === undefined ? undefined : bar.arcs[index];
  const from = arc && positions[arc.from];
  const to = arc && positions[arc.to];
  if (!from || !to) return null;
  const start = seconds(firing.started);
  const end = seconds(firing.ends);
  const t = Math.min(1, Math.max(0, (props.now - start) / Math.max(end - start, 0.001)));
  const first = dist(from, bar.point);
  const total = first + dist(bar.point, to) || 1;
  const along = t * total;
  const p = along <= first ? lerp(from, bar.point, first ? along / first : 1) : lerp(bar.point, to, (along - first) / (total - first || 1));
  const token = firing.tokens.find((tk) => colorOf(tk.attributes) !== null);
  return (
    <circle className="net-traveller" cx={p.x} cy={p.y} r={8}
            fill={colorOf(token?.attributes) ?? '#4fb874'} />
  );
}

/** Indices of the arcs a running firing really uses, with its request's parameters filled in. */
function liveArcs(bar: Bar, firing: RunningFiring): Set<number> {
  const values = firingValues(firing.tokens);
  const live = new Set<number>();
  bar.arcs.forEach((arc, i) => {
    const from = isTemplate(arc.fromTemplate) ? render(arc.fromTemplate, values) : arc.fromTemplate;
    const to = isTemplate(arc.toTemplate) ? render(arc.toTemplate, values) : arc.toTemplate;
    if (from === arc.from && to === arc.to) live.add(i);
  });
  return live;
}

// ---- where the bars go ----

function layoutBars(net: NetDefinition, kinds: Record<string, PlaceKind>, positions: Record<string, Point>): Bar[] {
  const choices = parameterValues(net);
  const isFlowPlace = (place: string) => isTemplate(place) || kinds[place] === 'position';
  const candidates = (place: string) =>
    (isTemplate(place) ? expand(place, choices) : [place]).filter((p) => positions[p]);

  const bars: Bar[] = [];
  for (const transition of net.transitions) {
    const arcs: FlowArc[] = [];
    for (const input of transition.inputs) {
      if (!input.variable || !isFlowPlace(input.place)) continue;
      const output = transition.outputs.find((o) => o.variable === input.variable && isFlowPlace(o.place));
      if (!output) continue;
      const possible = isTemplate(input.place) || isTemplate(output.place);
      for (const from of candidates(input.place)) {
        for (const to of candidates(output.place)) {
          if (from !== to) arcs.push({ fromTemplate: input.place, toTemplate: output.place, from, to, possible });
        }
      }
    }
    if (arcs.length === 0) continue;

    const inPts = unique(arcs.map((a) => a.from)).map((p) => positions[p]);
    const outPts = unique(arcs.map((a) => a.to)).map((p) => positions[p]);
    const pIn = centroid(inPts);
    const pOut = centroid(outPts);
    const length = dist(pIn, pOut);
    const d = length > 1 ? { x: (pOut.x - pIn.x) / length, y: (pOut.y - pIn.y) / length } : { x: 1, y: 0 };
    const inFixed = inPts.length === 1;
    const outFixed = outPts.length === 1;
    const reach = inFixed !== outFixed ? Math.min(50, length / 2) : length / 2;
    const base = inFixed && !outFixed ? add(pIn, d, reach)
      : outFixed && !inFixed ? add(pOut, d, -reach)
      : lerp(pIn, pOut, 0.5);
    // a little to the left of the flow, so a step and its way back do not share a bar
    const normal = { x: d.y, y: -d.x };
    const point = add(base, normal, 16);

    const machines = unique([...transition.inputs, ...transition.outputs]
      .map((a) => a.place)
      .filter((p) => kinds[p] === 'resource' && positions[p]));

    bars.push({ name: transition.name, point, angle: (Math.atan2(d.y, d.x) * 180) / Math.PI, arcs, machines });
  }
  return bars;
}

/** Every value the HTTP routes accept per parameter name, e.g. start → [oven, sink_1, …]. */
function parameterValues(net: NetDefinition): Record<string, string[]> {
  const values: Record<string, string[]> = {};
  for (const route of net.http.routes) {
    for (const parameter of route.parameters) {
      values[parameter.name] = unique([...(values[parameter.name] ?? []), ...parameter.values]);
    }
  }
  return values;
}

function expand(template: string, choices: Record<string, string[]>): string[] {
  const match = template.match(/^\$\{([^}]+)}$/);
  return match ? choices[match[1]] ?? [] : [];
}

// ---- geometry ----

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function centroid(points: Point[]): Point {
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function add(p: Point, d: Point, k: number): Point {
  return { x: p.x + d.x * k, y: p.y + d.y * k };
}

/** A line from a to b, shortened at both ends so it stops at the shapes' edges. */
function trim(a: Point, b: Point, startGap: number, endGap: number) {
  const length = dist(a, b);
  if (length <= startGap + endGap) return { x1: a.x, y1: a.y, x2: a.x, y2: a.y };
  const s = lerp(a, b, startGap / length);
  const e = lerp(a, b, 1 - endGap / length);
  return { x1: s.x, y1: s.y, x2: e.x, y2: e.y };
}
