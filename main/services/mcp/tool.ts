/** The shape of one agent tool, and the parts its schema is written with. */
import type { AgentContext } from './operations';

export type Schema = Record<string, unknown>;
export type McpTool = {
  name: string;
  description: string;
  /** Hidden from tokens that may only read. */
  changes?: boolean;
  inputSchema: Schema;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  run: (context: AgentContext, args: Record<string, unknown>) => unknown;
};

export const text = (description: string): Schema => ({ type: 'string', description });
export const object = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const READS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const CHANGES = { ...READS, readOnlyHint: false };
