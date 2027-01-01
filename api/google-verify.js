// Google Search Console ownership verification file.
// Google demands the byte-exact content "google-site-verification: <filename>"
// and refuses a wrapped HTML document, so this cannot live in public/: Vercel's
// build-time analytics step scans output files and throws on HTML without </head>.
const BODY = 'google-site-verification: googlee365b1359aed8a91.html';

export function createGoogleVerifyHandler() {
  return async function handle(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    return new Response(request.method === 'HEAD' ? null : BODY, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600',
        'X-Robots-Tag': 'noindex'
      }
    });
  };
}

export default { fetch: createGoogleVerifyHandler() };
