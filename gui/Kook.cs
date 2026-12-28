using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace KookHook;

/// <summary>A located KOOK desktop installation.</summary>
public sealed record KookInstall(
    string Root,
    string AppDir,
    string Version,
    string AsarPath,
    string UnpackedDir)
{
    public string BackupPath => AsarPath + ".kookhook.bak";
}

public static class KookLocator
{
    public static readonly string[] SupportedVersions = { "0.114.3", "0.114.4" };

    /// <summary>Install roots reported by the uninstall registry keys.</summary>
    private static IEnumerable<string> RegistryRoots()
    {
        string[] keys =
        {
            @"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\KOOK",
            @"HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\KOOK",
            @"HKLM\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\KOOK",
        };

        foreach (var key in keys)
        {
            string? value = null;
            try
            {
                using var baseKey = key.StartsWith("HKCU", StringComparison.OrdinalIgnoreCase)
                    ? Registry.CurrentUser
                    : Registry.LocalMachine;
                var sub = key[(key.IndexOf('\\') + 1)..];
                using var k = baseKey.OpenSubKey(sub);
                value = k?.GetValue("InstallLocation") as string;
            }
            catch
            {
                // key missing or unreadable; try the next one
            }

            if (!string.IsNullOrWhiteSpace(value))
            {
                yield return value!.TrimEnd('\\');
            }
        }
    }

    private static IEnumerable<string> CandidateRoots()
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var r in RegistryRoots())
        {
            if (seen.Add(r)) yield return r;
        }

        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        foreach (var p in new[]
        {
            Path.Combine(local, "Programs", "KOOK"),
            Path.Combine(local, "KOOK"),
        })
        {
            if (seen.Add(p)) yield return p;
        }

        foreach (var env in new[] { "ProgramFiles", "ProgramFiles(x86)" })
        {
            var baseDir = Environment.GetEnvironmentVariable(env);
            if (string.IsNullOrEmpty(baseDir)) continue;
            var p = Path.Combine(baseDir, "KOOK");
            if (seen.Add(p)) yield return p;
        }
    }

    private static int CompareVersions(string a, string b)
    {
        var pa = a.Split('.').Select(s => int.TryParse(s, out var n) ? n : 0).ToArray();
        var pb = b.Split('.').Select(s => int.TryParse(s, out var n) ? n : 0).ToArray();
        for (var i = 0; i < Math.Max(pa.Length, pb.Length); i++)
        {
            var d = (i < pa.Length ? pa[i] : 0) - (i < pb.Length ? pb[i] : 0);
            if (d != 0) return d;
        }
        return 0;
    }

    /// <summary>Every app-&lt;version&gt; directory under one root, newest first.</summary>
    public static List<KookInstall> ListAppDirs(string root)
    {
        var result = new List<KookInstall>();
        if (!Directory.Exists(root)) return result;

        foreach (var dir in Directory.EnumerateDirectories(root))
        {
            var name = Path.GetFileName(dir);
            var m = Regex.Match(name, @"^app-(.+)$");
            if (!m.Success) continue;

            var resources = Path.Combine(dir, "resources");
            var asar = Path.Combine(resources, "app.asar");
            if (!File.Exists(asar)) continue;

            result.Add(new KookInstall(
                root,
                dir,
                m.Groups[1].Value,
                asar,
                Path.Combine(resources, "app.asar.unpacked")));
        }

        result.Sort((a, b) => CompareVersions(b.Version, a.Version));
        return result;
    }

    public static KookInstall? Find()
    {
        var all = new List<KookInstall>();
        foreach (var root in CandidateRoots())
        {
            all.AddRange(ListAppDirs(root));
        }
        if (all.Count == 0) return null;
        all.Sort((a, b) => CompareVersions(b.Version, a.Version));
        return all[0];
    }

    public static bool IsSupported(string version) => SupportedVersions.Contains(version);

    public static bool IsRunning()
    {
        try
        {
            return Process.GetProcessesByName("KOOK").Length > 0;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>Problems that make the install unsuitable for patching.</summary>
    public static List<string> SanityCheck(KookInstall install)
    {
        var problems = new List<string>();
        if (!File.Exists(install.AsarPath)) problems.Add("app.asar 不存在");
        else if (new FileInfo(install.AsarPath).Length < 10L * 1024 * 1024)
            problems.Add("app.asar 体积异常");
        if (!File.Exists(Path.Combine(install.AppDir, "KOOK.exe"))) problems.Add("KOOK.exe 不存在");
        return problems;
    }
}
