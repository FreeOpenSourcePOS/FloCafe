export type AiUsageSnapshot = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
};

export class AiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly usage?: AiUsageSnapshot,
  ) {
    super(message);
    this.name = 'AiError';
  }
}
