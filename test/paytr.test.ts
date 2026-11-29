import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { PayTR, PaymentError } from '../src';

const config = { merchantId: '123456', merchantKey: 'KEY_abc', merchantSalt: 'SALT_xyz' };

const request = {
  orderId: 'ORD20261129001',
  amount: 15050,
  email: 'tenant@example.com',
  userIp: '85.105.1.1',
  userName: 'Ayşe Yılmaz',
  userAddress: 'Kadıköy, İstanbul',
  userPhone: '05551112233',
  basket: [
    { id: 'rent-2026-12', name: 'Aralık 2026 kira', price: 15000, quantity: 1 },
    { id: 'fee', name: 'Hizmet bedeli', price: 50, quantity: 1 },
  ],
  successUrl: 'https://example.com/ok',
  failUrl: 'https://example.com/fail',
};

/** Reference implementation copied from PayTR's PHP sample, ported to Node. */
function referenceToken(p: Record<string, string | undefined>): string {
  const hashStr = [
    p.merchant_id, p.user_ip, p.merchant_oid, p.email, p.payment_amount, p.user_basket,
    p.no_installment, p.max_installment, p.currency, p.test_mode,
  ].join('');
  return createHmac('sha256', config.merchantKey).update(hashStr + config.merchantSalt).digest('base64');
}

describe('PayTR', () => {
  it('builds token params that match the documented hash', () => {
    const params = new PayTR(config).buildIframeTokenParams(request);
    expect(params.paytr_token).toBe(referenceToken(params));
    expect(params.payment_amount).toBe('15050');
    expect(params.currency).toBe('TL');
  });

  it('encodes the basket as base64 JSON with decimal prices', () => {
    const params = new PayTR(config).buildIframeTokenParams(request);
    const basket = JSON.parse(Buffer.from(params.user_basket!, 'base64').toString('utf8'));
    expect(basket).toEqual([
      ['Aralık 2026 kira', '150.00', 1],
      ['Hizmet bedeli', '0.50', 1],
    ]);
  });

  it('rejects a basket that does not add up to the amount', () => {
    expect(() => new PayTR(config).buildIframeTokenParams({ ...request, amount: 99999 })).toThrow(PaymentError);
  });

  it('rejects non-alphanumeric order ids', () => {
    expect(() => new PayTR(config).buildIframeTokenParams({ ...request, orderId: 'ORD-1' })).toThrow(/alphanumeric/);
  });

  it('rejects fractional amounts', () => {
    expect(() => new PayTR(config).buildIframeTokenParams({ ...request, amount: 150.5 })).toThrow(/minor units/);
  });

  it('requests a token and returns the iframe url', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'success', token: 'tok123' }),
    });
    const result = await new PayTR({ ...config, fetch }).createIframeToken(request);
    expect(result).toEqual({ token: 'tok123', iframeUrl: 'https://www.paytr.com/odeme/guvenli/tok123' });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://www.paytr.com/odeme/api/get-token');
  });

  it('surfaces the PayTR failure reason', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'failed', reason: 'paytr_token gecersiz' }),
    });
    await expect(new PayTR({ ...config, fetch }).createIframeToken(request)).rejects.toThrow('paytr_token gecersiz');
  });

  describe('verifyCallback', () => {
    const sign = (oid: string, status: string, total: string) =>
      createHmac('sha256', config.merchantKey).update(oid + config.merchantSalt + status + total).digest('base64');

    it('accepts a correctly signed success callback', () => {
      const body = { merchant_oid: 'ORD1', status: 'success', total_amount: '15050', hash: sign('ORD1', 'success', '15050') };
      expect(new PayTR(config).verifyCallback(body)).toMatchObject({ valid: true, approved: true, orderId: 'ORD1' });
    });

    it('rejects a tampered amount', () => {
      const body = { merchant_oid: 'ORD1', status: 'success', total_amount: '1', hash: sign('ORD1', 'success', '15050') };
      expect(new PayTR(config).verifyCallback(body)).toMatchObject({ valid: false, approved: false });
    });

    it('marks a valid failed callback as not approved', () => {
      const body = {
        merchant_oid: 'ORD1', status: 'failed', total_amount: '15050', hash: sign('ORD1', 'failed', '15050'),
        failed_reason_code: '2', failed_reason_msg: 'Yetersiz bakiye',
      };
      expect(new PayTR(config).verifyCallback(body)).toMatchObject({ valid: true, approved: false, message: 'Yetersiz bakiye' });
    });
  });
});
