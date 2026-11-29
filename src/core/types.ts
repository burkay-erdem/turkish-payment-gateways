export type Currency = 'TRY' | 'USD' | 'EUR' | 'GBP';

/** ISO 4217 numeric codes, used by bank virtual POS gateways. */
export const NUMERIC_CURRENCY: Record<Currency, string> = {
  TRY: '949',
  USD: '840',
  EUR: '978',
  GBP: '826',
};

export interface BasketItem {
  id: string;
  name: string;
  /** Unit price in minor units (kuruş). */
  price: number;
  quantity: number;
  category?: string;
}

export interface Buyer {
  id: string;
  name: string;
  surname: string;
  email: string;
  phone: string;
  /** 11-digit TC Kimlik No. iyzico requires a value; use a placeholder only in sandbox. */
  identityNumber?: string;
  ip: string;
  address: string;
  city: string;
  country: string;
  zipCode?: string;
}

/**
 * A ready-to-submit HTML form for the 3D Secure step. Render it and auto-submit
 * it from the browser; the bank then redirects back to your success/fail URL.
 */
export interface ThreeDSForm {
  action: string;
  method: 'POST';
  fields: Record<string, string>;
}

export interface VerifiedResult {
  /** The signature on the incoming data is valid. Never trust anything else if this is false. */
  valid: boolean;
  /** Payment approved by the provider. Only meaningful when `valid` is true. */
  approved: boolean;
  orderId?: string;
  /** Raw provider response code / message for logging. */
  code?: string;
  message?: string;
  raw: Record<string, string>;
}

/** Minimal fetch signature so the library works with global fetch, undici or a test double. */
export type FetchLike = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
