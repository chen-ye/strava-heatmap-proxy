# strava-heatmap-proxy

This is a simple [Cloudflare Worker](https://workers.dev) allowing
unauthenticated access to personal and global Strava heatmaps. If you want to
use your personal Strava heatmap in Gaia or Locus, this will give you a URL that
you can use for that.

Note: you **will** need to be a Strava premium subscriber to use the personal
heatmap, while the global heatmaps are available to all Strava accounts.
Personal use only, please. Strava will ratelimit you.

# Usage

If you want to use these heatmaps as a tile layer in another app, here are the
template URLs to use:

- Personal: `https://strava-heatmap-proxy.YOUR_NAMESPACE.workers.dev/personal/orange/all/{zoom}/{x}/{y}@2x.png`
- Global: `https://strava-heatmap-proxy.YOUR_NAMESPACE.workers.dev/global/orange/all/{zoom}/{x}/{y}@2x.png`
- **Health Check**: `https://strava-heatmap-proxy.YOUR_NAMESPACE.workers.dev/health`
  * Returns `200 OK` (JSON: `{"status":"healthy",...}`) if your synced cookies are valid and the proxy can fetch tiles from Strava's CDN. 
  * Returns `500 Internal Server Error` if the session is invalid or has expired.

Check `https://strava-heatmap-proxy.YOUR_NAMESPACE.workers.dev/` for full list
of supported tile colors, activities, and sizes.

# Deploying the proxy

Requirements:

- [wrangler](https://github.com/cloudflare/wrangler) to manage Worker
  deployments

### Strava Credentials

Strava's API doesn't support heatmap access directly, so we'll need to
grab a session cookie from the browser for authentication.

1. Open https://strava.com/maps in your browser
2. Using devtools, find the `_strava4_session` cookie for `strava.com`

We also need your account id. You can find this by clicking on "My Profile"
on the Strava website and taking note of the URL:
`https://www.strava.com/athletes/{strava_id}`.

### Configuration

First, copy the example wrangler configuration file and name it `wrangler.toml`:
```bash
cp wrangler.toml.example wrangler.toml
```

### Secrets

```bash
wrangler login

# The worker uses a KV namespace to cache CloudFront cookies and keep them up to date.
# Create it, and make sure to update wrangler.toml with the ID you get back.
wrangler kv namespace create STRAVA_HEATMAP_PROXY_COOKIES

echo "1234" | wrangler secret put STRAVA_ID

# Generate, display, and upload a secure random Auth Token in one step:
TOKEN=$(openssl rand -hex 16) && echo "Your Token: $TOKEN" && echo "$TOKEN" | wrangler secret put AUTH_TOKEN
```

### Browser Userscript (Automated Cookie Sync)

To keep your session cookies perpetually active without manually updating secrets every few weeks:

1. Install the [Tampermonkey](https://www.tampermonkey.net/) extension in your browser.
2. Install the userscript located in this repository at [`scripts/strava_cookie_syncer.user.js`](scripts/strava_cookie_syncer.user.js).
3. Go to [strava.com](https://www.strava.com/) and make sure you are logged in.
4. Click the Tampermonkey extension icon, open the user script menu, and select **"Configure Sync Settings"**.
5. Enter:
   * **Worker URL**: `https://strava-heatmap-proxy.YOUR-NAMESPACE.workers.dev`
   * **Worker Auth Token**: The `AUTH_TOKEN` secret displayed on your terminal in the step above.
6. Refresh the page. The script will automatically intercept your active session and sync it to the Worker.

### Verify

Check that everything's working by running `npm start` (or `npx wrangler dev`).

1. Open the local health check path to verify connection and session validity:
   [http://127.0.0.1:8787/health](http://127.0.0.1:8787/health)
2. View an example tile containing heatmap data:
   [http://127.0.0.1:8787/global/mobileblue/all/11/351/817@2x.png](http://127.0.0.1:8787/global/mobileblue/all/11/351/817@2x.png) (Downtown Los Angeles)

When you're all set, run the deployment command to bring the site live:

```bash
npm run deploy
```

## (optional) GitHub Actions

Start by forking this repository. You will need to configure three repository secrets for the GitHub Actions deployment workflow:

* [`CF_ACCOUNT_ID`](https://developers.cloudflare.com/fundamentals/get-started/basic-tasks/find-account-and-zone-ids/)
* [`CF_API_TOKEN`](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
* `KV_NAMESPACE_ID`: ID of the `STRAVA_HEATMAP_PROXY_COOKIES` KV store (see above)

You can add them in the GitHub settings UI (`github.com/you/strava-heatmap-proxy/settings/secrets/actions`), or set them directly from your terminal using the GitHub CLI:

```bash
gh secret set CF_ACCOUNT_ID -b "your_cloudflare_account_id"
gh secret set CF_API_TOKEN -b "your_cloudflare_api_token"
gh secret set KV_NAMESPACE_ID -b "your_kv_namespace_id"
```

These secrets will be used by GitHub Actions:

1. [deploy.yml](.github/workflows/deploy.yml): Deploy to Cloudflare on every commit to `main`.

Trigger the action for your first deploy, and you should be good to go. Your site should now be live on `strava-heatmap-proxy.YOUR-NAMESPACE.workers.dev`.
