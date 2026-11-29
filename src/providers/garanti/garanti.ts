import { safeEqual, sha1, sha512 } from '../../core/crypto';
import { assertMinorUnits } from '../../core/amount';
import { PaymentError, requireConfig } from '../../core/errors';
import { NUMERIC_CURRENCY, type Currency, type ThreeDSForm, type VerifiedResult } from '../../core/types';

export const GARANTI_GATEWAYS = {
  test: 'https://sanalposprovtest.garantibbva.com.tr/servlet/gt3dengine',
  production: 'https://sanalposprov.garanti.com.tr/servlet/gt3dengine',
} as const;

export type GarantiSecurityLevel = '3D_OOS_PAY' | '3D_PAY' | '3D';

export interface GarantiConfig {
  merchantId: string;
  terminalId: string;
  /** Password of the PROVAUT user, set in the Garanti merchant panel. */
  provisionPassword: string;
  /** 3D Secure store key, set in the Garanti merchant panel. */
  storeKey: string;
  mode?: 'TEST' | 'PROD';
  /** 3D_OOS_PAY (default) uses Garanti's hosted card page, so card data never reaches your servers. */
  securityLevel?: GarantiSecurityLevel;
  gatewayUrl?: string;
}

export interface Garanti3DRequest {
  orderId: string;
  /** Minor units: Garanti expects the amount without a decimal separator (150.50 TRY -> "15050"). */
  amount: number;
  currency?: Currency;
  successUrl: string;
  failUrl: string;
  installment?: number;
  email: string;
  customerIp: string;
  companyName?: string;
  lang?: 'tr' | 'en';
}

/** hashedPassword = UPPER(SHA1(provisionPassword + terminalId left-padded to 9 digits)) */
export function garantiHashedPassword(provisionPassword: string, terminalId: string): string {
  return sha1(provisionPassword + terminalId.padStart(9, '0')).toUpperCase();
}

const ACCEPTED_MD_STATUS = new Set(['1', '2', '3', '4']);

export class Garanti {
  private readonly config: Required<GarantiConfig>;

  constructor(config: GarantiConfig) {
    requireConfig(config, ['merchantId', 'terminalId', 'provisionPassword', 'storeKey'], 'Garanti');
    const mode = config.mode ?? 'TEST';
    this.config = {
      mode,
      securityLevel: '3D_OOS_PAY',
      gatewayUrl: mode === 'PROD' ? GARANTI_GATEWAYS.production : GARANTI_GATEWAYS.test,
      ...config,
    };
  }

  build3DForm(req: Garanti3DRequest): ThreeDSForm {
    assertMinorUnits(req.amount);
    if (!req.orderId) throw new PaymentError('INVALID_REQUEST', 'Garanti: orderId is required');

    const { terminalId, storeKey, provisionPassword } = this.config;
    const amount = String(req.amount);
    const currency = NUMERIC_CURRENCY[req.currency ?? 'TRY'];
    const installment = req.installment && req.installment > 1 ? String(req.installment) : '';
    const txnType = 'sales';

    const hashedPassword = garantiHashedPassword(provisionPassword, terminalId);
    const secure3dHash = sha512(
      terminalId +
        req.orderId +
        amount +
        currency +
        req.successUrl +
        req.failUrl +
        txnType +
        installment +
        storeKey +
        hashedPassword,
    ).toUpperCase();

    return {
      action: this.config.gatewayUrl,
      method: 'POST',
      fields: {
        mode: this.config.mode,
        apiversion: '512',
        secure3dsecuritylevel: this.config.securityLevel,
        terminalprovuserid: 'PROVAUT',
        terminaluserid: 'PROVAUT',
        terminalmerchantid: this.config.merchantId,
        terminalid: terminalId,
        txntype: txnType,
        txnamount: amount,
        txncurrencycode: currency,
        txninstallmentcount: installment,
        orderid: req.orderId,
        successurl: req.successUrl,
        errorurl: req.failUrl,
        customeremailaddress: req.email,
        customeripaddress: req.customerIp,
        companyname: req.companyName ?? '',
        lang: req.lang ?? 'tr',
        txntimestamp: new Date().toISOString(),
        refreshtime: '0',
        secure3dhash: secure3dHash,
      },
    };
  }

  /**
   * Verifies the response Garanti posts to successurl / errorurl.
   * `hashparams` lists, colon separated, which fields were signed:
   *   hash = UPPER(SHA512(values of hashparams in order + storeKey))
   */
  verify3DResponse(body: Record<string, string>): VerifiedResult {
    const hashParams = (body.hashparams ?? '').split(':').filter(Boolean);
    let valid = false;
    if (hashParams.length > 0) {
      const values = hashParams.map((p) => body[p] ?? '').join('');
      const expected = sha512(values + this.config.storeKey).toUpperCase();
      valid = safeEqual(expected, body.hash);
    }

    const mdOk = ACCEPTED_MD_STATUS.has(body.mdstatus ?? '');
    const approved =
      valid && mdOk && (this.config.securityLevel === '3D' || body.procreturncode === '00');

    return {
      valid,
      approved,
      orderId: body.orderid ?? body.oid,
      code: body.procreturncode ?? body.mdstatus,
      message: body.errmsg ?? body.mderrormessage,
      raw: body,
    };
  }
}
