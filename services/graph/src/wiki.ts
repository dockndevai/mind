import { CONFIG_FILE_NAME, ENTITY_TYPES, GRAPH_WIKI_DIR, mindConfigSchema, type GraphNode } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeIfChanged } from './build.js';
import type { Graph } from './graph.js';

/** Pages in all, the index included. The graph can hold thousands of nodes; the wiki holds what an orchestrator would browse. */
export const MAX_WIKI_PAGES = 300;
/** Pages of each kind before recent jobs fill the rest, newest first. A project or repository is rarely one of hundreds. */
const PAGE_CAPS = { Project: 60, Repo: 80, Agent: 30, Skill: 60 } as const;
const MAX_PER_GROUP = 12;
const MAX_PAGE_CHARS = 16_000;
/** The first line of every file this module writes. A file without it is somebody else's and is never touched. */
export const WIKI_MARKER = '<!-- mind-graph: generated from state/graph, edits are overwritten -->';

export interface WikiPage {
  /** File name without `.md`, and the target of `[[links]]`. */
  name: string;
  text: string;
}

const hash6 = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 6);
const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
const clean = (s: string): string => s.replace(/[[\]|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
const day = (at: string | undefined): string => (at === undefined ? '' : at.slice(0, 10));

const degree = (g: Graph, id: string, relation: string, dir: 'out' | 'in'): number => ((dir === 'out' ? g.out : g.in).get(id) ?? []).filter((e) => e.relation === relation).length;
const newest = (a: GraphNode, b: GraphNode): number => (b.at ?? '').localeCompare(a.at ?? '') || (a.id < b.id ? -1 : 1);

/** Which nodes get a page, within the bound. */
function chosen(g: Graph, max: number): GraphNode[] {
  const all = [...g.nodes.values()];
  const of = (type: string, keep: (n: GraphNode) => boolean = () => true) => all.filter((n) => n.type === type && keep(n));
  const projects = of('Project').sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, PAGE_CAPS.Project);
  // A repository worth a page is one a job ran in or a project owns, not each of the hundred checkouts the machine scan found.
  const repos = of('Repo', (n) => degree(g, n.id, 'works_on', 'in') + degree(g, n.id, 'belongs_to', 'out') > 0)
    .sort((a, b) => degree(g, b.id, 'works_on', 'in') - degree(g, a.id, 'works_on', 'in') || (a.id < b.id ? -1 : 1))
    .slice(0, PAGE_CAPS.Repo);
  const agents = of('Agent', (n) => n.props['kind'] === 'orchestrator' || n.props['kind'] === 'resident').sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, PAGE_CAPS.Agent);
  const skills = of('Skill', (n) => n.props['library'] === true || degree(g, n.id, 'used_skill', 'in') > 0)
    .sort((a, b) => degree(g, b.id, 'used_skill', 'in') - degree(g, a.id, 'used_skill', 'in') || (a.id < b.id ? -1 : 1))
    .slice(0, PAGE_CAPS.Skill);
  const fixed = [...projects, ...repos, ...agents, ...skills];
  const jobs = of('Job').sort(newest).slice(0, Math.max(0, max - fixed.length));
  return [...fixed, ...jobs].slice(0, max);
}

/** The wiki as pages: one per project, repository, resident or orchestrator, skill and recent job, linked by `[[name|label]]`, and an index. Pure. */
export function renderWiki(g: Graph, max: number = MAX_WIKI_PAGES): WikiPage[] {
  const nodes = chosen(g, Math.max(0, max - 1));
  const names = new Map<string, string>();
  const taken = new Set<string>(['graph-index']);
  for (const n of nodes) {
    const key = n.id.slice(ENTITY_TYPES[n.type].prefix.length + 1);
    const base = `${ENTITY_TYPES[n.type].prefix}-${n.type === 'Repo' ? `${safe(n.label) || 'repo'}-${hash6(key)}` : safe(key)}`;
    const name = taken.has(base) ? `${base}-${hash6(n.id)}` : base;
    taken.add(name);
    names.set(n.id, name);
  }
  const link = (n: GraphNode): string => {
    const name = names.get(n.id);
    return name === undefined ? `${clean(n.label)} (${n.type})` : `[[${name}|${clean(n.label)}]]`;
  };
  const summary = (n: GraphNode): string => {
    const shown = ENTITY_TYPES[n.type].display.flatMap((k) => (typeof n.props[k] === 'object' || n.props[k] === undefined ? [] : [`${n.props[k]}`]));
    return [day(n.at), ...shown].filter((x) => x !== '').join(', ');
  };

  const pages = nodes.map((n): WikiPage => {
    const out: string[] = [WIKI_MARKER, `# ${clean(n.label)}`, '', `${n.type} \`${n.id}\`${n.at === undefined ? '' : `, ${day(n.at)}`}`, ''];
    const props = Object.entries(n.props).filter(([, v]) => !Array.isArray(v) || v.length > 0);
    for (const [k, v] of props) out.push(`- ${k}: ${Array.isArray(v) ? v.join(', ') : clean(String(v))}`);
    if (props.length > 0) out.push('');
    const groups = new Map<string, { other: GraphNode }[]>();
    for (const [dir, edges] of [['→', g.out.get(n.id) ?? []], ['←', g.in.get(n.id) ?? []]] as const) {
      for (const e of edges) {
        const other = g.nodes.get(dir === '→' ? e.to : e.from);
        if (other !== undefined) groups.set(`${dir} ${e.relation}`, [...(groups.get(`${dir} ${e.relation}`) ?? []), { other }]);
      }
    }
    for (const [heading, items] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
      out.push(`## ${heading}`);
      const sorted = items.map((i) => i.other).sort(newest);
      for (const o of sorted.slice(0, MAX_PER_GROUP)) out.push(`- ${link(o)}${summary(o) === '' ? '' : ` (${summary(o)})`}`);
      if (sorted.length > MAX_PER_GROUP) out.push(`- … and ${sorted.length - MAX_PER_GROUP} more: ask mind_graph_neighbors`);
      out.push('');
    }
    return { name: names.get(n.id) as string, text: `${out.join('\n').slice(0, MAX_PAGE_CHARS).trimEnd()}\n` };
  });

  const index = [WIKI_MARKER, '# Knowledge graph', '', 'Generated from MIND\'s own state (`state/graph`). Use `mind_graph_find`, `mind_graph_neighbors` and `mind_graph_similar_jobs` for more than these pages show.', ''];
  for (const type of ['Project', 'Repo', 'Agent', 'Skill', 'Job'] as const) {
    const mine = nodes.filter((n) => n.type === type);
    if (mine.length === 0) continue;
    index.push(`## ${type}s`, ...mine.slice(0, 40).map((n) => `- ${link(n)}`), ...(mine.length > 40 ? [`- … ${mine.length - 40} more pages in this folder`] : []), '');
  }
  return [{ name: 'graph-index', text: `${index.join('\n').trimEnd()}\n` }, ...pages];
}

export interface WikiWrite {
  orchestrators: string[];
  written: number;
  removed: number;
}

/** The workspace folders of the configured orchestrators that exist. */
async function workspaces(home: string): Promise<string[]> {
  const config = await readJsonFile(join(home, CONFIG_FILE_NAME), mindConfigSchema.nullable(), null).catch(() => null);
  const found: string[] = [];
  for (const o of config?.orchestrators ?? []) {
    if (/^[a-z0-9][a-z0-9-]*$/.test(o.id) && (await stat(join(home, 'agents', o.id)).then((s) => s.isDirectory(), () => false))) found.push(o.id);
  }
  return found;
}

/**
 * Writes the pages into each orchestrator's `memory/graph/` and removes pages of its own that the graph no longer has.
 * A file is MIND's only if it starts with the marker: any other file there, and anything outside the folder, is left alone,
 * and a page whose name an unmarked file already holds is skipped.
 */
export async function writeWiki(home: string, pages: readonly WikiPage[]): Promise<WikiWrite> {
  const result: WikiWrite = { orchestrators: [], written: 0, removed: 0 };
  const want = new Set(pages.map((p) => `${p.name}.md`));
  for (const id of await workspaces(home)) {
    const dir = join(home, 'agents', id, 'memory', GRAPH_WIKI_DIR);
    await mkdir(dir, { recursive: true });
    const present = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.md'));
    const owned = new Set<string>();
    for (const f of present) {
      const head = (await readFile(join(dir, f), 'utf8').catch(() => '')).split('\n', 1)[0];
      if (head === WIKI_MARKER) owned.add(f);
    }
    for (const f of owned) {
      if (!want.has(f)) {
        await rm(join(dir, f), { force: true });
        result.removed += 1;
      }
    }
    for (const p of pages) {
      const file = `${p.name}.md`;
      if (present.includes(file) && !owned.has(file)) continue;
      if (await writeIfChanged(join(dir, file), p.text)) result.written += 1;
    }
    result.orchestrators.push(id);
  }
  return result;
}
