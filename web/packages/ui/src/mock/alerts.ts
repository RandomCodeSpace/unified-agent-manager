// The in-browser fake's alerts (Settings → Server → Alerts to a web address): off, without an address, until the page sets one.
import type { Alerts, AlertsChange } from '../api';

let alerts: Alerts = {
  on: false,
  host: '',
  format: 'json',
  notices: ['question', 'permission', 'failed', 'finished', 'ship', 'disk'],
};

/** GET and PATCH /api/alerts. */
export function mockAlerts(method: string, body: unknown): Response {
  if (method === 'PATCH') {
    const { url, ...rest } = body as AlertsChange;
    let host = alerts.host;
    if (url !== undefined) host = URL.canParse(url) ? new URL(url).host : '';
    alerts = { ...alerts, ...rest, host, on: !!host && (rest.on ?? alerts.on) };
  }
  return new Response(JSON.stringify(alerts), { headers: { 'Content-Type': 'application/json' } });
}
