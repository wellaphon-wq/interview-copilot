/* Cloudflare Worker: passthrough proxy for the Lunaroute API.
 * Usage:  https://<worker>.workers.dev/<path>?...   (e.g. /v1/models)
 *         https://<worker>.workers.dev/?url=https://gw.lunaroute.com/v1/models
 * Forwards method, headers (incl. Authorization) and body to gw.lunaroute.com
 * and adds permissive CORS headers so any origin can call it.
 */

const UPSTREAM = 'https://gw.lunaroute.com';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);
    let target;
    if (reqUrl.searchParams.get('url')) {
      target = reqUrl.searchParams.get('url');
    } else if (reqUrl.pathname && reqUrl.pathname !== '/') {
      // Path-style: worker.dev/v1/models -> gw.lunaroute.com/v1/models
      target = UPSTREAM + reqUrl.pathname + reqUrl.search;
    } else {
      return new Response(
        'Lunaroute CORS proxy. Call /v1/models or /v1/chat/completions, or use ?url=<full-url>',
        { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'text/plain' } }
      );
    }

    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.delete('origin');
    headers.delete('referer');
    headers.delete('cookie');

    try {
      const upstream = await fetch(target, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? null : request.body,
        redirect: 'follow',
      });

      const respHeaders = new Headers(upstream.headers);
      for (const [k, v] of Object.entries(CORS_HEADERS)) respHeaders.set(k, v);

      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'upstream_unreachable', detail: String(err) }), {
        status: 502,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
  },
};
