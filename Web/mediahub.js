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
    var FAB_ID = "mediahub-fab";
    var FAB_BADGE_ID = "mediahub-fab-badge";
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

    function hasAnyDownloadClient() {
        return isServiceConfigured("qbittorrent") || isServiceConfigured("sabnzbd") || isServiceConfigured("transmission");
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
            "  position: relative;",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  align-self: center; box-sizing: border-box;",
            "  height: 34px; padding: 0 13px; margin: 0 8px 0 4px;",
            "  border: 1px solid rgba(0, 164, 220, 0.42);",
            "  border-radius: 999px;",
            "  background: rgba(15, 22, 32, 0.72);",
            "  -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);",
            "  color: #edf7ff; font-size: 13px; font-weight: 600;",
            "  line-height: 1; cursor: pointer; white-space: nowrap;",
            "  vertical-align: middle; flex-shrink: 0;",
            "  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.24);",
            "  transition: background 0.16s ease, border-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;",
            "}",
            "#" + BTN_ID + ":hover {",
            "  background: rgba(0, 153, 214, 0.26);",
            "  border-color: rgba(0, 164, 220, 0.85);",
            "  box-shadow: 0 4px 14px rgba(0, 153, 214, 0.22);",
            "  transform: translateY(-1px);",
            "}",
            "#" + BTN_ID + ":focus { outline: none; box-shadow: 0 0 0 2px rgba(0, 164, 220, 0.45); }",
            "#" + BTN_ID + " .mh-btn-plus {",
            "  font-size: 16px; font-weight: 700; line-height: 1; color: #38c0f0;",
            "}",
            "#" + BTN_ID + " .mh-btn-label {",
            "  margin-left: 5px; letter-spacing: 0.1px;",
            "}",
            "#" + BADGE_ID + " {",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  min-width: 18px; height: 18px; padding: 0 5px; margin-left: 7px;",
            "  border-radius: 999px; background: #0099d6; color: #ffffff;",
            "  font-size: 10.5px; font-weight: 700; line-height: 1;",
            "}",
            "#" + BADGE_ID + ".mh-hidden { display: none; }",
            "#" + FAB_ID + " {",
            "  position: fixed;",
            "  right: 16px;",
            "  bottom: calc(18px + env(safe-area-inset-bottom, 0px));",
            "  z-index: 109990;",
            "  width: 52px; height: 52px; padding: 0;",
            "  border-radius: 50%;",
            "  border: 1px solid rgba(112, 212, 250, 0.45);",
            "  background: linear-gradient(135deg, #0099d6 0%, #0077b3 100%);",
            "  color: #ffffff; font-size: 26px; font-weight: 600; line-height: 1;",
            "  display: flex; align-items: center; justify-content: center;",
            "  cursor: pointer;",
            "  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.46), 0 0 0 1px rgba(0, 164, 220, 0.25);",
            "  -webkit-tap-highlight-color: transparent;",
            "  transition: transform 0.15s ease, box-shadow 0.15s ease;",
            "}",
            "#" + FAB_ID + ":active { transform: scale(0.94); }",
            "#" + FAB_ID + ":focus { outline: none; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.46), 0 0 0 3px rgba(0, 164, 220, 0.45); }",
            "#" + FAB_BADGE_ID + " {",
            "  position: absolute; top: -2px; right: -2px;",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  min-width: 19px; height: 19px; padding: 0 5px;",
            "  border-radius: 999px; background: #ff5b57; color: #ffffff;",
            "  border: 2px solid #0f131b;",
            "  font-size: 10px; font-weight: 700; line-height: 1;",
            "}",
            "#" + FAB_BADGE_ID + ".mh-hidden { display: none; }",
            "#" + ROOT_ID + " {",
            "  position: fixed; top: 0; right: 0; bottom: 0; left: 0;",
            "  z-index: 110000; pointer-events: none;",
            "  font-family: 'Noto Sans', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;",
            "  color: #f0f4f8;",
            "  -webkit-font-smoothing: antialiased;",
            "}",
            "#" + ROOT_ID + " *, #" + ROOT_ID + " *:before, #" + ROOT_ID + " *:after { box-sizing: border-box; }",
            "#" + ROOT_ID + ".mh-open { pointer-events: auto; }",
            ".mh-backdrop {",
            "  position: absolute; top: 0; right: 0; bottom: 0; left: 0;",
            "  background: rgba(5, 8, 13, 0.64);",
            "  opacity: 0; transition: opacity 0.22s ease;",
            "}",
            "#" + ROOT_ID + ".mh-open .mh-backdrop { opacity: 1; }",
            ".mh-panel {",
            "  position: absolute; top: 0; right: 0; bottom: 0;",
            "  width: 100%; max-width: 580px;",
            "  background: rgba(15, 19, 27, 0.96);",
            "  -webkit-backdrop-filter: blur(18px); backdrop-filter: blur(18px);",
            "  border-left: 1px solid rgba(255, 255, 255, 0.09);",
            "  box-shadow: -16px 0 48px rgba(0, 0, 0, 0.58);",
            "  display: flex; flex-direction: column;",
            "  transform: translateX(100%); transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);",
            "}",
            "#" + ROOT_ID + ".mh-open .mh-panel { transform: translateX(0); }",
            ".mh-header {",
            "  display: flex; align-items: center; justify-content: space-between;",
            "  padding: 16px 20px 14px; border-bottom: 1px solid rgba(255, 255, 255, 0.07);",
            "  flex-shrink: 0;",
            "}",
            ".mh-title-wrap { display: flex; align-items: center; min-width: 0; margin-right: 12px; }",
            ".mh-title {",
            "  font-size: 18px; font-weight: 700; margin: 0; letter-spacing: 0.2px;",
            "  color: #f6f9fc; white-space: nowrap;",
            "}",
            ".mh-shortcut {",
            "  margin-left: 10px; font-size: 11px; font-weight: 600;",
            "  color: rgba(255, 255, 255, 0.46);",
            "  background: rgba(255, 255, 255, 0.06);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  padding: 2px 7px; border-radius: 5px; white-space: nowrap;",
            "}",
            ".mh-header-actions { display: flex; align-items: center; flex-shrink: 0; }",
            ".mh-icon-btn {",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  width: 34px; height: 34px; margin-right: 8px; border-radius: 999px;",
            "  border: 1px solid rgba(255, 255, 255, 0.10);",
            "  background: rgba(255, 255, 255, 0.06); color: #dce4ee;",
            "  cursor: pointer; font-size: 16px; line-height: 1;",
            "  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;",
            "  -webkit-tap-highlight-color: transparent;",
            "}",
            ".mh-icon-btn:last-child { margin-right: 0; }",
            ".mh-icon-btn:hover { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.20); color: #ffffff; }",
            ".mh-tabs {",
            "  padding: 12px 20px 10px;",
            "  border-bottom: 1px solid rgba(255, 255, 255, 0.07);",
            "  flex-shrink: 0;",
            "}",
            ".mh-tabs.mh-tabs-hidden { display: none; }",
            ".mh-tabs-track {",
            "  display: flex; align-items: stretch;",
            "  padding: 4px; border-radius: 12px;",
            "  background: rgba(255, 255, 255, 0.05);",
            "  border: 1px solid rgba(255, 255, 255, 0.07);",
            "}",
            ".mh-tab {",
            "  flex: 1 1 0; min-width: 0; padding: 9px 10px; margin-right: 4px;",
            "  border-radius: 9px; border: 1px solid transparent; background: transparent;",
            "  color: rgba(226, 234, 244, 0.66); font-size: 12.5px; font-weight: 600;",
            "  line-height: 1.2; text-align: center; cursor: pointer;",
            "  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;",
            "  transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;",
            "  -webkit-tap-highlight-color: transparent;",
            "}",
            ".mh-tab:last-child { margin-right: 0; }",
            ".mh-tab:hover { background: rgba(255, 255, 255, 0.06); color: #ffffff; }",
            ".mh-tab.mh-active {",
            "  background: rgba(0, 153, 214, 0.24);",
            "  border-color: rgba(0, 164, 220, 0.48);",
            "  color: #f4fbff;",
            "  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);",
            "}",
            ".mh-body {",
            "  flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch;",
            "  padding: 16px 20px 28px;",
            "}",
            ".mh-section { margin-bottom: 24px; }",
            ".mh-section:last-child { margin-bottom: 0; }",
            ".mh-section-head {",
            "  display: flex; align-items: center; justify-content: space-between;",
            "  flex-wrap: wrap; margin-bottom: 12px;",
            "}",
            ".mh-section-title {",
            "  font-size: 12.5px; font-weight: 700; text-transform: uppercase;",
            "  letter-spacing: 0.8px; color: rgba(226, 234, 244, 0.72);",
            "  margin: 0 10px 0 0;",
            "}",
            ".mh-muted { color: #9fb0c4; font-size: 12.5px; }",
            ".mh-empty {",
            "  padding: 22px 18px; border-radius: 12px;",
            "  border: 1px dashed rgba(255, 255, 255, 0.14);",
            "  background: rgba(255, 255, 255, 0.028);",
            "  text-align: center; color: #9fb0c4; font-size: 13px; line-height: 1.45;",
            "}",
            ".mh-search-row {",
            "  display: flex; align-items: center; margin-bottom: 16px;",
            "}",
            ".mh-input {",
            "  flex: 1; min-width: 0; height: 40px; padding: 0 14px; margin-right: 8px;",
            "  border-radius: 999px;",
            "  border: 1px solid rgba(255, 255, 255, 0.14);",
            "  background: rgba(255, 255, 255, 0.06); color: #f6f9fc;",
            "  font-size: 14px; outline: none;",
            "  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;",
            "}",
            ".mh-input:focus {",
            "  border-color: #00a4dc; background: rgba(255, 255, 255, 0.09);",
            "  box-shadow: 0 0 0 3px rgba(0, 164, 220, 0.18);",
            "}",
            ".mh-input::placeholder { color: rgba(210, 222, 236, 0.45); }",
            ".mh-search-row .mh-btn { height: 40px; padding: 0 16px; margin-right: 8px; flex-shrink: 0; }",
            ".mh-search-row .mh-btn:last-child { margin-right: 0; }",
            ".mh-btn {",
            "  display: inline-flex; align-items: center; justify-content: center;",
            "  padding: 8px 14px; border-radius: 999px;",
            "  border: 1px solid rgba(255, 255, 255, 0.14);",
            "  background: rgba(255, 255, 255, 0.07); color: #edf2f7;",
            "  font-size: 12.5px; font-weight: 600; line-height: 1.1; cursor: pointer;",
            "  white-space: nowrap; -webkit-tap-highlight-color: transparent;",
            "  transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;",
            "}",
            ".mh-btn:hover { background: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.24); }",
            ".mh-btn:active { transform: scale(0.97); }",
            ".mh-btn:disabled { opacity: 0.48; cursor: default; transform: none; }",
            ".mh-btn-primary {",
            "  background: #0099d6; border-color: #00a4dc; color: #ffffff;",
            "  box-shadow: 0 2px 8px rgba(0, 153, 214, 0.25);",
            "}",
            ".mh-btn-primary:hover { background: #00a4dc; border-color: #29baec; color: #ffffff; }",
            ".mh-btn-warn {",
            "  background: rgba(245, 166, 35, 0.16); border-color: rgba(245, 166, 35, 0.42); color: #ffd996;",
            "}",
            ".mh-btn-warn:hover { background: rgba(245, 166, 35, 0.28); border-color: rgba(245, 166, 35, 0.65); }",
            ".mh-btn-sm { padding: 6px 12px; font-size: 12px; }",
            ".mh-grid { display: block; }",
            ".mh-media-card {",
            "  display: flex; align-items: flex-start;",
            "  padding: 12px; margin-bottom: 12px; border-radius: 12px;",
            "  background: rgba(255, 255, 255, 0.038);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  transition: background 0.16s ease, border-color 0.16s ease;",
            "}",
            ".mh-media-card:last-child { margin-bottom: 0; }",
            ".mh-media-card:hover {",
            "  background: rgba(255, 255, 255, 0.062);",
            "  border-color: rgba(0, 164, 220, 0.28);",
            "}",
            ".mh-poster {",
            "  width: 68px; height: 102px; margin-right: 14px;",
            "  border-radius: 8px; flex-shrink: 0;",
            "  object-fit: cover;",
            "  background: linear-gradient(145deg, #1d2a3a, #101722);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.36);",
            "  display: flex; align-items: center; justify-content: center;",
            "  color: rgba(255, 255, 255, 0.42); font-size: 11px; font-weight: 700; letter-spacing: 0.6px;",
            "}",
            ".mh-media-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }",
            ".mh-media-title {",
            "  font-size: 15px; font-weight: 700; color: #f6f9fc;",
            "  margin: 0 0 6px; line-height: 1.25;",
            "  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;",
            "}",
            ".mh-media-meta {",
            "  display: flex; flex-wrap: wrap; align-items: center;",
            "  margin-bottom: 6px; font-size: 12px; color: #9fb0c4;",
            "}",
            ".mh-media-meta > * { margin-right: 6px; margin-bottom: 4px; }",
            ".mh-media-meta > *:last-child { margin-right: 0; }",
            ".mh-media-year { font-size: 12px; color: #b8c4d4; font-weight: 500; }",
            ".mh-media-overview {",
            "  font-size: 12.5px; color: #b8c4d4; line-height: 1.45;",
            "  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;",
            "  overflow: hidden; margin-bottom: 10px;",
            "}",
            ".mh-actions {",
            "  display: flex; flex-wrap: wrap; align-items: center;",
            "  margin-bottom: -6px;",
            "}",
            ".mh-actions > * { margin-right: 8px; margin-bottom: 6px; }",
            ".mh-actions > *:last-child { margin-right: 0; }",
            ".mh-pill {",
            "  display: inline-flex; align-items: center; padding: 2px 8px;",
            "  border-radius: 999px; font-size: 10.5px; font-weight: 700;",
            "  line-height: 1.3; text-transform: uppercase; letter-spacing: 0.4px;",
            "  background: rgba(255, 255, 255, 0.10); color: #dce4ee;",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  white-space: nowrap;",
            "}",
            ".mh-pill-green { background: rgba(82, 181, 75, 0.20); border-color: rgba(82, 181, 75, 0.34); color: #96ea8f; }",
            ".mh-pill-blue { background: rgba(0, 153, 214, 0.22); border-color: rgba(0, 164, 220, 0.38); color: #82dcff; }",
            ".mh-pill-amber { background: rgba(245, 166, 35, 0.20); border-color: rgba(245, 166, 35, 0.36); color: #ffd996; }",
            ".mh-pill-red { background: rgba(229, 57, 53, 0.20); border-color: rgba(229, 57, 53, 0.36); color: #ffaaa8; }",
            ".mh-season-box {",
            "  margin-top: 10px; padding: 12px; border-radius: 10px;",
            "  background: rgba(6, 10, 16, 0.52); border: 1px solid rgba(255, 255, 255, 0.10);",
            "}",
            ".mh-season-head {",
            "  display: flex; align-items: center; justify-content: space-between;",
            "  flex-wrap: wrap; margin-bottom: 8px;",
            "}",
            ".mh-season-head .mh-muted { margin-right: 8px; }",
            ".mh-season-list { display: flex; flex-wrap: wrap; margin: 6px 0 6px; }",
            ".mh-season-chip {",
            "  display: inline-flex; align-items: center;",
            "  padding: 6px 10px; margin-right: 7px; margin-bottom: 7px;",
            "  border-radius: 8px; font-size: 12px; font-weight: 600; color: #e6edf5;",
            "  background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.12);",
            "  cursor: pointer; -webkit-tap-highlight-color: transparent;",
            "  transition: background 0.14s ease, border-color 0.14s ease;",
            "}",
            ".mh-season-chip:hover { background: rgba(0, 153, 214, 0.18); border-color: rgba(0, 164, 220, 0.42); }",
            ".mh-season-chip input { margin: 0 6px 0 0; cursor: pointer; }",
            ".mh-card {",
            "  padding: 13px 14px; border-radius: 12px;",
            "  background: rgba(255, 255, 255, 0.038);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "  margin-bottom: 12px;",
            "  transition: border-color 0.15s ease, background 0.15s ease;",
            "}",
            ".mh-card:last-child { margin-bottom: 0; }",
            ".mh-card:hover { background: rgba(255, 255, 255, 0.055); border-color: rgba(255, 255, 255, 0.14); }",
            ".mh-card-top {",
            "  display: flex; align-items: flex-start; justify-content: space-between;",
            "  margin-bottom: 8px;",
            "}",
            ".mh-card-name {",
            "  flex: 1; min-width: 0; margin-right: 10px;",
            "  font-size: 13.5px; font-weight: 600; color: #f6f9fc;",
            "  word-break: break-word; line-height: 1.35;",
            "}",
            ".mh-progress {",
            "  height: 7px; border-radius: 999px;",
            "  background: rgba(255, 255, 255, 0.09); overflow: hidden; margin: 9px 0;",
            "}",
            ".mh-progress-fill {",
            "  height: 100%; border-radius: 999px;",
            "  background: linear-gradient(90deg, #0088cc 0%, #1cb6ec 100%);",
            "  transition: width 0.28s ease;",
            "}",
            ".mh-progress-green { background: linear-gradient(90deg, #3e9c38 0%, #64d15d 100%); }",
            ".mh-progress-amber { background: linear-gradient(90deg, #d68910 0%, #f5b041 100%); }",
            ".mh-progress-red { background: linear-gradient(90deg, #c0392b 0%, #e74c3c 100%); }",
            ".mh-stats-row {",
            "  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;",
            "  font-size: 12px; color: #9fb0c4; margin-bottom: 8px;",
            "}",
            ".mh-stats-row > * { margin-right: 10px; margin-bottom: 4px; }",
            ".mh-stats-row > *:last-child { margin-right: 0; }",
            ".mh-kv-grid { display: flex; flex-wrap: wrap; margin: 10px -4px -8px; }",
            ".mh-kv-wrap { width: 50%; padding: 0 4px 8px; }",
            ".mh-kv {",
            "  height: 100%; padding: 10px 12px; border-radius: 10px;",
            "  background: rgba(255, 255, 255, 0.038); border: 1px solid rgba(255, 255, 255, 0.08);",
            "}",
            ".mh-kv-label {",
            "  font-size: 10.5px; font-weight: 600; color: #8fa3ba;",
            "  margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px;",
            "}",
            ".mh-kv-value { font-size: 13.5px; font-weight: 700; color: #f6f9fc; word-break: break-word; }",
            ".mh-toast {",
            "  position: absolute; left: 20px; right: 20px; bottom: 18px;",
            "  padding: 11px 16px; border-radius: 12px;",
            "  background: rgba(18, 38, 56, 0.96); border: 1px solid rgba(0, 164, 220, 0.55);",
            "  color: #edf7ff; font-size: 13px; font-weight: 600;",
            "  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);",
            "  opacity: 0; pointer-events: none; transform: translateY(8px);",
            "  transition: opacity 0.18s ease, transform 0.18s ease;",
            "}",
            ".mh-toast.mh-show { opacity: 1; transform: translateY(0); }",
            ".mh-toast.mh-err { background: rgba(58, 20, 22, 0.96); border-color: rgba(229, 57, 53, 0.65); color: #ffd4d2; }",
            "#mediahub-inline-search {",
            "  margin: 22px 3.3% 26px; padding: 16px 18px;",
            "  border-radius: 14px;",
            "  background: rgba(15, 20, 29, 0.86);",
            "  border: 1px solid rgba(0, 164, 220, 0.24);",
            "  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.30);",
            "}",
            ".mh-inline-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }",
            ".mh-inline-title { font-size: 15px; font-weight: 700; color: #f2f6fb; margin: 0; }",
            ".mh-inline-sub { font-size: 12px; color: rgba(214, 224, 238, 0.62); }",
            ".mh-inline-row { display: flex; overflow-x: auto; padding-bottom: 6px; -webkit-overflow-scrolling: touch; }",
            ".mh-inline-card {",
            "  flex: 0 0 270px; display: flex; padding: 10px; margin-right: 12px;",
            "  border-radius: 11px; background: rgba(255, 255, 255, 0.04);",
            "  border: 1px solid rgba(255, 255, 255, 0.08);",
            "}",
            ".mh-inline-card:last-child { margin-right: 0; }",
            ".mh-inline-poster { width: 52px; height: 78px; border-radius: 6px; object-fit: cover; background: rgba(255,255,255,0.06); flex-shrink: 0; margin-right: 11px; display: flex; align-items: center; justify-content: center; font-size: 10px; color: rgba(255,255,255,0.45); }",
            ".mh-inline-info { min-width: 0; flex: 1; display: flex; flex-direction: column; justify-content: space-between; }",
            ".mh-inline-name { font-size: 13.5px; font-weight: 700; color: #f2f6fb; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 4px; }",
            ".mh-inline-meta { display: flex; align-items: center; flex-wrap: wrap; margin-bottom: 8px; }",
            ".mh-inline-meta > * { margin-right: 5px; margin-bottom: 3px; }",
            "@media (hover: none) and (pointer: coarse) {",
            "  .mh-shortcut { display: none; }",
            "}",
            "@media (max-width: 640px) {",
            "  #" + BTN_ID + " {",
            "    width: 36px; height: 36px; padding: 0; margin: 0 4px;",
            "    border-radius: 50%;",
            "  }",
            "  #" + BTN_ID + " .mh-btn-label { display: none; }",
            "  #" + BTN_ID + " .mh-btn-plus { font-size: 19px; }",
            "  #" + BADGE_ID + " {",
            "    position: absolute; top: -3px; right: -3px;",
            "    min-width: 15px; height: 15px; padding: 0 4px; margin-left: 0;",
            "    font-size: 9px; border: 1.5px solid #0f131b;",
            "  }",
            "  .mh-panel {",
            "    max-width: 100vw; width: 100vw;",
            "    border-left: none; box-shadow: none;",
            "  }",
            "  .mh-header {",
            "    padding: calc(12px + env(safe-area-inset-top, 0px)) 16px 12px;",
            "  }",
            "  .mh-shortcut { display: none; }",
            "  .mh-icon-btn { width: 42px; height: 42px; font-size: 18px; }",
            "  .mh-tabs { padding: 10px 14px; }",
            "  .mh-tab { min-height: 42px; padding: 10px 8px; font-size: 12px; }",
            "  .mh-body {",
            "    padding: 14px 14px calc(24px + env(safe-area-inset-bottom, 0px));",
            "  }",
            "  .mh-input { font-size: 16px; height: 44px; }",
            "  .mh-search-row .mh-btn { height: 44px; padding: 0 16px; font-size: 13.5px; }",
            "  .mh-btn { min-height: 42px; padding: 10px 15px; font-size: 13px; }",
            "  .mh-btn-sm { min-height: 38px; padding: 8px 13px; font-size: 12.5px; }",
            "  .mh-season-chip { min-height: 42px; padding: 8px 12px; font-size: 13px; }",
            "  .mh-toast {",
            "    left: 14px; right: 14px;",
            "    bottom: calc(16px + env(safe-area-inset-bottom, 0px));",
            "  }",
            "}"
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
        var count = state.isAdmin ? (state.activeDownloadCount || 0) : 0;
        var ids = [BADGE_ID, FAB_BADGE_ID];
        for (var i = 0; i < ids.length; i++) {
            var badge = document.getElementById(ids[i]);
            if (!badge) {
                continue;
            }
            if (count > 0) {
                badge.textContent = String(count);
                badge.className = "";
            } else {
                badge.textContent = "0";
                badge.className = "mh-hidden";
            }
        }
    }

    function createHeaderButton() {
        var btn = document.createElement("button");
        btn.id = BTN_ID;
        btn.type = "button";
        btn.title = "Media Hub (Ctrl+Shift+R)";
        btn.setAttribute("aria-label", "Open Media Hub");

        var plus = document.createElement("span");
        plus.className = "mh-btn-plus";
        plus.textContent = "+";

        var label = document.createElement("span");
        label.className = "mh-btn-label";
        label.textContent = "Request";

        var badge = document.createElement("span");
        badge.id = BADGE_ID;
        badge.className = "mh-hidden";
        badge.textContent = "0";

        btn.appendChild(plus);
        btn.appendChild(label);
        btn.appendChild(badge);
        btn.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggleDrawer();
        });
        return btn;
    }

    function mountFabButton() {
        if (!state.allowed || !document.body) {
            unmountFabButton();
            return;
        }
        var existing = document.getElementById(FAB_ID);
        if (existing) {
            updateBadge();
            return;
        }
        var fab = document.createElement("button");
        fab.id = FAB_ID;
        fab.type = "button";
        fab.title = "Media Hub";
        fab.setAttribute("aria-label", "Open Media Hub");

        var plus = document.createElement("span");
        plus.textContent = "+";
        plus.setAttribute("aria-hidden", "true");

        var badge = document.createElement("span");
        badge.id = FAB_BADGE_ID;
        badge.className = "mh-hidden";
        badge.textContent = "0";

        fab.appendChild(plus);
        fab.appendChild(badge);
        fab.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggleDrawer();
        });
        document.body.appendChild(fab);
        updateBadge();
    }

    function unmountFabButton() {
        var fab = document.getElementById(FAB_ID);
        if (fab && fab.parentNode) {
            fab.parentNode.removeChild(fab);
        }
    }

    function mountHeaderButton() {
        if (!state.allowed) {
            unmountHeaderButton();
            return;
        }
        injectStyles();
        var headerRight = findVisibleHeaderRight();
        if (!headerRight) {
            var stale = document.getElementById(BTN_ID);
            if (stale && stale.parentNode) {
                stale.parentNode.removeChild(stale);
            }
            mountFabButton();
            return;
        }
        unmountFabButton();
        var existing = document.getElementById(BTN_ID);
        if (existing) {
            if (existing.parentNode === headerRight) {
                alignHeaderButtonToSiblings(existing);
                updateBadge();
                return;
            }
            if (existing.parentNode) {
                existing.parentNode.removeChild(existing);
            }
        }
        var btn = existing || createHeaderButton();
        headerRight.insertBefore(btn, headerRight.firstChild);
        alignHeaderButtonToSiblings(btn);
        updateBadge();
        var marker = headerRight.className || "headerRight";
        if (state.lastMountedText !== marker) {
            state.lastMountedText = marker;
            logInfo("mounted header button");
        }
    }

    function alignHeaderButtonToSiblings(btn) {
        if (!btn || !btn.parentNode) {
            return;
        }
        var run = function () {
            if (!btn.parentNode) {
                return;
            }
            var sib = btn.nextElementSibling || btn.previousElementSibling;
            if (!sib || typeof sib.getBoundingClientRect !== "function") {
                return;
            }
            btn.style.top = "0px";
            var br = btn.getBoundingClientRect();
            var sr = sib.getBoundingClientRect();
            if (br.height > 0 && sr.height > 0) {
                var delta = Math.round((sr.top + sr.height / 2) - (br.top + br.height / 2));
                if (delta !== 0 && Math.abs(delta) <= 24) {
                    btn.style.top = delta + "px";
                }
            }
        };
        if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(run);
        } else {
            setTimeout(run, 0);
        }
    }

    function unmountHeaderButton() {
        var existing = document.getElementById(BTN_ID);
        if (existing && existing.parentNode) {
            existing.parentNode.removeChild(existing);
            state.lastMountedText = "";
        }
        unmountFabButton();
    }

    function updateDrawerTabVisibility() {
        var root = document.getElementById(ROOT_ID);
        if (!root) {
            return;
        }
        var tabsWrap = root.querySelector(".mh-tabs");
        var adminOnlyTabs = root.querySelectorAll('.mh-tab[data-mh-tab="downloads"], .mh-tab[data-mh-tab="storage"]');
        for (var i = 0; i < adminOnlyTabs.length; i++) {
            adminOnlyTabs[i].style.display = state.isAdmin ? "" : "none";
        }
        if (tabsWrap) {
            tabsWrap.className = "mh-tabs" + (state.isAdmin ? "" : " mh-tabs-hidden");
        }
        if (!state.isAdmin && state.activeTab !== "discover") {
            state.activeTab = "discover";
        }
        var allTabs = root.querySelectorAll(".mh-tab");
        for (var j = 0; j < allTabs.length; j++) {
            var t = allTabs[j];
            var isActive = t.getAttribute("data-mh-tab") === state.activeTab;
            t.className = "mh-tab" + (isActive ? " mh-active" : "");
        }
    }

    function ensureDrawerRoot() {
        var root = document.getElementById(ROOT_ID);
        if (root) {
            updateDrawerTabVisibility();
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
            '      <button type="button" class="mh-icon-btn" data-mh-action="refresh" title="Refresh" aria-label="Refresh">&#x21bb;</button>',
            '      <button type="button" class="mh-icon-btn" data-mh-action="close" title="Close (Esc)" aria-label="Close">&times;</button>',
            '    </div>',
            '  </div>',
            '  <div class="mh-tabs">',
            '    <div class="mh-tabs-track">',
            '      <button type="button" class="mh-tab mh-active" data-mh-tab="discover">Discover &amp; Request</button>',
            '      <button type="button" class="mh-tab" data-mh-tab="downloads">Downloads &amp; Requests</button>',
            '      <button type="button" class="mh-tab" data-mh-tab="storage">Drive &amp; Storage</button>',
            '    </div>',
            '  </div>',
            '  <div class="mh-body" id="mediahub-body"></div>',
            '  <div class="mh-toast" id="mediahub-toast"></div>',
            '</aside>'
        ].join("\n");

        root.addEventListener("click", handleDrawerClick);
        root.addEventListener("input", handleDrawerInput);
        root.addEventListener("keydown", handleDrawerKeydown);
        document.body.appendChild(root);
        updateDrawerTabVisibility();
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
        if (!state.isAdmin) {
            return;
        }
        state.refreshTimer = setInterval(function () {
            if (state.open && state.allowed && state.isAdmin && (state.activeTab === "downloads" || state.activeTab === "storage")) {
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
        if (state.badgeTimer || !state.isAdmin) {
            return;
        }
        state.badgeTimer = setInterval(function () {
            if (state.allowed && state.isAdmin && !state.open && isServiceConfigured("qbittorrent")) {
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
        if (!state.isAdmin || state.overviewLoading) {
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
        if (!state.isAdmin && (tabName === "downloads" || tabName === "storage")) {
            tabName = "discover";
        }
        state.activeTab = tabName;
        updateDrawerTabVisibility();
        renderActiveTab();
        if (tabName === "discover" && state.discoverItems.length === 0 && !state.discoverLoading) {
            loadTrending();
        } else if (state.isAdmin && (tabName === "downloads" || tabName === "storage") && !state.overview && !state.overviewLoading) {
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
                    html.push('<span class="mh-media-year">' + esc(year) + '</span>');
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
                if (state.isAdmin && (status === 2 || status === 3 || status === 4) && (isServiceConfigured("radarr") || isServiceConfigured("sonarr"))) {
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
                html.push('<div class="mh-season-head">');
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

        // Download queue section (qBittorrent / SABnzbd / Transmission)
        html.push('<div class="mh-section">');
        html.push('<div class="mh-section-head">');
        html.push('<h3 class="mh-section-title">Download Queue</h3>');
        if (hasAnyDownloadClient()) {
            html.push('<div class="mh-actions">');
            html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-client="all" data-qbt-action="stop" data-hash="all">Pause All</button>');
            html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-action="qbt" data-client="all" data-qbt-action="start" data-hash="all">Resume All</button>');
            html.push('</div>');
        }
        html.push('</div>');

        if (!hasAnyDownloadClient()) {
            html.push(notConfiguredHtml());
        } else if (!state.overview && state.overviewLoading) {
            html.push('<div class="mh-empty">Loading queue...</div>');
        } else {
            var torrents = extractTorrents(state.overview);
            if (torrents.length === 0) {
                html.push('<div class="mh-empty">No active downloads in queue.</div>');
            } else {
                var totalDl = 0;
                var totalUl = 0;
                for (var tIdx = 0; tIdx < torrents.length; tIdx++) {
                    totalDl += Number(pick(torrents[tIdx], ["dlspeed", "dlSpeed"], 0)) || 0;
                    totalUl += Number(pick(torrents[tIdx], ["upspeed", "upSpeed"], 0)) || 0;
                }
                html.push('<div class="mh-stats-row"><span>' + torrents.length + ' item(s)</span><span>&darr; ' + formatSpeed(totalDl) + ' &nbsp; &uarr; ' + formatSpeed(totalUl) + '</span></div>');
                for (var i = 0; i < torrents.length; i++) {
                    var t = torrents[i];
                    var dlClient = String(pick(t, ["client"], "qbittorrent")).toLowerCase();
                    var clientTag = dlClient === "sabnzbd" ? "SAB" : (dlClient === "transmission" ? "TR" : "qBT");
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
                    html.push('<div class="mh-card-top"><div class="mh-card-name"><span class="mh-pill" style="margin-right:6px;">' + clientTag + '</span>' + esc(name) + '</div>' + renderTorrentStatePill(st) + '</div>');
                    html.push('<div class="mh-progress"><div class="' + fillCls + '" style="width:' + pct.toFixed(1) + '%"></div></div>');
                    html.push('<div class="mh-stats-row">');
                    html.push('<span>' + pct.toFixed(1) + '% &bull; ' + formatBytes(size) + '</span>');
                    html.push('<span>&darr; ' + formatSpeed(dls) + ' &bull; ETA ' + formatEta(eta) + (dlClient === "sabnzbd" ? '' : (' &bull; S:' + esc(seeds) + ' P:' + esc(leechs))) + '</span>');
                    html.push('</div>');
                    html.push('<div class="mh-actions">');
                    if (dlClient === "qbittorrent") {
                        html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-client="qbittorrent" data-qbt-action="topPrio" data-hash="' + esc(hash) + '">Top</button>');
                    }
                    html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-client="' + esc(dlClient) + '" data-qbt-action="stop" data-hash="' + esc(hash) + '">Pause</button>');
                    html.push('<button type="button" class="mh-btn mh-btn-sm" data-mh-action="qbt" data-client="' + esc(dlClient) + '" data-qbt-action="start" data-hash="' + esc(hash) + '">Resume</button>');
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
                        html.push('<div class="mh-kv-wrap"><div class="mh-kv"><div class="mh-kv-label">' + esc(key) + '</div><div class="mh-kv-value">' + esc(val) + '</div></div></div>');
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
            var dlClient = el.getAttribute("data-client") || "qbittorrent";
            apiFetch("MediaHub/download/action", {
                method: "POST",
                body: { client: dlClient, action: qbtAction, hash: hash }
            }).then(function () {
                showToast(dlClient + ": " + qbtAction + " sent", false);
                setTimeout(function () {
                    loadOverview(true);
                }, 600);
            }, function (err) {
                showToast("Download action error: " + (err ? err.message : "error"), true);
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

        adminPromise.then(function (fallbackIsAdmin) {
            state.isAdmin = fallbackIsAdmin;
            return apiFetch("MediaHub/ui-config");
        }).then(function (cfg) {
            state.configFetchInFlight = false;
            state.configLoadedForUser = userId;
            state.uiConfig = cfg || { enabled: false, adminOnly: true, services: {} };
            if (typeof state.uiConfig.isAdmin === "boolean") {
                state.isAdmin = state.uiConfig.isAdmin;
            }
            var enabled = state.uiConfig.enabled !== false;
            var adminOnly = !!state.uiConfig.adminOnly;
            state.allowed = enabled && (!adminOnly || state.isAdmin);
            updateDrawerTabVisibility();
            if (state.allowed) {
                mountHeaderButton();
                if (state.isAdmin) {
                    startBadgePolling();
                    if (hasAnyDownloadClient()) {
                        loadOverview(true);
                    }
                } else {
                    stopBadgePolling();
                    state.activeDownloadCount = 0;
                    updateBadge();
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
            checkInlineSearchPage();
        }
    }

    var inlineSearchLastQuery = "";
    var inlineSearchTimer = null;

    function getJellyfinSearchQuery() {
        var hash = String(window.location.hash || "");
        if (hash.toLowerCase().indexOf("search") === -1) {
            return "";
        }
        var input = document.querySelector("#searchTextInput, .searchPage input[type='search'], .searchPage input[type='text'], input[aria-label*='Search']");
        if (input && typeof input.value === "string" && input.value.trim()) {
            return input.value.trim();
        }
        var m = hash.match(/[?&]query=([^&]+)/i);
        if (m && m[1]) {
            try {
                return decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
            } catch (e) {
                return m[1].trim();
            }
        }
        return "";
    }

    function removeInlineSearchBox() {
        var el = document.getElementById("mediahub-inline-search");
        if (el && el.parentNode) {
            el.parentNode.removeChild(el);
        }
    }

    function checkInlineSearchPage() {
        if (!state.allowed || !state.uiConfig || state.uiConfig.inlineSearch === false || !isServiceConfigured("seerr")) {
            removeInlineSearchBox();
            inlineSearchLastQuery = "";
            return;
        }
        var q = getJellyfinSearchQuery();
        if (!q || q.length < 2) {
            removeInlineSearchBox();
            inlineSearchLastQuery = "";
            return;
        }
        if (q === inlineSearchLastQuery && document.getElementById("mediahub-inline-search")) {
            return;
        }
        inlineSearchLastQuery = q;
        if (inlineSearchTimer) {
            clearTimeout(inlineSearchTimer);
        }
        inlineSearchTimer = setTimeout(function () {
            apiFetch("MediaHub/search?q=" + encodeURIComponent(q)).then(function (data) {
                if (getJellyfinSearchQuery() !== q) {
                    return;
                }
                var items = asArray(data && data.results ? data.results : data).filter(function (it) {
                    var mt = String(pick(it, ["mediaType", "media_type"], "")).toLowerCase();
                    return mt === "movie" || mt === "tv";
                }).slice(0, 8);
                renderInlineSearchBox(q, items);
            }, function () {
                // silently ignore inline search errors
            });
        }, 450);
    }

    function renderInlineSearchBox(query, items) {
        if (!items || items.length === 0) {
            removeInlineSearchBox();
            return;
        }
        var host = document.querySelector(".searchResults, .searchPage .padded-top, .searchPage, main") || document.body;
        if (!host) {
            return;
        }
        var box = document.getElementById("mediahub-inline-search");
        if (!box) {
            box = document.createElement("div");
            box.id = "mediahub-inline-search";
            box.addEventListener("click", function (e) {
                var target = e.target;
                while (target && target !== box) {
                    var act = target.getAttribute && target.getAttribute("data-mh-inline");
                    if (act === "request-movie") {
                        var mid = Number(target.getAttribute("data-id"));
                        target.disabled = true;
                        target.textContent = "Requesting...";
                        apiFetch("MediaHub/request", {
                            method: "POST",
                            body: { mediaType: "movie", mediaId: mid }
                        }).then(function () {
                            target.textContent = "Requested";
                            target.className = "mh-btn mh-btn-sm";
                        }, function () {
                            target.disabled = false;
                            target.textContent = "+ Request";
                        });
                        return;
                    }
                    if (act === "open-seasons") {
                        var tid = Number(target.getAttribute("data-id"));
                        var ttitle = target.getAttribute("data-title") || "TV Show";
                        state.activeTab = "discover";
                        state.discoverQuery = query;
                        state.discoverMode = "search";
                        state.discoverItems = items;
                        state.seasonPicker = { tmdbId: tid, title: ttitle, loading: true, seasons: [], selected: [], error: null };
                        openDrawer();
                        apiFetch("MediaHub/tv/" + tid).then(function (tvData) {
                            if (!state.seasonPicker || state.seasonPicker.tmdbId !== tid) { return; }
                            state.seasonPicker.loading = false;
                            state.seasonPicker.seasons = asArray(pick(tvData, ["seasons"], []));
                            renderActiveTab();
                        }, function (err) {
                            if (!state.seasonPicker || state.seasonPicker.tmdbId !== tid) { return; }
                            state.seasonPicker.loading = false;
                            state.seasonPicker.error = err ? err.message : "Failed";
                            renderActiveTab();
                        });
                        return;
                    }
                    target = target.parentNode;
                }
            });
            host.appendChild(box);
        }

        var html = [];
        html.push('<div class="mh-inline-head">');
        html.push('<h3 class="mh-inline-title">Not in Library? Request from Seerr</h3>');
        html.push('<span class="mh-inline-sub">Media Hub &bull; "' + esc(query) + '"</span>');
        html.push('</div>');
        html.push('<div class="mh-inline-row">');
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            var mt = String(pick(it, ["mediaType", "media_type"], "movie")).toLowerCase();
            var id = pick(it, ["id", "tmdbId"], 0);
            var title = pick(it, ["title", "name", "originalTitle", "originalName"], "Untitled");
            var date = String(pick(it, ["releaseDate", "firstAirDate", "release_date", "first_air_date"], ""));
            var year = date.length >= 4 ? date.substring(0, 4) : "";
            var posterPath = pick(it, ["posterPath", "poster_path"], "");
            var posterUrl = posterPath ? ("https://image.tmdb.org/t/p/w185" + posterPath) : "";
            var mi = it.mediaInfo || it.media_info || null;
            var st = mi ? Number(pick(mi, ["status"], 0)) : 0;

            html.push('<div class="mh-inline-card">');
            if (posterUrl) {
                html.push('<img class="mh-inline-poster" src="' + esc(posterUrl) + '" alt="' + esc(title) + '" loading="lazy">');
            } else {
                html.push('<div class="mh-inline-poster">' + (mt === "tv" ? "TV" : "MOV") + '</div>');
            }
            html.push('<div class="mh-inline-info">');
            html.push('<div><div class="mh-inline-name" title="' + esc(title) + '">' + esc(title) + '</div>');
            html.push('<div class="mh-inline-meta"><span class="mh-pill">' + esc(mt.toUpperCase()) + '</span>' + (year ? '<span class="mh-media-year">' + esc(year) + '</span>' : '') + getStatusBadge(st) + '</div></div>');
            html.push('<div>');
            if (st === 5) {
                html.push('<span class="mh-pill mh-pill-green">Available</span>');
            } else if (mt === "movie") {
                if (st === 0 || st === 1) {
                    html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-inline="request-movie" data-id="' + esc(id) + '" data-title="' + esc(title) + '">+ Request</button>');
                } else {
                    html.push('<span class="mh-pill mh-pill-amber">Requested</span>');
                }
            } else {
                html.push('<button type="button" class="mh-btn mh-btn-sm mh-btn-primary" data-mh-inline="open-seasons" data-id="' + esc(id) + '" data-title="' + esc(title) + '">' + (st === 4 ? "More Seasons" : "Select Seasons") + '</button>');
            }
            html.push('</div></div></div>');
        }
        html.push('</div>');
        box.innerHTML = html.join("");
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
