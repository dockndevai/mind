import { ENTITY_TYPES, type GraphNode } from '@openclaw-mind/contracts';

const day = (at: string | undefined): string => (at === undefined ? '' : at.slice(0, 10));

/** A node as one line a person can scan: id, label, then the properties its type shows. */
export function nodeText(n: GraphNode): string {
  const shown = ENTITY_TYPES[n.type].display.flatMap((k) => (n.props[k] === undefined || Array.isArray(n.props[k]) ? [] : [`${k} ${n.props[k]}`]));
  const meta = [day(n.at), ...shown].filter((x) => x !== '').join(', ');
  return `${n.id}  ${n.label}${meta === '' ? '' : ` (${meta})`}`;
}

/** What a tool or a command returns for a node: everything it has, plain. */
export const nodeView = (n: GraphNode) => ({ id: n.id, type: n.type, label: n.label, ...(n.at === undefined ? {} : { at: n.at }), props: n.props });
