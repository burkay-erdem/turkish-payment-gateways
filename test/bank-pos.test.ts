import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  Garanti,
  NESTPAY_GATEWAYS,
  NestPay,
  escapeNestPayValue,
  garantiHashedPassword,
  nestPayHashV3,
  renderAutoSubmitForm,
} from '../src';

describe('NestPay (Payten / EST)', () => {
  const nestpay = new NestPay({ clientId: '700655000200', storeKey: 'TRPS0200', gatewayUrl: NESTPAY_GATEWAYS.test });

  it('escapes pipes and backslashes', () => {
    expect(escapeNestPayValue('a|b\\c')).toBe('a\\|b\\\\c');
  });

  it('sorts parameters case-insensitively and appends the store key', () => {
    const hash = nestPayHashV3({ oid: '1', Amount: '10.00', clientid: 'X', hash: 'ignored', encoding: 'utf-8' }, 'KEY');
    const expected = createHash('sha512').update('10.00|X|1|KEY').digest('base64');
    expect(hash).toBe(expected);
  });

  it('builds a 3D_PAY_HOSTING form with a ver3 hash', () => {
    const form = nestpay.build3DForm({
      orderId: 'ORD1', amount: 15050, successUrl: 'https://example.com/ok', failUrl: 'https://example.com/fail', installment: 3,
    });
    expect(form.action).toBe(NESTPAY_GATEWAYS.test);
    expect(form.fields).toMatchObject({ amount: '150.50', currency: '949', storetype: '3D_PAY_HOSTING', Instalment: '3' });
    const { hash, ...rest } = form.fields;
    expect(hash).toBe(nestPayHashV3(rest, 'TRPS0200'));
  });

  it('accepts a correctly signed approved response and rejects tampering', () => {
    const response: Record<string, string> = {
      oid: 'ORD1', amount: '150.50', mdStatus: '1', Response: 'Approved', ProcReturnCode: '00', clientid: '700655000200',
    };
    response.HASH = nestPayHashV3(response, 'TRPS0200');
    expect(nestpay.verify3DResponse(response)).toMatchObject({ valid: true, approved: true, orderId: 'ORD1' });
    expect(nestpay.verify3DResponse({ ...response, amount: '1.00' })).toMatchObject({ valid: false, approved: false });
  });

  it('does not approve a valid response with failed 3D authentication', () => {
    const response: Record<string, string> = { oid: 'ORD1', mdStatus: '0', Response: 'Declined', ProcReturnCode: '99' };
    response.HASH = nestPayHashV3(response, 'TRPS0200');
    expect(nestpay.verify3DResponse(response)).toMatchObject({ valid: true, approved: false });
  });
});

describe('Garanti BBVA', () => {
  const garanti = new Garanti({
    merchantId: '7000679', terminalId: '30691297', provisionPassword: '123qweASD/', storeKey: '12345678',
  });

  it('pads the terminal id to 9 digits for the hashed password', () => {
    const expected = createHash('sha1').update('123qweASD/030691297').digest('hex').toUpperCase();
    expect(garantiHashedPassword('123qweASD/', '30691297')).toBe(expected);
  });

  it('builds a 3D form with the documented field order in the hash', () => {
    const form = garanti.build3DForm({
      orderId: 'ORD1', amount: 15050, successUrl: 'https://example.com/ok', failUrl: 'https://example.com/fail',
      email: 'a@example.com', customerIp: '85.105.1.1',
    });
    const hashedPassword = garantiHashedPassword('123qweASD/', '30691297');
    const expected = createHash('sha512')
      .update('30691297' + 'ORD1' + '15050' + '949' + 'https://example.com/ok' + 'https://example.com/fail' + 'sales' + '' + '12345678' + hashedPassword)
      .digest('hex')
      .toUpperCase();

    expect(form.fields.secure3dhash).toBe(expected);
    expect(form.fields).toMatchObject({ txnamount: '15050', apiversion: '512', secure3dsecuritylevel: '3D_OOS_PAY', mode: 'TEST' });
  });

  it('verifies the response using hashparams', () => {
    const body: Record<string, string> = {
      orderid: 'ORD1', mdstatus: '1', procreturncode: '00', txnamount: '15050', hashparams: 'orderid:mdstatus:procreturncode:txnamount',
    };
    body.hash = createHash('sha512').update('ORD1' + '1' + '00' + '15050' + '12345678').digest('hex').toUpperCase();
    expect(garanti.verify3DResponse(body)).toMatchObject({ valid: true, approved: true });
    expect(garanti.verify3DResponse({ ...body, txnamount: '1' })).toMatchObject({ valid: false, approved: false });
  });
});

describe('renderAutoSubmitForm', () => {
  it('escapes values', () => {
    const html = renderAutoSubmitForm({ action: 'https://bank.example/3d', method: 'POST', fields: { a: '"><script>' } });
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;"');
    expect(html).not.toContain('"><script>');
  });
});
