import { openBus } from '@openclaw-mind/agents';
import { HARNESS, isActive, type Job } from '@openclaw-mind/contracts';

/** The newest thing one agent told the harness about where it is. */
export interface ProgressLine {
  agent: string;
  status: 'working' | 'blocked';
  text: string;
  at: string;
  /** The bus message it came from. */
  id: string;
}

/**
 * Agents post `Progress` messages to the harness's inbox on the job's bus. This keeps the newest one per agent,
 * newest first. It reads the inbox and keeps nothing of its own, so any process can ask at any time. A job with no
 * team yet has no bus and no lines.
 */
export async function latestProgress(home: string, jobId: string): Promise<ProgressLine[]> {
  try {
    const { messages } = await openBus(home, jobId).read(HARNESS);
    const newest = new Map<string, ProgressLine>();
    for (const m of messages) if (m.type === 'Progress') newest.set(m.from, { agent: m.from, status: m.payload.status, text: m.payload.text, at: m.ts, id: m.id });
    return [...newest.values()].sort((a, b) => b.at.localeCompare(a.at));
  } catch {
    return [];
  }
}

/** Whether a job's agents are at work, which is when a progress line still means something. */
export const inFlight = (job: Job): boolean => isActive(job.phase) && job.phase !== 'intake';
