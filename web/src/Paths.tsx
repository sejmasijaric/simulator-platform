import type { NetDefinition, Point, SimEvent, Snapshot, Token, Transition } from './types';
import { colorOf, destinations, isTemplate, type PlaceKind, render } from './net';
import { dist, lerp, trim } from './geometry';
import { seconds } from './time';

/**
 * What the application did and asks for next, drawn on the layout photo. Nothing in here knows a
 * layout: it only reads the event log, the marking and the net.
 *
 * - Path: every workpiece keeps its token id while transitions move it, so the event log
 *   (TOKEN_PLACED, then TRANSITION_COMPLETED's `produced`) gives the places it went through.
 * - Next: a running step goes to its destination (arc variables). A request still waiting in a
 *   command or job place is matched against the transitions that take from that place, the way the
 *   interpreter binds them (guards, inhibitors, capacities), ignoring whether the machine is free.
 */

interface Props {
  net: NetDefinition;
  kinds: Record<string, PlaceKind>;
  snapshot: Snapshot;
  events: SimEvent[];
  now: number;
}

interface Move { token: Token; from: string; to: string; transition: string }

const GAP = 20;

export function Paths(props: Props) {
  const { net, kinds, snapshot } = props;
  const positions = net.image?.positions ?? {};
  const trails = workpieceTrails(props.events);
  const transitions = new Map(net.transitions.map((t) => [t.name, t]));

  // workpieces now on the floor: in a position place, or carried by a running step
  const live = new Map<string, { token: Token; running?: { from: string; to: string; transition: string; started: string; ends: string } }>();
  for (const [place, tokens] of Object.entries(snapshot.marking)) {
    if (kinds[place] !== 'position') continue;
    for (const token of tokens) live.set(token.id, { token });
  }
  for (const firing of snapshot.running) {
    const transition = transitions.get(firing.transition);
    if (!transition) continue;
    for (const { token, place } of destinations(firing, transition)) {
      const from = trails.get(token.id)?.at(-1);
      if (kinds[place] === 'position' && from) {
        live.set(token.id, { token, running: { from, to: place, transition: firing.transition, started: firing.started, ends: firing.ends } });
      }
    }
  }
  const queued = waitingMoves(net, kinds, snapshot).filter((m) => live.has(m.token.id));

  const tokenIds = [...live.keys()];
  return (
    <g className="paths">
      {tokenIds.map((id, k) => {
        const { token, running } = live.get(id)!;
        const colour = colorOf(token.attributes) ?? '#e8e6df';
        // several workpieces on the same way: shift each one a little sideways
        const shift = (k - (tokenIds.length - 1) / 2) * 7;
        const visited = (trails.get(id) ?? []).filter((p) => positions[p]);
        const segments = visited.slice(1).map((to, i) => ({ from: visited[i], to }));
        return (
          <g key={id} className="path">
            {segments.map((s, i) => (
              <Segment key={i} a={positions[s.from]} b={positions[s.to]} colour={colour} shift={shift}
                       opacity={0.3 + 0.7 * ((i + 1) / segments.length)} step={i + 1} />
            ))}
            {running && positions[running.from] && positions[running.to] && (
              <Next a={positions[running.from]} b={positions[running.to]} colour={colour} shift={shift}
                    label={`→ ${running.to}`} kind="running"
                    progress={progress(props.now, running.started, running.ends)} />
            )}
            {!running && queued.filter((m) => m.token.id === id).map((m) => positions[m.from] && positions[m.to] && (
              <Next key={m.transition} a={positions[m.from]} b={positions[m.to]} colour={colour} shift={shift}
                    label={`waiting: → ${m.to}`} kind="queued" />
            ))}
            <title>{`${id}: ${[...visited, ...(running ? [running.to] : [])].join(' → ')}`}</title>
          </g>
        );
      })}
    </g>
  );
}

export function PathsLegend() {
  return (
    <>
      <span><i className="lg path" /> path so far</span>
      <span><i className="lg path next" /> next step</span>
    </>
  );
}

function Segment(props: { a: Point; b: Point; colour: string; shift: number; opacity: number; step: number }) {
  const [a, b] = offset(props.a, props.b, props.shift);
  const line = trim(a, b, GAP, GAP);
  const badge = lerp(a, b, 0.35);
  return (
    <g opacity={props.opacity}>
      <line className="path-casing" {...line} />
      <line className="path-line" stroke={props.colour} {...line} />
      <Arrowhead at={{ x: line.x2, y: line.y2 }} from={{ x: line.x1, y: line.y1 }} colour={props.colour} />
      {dist(a, b) > 70 && (
        <g transform={`translate(${badge.x} ${badge.y})`}>
          <circle r={9} className="path-badge" stroke={props.colour} />
          <text className="path-step" y={4} textAnchor="middle">{props.step}</text>
        </g>
      )}
    </g>
  );
}

function Next(props: { a: Point; b: Point; colour: string; shift: number; label: string; kind: 'running' | 'queued'; progress?: number }) {
  const [a, b] = offset(props.a, props.b, props.shift);
  const line = trim(a, b, GAP, GAP + 6);
  const dot = props.progress !== undefined ? lerp(a, b, props.progress) : null;
  return (
    <g className={`path-next ${props.kind}`}>
      <line className="path-casing" {...line} />
      <line className="path-line" stroke={props.colour} {...line} />
      <Arrowhead at={{ x: line.x2, y: line.y2 }} from={{ x: line.x1, y: line.y1 }} colour={props.colour} />
      <circle className="path-target" cx={props.b.x} cy={props.b.y} r={25} stroke={props.colour} />
      {dot && <circle className="path-dot" cx={dot.x} cy={dot.y} r={9} fill={props.colour} />}
      {/* a waiting request's label sits under a running one's, as both may head for the same place */}
      <text className="path-label" x={props.b.x} y={props.b.y + (props.kind === 'running' ? 44 : 64)} textAnchor="middle">{props.label}</text>
    </g>
  );
}

function Arrowhead(props: { at: Point; from: Point; colour: string }) {
  const angle = (Math.atan2(props.at.y - props.from.y, props.at.x - props.from.x) * 180) / Math.PI;
  if (props.at.x === props.from.x && props.at.y === props.from.y) return null;
  return (
    <path d="M -12 -7 L 2 0 L -12 7 z" fill={props.colour} className="path-arrow"
          transform={`translate(${props.at.x} ${props.at.y}) rotate(${angle})`} />
  );
}

function offset(a: Point, b: Point, k: number): [Point, Point] {
  const length = dist(a, b) || 1;
  const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
  return [{ x: a.x + n.x * k, y: a.y + n.y * k }, { x: b.x + n.x * k, y: b.y + n.y * k }];
}

function progress(now: number, started: string, ends: string): number {
  const start = seconds(started);
  return Math.min(1, Math.max(0, (now - start) / Math.max(seconds(ends) - start, 0.001)));
}

// ---- the path so far, from the event log ----

/** token id → the places it was in, in order (consecutive repeats dropped). */
export function workpieceTrails(events: SimEvent[]): Map<string, string[]> {
  const trails = new Map<string, string[]>();
  const visit = (token: string, place: string) => {
    const trail = trails.get(token) ?? [];
    if (trail.at(-1) !== place) trail.push(place);
    trails.set(token, trail);
  };
  for (const event of events) {
    switch (event.type) {
      case 'SIMULATION_RESET':
        trails.clear();
        break;
      case 'TOKEN_PLACED':
        if (event.subject) trails.set(String(event.data.token), [event.subject]);
        break;
      case 'TRANSITION_COMPLETED':
        for (const produced of (event.data.produced as { place: string; token: string }[] | undefined) ?? []) {
          visit(produced.token, produced.place);
        }
        break;
      case 'TOKEN_REMOVED':
        trails.delete(String(event.data.token));
        break;
      case 'TOKEN_LOST':
        if (event.subject) trails.delete(event.subject);
        break;
    }
  }
  return trails;
}

// ---- the next step of a waiting request, by binding the net like the interpreter does ----

function waitingMoves(net: NetDefinition, kinds: Record<string, PlaceKind>, snapshot: Snapshot): Move[] {
  const requests = Object.entries(snapshot.marking)
    .filter(([place]) => kinds[place] === 'command' || kinds[place] === 'job')
    .flatMap(([, tokens]) => tokens);
  const order = [...net.transitions].sort((a, b) => b.priority - a.priority);
  const capacity = new Map(net.places.map((p) => [p.name, p.capacity]));
  const moves: Move[] = [];
  for (const request of requests) {
    for (const transition of order) {
      const bound = bind(transition, snapshot, kinds, capacity, request);
      if (bound) {
        moves.push(...bound);
        break; // the first that binds is the one the interpreter would fire
      }
    }
  }
  return moves;
}

/**
 * The workpiece moves of {@code transition} if it can take {@code request}: a simplified
 * NetInterpreter.tryBind that treats every machine (resource place) as free.
 */
function bind(transition: Transition, snapshot: Snapshot, kinds: Record<string, PlaceKind>,
              capacity: Map<string, number>, request: Token): Move[] | null {
  const parameters: Record<string, unknown> = {};
  const variables: Record<string, Token> = {};
  const lookup = (key: string): unknown => {
    const dot = key.indexOf('.');
    if (dot > 0 && variables[key.slice(0, dot)]) return variables[key.slice(0, dot)].attributes[key.slice(dot + 1)];
    return parameters[key];
  };
  const resolve = (template: string) => isTemplate(template) ? renderWith(template, lookup) : template;
  const occupied = (place: string) => (snapshot.marking[place] ?? []).length > 0;
  const matches = (expected: string, actual: unknown) => {
    const negated = expected.startsWith('!');
    const value = resolve(negated ? expected.slice(1) : expected);
    return value !== null && negated !== (value === String(actual));
  };
  const guardFor = (variable: string, candidate: Token) => Object.entries(transition.guard)
    .filter(([key]) => key.startsWith(`${variable}.`))
    .every(([key, expected]) => matches(expected, candidate.attributes[key.slice(variable.length + 1)]));

  if (transition.inhibitors.some((p) => !isTemplate(p) && occupied(p))) return null;

  const from: Record<string, string> = {};
  let usesRequest = false;
  const taken = new Set<string>();
  for (const arc of transition.inputs) {
    const place = resolve(arc.place);
    if (place === null) return null;
    if (!arc.variable && kinds[place] === 'resource') continue; // the machine may be busy now; it is the step after
    const tokens = (snapshot.marking[place] ?? []).filter((t) => !taken.has(t.id));
    const isRequestPlace = kinds[place] === 'command' || kinds[place] === 'job';
    const candidates = isRequestPlace ? tokens.filter((t) => t.id === request.id) : tokens;
    const token = candidates.find((t) => !arc.variable || guardFor(arc.variable, t));
    if (!token) return null;
    if (isRequestPlace) usesRequest = true;
    taken.add(token.id);
    if (arc.variable) {
      variables[arc.variable] = token;
      from[arc.variable] = place;
    }
    for (const [key, value] of Object.entries(token.attributes)) if (!(key in parameters)) parameters[key] = value;
  }
  if (!usesRequest) return null;
  const parameterGuard = Object.entries(transition.guard)
    .filter(([key]) => key.indexOf('.') <= 0)
    .every(([key, expected]) => matches(expected, lookup(key)));
  if (!parameterGuard) return null;
  for (const inhibitor of transition.inhibitors.filter(isTemplate)) {
    const place = resolve(inhibitor);
    if (place === null || occupied(place)) return null;
  }

  const moves: Move[] = [];
  const arriving: Record<string, number> = {};
  for (const arc of transition.outputs) {
    const place = resolve(arc.place);
    if (place === null) return null;
    arriving[place] = (arriving[place] ?? 0) + 1;
    const token = arc.variable ? variables[arc.variable] : undefined;
    if (token && kinds[place] === 'position' && from[arc.variable!] !== place) {
      moves.push({ token, from: from[arc.variable!], to: place, transition: transition.name });
    }
  }
  for (const [place, count] of Object.entries(arriving)) {
    const max = capacity.get(place) ?? 0;
    const leaving = Object.values(from).filter((p) => p === place).length;
    if (max > 0 && (snapshot.marking[place] ?? []).length - leaving + count > max) return null;
  }
  return moves;
}

function renderWith(template: string, lookup: (key: string) => unknown): string | null {
  const keys = [...template.matchAll(/\$\{([^}]+)}/g)].map((m) => m[1]);
  return render(template, Object.fromEntries(keys.map((k) => [k, lookup(k)])));
}
