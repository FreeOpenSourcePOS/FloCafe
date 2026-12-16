export type AiUsageSnapshot = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  /** Micro-credits the Flo Credits gateway already charged for the failed request. */
  creditsChargedMicro?: number;
};

export class AiError extends Error {
  /** A stable machine code, when the throw site knows one; otherwise it is classified later. */
  code?: string;
  retryable?: boolean;
  /** The saved provider the failure came from, set by the caller that knows it. */
  provider?: string;
  details?: Record<string, string | number | boolean>;
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly usage?: AiUsageSnapshot,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/** An error whose code and retry hint are known where it is thrown. */
export class AiCodedError extends AiError {
  constructor(
    statusCode: number,
    code: string,
    message: string,
    options: {
      retryable?: boolean;
      usage?: AiUsageSnapshot;
      details?: Record<string, string | number | boolean>;
    } = {},
  ) {
    super(statusCode, message, options.usage);
    this.code = code;
    this.retryable = options.retryable;
    this.details = options.details;
  }
}
