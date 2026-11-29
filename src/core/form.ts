import type { ThreeDSForm } from './types';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders a self-submitting HTML page for a 3D Secure form. Send it as the
 * response body of the request that starts the payment.
 */
export function renderAutoSubmitForm(form: ThreeDSForm, title = 'Redirecting to your bank…'): string {
  const inputs = Object.entries(form.fields)
    .map(([k, v]) => `    <input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}" />`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="tr">
<head><meta charset="utf-8" /><title>${escapeHtml(title)}</title></head>
<body>
  <form id="tpg-3ds" method="${form.method}" action="${escapeHtml(form.action)}">
${inputs}
    <noscript><button type="submit">Continue</button></noscript>
  </form>
  <script>document.getElementById('tpg-3ds').submit();</script>
</body>
</html>`;
}
