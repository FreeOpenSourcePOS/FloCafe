/** Rendered by both integration routers as `{ error: { code, message, details? } }`. */
export class IntegrationError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IntegrationError';
  }
}
