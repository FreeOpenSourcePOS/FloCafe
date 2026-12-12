import { getDatabase } from '../../db';
import { PARTNERS } from '../../../shared/partners';
import { onChannelSettingsChanged, readChannelSettings } from '../channel-orders';
import { subscribeDomainEvents } from '../domain-events';
import { adapterFor } from './adapters';
import { getConnection } from './connections';
import { pushMenuNow, pushStoreOpenNow } from './menu-push';
import { enqueuePartnerPush } from './push-queue';

type Db = ReturnType<typeof getDatabase>;

/** Catalog events that change what a partner menu shows; stock flips have their own push. */
const CATALOG_EVENT = /^menu\.(product|category|addon_group)\.(?!availability_changed$)/;
export const MENU_PUSH_DEBOUNCE_MS = 5_000;

const providersWith = (db: Db, capability: 'menuSync' | 'availabilitySync') =>
  PARTNERS.map((p) => p.id).filter((id) => {
    const connection = getConnection(db, id);
    return connection?.enabled && connection.capabilities[capability] && adapterFor(id);
  });

/** Pushes the menu to every partner with menu sync; a failure is queued for retry and never thrown. */
export async function pushMenuToPartners(db: Db = getDatabase()) {
  const results: { provider: string; ok: boolean }[] = [];
  for (const provider of providersWith(db, 'menuSync')) {
    if (!adapterFor(provider)?.pushMenu) continue;
    try {
      await pushMenuNow(db, provider);
      results.push({ provider, ok: true });
    } catch (error) {
      enqueuePartnerPush(db, { kind: 'menu', provider, key: `menu:${provider}` }, error);
      results.push({ provider, ok: false });
    }
  }
  return results;
}

/** Tells every partner with availability sync whether the store takes orders; failures are queued. */
export async function pushStoreOpenToPartners(open: boolean, db: Db = getDatabase()) {
  const results: { provider: string; ok: boolean }[] = [];
  for (const provider of providersWith(db, 'availabilitySync')) {
    if (!adapterFor(provider)?.pushStoreOpen) continue;
    try {
      await pushStoreOpenNow(db, provider, open);
      results.push({ provider, ok: true });
    } catch (error) {
      enqueuePartnerPush(db, { kind: 'store', provider, key: `store:${provider}`, open }, error);
      results.push({ provider, ok: false });
    }
  }
  return results;
}

let stopRunning: (() => void) | null = null;

/**
 * Pushes the menu shortly after catalog changes (one push per burst of edits) and the store-open
 * state when the channel paused switch flips.
 * Only one instance runs; starting again replaces it. Runs after commit and never blocks a write.
 */
export function startPartnerMenuSync(debounceMs = MENU_PUSH_DEBOUNCE_MS): () => void {
  stopRunning?.();
  let timer: NodeJS.Timeout | null = null;
  // Unknown until the first settings change: the database may not be open when this starts.
  let open: boolean | null = null;
  const stopEvents = subscribeDomainEvents((event) => {
    if (!CATALOG_EVENT.test(event.type)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      pushMenuToPartners().catch((error) => console.warn('[Partners] Menu sync skipped:', error));
    }, debounceMs);
    timer.unref?.();
  });
  const stopSettings = onChannelSettingsChanged(() => {
    try {
      const next = !readChannelSettings().paused;
      if (next === open) return;
      open = next;
      pushStoreOpenToPartners(next).catch((error) =>
        console.warn('[Partners] Store status sync skipped:', error),
      );
    } catch (error) {
      console.warn('[Partners] Store status sync skipped:', error);
    }
  });
  stopRunning = () => {
    if (timer) clearTimeout(timer);
    stopEvents();
    stopSettings();
    stopRunning = null;
  };
  return stopRunning;
}
