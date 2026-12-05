import { ENTITY_TYPE_NAMES, ENTITY_TYPES, entityTypeSchema, parseEntityId, type EntityType } from '@openclaw-mind/contracts';
import { find, loadGraph, neighbors, nodeText, readMeta, rebuildGraph, resolveSince, similarJobs } from '@openclaw-mind/graph';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

type Print = (line: string) => void;

export interface GraphOptions {
  home: string;
  action: string | undefined;
  args: string[];
  depth: string | undefined;
  since: string | undefined;
  repo: string | undefined;
  project: string | undefined;
  type: string | undefined;
  text: string | undefined;
  skills: string | undefined;
}

const USAGE = `Usage:
  mind graph build [--home <dir>]
  mind graph find <type> [text...] [--since 30d] [--home <dir>]
  mind graph show <id> [--depth 1..3] [--since 30d] [--home <dir>]
  mind graph similar [--repo <path>] [--project <name>] [--type feature|review|cleanup] [--skills a,b] [--text "..."] [--home <dir>]
Types: ${ENTITY_TYPE_NAMES.join(', ')}. An id reads <type>:<key>, such as job:<id>, repo:/abs/path, project:<name>, skill:<name>.
build derives the graph from MIND's own files into state/graph/ and the memory wiki pages in each orchestrator's memory/graph/.
The watcher does it every graph.rebuildEveryMinutes (15). The other commands read the graph the last build wrote.`;

const NONE = 'There is no graph yet. Run `mind graph build`; the watcher then keeps it up to date.';

/** `mind graph build|find|show|similar`. */
export async function runGraph(opts: GraphOptions, print: Print): Promise<number> {
  if (opts.action === 'build') {
    const r = await rebuildGraph(opts.home);
    const total = (o: Record<string, number>): number => Object.values(o).reduce((a, b) => a + b, 0);
    print(`Built the graph: ${total(r.meta.counts.nodes)} nodes, ${total(r.meta.counts.edges)} edges.`);
    print(`Nodes: ${Object.entries(r.meta.counts.nodes).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}.`);
    if (r.meta.wikiPages !== undefined) print(`Memory wiki: ${r.meta.wikiPages} pages for ${r.wiki.orchestrators.length} orchestrator${r.wiki.orchestrators.length === 1 ? '' : 's'} (${r.wiki.written} written, ${r.wiki.removed} removed).`);
    for (const s of r.meta.skipped) print(`Skipped ${s.source}: ${s.reason}`);
    if (r.meta.droppedEdges > 0) print(`${r.meta.droppedEdges} edges dropped because an end was not known.`);
    if (r.meta.lastError !== undefined) print(`Problem: ${r.meta.lastError}`);
    return 0;
  }
  if (opts.action !== 'find' && opts.action !== 'show' && opts.action !== 'similar') {
    print(USAGE);
    return opts.action === undefined ? 0 : 2;
  }
  const graph = await loadGraph(opts.home);
  if (graph.nodes.size === 0) {
    print(NONE);
    return 1;
  }
  const meta = await readMeta(opts.home);
  const since = resolveSince(opts.since);
  if (opts.since !== undefined && since === undefined) {
    print(`--since "${opts.since}" is not a date or a span like 30d, 12h or 2w.`);
    return 2;
  }
  if (opts.action === 'find') {
    const [typeWord, ...words] = opts.args;
    const type = typeWord === undefined || typeWord === 'any' ? undefined : ENTITY_TYPE_NAMES.find((t) => t.toLowerCase() === typeWord.toLowerCase());
    if (typeWord !== undefined && typeWord !== 'any' && type === undefined) {
      print(`"${typeWord}" is not an entity type. Use one of ${ENTITY_TYPE_NAMES.join(', ')}, or any.`);
      return 2;
    }
    const r = find(graph, { ...(type === undefined ? {} : { type: entityTypeSchema.parse(type) as EntityType }), text: words.join(' '), since });
    print(`${r.total} match${r.total === 1 ? '' : 'es'}${r.total > r.nodes.length ? `, showing ${r.nodes.length}` : ''}${meta?.builtAt === undefined ? '' : ` (graph built ${meta.builtAt.slice(0, 16).replace('T', ' ')})`}.`);
    for (const n of r.nodes) print(nodeText(n));
    return 0;
  }
  if (opts.action === 'show') {
    const id = parseEntityId(opts.args[0] ?? '');
    if (id === undefined) {
      print(`Give an entity id, such as job:<id>, repo:/abs/path or project:<name>. Types: ${ENTITY_TYPE_NAMES.map((t) => ENTITY_TYPES[t].idFormat).join(', ')}.`);
      return 2;
    }
    const depth = opts.depth === undefined ? 1 : Number(opts.depth);
    if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
      print('--depth is 1, 2 or 3.');
      return 2;
    }
    const r = neighbors(graph, id, { depth, since, limit: 100 });
    if (r.root === undefined) {
      print(`${id} is not in the graph.`);
      return 1;
    }
    print(nodeText(r.root));
    for (const [k, v] of Object.entries(r.root.props)) print(`  ${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    for (const h of r.hits) print(`${'  '.repeat(h.depth)}${h.via.from === h.node.id ? '<-' : '->'} ${h.via.relation}${h.via.props === undefined ? '' : ` ${JSON.stringify(h.via.props)}`}  ${nodeText(h.node)}`);
    if (r.hits.length === 0) print('  Nothing is connected to it in that window.');
    if (r.truncated) print('  More is connected than shown. Narrow it with --since or a smaller --depth.');
    return 0;
  }
  const repo = opts.repo === undefined ? undefined : await realpath(resolve(opts.repo)).catch(() => resolve(opts.repo as string));
  const found = similarJobs(graph, { repo, project: opts.project, type: opts.type, skills: opts.skills?.split(',').map((s) => s.trim()).filter((s) => s !== ''), text: opts.text }, 10);
  if (found.length === 0) print('No past job shares anything with that.');
  for (const s of found) print(`${s.score.toFixed(2)}  ${s.outcome.padEnd(10)}  ${nodeText(s.job)}  [${s.reasons.join('; ')}]`);
  return 0;
}
