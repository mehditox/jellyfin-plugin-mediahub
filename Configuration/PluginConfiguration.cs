using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.MediaHub.Configuration;

/// <summary>
/// Configuration for the Media Hub plugin.
/// Leave any service URL blank to disable that integration gracefully.
/// </summary>
public class PluginConfiguration : BasePluginConfiguration
{
    public string SeerrUrl { get; set; } = string.Empty;

    public string SeerrApiKey { get; set; } = string.Empty;

    public string QBittorrentUrl { get; set; } = string.Empty;

    public string QBittorrentUsername { get; set; } = string.Empty;

    public string QBittorrentPassword { get; set; } = string.Empty;

    public string SabnzbdUrl { get; set; } = string.Empty;

    public string SabnzbdApiKey { get; set; } = string.Empty;

    public string TransmissionUrl { get; set; } = string.Empty;

    public string TransmissionUsername { get; set; } = string.Empty;

    public string TransmissionPassword { get; set; } = string.Empty;

    public string RadarrUrl { get; set; } = string.Empty;

    public string RadarrApiKey { get; set; } = string.Empty;

    public string SonarrUrl { get; set; } = string.Empty;

    public string SonarrApiKey { get; set; } = string.Empty;

    public string StorageStatusUrl { get; set; } = string.Empty;

    public bool AdminOnly { get; set; } = true;

    public bool EnableHeaderButton { get; set; } = true;

    public bool EnableDirectIndexHtmlInjection { get; set; } = true;

    public bool EnableInlineSearchIntegration { get; set; } = true;
}
