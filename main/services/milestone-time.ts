import { parseDbTimestamp } from '../db';

/** The earlier of two milestone times, in the text form the milestones read. Either may be absent. */
export function earlierMilestoneTime(
  row: string | null | undefined,
  memory: string | undefined,
): string | undefined {
  if (!row) return memory;
  if (!memory) return row;
  return parseDbTimestamp(row) <= parseDbTimestamp(memory) ? row : memory;
}
