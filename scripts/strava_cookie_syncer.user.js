// ==UserScript==
// @name         Strava Cookie Syncer
// @namespace    http://tampermonkey.net/
// @version      1.2
// @description  Automatically syncs Strava cookies to Cloudflare Worker custom endpoint
// @author       Chen Ye
// @updateURL    https://github.com/chen-ye/strava-heatmap-proxy/raw/refs/heads/main/scripts/strava_cookie_syncer.user.js
// @downloadURL  https://github.com/chen-ye/strava-heatmap-proxy/raw/refs/heads/main/scripts/strava_cookie_syncer.user.js
// @match        https://www.strava.com/*
// @connect      *
// @grant        GM_cookie
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        GM_log
// ==/UserScript==

(function() {
    'use strict';

    const CONFIG_KEYS = {
        WORKER_URL: 'CF_WORKER_URL',
        AUTH_TOKEN: 'CF_AUTH_TOKEN'
    };

    const REQUIRED_COOKIES = [
        '_strava4_session',
        'CloudFront-Policy',
        'CloudFront-Key-Pair-Id',
        'CloudFront-Signature'
    ];

    function getStoredConfig() {
        return {
            workerUrl: GM_getValue(CONFIG_KEYS.WORKER_URL),
            authToken: GM_getValue(CONFIG_KEYS.AUTH_TOKEN)
        };
    }

    function promptForConfig() {
        const config = getStoredConfig();

        let workerUrl = prompt('Enter your Worker URL (e.g., https://strava-heatmap-proxy.YOUR-SUBDOMAIN.workers.dev):', config.workerUrl || '');
        if (workerUrl === null) return;
        
        // Strip trailing slash if present
        workerUrl = workerUrl.trim().replace(/\/+$/, '');

        const authToken = prompt('Enter your Worker Auth Token (pre-shared key):', config.authToken || '');
        if (authToken === null) return;

        GM_setValue(CONFIG_KEYS.WORKER_URL, workerUrl);
        GM_setValue(CONFIG_KEYS.AUTH_TOKEN, authToken.trim());

        GM_notification('Configuration saved. Sync will run on next page load.', 'Strava Cookie Syncer');
    }

    GM_registerMenuCommand('Configure Sync Settings', promptForConfig);

    async function getStravaCookies() {
        return new Promise((resolve, reject) => {
            GM_cookie.list({ domain: '.strava.com' }, (cookies, error) => {
                if (error) {
                    reject(error);
                    return;
                }

                // Filter and format cookies
                const filtered = cookies.filter(c => REQUIRED_COOKUES_CONTAIN(c.name));
                
                function REQUIRED_COOKUES_CONTAIN(name) {
                    return REQUIRED_COOKIES.includes(name);
                }

                const cookieString = filtered.map(c => `${c.name}=${c.value}`).join('; ');
                resolve(cookieString);
            });
        });
    }

    async function syncCookiesToWorker(cookieString) {
        const config = getStoredConfig();
        if (!config.workerUrl || !config.authToken) {
            GM_log('Missing configuration. Please configure via user script menu.');
            return;
        }

        const url = `${config.workerUrl}/sync-cookies`;

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: url,
                headers: {
                    'Authorization': `Bearer ${config.authToken}`,
                    'Content-Type': 'application/json'
                },
                data: JSON.stringify({
                    cookies: cookieString
                }),
                onload: function(response) {
                    if (response.status >= 200 && response.status < 300) {
                        resolve(response);
                    } else {
                        reject(new Error(`Failed to sync cookies: ${response.status} ${response.responseText}`));
                    }
                },
                onerror: function(error) {
                    reject(error);
                }
            });
        });
    }

    async function main() {
        const config = getStoredConfig();
        if (!config.workerUrl || !config.authToken) {
            GM_notification('Config missing. Configure using Userscript Manager menu commands.', 'Strava Cookie Syncer');
            console.error('Strava Cookie Syncer: Config missing.');
            return;
        }

        try {
            const currentCookies = await getStravaCookies();

            // Check if we have the critical session cookie
            if (!currentCookies.includes('_strava4_session')) {
                console.log('Strava Cookie Syncer: _strava4_session not found. Are you logged in?');
                return;
            }

            const lastUploaded = GM_getValue('last_uploaded_cookies');
            const lastUploadTime = GM_getValue('last_upload_time') || 0;
            const now = Date.now();
            const ONE_HOUR = 60 * 60 * 1000;

            // Check if we should update
            // 1. If cookies content changed significantly (implied by comparing strings)
            // 2. AND enough time has passed (throttling)

            const hasChanged = currentCookies !== lastUploaded;
            const timeDiff = now - lastUploadTime;
            const throttled = timeDiff < ONE_HOUR;

            if (hasChanged) {
                if (throttled) {
                    console.log(`Strava Cookie Syncer: Cookies changed, but throttling updates (Last update: ${Math.round(timeDiff/60000)} mins ago).`);
                } else {
                    console.log('Strava Cookie Syncer: Cookies changed. Syncing to Worker...');
                    await syncCookiesToWorker(currentCookies);
                    GM_setValue('last_uploaded_cookies', currentCookies);
                    GM_setValue('last_upload_time', now);
                    GM_notification('Strava cookies synced to Worker successfully.', 'Strava Cookie Syncer');
                }
            } else {
                console.log('Strava Cookie Syncer: Cookies unchanged. Skipping sync.');
            }

        } catch (err) {
            console.error('Strava Cookie Syncer Error:', err);
            GM_log('Error: ' + err.message);
        }
    }

    // Run on page load (with a slight delay to ensure cookies are settled)
    setTimeout(main, 2000);

})();
