import { cancelPendingForTools } from '../services/ai/confirmations/store';
import { Router, type Request, type Response } from 'express';
import { withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { AiError } from '../services/ai-error';
import { recordAudit } from '../services/audit-log';
import { clearAiAssignment, listAiAssignments, setAiAssignment } from '../services/ai/assignments';
import { refreshAiModels } from '../services/ai/discovery';
import { aiModelsUpdatedAt, listStoredAiModels } from '../services/ai/models';
import {
  adoptLegacyAiProvider,
  createAiProviderConfig,
  listAiProviderConfigs,
  removeAiProviderConfig,
  updateAiProviderConfig,
} from '../services/ai/registry';
import { sendAiTestMessage } from '../services/ai/test-message';
import {
  getAiToolSettings,
  listSwitchableAiTools,
  saveAiToolSettings,
} from '../services/ai/tools/settings';

const router = Router();
const manage = requirePermission('ai.manage');

const handle =
  (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof AiError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('[AI] Provider request failed');
      res.status(500).json({ error: 'The request failed' });
    }
  };

// Records which provider or capability changed, never keys or header values.
const audit = (entityId: string, change: string) =>
  withTxn(() =>
    recordAudit({
      action: 'settings.updated',
      entityId,
      entityName: entityId,
      details: { area: 'ai_providers', change },
    }),
  );

router.get(
  '/providers',
  manage,
  handle((_req, res) => {
    adoptLegacyAiProvider();
    res.json({ providers: listAiProviderConfigs(), assignments: listAiAssignments() });
  }),
);

router.post(
  '/providers',
  manage,
  handle((req, res) => {
    const provider = createAiProviderConfig(req.body ?? {});
    audit(provider.id, provider.consented ? 'created with consent' : 'created');
    res.status(201).json({ provider });
  }),
);

router.put(
  '/providers/:id',
  manage,
  handle((req, res) => {
    const provider = updateAiProviderConfig(String(req.params.id), req.body ?? {});
    const consent = req.body?.consent;
    audit(
      provider.id,
      consent === undefined ? 'updated' : consent ? 'consent given' : 'consent withdrawn',
    );
    res.json({ provider });
  }),
);

router.delete(
  '/providers/:id',
  manage,
  handle((req, res) => {
    const id = String(req.params.id);
    removeAiProviderConfig(id, { confirmed: req.query.confirm === 'true' });
    audit(id, 'removed');
    res.json({ ok: true });
  }),
);

router.post(
  '/providers/:id/models/refresh',
  manage,
  handle(async (req, res) => {
    res.json({ models: await refreshAiModels(String(req.params.id)) });
  }),
);

router.get(
  '/providers/:id/models',
  manage,
  handle((req, res) => {
    const id = String(req.params.id);
    res.json({ models: listStoredAiModels(id), updatedAt: aiModelsUpdatedAt(id) });
  }),
);

router.post(
  '/providers/:id/test',
  manage,
  handle(async (req, res) => {
    const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
    res.json(await sendAiTestMessage(actorId, String(req.params.id), req.body?.model));
  }),
);

router.put(
  '/assignments/:capability',
  manage,
  handle((req, res) => {
    const assignment = setAiAssignment(req.params.capability, req.body ?? {});
    audit(assignment.capability, 'assigned');
    res.json({ assignment });
  }),
);

router.delete(
  '/assignments/:capability',
  manage,
  handle((req, res) => {
    clearAiAssignment(req.params.capability);
    audit(String(req.params.capability), 'unassigned');
    res.json({ ok: true });
  }),
);

router.get(
  '/tool-settings',
  manage,
  handle((_req, res) => {
    res.json({ ...getAiToolSettings(), tools: listSwitchableAiTools() });
  }),
);

router.put(
  '/tool-settings',
  manage,
  handle((req, res) => {
    const saved = saveAiToolSettings(req.body);
    // A tool the owner turned off stops, including actions already waiting for a click.
    cancelPendingForTools(saved.enabled ? saved.disabledReadTools : undefined);
    audit('ai_tools', saved.enabled ? 'tools on' : 'tools off');
    res.json({ ...saved, tools: listSwitchableAiTools() });
  }),
);

export const aiProviderRoutes = router;
