using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace KookHook;

/// <summary>
/// Reads the KOOK login token out of the client's LevelDB so the patcher can
/// clear server-side activity during a restore. Chromium stores localStorage
/// unencrypted here, so the token is plain text. The value is used in memory
/// only and never written anywhere.
/// </summary>
public static class TokenStore
{
    private static string LevelDbDir()
    {
        var roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(roaming, "KOOK", "Local Storage", "leveldb");
    }

    /// <summary>Recover the raw KOOK token, or null when it cannot be found.</summary>
    public static string? Find()
    {
        var dir = LevelDbDir();
        if (!Directory.Exists(dir)) return null;

        var files = Directory.EnumerateFiles(dir)
            .Where(f => f.EndsWith(".ldb", StringComparison.OrdinalIgnoreCase)
                        || f.EndsWith(".log", StringComparison.OrdinalIgnoreCase))
            .ToList();

        const string key = "authorization";

        foreach (var file in files)
        {
            byte[] bytes;
            try
            {
                bytes = File.ReadAllBytes(file);
            }
            catch
            {
                continue;
            }

            // latin1 maps bytes 1:1 so offsets stay aligned with the raw data.
            var text = Encoding.Latin1.GetString(bytes);
            var idx = text.IndexOf(key, StringComparison.Ordinal);
            if (idx < 0) continue;

            for (var pad = 1; pad <= 40; pad++)
            {
                var start = idx + key.Length + pad;
                var take = Math.Min(300, text.Length - start);
                if (take <= 0) break;

                var slice = text.Substring(start, take);
                var m = System.Text.RegularExpressions.Regex.Match(slice, @"^[\x20-\x7e]{16,300}");
                if (!m.Success) continue;

                var candidate = m.Value;
                candidate = System.Text.RegularExpressions.Regex.Replace(candidate, @"^[^A-Za-z0-9+/=_.-]+", "");
                candidate = System.Text.RegularExpressions.Regex.Replace(candidate, @"[^A-Za-z0-9+/=_.-]+$", "");

                if (candidate.Length < 24) continue;
                if (!System.Text.RegularExpressions.Regex.IsMatch(candidate, @"^[A-Za-z0-9+/=_.-]+$")) continue;
                if (System.Text.RegularExpressions.Regex.IsMatch(candidate, @"^(authorization|Bearer|undefined|null)",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;

                return candidate;
            }
        }

        return null;
    }
}

/// <summary>Clears the account's current activity through KOOK's own API.</summary>
public static class ActivityCleaner
{
    private const string BaseUrl = "https://www.kookapp.cn";

    public sealed record Result(
        bool TokenFound,
        bool TokenValid,
        string? DisplayName,
        string? ActivityBefore,
        bool GameCleared,
        bool MusicCleared,
        string? ActivityAfter,
        string? Error);

    private sealed class MeResponse
    {
        public MeData? data { get; set; }
        public sealed class MeData
        {
            public string? id { get; set; }
            public string? username { get; set; }
        }
    }

    public static async Task<Result> ClearAsync(CancellationToken ct = default)
    {
        var token = TokenStore.Find();
        if (token is null)
        {
            return new Result(false, false, null, null, false, false, null,
                "没有在本地存储里找到登录凭据（可能未登录或已登出）");
        }

        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        http.DefaultRequestHeaders.TryAddWithoutValidation("Authorization", token);
        http.DefaultRequestHeaders.TryAddWithoutValidation("x-client-version", "0.114.3");
        http.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "application/json");

        try
        {
            var meRes = await http.GetAsync($"{BaseUrl}/api/v3/user/me", ct);
            if (!meRes.IsSuccessStatusCode)
            {
                return new Result(true, false, null, null, false, false, null,
                    $"凭据无效（HTTP {(int)meRes.StatusCode}），可能已过期");
            }

            var me = JsonSerializer.Deserialize<MeResponse>(await meRes.Content.ReadAsStringAsync(ct));
            var meId = me?.data?.id;
            var name = me?.data?.username;

            var before = await ReadActivityAsync(http, meId, ct);

            var gameCleared = false;
            var musicCleared = false;

            using (var patch = new HttpRequestMessage(HttpMethod.Patch, $"{BaseUrl}/api/v2/games/activity/0"))
            {
                patch.Content = new StringContent("{}", Encoding.UTF8, "application/json");
                var r = await http.SendAsync(patch, ct);
                gameCleared = r.IsSuccessStatusCode;
            }

            using (var post = new HttpRequestMessage(HttpMethod.Post, $"{BaseUrl}/api/v2/games/music-activity"))
            {
                post.Content = new StringContent("{}", Encoding.UTF8, "application/json");
                var r = await http.SendAsync(post, ct);
                musicCleared = r.IsSuccessStatusCode;
            }

            var after = await ReadActivityAsync(http, meId, ct);

            return new Result(true, true, name, before, gameCleared, musicCleared, after, null);
        }
        catch (Exception ex)
        {
            return new Result(true, true, null, null, false, false, null, ex.Message);
        }
    }

    private static async Task<string?> ReadActivityAsync(HttpClient http, string? userId, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(userId)) return null;
        var res = await http.GetAsync($"{BaseUrl}/api/v3/user/get-personal-panel?user_id={userId}", ct);
        if (!res.IsSuccessStatusCode) return null;

        var json = await res.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(json);
        var parts = new List<string>();

        if (doc.RootElement.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Object)
        {
            if (data.TryGetProperty("game", out var game) && game.ValueKind == JsonValueKind.Object
                && game.TryGetProperty("name", out var gn) && gn.ValueKind == JsonValueKind.String)
            {
                parts.Add($"正在玩 {gn.GetString()}");
            }

            if (data.TryGetProperty("music", out var music) && music.ValueKind == JsonValueKind.Object
                && music.TryGetProperty("music_name", out var mn) && mn.ValueKind == JsonValueKind.String)
            {
                parts.Add($"正在听 {mn.GetString()}");
            }
        }

        return parts.Count > 0 ? string.Join("，", parts) : null;
    }
}
