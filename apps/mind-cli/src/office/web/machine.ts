import type { OfficeAgentStatus } from '@openclaw-mind/contracts';

/** What a seated agent is doing. `done` is not a mood: it means leave. */
export type Mood = 'working' | 'idle' | 'waiting';

/** The life of one agent in the room. Every change goes through `transition`. */
export type Phase =
  | { kind: 'entering'; then: Mood | 'leave' }
  | { kind: 'seated'; mood: Mood }
  | { kind: 'leaving'; rejoin: Mood | null }
  | { kind: 'gone' };

export type PhaseEvent =
  | { kind: 'status'; status: OfficeAgentStatus }
  | { kind: 'removed' }
  | { kind: 'arrivedAtSeat' }
  | { kind: 'reachedDoor' };

export function moodOf(status: OfficeAgentStatus): Mood | 'leave' {
  switch (status) {
    case 'working':
      return 'working';
    case 'idle':
      return 'idle';
    case 'waiting-human':
      return 'waiting';
    case 'done':
      return 'leave';
  }
}

export const initialPhase = (status: OfficeAgentStatus): Phase => ({ kind: 'entering', then: moodOf(status) });

export function transition(phase: Phase, event: PhaseEvent): Phase {
  switch (phase.kind) {
    case 'entering':
      if (event.kind === 'status') return { kind: 'entering', then: moodOf(event.status) };
      if (event.kind === 'removed') return { kind: 'entering', then: 'leave' };
      if (event.kind === 'arrivedAtSeat') return phase.then === 'leave' ? { kind: 'leaving', rejoin: null } : { kind: 'seated', mood: phase.then };
      return phase;
    case 'seated':
      if (event.kind === 'removed') return { kind: 'leaving', rejoin: null };
      if (event.kind === 'status') {
        const m = moodOf(event.status);
        return m === 'leave' ? { kind: 'leaving', rejoin: null } : { kind: 'seated', mood: m };
      }
      return phase;
    case 'leaving':
      // An agent that comes back while walking out turns round at the door instead of vanishing.
      if (event.kind === 'status') {
        const m = moodOf(event.status);
        return { kind: 'leaving', rejoin: m === 'leave' ? null : m };
      }
      if (event.kind === 'removed') return { kind: 'leaving', rejoin: null };
      if (event.kind === 'reachedDoor') return phase.rejoin ? { kind: 'entering', then: phase.rejoin } : { kind: 'gone' };
      return phase;
    case 'gone':
      return phase;
  }
}
