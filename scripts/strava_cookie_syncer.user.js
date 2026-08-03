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
        'CloudFront-Signature',
        '_strava_CloudFront-Expires'
    ];

    function getStoredConfig() {
        return {
            workerUrl: GM_getValue(CONFIG_KEYS.WORKER_URL),
            authToken: GM_getValue(CONFIG_KEYS.AUTH_TOKEN)
        };
    }

    class StravaCookieSyncerConfig extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
        }

        connectedCallback() {
            const config = getStoredConfig();

            const style = document.createElement('style');
            style.textContent = `
                .backdrop {
                    position: fixed;
                    top: 0; left: 0; right: 0; bottom: 0;
                    background: rgba(0, 0, 0, 0.6);
                    backdrop-filter: blur(8px);
                    z-index: 99999999;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                }
                .card {
                    background: #1e1e1e;
                    border: 1px solid rgba(255, 255, 255, 0.1);
                    border-radius: 12px;
                    padding: 24px;
                    width: 420px;
                    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.5);
                    color: #f3f3f3;
                    box-sizing: border-box;
                }
                .title {
                    margin: 0 0 16px 0;
                    font-size: 18px;
                    font-weight: 600;
                    color: #fc5200; /* Strava Orange */
                }
                .field {
                    margin-bottom: 16px;
                }
                .field label {
                    display: block;
                    margin-bottom: 6px;
                    font-size: 13px;
                    color: #a0a0a0;
                }
                .field input {
                    width: 100%;
                    box-sizing: border-box;
                    background: #2a2a2a;
                    border: 1px solid rgba(255, 255, 255, 0.15);
                    border-radius: 6px;
                    padding: 10px 12px;
                    color: #fff;
                    font-size: 14px;
                }
                .field input:focus {
                    outline: none;
                    border-color: #fc5200;
                }
                .actions {
                    display: flex;
                    justify-content: flex-end;
                    gap: 12px;
                    margin-top: 24px;
                }
                .btn {
                    padding: 10px 16px;
                    border-radius: 6px;
                    border: none;
                    font-size: 14px;
                    font-weight: 600;
                    cursor: pointer;
                    transition: background 0.2s;
                }
                .btn-cancel {
                    background: transparent;
                    color: #a0a0a0;
                    border: 1px solid rgba(255, 255, 255, 0.15);
                }
                .btn-cancel:hover {
                    background: rgba(255, 255, 255, 0.05);
                    color: #fff;
                }
                .btn-save {
                    background: #fc5200;
                    color: #fff;
                }
                .btn-save:hover {
                    background: #e34a00;
                }
            `;

            const wrapper = document.createElement('div');
            wrapper.className = 'backdrop';
            wrapper.innerHTML = `
                <div class="card">
                    <h2 class="title">Sync Settings</h2>
                    <div class="field">
                        <label for="worker-url">Worker URL</label>
                        <input type="text" id="worker-url" placeholder="https://strava-heatmap-proxy.YOUR-SUBDOMAIN.workers.dev" value="${config.workerUrl || ''}">
                    </div>
                    <div class="field">
                        <label for="auth-token">Worker Auth Token (Pre-shared Key)</label>
                        <input type="password" id="auth-token" placeholder="Enter pre-shared key" value="${config.authToken || ''}">
                    </div>
                    <div class="actions">
                        <button class="btn btn-cancel" id="btn-cancel">Cancel</button>
                        <button class="btn btn-save" id="btn-save">Save Settings</button>
                    </div>
                </div>
            `;

            this.shadowRoot.appendChild(style);
            this.shadowRoot.appendChild(wrapper);

            // Bind events
            const cancelBtn = this.shadowRoot.getElementById('btn-cancel');
            const saveBtn = this.shadowRoot.getElementById('btn-save');
            const backdrop = wrapper;

            cancelBtn.addEventListener('click', () => this.close());
            backdrop.addEventListener('click', (e) => {
                if (e.target === backdrop) this.close();
            });

            saveBtn.addEventListener('click', () => {
                const urlInput = this.shadowRoot.getElementById('worker-url').value.trim().replace(/\/+$/, '');
                const tokenInput = this.shadowRoot.getElementById('auth-token').value.trim();

                if (!urlInput || !tokenInput) {
                    alert('Both fields are required.');
                    return;
                }

                GM_setValue(CONFIG_KEYS.WORKER_URL, urlInput);
                GM_setValue(CONFIG_KEYS.AUTH_TOKEN, tokenInput);

                GM_notification('Configuration saved. Sync will run on next page load.', 'Strava Cookie Syncer');
                this.close();
            });
        }

        close() {
            this.remove();
        }
    }
    customElements.define('strava-cookie-syncer-config', StravaCookieSyncerConfig);

    function promptForConfig() {
        let existing = document.querySelector('strava-cookie-syncer-config');
        if (existing) return;

        const modal = document.createElement('strava-cookie-syncer-config');
        document.body.appendChild(modal);
    }

    GM_registerMenuCommand('Configure Sync Settings', promptForConfig);

    async function getStravaCookies() {
        return new Promise((resolve, reject) => {
            GM_cookie.list({ domain: '.strava.com' }, (cookies, error) => {
                if (error) {
                    reject(error);
                    return;
                }

                const cookiesObj = {};
                cookies.forEach(c => {
                    if (REQUIRED_COOKIES.includes(c.name)) {
                        cookiesObj[c.name] = c.value;
                    }
                });
                resolve(cookiesObj);
            });
        });
    }

    async function syncCookiesToWorker(cookiesObj) {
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
                data: JSON.stringify(cookiesObj),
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
            if (!currentCookies._strava4_session) {
                console.log('Strava Cookie Syncer: _strava4_session not found. Are you logged in?');
                return;
            }

            const currentCookiesStr = JSON.stringify(currentCookies);
            const lastUploaded = GM_getValue('last_uploaded_cookies');
            const lastUploadTime = GM_getValue('last_upload_time') || 0;
            const now = Date.now();
            const ONE_HOUR = 60 * 60 * 1000;

            // Check if we should update
            // 1. If cookies content changed significantly (implied by comparing strings)
            // 2. AND enough time has passed (throttling)

            const hasChanged = currentCookiesStr !== lastUploaded;
            const timeDiff = now - lastUploadTime;
            const throttled = timeDiff < ONE_HOUR;

            if (hasChanged) {
                if (throttled) {
                    console.log(`Strava Cookie Syncer: Cookies changed, but throttling updates (Last update: ${Math.round(timeDiff/60000)} mins ago).`);
                } else {
                    console.log('Strava Cookie Syncer: Cookies changed. Syncing to Worker...');
                    await syncCookiesToWorker(currentCookies);
                    GM_setValue('last_uploaded_cookies', currentCookiesStr);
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
