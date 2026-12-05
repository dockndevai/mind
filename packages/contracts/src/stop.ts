import { z } from 'zod';

/** Who threw the kill switch: the user at the command line, or the persona on the user's word in chat. */
export const STOP_SOURCES = ['user-cli', 'persona'] as const;

/** `<MIND home>/state/stop.json`. The file existing means MIND is stopped; removing it is `mind resume`. */
export const stopStateSchema = z.object({
  stoppedAt: z.iso.datetime({ offset: true }),
  by: z.enum(STOP_SOURCES),
  reason: z.string().optional(),
});
export type StopState = z.infer<typeof stopStateSchema>;
