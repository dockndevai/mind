import { agents } from './agents.js';
import { approvals } from './approvals.js';
import { jobs } from './jobs.js';
import { machine, workers } from './machine.js';
import { decisions, ledger, lessons, routing } from './memory.js';
import { problems } from './problems.js';
import { projects } from './projects.js';
import { schedules } from './schedules.js';
import { triage } from './triage.js';
import type { Extractor } from './types.js';

export type { Extractor } from './types.js';

/**
 * Every source of the graph, in the order they merge: a later one adds to, and overrides the properties of, an earlier one.
 * The ledger comes after the jobs so its outcome wins over the one a phase implies. Adding a source means adding a row.
 */
export const EXTRACTORS: readonly Extractor[] = [projects, workers, machine, jobs, ledger, routing, decisions, lessons, agents, triage, schedules, approvals, problems];
