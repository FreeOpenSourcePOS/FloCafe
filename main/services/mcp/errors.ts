/** A refusal the agent can read and act on. */
export class McpError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'McpError';
  }
}
