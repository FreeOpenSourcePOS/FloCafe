import type { OperationFailureDefinition } from './operation-failure';

const NO_FACTS = {} as const;

const STALL_DURATION_BUCKETS = ['under_2s', '2s_5s', '5s_10s', '10s_30s', '30s_plus'] as const;
export type StallDurationBucket = (typeof STALL_DURATION_BUCKETS)[number];
const MAIN_STALL_SOURCES = ['heartbeat', 'event_loop_delay'] as const;
export type MainStallSource = (typeof MAIN_STALL_SOURCES)[number];
const RENDERER_UNRESPONSIVE_RESOLUTIONS = ['recovered', 'wait', 'reload'] as const;
export type RendererUnresponsiveResolution = (typeof RENDERER_UNRESPONSIVE_RESOLUTIONS)[number];

export const ELECTRON_OPERATION_FAILURES: readonly OperationFailureDefinition[] = [
  {
    capture_point: 'fc.electron.startup.failure',
    reason_code: 'app.startup_failed',
    operation: 'app.startup',
    stage: 'initialization',
    classification: 'unexpected_failure',
    outcomes: ['not_applied'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.main.uncaught',
    reason_code: 'app.main_process_failed',
    operation: 'app.main_process',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.main.unhandled_rejection',
    reason_code: 'app.main_process_rejected',
    operation: 'app.main_process',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.main.stall',
    reason_code: 'app.main_thread_stall',
    operation: 'app.main_process',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: {
      duration_bucket: { type: 'enum', values: STALL_DURATION_BUCKETS, required: true },
      source: { type: 'enum', values: MAIN_STALL_SOURCES, required: true },
    },
  },
  {
    capture_point: 'fc.electron.renderer.process_gone',
    reason_code: 'app.renderer_process_failed',
    operation: 'app.renderer',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.renderer.unresponsive',
    reason_code: 'app.renderer_unresponsive',
    operation: 'app.renderer',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: {
      duration_bucket: { type: 'enum', values: STALL_DURATION_BUCKETS, required: true },
      resolution: { type: 'enum', values: RENDERER_UNRESPONSIVE_RESOLUTIONS, required: true },
    },
  },
  {
    capture_point: 'fc.electron.renderer.exception',
    reason_code: 'app.renderer_error',
    operation: 'app.renderer',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.child.process_gone',
    reason_code: 'app.child_process_failed',
    operation: 'app.child_process',
    stage: 'runtime',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
  {
    capture_point: 'fc.electron.runtime.relaunch_exhausted',
    reason_code: 'app.runtime_relaunch_exhausted',
    operation: 'app.runtime',
    stage: 'recovery',
    classification: 'unexpected_failure',
    outcomes: ['unknown'],
    facts: NO_FACTS,
  },
];
