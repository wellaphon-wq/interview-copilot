export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let targetUrl = url.searchParams.get('url');

    if (!targetUrl) {
      return new Response('Missing ?url= parameter. Usage: https://your-worker.workers.dev/?url=https://api.example.com/endpoint', {
        status: 400,
        headers: { 'Content-Type': 'text/plain' }
      });
    }

    // Handle OPTIONS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Max-Age': '86400',
        }
      });
    }

    const upstreamHeaders = new Headers(request.headers);
    upstreamHeaders.delete('origin');
    upstreamHeaders.delete('referer');

    const response = await fetch(targetUrl, {
      method: request.method,
      headers: upstreamHeaders,
      body: request.body,
    });

    const corsHeaders = new Headers(response.headers);
    corsHeaders.set('Access-Control-Allow-Origin', '*');
    corsHeaders.set('Access-Control-Expose-Headers', '*');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: corsHeaders,
    });
  }
}
