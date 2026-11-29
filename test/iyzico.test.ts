import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Iyzico, normalizeIyzicoNumber } from '../src';

const config = { apiKey: 'sandbox-api', secretKey: 'sandbox-secret', randomKey: () => '123456789' };

const buyer = {
  id: 'U1', name: 'Mehmet', surname: 'Demir', email: 'mehmet@example.com', phone: '+905551112233',
  ip: '85.105.1.1', address: 'Çankaya', city: 'Ankara', country: 'Turkey',
};

describe('iyzico', () => {
  it('builds an IYZWSv2 header exactly as documented', () => {
    const iyzico = new Iyzico(config);
    const body = '{"locale":"tr","binNumber":"535805"}';
    const headers = iyzico.buildAuthHeaders('/payment/bin/check', body);

    const signature = createHmac('sha256', 'sandbox-secret')
      .update('123456789' + '/payment/bin/check' + body)
      .digest('hex');
    const expected = Buffer.from(`apiKey:sandbox-api&randomKey:123456789&signature:${signature}`).toString('base64');

    expect(headers.Authorization).toBe(`IYZWSv2 ${expected}`);
    expect(headers['x-iyzi-rnd']).toBe('123456789');
  });

  it('formats prices without trailing zeros and expands quantities', () => {
    const body = new Iyzico(config).buildCheckoutFormBody({
      conversationId: 'c1', basketId: 'B1', price: 30100, callbackUrl: 'https://example.com/cb', buyer,
      basket: [
        { id: 'rent', name: 'Kira', price: 15000, quantity: 2 },
        { id: 'fee', name: 'Hizmet', price: 100, quantity: 1 },
      ],
    });
    expect(body.price).toBe('301');
    expect(body.paidPrice).toBe('301');
    expect(body.basketItems).toHaveLength(3);
    expect((body.basketItems as { id: string; price: string }[]).map((i) => [i.id, i.price])).toEqual([
      ['rent-1', '150'], ['rent-2', '150'], ['fee', '1'],
    ]);
  });

  it('normalizes response numbers like iyzico does', () => {
    expect(normalizeIyzicoNumber('10.50')).toBe('10.5');
    expect(normalizeIyzicoNumber(10.0)).toBe('10');
    expect(normalizeIyzicoNumber('10.51050')).toBe('10.5105');
    expect(normalizeIyzicoNumber('100')).toBe('100');
  });

  it('verifies checkout form response signatures', async () => {
    const detail = {
      status: 'success' as const, paymentStatus: 'SUCCESS' as const, paymentId: '22416035', currency: 'TRY',
      basketId: 'B1', conversationId: 'c1', paidPrice: 301.0, price: 301.0, token: 'tok',
    };
    const data = ['SUCCESS', '22416035', 'TRY', 'B1', 'c1', '301', '301', 'tok'].join(':');
    const signature = createHmac('sha256', 'sandbox-secret').update(data).digest('hex');

    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...detail, signature }) });
    const result = await new Iyzico({ ...config, fetch }).retrieveCheckoutForm('tok', 'c1');
    expect(result.paymentStatus).toBe('SUCCESS');

    const tampered = vi.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => JSON.stringify({ ...detail, paidPrice: 1, signature }),
    });
    await expect(new Iyzico({ ...config, fetch: tampered }).retrieveCheckoutForm('tok')).rejects.toThrow(/signature/);
  });
});
