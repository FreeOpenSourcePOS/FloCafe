import type { Page, Route } from '@playwright/test';
import type { RoadmapAccess, RoadmapItem, RoadmapPage } from '../../../shared/roadmap';

/** The roadmap API is mocked; FloAdmin, offline mode and vote storage are the backend suites' job. */

const API = /\/api\/roadmap(\/|\?|$)/;

export type ListRequest = { group: string; q: string; page: string };
export type VoteRequest = { id: string; body: unknown };

export type Mock = {
  access: RoadmapAccess;
  totalPages: number;
  voteFails: boolean;
  countsFrom: string | null;
  lists: ListRequest[];
  votes: VoteRequest[];
  /** Origins the panel called, one per request. */
  origins: string[];
  /** Holds the reply until released, to order replies in a test. */
  holdSearch: Map<string, Promise<void>>;
  holdVote: Promise<void> | null;
};

function item(id: string, patch: Partial<RoadmapItem> = {}): RoadmapItem {
  return {
    id,
    title: `Feature ${id}`,
    summary: `Summary of ${id}`,
    category: 'Orders',
    status: 'under_review',
    note: null,
    issue_number: null,
    issue_url: null,
    can_vote: true,
    voted: false,
    store_count: 4,
    ...patch,
  };
}

function itemsFor({ group, q, page }: ListRequest): RoadmapItem[] {
  if (q === 'nothing') return [];
  if (q) return [item(`match-${q}`)];
  if (group === 'planned') return [item('planned', { status: 'in_progress', can_vote: false })];
  if (group === 'shipped') return [item('shipped', { status: 'shipped', can_vote: false })];
  if (page !== '1') return [item(`page-${page}`)];
  return [item('one'), item('two', { note: 'A note about two', store_count: 1 })];
}

export async function mockRoadmap(page: Page, options: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = {
    access: 'open',
    totalPages: 1,
    voteFails: false,
    countsFrom: null,
    lists: [],
    votes: [],
    origins: [],
    holdSearch: new Map(),
    holdVote: null,
    ...options,
  };
  await page.route(API, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    mock.origins.push(url.origin);
    if (request.method() === 'PUT') {
      const id = url.pathname.split('/').at(-2)!;
      const body = request.postDataJSON() as { voted: boolean };
      mock.votes.push({ id, body });
      await mock.holdVote;
      if (mock.voteFails) {
        await route.fulfill({ status: 500, json: { error: 'server text', code: 'unknown' } });
        return;
      }
      // Deliberately not the optimistic +1, to show the server's number wins.
      await route.fulfill({ json: { id, voted: body.voted, store_count: body.voted ? 9 : 4 } });
      return;
    }
    const query = {
      group: url.searchParams.get('group') ?? '',
      q: url.searchParams.get('q') ?? '',
      page: url.searchParams.get('page') ?? '',
    };
    mock.lists.push(query);
    await mock.holdSearch.get(query.q);
    const items = itemsFor(query);
    const json: RoadmapPage = {
      access: mock.access,
      items,
      page: Number(query.page),
      total: items.length,
      total_pages: mock.totalPages,
      votes_count_from: mock.countsFrom,
    };
    await route.fulfill({ json });
  });
  return mock;
}
