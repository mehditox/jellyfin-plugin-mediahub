using System.Reflection;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Common.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.MediaHub.Services;

/// <summary>
/// Automatically injects the Media Hub client loader using a 3-tier fallback chain:
/// 1) JavaScript Injector plugin (reflection, no hard dependency)
/// 2) File Transformation plugin (in-memory index.html patch, no hard dependency)
/// 3) Direct index.html injection (optional fallback when web root is writable)
/// </summary>
public sealed class JavaScriptInjectorRegistrationService : IHostedService
{
    private const string ScriptId = "media-hub-loader";
    private const string ScriptName = "Media Hub Loader";
    private const string MarkerStart = "<!-- MediaHub-Plugin-Start -->";
    private const string MarkerEnd = "<!-- MediaHub-Plugin-End -->";
    private static readonly Regex MarkerBlockRegex = new(
        @"\s*<!-- MediaHub-Plugin-Start -->[\s\S]*?<!-- MediaHub-Plugin-End -->\s*",
        RegexOptions.Compiled);

    private readonly IServiceProvider _serviceProvider;
    private readonly IApplicationPaths _applicationPaths;
    private readonly ILogger<JavaScriptInjectorRegistrationService> _logger;

    public JavaScriptInjectorRegistrationService(
        IServiceProvider serviceProvider,
        IApplicationPaths applicationPaths,
        ILogger<JavaScriptInjectorRegistrationService> logger)
    {
        _serviceProvider = serviceProvider;
        _applicationPaths = applicationPaths;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(2), cancellationToken).ConfigureAwait(false);
                ConfigureClientInjection();
            }
            catch (OperationCanceledException)
            {
                // Ignore shutdown cancellation.
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "MediaHub: failed to configure client script injection");
            }
        }, cancellationToken);

        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    /// <summary>
    /// Callback invoked by the File Transformation plugin via reflection when serving index.html.
    /// </summary>
    public static string TransformIndexHtml(object payload)
    {
        var contentsProp = payload.GetType().GetProperty("Contents", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
        var html = contentsProp?.GetValue(payload) as string ?? string.Empty;
        if (string.IsNullOrEmpty(html) || html.Contains("MediaHub/client.js", StringComparison.OrdinalIgnoreCase))
        {
            return html;
        }

        const string tag = "<script defer src=\"MediaHub/client.js\"></script>";
        var idx = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
        return idx >= 0 ? html.Insert(idx, tag) : html + tag;
    }

    private void ConfigureClientInjection()
    {
        if (TryRegisterWithJavaScriptInjector())
        {
            TryRemoveDirectIndexHtmlInjection();
            return;
        }

        if (TryRegisterWithFileTransformation())
        {
            TryRemoveDirectIndexHtmlInjection();
            return;
        }

        var allowDirect = Plugin.Instance?.Configuration.EnableDirectIndexHtmlInjection ?? true;
        if (allowDirect)
        {
            if (TryDirectIndexHtmlInjection())
            {
                return;
            }
        }
        else
        {
            TryRemoveDirectIndexHtmlInjection();
        }

        _logger.LogInformation(
            "MediaHub: no injection plugin detected and direct index.html injection unavailable or disabled. " +
            "Install JavaScript Injector or File Transformation, or include <script defer src=\"MediaHub/client.js\"></script>.");
    }

    private bool TryRegisterWithJavaScriptInjector()
    {
        var pluginAsm = AppDomain.CurrentDomain.GetAssemblies()
            .FirstOrDefault(a => string.Equals(a.GetName().Name, "Jellyfin.Plugin.JavaScriptInjector", StringComparison.OrdinalIgnoreCase));

        if (pluginAsm == null)
        {
            return false;
        }

        var loaderScript = BuildLoaderScript();
        var version = typeof(Plugin).Assembly.GetName().Version?.ToString() ?? "1.0.0.0";

        var payloadType = pluginAsm.GetTypes()
            .FirstOrDefault(t => t.Name == "JavaScriptRegistrationPayload");
        var regServiceType = pluginAsm.GetTypes()
            .FirstOrDefault(t => t.Name == "JavaScriptRegistrationService");

        if (regServiceType != null && payloadType != null)
        {
            var regService = ResolveRegistrationService(pluginAsm, regServiceType);
            if (regService != null)
            {
                var registerMethod = regServiceType.GetMethod("RegisterScript", BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static);
                if (registerMethod != null)
                {
                    var parms = registerMethod.GetParameters();
                    if (parms.Length == 1 && parms[0].ParameterType == payloadType)
                    {
                        var payload = Activator.CreateInstance(payloadType);
                        if (payload != null)
                        {
                            SetProp(payload, "Id", ScriptId);
                            SetProp(payload, "Name", ScriptName);
                            SetProp(payload, "Script", loaderScript);
                            SetProp(payload, "Enabled", true);
                            SetProp(payload, "RequiresAuthentication", true);
                            SetProp(payload, "Module", false);
                            SetProp(payload, "PluginId", Plugin.PluginGuidString);
                            SetProp(payload, "PluginName", "Media Hub");
                            SetProp(payload, "PluginVersion", version);

                            registerMethod.Invoke(registerMethod.IsStatic ? null : regService, new[] { payload });
                            _logger.LogInformation("MediaHub: registered loader script with JavaScript Injector via JavaScriptRegistrationService");
                            return true;
                        }
                    }
                }
            }
        }

        var ifaceType = pluginAsm.GetTypes()
            .FirstOrDefault(t => t.Name == "PluginInterface");
        if (ifaceType != null)
        {
            var m = ifaceType.GetMethod("RegisterScript", BindingFlags.Public | BindingFlags.Static);
            if (m != null)
            {
                var pType = m.GetParameters().FirstOrDefault()?.ParameterType;
                if (pType != null && pType.FullName == typeof(JsonObject).FullName)
                {
                    var obj = new JsonObject
                    {
                        ["id"] = ScriptId,
                        ["name"] = ScriptName,
                        ["script"] = loaderScript,
                        ["enabled"] = true,
                        ["requiresAuthentication"] = true,
                        ["module"] = false,
                        ["pluginId"] = Plugin.PluginGuidString,
                        ["pluginName"] = "Media Hub",
                        ["pluginVersion"] = version
                    };
                    m.Invoke(null, new object[] { obj });
                    _logger.LogInformation("MediaHub: registered loader script with JavaScript Injector via PluginInterface");
                    return true;
                }

                if (pType != null && pType.FullName == "Newtonsoft.Json.Linq.JObject")
                {
                    var parseMethod = pType.GetMethod("Parse", new[] { typeof(string) });
                    if (parseMethod != null)
                    {
                        var json = System.Text.Json.JsonSerializer.Serialize(new
                        {
                            id = ScriptId,
                            name = ScriptName,
                            script = loaderScript,
                            enabled = true,
                            requiresAuthentication = true,
                            module = false,
                            pluginId = Plugin.PluginGuidString,
                            pluginName = "Media Hub",
                            pluginVersion = version
                        });
                        var jObj = parseMethod.Invoke(null, new object[] { json });
                        if (jObj != null)
                        {
                            m.Invoke(null, new[] { jObj });
                            _logger.LogInformation("MediaHub: registered loader script with JavaScript Injector via JObject");
                            return true;
                        }
                    }
                }
            }
        }

        _logger.LogWarning("MediaHub: JavaScript Injector detected, but registration signature did not match");
        return false;
    }

    private bool TryRegisterWithFileTransformation()
    {
        var ftAsm = AppDomain.CurrentDomain.GetAssemblies()
            .FirstOrDefault(a => string.Equals(a.GetName().Name, "Jellyfin.Plugin.FileTransformation", StringComparison.OrdinalIgnoreCase));

        if (ftAsm == null)
        {
            return false;
        }

        try
        {
            var ifaceType = ftAsm.GetTypes().FirstOrDefault(t => t.Name == "PluginInterface");
            var registerMethod = ifaceType?.GetMethod("RegisterTransformation", BindingFlags.Public | BindingFlags.Static);
            if (registerMethod == null)
            {
                return false;
            }

            var paramType = registerMethod.GetParameters().FirstOrDefault()?.ParameterType;
            if (paramType == null)
            {
                return false;
            }

            var callbackAssembly = typeof(JavaScriptInjectorRegistrationService).Assembly.FullName ?? "Jellyfin.Plugin.MediaHub";
            var callbackClass = typeof(JavaScriptInjectorRegistrationService).FullName ?? "Jellyfin.Plugin.MediaHub.Services.JavaScriptInjectorRegistrationService";
            var payloadJson = System.Text.Json.JsonSerializer.Serialize(new
            {
                id = Plugin.PluginGuidString,
                fileNamePattern = "index.html",
                callbackAssembly,
                callbackClass,
                callbackMethod = nameof(TransformIndexHtml)
            });

            object? arg = null;
            if (paramType.FullName == "Newtonsoft.Json.Linq.JObject")
            {
                arg = paramType.GetMethod("Parse", new[] { typeof(string) })?.Invoke(null, new object[] { payloadJson });
            }
            else if (paramType == typeof(JsonObject))
            {
                arg = JsonNode.Parse(payloadJson) as JsonObject;
            }

            if (arg == null)
            {
                return false;
            }

            registerMethod.Invoke(null, new[] { arg });
            _logger.LogInformation("MediaHub: registered index.html transform with File Transformation plugin");
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "MediaHub: File Transformation registration failed; falling back");
            return false;
        }
    }

    private bool TryDirectIndexHtmlInjection()
    {
        var indexPath = Path.Combine(_applicationPaths.WebPath, "index.html");
        if (!File.Exists(indexPath))
        {
            return false;
        }

        try
        {
            var html = File.ReadAllText(indexPath);
            var snippet = $"\n{MarkerStart}\n<script defer src=\"MediaHub/client.js\"></script>\n{MarkerEnd}\n";

            if (html.Contains(MarkerStart, StringComparison.Ordinal))
            {
                _logger.LogInformation("MediaHub: direct index.html script tag already present at {Path}", indexPath);
                return true;
            }

            var bodyIdx = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
            if (bodyIdx < 0)
            {
                return false;
            }

            var updated = html.Insert(bodyIdx, snippet);
            File.WriteAllText(indexPath, updated);
            _logger.LogInformation("MediaHub: injected client script directly into {Path}", indexPath);
            return true;
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException)
        {
            _logger.LogInformation("MediaHub: web root {Path} is read-only; skipping direct index.html injection ({Reason})", indexPath, ex.Message);
            return false;
        }
    }

    private void TryRemoveDirectIndexHtmlInjection()
    {
        var indexPath = Path.Combine(_applicationPaths.WebPath, "index.html");
        if (!File.Exists(indexPath))
        {
            return;
        }

        try
        {
            var html = File.ReadAllText(indexPath);
            if (!html.Contains(MarkerStart, StringComparison.Ordinal))
            {
                return;
            }

            var cleaned = MarkerBlockRegex.Replace(html, "\n");
            File.WriteAllText(indexPath, cleaned);
            _logger.LogInformation("MediaHub: removed previous direct index.html injection from {Path}", indexPath);
        }
        catch
        {
            // Ignore read-only web root during cleanup.
        }
    }

    private object? ResolveRegistrationService(Assembly pluginAsm, Type regServiceType)
    {
        var fromDi = _serviceProvider.GetService(regServiceType);
        if (fromDi != null)
        {
            return fromDi;
        }

        var staticInstance = regServiceType.GetProperty("Instance", BindingFlags.Public | BindingFlags.Static)?.GetValue(null);
        if (staticInstance != null)
        {
            return staticInstance;
        }

        var jsPluginType = pluginAsm.GetTypes().FirstOrDefault(t => t.Name == "Plugin");
        var jsPluginInstance = jsPluginType?.GetProperty("Instance", BindingFlags.Public | BindingFlags.Static)?.GetValue(null);
        if (jsPluginInstance != null)
        {
            foreach (var prop in jsPluginType!.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (regServiceType.IsAssignableFrom(prop.PropertyType))
                {
                    var val = prop.GetValue(jsPluginInstance);
                    if (val != null)
                    {
                        return val;
                    }
                }
            }
        }

        try
        {
            return Microsoft.Extensions.DependencyInjection.ActivatorUtilities.CreateInstance(_serviceProvider, regServiceType);
        }
        catch
        {
            return null;
        }
    }

    private static void SetProp(object target, string propName, object value)
    {
        var prop = target.GetType().GetProperty(propName, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
        if (prop != null && prop.CanWrite)
        {
            if (prop.PropertyType.IsInstanceOfType(value))
            {
                prop.SetValue(target, value);
            }
            else if (prop.PropertyType == typeof(Guid) && value is string s && Guid.TryParse(s, out var g))
            {
                prop.SetValue(target, g);
            }
        }
    }

    private static string BuildLoaderScript()
    {
        return """
(function () {
  if (window.__mediaHubPluginLoaderRan) return;
  window.__mediaHubPluginLoaderRan = true;
  function loadClient() {
    var src = "MediaHub/client.js";
    try {
      if (window.ApiClient && typeof window.ApiClient.getUrl === "function") {
        src = window.ApiClient.getUrl("MediaHub/client.js");
      }
    } catch (e) {}
    if (document.getElementById("mediahub-plugin-client-js")) return;
    var s = document.createElement("script");
    s.id = "mediahub-plugin-client-js";
    s.src = src + (src.indexOf("?") === -1 ? "?v=" : "&v=") + Date.now();
    s.defer = true;
    (document.head || document.documentElement).appendChild(s);
    console.log("[MediaHub] Loader injected " + s.src);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadClient, { once: true });
  } else {
    loadClient();
  }
})();
""";
    }
}
