using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaHub.Configuration;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaHub.Services;

public sealed class MediaRequestPayload
{
    public string MediaType { get; set; } = string.Empty;

    public int MediaId { get; set; }

    public int[]? Seasons { get; set; }
}

public sealed class ForceSearchPayload
{
    public string MediaType { get; set; } = string.Empty;

    public int? TmdbId { get; set; }

    public int? TvdbId { get; set; }

    public int? ExternalServiceId { get; set; }
}

public sealed class QbtActionPayload
{
    public string Action { get; set; } = string.Empty;

    public string Hash { get; set; } = string.Empty;

    public string? Client { get; set; }
}

/// <summary>
/// Server-side HTTP proxy service for Seerr, qBittorrent, Radarr, Sonarr, and optional storage status endpoints.
/// Keeps all credentials and API keys server-side and skips any service whose URL is blank.
/// </summary>
public sealed class MediaHubService
{
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<MediaHubService> _logger;
    private readonly SemaphoreSlim _qbtAuthLock = new(1, 1);

    private string? _qbtCookie;
    private string? _qbtCookieKey;
    private string? _transmissionSessionId;

    public MediaHubService(IHttpClientFactory httpClientFactory, ILogger<MediaHubService> logger)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;
    }

    public static PluginConfiguration GetConfig()
        => Plugin.Instance?.Configuration ?? new PluginConfiguration();

    public static string NormalizeUrl(string? url)
        => string.IsNullOrWhiteSpace(url) ? string.Empty : url.Trim().TrimEnd('/');

    public static bool IsConfigured(string? url)
        => !string.IsNullOrWhiteSpace(url);

    private HttpClient CreateClient() => _httpClientFactory.CreateClient("MediaHub");

    public object GetUiConfig(bool isAdmin = false)
    {
        var cfg = GetConfig();
        return new
        {
            enabled = cfg.EnableHeaderButton,
            adminOnly = cfg.AdminOnly,
            inlineSearch = cfg.EnableInlineSearchIntegration,
            isAdmin,
            services = new
            {
                seerr = IsConfigured(cfg.SeerrUrl),
                qbittorrent = IsConfigured(cfg.QBittorrentUrl),
                sabnzbd = IsConfigured(cfg.SabnzbdUrl),
                transmission = IsConfigured(cfg.TransmissionUrl),
                radarr = IsConfigured(cfg.RadarrUrl),
                sonarr = IsConfigured(cfg.SonarrUrl),
                storage = IsConfigured(cfg.StorageStatusUrl)
            }
        };
    }

    public async Task<JsonObject> GetOverviewAsync(CancellationToken ct)
    {
        var cfg = GetConfig();

        var qbtTask = IsConfigured(cfg.QBittorrentUrl)
            ? FetchQbtTorrentsAsync(cfg, ct)
            : Task.FromResult<JsonNode?>(null);

        var sabTask = IsConfigured(cfg.SabnzbdUrl)
            ? FetchSabnzbdQueueAsync(cfg, ct)
            : Task.FromResult<JsonArray>(new JsonArray());

        var trTask = IsConfigured(cfg.TransmissionUrl)
            ? FetchTransmissionTorrentsAsync(cfg, ct)
            : Task.FromResult<JsonArray>(new JsonArray());

        var seerrTask = IsConfigured(cfg.SeerrUrl)
            ? FetchSeerrRequestsEnrichedAsync(cfg, ct)
            : Task.FromResult<JsonNode?>(null);

        var storageTask = IsConfigured(cfg.StorageStatusUrl)
            ? FetchStorageStatusAsync(cfg, ct)
            : Task.FromResult<JsonNode?>(null);

        await Task.WhenAll(qbtTask, sabTask, trTask, seerrTask, storageTask).ConfigureAwait(false);

        var mergedDownloads = new JsonArray();
        if (qbtTask.Result is JsonArray qbtArr)
        {
            foreach (var item in qbtArr)
            {
                if (item is JsonObject jo)
                {
                    var clone = jo.DeepClone().AsObject();
                    clone["client"] = "qbittorrent";
                    mergedDownloads.Add(clone);
                }
            }
        }

        foreach (var item in sabTask.Result)
        {
            if (item != null)
            {
                mergedDownloads.Add(item.DeepClone());
            }
        }

        foreach (var item in trTask.Result)
        {
            if (item != null)
            {
                mergedDownloads.Add(item.DeepClone());
            }
        }

        return new JsonObject
        {
            ["services"] = new JsonObject
            {
                ["seerr"] = IsConfigured(cfg.SeerrUrl),
                ["qbittorrent"] = IsConfigured(cfg.QBittorrentUrl),
                ["sabnzbd"] = IsConfigured(cfg.SabnzbdUrl),
                ["transmission"] = IsConfigured(cfg.TransmissionUrl),
                ["radarr"] = IsConfigured(cfg.RadarrUrl),
                ["sonarr"] = IsConfigured(cfg.SonarrUrl),
                ["storage"] = IsConfigured(cfg.StorageStatusUrl)
            },
            ["torrents"] = mergedDownloads,
            ["requests"] = seerrTask.Result ?? new JsonArray(),
            ["storage"] = storageTask.Result,
            ["disk"] = GetLocalDiskInfo(),
            ["timestamp"] = DateTimeOffset.UtcNow.ToString("O")
        };
    }

    public async Task<(bool Configured, int StatusCode, JsonNode? Data, string? Error)> GetTrendingAsync(CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.SeerrUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, null, "Seerr is not configured.");
        }

        return await SendSeerrGetAsync(baseUrl, cfg.SeerrApiKey, "/api/v1/discover/trending?page=1", ct).ConfigureAwait(false);
    }

    public async Task<(bool Configured, int StatusCode, JsonNode? Data, string? Error)> SearchAsync(string query, CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.SeerrUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, null, "Seerr is not configured.");
        }

        var encoded = Uri.EscapeDataString(query ?? string.Empty);
        return await SendSeerrGetAsync(baseUrl, cfg.SeerrApiKey, $"/api/v1/search?query={encoded}&page=1", ct).ConfigureAwait(false);
    }

    public async Task<(bool Configured, int StatusCode, JsonNode? Data, string? Error)> GetTvDetailsAsync(int tmdbId, CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.SeerrUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, null, "Seerr is not configured.");
        }

        return await SendSeerrGetAsync(baseUrl, cfg.SeerrApiKey, $"/api/v1/tv/{tmdbId}", ct).ConfigureAwait(false);
    }

    public async Task<(bool Configured, int StatusCode, JsonNode? Data, string? Error)> CreateRequestAsync(MediaRequestPayload payload, CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.SeerrUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, null, "Seerr is not configured.");
        }

        var mediaType = (payload.MediaType ?? string.Empty).Trim().ToLowerInvariant();
        if (mediaType != "movie" && mediaType != "tv")
        {
            return (true, 400, null, "mediaType must be 'movie' or 'tv'.");
        }

        if (payload.MediaId <= 0)
        {
            return (true, 400, null, "mediaId must be a positive TMDB ID.");
        }

        var body = new JsonObject
        {
            ["mediaType"] = mediaType,
            ["mediaId"] = payload.MediaId
        };

        if (mediaType == "tv")
        {
            if (payload.Seasons != null && payload.Seasons.Length > 0)
            {
                var arr = new JsonArray();
                foreach (var s in payload.Seasons)
                {
                    arr.Add(s);
                }

                body["seasons"] = arr;
            }
            else
            {
                body["seasons"] = "all";
            }
        }

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/v1/request");
            AddApiKeyHeader(req, cfg.SeerrApiKey);
            req.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");

            using var resp = await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var node = TryParseJson(text);
            return (true, (int)resp.StatusCode, node, resp.IsSuccessStatusCode ? null : ExtractError(node, text, resp.ReasonPhrase));
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub Seerr request failed for {MediaType} {MediaId}", mediaType, payload.MediaId);
            return (true, 502, null, ex.Message);
        }
    }

    public async Task<(bool Ok, int StatusCode, JsonNode? Data, string? Error)> ForceSearchAsync(ForceSearchPayload payload, CancellationToken ct)
    {
        var cfg = GetConfig();
        var mediaType = (payload.MediaType ?? string.Empty).Trim().ToLowerInvariant();

        if (mediaType == "movie")
        {
            var baseUrl = NormalizeUrl(cfg.RadarrUrl);
            if (!IsConfigured(baseUrl))
            {
                return (false, 503, null, "Radarr is not configured.");
            }

            try
            {
                int? movieId = payload.ExternalServiceId;
                if (!movieId.HasValue && payload.TmdbId.HasValue && payload.TmdbId.Value > 0)
                {
                    using var lookupReq = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/v3/movie?tmdbId={payload.TmdbId.Value}");
                    AddApiKeyHeader(lookupReq, cfg.RadarrApiKey);
                    using var lookupResp = await CreateClient().SendAsync(lookupReq, ct).ConfigureAwait(false);
                    var lookupText = await lookupResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                    if (lookupResp.IsSuccessStatusCode && TryParseJson(lookupText) is JsonArray movies && movies.Count > 0)
                    {
                        movieId = movies[0]?["id"]?.GetValue<int?>();
                    }
                }

                if (!movieId.HasValue || movieId.Value <= 0)
                {
                    return (false, 404, null, "Movie not found in Radarr yet.");
                }

                var cmdBody = new JsonObject
                {
                    ["name"] = "MoviesSearch",
                    ["movieIds"] = new JsonArray { movieId.Value }
                };

                using var cmdReq = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/v3/command");
                AddApiKeyHeader(cmdReq, cfg.RadarrApiKey);
                cmdReq.Content = new StringContent(cmdBody.ToJsonString(), Encoding.UTF8, "application/json");
                using var cmdResp = await CreateClient().SendAsync(cmdReq, ct).ConfigureAwait(false);
                var cmdText = await cmdResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                var cmdNode = TryParseJson(cmdText);
                return (cmdResp.IsSuccessStatusCode, (int)cmdResp.StatusCode, cmdNode, cmdResp.IsSuccessStatusCode ? null : ExtractError(cmdNode, cmdText, cmdResp.ReasonPhrase));
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "MediaHub Radarr force-search failed");
                return (false, 502, null, ex.Message);
            }
        }

        if (mediaType == "tv")
        {
            var baseUrl = NormalizeUrl(cfg.SonarrUrl);
            if (!IsConfigured(baseUrl))
            {
                return (false, 503, null, "Sonarr is not configured.");
            }

            try
            {
                int? seriesId = payload.ExternalServiceId;
                if (!seriesId.HasValue && payload.TvdbId.HasValue && payload.TvdbId.Value > 0)
                {
                    using var lookupReq = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/v3/series?tvdbId={payload.TvdbId.Value}");
                    AddApiKeyHeader(lookupReq, cfg.SonarrApiKey);
                    using var lookupResp = await CreateClient().SendAsync(lookupReq, ct).ConfigureAwait(false);
                    var lookupText = await lookupResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                    if (lookupResp.IsSuccessStatusCode && TryParseJson(lookupText) is JsonArray seriesList && seriesList.Count > 0)
                    {
                        seriesId = seriesList[0]?["id"]?.GetValue<int?>();
                    }
                }

                if (!seriesId.HasValue && payload.TmdbId.HasValue && payload.TmdbId.Value > 0)
                {
                    using var allReq = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/v3/series");
                    AddApiKeyHeader(allReq, cfg.SonarrApiKey);
                    using var allResp = await CreateClient().SendAsync(allReq, ct).ConfigureAwait(false);
                    var allText = await allResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                    if (allResp.IsSuccessStatusCode && TryParseJson(allText) is JsonArray allSeries)
                    {
                        foreach (var item in allSeries)
                        {
                            if (item?["tmdbId"]?.GetValue<int?>() == payload.TmdbId.Value)
                            {
                                seriesId = item["id"]?.GetValue<int?>();
                                break;
                            }
                        }
                    }
                }

                if (!seriesId.HasValue || seriesId.Value <= 0)
                {
                    return (false, 404, null, "Series not found in Sonarr yet.");
                }

                var cmdBody = new JsonObject
                {
                    ["name"] = "SeriesSearch",
                    ["seriesId"] = seriesId.Value
                };

                using var cmdReq = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/v3/command");
                AddApiKeyHeader(cmdReq, cfg.SonarrApiKey);
                cmdReq.Content = new StringContent(cmdBody.ToJsonString(), Encoding.UTF8, "application/json");
                using var cmdResp = await CreateClient().SendAsync(cmdReq, ct).ConfigureAwait(false);
                var cmdText = await cmdResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                var cmdNode = TryParseJson(cmdText);
                return (cmdResp.IsSuccessStatusCode, (int)cmdResp.StatusCode, cmdNode, cmdResp.IsSuccessStatusCode ? null : ExtractError(cmdNode, cmdText, cmdResp.ReasonPhrase));
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "MediaHub Sonarr force-search failed");
                return (false, 502, null, ex.Message);
            }
        }

        return (false, 400, null, "mediaType must be 'movie' or 'tv'.");
    }

    public async Task<(bool Ok, int StatusCode, string? Error)> ExecuteDownloadActionAsync(QbtActionPayload payload, CancellationToken ct)
    {
        var client = (payload.Client ?? "qbittorrent").Trim().ToLowerInvariant();
        if (client == "sabnzbd")
        {
            return await ExecuteSabnzbdActionAsync(payload, ct).ConfigureAwait(false);
        }

        if (client == "transmission")
        {
            return await ExecuteTransmissionActionAsync(payload, ct).ConfigureAwait(false);
        }

        if (client == "all")
        {
            var cfg = GetConfig();
            var tasks = new List<Task<(bool Ok, int StatusCode, string? Error)>>();
            if (IsConfigured(cfg.QBittorrentUrl))
            {
                tasks.Add(ExecuteQbtActionAsync(payload, ct));
            }
            if (IsConfigured(cfg.SabnzbdUrl))
            {
                tasks.Add(ExecuteSabnzbdActionAsync(payload, ct));
            }
            if (IsConfigured(cfg.TransmissionUrl))
            {
                tasks.Add(ExecuteTransmissionActionAsync(payload, ct));
            }
            if (tasks.Count == 0)
            {
                return (false, 503, "No download client is configured.");
            }
            var results = await Task.WhenAll(tasks).ConfigureAwait(false);
            var anyOk = results.Any(r => r.Ok);
            var firstErr = results.FirstOrDefault(r => !r.Ok).Error;
            return (anyOk, anyOk ? 200 : 502, anyOk ? null : firstErr);
        }

        return await ExecuteQbtActionAsync(payload, ct).ConfigureAwait(false);
    }

    public async Task<(bool Ok, int StatusCode, string? Error)> ExecuteQbtActionAsync(QbtActionPayload payload, CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.QBittorrentUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, "qBittorrent is not configured.");
        }

        var action = (payload.Action ?? string.Empty).Trim();
        var hash = (payload.Hash ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(hash))
        {
            return (false, 400, "hash is required.");
        }

        string primaryEndpoint;
        string? fallbackEndpoint = null;
        switch (action)
        {
            case "stop":
            case "pause":
                primaryEndpoint = "/api/v2/torrents/stop";
                fallbackEndpoint = "/api/v2/torrents/pause";
                break;
            case "start":
            case "resume":
                primaryEndpoint = "/api/v2/torrents/start";
                fallbackEndpoint = "/api/v2/torrents/resume";
                break;
            case "topPrio":
                primaryEndpoint = "/api/v2/torrents/topPrio";
                break;
            case "reannounce":
                primaryEndpoint = "/api/v2/torrents/reannounce";
                break;
            default:
                return (false, 400, "Unsupported action. Allowed: stop, start, topPrio, reannounce.");
        }

        var form = new Dictionary<string, string> { ["hashes"] = hash };
        var (status, body) = await SendQbtPostAsync(cfg, primaryEndpoint, form, ct).ConfigureAwait(false);
        if (status == 404 && fallbackEndpoint != null)
        {
            (status, body) = await SendQbtPostAsync(cfg, fallbackEndpoint, form, ct).ConfigureAwait(false);
        }

        var ok = status >= 200 && status < 300;
        return (ok, status, ok ? null : (string.IsNullOrWhiteSpace(body) ? $"qBittorrent returned HTTP {status}" : body));
    }

    public async Task<JsonObject> TestConnectionsAsync(CancellationToken ct)
    {
        var cfg = GetConfig();

        var seerrTask = TestServiceAsync("Seerr", cfg.SeerrUrl, "/api/v1/status", cfg.SeerrApiKey, false, ct);
        var qbtTask = TestServiceAsync("qBittorrent", cfg.QBittorrentUrl, "/api/v2/app/version", null, true, ct);
        var sabTask = TestSabnzbdAsync(cfg, ct);
        var trTask = TestTransmissionAsync(cfg, ct);
        var radarrTask = TestServiceAsync("Radarr", cfg.RadarrUrl, "/api/v3/system/status", cfg.RadarrApiKey, false, ct);
        var sonarrTask = TestServiceAsync("Sonarr", cfg.SonarrUrl, "/api/v3/system/status", cfg.SonarrApiKey, false, ct);
        var storageTask = TestServiceAsync("Storage", cfg.StorageStatusUrl, string.Empty, null, false, ct);

        await Task.WhenAll(seerrTask, qbtTask, sabTask, trTask, radarrTask, sonarrTask, storageTask).ConfigureAwait(false);

        return new JsonObject
        {
            ["seerr"] = seerrTask.Result,
            ["qbittorrent"] = qbtTask.Result,
            ["sabnzbd"] = sabTask.Result,
            ["transmission"] = trTask.Result,
            ["radarr"] = radarrTask.Result,
            ["sonarr"] = sonarrTask.Result,
            ["storage"] = storageTask.Result
        };
    }

    private async Task<JsonObject> TestServiceAsync(
        string name,
        string rawUrl,
        string path,
        string? apiKey,
        bool isQbt,
        CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(rawUrl);
        if (!IsConfigured(baseUrl))
        {
            return new JsonObject
            {
                ["configured"] = false,
                ["ok"] = false,
                ["statusCode"] = 0,
                ["message"] = "Not configured (skipped)"
            };
        }

        try
        {
            if (isQbt)
            {
                var cfg = GetConfig();
                using var resp = await SendQbtGetAsync(cfg, path, ct).ConfigureAwait(false);
                var body = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                return new JsonObject
                {
                    ["configured"] = true,
                    ["ok"] = resp.IsSuccessStatusCode,
                    ["statusCode"] = (int)resp.StatusCode,
                    ["message"] = resp.IsSuccessStatusCode ? $"Connected ({body.Trim()})" : $"HTTP {(int)resp.StatusCode}: {resp.ReasonPhrase}"
                };
            }

            using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{path}");
            if (!string.IsNullOrWhiteSpace(apiKey))
            {
                AddApiKeyHeader(req, apiKey);
            }

            using var response = await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
            return new JsonObject
            {
                ["configured"] = true,
                ["ok"] = response.IsSuccessStatusCode,
                ["statusCode"] = (int)response.StatusCode,
                ["message"] = response.IsSuccessStatusCode ? $"{name} reachable (HTTP {(int)response.StatusCode})" : $"HTTP {(int)response.StatusCode}: {response.ReasonPhrase}"
            };
        }
        catch (Exception ex)
        {
            return new JsonObject
            {
                ["configured"] = true,
                ["ok"] = false,
                ["statusCode"] = 0,
                ["message"] = ex.Message
            };
        }
    }

    private async Task<JsonNode?> FetchQbtTorrentsAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        try
        {
            using var resp = await SendQbtGetAsync(cfg, "/api/v2/torrents/info?sort=added_on&reverse=true", ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                _logger.LogWarning("MediaHub qBittorrent returned HTTP {Status}", (int)resp.StatusCode);
                return new JsonArray();
            }

            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            return TryParseJson(text) as JsonArray ?? new JsonArray();
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub failed to fetch qBittorrent torrents");
            return new JsonArray();
        }
    }

    private async Task<JsonObject> TestSabnzbdAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(cfg.SabnzbdUrl);
        if (!IsConfigured(baseUrl))
        {
            return new JsonObject { ["configured"] = false, ["ok"] = false, ["statusCode"] = 0, ["message"] = "Not configured (skipped)" };
        }

        try
        {
            var url = $"{baseUrl}/api?mode=version&output=json&apikey={Uri.EscapeDataString(cfg.SabnzbdApiKey ?? string.Empty)}";
            using var resp = await CreateClient().GetAsync(url, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var node = TryParseJson(text);
            var ver = node?["version"]?.GetValue<string>();
            var ok = resp.IsSuccessStatusCode && !string.IsNullOrEmpty(ver);
            return new JsonObject
            {
                ["configured"] = true,
                ["ok"] = ok,
                ["statusCode"] = (int)resp.StatusCode,
                ["message"] = ok ? $"Connected (SABnzbd {ver})" : ExtractError(node, text, resp.ReasonPhrase)
            };
        }
        catch (Exception ex)
        {
            return new JsonObject { ["configured"] = true, ["ok"] = false, ["statusCode"] = 0, ["message"] = ex.Message };
        }
    }

    private async Task<JsonArray> FetchSabnzbdQueueAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(cfg.SabnzbdUrl);
        var list = new JsonArray();
        try
        {
            var url = $"{baseUrl}/api?mode=queue&output=json&apikey={Uri.EscapeDataString(cfg.SabnzbdApiKey ?? string.Empty)}";
            using var resp = await CreateClient().GetAsync(url, ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return list;
            }

            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var queue = TryParseJson(text)?["queue"] as JsonObject;
            if (queue == null)
            {
                return list;
            }

            double.TryParse(queue["kbpersec"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var kbps);
            var queueSpeedBps = (long)(kbps * 1024.0);
            var queuePaused = string.Equals(queue["paused"]?.ToString(), "true", StringComparison.OrdinalIgnoreCase);

            if (queue["slots"] is JsonArray slots)
            {
                var idx = 0;
                foreach (var s in slots)
                {
                    if (s is not JsonObject slot)
                    {
                        continue;
                    }

                    double.TryParse(slot["percentage"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var pct);
                    double.TryParse(slot["mb"]?.ToString(), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var mb);
                    var statusStr = slot["status"]?.GetValue<string>() ?? "Queued";
                    var isPaused = queuePaused || statusStr.Contains("Paused", StringComparison.OrdinalIgnoreCase);
                    var stateStr = isPaused ? "pausedDL" : (statusStr.Contains("Downloading", StringComparison.OrdinalIgnoreCase) ? "downloading" : "queuedDL");

                    list.Add(new JsonObject
                    {
                        ["client"] = "sabnzbd",
                        ["hash"] = slot["nzo_id"]?.GetValue<string>() ?? $"sab-{idx}",
                        ["name"] = slot["filename"]?.GetValue<string>() ?? "NZB Download",
                        ["progress"] = Math.Clamp(pct / 100.0, 0.0, 1.0),
                        ["dlspeed"] = idx == 0 && !isPaused ? queueSpeedBps : 0L,
                        ["eta"] = ParseHmsToSeconds(slot["timeleft"]?.GetValue<string>()),
                        ["state"] = stateStr,
                        ["size"] = (long)(mb * 1024.0 * 1024.0),
                        ["num_seeds"] = 0
                    });
                    idx++;
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub failed to fetch SABnzbd queue");
        }

        return list;
    }

    private async Task<(bool Ok, int StatusCode, string? Error)> ExecuteSabnzbdActionAsync(QbtActionPayload payload, CancellationToken ct)
    {
        var cfg = GetConfig();
        var baseUrl = NormalizeUrl(cfg.SabnzbdUrl);
        if (!IsConfigured(baseUrl))
        {
            return (false, 503, "SABnzbd is not configured.");
        }

        var action = (payload.Action ?? string.Empty).Trim().ToLowerInvariant();
        var hash = (payload.Hash ?? string.Empty).Trim();
        var key = Uri.EscapeDataString(cfg.SabnzbdApiKey ?? string.Empty);

        string url;
        if (string.Equals(hash, "all", StringComparison.OrdinalIgnoreCase))
        {
            var mode = (action == "stop" || action == "pause") ? "pause" : (action == "start" || action == "resume" ? "resume" : string.Empty);
            if (string.IsNullOrEmpty(mode))
            {
                return (false, 400, "Unsupported SABnzbd action.");
            }
            url = $"{baseUrl}/api?mode={mode}&output=json&apikey={key}";
        }
        else
        {
            var name = (action == "stop" || action == "pause") ? "pause" : (action == "start" || action == "resume" ? "resume" : string.Empty);
            if (string.IsNullOrEmpty(name))
            {
                return (false, 400, "Unsupported SABnzbd action.");
            }
            url = $"{baseUrl}/api?mode=queue&name={name}&value={Uri.EscapeDataString(hash)}&output=json&apikey={key}";
        }

        try
        {
            using var resp = await CreateClient().GetAsync(url, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            return (resp.IsSuccessStatusCode, (int)resp.StatusCode, resp.IsSuccessStatusCode ? null : text);
        }
        catch (Exception ex)
        {
            return (false, 502, ex.Message);
        }
    }

    private static string GetTransmissionRpcUrl(string rawUrl)
    {
        var u = NormalizeUrl(rawUrl);
        return u.EndsWith("/transmission/rpc", StringComparison.OrdinalIgnoreCase) ? u : $"{u}/transmission/rpc";
    }

    private async Task<(int StatusCode, JsonNode? Data, string Raw)> SendTransmissionRpcAsync(PluginConfiguration cfg, JsonObject rpcBody, CancellationToken ct)
    {
        var rpcUrl = GetTransmissionRpcUrl(cfg.TransmissionUrl);
        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, rpcUrl)
            {
                Content = new StringContent(rpcBody.ToJsonString(), Encoding.UTF8, "application/json")
            };
            if (!string.IsNullOrEmpty(_transmissionSessionId))
            {
                req.Headers.TryAddWithoutValidation("X-Transmission-Session-Id", _transmissionSessionId);
            }
            if (!string.IsNullOrWhiteSpace(cfg.TransmissionUsername) || !string.IsNullOrWhiteSpace(cfg.TransmissionPassword))
            {
                var creds = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{cfg.TransmissionUsername}:{cfg.TransmissionPassword}"));
                req.Headers.Authorization = new AuthenticationHeaderValue("Basic", creds);
            }

            using var resp = await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
            if (resp.StatusCode == HttpStatusCode.Conflict && resp.Headers.TryGetValues("X-Transmission-Session-Id", out var vals))
            {
                _transmissionSessionId = vals.FirstOrDefault();
                continue;
            }

            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            return ((int)resp.StatusCode, TryParseJson(text), text);
        }

        return (409, null, "Failed Transmission session handshake");
    }

    private async Task<JsonObject> TestTransmissionAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        if (!IsConfigured(cfg.TransmissionUrl))
        {
            return new JsonObject { ["configured"] = false, ["ok"] = false, ["statusCode"] = 0, ["message"] = "Not configured (skipped)" };
        }

        try
        {
            var (status, node, raw) = await SendTransmissionRpcAsync(cfg, new JsonObject { ["method"] = "session-get" }, ct).ConfigureAwait(false);
            var ok = status >= 200 && status < 300 && string.Equals(node?["result"]?.GetValue<string>(), "success", StringComparison.OrdinalIgnoreCase);
            var ver = node?["arguments"]?["version"]?.GetValue<string>() ?? string.Empty;
            return new JsonObject
            {
                ["configured"] = true,
                ["ok"] = ok,
                ["statusCode"] = status,
                ["message"] = ok ? $"Connected (Transmission {ver})".Trim() : ExtractError(node, raw, $"HTTP {status}")
            };
        }
        catch (Exception ex)
        {
            return new JsonObject { ["configured"] = true, ["ok"] = false, ["statusCode"] = 0, ["message"] = ex.Message };
        }
    }

    private async Task<JsonArray> FetchTransmissionTorrentsAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        var list = new JsonArray();
        try
        {
            var body = new JsonObject
            {
                ["method"] = "torrent-get",
                ["arguments"] = new JsonObject
                {
                    ["fields"] = new JsonArray { "id", "hashString", "name", "percentDone", "rateDownload", "eta", "status", "totalSize", "peersSendingToUs" }
                }
            };
            var (status, node, _) = await SendTransmissionRpcAsync(cfg, body, ct).ConfigureAwait(false);
            if (status < 200 || status >= 300 || node?["arguments"]?["torrents"] is not JsonArray torrents)
            {
                return list;
            }

            foreach (var t in torrents)
            {
                if (t is not JsonObject to)
                {
                    continue;
                }

                var trStatus = to["status"]?.GetValue<int?>() ?? 0;
                // Transmission status: 0=stopped, 1=check wait, 2=checking, 3=dl wait, 4=downloading, 5=seed wait, 6=seeding
                var stateStr = trStatus switch
                {
                    0 => "pausedDL",
                    1 or 2 => "checkingDL",
                    3 => "queuedDL",
                    4 => "downloading",
                    5 or 6 => "uploading",
                    _ => "unknown"
                };

                list.Add(new JsonObject
                {
                    ["client"] = "transmission",
                    ["hash"] = to["id"]?.ToString() ?? to["hashString"]?.GetValue<string>() ?? string.Empty,
                    ["name"] = to["name"]?.GetValue<string>() ?? "Torrent",
                    ["progress"] = to["percentDone"]?.GetValue<double?>() ?? 0.0,
                    ["dlspeed"] = to["rateDownload"]?.GetValue<long?>() ?? 0L,
                    ["eta"] = to["eta"]?.GetValue<long?>() ?? -1L,
                    ["state"] = stateStr,
                    ["size"] = to["totalSize"]?.GetValue<long?>() ?? 0L,
                    ["num_seeds"] = to["peersSendingToUs"]?.GetValue<int?>() ?? 0
                });
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub failed to fetch Transmission torrents");
        }

        return list;
    }

    private async Task<(bool Ok, int StatusCode, string? Error)> ExecuteTransmissionActionAsync(QbtActionPayload payload, CancellationToken ct)
    {
        var cfg = GetConfig();
        if (!IsConfigured(cfg.TransmissionUrl))
        {
            return (false, 503, "Transmission is not configured.");
        }

        var action = (payload.Action ?? string.Empty).Trim().ToLowerInvariant();
        var method = (action == "stop" || action == "pause")
            ? "torrent-stop"
            : (action == "start" || action == "resume" ? "torrent-start" : string.Empty);

        if (string.IsNullOrEmpty(method))
        {
            return (false, 400, "Unsupported Transmission action.");
        }

        var args = new JsonObject();
        var hash = (payload.Hash ?? string.Empty).Trim();
        if (!string.Equals(hash, "all", StringComparison.OrdinalIgnoreCase))
        {
            if (int.TryParse(hash, out var idNum))
            {
                args["ids"] = new JsonArray { idNum };
            }
            else
            {
                args["ids"] = new JsonArray { hash };
            }
        }

        try
        {
            var (status, node, raw) = await SendTransmissionRpcAsync(cfg, new JsonObject { ["method"] = method, ["arguments"] = args }, ct).ConfigureAwait(false);
            var ok = status >= 200 && status < 300 && string.Equals(node?["result"]?.GetValue<string>(), "success", StringComparison.OrdinalIgnoreCase);
            return (ok, status, ok ? null : ExtractError(node, raw, $"HTTP {status}"));
        }
        catch (Exception ex)
        {
            return (false, 502, ex.Message);
        }
    }

    private static long ParseHmsToSeconds(string? hms)
    {
        if (string.IsNullOrWhiteSpace(hms))
        {
            return -1;
        }

        var parts = hms.Trim().Split(':');
        if (parts.Length == 3
            && long.TryParse(parts[0], out var h)
            && long.TryParse(parts[1], out var m)
            && long.TryParse(parts[2], out var s))
        {
            return (h * 3600) + (m * 60) + s;
        }

        return -1;
    }

    private async Task<JsonNode?> FetchSeerrRequestsEnrichedAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(cfg.SeerrUrl);
        try
        {
            var (_, status, node, _) = await SendSeerrGetAsync(baseUrl, cfg.SeerrApiKey, "/api/v1/request?take=15&skip=0&sort=added", ct).ConfigureAwait(false);
            if (status < 200 || status >= 300 || node?["results"] is not JsonArray results)
            {
                return new JsonArray();
            }

            var detailCache = new Dictionary<string, JsonObject?>();
            var enrichTasks = new List<Task>();

            foreach (var r in results)
            {
                var media = r?["media"] as JsonObject;
                if (media == null)
                {
                    continue;
                }

                var tmdbId = media["tmdbId"]?.GetValue<int?>();
                var mediaType = media["mediaType"]?.GetValue<string>()?.ToLowerInvariant();
                if (!tmdbId.HasValue || (mediaType != "movie" && mediaType != "tv"))
                {
                    continue;
                }

                var key = $"{mediaType}:{tmdbId.Value}";
                if (!detailCache.ContainsKey(key))
                {
                    detailCache[key] = null;
                }
            }

            // Bounded enrichment for unique items
            using var sem = new SemaphoreSlim(4, 4);
            foreach (var key in detailCache.Keys.ToList())
            {
                var parts = key.Split(':');
                var mediaType = parts[0];
                var tmdbId = parts[1];
                enrichTasks.Add(Task.Run(async () =>
                {
                    await sem.WaitAsync(ct).ConfigureAwait(false);
                    try
                    {
                        var (_, s, d, _) = await SendSeerrGetAsync(baseUrl, cfg.SeerrApiKey, $"/api/v1/{mediaType}/{tmdbId}", ct).ConfigureAwait(false);
                        if (s >= 200 && s < 300 && d is JsonObject dobj)
                        {
                            lock (detailCache)
                            {
                                detailCache[key] = dobj;
                            }
                        }
                    }
                    finally
                    {
                        sem.Release();
                    }
                }, ct));
            }

            await Task.WhenAll(enrichTasks).ConfigureAwait(false);

            var enriched = new JsonArray();
            foreach (var r in results)
            {
                if (r is not JsonObject ro)
                {
                    continue;
                }

                var clone = ro.DeepClone().AsObject();
                var media = clone["media"] as JsonObject;
                var tmdbId = media?["tmdbId"]?.GetValue<int?>();
                var mediaType = media?["mediaType"]?.GetValue<string>()?.ToLowerInvariant();
                var key = $"{mediaType}:{tmdbId}";

                if (tmdbId.HasValue && detailCache.TryGetValue(key, out var det) && det != null)
                {
                    var title = det["title"]?.GetValue<string>()
                        ?? det["name"]?.GetValue<string>()
                        ?? det["originalTitle"]?.GetValue<string>()
                        ?? det["originalName"]?.GetValue<string>();
                    var posterPath = det["posterPath"]?.GetValue<string>();
                    var yearSrc = det["releaseDate"]?.GetValue<string>() ?? det["firstAirDate"]?.GetValue<string>();

                    if (!string.IsNullOrEmpty(title))
                    {
                        clone["title"] = title;
                    }

                    if (!string.IsNullOrEmpty(posterPath))
                    {
                        clone["posterPath"] = posterPath;
                    }

                    if (!string.IsNullOrEmpty(yearSrc) && yearSrc.Length >= 4)
                    {
                        clone["year"] = yearSrc[..4];
                    }
                }

                enriched.Add(clone);
            }

            return enriched;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub failed to fetch Seerr requests");
            return new JsonArray();
        }
    }

    private async Task<JsonNode?> FetchStorageStatusAsync(PluginConfiguration cfg, CancellationToken ct)
    {
        var url = NormalizeUrl(cfg.StorageStatusUrl);
        if (!IsConfigured(url))
        {
            return null;
        }

        try
        {
            using var resp = await CreateClient().GetAsync(url, ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return new JsonObject { ["error"] = $"HTTP {(int)resp.StatusCode}" };
            }

            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            return TryParseJson(text) ?? new JsonObject { ["raw"] = text };
        }
        catch (Exception ex)
        {
            return new JsonObject { ["error"] = ex.Message };
        }
    }

    private static JsonObject GetLocalDiskInfo()
    {
        try
        {
            DriveInfo? chosen = null;
            var preferredPaths = new[] { "/data", "/media", "/config", "/" };
            var allDrives = DriveInfo.GetDrives().Where(d => d.IsReady).ToList();

            foreach (var pref in preferredPaths)
            {
                if (Directory.Exists(pref))
                {
                    try
                    {
                        var info = new DriveInfo(pref);
                        if (info.IsReady && info.TotalSize > 0)
                        {
                            chosen = info;
                            break;
                        }
                    }
                    catch
                    {
                        // Ignore and try next mount path
                    }
                }
            }

            chosen ??= allDrives
                .Where(d => d.DriveType == DriveType.Fixed && d.TotalSize > 0)
                .OrderByDescending(d => d.TotalSize)
                .FirstOrDefault();

            if (chosen == null)
            {
                return new JsonObject { ["available"] = false };
            }

            var total = chosen.TotalSize;
            var free = chosen.AvailableFreeSpace;
            var used = Math.Max(0, total - free);
            var pct = total > 0 ? Math.Round((double)used / total * 100.0, 1) : 0.0;

            return new JsonObject
            {
                ["available"] = true,
                ["mount"] = chosen.Name,
                ["driveFormat"] = chosen.DriveFormat,
                ["totalBytes"] = total,
                ["usedBytes"] = used,
                ["freeBytes"] = free,
                ["usedPercent"] = pct
            };
        }
        catch (Exception ex)
        {
            return new JsonObject
            {
                ["available"] = false,
                ["error"] = ex.Message
            };
        }
    }

    private async Task<(bool Configured, int StatusCode, JsonNode? Data, string? Error)> SendSeerrGetAsync(
        string baseUrl,
        string apiKey,
        string path,
        CancellationToken ct)
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{path}");
            AddApiKeyHeader(req, apiKey);
            using var resp = await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var node = TryParseJson(text);
            return (true, (int)resp.StatusCode, node, resp.IsSuccessStatusCode ? null : ExtractError(node, text, resp.ReasonPhrase));
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub Seerr GET failed for {Path}", path);
            return (true, 502, null, ex.Message);
        }
    }

    private async Task<HttpResponseMessage> SendQbtGetAsync(PluginConfiguration cfg, string path, CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(cfg.QBittorrentUrl);
        var cookie = await GetQbtCookieAsync(cfg, false, ct).ConfigureAwait(false);

        var resp = await SendQbtRawGetAsync(baseUrl, path, cookie, ct).ConfigureAwait(false);
        if (resp.StatusCode == HttpStatusCode.Forbidden && HasQbtCredentials(cfg))
        {
            resp.Dispose();
            cookie = await GetQbtCookieAsync(cfg, true, ct).ConfigureAwait(false);
            resp = await SendQbtRawGetAsync(baseUrl, path, cookie, ct).ConfigureAwait(false);
        }

        return resp;
    }

    private async Task<HttpResponseMessage> SendQbtRawGetAsync(string baseUrl, string path, string? cookie, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{path}");
        if (!string.IsNullOrEmpty(cookie))
        {
            req.Headers.TryAddWithoutValidation("Cookie", cookie);
        }

        return await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
    }

    private async Task<(int StatusCode, string Body)> SendQbtPostAsync(
        PluginConfiguration cfg,
        string path,
        Dictionary<string, string> form,
        CancellationToken ct)
    {
        var baseUrl = NormalizeUrl(cfg.QBittorrentUrl);
        try
        {
            var cookie = await GetQbtCookieAsync(cfg, false, ct).ConfigureAwait(false);
            var (status, body) = await SendQbtRawPostAsync(baseUrl, path, form, cookie, ct).ConfigureAwait(false);
            if (status == 403 && HasQbtCredentials(cfg))
            {
                cookie = await GetQbtCookieAsync(cfg, true, ct).ConfigureAwait(false);
                (status, body) = await SendQbtRawPostAsync(baseUrl, path, form, cookie, ct).ConfigureAwait(false);
            }

            return (status, body);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub qBittorrent POST failed for {Path}", path);
            return (502, ex.Message);
        }
    }

    private async Task<(int StatusCode, string Body)> SendQbtRawPostAsync(
        string baseUrl,
        string path,
        Dictionary<string, string> form,
        string? cookie,
        CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}{path}")
        {
            Content = new FormUrlEncodedContent(form)
        };
        if (!string.IsNullOrEmpty(cookie))
        {
            req.Headers.TryAddWithoutValidation("Cookie", cookie);
        }

        using var resp = await CreateClient().SendAsync(req, ct).ConfigureAwait(false);
        var body = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        return ((int)resp.StatusCode, body);
    }

    private static bool HasQbtCredentials(PluginConfiguration cfg)
        => !string.IsNullOrWhiteSpace(cfg.QBittorrentUsername) || !string.IsNullOrWhiteSpace(cfg.QBittorrentPassword);

    private async Task<string?> GetQbtCookieAsync(PluginConfiguration cfg, bool forceRefresh, CancellationToken ct)
    {
        if (!HasQbtCredentials(cfg))
        {
            return null;
        }

        var baseUrl = NormalizeUrl(cfg.QBittorrentUrl);
        var key = $"{baseUrl}|{cfg.QBittorrentUsername}|{cfg.QBittorrentPassword}";

        if (!forceRefresh && _qbtCookie != null && _qbtCookieKey == key)
        {
            return _qbtCookie;
        }

        await _qbtAuthLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (!forceRefresh && _qbtCookie != null && _qbtCookieKey == key)
            {
                return _qbtCookie;
            }

            using var loginReq = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/v2/auth/login")
            {
                Content = new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["username"] = cfg.QBittorrentUsername,
                    ["password"] = cfg.QBittorrentPassword
                })
            };
            loginReq.Headers.TryAddWithoutValidation("Referer", baseUrl);

            using var loginResp = await CreateClient().SendAsync(loginReq, ct).ConfigureAwait(false);
            if (!loginResp.IsSuccessStatusCode)
            {
                _logger.LogWarning("MediaHub qBittorrent login returned HTTP {Status}", (int)loginResp.StatusCode);
                return null;
            }

            if (loginResp.Headers.TryGetValues("Set-Cookie", out var setCookies))
            {
                foreach (var c in setCookies)
                {
                    var sidPart = c.Split(';')[0].Trim();
                    if (sidPart.StartsWith("SID=", StringComparison.OrdinalIgnoreCase))
                    {
                        _qbtCookie = sidPart;
                        _qbtCookieKey = key;
                        return _qbtCookie;
                    }
                }
            }

            return null;
        }
        finally
        {
            _qbtAuthLock.Release();
        }
    }

    private static void AddApiKeyHeader(HttpRequestMessage req, string? apiKey)
    {
        if (!string.IsNullOrWhiteSpace(apiKey))
        {
            req.Headers.TryAddWithoutValidation("X-Api-Key", apiKey.Trim());
        }
    }

    private static JsonNode? TryParseJson(string? text)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(text);
        }
        catch
        {
            return null;
        }
    }

    private static string ExtractError(JsonNode? node, string rawText, string? reasonPhrase)
    {
        var msg = node?["message"]?.GetValue<string>()
            ?? node?["error"]?.GetValue<string>();
        if (!string.IsNullOrWhiteSpace(msg))
        {
            return msg;
        }

        if (!string.IsNullOrWhiteSpace(rawText) && rawText.Length <= 240)
        {
            return rawText;
        }

        return reasonPhrase ?? "Upstream request failed";
    }
}
