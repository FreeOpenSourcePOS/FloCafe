/** The FloCafe roadmap: reads and votes against FloAdmin, with the bundled list as the fallback. */

import * as crypto from 'node:crypto';
import { app } from 'electron';
import {
  ROADMAP_GROUP_STATUSES,
  ROADMAP_PAGE_SIZE,
  type RoadmapAccess,
  type RoadmapErrorCode,
  type RoadmapFeature,
  type RoadmapGroup,
  type RoadmapItem,
  type RoadmapPage,
  type RoadmapStatus,
  type RoadmapVoteResult,
} from '../../shared/roadmap';
import snapshot from '../../shared/roadmap-snapshot.json';
import { getSettingValue, insertSettingIfMissing } from '../db';
import { cloudOn } from './ai/credits/availability';
import { buildSignedHeaders } from './cloud-signer';
import { DEFAULT_CLOUD_SERVER_URL, normalizeCloudServerUrl } from './cloud-sync';
import { getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';

export const ROADMAP_STAFF_SECRET_SETTING = 'roadmap_staff_secret';
export const ROADMAP_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

const ISSUE_URL_PREFIX = 'https://github.com/FreeOpenSourcePOS/FloCafe/issues/';
const STATUSES: readonly string[] = [
  'under_review',
  'planned',
  'in_progress',
  'shipped',
  'declined',
];
const CACHE_TTL_MS = 60 * 60_000;
const CACHE_MAX_ENTRIES = 200;
const REQUEST_TIMEOUT_MS = 9_000;
const RESPONSE_MAX_BYTES = 512 * 1024;

export type RoadmapQuery = { group: RoadmapGroup; q: string; page: number };

export class RoadmapError extends Error {
  constructor(
    readonly code: RoadmapErrorCode,
    readonly retryAfter?: string,
  ) {
    super(code);
    this.name = 'RoadmapError';
  }
}

type CacheEntry = { at: number; identity: string; page: RoadmapPage };

const cache = new Map<string, CacheEntry>();
// Bumped by every vote, so a read that started before it cannot cache what it saw.
let generation = 0;

export function clearRoadmapCache(): void {
  cache.clear();
  generation += 1;
}

/** Opaque per-person ID: FloAdmin cannot turn it back into a user. */
export function roadmapStaffId(userId: string): string {
  if (!getSettingValue(ROADMAP_STAFF_SECRET_SETTING)) {
    insertSettingIfMissing(ROADMAP_STAFF_SECRET_SETTING, crypto.randomBytes(32).toString('hex'));
  }
  const secret = getSettingValue(ROADMAP_STAFF_SECRET_SETTING);
  if (!secret) throw new Error('Roadmap staff secret is unavailable');
  return crypto.createHmac('sha256', secret).update(userId).digest('hex');
}

/** Why nothing may be sent right now, or null. */
function blocker(): 'offline' | 'cloud_off' | null {
  if (isOfflineMode()) return 'offline';
  return cloudOn() ? null : 'cloud_off';
}

/** Only an unpackaged build or a test run honours the override. */
function baseUrl(): string {
  const override = process.env.FLO_ROADMAP_BASE_URL?.trim();
  if (override && (!app.isPackaged || process.env.NODE_ENV === 'test'))
    return normalizeCloudServerUrl(override);
  return normalizeCloudServerUrl(getSettingValue('cloud_server_url') || DEFAULT_CLOUD_SERVER_URL);
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > RESPONSE_MAX_BYTES) throw new Error('Roadmap response is too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function send(
  method: 'GET' | 'PUT',
  path: string,
  body: string,
  signal?: AbortSignal,
): Promise<Response> {
  const url = new URL(path, `${baseUrl()}/`);
  const signed = buildSignedHeaders(
    getSettingValue('cloud_api_key') ?? '',
    getSettingValue('cloud_pos_hash') ?? '',
    method,
    `${url.pathname}${url.search}`,
    body,
  );
  return fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.any([
      getOfflineModeAbortSignal(),
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ]),
    headers: method === 'PUT' ? { ...signed, 'Content-Type': 'application/json' } : signed,
    body: method === 'PUT' ? body : undefined,
  });
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

function parseFeature(value: unknown): RoadmapFeature | null {
  if (!isObject(value)) return null;
  const { id, title, summary, category, status, note, issue_number, issue_url } = value;
  if (typeof id !== 'string' || !ROADMAP_ID_RE.test(id)) return null;
  if (!isText(title, 300) || !title || !isText(summary, 600) || !isText(category, 100)) return null;
  if (typeof status !== 'string' || !STATUSES.includes(status)) return null;
  if (note !== null && !isText(note, 1000)) return null;
  if (issue_number !== null && !isCount(issue_number)) return null;
  return {
    id,
    title,
    summary,
    category,
    status: status as RoadmapStatus,
    note,
    issue_number,
    issue_url:
      typeof issue_url === 'string' && issue_url.startsWith(ISSUE_URL_PREFIX) ? issue_url : null,
  };
}

function parseItem(value: unknown): RoadmapItem | null {
  const feature = parseFeature(value);
  if (!feature) return null;
  const { can_vote, voted, store_count } = value as Record<string, unknown>;
  if (typeof can_vote !== 'boolean' || typeof voted !== 'boolean' || !isCount(store_count)) {
    return null;
  }
  return { ...feature, can_vote, voted, store_count };
}

function parsePage(value: unknown): RoadmapPage {
  if (
    !isObject(value) ||
    !Array.isArray(value.items) ||
    !isCount(value.page) ||
    !isCount(value.total) ||
    !isCount(value.total_pages)
  ) {
    throw new Error('Malformed roadmap response');
  }
  const from = value.votes_count_from;
  return {
    access: 'open',
    items: value.items
      .slice(0, ROADMAP_PAGE_SIZE)
      .map(parseItem)
      .filter((item): item is RoadmapItem => item !== null),
    page: value.page,
    total: value.total,
    total_pages: value.total_pages,
    votes_count_from: isText(from, 40) && Number.isFinite(Date.parse(from)) ? from : null,
  };
}

/** The list shipped with the release, filtered and paged the way FloAdmin does it. */
export function bundledRoadmapPage(
  query: RoadmapQuery,
  access: RoadmapAccess,
  items: readonly unknown[] = snapshot.items,
): RoadmapPage {
  const needle = query.q.toLowerCase();
  const matches = items
    .map(parseFeature)
    .filter((item): item is RoadmapFeature => item !== null)
    .filter(
      (item) =>
        ROADMAP_GROUP_STATUSES[query.group].includes(item.status) &&
        [item.title, item.summary, item.category].some((text) =>
          text.toLowerCase().includes(needle),
        ),
    );
  const start = (query.page - 1) * ROADMAP_PAGE_SIZE;
  return {
    access,
    items: matches
      .slice(start, start + ROADMAP_PAGE_SIZE)
      .map((item) => ({ ...item, can_vote: false, voted: false, store_count: null })),
    page: query.page,
    total: matches.length,
    total_pages: Math.ceil(matches.length / ROADMAP_PAGE_SIZE),
    votes_count_from: null,
  };
}

function locked(page: RoadmapPage, access: RoadmapAccess): RoadmapPage {
  return { ...page, access, items: page.items.map((item) => ({ ...item, can_vote: false })) };
}

/** Who a cached page belongs to: server, store and person. */
function identityKey(staffId: string): string {
  let server = '';
  try {
    server = baseUrl();
  } catch {
    // A bad server setting is reported by the request itself.
  }
  return JSON.stringify([server, getSettingValue('cloud_pos_hash') ?? '', staffId]);
}

export async function readRoadmap(
  userId: string,
  query: RoadmapQuery,
  signal?: AbortSignal,
): Promise<RoadmapPage> {
  const staffId = roadmapStaffId(userId);
  const identity = identityKey(staffId);
  const key = JSON.stringify([identity, query.group, query.q, query.page]);
  const cached = cache.get(key);
  const fallback = (access: RoadmapAccess) =>
    cached ? locked(cached.page, access) : bundledRoadmapPage(query, access);

  const blocked = blocker();
  if (blocked) return fallback(blocked);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.page;

  const started = generation;
  try {
    const params = new URLSearchParams({
      group: query.group,
      page: String(query.page),
      staff_id: staffId,
    });
    if (query.q) params.set('q', query.q);
    const response = await send('GET', `/api/pos/roadmap?${params}`, '', signal);
    if (!response.ok) {
      await response.body?.cancel();
      return fallback('unreachable');
    }
    const page = parsePage(await readBoundedJson(response));
    if (started === generation) {
      cache.delete(key);
      cache.set(key, { at: Date.now(), identity, page });
      if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
    }
    return page;
  } catch {
    // Cloud services or Offline mode may have changed while the request ran.
    return fallback(blocker() ?? 'unreachable');
  }
}

/** Expires every page, keeping them as the last known copy with the new vote applied. */
function applyVote(identity: string, vote?: RoadmapVoteResult): void {
  generation += 1;
  for (const entry of cache.values()) {
    entry.at = 0;
    if (!vote) continue;
    entry.page = {
      ...entry.page,
      items: entry.page.items.map((item) =>
        item.id !== vote.id
          ? item
          : {
              ...item,
              store_count: vote.store_count,
              voted: entry.identity === identity ? vote.voted : item.voted,
            },
      ),
    };
  }
}

async function voteFailure(response: Response): Promise<RoadmapError> {
  const body = await readBoundedJson(response).catch(() => null);
  const code = isObject(body) ? body.code : undefined;
  if (response.status === 404 && code === 'feature_not_found') return new RoadmapError(code);
  if (response.status === 409 && (code === 'voting_closed' || code === 'vote_limit_reached')) {
    return new RoadmapError(code);
  }
  if (response.status === 429) {
    const wait = response.headers.get('retry-after');
    return new RoadmapError('rate_limited', wait && /^\d{1,6}$/.test(wait) ? wait : undefined);
  }
  // Anything else, including a refused signature, is our trouble and not the signed-in person's.
  return new RoadmapError('unreachable');
}

export async function voteRoadmap(
  userId: string,
  id: string,
  voted: boolean,
  signal?: AbortSignal,
): Promise<RoadmapVoteResult> {
  const blocked = blocker();
  if (blocked) throw new RoadmapError(blocked);
  const staffId = roadmapStaffId(userId);
  const identity = identityKey(staffId);
  try {
    const response = await send(
      'PUT',
      `/api/pos/roadmap/${id}/vote`,
      JSON.stringify({ staff_id: staffId, voted }),
      signal,
    );
    if (!response.ok) {
      const failure = await voteFailure(response);
      if (failure.code === 'feature_not_found' || failure.code === 'voting_closed') {
        clearRoadmapCache();
      }
      throw failure;
    }
    const body = await readBoundedJson(response);
    if (
      !isObject(body) ||
      body.id !== id ||
      typeof body.voted !== 'boolean' ||
      !isCount(body.store_count)
    ) {
      throw new Error('Malformed roadmap vote response');
    }
    const result = { id, voted: body.voted, store_count: body.store_count };
    applyVote(identity, result);
    return result;
  } catch (error) {
    if (error instanceof RoadmapError && error.code !== 'unreachable') throw error;
    // The reply may have been lost after the vote was saved, so read again next time.
    applyVote(identity);
    throw new RoadmapError(blocker() ?? 'unreachable');
  }
}
