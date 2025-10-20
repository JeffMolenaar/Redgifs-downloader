// ==UserScript==
// @name         Redgifs Downloader
// @namespace    https://github.com/
// @version      1.0
// @description  Adds a download button for videos on Redgifs pages (Tampermonkey/Greasemonkey)
// @author       Generated
// @match        https://www.redgifs.com/*
// @match        https://redgifs.com/*
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      i.redd.it
// @connect      *
// ==/UserScript==

(function() {
    'use strict';
    // Toggle voor debugging: bij true wordt de gevonden URL geopend en naar klembord gekopieerd
    const DEBUG_DOWNLOAD = false;

    // Helper: wait for a selector
    function waitFor(selector, timeout = 10000) {
        return new Promise((resolve, reject) => {
            const el = document.querySelector(selector);
            if (el) return resolve(el);
            const obs = new MutationObserver((mutations) => {
                const e = document.querySelector(selector);
                if (e) {
                    obs.disconnect();
                    resolve(e);
                }
            });
            obs.observe(document.documentElement, { childList: true, subtree: true });
            if (timeout) setTimeout(() => { obs.disconnect(); reject(new Error('timeout')); }, timeout);
        });
    }

    function createButton(text) {
        const btn = document.createElement('button');
        btn.textContent = text;
        btn.style.padding = '6px 10px';
        btn.style.margin = '6px';
        btn.style.background = '#ff5a5f';
        btn.style.color = 'white';
        btn.style.border = 'none';
        btn.style.borderRadius = '6px';
        btn.style.cursor = 'pointer';
        btn.style.fontWeight = '600';
        return btn;
    }

    async function findVideoUrl() {
        // 1. Try find <video> tag with src or source
        const video = document.querySelector('video');
        if (video) {
            if (video.src) return video.src;
            const s = video.querySelector('source');
            if (s && s.src) return s.src;
        }

        // 2. Look for og:video or og:video:secure_url meta
        const metas = Array.from(document.getElementsByTagName('meta'));
        for (const m of metas) {
            if (m.getAttribute('property') === 'og:video' || m.getAttribute('property') === 'og:video:secure_url' || m.getAttribute('name') === 'twitter:player:stream') {
                const v = m.getAttribute('content');
                if (v) return v;
            }
        }

        // 3. Look for JSON data embedded containing video urls
        const scripts = Array.from(document.querySelectorAll('script'));
        for (const s of scripts) {
            const t = s.textContent || '';
            if (t.includes('window.__PRELOADED_STATE__') || t.includes('INITIAL_STATE')) {
                try {
                    // Try to locate the JS object assignment and extract balanced JSON (avoid /s flag issues)
                    const assign = t.match(/(window\.__PRELOADED_STATE__|INITIAL_STATE)\s*=\s*\{/);
                    if (assign && typeof assign.index === 'number') {
                        const start = t.indexOf('{', assign.index + assign[0].length - 1);
                        if (start !== -1) {
                            // find matching closing brace
                            let depth = 0;
                            let end = -1;
                            for (let i = start; i < t.length; i++) {
                                const ch = t[i];
                                if (ch === '{') depth++;
                                else if (ch === '}') {
                                    depth--;
                                    if (depth === 0) { end = i + 1; break; }
                                }
                            }
                            if (end !== -1) {
                                const jsonText = t.slice(start, end);
                                const obj = JSON.parse(jsonText);
                                // traverse object for mp4 url (safe regex)
                                const found = JSON.stringify(obj).match(/https?:\/\/[^"'\s]*\.mp4[^"'\s]*/);
                                if (found) return found[0].replace(/\\/g, '');
                            }
                        }
                    }
                } catch (e) {
                    // ignore parse errors
                }
            }
            // also quick regex for mp4 urls
            const m = t.match(/https?:\/\/[\w\-./:%?=]+\.mp4(\?[^"'\s]*)?/);
            if (m) return m[0];
        }

        // 4. As a last resort, try fetch their JSON API using the path
        const pathMatch = location.pathname.match(/\/([A-Za-z0-9_-]+)$/);
        if (pathMatch) {
            const id = pathMatch[1];
            // try known endpoint
            const apiUrls = [
                `https://api.redgifs.com/v2/gifs/${id}`,
                `https://api.redgifs.com/media/${id}`,
            ];
            for (const url of apiUrls) {
                try {
                    const res = await fetch(url, { credentials: 'omit' });
                    if (!res.ok) continue;
                    const data = await res.json();
                    // try common paths in response
                    if (data && data.gif && data.gif.urls) {
                        // prefer hd mp4
                        const mp4 = data.gif.urls.hd || data.gif.urls.sd || data.gif.urls.gif;
                        if (mp4) return mp4;
                    }
                    if (data && data.media && data.media.mp4) return data.media.mp4;
                } catch (e) {
                    // ignore
                }
            }
        }

        return null;
    }

    async function downloadUrl(url, filename) {
        if (!url) return;

        // If the URL is a blob: URL created in-page, do not open it in a new tab (browser blocks navigation).
        // Instead trigger a direct download via an anchor element with the download attribute.
        if (typeof url === 'string' && url.startsWith('blob:')) {
            console.log('downloadUrl: detected blob URL — triggering anchor-download', url);
            try {
                filename = filename || (location.pathname.split('/').pop() || 'redgifs') + '.mp4';
                if (!/\.mp4$/i.test(filename)) filename += '.mp4';
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                // append to DOM for compatibility
                document.body.appendChild(a);
                a.click();
                setTimeout(() => { try { a.remove(); } catch(_){} }, 2000);
                GM_notification && GM_notification({text: 'Download gestart: ' + filename});
                return;
            } catch (e) {
                console.warn('Failed to trigger blob download via anchor, falling back to open:', e);
                // fall through to regular handling
            }
        }

        // ensure absolute URL
        if (url.startsWith('//')) url = window.location.protocol + url;
        if (!/^https?:\/\//i.test(url)) {
            console.warn('downloadUrl: non-http(s) URL:', url);
            GM_notification && GM_notification({text: 'Download URL is invalid: ' + url});
            return;
        }

        // derive filename if not provided and sanitize
        try {
            filename = filename || (new URL(url)).pathname.split('/').pop().split('?')[0] || 'video.mp4';
        } catch (e) {
            filename = filename || 'video.mp4';
        }
        filename = filename.replace(/[\\/:*?"<>|\\s]+/g, '_');

        console.log('Starting download', {url, filename});

        // Try GM_download first (Tampermonkey/Greasemonkey support varies)
        if (typeof GM_download === 'function') {
            try {
                GM_download({
                    url,
                    name: filename,
                    onload: function() {
                        console.log('GM_download completed for', url);
                        GM_notification && GM_notification({text: 'Download gestart: ' + filename});
                    },
                    onerror: function(err) {
                        console.error('GM_download error', err);
                        // fallback to XHR method
                        gmXhrFallback();
                    }
                });
                return;
            } catch (e) {
                console.warn('GM_download threw', e);
            }
        }

        // Fallback using GM_xmlhttpRequest (supports cross-origin and binary)
        function gmXhrFallback() {
            if (typeof GM_xmlhttpRequest === 'function') {
                try {
                    GM_xmlhttpRequest({
                        method: 'GET',
                        url: url,
                        responseType: 'arraybuffer',
                        onload: function(resp) {
                                try {
                                const arrayBuffer = resp.response;
                                // prefer correct mime-type
                                const blob = new Blob([arrayBuffer], { type: 'video/mp4' });
                                const objUrl = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = objUrl;
                                // ensure filename ends with .mp4
                                if (!/\.mp4$/i.test(filename)) filename += '.mp4';
                                a.download = filename;
                                document.body.appendChild(a);
                                // use a.click() which is more compatible
                                a.click();
                                // Keep the object URL for longer to avoid file not found issues
                                setTimeout(() => {
                                    try { a.remove(); } catch(_){}
                                    try { URL.revokeObjectURL(objUrl); } catch(_){}
                                }, 30000);
                                console.log('GM_xmlhttpRequest download triggered for', url);
                                GM_notification && GM_notification({text: 'Download gestart: ' + filename});
                            } catch (e) {
                                console.error('gmXhrFallback onload error', e);
                                window.open(url, '_blank');
                            }
                        },
                        onerror: function(err) {
                            console.error('GM_xmlhttpRequest error', err);
                            // last resort
                            window.open(url, '_blank');
                        }
                    });
                    return;
                } catch (e) {
                    console.error('GM_xmlhttpRequest threw', e);
                }
            }

            // native fetch fallback (may be CORS blocked)
            fetch(url).then(r => {
                if (!r.ok) throw new Error('Network response not ok: ' + r.status);
                return r.arrayBuffer();
            }).then(arrayBuffer => {
                const blob = new Blob([arrayBuffer], { type: 'video/mp4' });
                const objUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = objUrl;
                if (!/\.mp4$/i.test(filename)) filename += '.mp4';
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    try { a.remove(); } catch(_){}
                    try { URL.revokeObjectURL(objUrl); } catch(_){}}
                , 30000);
                GM_notification && GM_notification({text: 'Download gestart: ' + filename});
            }).catch(e => {
                console.error('fetch fallback failed', e);
                window.open(url, '_blank');
            });
        }

        // start fallback path immediately if GM_download unsuccessful
        gmXhrFallback();
    }

    async function injectButton() {
        // find a toolbar or header area to attach
        const container = document.querySelector('header') || document.querySelector('.modal') || document.body;
        // but better: wait for the right actions bar near video
        let actionsBar = document.querySelector('.post-actions') || document.querySelector('[data-qa="gfy-actions"]') || null;
        if (!actionsBar) {
            try {
                actionsBar = await waitFor('[data-qa="gfy-actions"]', 8000);
            } catch(e) {
                // ignore
            }
        }
        const parent = actionsBar || container;

        // avoid duplicate
        if (document.getElementById('rg-download-btn')) return;

        const btn = createButton('Download MP4');
        btn.id = 'rg-download-btn';
        btn.title = 'Download video (best available MP4)';
        btn.addEventListener('click', async () => {
            btn.textContent = 'Finding...';
            const url = await findVideoUrl();
            if (!url) {
                btn.textContent = 'Not found';
                setTimeout(()=> btn.textContent = 'Download MP4', 2000);
                GM_notification && GM_notification({text: 'Could not locate video URL on this page.'});
                return;
            }
            // debug helper: open URL and copy to clipboard instead of auto-download
            if (DEBUG_DOWNLOAD) {
                console.log('DEBUG found url:', url);
                try { await navigator.clipboard.writeText(url); console.log('Copied URL to clipboard'); } catch(e) { console.warn('Clipboard write failed', e); }
                if (typeof url === 'string' && url.startsWith('blob:')) {
                    // trigger anchor download for blob URL
                    const a = document.createElement('a');
                    a.href = url;
                    const fname = (location.pathname.split('/').pop() || 'redgifs') + '.mp4';
                    a.download = fname;
                    document.body.appendChild(a);
                    a.click();
                    setTimeout(()=>{ try{ a.remove(); } catch(_){} }, 2000);
                } else {
                    window.open(url, '_blank');
                }
                btn.textContent = 'Download MP4';
                return;
            }
            btn.textContent = 'Downloading...';
            const name = (location.pathname.split('/').pop() || 'redgifs') + '.mp4';
            await downloadUrl(url, name);
            btn.textContent = 'Download MP4';
        });

        // try to insert near actionsBar
        if (actionsBar) actionsBar.appendChild(btn);
        else {
            // place top-right
            btn.style.position = 'fixed';
            btn.style.top = '12px';
            btn.style.right = '12px';
            btn.style.zIndex = 999999;
            document.body.appendChild(btn);
        }
    }

    // Observe navigation changes (Redgifs is SPA) and inject button
    const observer = new MutationObserver((mutations) => {
        injectButton().catch(()=>{});
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });

    // initial attempt
    injectButton().catch(()=>{});

})();
