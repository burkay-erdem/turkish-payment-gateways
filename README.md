# turkish-payment-gateways

[![CI](https://github.com/burkay-erdem/turkish-payment-gateways/actions/workflows/ci.yml/badge.svg)](https://github.com/burkay-erdem/turkish-payment-gateways/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Dependencies](https://img.shields.io/badge/runtime%20dependencies-0-2ea44f)
![License](https://img.shields.io/badge/license-MIT-blue)

A small, type-safe Node.js toolkit for the payment providers Turkish businesses actually use:

| Provider | What's covered |
| --- | --- |
| **PayTR** | iFrame API token, callback (notification) verification |
| **iyzico** | IYZWSv2 request signing, Checkout Form initialize / retrieve, response signature check |
| **NestPay** (Payten/EST: İş Bankası, Akbank, Halkbank, Ziraat, TEB…) | 3D Secure form with hash `ver3`, response verification |
| **Garanti BBVA** | 3D Secure (`3D_OOS_PAY`, `3D_PAY`, `3D`) form with SHA-512 hash, response verification |

Every provider has its own hashing rules, field order and quirks. Getting one character wrong usually ends in a vague *"hash hatalı"* error. This library puts those rules in one tested place behind a consistent API.

## Why another payment library?

- **Zero runtime dependencies.** Only `node:crypto`. Bring your own `fetch` (Node 18+ has one built in).
- **Money as integers.** All amounts are in minor units (kuruş): `15050` means 150.50 TRY. Each provider's format (`"150.50"`, `"150.5"`, `"15050"`) is produced at the edge. No floating-point surprises.
- **Verification first.** Every callback or redirect handler returns `{ valid, approved }`. `approved` can only be `true` when the signature is valid, and comparisons are constant-time.
- **Hosted card pages by default.** NestPay uses `3D_PAY_HOSTING` and Garanti uses `3D_OOS_PAY`, so card numbers never touch your servers and your PCI DSS scope stays small.
- **Testable.** Request builders are pure functions, and HTTP goes through an injectable `fetch`.

## Install

```bash
npm install github:burkay-erdem/turkish-payment-gateways
```

## Usage

### PayTR (iFrame API)

```ts
import { PayTR } from 'turkish-payment-gateways';

const paytr = new PayTR({
  merchantId: process.env.PAYTR_MERCHANT_ID!,
  merchantKey: process.env.PAYTR_MERCHANT_KEY!,
  merchantSalt: process.env.PAYTR_MERCHANT_SALT!,
  testMode: true,
});

// 1) Create a payment page
const { iframeUrl } = await paytr.createIframeToken({
  orderId: 'ORD20261129001',          // alphanumeric only
  amount: 15050,                      // 150.50 TRY
  email: 'tenant@example.com',
  userIp: req.ip,
  userName: 'Ayşe Yılmaz',
  userAddress: 'Kadıköy, İstanbul',
  userPhone: '05551112233',
  basket: [{ id: 'rent', name: 'Aralık kira', price: 15050, quantity: 1 }],
  successUrl: 'https://example.com/payment/ok',
  failUrl: 'https://example.com/payment/fail',
});

// 2) Callback URL (server-to-server)
app.post('/paytr/callback', express.urlencoded({ extended: false }), (req, res) => {
  const result = paytr.verifyCallback(req.body);
  if (!result.valid) return res.status(400).send('bad hash');
  if (result.approved) markOrderPaid(result.orderId);   // make this idempotent
  res.send('OK');                                       // PayTR retries until it gets "OK"
});
```

A runnable version using only `node:http` is in [`examples/paytr-server.ts`](examples/paytr-server.ts).

### iyzico (Checkout Form)

```ts
import { Iyzico, IYZICO_PRODUCTION_URL } from 'turkish-payment-gateways';

const iyzico = new Iyzico({ apiKey, secretKey /*, baseUrl: IYZICO_PRODUCTION_URL */ });

const { checkoutFormContent, token } = await iyzico.initializeCheckoutForm({
  conversationId: 'c-1',
  basketId: 'B-1',
  price: 30000,
  callbackUrl: 'https://example.com/iyzico/callback',
  buyer: { id: 'U1', name: 'Mehmet', surname: 'Demir', email, phone, ip, address, city: 'Ankara', country: 'Turkey' },
  basket: [{ id: 'rent', name: 'Kira', price: 30000, quantity: 1 }],
});

// On callback, iyzico posts a token. The response signature is verified automatically.
const detail = await iyzico.retrieveCheckoutForm(req.body.token);
if (detail.paymentStatus === 'SUCCESS') { /* ... */ }
```

### Bank virtual POS with 3D Secure

```ts
import { NestPay, NESTPAY_GATEWAYS, Garanti, renderAutoSubmitForm } from 'turkish-payment-gateways';

const isbank = new NestPay({ clientId, storeKey, gatewayUrl: NESTPAY_GATEWAYS.test });
const garanti = new Garanti({ merchantId, terminalId, provisionPassword, storeKey, mode: 'TEST' });

// Start: send an auto-submitting form that takes the customer to the bank
app.post('/pay', (req, res) => {
  const form = isbank.build3DForm({
    orderId: 'ORD-1', amount: 15050, installment: 3,
    successUrl: 'https://example.com/pos/ok', failUrl: 'https://example.com/pos/fail',
  });
  res.type('html').send(renderAutoSubmitForm(form));
});

// Finish: the bank posts the result back. Check BOTH ok and fail URLs.
app.post('/pos/:result', express.urlencoded({ extended: false }), (req, res) => {
  const result = isbank.verify3DResponse(req.body);
  if (result.approved) markOrderPaid(result.orderId);
  res.redirect(result.approved ? '/thanks' : '/payment-failed');
});
```

## Design notes

```
src/
├── core/                 # provider-agnostic building blocks
│   ├── amount.ts         # minor-unit validation and formatting
│   ├── crypto.ts         # SHA-1/512, HMAC-SHA256, constant-time compare
│   ├── errors.ts         # PaymentError with typed error codes
│   ├── form.ts           # XSS-safe auto-submit form renderer for 3D Secure
│   └── types.ts
└── providers/
    ├── paytr/
    ├── iyzico/
    ├── nestpay/
    └── garanti/
```

- **`build*` and `verify*` are pure.** They don't do I/O, so you can unit-test your checkout without mocking HTTP.
- **Errors carry a code.** `INVALID_AMOUNT`, `INVALID_SIGNATURE`, `PROVIDER_ERROR` and so on, so callers can branch without parsing messages.
- **Basket totals are checked locally.** PayTR and iyzico reject baskets that don't add up to the charged amount, so the library throws before making a request.

## Before going live

Payment providers update their specs, and some banks use slightly different settings per merchant. Before you switch to production:

1. Run a full purchase in each provider's **test environment** with its test cards.
2. Confirm that the ok/fail redirects **and** the server-to-server callbacks are verified.
3. Make order updates **idempotent**. Callbacks can arrive more than once.
4. Keep `merchantKey`, `secretKey`, `storeKey` and passwords in environment variables or a secret manager, never in the repository.

## Development

```bash
npm install
npm test          # vitest
npm run typecheck
npm run build     # ESM + CJS + .d.ts via tsup
```

## Roadmap

- [ ] Kuveyt Türk (XML 3D model)
- [ ] Refund / cancel helpers for each provider
- [ ] Installment and BIN lookup (iyzico)
- [ ] PayTR Direct API and Link API

## License

MIT © Burkay Erdem
