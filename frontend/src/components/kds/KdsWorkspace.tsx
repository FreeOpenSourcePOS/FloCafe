'use client';

import { useState } from 'react';
import { AccountCredentialsDialog } from '@/components/auth/AccountCredentialsDialog';
import { KdsHeader } from '@/components/kds/KdsHeader';
import { KdsKanbanBoard } from '@/components/kds/KdsKanbanBoard';
import { KdsRoadmapButton } from '@/components/kds/KdsRoadmapButton';
import { KdsTabsView } from '@/components/kds/KdsTabsView';
import { CompanionTicketReprint } from '@/components/orders/CompanionTicketReprint';
import { MissedKitchenTickets } from '@/components/orders/MissedKitchenTickets';
import { useMissedKitchenTickets } from '@/hooks/useMissedKitchenTickets';
import { useKdsView } from '@/hooks/useKdsView';
import type { UseKdsConnectionResult } from '@/hooks/useKdsConnection';
import { SoundAlertCenter } from '@/components/sound/SoundAlertCenter';
import { soundTransport } from '@/lib/sound/client';

/** Renders the KDS header, active view mode, and self-service credentials dialog. */
export function KdsWorkspace({
  conn,
  serverDefault,
}: {
  conn: UseKdsConnectionResult;
  serverDefault: 'tabs' | 'kanban' | null;
}) {
  const { viewMode, setViewMode } = useKdsView(serverDefault);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  // The standalone display uses origin-relative `/api` paths.
  const apiPrefix = conn.credentialEndpoints?.me.startsWith('/api/') ? '/api' : '';
  const missed = useMissedKitchenTickets(conn.api, apiPrefix);
  const [reprint, setReprint] = useState<{ orderId: number; itemIds: number[] } | null>(null);
  const openReprint = (orderId: number) => {
    const order = conn.orders.find((entry) => entry.id === orderId);
    setReprint({ orderId, itemIds: (order?.items ?? []).map((item) => item.id) });
  };
  const onReprint = missed.allowed ? openReprint : undefined;
  const handleChangeView = (nextView: 'tabs' | 'kanban') => {
    setViewMode(nextView);
    conn.persistViewMode?.(nextView);
  };

  return (
    <div data-testid="kds-workspace" data-tour="kds-workspace" className="h-full flex flex-col">
      <KdsHeader
        userName={conn.user!.name}
        userRole={conn.user!.role}
        connected={conn.connected}
        connectionMode={conn.connectionMode}
        viewMode={viewMode}
        onChangeView={handleChangeView}
        onOpenCredentials={() => setCredentialsOpen(true)}
        roadmapButton={
          conn.api && (
            // Keyed so another person never sees the previous one's votes.
            <KdsRoadmapButton
              key={conn.user!.id}
              client={conn.api}
              prefix={apiPrefix}
              user={conn.user!}
            />
          )
        }
        onLogout={conn.handleLogout}
      />
      <MissedKitchenTickets state={missed} />
      <div className="flex-1 min-h-0 flex flex-col">
        {viewMode === 'kanban' ? (
          <KdsKanbanBoard
            orders={conn.orders}
            updating={conn.updating}
            updateItemStatus={conn.updateItemStatus}
            onReprint={onReprint}
          />
        ) : (
          <KdsTabsView
            orders={conn.orders}
            updating={conn.updating}
            updateItemStatus={conn.updateItemStatus}
            onReprint={onReprint}
          />
        )}
      </div>
      {conn.api && (
        <SoundAlertCenter
          key={conn.user?.id}
          surface="kds"
          transport={soundTransport(conn.api, apiPrefix)}
          snapshot={{ ...conn.snapshot, orders: conn.orders }}
        />
      )}
      {conn.ConfirmDialog}
      {conn.api && reprint && (
        <CompanionTicketReprint
          key={reprint.orderId}
          client={conn.api}
          prefix={apiPrefix}
          {...reprint}
          onClose={() => setReprint(null)}
        />
      )}
      {conn.api && (
        <AccountCredentialsDialog
          open={credentialsOpen}
          onOpenChange={setCredentialsOpen}
          apiClient={conn.api}
          endpoints={conn.credentialEndpoints}
          initialHasPin={conn.user?.has_pin}
          userId={conn.user?.id}
          getSessionToken={() =>
            typeof window !== 'undefined' ? window.localStorage.getItem('token') : null
          }
          onSessionUpdated={({ token, hasPin }) => conn.replaceSessionToken?.(token, hasPin)}
        />
      )}
    </div>
  );
}
