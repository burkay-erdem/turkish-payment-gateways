import { createHash } from 'node:crypto';
import { toDecimalString } from '../../core/amount';
import { safeEqual } from '../../core/crypto';
import { PaymentError, requireConfig } from '../../core/errors';
import { NUMERIC_CURRENCY, type Currency, type ThreeDSForm, type VerifiedResult } from '../../core/types';

/**
 * NestPay (Payten / EST) powers the virtual POS of several Turkish banks,
 * e.g. İş Bankası, Akbank, Halkbank, Ziraat Bankası and TEB. They share one
 * protocol and differ only in gateway URL and credentials.
 */
export const NESTPAY_GATEWAYS = {
  /** Shared NestPay integration (test) environment. Production URLs are given by your bank. */
  test: 'https://entegrasyon.asseco-see.com.tr/fim/est3Dgate',
  isbank: 'https://sanalpos.isbank.com.tr/fim/est3Dgate',
} as const;

export type NestPayStoreType = '3D_PAY_HOSTING' | '3D_PAY' | '3D';

export interface NestPayConfig {
  clientId: string;
  storeKey: string;
  /** Full 3D gate URL; see NESTPAY_GATEWAYS. */
  gatewayUrl: string;
  /**
   * 3D_PAY_HOSTING (default) shows the bank's own card page, so card data
   * never touches your servers and your PCI DSS scope stays minimal.
   */
  storeType?: NestPayStoreType;
}

export interface NestPay3DRequest {
  orderId: string;
  /** Minor units. */
  amount: number;
  currency?: Currency;
  successUrl: string;
  failUrl: string;
  /** Number of installments; omit or 1 for a single payment. */
  installment?: number;
  lang?: 'tr' | 'en';
  email?: string;
  /** Extra fields to post (e.g. BillToName). They are included in the hash automatically. */
  extra?: Record<string, string>;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Hash v3 escaping: "\" -> "\\" first, then "|" -> "\|". */
export function escapeNestPayValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

const EXCLUDED_FROM_HASH = new Set(['hash', 'encoding', 'countdown']);

/**
 * NestPay "ver3" hash:
 *   1. take every posted parameter except hash/encoding,
 *   2. sort by parameter name, case-insensitive,
 *   3. escape values and join them with "|",
 *   4. append "|" + escaped storeKey,
 *   5. base64(SHA-512(result)).
 */
export function nestPayHashV3(params: Record<string, string>, storeKey: string): string {
  const keys = Object.keys(params)
    .filter((k) => !EXCLUDED_FROM_HASH.has(k.toLowerCase()))
    .sort((a, b) => collator.compare(a, b));
  const plain = [...keys.map((k) => escapeNestPayValue(params[k] ?? '')), escapeNestPayValue(storeKey)].join('|');
  return createHash('sha512').update(plain, 'utf8').digest('base64');
}

/** mdStatus 1 = full 3D auth; 2, 3, 4 = attempt / half-secure, accepted by banks by default. */
const ACCEPTED_MD_STATUS = new Set(['1', '2', '3', '4']);

export class NestPay {
  private readonly config: Required<NestPayConfig>;

  constructor(config: NestPayConfig) {
    requireConfig(config, ['clientId', 'storeKey', 'gatewayUrl'], 'NestPay');
    this.config = { storeType: '3D_PAY_HOSTING', ...config };
  }

  build3DForm(req: NestPay3DRequest): ThreeDSForm {
    if (!req.orderId) throw new PaymentError('INVALID_REQUEST', 'NestPay: orderId is required');
    const installment = req.installment && req.installment > 1 ? String(req.installment) : '';

    const fields: Record<string, string> = {
      clientid: this.config.clientId,
      storetype: this.config.storeType,
      hashAlgorithm: 'ver3',
      TranType: 'Auth',
      amount: toDecimalString(req.amount),
      currency: NUMERIC_CURRENCY[req.currency ?? 'TRY'],
      oid: req.orderId,
      okUrl: req.successUrl,
      failUrl: req.failUrl,
      callbackUrl: req.failUrl,
      rnd: `${Date.now()}${Math.random().toString(36).slice(2, 10)}`,
      lang: req.lang ?? 'tr',
      Instalment: installment,
      ...(req.email ? { email: req.email } : {}),
      ...req.extra,
    };
    fields.hash = nestPayHashV3(fields, this.config.storeKey);

    return { action: this.config.gatewayUrl, method: 'POST', fields };
  }

  /**
   * Verifies the form the bank posts back to okUrl / failUrl.
   * Both URLs must call this; a request reaching okUrl is not proof of payment.
   */
  verify3DResponse(body: Record<string, string>): VerifiedResult {
    const received = body.HASH ?? body.hash;
    const withoutHash: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) {
      if (k !== 'HASH' && k !== 'hash') withoutHash[k] = v;
    }
    const expected = nestPayHashV3(withoutHash, this.config.storeKey);
    const valid = safeEqual(expected, received);

    const mdOk = ACCEPTED_MD_STATUS.has(body.mdStatus ?? '');
    // With storetype 3D the bank only authenticates; you must send the provisioning request yourself.
    const approved =
      valid &&
      mdOk &&
      (this.config.storeType === '3D' || (body.Response === 'Approved' && body.ProcReturnCode === '00'));

    return {
      valid,
      approved,
      orderId: body.oid ?? body.ReturnOid,
      code: body.ProcReturnCode ?? body.mdStatus,
      message: body.ErrMsg ?? body.mdErrorMsg,
      raw: body,
    };
  }
}
