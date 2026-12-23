using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace KookHook;

/// <summary>
/// Tiny loopback HTTP server used during a restore. The injected loader polls
/// /pending every few seconds; when we answer "clear", it clears the account
/// activity from inside the client and posts the outcome to /done.
///
/// Hand-rolled on TcpListener because HttpListener needs a URL ACL on many
/// machines even for loopback.
/// </summary>
public sealed class ControlServer : IDisposable
{
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly TaskCompletionSource<ClearOutcome> _done =
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    private readonly string _jobId = Guid.NewGuid().ToString("N")[..8];
    private Task? _loop;

    public ControlServer(int port = 59778)
    {
        _listener = new TcpListener(IPAddress.Loopback, port);
    }

    public sealed record ClearOutcome(bool Ok, string Detail);

    public string JobId => _jobId;

    public void Start()
    {
        _listener.Start();
        _loop = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(ct);
            }
            catch
            {
                break;
            }

            _ = Task.Run(() => HandleAsync(client, ct), ct);
        }
    }

    private async Task HandleAsync(TcpClient client, CancellationToken ct)
    {
        try
        {
            using (client)
            {
                client.ReceiveTimeout = 5000;

                var stream = client.GetStream();
                var buffer = new byte[8192];
                var read = await stream.ReadAsync(buffer, ct);
                if (read <= 0) return;

                var request = Encoding.ASCII.GetString(buffer, 0, read);
                var firstLine = request.Split('\n')[0].Trim();
                var parts = firstLine.Split(' ');
                if (parts.Length < 2) return;

                var method = parts[0];
                var path = parts[1].Split('?')[0];

                // Drain the body if the request carried one.
                var headerEnd = request.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                string body = headerEnd >= 0 ? request[(headerEnd + 4)..] : "";

                var query = parts[1].Contains('?') ? parts[1][(parts[1].IndexOf('?') + 1)..] : "";
                (int status, string json) = (method, path) switch
                {
                    ("OPTIONS", _) => (204, ""),
                    ("GET", "/pending") => (200, JsonSerializer.Serialize(new
                    {
                        clear = true,
                        id = _jobId,
                    })),
                    ("GET", "/done") => HandleDoneQuery(query),
                    _ => (404, "{}"),
                };

                var payload = Encoding.UTF8.GetBytes(json);
                var head = new StringBuilder();
                head.Append($"HTTP/1.1 {status} {(status == 204 ? "No Content" : "OK")}\r\n");
                head.Append("Access-Control-Allow-Origin: *\r\n");
                head.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
                head.Append("Access-Control-Allow-Headers: Content-Type\r\n");
                head.Append("Access-Control-Allow-Private-Network: true\r\n");
                head.Append("Content-Type: application/json; charset=utf-8\r\n");
                head.Append($"Content-Length: {payload.Length}\r\n");
                head.Append("Connection: close\r\n\r\n");

                var headBytes = Encoding.ASCII.GetBytes(head.ToString());
                await stream.WriteAsync(headBytes, ct);
                if (payload.Length > 0) await stream.WriteAsync(payload, ct);
                await stream.FlushAsync(ct);
            }
        }
        catch
        {
            // Client went away or we're shutting down; nothing to do.
        }
    }

    private (int, string) HandleDone(string body)
    {
        var ok = true;
        var detail = "cleared";
        try
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
            if (doc.RootElement.TryGetProperty("ok", out var okEl))
            {
                ok = okEl.ValueKind == JsonValueKind.True;
            }
            if (doc.RootElement.TryGetProperty("detail", out var dEl) && dEl.ValueKind == JsonValueKind.String)
            {
                detail = dEl.GetString() ?? detail;
            }
        }
        catch
        {
            // Malformed body: treat as success with an unknown detail.
        }

        _done.TrySetResult(new ClearOutcome(ok, detail));
        return (200, "{}");
    }

    /// <summary>Loader reports via GET query string to avoid a CORS preflight.</summary>
    private (int, string) HandleDoneQuery(string query)
    {
        var ok = true;
        var detail = "cleared";

        foreach (var pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            var key = pair[..eq];
            var value = Uri.UnescapeDataString(pair[(eq + 1)..]);
            if (key == "ok") ok = value == "1";
            else if (key == "detail") detail = value;
        }

        _done.TrySetResult(new ClearOutcome(ok, detail));
        return (200, "{}");
    }

    /// <summary>Wait for the loader to report back. Null means it never did.</summary>
    public async Task<ClearOutcome?> WaitAsync(TimeSpan timeout)
    {
        var completed = await Task.WhenAny(_done.Task, Task.Delay(timeout));
        if (completed != _done.Task) return null;
        return await _done.Task;
    }

    public void Dispose()
    {
        try
        {
            _cts.Cancel();
        }
        catch
        {
            // ignore
        }

        try
        {
            _listener.Stop();
        }
        catch
        {
            // ignore
        }

        _cts.Dispose();
    }
}
