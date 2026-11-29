/**
 * Minimal PayTR iFrame integration using only node:http.
 *
 *   PAYTR_MERCHANT_ID=... PAYTR_MERCHANT_KEY=... PAYTR_MERCHANT_SALT=... npx tsx examples/paytr-server.ts
 *
 * PayTR must be able to reach /paytr/callback, so expose the server with a
 * tunnel (e.g. ngrok) and set that URL as the Callback URL in the PayTR panel.
 */
import { createServer } from 'node:http';
import { PayTR } from '../src';

const paytr = new PayTR({
  merchantId: process.env.PAYTR_MERCHANT_ID ?? '',
  merchantKey: process.env.PAYTR_MERCHANT_KEY ?? '',
  merchantSalt: process.env.PAYTR_MERCHANT_SALT ?? '',
  testMode: true,
  debug: true,
});

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';

function readForm(req: import('node:http').IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(data))));
    req.on('error', reject);
  });
}

createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      const { iframeUrl } = await paytr.createIframeToken({
        orderId: `ORD${Date.now()}`,
        amount: 15000,
        email: 'tenant@example.com',
        userIp: (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0] ?? '127.0.0.1',
        userName: 'Test User',
        userAddress: 'İstanbul',
        userPhone: '05550000000',
        basket: [{ id: 'rent', name: 'Kira ödemesi', price: 15000, quantity: 1 }],
        successUrl: `${BASE_URL}/ok`,
        failUrl: `${BASE_URL}/fail`,
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html><html><body>
<script src="https://www.paytr.com/js/iframeResizer.min.js"></script>
<iframe src="${iframeUrl}" id="paytriframe" frameborder="0" scrolling="no" style="width:100%;"></iframe>
<script>iFrameResize({}, '#paytriframe');</script>
</body></html>`);
      return;
    }

    if (req.method === 'POST' && req.url === '/paytr/callback') {
      const result = paytr.verifyCallback(await readForm(req));
      if (!result.valid) {
        res.writeHead(400).end('bad hash');
        return;
      }
      // Update the order idempotently here: PayTR may deliver the same callback twice.
      console.log(`Order ${result.orderId}: ${result.approved ? 'PAID' : `FAILED (${result.message})`}`);
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('OK');
      return;
    }

    // ok/fail pages are for the user only. Never mark an order paid here.
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(req.url ?? '');
  } catch (err) {
    console.error(err);
    res.writeHead(500).end('error');
  }
}).listen(3000, () => console.log(`Listening on ${BASE_URL}`));
