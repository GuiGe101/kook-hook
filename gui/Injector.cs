using System.IO;
using System.Text;
using System.Text.Json.Nodes;

namespace KookHook;

/// <summary>Inject / restore the loader inside KOOK's app.asar.</summary>
public static class Injector
{
    public const string HookMarker = "data-kook-hook";
    public const string LoaderAsarPath = "webapp/build/static/js/kook-hook.js";
    public const string LoaderUrl = "/app/static/js/kook-hook.js";
    public const string ShellAsarPath = "webapp/build/index.htm";

    public static bool IsInjected(KookInstall install)
    {
        if (!File.Exists(install.AsarPath)) return false;
        try
        {
            var archive = Asar.ReadHeader(install.AsarPath);
            var node = Asar.FindNode(archive.Root, ShellAsarPath);
            if (node is null) return false;
            var html = Encoding.UTF8.GetString(Asar.ReadFile(archive, install.AsarPath, node));
            return html.Contains(HookMarker, StringComparison.Ordinal);
        }
        catch
        {
            return false;
        }
    }

    public static bool HasBackup(KookInstall install) => File.Exists(install.BackupPath);

    private static string ScriptTag() =>
        $"<script {HookMarker}=\"1\" src=\"{LoaderUrl}\"></script>";

    private static string PatchShell(string html)
    {
        if (html.Contains(HookMarker, StringComparison.Ordinal))
            throw new InvalidOperationException("index.htm 已包含注入标记，无需重复注入");

        var close = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
        if (close < 0) throw new InvalidOperationException("index.htm 结构异常：找不到 </body>");
        return html[..close] + ScriptTag() + html[close..];
    }

    public sealed record InjectResult(
        bool CreatedBackup,
        int LoaderBytes,
        long AsarBefore,
        long AsarAfter);

    public static InjectResult Inject(KookInstall install, byte[] loader)
    {
        if (!File.Exists(install.AsarPath))
            throw new FileNotFoundException($"找不到 app.asar：{install.AsarPath}");
        if (loader.Length == 0)
            throw new InvalidOperationException("loader 内容为空");

        var before = new FileInfo(install.AsarPath).Length;
        var archive = Asar.ReadHeader(install.AsarPath);
        var shellNode = Asar.FindNode(archive.Root, ShellAsarPath)
                        ?? throw new InvalidOperationException($"asar 里找不到 {ShellAsarPath}");

        var originalHtml = Encoding.UTF8.GetString(Asar.ReadFile(archive, install.AsarPath, shellNode));
        var patched = Encoding.UTF8.GetBytes(PatchShell(originalHtml));

        var replacements = new Dictionary<JsonObject, byte[]>();
        var shellEntry = Asar.SetPackedFile(archive.Root, ShellAsarPath, patched);
        replacements[shellEntry] = patched;
        var loaderEntry = Asar.SetPackedFile(archive.Root, LoaderAsarPath, loader);
        replacements[loaderEntry] = loader;

        var tmp = install.AsarPath + ".tmp";
        var createdBackup = false;

        try
        {
            Asar.Write(install.AsarPath, tmp, archive.Root, replacements);

            // Verify before swapping in: the new archive must parse and carry the marker.
            var verify = Asar.ReadHeader(tmp);
            var verifyShell = Asar.FindNode(verify.Root, ShellAsarPath)
                              ?? throw new InvalidOperationException("校验失败：新归档缺少 index.htm");
            var verifyHtml = Encoding.UTF8.GetString(Asar.ReadFile(verify, tmp, verifyShell));
            if (!verifyHtml.Contains(HookMarker, StringComparison.Ordinal))
                throw new InvalidOperationException("校验失败：注入标记未写入");
            if (Asar.FindNode(verify.Root, LoaderAsarPath) is null)
                throw new InvalidOperationException("校验失败：新归档缺少 loader");

            if (!File.Exists(install.BackupPath))
            {
                File.Copy(install.AsarPath, install.BackupPath, overwrite: false);
                createdBackup = true;
            }

            File.Move(tmp, install.AsarPath, overwrite: true);
        }
        catch
        {
            try
            {
                if (File.Exists(tmp)) File.Delete(tmp);
            }
            catch
            {
                // best effort
            }
            throw;
        }

        return new InjectResult(createdBackup, loader.Length, before, new FileInfo(install.AsarPath).Length);
    }

    public sealed record RestoreResult(bool BackupRemoved, long AsarBytes);

    public static RestoreResult Restore(KookInstall install)
    {
        if (!File.Exists(install.BackupPath))
            throw new FileNotFoundException("没有找到备份文件，这个客户端可能从未注入过，或者备份已被删除。");

        var tmp = install.AsarPath + ".restore.tmp";
        File.Copy(install.BackupPath, tmp, overwrite: true);

        try
        {
            var archive = Asar.ReadHeader(tmp);
            if (Asar.FindNode(archive.Root, ShellAsarPath) is null)
                throw new InvalidDataException("备份文件已损坏（缺少 index.htm），已中止还原");
        }
        catch
        {
            try
            {
                if (File.Exists(tmp)) File.Delete(tmp);
            }
            catch
            {
                // best effort
            }
            throw;
        }

        File.Move(tmp, install.AsarPath, overwrite: true);

        var removed = false;
        try
        {
            File.Delete(install.BackupPath);
            removed = true;
        }
        catch
        {
            // reported by caller
        }

        return new RestoreResult(removed, new FileInfo(install.AsarPath).Length);
    }

    /// <summary>Delete any file the loader may have left in the client's data dir.</summary>
    public static List<string> CleanTraces()
    {
        var removed = new List<string>();
        var roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (string.IsNullOrEmpty(roaming)) return removed;

        var marker = Path.Combine(roaming, "KOOK", "kook-hook.json");
        if (File.Exists(marker))
        {
            try
            {
                File.Delete(marker);
                removed.Add(marker);
            }
            catch
            {
                // ignore
            }
        }
        return removed;
    }
}
