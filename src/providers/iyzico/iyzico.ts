import { randomBytes } from 'node:crypto';
import { assertMinorUnits, toIyzicoPrice } from '../../core/amount';
import { hmacSha256, safeEqual } from '../../core/crypto';
import { PaymentError, requireConfig } from '../../core/errors';
import type { BasketItem, Buyer, Currency, FetchLike } from '../../core/types';

export interface IyzicoConfig {
  apiKey: string;
  secretKey: string;
  /** Defaults to the sandbox. Use IYZICO_PRODUCTION_URL in production. */
  baseUrl?: string;
  fetch?: FetchLike;
  /** Override for deterministic tests. */
  randomKey?: () => string;
}

export const IYZICO_SANDBOX_URL = 'https://sandbox-api.iyzipay.com';
export const IYZICO_PRODUCTION_URL = 'https://api.iyzipay.com';

export interface IyzicoCheckoutFormRequest {
  conversationId: string;
  /** Your order / basket id. */
  basketId: string;
  /** Basket total in minor units. Must equal the sum of basket items. */
  price: number;
  /** Amount charged to the card in minor units (may include installment interest). Defaults to price. */
  paidPrice?: number;
  currency?: Currency;
  callbackUrl: string;
  buyer: Buyer;
  basket: BasketItem[];
  enabledInstallments?: number[];
  locale?: 'tr' | 'en';
  paymentGroup?: 'PRODUCT' | 'LISTING' | 'SUBSCRIPTION';
}

export interface IyzicoCheckoutFormInitResult {
  status: 'success' | 'failure';
  token?: string;
  checkoutFormContent?: string;
  paymentPageUrl?: string;
  tokenExpireTime?: number;
  errorCode?: string;
  errorMessage?: string;
  [key: string]: unknown;
}

export interface IyzicoCheckoutFormDetail {
  status: 'success' | 'failure';
  paymentStatus?: 'SUCCESS' | 'FAILURE' | 'INIT_THREEDS' | 'CALLBACK_THREEDS';
  paymentId?: string;
  conversationId?: string;
  basketId?: string;
  currency?: string;
  price?: number;
  paidPrice?: number;
  token?: string;
  signature?: string;
  errorCode?: string;
  errorMessage?: string;
  [key: string]: unknown;
}

/**
 * iyzico signs response amounts without trailing zeros: 10.50 -> "10.5", 10.0 -> "10".
 */
export function normalizeIyzicoNumber(value: unknown): string {
  if (value === undefined || value === null) return '';
  const s = String(value);
  if (!s.includes('.')) return s;
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

export class Iyzico {
  private readonly config: IyzicoConfig & { baseUrl: string };

  constructor(config: IyzicoConfig) {
    requireConfig(config, ['apiKey', 'secretKey'], 'iyzico');
    this.config = { baseUrl: IYZICO_SANDBOX_URL, ...config };
  }

  /**
   * Builds the IYZWSv2 Authorization header:
   *   signature = hex(HMAC-SHA256(secretKey, randomKey + uriPath + body))
   *   header    = "IYZWSv2 " + base64("apiKey:..&randomKey:..&signature:..")
   */
  buildAuthHeaders(uriPath: string, body: string): Record<string, string> {
    const randomKey = this.config.randomKey?.() ?? `${Date.now()}${randomBytes(6).toString('hex')}`;
    const signature = hmacSha256(this.config.secretKey, randomKey + uriPath + body, 'hex');
    const authString = `apiKey:${this.config.apiKey}&randomKey:${randomKey}&signature:${signature}`;
    return {
      Authorization: `IYZWSv2 ${Buffer.from(authString, 'utf8').toString('base64')}`,
      'x-iyzi-rnd': randomKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  buildCheckoutFormBody(req: IyzicoCheckoutFormRequest): Record<string, unknown> {
    assertMinorUnits(req.price, 'price');
    const paidPrice = req.paidPrice ?? req.price;
    assertMinorUnits(paidPrice, 'paidPrice');

    const basketTotal = req.basket.reduce((sum, i) => sum + i.price * i.quantity, 0);
    if (basketTotal !== req.price) {
      throw new PaymentError(
        'INVALID_REQUEST',
        `iyzico: basket total (${basketTotal}) does not match price (${req.price})`,
      );
    }

    const address = {
      contactName: `${req.buyer.name} ${req.buyer.surname}`,
      city: req.buyer.city,
      country: req.buyer.country,
      address: req.buyer.address,
      zipCode: req.buyer.zipCode,
    };

    // iyzico has one line per unit, so items with quantity > 1 are expanded.
    const basketItems = req.basket.flatMap((item) =>
      Array.from({ length: item.quantity }, (_, idx) => ({
        id: item.quantity > 1 ? `${item.id}-${idx + 1}` : item.id,
        name: item.name,
        category1: item.category ?? 'General',
        itemType: 'VIRTUAL',
        price: toIyzicoPrice(item.price),
      })),
    );

    return {
      locale: req.locale ?? 'tr',
      conversationId: req.conversationId,
      price: toIyzicoPrice(req.price),
      paidPrice: toIyzicoPrice(paidPrice),
      currency: req.currency ?? 'TRY',
      basketId: req.basketId,
      paymentGroup: req.paymentGroup ?? 'PRODUCT',
      callbackUrl: req.callbackUrl,
      enabledInstallments: req.enabledInstallments ?? [1, 2, 3, 6, 9],
      buyer: {
        id: req.buyer.id,
        name: req.buyer.name,
        surname: req.buyer.surname,
        email: req.buyer.email,
        gsmNumber: req.buyer.phone,
        identityNumber: req.buyer.identityNumber ?? '11111111111',
        registrationAddress: req.buyer.address,
        ip: req.buyer.ip,
        city: req.buyer.city,
        country: req.buyer.country,
        zipCode: req.buyer.zipCode,
      },
      shippingAddress: address,
      billingAddress: address,
      basketItems,
    };
  }

  /** Starts a hosted Checkout Form session. Render `checkoutFormContent` or redirect to `paymentPageUrl`. */
  async initializeCheckoutForm(req: IyzicoCheckoutFormRequest): Promise<IyzicoCheckoutFormInitResult> {
    const result = await this.post<IyzicoCheckoutFormInitResult>(
      '/payment/iyzipos/checkoutform/initialize/auth/ecom',
      this.buildCheckoutFormBody(req),
    );
    if (result.status !== 'success') {
      throw new PaymentError('PROVIDER_ERROR', `iyzico: ${result.errorMessage ?? 'initialize failed'}`, result);
    }
    return result;
  }

  /**
   * Retrieves the payment result for the token iyzico posts to your callbackUrl.
   * The response signature is verified before the result is returned.
   */
  async retrieveCheckoutForm(token: string, conversationId?: string): Promise<IyzicoCheckoutFormDetail> {
    const result = await this.post<IyzicoCheckoutFormDetail>('/payment/iyzipos/checkoutform/auth/ecom/detail', {
      locale: 'tr',
      conversationId,
      token,
    });
    if (result.status === 'success' && !this.verifyCheckoutFormSignature(result)) {
      throw new PaymentError('INVALID_SIGNATURE', 'iyzico: checkout form response signature mismatch', result);
    }
    return result;
  }

  /**
   * Response signature for Checkout Form retrieve:
   *   hex(HMAC-SHA256(secretKey, paymentStatus:paymentId:currency:basketId:conversationId:paidPrice:price:token))
   */
  verifyCheckoutFormSignature(detail: IyzicoCheckoutFormDetail): boolean {
    const data = [
      detail.paymentStatus,
      detail.paymentId,
      detail.currency,
      detail.basketId,
      detail.conversationId,
      normalizeIyzicoNumber(detail.paidPrice),
      normalizeIyzicoNumber(detail.price),
      detail.token,
    ]
      .map((v) => v ?? '')
      .join(':');
    const expected = hmacSha256(this.config.secretKey, data, 'hex');
    return safeEqual(expected, detail.signature);
  }

  private async post<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const doFetch = this.config.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!doFetch) throw new PaymentError('INVALID_CONFIG', 'iyzico: no fetch implementation available');

    const body = JSON.stringify(payload);
    let text: string;
    try {
      const res = await doFetch(this.config.baseUrl + path, {
        method: 'POST',
        headers: this.buildAuthHeaders(path, body),
        body,
      });
      text = await res.text();
    } catch (err) {
      throw new PaymentError('NETWORK_ERROR', `iyzico: request to ${path} failed`, err);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PaymentError('PROVIDER_ERROR', 'iyzico: unexpected response', text);
    }
  }
}
