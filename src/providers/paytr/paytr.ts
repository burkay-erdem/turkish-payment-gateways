import { assertMinorUnits, toDecimalString } from '../../core/amount';
import { hmacSha256, safeEqual } from '../../core/crypto';
import { PaymentError, requireConfig } from '../../core/errors';
import type { BasketItem, Currency, FetchLike, VerifiedResult } from '../../core/types';

export interface PayTRConfig {
  merchantId: string;
  merchantKey: string;
  merchantSalt: string;
  /** Sends test_mode=1. Defaults to false. */
  testMode?: boolean;
  /** Sends debug_on=1 so PayTR returns detailed error reasons. Defaults to false. */
  debug?: boolean;
  /** Override for tests. Defaults to global fetch. */
  fetch?: FetchLike;
  /** Override for tests. */
  baseUrl?: string;
}

export interface PayTRIframeRequest {
  /** Your unique order id. PayTR only accepts alphanumeric characters here. */
  orderId: string;
  /** Total in minor units (kuruş). */
  amount: number;
  currency?: Currency;
  email: string;
  userIp: string;
  userName: string;
  userAddress: string;
  userPhone: string;
  basket: BasketItem[];
  successUrl: string;
  failUrl: string;
  /** 0 = installments allowed. Defaults to installments allowed. */
  noInstallment?: boolean;
  /** 0 = no limit. */
  maxInstallment?: number;
  /** Minutes before the payment page expires. Defaults to 30. */
  timeoutLimit?: number;
  lang?: 'tr' | 'en';
}

export interface PayTRIframeResult {
  token: string;
  /** URL to load in an iframe (use PayTR's iframeResizer script for auto height). */
  iframeUrl: string;
}

const PAYTR_BASE_URL = 'https://www.paytr.com';

export class PayTR {
  private readonly config: Required<Omit<PayTRConfig, 'fetch'>> & { fetch?: FetchLike };

  constructor(config: PayTRConfig) {
    requireConfig(config, ['merchantId', 'merchantKey', 'merchantSalt'], 'PayTR');
    this.config = {
      testMode: false,
      debug: false,
      baseUrl: PAYTR_BASE_URL,
      ...config,
    };
  }

  /**
   * Builds the POST body for /odeme/api/get-token, including paytr_token.
   * Exposed separately so it can be unit-tested and logged (without secrets).
   */
  buildIframeTokenParams(req: PayTRIframeRequest): Record<string, string> {
    assertMinorUnits(req.amount);
    if (!/^[A-Za-z0-9]+$/.test(req.orderId)) {
      throw new PaymentError('INVALID_REQUEST', 'PayTR: orderId (merchant_oid) must be alphanumeric');
    }
    if (req.basket.length === 0) {
      throw new PaymentError('INVALID_REQUEST', 'PayTR: basket must contain at least one item');
    }
    const basketTotal = req.basket.reduce((sum, i) => sum + i.price * i.quantity, 0);
    if (basketTotal !== req.amount) {
      throw new PaymentError(
        'INVALID_REQUEST',
        `PayTR: basket total (${basketTotal}) does not match amount (${req.amount})`,
      );
    }

    const userBasket = Buffer.from(
      JSON.stringify(req.basket.map((i) => [i.name, toDecimalString(i.price), i.quantity])),
      'utf8',
    ).toString('base64');

    const params = {
      merchant_id: this.config.merchantId,
      user_ip: req.userIp,
      merchant_oid: req.orderId,
      email: req.email,
      payment_amount: String(req.amount),
      user_basket: userBasket,
      no_installment: req.noInstallment ? '1' : '0',
      max_installment: String(req.maxInstallment ?? 0),
      currency: req.currency === 'TRY' || !req.currency ? 'TL' : req.currency,
      test_mode: this.config.testMode ? '1' : '0',
    };

    // Field order is defined by PayTR's iFrame API step 1 documentation.
    const hashStr =
      params.merchant_id +
      params.user_ip +
      params.merchant_oid +
      params.email +
      params.payment_amount +
      params.user_basket +
      params.no_installment +
      params.max_installment +
      params.currency +
      params.test_mode;

    const paytrToken = hmacSha256(this.config.merchantKey, hashStr + this.config.merchantSalt, 'base64');

    return {
      ...params,
      paytr_token: paytrToken,
      debug_on: this.config.debug ? '1' : '0',
      user_name: req.userName,
      user_address: req.userAddress,
      user_phone: req.userPhone,
      merchant_ok_url: req.successUrl,
      merchant_fail_url: req.failUrl,
      timeout_limit: String(req.timeoutLimit ?? 30),
      lang: req.lang ?? 'tr',
    };
  }

  /** Requests an iFrame token from PayTR. */
  async createIframeToken(req: PayTRIframeRequest): Promise<PayTRIframeResult> {
    const params = this.buildIframeTokenParams(req);
    const doFetch = this.config.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!doFetch) throw new PaymentError('INVALID_CONFIG', 'PayTR: no fetch implementation available');

    let text: string;
    try {
      const res = await doFetch(`${this.config.baseUrl}/odeme/api/get-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
      text = await res.text();
    } catch (err) {
      throw new PaymentError('NETWORK_ERROR', 'PayTR: get-token request failed', err);
    }

    let json: { status?: string; token?: string; reason?: string };
    try {
      json = JSON.parse(text);
    } catch {
      throw new PaymentError('PROVIDER_ERROR', 'PayTR: unexpected response', text);
    }
    if (json.status !== 'success' || !json.token) {
      throw new PaymentError('PROVIDER_ERROR', `PayTR: ${json.reason ?? 'token request failed'}`, json);
    }
    return { token: json.token, iframeUrl: `${this.config.baseUrl}/odeme/guvenli/${json.token}` };
  }

  /**
   * Verifies the server-to-server notification PayTR posts to your callback URL.
   *
   * After handling it you MUST respond with the plain text body `OK`, otherwise
   * PayTR keeps retrying. The callback can arrive more than once for the same
   * order, so make your order update idempotent.
   */
  verifyCallback(body: Record<string, string>): VerifiedResult {
    const { merchant_oid, status, total_amount, hash } = body;
    const expected = hmacSha256(
      this.config.merchantKey,
      `${merchant_oid ?? ''}${this.config.merchantSalt}${status ?? ''}${total_amount ?? ''}`,
      'base64',
    );
    const valid = safeEqual(expected, hash);
    return {
      valid,
      approved: valid && status === 'success',
      orderId: merchant_oid,
      code: body.failed_reason_code,
      message: body.failed_reason_msg,
      raw: body,
    };
  }
}
