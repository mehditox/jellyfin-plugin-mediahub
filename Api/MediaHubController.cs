using System.Reflection;
using System.Text.Json.Nodes;
using Jellyfin.Plugin.MediaHub.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.MediaHub.Api;

/// <summary>
/// Same-origin ASP.NET Core proxy controller for the Media Hub plugin.
/// </summary>
[ApiController]
[Route("MediaHub")]
public sealed class MediaHubController : ControllerBase
{
    private readonly MediaHubService _service;

    public MediaHubController(MediaHubService service)
    {
        _service = service;
    }

    /// <summary>
    /// Serves the embedded Chromium 87-compatible client UI script.
    /// </summary>
    [HttpGet("client.js")]
    [AllowAnonymous]
    [Produces("application/javascript")]
    public IActionResult GetClientScript()
    {
        var assembly = Assembly.GetExecutingAssembly();
        const string resourceName = "Jellyfin.Plugin.MediaHub.Web.mediahub.js";
        var stream = assembly.GetManifestResourceStream(resourceName);
        if (stream == null)
        {
            return NotFound("Embedded mediahub.js resource not found.");
        }

        Response.Headers.CacheControl = "no-cache, no-store, must-revalidate";
        return File(stream, "application/javascript; charset=utf-8");
    }

    /// <summary>
    /// Returns safe boolean feature flags only — never secrets or URLs.
    /// </summary>
    [HttpGet("ui-config")]
    [Authorize]
    public IActionResult GetUiConfig()
    {
        return Ok(_service.GetUiConfig());
    }

    [HttpGet("overview")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> GetOverview(CancellationToken cancellationToken)
    {
        var data = await _service.GetOverviewAsync(cancellationToken).ConfigureAwait(false);
        return Ok(data);
    }

    [HttpGet("trending")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> GetTrending(CancellationToken cancellationToken)
    {
        var (configured, statusCode, data, error) = await _service.GetTrendingAsync(cancellationToken).ConfigureAwait(false);
        if (!configured)
        {
            return StatusCode(503, new { configured = false, error });
        }

        return StatusCode(statusCode, error != null && data == null ? new { error } : data);
    }

    [HttpGet("search")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> Search([FromQuery] string q = "", CancellationToken cancellationToken = default)
    {
        var (configured, statusCode, data, error) = await _service.SearchAsync(q, cancellationToken).ConfigureAwait(false);
        if (!configured)
        {
            return StatusCode(503, new { configured = false, error });
        }

        return StatusCode(statusCode, error != null && data == null ? new { error } : data);
    }

    [HttpGet("tv/{tmdbId:int}")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> GetTvDetails(int tmdbId, CancellationToken cancellationToken)
    {
        var (configured, statusCode, data, error) = await _service.GetTvDetailsAsync(tmdbId, cancellationToken).ConfigureAwait(false);
        if (!configured)
        {
            return StatusCode(503, new { configured = false, error });
        }

        return StatusCode(statusCode, error != null && data == null ? new { error } : data);
    }

    [HttpPost("request")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> CreateRequest([FromBody] MediaRequestPayload payload, CancellationToken cancellationToken)
    {
        var (configured, statusCode, data, error) = await _service.CreateRequestAsync(payload, cancellationToken).ConfigureAwait(false);
        if (!configured)
        {
            return StatusCode(503, new { configured = false, error });
        }

        if (statusCode >= 200 && statusCode < 300)
        {
            return StatusCode(statusCode, data ?? new JsonObject { ["ok"] = true });
        }

        return StatusCode(statusCode, new { error = error ?? "Request failed", details = data });
    }

    [HttpPost("force-search")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> ForceSearch([FromBody] ForceSearchPayload payload, CancellationToken cancellationToken)
    {
        var (ok, statusCode, data, error) = await _service.ForceSearchAsync(payload, cancellationToken).ConfigureAwait(false);
        if (ok)
        {
            return StatusCode(statusCode, data ?? new JsonObject { ["ok"] = true });
        }

        return StatusCode(statusCode, new { error = error ?? "Force search failed", details = data });
    }

    [HttpPost("qbt/action")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> QbtAction([FromBody] QbtActionPayload payload, CancellationToken cancellationToken)
    {
        var (ok, statusCode, error) = await _service.ExecuteQbtActionAsync(payload, cancellationToken).ConfigureAwait(false);
        if (ok)
        {
            return Ok(new { ok = true, action = payload.Action, hash = payload.Hash });
        }

        return StatusCode(statusCode, new { ok = false, error = error ?? "Action failed" });
    }

    [HttpPost("test")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<IActionResult> TestConnections(CancellationToken cancellationToken)
    {
        var results = await _service.TestConnectionsAsync(cancellationToken).ConfigureAwait(false);
        return Ok(results);
    }
}
