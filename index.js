const Router = require("./router");



// Helper to check if required CloudFront cookies are present
function hasCloudFrontCookies(cookies) {
  return (
    cookies["CloudFront-Policy"] &&
    cookies["CloudFront-Key-Pair-Id"] &&
    cookies["CloudFront-Signature"]
  );
}



// Get the _strava4_session cookie, preferring the dedicated secret or extracting from the synced cookie string
function getSessionCookie() {
  if (globalThis.STRAVA_SESSION) {
    return globalThis.STRAVA_SESSION;
  }
  if (COOKIE_CACHE && COOKIE_CACHE.session) {
    return COOKIE_CACHE.session;
  }
  if (globalThis.STRAVA_COOKIES) {
    const match = globalThis.STRAVA_COOKIES.match(/_strava4_session=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

// The Cloudflare worker runtime populates these globals.
const Env = {
  get STRAVA_ID() { return globalThis.STRAVA_ID; },
  get STRAVA_SESSION() { return getSessionCookie(); },
  get TILE_CACHE_SECS() { return +globalThis.TILE_CACHE_SECS || 0; },
  get ALLOWED_ORIGINS() { return (globalThis.ALLOWED_ORIGINS || "*").split(","); },
};

addEventListener("fetch", (event) => {
  event.respondWith(handleRequest(event));
});

async function handleRequest(event) {
  try {
    const url = new URL(event.request.url);
    const isTile = url.pathname.match(/^\/(personal|global)\//);
    const isGet = event.request.method === "GET";

    let response = null;
    if (isTile && isGet) {
      response = await caches.default.match(event.request.url);
    }

    if (!response) {
      const r = new Router();
      r.get("/(personal|global)/.*", (req) =>
        handleTileProxyRequest(req, event),
      );
      r.get("/health", (req) =>
        handleHealthCheckRequest(req, event),
      );
      r.post("/sync-cookies", (req) =>
        handleSyncCookiesRequest(req, event),
      );
      r.options("/sync-cookies", () =>
        handleOptionsSyncCookiesRequest(),
      );
      r.get("/", () => handleIndexRequest());

      response = await r.route(event.request);

      if (Env.TILE_CACHE_SECS > 0 && response.status === 200 && isTile && isGet) {
        response = new Response(response.body, response);
        response.headers.append(
          "Cache-Control",
          `maxage=${Env.TILE_CACHE_SECS}`,
        );
        event.waitUntil(
          caches.default.put(event.request.url, response.clone()),
        );
      }
    }

    return response;
  } catch (err) {
    return new Response(`err in request handler: ${err}`, { status: 500 });
  }
}

function handleIndexRequest() {
  return new Response(`\
Global Heatmap
       256px: /global/:color/:activity/{z}/{x}/{y}@small.png
       512px: /global/:color/:activity/{z}/{x}/{y}.png
      1024px: /global/:color/:activity/{z}/{x}/{y}@2x.png

      colors: mobileblue, orange, hot, blue, bluered, purple, gray
  activities: all, ride, winter, run, water, ...


Personal Heatmap
       512px: /personal/:color/:activity/{z}/{x}/{y}.png
      1024px: /personal/:color/:activity/{z}/{x}/{y}@2x.png

      colors: orange, hot, blue, bluered, purple, gray
  activities: all, ride, winter, run, water, ...


System Endpoints
      Health: GET  /health
        Sync: POST /sync-cookies


Additional Activity Types
    sport_AlpineSki
    sport_BackcountrySki
    sport_Badminton
    sport_Canoeing
    sport_EBikeRide
    sport_EMountainBikeRide
    sport_Golf
    sport_GravelRide
    sport_Handcycle
    sport_Hike
    sport_IceSkate
    sport_InlineSkate
    sport_Kayaking
    sport_Kitesurf
    sport_MountainBikeRide
    sport_NordicSki
    sport_Pickleball
    sport_Ride
    sport_RockClimbing
    sport_RollerSki
    sport_Rowing
    sport_Run
    sport_Sail
    sport_Skateboard
    sport_Snowboard
    sport_Snowshoe
    sport_Soccer
    sport_StandUpPaddling
    sport_Surfing
    sport_Swim
    sport_Tennis
    sport_TrailRun
    sport_Velomobile
    sport_VirtualRide
    sport_VirtualRow
    sport_VirtualRun
    sport_Walk
    sport_Wheelchair
    sport_Windsurf
`);
}

// Health Check Endpoint - Verifies active credentials by loading a test tile
async function handleHealthCheckRequest(request, event) {
  try {
    const mockUrl = new URL(request.url);
    mockUrl.pathname = "/global/mobileblue/all/11/351/817@2x.png";
    const tileRequest = new Request(mockUrl.toString(), {
      method: "GET",
      headers: new Headers(request.headers)
    });

    const response = await handleTileProxyRequest(tileRequest, event);

    if (response.status === 200) {
      return new Response(JSON.stringify({
        status: "healthy",
        message: "Successfully resolved diagnostic tile from Strava CDN",
        timestamp: Date.now()
      }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store, no-cache, must-revalidate"
        }
      });
    }

    const errorDetails = await response.text();
    return new Response(JSON.stringify({
      status: "unhealthy",
      message: `Failed to resolve diagnostic tile: ${response.status}`,
      details: errorDetails.substring(0, 150),
      timestamp: Date.now()
    }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store, no-cache, must-revalidate"
      }
    });
  } catch (err) {
    return new Response(JSON.stringify({
      status: "error",
      message: err.message,
      timestamp: Date.now()
    }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store, no-cache, must-revalidate"
      }
    });
  }
}

// Exchange our session cookie for fresh CloudFront credentials via /maps.
async function refreshCloudFrontCookies() {
  const session = getSessionCookie();
  if (!session) {
    throw new Error(
      "Failed to obtain CloudFront cookies from Strava — no session cookie available",
    );
  }

  const resp = await fetch("https://www.strava.com/maps", {
    headers: {
      Cookie: `_strava4_session=${session}`,
      Referer: "https://www.strava.com/",
      Origin: "https://www.strava.com",
    },
    redirect: "manual",
  });

  const cookieNames = [
    "CloudFront-Key-Pair-Id",
    "CloudFront-Policy",
    "CloudFront-Signature",
    "_strava_idcf",
  ];

  const cookies = {};
  let expiry = 0;

  for (const header of resp.headers.getAll("set-cookie")) {
    const match = header.match(/^([^=]+)=([^;]*)/);
    if (!match) continue;
    const [_, name, value] = match;

    if (value && cookieNames.includes(name)) {
      cookies[name] = value;
    } else if (name === "_strava_CloudFront-Expires" && value) {
      // NOTE TO DEVELOPERS: Strava's custom "_strava_CloudFront-Expires" cookie is already set 
      // in MILLISECONDS (13-digit integer, e.g. 1785823252000) for client convenience. Do NOT scale by 1000!
      expiry = parseInt(value, 10);
    }
  }

  if (cookieNames.some((name) => !cookies[name])) {
    throw new Error(
      "Failed to obtain CloudFront cookies from Strava — session may be invalid",
    );
  }

  const cookieStr = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  return { cookies: cookieStr, expiry };
}

const KV_KEY = "strava_cloudfront_cookies";
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // refresh 5 minutes before expiry

// in-memory cache, persists across requests within an isolate
let COOKIE_CACHE = null;

// Get valid CloudFront cookies, refreshing if needed.
async function getCloudFrontCookies(event) {
  const now = Date.now();

  if (COOKIE_CACHE && COOKIE_CACHE.expiry > now + REFRESH_BUFFER_MS) {
    return COOKIE_CACHE.cookies;
  }

  // 1. Try checking KV cache
  try {
    const fromKv = await STRAVA_HEATMAP_PROXY_COOKIES.get(KV_KEY, {
      type: "json",
    });

    if (fromKv) {
      COOKIE_CACHE = fromKv;
      if (fromKv.expiry && fromKv.expiry > now + REFRESH_BUFFER_MS) {
        return COOKIE_CACHE.cookies;
      }
    }
  } catch (e) {
    // If KV fails or isn't bound, continue
  }



  // 3. Otherwise, refresh from Strava using session cookie
  const freshCookies = await refreshCloudFrontCookies();
  const session = getSessionCookie();
  
  COOKIE_CACHE = {
    cookies: freshCookies.cookies,
    session: session,
    expiry: freshCookies.expiry
  };

  try {
    await STRAVA_HEATMAP_PROXY_COOKIES.put(KV_KEY, JSON.stringify(COOKIE_CACHE), {
      expirationTtl: 30 * 24 * 60 * 60, // 30 days
    });
  } catch (e) {}

  return COOKIE_CACHE.cookies;
}

const PERSONAL_MAP_URL =
  "https://personal-heatmaps-external.strava.com/" +
  "tiles/{strava_id}/{color}/{z}/{x}/{y}{res}.png" +
  "?filter_type={activity}&include_everyone=true" +
  "&include_followers_only=true&respect_privacy_zones=true";

const GLOBAL_MAP_URL =
  "https://content-a.strava.com/" +
  "identified/globalheat/{activity}/{color}/{z}/{x}/{y}{res}.png?v=19{qs}";

// Proxy requests from /kind/color/activity/z/x/y(?@2x).png to baseUrl
async function handleTileProxyRequest(request, event) {
  const url = new URL(request.url);

  const match = url.pathname.match(
    new RegExp(
      "(personal|global)/(\\w+)/(\\w+)/(\\d+)/(\\d+)/(\\d+)(@small|@2x)?.png",
    ),
  );
  if (match === null) {
    return new Response(
      "invalid url, expected: /kind/color/activity/z/x/y.png",
      {
        status: 400,
      },
    );
  }

  const origin = request.headers.get("origin");
  if (!Env.ALLOWED_ORIGINS.includes("*")) {
    if (origin !== null && !Env.ALLOWED_ORIGINS.includes(origin)) {
      return new Response("Origin not allowed", { status: 403 });
    }
  }

  const [_, kind, color, activity, z, x, y, res] = match;
  const data = {
    strava_id: Env.STRAVA_ID,
    color,
    activity,
    x,
    y,
    z,
    // "@small" and "@2x" as part of the URL don't map 1:1 to Strava's API.
    res: res === "@small" ? "" : res || "",
    qs: res === "@small" ? "&px=256" : "",
  };

  const baseUrl = kind === "personal" ? PERSONAL_MAP_URL : GLOBAL_MAP_URL;
  // replace templated data in base URL
  const proxyUrl = baseUrl.replace(/\{(\w+)\}/g, (_, key) => data[key]);

  let cookies = await getCloudFrontCookies(event);

  // Personal heatmap needs the session cookie as well
  if (kind === "personal") {
    cookies += `; _strava4_session=${Env.STRAVA_SESSION}`;
  }

  const proxiedRequest = new Request(proxyUrl, {
    method: "GET",
    headers: new Headers({ Cookie: cookies }),
  });

  let response = await fetch(proxiedRequest);

  // If we get a 403/401, it might mean our cached/KV tokens expired
  if (response.status === 403 || response.status === 401) {
    // Clear caches
    COOKIE_CACHE = null;
    try {
      await STRAVA_HEATMAP_PROXY_COOKIES.delete(KV_KEY);
    } catch (e) {}

    // Retry once by forcing a refresh
    try {
      const freshCookies = await refreshCloudFrontCookies();
      const now = Date.now();
      const session = getSessionCookie();
      COOKIE_CACHE = {
        cookies: freshCookies.cookies,
        session: session,
        expiry: freshCookies.expiry
      };
      
      try {
        await STRAVA_HEATMAP_PROXY_COOKIES.put(KV_KEY, JSON.stringify(COOKIE_CACHE), {
          expirationTtl: 30 * 24 * 60 * 60, // 30 days
        });
      } catch (e) {}

      let retryCookies = freshCookies.cookies;
      if (kind === "personal") {
        retryCookies += `; _strava4_session=${Env.STRAVA_SESSION}`;
      }

      const retryRequest = new Request(proxyUrl, {
        method: "GET",
        headers: new Headers({ Cookie: retryCookies }),
      });
      response = await fetch(retryRequest);
    } catch (e) {
      // Ignore, return the original response
    }
  }

  response = new Response(await response.arrayBuffer(), response);

  response.headers.append("Access-Control-Allow-Origin", origin);

  return response;
}

// Handle Direct Cookie Synchronization from userscript
async function handleSyncCookiesRequest(request, event) {
  // 1. Verify AUTH_TOKEN
  const authHeader = request.headers.get("Authorization");
  if (!globalThis.AUTH_TOKEN || authHeader !== `Bearer ${globalThis.AUTH_TOKEN}`) {
    return new Response("Unauthorized", { 
      status: 401,
      headers: { "Access-Control-Allow-Origin": "*" }
    });
  }

  try {
    const cookiesObj = await request.json();
    const session = cookiesObj["_strava4_session"];
    if (!session) {
      return new Response("Missing _strava4_session cookie", { 
        status: 400,
        headers: { "Access-Control-Allow-Origin": "*" }
      });
    }

    // Determine the CloudFront cookies and expiration
    let expiry = parseInt(cookiesObj["_strava_CloudFront-Expires"], 10) || 0;
    let cfCookieStr = "";
    if (hasCloudFrontCookies(cookiesObj)) {
      cfCookieStr = Object.entries(cookiesObj)
        .filter(([k]) => k !== "_strava4_session" && k !== "_strava_CloudFront-Expires")
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    }

    // Save to KV cache. We store the session alongside the cloudfront cookies.
    const cacheData = {
      cookies: cfCookieStr,
      session: session,
      expiry: expiry
    };

    // Store in KV with a long TTL (e.g. 30 days) to prevent session loss
    await STRAVA_HEATMAP_PROXY_COOKIES.put(KV_KEY, JSON.stringify(cacheData), {
      expirationTtl: 30 * 24 * 60 * 60, // 30 days
    });
    
    // Reset in-memory cache
    COOKIE_CACHE = cacheData;

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*" 
      }
    });
  } catch (e) {
    return new Response(`Error: ${e.message}`, { 
      status: 500,
      headers: { "Access-Control-Allow-Origin": "*" }
    });
  }
}

// Handle CORS Preflight Pre-checks
function handleOptionsSyncCookiesRequest() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
    },
  });
}

// Log the active AUTH_TOKEN on isolate initialization for easy retrieval via wrangler tail / Cloudflare dashboard logs
if (globalThis.AUTH_TOKEN) {
  console.log(`[Config] Active AUTH_TOKEN: ${globalThis.AUTH_TOKEN}`);
} else {
  console.warn("[Config] WARNING: AUTH_TOKEN secret is not set! Direct cookie synchronization will be disabled.");
}



