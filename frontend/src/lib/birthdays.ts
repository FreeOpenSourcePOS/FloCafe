import api from '@/lib/api';

export interface UpcomingBirthday {
  id: string;
  name: string;
  nickname: string | null;
  birthday: string;
  in_days: number;
}

let cache: { at: number; rows: UpcomingBirthday[] } | null = null;

/** Birthdays in the next 7 days; cached for a minute so attaching customers does not refetch. */
export async function fetchWeekBirthdays(force = false): Promise<UpcomingBirthday[]> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.rows;
  const { data } = await api.get('/customers/birthdays', { params: { days: 7 } });
  cache = { at: Date.now(), rows: data.customers ?? [] };
  return cache.rows;
}
