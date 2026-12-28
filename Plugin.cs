using Jellyfin.Plugin.MediaHub.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.MediaHub;

/// <summary>
/// Media Hub Jellyfin plugin entry point.
/// </summary>
public class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public const string PluginGuidString = "e4b7c2d1-9a3f-4c8e-b120-7f6a5d4c3b21";

    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        Instance = this;
    }

    public static Plugin? Instance { get; private set; }

    public override string Name => "Media Hub";

    public override Guid Id => Guid.Parse(PluginGuidString);

    public override string Description =>
        "Unified Seerr requesting, qBittorrent queue controls, Radarr/Sonarr force-search, and storage health inside Jellyfin Web and Jellyfin Media Player.";

    public IEnumerable<PluginPageInfo> GetPages()
    {
        yield return new PluginPageInfo
        {
            Name = "MediaHub",
            EmbeddedResourcePath = $"{GetType().Namespace}.Configuration.configPage.html"
        };
    }
}
