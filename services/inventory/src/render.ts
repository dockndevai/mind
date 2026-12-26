import type { RepoRecord, ReposFile } from '@openclaw-mind/contracts';
import type { Inventory } from './inventory.js';
import { formatUptime, gb, kbHuman, type ProcessGroup } from './parse.js';

/** The scan time in UTC and as an exact ISO instant, so a reader in any timezone can tell how old the scan is. */
const stamp = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC (${d.toISOString()}; compare with the current time before calling it old)`;
const cell = (text: string | undefined, max = 70): string => (text ?? '').replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const table = (head: string[], rows: string[][]): string[] => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
const list = (items: readonly string[], empty = 'none'): string => (items.length === 0 ? empty : items.join(', '));

function processes(rows: readonly ProcessGroup[], by: 'cpu' | 'mem'): string[] {
  if (rows.length === 0) return ['unavailable'];
  return table(['Process', by === 'cpu' ? '% CPU' : '% memory', 'Instances'], rows.map((r) => [cell(r.name), (by === 'cpu' ? r.cpu : r.mem).toFixed(1), String(r.count)]));
}

/** `machine.md`: what the computer is, what is on it and how it is doing, as of one scan. */
export function renderMachine(inv: Inventory, at: Date): string {
  const hw = inv.hardware;
  const cores = hw.cores === undefined ? undefined : `${hw.cores}${hw.performanceCores === undefined ? '' : ` (${hw.performanceCores} performance, ${hw.efficiencyCores ?? 0} efficiency)`}`;
  const out: string[] = [
    '# This machine',
    '',
    `Scanned ${stamp(at)}. \`mind machine scan\` rewrites this file; do not edit it. Repositories are in \`repos.md\`.`,
    '',
    '## Hardware and system',
    '',
    `- Model: ${hw.model ?? 'unavailable'}${hw.identifier === undefined || hw.identifier === hw.model ? '' : ` (${hw.identifier})`}`,
    `- Chip: ${hw.chip ?? 'unavailable'}${hw.arch === undefined ? '' : `, ${hw.arch}`}`,
    `- System: ${inv.os ?? 'unavailable'}`,
    `- CPU cores: ${cores ?? 'unavailable'}`,
    `- Memory: ${hw.memoryBytes === undefined ? 'unavailable' : gb(hw.memoryBytes)}`,
    `- Uptime: ${inv.uptimeSeconds === undefined ? 'unavailable' : formatUptime(inv.uptimeSeconds)}`,
    `- Load average (1, 5, 15 min): ${inv.loadAverage === undefined ? 'unavailable' : inv.loadAverage.join(', ')}`,
    '',
    '## Memory pressure',
    '',
  ];
  const { pressure, freePercent, vm } = inv.memory;
  if (pressure === undefined && freePercent === undefined && vm === undefined) out.push('unavailable');
  else {
    if (pressure !== undefined) out.push(`- Pressure: ${pressure}`);
    if (freePercent !== undefined) out.push(`- Free: ${freePercent}%`);
    if (vm !== undefined) out.push(`- Free ${gb(vm.freeBytes)}, active ${gb(vm.activeBytes)}, inactive ${gb(vm.inactiveBytes)}, wired ${gb(vm.wiredBytes)}, compressed ${gb(vm.compressedBytes)}`);
  }
  out.push('', '## Disks', '');
  out.push(...(inv.disks.length === 0 ? ['unavailable'] : table(['Volume', 'Size', 'Used', 'Free', 'Used %', 'Mounted on'], inv.disks.map((d) => [cell(d.filesystem), d.size, d.used, d.available, d.capacity, cell(d.mount)]))));
  out.push('', '## Largest folders in the home directory', '');
  out.push(...(inv.homeFolders.length === 0 ? ['unavailable'] : table(['Folder', 'Size'], inv.homeFolders.map((f) => [cell(f.name), kbHuman(f.kb)]))));
  if (inv.homeFoldersSkipped.length > 0) out.push('', `Not sized: ${inv.homeFoldersSkipped.map((s) => cell(s)).join(', ')}.`);
  out.push('', `## Installed apps (${inv.apps.length})`, '', inv.apps.length === 0 ? 'none found' : inv.apps.map((a) => cell(a)).join(', '));
  const { formulae, casks } = inv.brew;
  // Linux machines rarely have Homebrew, so its absence is only worth a line where a probe was expected to answer.
  if (formulae !== undefined || casks !== undefined || inv.unavailable.includes('Homebrew')) out.push('', '## Homebrew', '');
  if (formulae === undefined && casks === undefined) {
    if (inv.unavailable.includes('Homebrew')) out.push('unavailable');
  } else out.push(`- Formulae (${formulae?.length ?? 0}): ${list(formulae ?? [])}`, `- Casks (${casks?.length ?? 0}): ${list(casks ?? [])}`);
  out.push('', '## Runtimes and tools', '');
  const present = inv.tools.filter((t) => t.version !== undefined);
  out.push(...(present.length === 0 ? ['none found'] : present.map((t) => `- ${t.name}: ${cell(t.version, 120)}`)));
  if (inv.nodeVersions.length > 0) out.push(`- node versions under nvm: ${inv.nodeVersions.join(', ')}`);
  const missing = inv.tools.filter((t) => t.version === undefined).map((t) => t.name);
  if (missing.length > 0) out.push('', `Not installed or not responding: ${missing.join(', ')}.`);
  out.push('', '## Busiest processes', '', 'Executable names only, with helper processes of one program added together.', '', '### By CPU', '', ...processes(inv.topCpu, 'cpu'), '', '### By memory', '', ...processes(inv.topMemory, 'mem'));
  if (inv.unavailable.length > 0) out.push('', `Could not read: ${inv.unavailable.join(', ')}.`);
  return `${out.join('\n')}\n`;
}

const state = (r: RepoRecord): string => {
  if (r.dirty === undefined) return 'unknown';
  const sync = [r.ahead ? `ahead ${r.ahead}` : '', r.behind ? `behind ${r.behind}` : ''].filter(Boolean).join(', ');
  return `${r.dirty ? `dirty (${r.changedFiles ?? '?'})` : 'clean'}${sync === '' ? '' : `, ${sync}`}`;
};
const kindNote = (r: RepoRecord): string =>
  r.kind === 'worktree' ? `worktree of ${r.mainCheckout ?? 'another checkout'}` : r.kind === 'submodule' ? 'submodule' : r.nestedIn === undefined ? '' : `nested in ${r.nestedIn}`;

/** `repos.md`: every repository found, newest commit first. */
export function renderRepos(file: ReposFile): string {
  const out: string[] = [
    '# Git repositories on this machine',
    '',
    `Scanned ${stamp(new Date(file.scannedAt))}. Looked in ${file.roots.join(', ')}, ${file.maxDepth} levels deep. \`mind machine scan\` rewrites this file. Newest commit first.`,
    '',
    'To work on a project, find its checkout here before you create or clone anything. `mind_repo_find` matches a name to these.',
    '',
    `${file.repos.length} repositories${file.repos.some((r) => r.project !== undefined) ? `, ${file.repos.filter((r) => r.project !== undefined).length} registered as MIND projects` : ''}.${file.truncated ? ' The scan ran out of time, so the list may be incomplete.' : ''}${file.unreadable > 0 ? ` ${file.unreadable} folders could not be read.` : ''}`,
    '',
  ];
  out.push(
    ...table(
      ['Repository', 'Path', 'Branch', 'State', 'Last commit', 'Origin', 'MIND project', 'Note'],
      file.repos.map((r) => [
        cell(r.name),
        cell(r.path, 200),
        cell(r.detached === true ? '(detached)' : r.branch === undefined ? '' : `${r.branch}${r.upstream === undefined ? '' : ` -> ${r.upstream}`}`, 80),
        state(r),
        cell(r.lastCommitAt === undefined ? '' : `${r.lastCommitAt.slice(0, 10)} ${r.lastCommitSubject ?? ''}`, 80),
        cell(r.remote, 100),
        cell(r.project),
        cell(kindNote(r), 200),
      ]),
    ),
  );
  return `${out.join('\n')}\n`;
}
