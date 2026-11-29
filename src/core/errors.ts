export type PaymentErrorCode =
  | 'INVALID_AMOUNT'
  | 'INVALID_CONFIG'
  | 'INVALID_REQUEST'
  | 'INVALID_SIGNATURE'
  | 'PROVIDER_ERROR'
  | 'NETWORK_ERROR';

export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  readonly details?: unknown;

  constructor(code: PaymentErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
    this.details = details;
  }
}

export function requireConfig<T extends object>(config: T, keys: (keyof T)[], provider: string): void {
  const missing = keys.filter((k) => {
    const v = config[k];
    return v === undefined || v === null || v === '';
  });
  if (missing.length > 0) {
    throw new PaymentError(
      'INVALID_CONFIG',
      `${provider}: missing required config value(s): ${missing.map(String).join(', ')}`,
    );
  }
}
