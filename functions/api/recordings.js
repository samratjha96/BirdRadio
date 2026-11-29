/**
 * Cloudflare Pages Function - Xeno-canto API Proxy
 * 
 * This function handles requests to /api/recordings and proxies them
 * to the Xeno-canto API with the secret API key injected server-side.
 * 
 * The API key is stored as a Cloudflare secret (XENO_CANTO_API_KEY)
 * and is never exposed to the browser.
 */

export async function onRequestGet(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    
    // Extract query parameters
    const query = url.searchParams.get('query');
    const perPage = url.searchParams.get('per_page') || '100';
    const page = url.searchParams.get('page') || '1';

    // Validate required query parameter
    if (!query) {
        return new Response(JSON.stringify({ 
            error: 'Missing query parameter',
            recordings: []
        }), {
            status: 400,
            headers: { 
                'Content-Type': 'application/json',
            },
        });
    }

    // Get the API key from Cloudflare secrets
    const apiKey = env.XENO_CANTO_API_KEY;
    
    if (!apiKey) {
        console.error('XENO_CANTO_API_KEY environment variable is not set');
        return new Response(JSON.stringify({ 
            error: 'Server configuration error',
            recordings: []
        }), {
            status: 500,
            headers: { 
                'Content-Type': 'application/json',
            },
        });
    }

    // Build the Xeno-canto API URL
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
        
        if (!response.ok) {
            console.error(`Xeno-canto API error: ${response.status}`);
            return new Response(JSON.stringify({ 
                error: `Upstream API error: ${response.status}`,
                recordings: []
            }), {
                status: response.status,
                headers: { 
                    'Content-Type': 'application/json',
                },
            });
        }

        // Guard against non-JSON 200 responses (e.g. upstream block pages)
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
            console.error(`Xeno-canto returned non-JSON response: ${contentType}`);
            return new Response(JSON.stringify({ 
                error: 'Upstream API returned invalid response',
                recordings: []
            }), {
                status: 502,
                headers: { 
                    'Content-Type': 'application/json',
                },
            });
        }

        const data = await response.json();

        return new Response(JSON.stringify(data), {
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': 'public, max-age=300', // Cache for 5 minutes
            },
        });
    } catch (error) {
        console.error('Fetch error:', error);
        return new Response(JSON.stringify({ 
            error: 'Failed to fetch from Xeno-canto',
            recordings: []
        }), {
            status: 500,
            headers: { 
                'Content-Type': 'application/json',
            },
        });
    }
}

// Handle OPTIONS for CORS preflight (in case needed for local dev)
export async function onRequestOptions() {
    return new Response(null, {
        headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
        },
    });
}

