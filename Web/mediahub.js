(function () {
    "use strict";

    if (window.__MEDIAHUB_LOADED__) {
        return;
    }
    window.__MEDIAHUB_LOADED__ = true;

    var LOG_PREFIX = "[MediaHub]";
    var STYLE_ID = "mediahub-styles";
    var BTN_ID = "mediahub-header-btn";
    var BADGE_ID = "mediahub-header-badge";
    var ROOT_ID = "mediahub-drawer-root";
    var POLL_MS = 1000;
    var REFRESH_MS = 5000;
    var BADGE_REFRESH_MS = 30000;

    var state = {
        userId: null,
        isAdmin: false,
        uiConfig: null,
        allowed: false,
        open: false,
        activeTab: "discover",
        overview: null,
        overviewLoading: false,
        discoverItems: [],
        discoverLoading: false,
        discoverMode: "trending",
        discoverQuery: "",
        seasonPicker: null,
        refreshTimer: null,
        badgeTimer: null,
        pollTimer: null,
        toastTimer: null,
        searchTimer: null,
        lastMountedText: "",
        configFetchInFlight: false,
        configLoadedForUser: null,
        activeDownloadCount: 0,
        lastError: null
    };

    function logInfo(msg) {
        if (window.console && typeof window.console.log === "function") {
            window.console.log(LOG_PREFIX + " " + msg);
        }
    }

    function logWarn(msg) {
        if (window.console && typeof window.console.warn === "function") {
            window.console.warn(LOG_PREFIX + " " + msg);
        }
    }

    function logError(msg, err) {
        if (window.console && typeof window.console.error === "function") {
            if (typeof err !== "undefined") {
                window.console.error(LOG_PREFIX + " " + msg, err);
            } else {
                window.console.error(LOG_PREFIX + " " + msg);
            }
        }
    }

    function esc(value) {
        if (value === null || typeof value === "undefined") {
            return "";
        }
        return String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function pick(obj, keys, fallback) {
        if (!obj || typeof obj !== "object") {
            return fallback;
        }
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== null && typeof obj[k] !== "undefined") {
                return obj[k];
            }
        }
        return fallback;
    }

    function asArray(value) {
        return Array.isArray(value) ? value : [];
    }

    function getApiClient() {
        return window.ApiClient || null;
    }

    function getToken(client) {
        if (!client) {
            return "";
        }
        if (typeof client.accessToken === "function") {
            return client.accessToken() || "";
        }
        if (client._serverInfo && client._serverInfo.AccessToken) {
            return client._serverInfo.AccessToken;
        }
        return "";
    }

    function buildUrl(client, path) {
        var clean = String(path || "").replace(/^\/+/, "");
        if (client && typeof client.getUrl === "function") {
            return client.getUrl(clean);
        }
        return "/" + clean;
    }

    function apiFetch(path, options) {
        var client = getApiClient();
        if (!client) {
            return Promise.reject(new Error("ApiClient unavailable"));
        }
        var opts = options || {};
        var method = opts.method || "GET";
        var token = getToken(client);
        var headers = {
            "Accept": "application/json"
        };
        if (token) {
            headers["Authorization"] = 'MediaBrowser Token="' + token + '"';
        }
        var fetchOpts = {
            method: method,
            headers: headers
        };
        if (typeof opts.body !== "undefined") {
            headers["Content-Type"] = "application/json";
            fetchOpts.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
        }
        var url = buildUrl(client, path);
        return window.fetch(url, fetchOpts).then(function (res) {
            return res.text().then(function (text) {
                var data = null;
                if (text) {
                    try {
                        data = JSON.parse(text);
                    } catch (e) {
                        data = { raw: text };
                    }
                }
                if (!res.ok) {
                    var msg = (data && (data.error || data.message || data.title || data.Detail)) || ("HTTP " + res.status);
                    var err = new Error(String(msg));
                    err.status = res.status;
                    err.payload = data;
                    throw err;
                }
                return data;
            });
        });
    }

    function formatBytes(bytes) {
        var n = Number(bytes);
        if (!isFinite(n) || n <= 0) {
            return "0 B";
        }
        var units = ["B", "KB", "MB", "GB", "TB", "PB"];
        var idx = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
        var val = n / Math.pow(1024, idx);
        return (val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)) + " " + units[idx];
    }

    function formatSpeed(bps) {
        var n = Number(bps);
        if (!isFinite(n) || n <= 0) {
            return "0 B/s";
        }
        return formatBytes(n) + "/s";
    }

    function formatEta(seconds) {
        var s = Number(seconds);
        if (!isFinite(s) || s < 0 || s >= 8640000) {
            return "∞";
        }
        if (s < 60) {
            return Math.floor(s) + "s";
        }
        var m = Math.floor(s / 60);
        if (m < 60) {
            return m + "m " + Math.floor(s % 60) + "s";
        }
        var h = Math.floor(m / 60);
        m = m % 60;
        if (h < 48) {
            return h + "h " + m + "m";
        }
        var d = Math.floor(h / 24);
        h = h % 24;
        return d + "d " + h + "h";
    }

    function formatRelativeTime(iso) {
        if (!iso) {
            return "";
        }
        var ms = Date.parse(iso);
        if (!isFinite(ms)) {
            return "";
        }
        var diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
        if (diff < 60) {
            return diff + "s ago";
        }
        if (diff < 3600) {
            return Math.floor(diff / 60) + "m ago";
        }
        if (diff < 86400) {
            return Math.floor(diff / 3600) + "h ago";
        }
        return Math.floor(diff / 86400) + "d ago";
    }

    function isServiceConfigured(name) {
        var cfg = state.uiConfig;
        if (!cfg || !cfg.services) {
            return false;
        }
        var val = cfg.services[name];
        return val === true;
    }

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) {
            return;
        }
        var style = document.createElement("style");
        style.id = STYLE_ID;
        style.type = "text/css";
        style.textContent = [
            "#" + BTN_ID + " {",
            "  display: inline-flex; align-items: center; gap: 6px;",
            "  height: 32px; padding: 0 12px; margin: 0 6px;",
            "  border: 1px solid rgba(0, 164, 220, 0.55);",
            "  border-radius: 999px;",
            "  background: rgba(0, 164, 220, 0.16);",
            "  color: #eaf7ff; font-size: 13px; font-weight: 600;",
            "  line-height: 1; cursor: pointer; white-space: nowrap;",
            "  vertical-align: middle; flex-shrink: 0;",
            "  transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;",
            "}",
            "#" + BTN_ID + ":hover {",
            "  background: rgba(0, 164, 220, 0.30);",
            "  border-color: rgba(0, 164, 220, 0.90);",
            "  transform: translateY(-1px);",
            "}",
            "#" + BTN_ID + ":focus { outline: none; box-shadow: 0 0 0 2px rgba(0, 164, 220, 0.45); }",
            "#" + BADGE_ID + " {",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  min-width: 18px; height: 18px; padding: 0 5px;",
            "  border-radius: 999px; background: #00a4dc; color: #06131c;",
            "  font-size: 11px; font-weight: 700; line-height: 1;",
            "}",
            "#" + BADGE_ID + ".mh-hidden { display: none; }",
            "#" + ROOT_ID + " {",
            "  position: fixed; top: 0; right: 0; bottom: 0; left: 0;",
            "  z-index: 110000; pointer-events: none;",
            "  font-family: 'Noto Sans', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;",
            "  color: #f0f3f7;",
            "}",
            "#" + ROOT_ID + ".mh-open { pointer-events: auto; }",
            ".mh-backdrop {",
            "  position: absolute; top: 0; right: 0; bottom: 0; left: 0;",
            "  background: rgba(5, 8, 13, 0.62);",
            "  opacity: 0; transition: opacity 0.2s ease;",
            "}",
            "#" + ROOT_ID + ".mh-open .mh-backdrop { opacity: 1; }",
            ".mh-panel {",
            "  position: absolute; top: 0; right: 0; bottom: 0;",
            "  width: 100%; max-width: 580px;",
            "  background: rgba(16, 20, 28, 0.97);",
            "  border-left: 1px solid rgba(255, 255, 255, 0.10);",
            "  box-shadow: -12px 0 40px rgba(0, 0, 0, 0.55);",
            "  display: flex; flex-direction: column;",
            "  transform: translateX(100%); transition: transform 0.22s ease;",
            "}",
            "#" + ROOT_ID + ".mh-open .mh-panel { transform: translateX(0); }",
            ".mh-header {",
            "  display: flex; align-items: center; justify-content: space-between;",
            "  padding: 16px 20px 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.08);",
            "  flex-shrink: 0;",
            "}",
            ".mh-title-wrap { display: flex; align-items: center; gap: 10px; }",
            ".mh-title { font-size: 18px; font-weight: 700; margin: 0; letter-spacing: 0.2px; }",
            ".mh-shortcut { font-size: 11px; color: rgba(255, 255, 255, 0.48); background: rgba(255, 255, 255, 0.07); padding: 2px 6px; border-radius: 4px; }",
            ".mh-header-actions { display: flex; align-items: center; gap: 6px; }",
            ".mh-icon-btn {",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  width: 32px; height: 32px; border-radius: 8px;",
            "  border: 1px solid rgba(255, 255, 255, 0.10);",
            "  background: rgba(255, 255, 255, 0.05); color: #dce3ec;",
            "  cursor: pointer; font-size: 16px; line-height: 1;",
            "}",
            ".mh-icon-btn:hover { background: rgba(255, 255, 255, 0.14); color: #fff; }",
            ".mh-tabs {",
            "  display: flex; gap: 6px; padding: 10px 20px;",
            "  border-bottom: 1px solid rgba(255, 255, 255, 0.08);",
            "  flex-shrink: 0;",
            "}",
            ".mh-tab {",
            "  flex: 1; padding: 8px 10px; border-radius: 8px;",
            "  border: 1px solid transparent; background: transparent;",
            "  color: rgba(255, 255, 255, 0.65); font-size: 12.5px; font-weight: 600;",
            "  cursor: pointer; transition: background 0.15s ease, color 0.15s ease;",
            "  white-space: nowrap;",
            "}",
            ".mh-tab:hover { background: rgba(255, 255, 255, 0.06); color: #fff; }",
            ".mh-tab.mh-active {",
            "  background: rgba(0, 164, 220, 0.18);",
            "  border-color: rgba(0, 164, 220, 0.45);",
            "  color: #e9f7ff;",
            "}",
            ".mh-body { flex: 1; overflow-y: auto; padding: 16px 20px 24px; }",
            ".mh-section { margin-bottom: 22px; }",
            ".mh-section-head {",
            "  display: flex; align-items: center; justify-content: space-between;",
            "  gap: 8px; margin-bottom: 10px;",
            "}",
            ".mh-section-title {",
            "  font-size: 13px; font-weight: 700; text-transform: uppercase;",
            "  letter-spacing: 0.7px; color: rgba(255, 255, 255, 0.72); margin: 0;",
            "}",
            ".mh-muted { color: rgba(255, 255, 255, 0.56); font-size: 12.5px; }",
            ".mh-empty {",
            "  padding: 20px; border-radius: 10px;",
            "  border: 1px dashed rgba(255, 255, 255, 0.16);",
            "  background: rgba(255, 255, 255, 0.03);",
            "  text-align: center; color: rgba(255, 255, 255, 0.66); font-size: 13px;",
            "}",
            ".mh-search-row { display: flex; gap: 8px; margin-bottom: 14px; }",
            ".mh-input {",
            "  flex: 1; height: 38px; padding: 0 12px; border-radius: 8px;",
            "  border: 1px solid rgba(255, 255, 255, 0.16);",
            "  background: rgba(255, 255, 255, 0.06); color: #fff;",
            "  font-size: 13.5px; outline: none;",
            "}",
            ".mh-input:focus { border-color: #00a4dc; background: rgba(255, 255, 255, 0.09); }",
            ".mh-btn {",
            "  display: inline-flex; align-items: center; justify-content: center; gap: 5px;",
            "  padding: 6px 11px; border-radius: 7px;",
            "  border: 1px solid rgba(255, 255, 255, 0.14);",
            "  background: rgba(255, 255, 255, 0.07); color: #f0f3f7;",
            "  font-size: 12px; font-weight: 600; cursor: pointer;",
            "  white-space: nowrap; transition: background 0.14s ease;",
            "}",
            ".mh-btn:hover { background: rgba(255, 255, 255, 0.15); }",
            ".mh-btn:disabled { opacity: 0.5; cursor: default; }",
            ".mh-btn-primary {",
            "  background: #00a4dc; border-color: #00a4dc; color: #051621;",
            "}",
            ".mh-btn-primary:hover { background: #1cb6ec; }",
            ".mh-btn-warn {",
            "  background: rgba(245, 166, 35, 0.18); border-color: rgba(245, 166, 35, 0.45); color: #ffd48a;",
            "}",
            ".mh-btn-warn:hover { background: rgba(245, 166, 35, 0.30); }",
            ".mh-btn-sm { padding: 4px 8px; font-size: 11px; border-radius: 6px; }",
            ".mh-grid {",
            "  display: grid; grid-template-columns: 1fr; gap: 10px;",
            "}",
            ".mh-media-card {",
            "  display: flex; gap: 12px; padding: 10px; border-radius: 10px;",
            "  background: rgba(255, 255, 255, 0.04);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "}",
            ".mh-poster {",
            "  width: 58px; height: 87px; border-radius: 6px; flex-shrink: 0;",
            "  object-fit: cover; background: linear-gradient(135deg, #1b2838, #101620);",
            "  display: flex; align-items: center; justify-content: center;",
            "  color: rgba(255, 255, 255, 0.35); font-size: 11px; font-weight: 700;",
            "}",
            ".mh-media-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }",
            ".mh-media-title { font-size: 14px; font-weight: 700; color: #fff; margin: 0 0 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
            ".mh-media-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 5px; font-size: 11.5px; color: rgba(255, 255, 255, 0.62); }",
            ".mh-media-overview { font-size: 12px; color: rgba(255, 255, 255, 0.62); line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-bottom: 7px; }",
            ".mh-actions { display: flex; flex-wrap: wrap; gap: 6px; }",
            ".mh-pill {",
            "  display: inline-flex; align-items: center; padding: 2px 7px;",
            "  border-radius: 999px; font-size: 10.5px; font-weight: 700;",
            "  text-transform: uppercase; letter-spacing: 0.3px;",
            "  background: rgba(255, 255, 255, 0.10); color: #dce3ec;",
            "}",
            ".mh-pill-green { background: rgba(82, 181, 75, 0.22); color: #8ee587; }",
            ".mh-pill-blue { background: rgba(0, 164, 220, 0.22); color: #7ad7f9; }",
            ".mh-pill-amber { background: rgba(245, 166, 35, 0.22); color: #ffd48a; }",
            ".mh-pill-red { background: rgba(229, 57, 53, 0.22); color: #ff9c99; }",
            ".mh-season-box {",
            "  margin-top: 8px; padding: 10px; border-radius: 8px;",
            "  background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(255, 255, 255, 0.10);",
            "}",
            ".mh-season-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }",
            ".mh-season-chip {",
            "  display: inline-flex; align-items: center; gap: 5px;",
            "  padding: 4px 8px; border-radius: 6px; font-size: 12px;",
            "  background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.12);",
            "  cursor: pointer;",
            "}",
            ".mh-season-chip input { margin: 0; }",
            ".mh-card {",
            "  padding: 11px 12px; border-radius: 10px;",
            "  background: rgba(255, 255, 255, 0.04);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  margin-bottom: 9px;",
            "}",
            ".mh-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 6px; }",
            ".mh-card-name { font-size: 13px; font-weight: 600; color: #fff; word-break: break-word; line-height: 1.3; }",
            ".mh-progress { height: 6px; border-radius: 999px; background: rgba(255, 255, 255, 0.10); overflow: hidden; margin: 7px 0; }",
            ".mh-progress-fill { height: 100%; border-radius: 999px; background: #00a4dc; transition: width 0.25s ease; }",
            ".mh-progress-green { background: #52b54b; }",
            ".mh-progress-amber { background: #f5a623; }",
            ".mh-progress-red { background: #e53935; }",
            ".mh-stats-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: rgba(255, 255, 255, 0.65); margin-bottom: 8px; }",
            ".mh-kv-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }",
            ".mh-kv { padding: 9px 10px; border-radius: 8px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.07); }",
            ".mh-kv-label { font-size: 11px; color: rgba(255, 255, 255, 0.55); margin-bottom: 2px; text-transform: uppercase; letter-spacing: 0.4px; }",
            ".mh-kv-value { font-size: 13.5px; font-weight: 700; color: #fff; word-break: break-word; }",
            ".mh-toast {",
            "  position: absolute; left: 20px; right: 20px; bottom: 16px;",
            "  padding: 10px 14px; border-radius: 9px;",
            "  background: #142636; border: 1px solid rgba(0, 164, 220, 0.55);",
            "  color: #eaf7ff; font-size: 12.5px; font-weight: 600;",
            "  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);",
            "  opacity: 0; pointer-events: none; transform: translateY(8px);",
            "  transition: opacity 0.18s ease, transform 0.18s ease;",
            "}",
            ".mh-toast.mh-show { opacity: 1; transform: translateY(0); }",
            ".mh-toast.mh-err { background: #361616; border-color: rgba(229, 57, 53, 0.65); color: #ffd4d2; }"
        ].join("\n");
        document.head.appendChild(style);
    }

    function showToast(message, isError) {
        var el = document.getElementById("mediahub-toast");
        if (!el) {
            return;
        }
        el.textContent = String(message || "");
        el.className = "mh-toast mh-show" + (isError ? " mh-err" : "");
        if (state.toastTimer) {
            clearTimeout(state.toastTimer);
        }
        state.toastTimer = setTimeout(function () {
            el.className = "mh-toast";
        }, 3200);
    }

    function findVisibleHeaderRight() {
        var selectors = [
            ".headerRight",
            "header .MuiToolbar-root",
            ".MuiAppBar-root .MuiToolbar-root"
        ];
        var s, list, i, el, rect;
        for (s = 0; s < selectors.length; s++) {
            list = document.querySelectorAll(selectors[s]);
            for (i = 0; i < list.length; i++) {
                el = list[i];
                if (el && typeof el.getBoundingClientRect === "function") {
                    rect = el.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                        // For MUI Toolbar, prefer the right-hand button group if present
                        if (selectors[s].indexOf("MuiToolbar") !== -1) {
                            var searchBtn = el.querySelector(
                                "button[aria-label*='Search'], button[title*='Search'], .headerSearchButton, .headerUserButton, .headerSyncButton, button[aria-label*='SyncPlay']"
                            );
                            if (searchBtn && searchBtn.parentElement && searchBtn.parentElement !== el) {
                                return searchBtn.parentElement;
                            }
                            // Otherwise use the last direct flex child of the toolbar (right action group)
                            if (el.lastElementChild && el.lastElementChild.tagName === "DIV") {
                                return el.lastElementChild;
                            }
                        }
                        return el;
                    }
                }
            }
        }
        // Fallback: find any visible Search/User/SyncPlay button in the top 100px
        var btnList = document.querySelectorAll(
            "button[aria-label*='Search'], button[title*='Search'], button[aria-label*='SyncPlay'], .headerSearchButton, .headerUserButton"
        );
        for (i = 0; i < btnList.length; i++) {
            el = btnList[i];
            if (el && el.parentElement && typeof el.getBoundingClientRect === "function") {
                rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 100) {
                    return el.parentElement;
                }
            }
        }
        return null;
    }

    function updateBadge() {
        var badge = document.getElementById(BADGE_ID);
        if (!badge) {
            return;
        }
        var count = state.activeDownloadCount || 0;
        if (count > 0) {
            badge.textContent = String(count);
            badge.className = "";
        } else {
            badge.textContent = "0";
            badge.className = "mh-hidden";
        }
    }

    function createHeaderButton() {
        var btn = document.createElement("button");
        btn.id = BTN_ID;
        btn.type = "button";
        btn.title = "Media Hub (Ctrl+Shift+R)";
        btn.setAttribute("aria-label", "Open Media Hub");

        var label = document.createElement("span");
        label.textContent = "+ Request";

        var badge = document.createElement("span");
        badge.id = BADGE_ID;
        badge.className = "mh-hidden";
        badge.textContent = "0";

        btn.appendChild(label);
        btn.appendChild(badge);
        btn.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggleDrawer();
        });
        return btn;
    }

    function mountHeaderButton() {
        if (!state.allowed) {
            unmountHeaderButton();
            return;
        }
        injectStyles();
        var headerRight = findVisibleHeaderRight();
        if (!headerRight) {
            return;
        }
        var existing = document.getElementById(BTN_ID);
        if (existing) {
            if (existing.parentNode === headerRight) {
                updateBadge();
                return;
            }
            if (existing.parentNode) {
                existing.parentNode.removeChild(existing);
            }
        }
        var btn = existing || createHeaderButton();
        headerRight.insertBefore(btn, headerRight.firstChild);
        updateBadge();
        var marker = headerRight.className || "headerRight";
        if (state.lastMountedText !== marker) {
            state.lastMountedText = marker;
            logInfo("mounted header button");
        }
    }

    function unmountHeaderButton() {
        var existing = document.getElementById(BTN_ID);
        if (existing && existing.parentNode) {
            existing.parentNode.removeChild(existing);
            state.lastMountedText = "";
        }
    }

    function ensureDrawerRoot() {
        var root = document.getElementById(ROOT_ID);
        if (root) {
            return root;
        }
        injectStyles();
        root = document.createElement("div");
        root.id = ROOT_ID;
        root.innerHTML = [
            '<div class="mh-backdrop" data-mh-action="close"></div>',
            '<aside class="mh-panel" role="dialog" aria-label="Media Hub">',
            '  <div class="mh-header">',
            '    <div class="mh-title-wrap">',
            '      <h2 class="mh-title">Media Hub</h2>',
            '      <span class="mh-shortcut">Ctrl+Shift+R</span>',
            '    </div>',
            '    <div class="mh-header-actions">',
            '      <button type="button" class="mh-icon-btn" data-mh-action="refresh" title="Refresh">&#x21bb;</button>',
            '      <button type="button" class="mh-icon-btn" data-mh-action="close" title="Close (Esc)">&times;</button>',
            '    </div>',
            '  </div>',
            '  <div class="mh-tabs">',
            '    <button type="button" class="mh-tab mh-active" data-mh-tab="discover">Discover &amp; Request</button>',
            '    <button type="button" class="mh-tab" data-mh-tab="downloads">Downloads &amp; Requests</button>',
            '    <button type="button" class="mh-tab" data-mh-tab="storage">Drive &amp; Storage</button>',
            '  </div>',
            '  <div class="mh-body" id="mediahub-body"></div>',
            '  <div class="mh-toast" id="mediahub-toast"></div>',
            '</aside>'
        ].join("\n");

        root.addEventListener("click", handleDrawerClick);
        root.addEventListener("input", handleDrawerInput);
        root.addEventListener("keydown", handleDrawerKeydown);
        document.body.appendChild(root);
        return root;
    }

    function openDrawer() {
        if (!state.allowed) {
            return;
        }
        var root = ensureDrawerRoot();
        state.open = true;
        root.className = "mh-open";
        renderActiveTab();
        refreshCurrentTab(true);
        startAutoRefresh();
    }

    function closeDrawer() {
        state.open = false;
        stopAutoRefresh();
        var root = document.getElementById(ROOT_ID);
        if (root) {
            root.className = "";
        }
    }

    function toggleDrawer() {
        if (state.open) {
            closeDrawer();
        } else {
            openDrawer();
        }
    }

    function startAutoRefresh() {
        stopAutoRefresh();
        state.refreshTimer = setInterval(function () {
            if (state.open && state.allowed && (state.activeTab === "downloads" || state.activeTab === "storage")) {
                loadOverview(true);
            }
        }, REFRESH_MS);
    }

    function stopAutoRefresh() {
        if (state.refreshTimer) {
            clearInterval(state.refreshTimer);
            state.refreshTimer = null;
        }
    }

    function startBadgePolling() {
        if (state.badgeTimer) {
            return;
        }
        state.badgeTimer = setInterval(function () {
            if (state.allowed && !state.open && isServiceConfigured("qbittorrent")) {
                loadOverview(true);
            }
        }, BADGE_REFRESH_MS);
    }

    function stopBadgePolling() {
        if (state.badgeTimer) {
            clearInterval(state.badgeTimer);
            state.badgeTimer = null;
        }
    }

    function extractTorrents(data) {
        if (!data) {
            return [];
        }
        if (Array.isArray(data.torrents)) {
            return data.torrents;
        }
        if (data.qbt && Array.isArray(data.qbt.torrents)) {
            return data.qbt.torrents;
        }
        if (Array.isArray(data.qbt)) {
            return data.qbt;
        }
        if (Array.isArray(data.downloads)) {
            return data.downloads;
        }
        return [];
    }

    function extractRequests(data) {
        if (!data) {
            return [];
        }
        if (Array.isArray(data.requests)) {
            return data.requests;
        }
        if (Array.isArray(data.seerrRequests)) {
            return data.seerrRequests;
        }
        if (data.seerr && Array.isArray(data.seerr.requests)) {
            return data.seerr.requests;
        }
        if (data.seerr && Array.isArray(data.seerr.results)) {
            return data.seerr.results;
        }
        return [];
    }

    function extractDisks(data) {
        if (!data) {
            return [];
        }
        if (Array.isArray(data.disks)) {
            return data.disks;
        }
        if (Array.isArray(data.localDisks)) {
            return data.localDisks;
        }
        if (Array.isArray(data.drives)) {
            return data.drives;
        }
        if (data.disk && typeof data.disk === "object") {
            return [data.disk];
        }
        return [];
    }

    function isActiveTorrent(t) {
        var st = String(pick(t, ["state", "State"], "")).toLowerCase();
        var prog = Number(pick(t, ["progress", "Progress"], 0));
        if (st.indexOf("download") !== -1 || st.indexOf("stalleddl") !== -1 || st.indexOf("metadl") !== -1 || st.indexOf("queueddl") !== -1 || st.indexOf("checking") !== -1 || st.indexOf("allocat") !== -1) {
            return true;
        }
        return prog > 0 && prog < 1 && st.indexOf("paused") === -1 && st.indexOf("stopped") === -1;
    }

    function loadOverview(silent) {
        if (state.overviewLoading) {
            return;
        }
        state.overviewLoading = true;
        if (!silent && state.open && (state.activeTab === "downloads" || state.activeTab === "storage")) {
            renderActiveTab();
        }
        apiFetch("MediaHub/overview").then(function (data) {
            state.overviewLoading = false;
            state.overview = data || {};
            state.lastError = null;
            var torrents = extractTorrents(state.overview);
            var activeCount = 0;
            for (var i = 0; i < torrents.length; i++) {
                if (isActiveTorrent(torrents[i])) {
                    activeCount++;
                }
            }
            state.activeDownloadCount = activeCount;
            updateBadge();
            if (state.open && (state.activeTab === "downloads" || state.activeTab === "storage")) {
                renderActiveTab();
            }
        }, function (err) {
            state.overviewLoading = false;
            state.lastError = err ? err.message : "Failed to load overview";
            logError("overview failed: " + state.lastError);
            if (!silent && state.open) {
                showToast("Overview error: " + state.lastError, true);
                renderActiveTab();
            }
        });
    }

    function loadTrending() {
        if (!isServiceConfigured("seerr")) {
            state.discoverItems = [];
            renderActiveTab();
            return;
        }
        state.discoverMode = "trending";
        state.discoverLoading = true;
        renderActiveTab();
        apiFetch("MediaHub/trending").then(function (data) {
            state.discoverLoading = false;
            state.discoverItems = asArray(data && data.results ? data.results : data);
            renderActiveTab();
        }, function (err) {
            state.discoverLoading = false;
            state.discoverItems = [];
            logError("trending failed", err);
            showToast("Failed to load trending: " + (err ? err.message : "error"), true);
            renderActiveTab();
        });
    }

    function runSearch(query) {
        var q = String(query || "").trim();
        state.discoverQuery = q;
        if (!q) {
            loadTrending();
            return;
        }
        if (!isServiceConfigured("seerr")) {
            return;
        }
        state.discoverMode = "search";
        state.discoverLoading = true;
        renderActiveTab();
        apiFetch("MediaHub/search?q=" + encodeURIComponent(q)).then(function (data) {
            state.discoverLoading = false;
            state.discoverItems = asArray(data && data.results ? data.results : data);
            renderActiveTab();
        }, function (err) {
            state.discoverLoading = false;
            state.discoverItems = [];
            logError("search failed", err);
            showToast("Search error: " + (err ? err.message : "error"), true);
            renderActiveTab();
        });
    }

    function refreshCurrentTab(silent) {
        if (state.activeTab === "discover") {
            if (state.discoverQuery) {
                runSearch(state.discoverQuery);
            } else {
                loadTrending();
            }
        } else {
            loadOverview(silent);
        }
    }

    function setTab(tabName) {
        state.activeTab = tabName;
        var root = document.getElementById(ROOT_ID);
        if (root) {
            var tabs = root.querySelectorAll(".mh-tab");
            for (var i = 0; i < tabs.length; i++) {
                var t = tabs[i];
                var isActive = t.getAttribute("data-mh-tab") === tabName;
                t.className = "mh-tab" + (isActive ? " mh-active" : "");
            }
        }
        renderActiveTab();
        if (tabName === "discover" && state.discoverItems.length === 0 && !state.discoverLoading) {
            loadTrending();
        } else if ((tabName === "downloads" || tabName === "storage") && !state.overview && !state.overviewLoading) {
            loadOverview(false);
        }
    }

    function getStatusBadge(status) {
        var s = Number(status);
        if (s === 5) {
            return '<span class="mh-pill mh-pill-green">Available</span>';
        }
        if (s === 4) {
            return '<span class="mh-pill mh-pill-blue">Partial</span>';
        }
        if (s === 3) {
            return '<span class="mh-pill mh-pill-amber">Processing</span>';
        }
        if (s === 2) {
            return '<span class="mh-pill mh-pill-amber">Pending</span>';
        }
        return "";
    }

    function getRequestStatusBadge(status) {
        var s = Number(status);
        if (s === 1) {
            return '<span class="mh-pill mh-pill-amber">Pending</span>';
        }
        if (s === 2) {
            return '<span class="mh-pill mh-pill-blue">Approved</span>';
        }
        if (s === 3) {
            return '<span class="mh-pill mh-pill-red">Declined</span>';
        }
        if (s === 4) {
            return '<span class="mh-pill mh-pill-amber">Failed</span>';
        }
        if (s === 5) {
            return '<span class="mh-pill mh-pill-green">Completed</span>';
        }
        var label = String(status || "");
        if (label) {
            return '<span class="mh-pill">' + esc(label) + '</span>';
        }
        return "";
    }

    function notConfiguredHtml() {
        return '<div class="mh-empty">Not configured &mdash; set up in <strong>Dashboard &rarr; Plugins &rarr; Media Hub</strong></div>';
    }

    function renderDiscoverTab() {
        if (!isServiceConfigured("seerr")) {
            return '<div class="mh-section">' + notConfiguredHtml() + '</div>';
        }
        var html = [];
        html.push('<div class="mh-section">');
        html.push('<div class="mh-search-row">');
        html.push('<input type="text" id="mediahub-search-input" class="mh-input" placeholder="Search movies &amp; TV shows..." value="' + esc(state.discoverQuery) + '">');
        html.push('<button type="button" class="mh-btn mh-btn-primary" data-mh-action="search">Search</button>');
        if (state.discoverQuery) {
            html.push('<button type="button" class="mh-btn" data-mh-action="clear-search">Clear</button>');
        }
        html.push('</div>');
        html.push('<div class="mh-section-head">');
        html.push('<h3 class="mh-section-title">' + (state.discoverMode === "search" ? "Search Results" : "Trending Now") + '</h3>');
        html.push('<span class="mh-muted">' + state.discoverItems.length + ' items</span>');
        html.push('</div>');

        if (state.discoverLoading) {
            html.push('<div class="mh-empty">Loading...</div>');
        } else if (state.discoverItems.length === 0) {
            html.push('<div class="mh-empty">No results found.</div>');
        } else {
            html.push('<div class="mh-grid">');
            for (var i = 0; i < state.discoverItems.length; i++) {
                var item = state.discoverItems[i];
                if (!item) {
                    continue;
                }
                var mediaType = String(pick(item, ["mediaType", "media_type"], "movie")).toLowerCase();
                if (mediaType !== "movie" && mediaType !== "tv") {
                    continue;
                }
                var id = pick(item, ["id", "tmdbId"], 0);
                var title = pick(item, ["title", "name", "originalTitle", "originalName"], "Untitled");
                var date = String(pick(item, ["releaseDate", "firstAirDate", "release_date", "first_air_date"], ""));
                var year = date.length >= 4 ? date.substring(0, 4) : "";
                var overview = pick(item, ["overview"], "");
                var posterPath = pick(item, ["posterPath", "poster_path"], "");
                var posterUrl = posterPath ? ("https://image.tmdb.org/t/p/w300" + posterPath) : "";
                var mediaInfo = item.mediaInfo || item.media_info || null;
                var status = mediaInfo ? Number(pick(mediaInfo, ["status"], 0)) : 0;
                var jellyfinId = mediaInfo ? pick(mediaInfo, ["jellyfinMediaId", "jellyfinId"], "") : "";
                var jellyfinUrl = mediaInfo ? pick(mediaInfo, ["mediaUrl"], "") : "";
                var externalId = mediaInfo ? pick(mediaInfo, ["externalServiceId"], "") : "";
                var tvdbId = mediaInfo ? pick(mediaInfo, ["tvdbId"], "") : "";

                html.push('<div class="mh-media-card">');
                if (posterUrl) {
                    html.push('<img class="mh-poster" src="' + esc(posterUrl) + '" alt="' + esc(title) + '" loading="lazy">');
                } else {
                    html.push('<div class="mh-poster">' + (mediaType === "tv" ? "TV" : "MOV") + '</div>');
                }
                html.push('<div class="mh-media-info">');
                html.push('<div>');
                html.push('<div class="mh-media-title">' + esc(title) + '</div>');
                html.push('<div class="mh-media-meta">');
                html.push('<span class="mh-pill">' + esc(mediaType.toUpperCase()) + '</span>');
                if (year) {
                    html.push('<span>' + esc(year) + '</span>');
                }
                html.push(getStatusBadge(status));
                html.push('</div>');
                if (overview) {
                    html.push('<div class="mh-media-overview">' + esc(overview) + '</div>');
                }
                html.push('</div>');
                html.push('<div class="mh-actions">');
                if (status === 5) {
                    if (jellyfinId) {
                        html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="open-jf" data-jf-id="' + esc(jellyfinId) + '">Open in Jellyfin</button>');
                    } else if (jellyfinUrl) {
                        html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="open-url" data-url="' + esc(jellyfinUrl) + '">Open in Jellyfin</button>');
                    }
                } else if (mediaType === "movie") {
                    if (status === 0 || status === 1) {
                        html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="request-movie" data-id="' + esc(id) + '" data-title="' + esc(title) + '">+ Request</button>');
                    }
                } else {
                    html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="open-seasons" data-id="' + esc(id) + '" data-title="' + esc(title) + '">' + (status === 4 ? "More Seasons" : "Select Seasons") + '</button>');
                }
                if ((status === 2 || status === 3 || status === 4) && (isServiceConfigured("radarr") || isServiceConfigured("sonarr"))) {
                    html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-warn" data-mh-action="force-search" data-type="' + esc(mediaType) + '" data-tmdb="' + esc(id) + '" data-tvdb="' + esc(tvdbId) + '" data-ext="' + esc(externalId) + '">Force Search</button>');
                }
                html.push('</div>');

                if (state.seasonPicker && String(state.seasonPicker.tmdbId) === String(id) && mediaType === "tv") {
                    html.push(renderSeasonPicker(state.seasonPicker));
                }

                html.push('</div></div>');
            }
            html.push('</div>');
        }
        html.push('</div>');
        return html.join("");
    }

    function renderSeasonPicker(picker) {
        var html = [];
        html.push('<div class="mh-season-box">');
        if (picker.loading) {
            html.push('<div class="mh-muted">Loading seasons...</div>');
        } else if (picker.error) {
            html.push('<div class="mh-muted">Error: ' + esc(picker.error) + '</div>');
        } else {
            var seasons = asArray(picker.seasons);
            if (seasons.length === 0) {
                html.push('<div class="mh-muted">No seasons found.</div>');
            } else {
                html.push('<div class="mh-actions" style="justify-content: space-between; align-items: center;">');
                html.push('<span class="mh-muted">Select seasons to request:</span>');
                html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="select-all-seasons">Select All</button>');
                html.push('</div>');
                html.push('<div class="mh-season-list">');
                for (var i = 0; i < seasons.length; i++) {
                    var s = seasons[i];
                    var num = Number(pick(s, ["seasonNumber", "season_number"], 0));
                    if (num <= 0) {
                        continue;
                    }
                    var checked = picker.selected && picker.selected.indexOf(num) !== -1;
                    html.push('<label class="mh-season-chip">');
                    html.push('<input type="checkbox" data-mh-season="' + esc(num) + '"' + (checked ? ' checked' : '') + '>');
                    html.push('<span>S' + (num < 10 ? "0" + num : num) + '</span>');
                    html.push('</label>');
                }
                html.push('</div>');
                html.push('<div class="mh-actions">');
                html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="submit-seasons">Request Selected</button>');
                html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="close-seasons">Cancel</button>');
                html.push('</div>');
            }
        }
        html.push('</div>');
        return html.join("");
    }

    function renderTorrentStatePill(stRaw) {
        var s = String(stRaw || "").toLowerCase();
        var cls = "mh-pill";
        if (s.indexOf("download") !== -1 || s === "metadl") {
            cls = "mh-pill mh-pill-blue";
        } else if (s.indexOf("upload") !== -1 || s.indexOf("seed") !== -1 || s === "stalledup") {
            cls = "mh-pill mh-pill-green";
        } else if (s.indexOf("paused") !== -1 || s.indexOf("stopped") !== -1) {
            cls = "mh-pill mh-pill-amber";
        } else if (s.indexOf("error") !== -1 || s.indexOf("missing") !== -1) {
            cls = "mh-pill mh-pill-red";
        }
        return '<span class="' + cls + '">' + esc(stRaw || "unknown") + '</span>';
    }

    function renderDownloadsTab() {
        var html = [];

        // qBittorrent section
        html.push('<div class="mh-section">');
        html.push('<div class="mh-section-head">');
        html.push('<h3 class="mh-section-title">qBittorrent Queue</h3>');
        if (isServiceConfigured("qbittorrent")) {
            html.push('<div class="mh-actions">');
            html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-qbt-action="stop" data-hash="all">Pause All</button>');
            html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="qbt" data-qbt-action="start" data-hash="all">Resume All</button>');
            html.push('</div>');
        }
        html.push('</div>');

        if (!isServiceConfigured("qbittorrent")) {
            html.push(notConfiguredHtml());
        } else if (!state.overview && state.overviewLoading) {
            html.push('<div class="mh-empty">Loading queue...</div>');
        } else {
            var torrents = extractTorrents(state.overview);
            if (torrents.length === 0) {
                html.push('<div class="mh-empty">No torrents in queue.</div>');
            } else {
                var totalDl = 0;
                var totalUl = 0;
                for (var tIdx = 0; tIdx < torrents.length; tIdx++) {
                    totalDl += Number(pick(torrents[tIdx], ["dlspeed", "dlSpeed"], 0)) || 0;
                    totalUl += Number(pick(torrents[tIdx], ["upspeed", "upSpeed"], 0)) || 0;
                }
                html.push('<div class="mh-stats-row"><span>' + torrents.length + ' torrent(s)</span><span>&darr; ' + formatSpeed(totalDl) + ' &nbsp; &uarr; ' + formatSpeed(totalUl) + '</span></div>');
                for (var i = 0; i < torrents.length; i++) {
                    var t = torrents[i];
                    var hash = pick(t, ["hash", "Hash"], "");
                    var name = pick(t, ["name", "Name"], "Unnamed");
                    var st = pick(t, ["state", "State"], "");
                    var progRaw = Number(pick(t, ["progress", "Progress"], 0));
                    var pct = Math.max(0, Math.min(100, (progRaw > 1 ? progRaw : progRaw * 100)));
                    var size = Number(pick(t, ["size", "total_size", "totalSize"], 0));
                    var dls = Number(pick(t, ["dlspeed", "dlSpeed"], 0));
                    var eta = Number(pick(t, ["eta", "Eta"], -1));
                    var seeds = pick(t, ["num_seeds", "seeds", "numSeeds"], 0);
                    var leechs = pick(t, ["num_leechs", "leechs", "numLeechs"], 0);
                    var fillCls = "mh-progress-fill" + (pct >= 100 ? " mh-progress-green" : (String(st).toLowerCase().indexOf("paused") !== -1 || String(st).toLowerCase().indexOf("stopped") !== -1 ? " mh-progress-amber" : ""));

                    html.push('<div class="mh-card">');
                    html.push('<div class="mh-card-top"><div class="mh-card-name">' + esc(name) + '</div>' + renderTorrentStatePill(st) + '</div>');
                    html.push('<div class="mh-progress"><div class="' + fillCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>');
                    html.push('<div class="mh-stats-row">');
                    html.push('<span>' + pct.toFixed(1) + '% &bull; ' + formatBytes(size) + '</span>');
                    html.push('<span>&darr; ' + formatSpeed(dls) + ' &bull; ETA ' + formatEta(eta) + ' &bull; S:' + esc(seeds) + ' P:' + esc(leechs) + '</span>');
                    html.push('</div>');
                    html.push('<div class="mh-actions">');
                    html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-qbt-action="topPrio" data-hash="' + esc(hash) + '">Top</button>');
                    html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-qbt-action="stop" data-hash="' + esc(hash) + '">Pause</button>');
                    html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-qbt-action="start" data-hash="' + esc(hash) + '">Resume</button>');
                    html.push('</div></div>');
                }
            }
        }
        html.push('</div>');

        // Recent Seerr Requests section
        html.push('<div class="mh-section">');
        html.push('<div class="mh-section-head"><h3 class="mh-section-title">Recent Requests</h3></div>');
        if (!isServiceConfigured("seerr")) {
            html.push(notConfiguredHtml());
        } else {
            var reqs = extractRequests(state.overview);
            if (reqs.length === 0) {
                html.push('<div class="mh-empty">No recent requests.</div>');
            } else {
                for (var r = 0; r < reqs.length; r++) {
                    var req = reqs[r];
                    var media = req.media || {};
                    var reqType = String(pick(req, ["type", "mediaType"], pick(media, ["mediaType"], "movie"))).toLowerCase();
                    var reqTitle = pick(req, ["title", "name"], pick(media, ["title", "name"], "Request #" + pick(req, ["id"], "")));
                    var reqStatus = pick(req, ["status"], "");
                    var reqBy = req.requestedBy ? pick(req.requestedBy, ["displayName", "username", "email"], "") : pick(req, ["requestedByName", "user"], "");
                    var created = pick(req, ["createdAt", "updatedAt"], "");
                    var tmdbId = pick(req, ["tmdbId"], pick(media, ["tmdbId"], ""));
                    var tvdbId = pick(req, ["tvdbId"], pick(media, ["tvdbId"], ""));
                    var extId = pick(req, ["externalServiceId"], pick(media, ["externalServiceId"], ""));

                    html.push('<div class="mh-card">');
                    html.push('<div class="mh-card-top">');
                    html.push('<div class="mh-card-name">' + esc(reqTitle) + '</div>');
                    html.push(getRequestStatusBadge(reqStatus));
                    html.push('</div>');
                    html.push('<div class="mh-stats-row">');
                    html.push('<span>' + esc(reqType.toUpperCase()) + (reqBy ? ' &bull; ' + esc(reqBy) : '') + (created ? ' &bull; ' + esc(formatRelativeTime(created)) : '') + '</span>');
                    if (isServiceConfigured("radarr") || isServiceConfigured("sonarr")) {
                        html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-warn" data-mh-action="force-search" data-type="' + esc(reqType) + '" data-tmdb="' + esc(tmdbId) + '" data-tvdb="' + esc(tvdbId) + '" data-ext="' + esc(extId) + '">Force Search</button>');
                    }
                    html.push('</div></div>');
                }
            }
        }
        html.push('</div>');

        return html.join("");
    }

    function renderStorageBar(label, used, total, free) {
        var u = Number(used) || 0;
        var t = Number(total) || 0;
        var f = Number(free);
        if (!isFinite(f) && t > 0) {
            f = Math.max(0, t - u);
        }
        if (t <= 0 && u > 0 && isFinite(f) && f >= 0) {
            t = u + f;
        }
        var pct = t > 0 ? Math.max(0, Math.min(100, (u / t) * 100)) : 0;
        var fillCls = "mh-progress-fill" + (pct >= 92 ? " mh-progress-red" : (pct >= 80 ? " mh-progress-amber" : " mh-progress-green"));
        return [
            '<div class="mh-card">',
            '<div class="mh-card-top"><div class="mh-card-name">' + esc(label) + '</div><span class="mh-muted">' + pct.toFixed(1) + '% used</span></div>',
            '<div class="mh-progress"><div class="' + fillCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>',
            '<div class="mh-stats-row"><span>Used: ' + formatBytes(u) + '</span><span>Free: ' + formatBytes(f) + '</span><span>Total: ' + formatBytes(t) + '</span></div>',
            '</div>'
        ].join("");
    }

    function renderStorageTab() {
        var html = [];
        html.push('<div class="mh-section">');
        html.push('<div class="mh-section-head"><h3 class="mh-section-title">Jellyfin Server Disks</h3></div>');
        if (!state.overview && state.overviewLoading) {
            html.push('<div class="mh-empty">Loading storage metrics...</div>');
        } else {
            var disks = extractDisks(state.overview);
            if (disks.length === 0) {
                html.push('<div class="mh-empty">No server disk metrics reported.</div>');
            } else {
                for (var i = 0; i < disks.length; i++) {
                    var d = disks[i];
                    var name = pick(d, ["name", "path", "mount", "rootPath", "volumeLabel"], "Disk " + (i + 1));
                    var total = Number(pick(d, ["totalBytes", "totalSize", "total", "sizeBytes"], 0));
                    var free = Number(pick(d, ["freeBytes", "availableFreeSpace", "free", "availBytes"], 0));
                    var used = Number(pick(d, ["usedBytes", "used"], Math.max(0, total - free)));
                    html.push(renderStorageBar(name, used, total, free));
                }
            }
        }
        html.push('</div>');

        html.push('<div class="mh-section">');
        html.push('<div class="mh-section-head"><h3 class="mh-section-title">Remote / rclone Storage</h3></div>');
        if (!isServiceConfigured("storage")) {
            html.push(notConfiguredHtml());
        } else {
            var remote = state.overview ? (state.overview.storage || state.overview.storageStatus || state.overview.remoteStorage || null) : null;
            if (!remote) {
                html.push('<div class="mh-empty">No data returned from storage endpoint.</div>');
            } else if (typeof remote === "object") {
                var rTotal = Number(pick(remote, ["totalBytes", "total", "quotaBytes", "quota"], 0));
                var rFree = Number(pick(remote, ["freeBytes", "free", "availableBytes"], NaN));
                var rUsed = Number(pick(remote, ["usedBytes", "used"], NaN));
                if (rTotal > 0 && (isFinite(rUsed) || isFinite(rFree))) {
                    html.push(renderStorageBar(pick(remote, ["name", "mount", "remote"], "Cloud Storage"), isFinite(rUsed) ? rUsed : (rTotal - rFree), rTotal, rFree));
                }
                var keys = Object.keys(remote);
                if (keys.length > 0) {
                    html.push('<div class="mh-kv-grid">');
                    for (var k = 0; k < keys.length; k++) {
                        var key = keys[k];
                        var val = remote[key];
                        if (val !== null && typeof val === "object") {
                            val = JSON.stringify(val);
                        }
                        html.push('<div class="mh-kv"><div class="mh-kv-label">' + esc(key) + '</div><div class="mh-kv-value">' + esc(val) + '</div></div>');
                    }
                    html.push('</div>');
                }
            } else {
                html.push('<div class="mh-card"><div class="mh-card-name">' + esc(remote) + '</div></div>');
            }
        }
        html.push('</div>');
        return html.join("");
    }

    function renderActiveTab() {
        var body = document.getElementById("mediahub-body");
        if (!body) {
            return;
        }
        var activeEl = document.activeElement;
        var restoreSearchFocus = activeEl && activeEl.id === "mediahub-search-input";
        var caretPos = restoreSearchFocus && typeof activeEl.selectionStart === "number" ? activeEl.selectionStart : 0;

        if (state.activeTab === "discover") {
            body.innerHTML = renderDiscoverTab();
        } else if (state.activeTab === "downloads") {
            body.innerHTML = renderDownloadsTab();
        } else {
            body.innerHTML = renderStorageTab();
        }

        if (restoreSearchFocus) {
            var nextInput = document.getElementById("mediahub-search-input");
            if (nextInput) {
                nextInput.focus();
                try {
                    nextInput.setSelectionRange(caretPos, caretPos);
                } catch (e) {
                    // ignore
                }
            }
        }
    }

    function handleDrawerInput(e) {
        var target = e.target;
        if (!target) {
            return;
        }
        if (target.id === "mediahub-search-input") {
            var val = target.value;
            if (state.searchTimer) {
                clearTimeout(state.searchTimer);
            }
            state.searchTimer = setTimeout(function () {
                runSearch(val);
            }, 450);
        } else if (target.hasAttribute("data-mh-season") && state.seasonPicker) {
            var num = Number(target.getAttribute("data-mh-season"));
            if (!state.seasonPicker.selected) {
                state.seasonPicker.selected = [];
            }
            var idx = state.seasonPicker.selected.indexOf(num);
            if (target.checked && idx === -1) {
                state.seasonPicker.selected.push(num);
            } else if (!target.checked && idx !== -1) {
                state.seasonPicker.selected.splice(idx, 1);
            }
        }
    }

    function handleDrawerKeydown(e) {
        if (e.target && e.target.id === "mediahub-search-input" && e.key === "Enter") {
            e.preventDefault();
            if (state.searchTimer) {
                clearTimeout(state.searchTimer);
            }
            runSearch(e.target.value);
        }
    }

    function handleDrawerClick(e) {
        var target = e.target;
        while (target && target !== e.currentTarget) {
            if (target.hasAttribute("data-mh-tab")) {
                setTab(target.getAttribute("data-mh-tab"));
                return;
            }
            if (target.hasAttribute("data-mh-action")) {
                runAction(target);
                return;
            }
            target = target.parentNode;
        }
    }

    function runAction(el) {
        var action = el.getAttribute("data-mh-action");
        if (action === "close") {
            closeDrawer();
            return;
        }
        if (action === "refresh") {
            refreshCurrentTab(false);
            showToast("Refreshing...", false);
            return;
        }
        if (action === "search") {
            var inp = document.getElementById("mediahub-search-input");
            runSearch(inp ? inp.value : "");
            return;
        }
        if (action === "clear-search") {
            state.discoverQuery = "";
            loadTrending();
            return;
        }
        if (action === "open-jf") {
            var jfId = el.getAttribute("data-jf-id");
            if (jfId) {
                closeDrawer();
                window.location.hash = "#/details?id=" + encodeURIComponent(jfId);
            }
            return;
        }
        if (action === "open-url") {
            var url = el.getAttribute("data-url");
            if (url) {
                window.open(url, "_blank", "noopener,noreferrer");
            }
            return;
        }
        if (action === "request-movie") {
            var movieId = Number(el.getAttribute("data-id"));
            var movieTitle = el.getAttribute("data-title") || "Movie";
            el.disabled = true;
            apiFetch("MediaHub/request", {
                method: "POST",
                body: { mediaType: "movie", mediaId: movieId }
            }).then(function () {
                showToast("Requested: " + movieTitle, false);
                loadTrending();
            }, function (err) {
                el.disabled = false;
                showToast("Request failed: " + (err ? err.message : "error"), true);
            });
            return;
        }
        if (action === "open-seasons") {
            var tmdbId = Number(el.getAttribute("data-id"));
            var tvTitle = el.getAttribute("data-title") || "TV Show";
            state.seasonPicker = {
                tmdbId: tmdbId,
                title: tvTitle,
                loading: true,
                error: null,
                seasons: [],
                selected: []
            };
            renderActiveTab();
            apiFetch("MediaHub/tv/" + encodeURIComponent(String(tmdbId))).then(function (data) {
                if (!state.seasonPicker || state.seasonPicker.tmdbId !== tmdbId) {
                    return;
                }
                var seasons = asArray(data && data.seasons ? data.seasons : data);
                var pre = [];
                for (var i = 0; i < seasons.length; i++) {
                    var n = Number(pick(seasons[i], ["seasonNumber", "season_number"], 0));
                    if (n > 0) {
                        pre.push(n);
                    }
                }
                state.seasonPicker.loading = false;
                state.seasonPicker.seasons = seasons;
                state.seasonPicker.selected = pre;
                renderActiveTab();
            }, function (err) {
                if (!state.seasonPicker || state.seasonPicker.tmdbId !== tmdbId) {
                    return;
                }
                state.seasonPicker.loading = false;
                state.seasonPicker.error = err ? err.message : "Failed to load seasons";
                renderActiveTab();
            });
            return;
        }
        if (action === "close-seasons") {
            state.seasonPicker = null;
            renderActiveTab();
            return;
        }
        if (action === "select-all-seasons" && state.seasonPicker) {
            var all = [];
            var list = asArray(state.seasonPicker.seasons);
            for (var i = 0; i < list.length; i++) {
                var num = Number(pick(list[i], ["seasonNumber", "season_number"], 0));
                if (num > 0) {
                    all.push(num);
                }
            }
            state.seasonPicker.selected = all;
            renderActiveTab();
            return;
        }
        if (action === "submit-seasons" && state.seasonPicker) {
            var selected = state.seasonPicker.selected || [];
            if (selected.length === 0) {
                showToast("Select at least one season", true);
                return;
            }
            var reqTmdb = state.seasonPicker.tmdbId;
            var reqTitle = state.seasonPicker.title;
            el.disabled = true;
            apiFetch("MediaHub/request", {
                method: "POST",
                body: { mediaType: "tv", mediaId: reqTmdb, seasons: selected }
            }).then(function () {
                showToast("Requested " + reqTitle + " (" + selected.length + " season" + (selected.length === 1 ? "" : "s") + ")", false);
                state.seasonPicker = null;
                refreshCurrentTab(false);
            }, function (err) {
                el.disabled = false;
                showToast("Season request failed: " + (err ? err.message : "error"), true);
            });
            return;
        }
        if (action === "force-search") {
            var payload = {
                mediaType: el.getAttribute("data-type") || "movie"
            };
            var fsTmdb = Number(el.getAttribute("data-tmdb"));
            var fsTvdb = Number(el.getAttribute("data-tvdb"));
            var fsExt = Number(el.getAttribute("data-ext"));
            if (fsTmdb > 0) {
                payload.tmdbId = fsTmdb;
            }
            if (fsTvdb > 0) {
                payload.tvdbId = fsTvdb;
            }
            if (fsExt > 0) {
                payload.externalServiceId = fsExt;
            }
            el.disabled = true;
            apiFetch("MediaHub/force-search", {
                method: "POST",
                body: payload
            }).then(function () {
                el.disabled = false;
                showToast("Force search triggered", false);
            }, function (err) {
                el.disabled = false;
                showToast("Force search failed: " + (err ? err.message : "error"), true);
            });
            return;
        }
        if (action === "qbt") {
            var qbtAction = el.getAttribute("data-qbt-action");
            var hash = el.getAttribute("data-hash") || "all";
            apiFetch("MediaHub/qbt/action", {
                method: "POST",
                body: { action: qbtAction, hash: hash }
            }).then(function () {
                showToast("qBittorrent: " + qbtAction + " sent", false);
                setTimeout(function () {
                    loadOverview(true);
                }, 600);
            }, function (err) {
                showToast("qBittorrent error: " + (err ? err.message : "error"), true);
            });
        }
    }

    function loadUiConfigForUser(client, userId) {
        if (state.configFetchInFlight || state.configLoadedForUser === userId) {
            return;
        }
        state.configFetchInFlight = true;

        var adminPromise;
        if (typeof client.getCurrentUser === "function") {
            adminPromise = client.getCurrentUser().then(function (user) {
                return !!(user && user.Policy && user.Policy.IsAdministrator);
            }, function () {
                return false;
            });
        } else {
            adminPromise = Promise.resolve(false);
        }

        adminPromise.then(function (isAdmin) {
            state.isAdmin = isAdmin;
            return apiFetch("MediaHub/ui-config");
        }).then(function (cfg) {
            state.configFetchInFlight = false;
            state.configLoadedForUser = userId;
            state.uiConfig = cfg || { enabled: false, adminOnly: true, services: {} };
            var enabled = state.uiConfig.enabled !== false;
            var adminOnly = !!state.uiConfig.adminOnly;
            state.allowed = enabled && (!adminOnly || state.isAdmin);
            if (state.allowed) {
                mountHeaderButton();
                startBadgePolling();
                if (isServiceConfigured("qbittorrent")) {
                    loadOverview(true);
                }
            } else {
                stopBadgePolling();
                closeDrawer();
                unmountHeaderButton();
                logInfo("hidden (enabled=" + enabled + ", adminOnly=" + adminOnly + ", isAdmin=" + state.isAdmin + ")");
            }
        }, function (err) {
            state.configFetchInFlight = false;
            logWarn("ui-config fetch failed: " + (err ? err.message : "unknown"));
        });
    }

    function checkSession() {
        var client = getApiClient();
        if (!client || typeof client.getCurrentUserId !== "function") {
            return;
        }
        var uid = client.getCurrentUserId();
        if (!uid) {
            if (state.userId) {
                state.userId = null;
                state.configLoadedForUser = null;
                state.uiConfig = null;
                state.allowed = false;
                state.activeDownloadCount = 0;
                stopBadgePolling();
                closeDrawer();
                unmountHeaderButton();
            }
            return;
        }
        if (state.userId !== uid) {
            state.userId = uid;
            state.configLoadedForUser = null;
            state.overview = null;
            state.discoverItems = [];
        }
        if (state.configLoadedForUser !== uid) {
            loadUiConfigForUser(client, uid);
            return;
        }
        if (state.allowed) {
            mountHeaderButton();
        }
    }

    function handleGlobalKeydown(e) {
        if (!state.allowed) {
            return;
        }
        if (e.key === "Escape" && state.open) {
            e.preventDefault();
            closeDrawer();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && String(e.key || "").toUpperCase() === "R") {
            e.preventDefault();
            toggleDrawer();
        }
    }

    function init() {
        logInfo("initialized");
        injectStyles();
        document.addEventListener("keydown", handleGlobalKeydown);
        document.addEventListener("viewshow", checkSession);
        window.addEventListener("hashchange", checkSession);
        window.addEventListener("usersignedin", checkSession);
        if (window.Events && typeof window.Events.on === "function" && window.ApiClient) {
            try {
                window.Events.on(window.ApiClient, "usersignedin", checkSession);
            } catch (e) {
                // ignore
            }
        }
        checkSession();
        state.pollTimer = setInterval(checkSession, POLL_MS);
    }

    init();
})();
