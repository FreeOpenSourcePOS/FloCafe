import { cashStatus, partnerCosts, reportAnomalies, speedOfService } from '../../reads/insights';
import type { AiTool } from '../types';
import { MAJOR_UNITS, dateRangeProperties, objectSchema, readTool } from './read-support';

const KINDS = ['general', 'sales'] as const;

export const READ_INSIGHT_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'shifts.cash_status',
    permissions: ['ai.use', 'cash.shifts.view'],
    contexts: KINDS,
    description:
      "The open cash shifts and why each one's expected cash is what it is: opening float, cash sales, pay-ins, pay-outs, safe drops and cash refunds, computed by the same code as the X report. A cashier sees only their own shift. Contains no staff names." +
      MAJOR_UNITS,
    inputSchema: objectSchema(),
    run: cashStatus,
  }),
  readTool({
    id: 'reports.anomalies',
    permissions: ['ai.use', 'audit.view'],
    contexts: KINDS,
    description:
      'Voids, cancellations, discounts, price overrides and refunds over a bounded range, counted per staff member and per day, with people or days flagged by a fixed rule (at least 3 cases and twice the average of the others). A flag is a prompt to look, not proof of wrongdoing; say so.',
    inputSchema: objectSchema(dateRangeProperties),
    run: reportAnomalies,
  }),
  readTool({
    id: 'ops.drive_through_speed',
    permissions: ['ai.use'],
    contexts: KINDS,
    description:
      'Drive-through speed of service by lane for a bounded range: orders, hand-offs and average seconds from order to hand-off, plus cars waiting now. Needs the permission to create or move orders.',
    inputSchema: objectSchema(dateRangeProperties),
    run: speedOfService,
  }),
  readTool({
    id: 'partners.costs',
    permissions: ['ai.use', 'reports.view'],
    contexts: KINDS,
    description:
      'Sales, commission, delivery cost, rider cash returned, net and expected payout by order channel (including delivery partners) for a bounded range, from the amounts recorded on each order. Channels without recorded fees show zero cost.' +
      MAJOR_UNITS,
    inputSchema: objectSchema(dateRangeProperties),
    run: partnerCosts,
  }),
];
