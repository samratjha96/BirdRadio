/**
 * Cloudflare Worker - Xeno-canto API Proxy
 * 
 * Deploy this to Cloudflare Workers (free tier available).
 * This keeps your API key secure on the server side.
 * 
 * Setup:
 * 1. Go to https://workers.cloudflare.com/
 * 2. Create a new Worker
 * 3. Paste this code
 * 4. Add your API key as an environment variable named XENO_CANTO_API_KEY
 * 5. Deploy and note your worker URL (e.g., https://your-worker.your-subdomain.workers.dev)
 * 6. Update PROXY_URL in app.js with your worker URL
 */

export default {
    async fetch(request, env) {
        // Handle CORS preflight
        if (request.method === 'OPTIONS') {
            return new Response(null, {
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'GET, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type',
                },
            });
        }

        // Only allow GET requests
        if (request.method !== 'GET') {
            return new Response('Method not allowed', { status: 405 });
        }

        // Get the query from the request URL
        const url = new URL(request.url);
        const query = url.searchParams.get('query');

        if (!query) {
            return new Response(JSON.stringify({ error: 'Missing query parameter' }), {
                status: 400,
                headers: {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*',
                },
            });
        }

        // Get optional parameters
        const page = url.searchParams.get('page') || '1';
        const perPage = url.searchParams.get('per_page') || '50';

        // Build the Xeno-canto API URL with the secret key
        const apiKey = env.XENO_CANTO_API_KEY;
        const xcUrl = `https://xeno-canto.org/api/3/recordings?query=${encodeURIComponent(query)}&key=${apiKey}&per_page=${perPage}&page=${page}`;

        try {
            // Xeno-canto serves an HTML block page (HTTP 200) to requests without
            // a User-Agent. Workers fetch sends none by default, so identify the app.
            const response = await fetch(xcUrl, {
                headers: {
                    'User-Agent': 'BirdRadio/1.0 (https://bird-radio.pages.dev)',
                    'Accept': 'application/json',
                },
            });
            const data = await response.json();

            // Return the response with CORS headers
            return new Response(JSON.stringify(data), {
                headers: {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*',
                    'Cache-Control': 'public, max-age=300', // Cache for 5 minutes
                },
            });
        } catch (error) {
            return new Response(JSON.stringify({ error: 'Failed to fetch from Xeno-canto' }), {
                status: 500,
                headers: {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*',
                },
            });
        }
    },
};
