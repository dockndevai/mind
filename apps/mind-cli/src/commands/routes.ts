import { knownKinds, openMemory, renderRouteAdvice, renderRouteKinds, routeAdvice } from '@openclaw-mind/memory';

type Print = (line: string) => void;

export interface RoutesOptions {
  home: string;
  /** Omit to list the known kinds. */
  kind: string | undefined;
  orchestrator: string | undefined;
  json: boolean;
}

/** What the orchestrator would be told before choosing a lane: the advice for one kind, or the kinds recorded so far. */
export async function runRoutes(opts: RoutesOptions, print: Print): Promise<number> {
  const { records, malformed } = await openMemory(opts.home).routing.read();
  const advice = opts.kind === undefined ? undefined : routeAdvice(records, { kind: opts.kind, orchestrator: opts.orchestrator });
  const kinds = knownKinds(records, opts.orchestrator);
  if (opts.json) {
    print(JSON.stringify(advice ?? { kinds }, null, 2));
  } else if (advice !== undefined) {
    print(renderRouteAdvice(advice));
  } else {
    print(kinds.length === 0 ? 'No routing records yet.' : renderRouteKinds(kinds));
  }
  if (malformed.length > 0) print(`(skipped ${malformed.length} malformed line(s))`);
  return 0;
}
