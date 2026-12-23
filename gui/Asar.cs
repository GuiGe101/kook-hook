using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace KookHook;

/// <summary>
/// Minimal asar reader/writer. Written by hand so a repack keeps every
/// `unpacked` marker intact — KOOK ships native modules outside the archive
/// and demoting them into it would stop them loading.
/// </summary>
public static class Asar
{
    private const int PickleHeader = 16;

    public sealed class Archive
    {
        public required JsonObject Root { get; init; }
        public required long DataStart { get; init; }
    }

    public static Archive ReadHeader(string asarPath)
    {
        using var fs = new FileStream(asarPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        var head = new byte[PickleHeader];
        if (fs.Read(head, 0, PickleHeader) != PickleHeader)
            throw new InvalidDataException("asar 文件过短");

        var first = BitConverter.ToUInt32(head, 0);
        if (first != 4)
            throw new InvalidDataException($"不是有效的 asar（头部 {first}）");

        var jsonLen = BitConverter.ToUInt32(head, 12);
        if (jsonLen == 0 || jsonLen > 64 * 1024 * 1024)
            throw new InvalidDataException($"asar 头部长度异常：{jsonLen}");

        var json = new byte[jsonLen];
        var read = 0;
        while (read < jsonLen)
        {
            var n = fs.Read(json, read, (int)jsonLen - read);
            if (n <= 0) throw new InvalidDataException("asar 头部读取不完整");
            read += n;
        }

        var padded = jsonLen + ((4 - (jsonLen % 4)) % 4);
        var root = JsonNode.Parse(Encoding.UTF8.GetString(json)) as JsonObject
                   ?? throw new InvalidDataException("asar 头部不是 JSON 对象");

        return new Archive { Root = root, DataStart = PickleHeader + padded };
    }

    private static JsonObject? Node(JsonObject dir, string path)
    {
        JsonNode? cur = dir;
        foreach (var part in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (cur is not JsonObject obj) return null;
            if (obj["files"] is not JsonObject files) return null;
            cur = files[part];
            if (cur is null) return null;
        }
        return cur as JsonObject;
    }

    public static byte[] ReadFile(Archive archive, string asarPath, JsonObject node)
    {
        if (node["unpacked"]?.GetValue<bool>() == true)
            throw new InvalidOperationException("条目在 app.asar.unpacked 里，不在归档内");

        var size = node["size"]?.GetValue<long>() ?? 0;
        var offset = long.TryParse(node["offset"]?.ToString(), out var o) ? o : 0;
        var buffer = new byte[size];
        using var fs = new FileStream(asarPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        fs.Seek(archive.DataStart + offset, SeekOrigin.Begin);
        var read = 0;
        while (read < size)
        {
            var n = fs.Read(buffer, read, (int)size - read);
            if (n <= 0) throw new InvalidDataException($"读取条目失败，期望 {size} 字节");
            read += n;
        }
        return buffer;
    }

    /// <summary>Insert or replace a packed file's content in the tree.</summary>
    public static JsonObject SetPackedFile(JsonObject root, string path, byte[] content)
    {
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var fileName = parts[^1];

        var cur = root;
        for (var i = 0; i < parts.Length - 1; i++)
        {
            if (cur["files"] is not JsonObject files)
            {
                files = new JsonObject();
                cur["files"] = files;
            }

            if (files[parts[i]] is not JsonObject child)
            {
                child = new JsonObject { ["files"] = new JsonObject() };
                files[parts[i]] = child;
            }
            cur = child;
        }

        if (cur["files"] is not JsonObject dir)
        {
            dir = new JsonObject();
            cur["files"] = dir;
        }

        var node = dir[fileName] as JsonObject ?? new JsonObject();
        node["size"] = content.Length;
        node.Remove("unpacked");
        node.Remove("link");
        dir[fileName] = node;
        return node;
    }

    public sealed record RewriteResult(int PackedFiles, int UnpackedFiles, long TotalBytes);

    /// <summary>
    /// Rewrite the archive applying content replacements. Every other packed
    /// file keeps its bytes; unpacked entries stay unpacked and are not touched.
    /// </summary>
    public static RewriteResult Write(
        string sourceAsar,
        string outAsar,
        JsonObject root,
        IReadOnlyDictionary<JsonObject, byte[]> replacements)
    {
        var source = ReadHeader(sourceAsar);
        var chunks = new List<byte[]>();
        var cursor = 0L;
        var packed = 0;
        var unpacked = 0;

        void Visit(JsonObject node)
        {
            if (node["files"] is JsonObject files)
            {
                foreach (var key in files.Select(kv => kv.Key).OrderBy(k => k, StringComparer.Ordinal).ToList())
                {
                    if (files[key] is JsonObject child) Visit(child);
                }
                return;
            }

            if (node["unpacked"]?.GetValue<bool>() == true)
            {
                unpacked++;
                node.Remove("offset");
                return;
            }

            if (node["link"] is not null)
            {
                node.Remove("offset");
                return;
            }

            byte[] data;
            if (replacements.TryGetValue(node, out var replaced))
            {
                data = replaced;
            }
            else
            {
                var offset = long.TryParse(node["offset"]?.ToString(), out var o) ? o : 0;
                var size = node["size"]?.GetValue<int>() ?? 0;
                data = new byte[size];
                using (var fs = new FileStream(sourceAsar, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    fs.Seek(source.DataStart + offset, SeekOrigin.Begin);
                    var read = 0;
                    while (read < size)
                    {
                        var n = fs.Read(data, read, size - read);
                        if (n <= 0) throw new InvalidDataException("重打包时读取条目失败");
                        read += n;
                    }
                }
            }

            node["size"] = data.Length;
            node["offset"] = cursor.ToString();
            cursor += data.Length;
            chunks.Add(data);
            packed++;
        }

        Visit(root);

        var json = Encoding.UTF8.GetBytes(root.ToJsonString(new JsonSerializerOptions { WriteIndented = false }));
        var padded = json.Length + ((4 - (json.Length % 4)) % 4);

        var head = new byte[PickleHeader];
        BitConverter.GetBytes(4u).CopyTo(head, 0);
        BitConverter.GetBytes((uint)(padded + 8)).CopyTo(head, 4);
        BitConverter.GetBytes((uint)(padded + 4)).CopyTo(head, 8);
        BitConverter.GetBytes((uint)json.Length).CopyTo(head, 12);

        using (var fs = new FileStream(outAsar, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            fs.Write(head);
            fs.Write(json);
            fs.Write(new byte[padded - json.Length]);
            foreach (var chunk in chunks) fs.Write(chunk);
            fs.SetLength(PickleHeader + padded + cursor);
        }

        return new RewriteResult(packed, unpacked, PickleHeader + padded + cursor);
    }

    public static JsonObject? FindNode(JsonObject root, string path) => Node(root, path);
}
