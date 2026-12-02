using System.Net;
using System.Net.Sockets;
using System.Text;
using MeetingNotes.Sidecar;

/// <summary>
/// Proves that the Fast Transcription request travels through the configured
/// proxy and offers the proxy credentials (T-533).
///
/// The loopback proxy answers every request with "407 Proxy Authentication
/// Required". A request that bypasses the proxy or that stays anonymous would
/// fail this check, so the file transcription cannot silently ignore the
/// proxy again.
/// </summary>
internal static class BatchProxyValidation
{
    public static async Task RunAsync(Action<bool, string> check)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        using var cancellation = new CancellationTokenSource();
        var requests = new List<string>();
        var server = Task.Run(async () =>
        {
            try
            {
                while (!cancellation.IsCancellationRequested)
                {
                    using var client = await listener.AcceptTcpClientAsync(cancellation.Token);
                    using var stream = client.GetStream();
                    var buffer = new byte[8192];
                    var read = await stream.ReadAsync(buffer, cancellation.Token);
                    if (read <= 0) continue;
                    var head = Encoding.ASCII.GetString(buffer, 0, read);
                    lock (requests) requests.Add(head);
                    await stream.WriteAsync(
                        Encoding.ASCII.GetBytes(
                            "HTTP/1.1 407 Proxy Authentication Required\r\n"
                            + "Proxy-Authenticate: Basic realm=\"meeting-notes\"\r\n"
                            + "Content-Length: 0\r\nConnection: close\r\n\r\n"),
                        cancellation.Token);
                }
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested) { }
            catch (IOException) { }
            catch (SocketException) { }
        });
        try
        {
            var proxy = new AzureProxyConfig("127.0.0.1", port, "proxy-user", "proxy-password");
            using var handler = BatchTranscription.CreateHandler(proxy);
            using var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(20) };
            using var audio = new MemoryStream(new byte[128]);
            Exception? failure = null;
            try
            {
                await BatchTranscription.PostAzureAsync(
                    client,
                    new Uri("https://target.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe"),
                    audio,
                    "{}",
                    "test-key");
            }
            catch (Exception ex)
            {
                failure = ex;
            }
            check(failure is HttpRequestException, "A rejected proxy fails the Fast Transcription request");
            check(failure is not null && BatchTranscription.ProxyRejected(failure),
                "A rejected proxy is reported as an authentication problem");
            List<string> heads;
            lock (requests) heads = requests.ToList();
            check(heads.Count > 0, "The Fast Transcription request reaches the configured proxy");
            check(heads.All(head => head.Contains("CONNECT target.cognitiveservices.azure.com", StringComparison.Ordinal)),
                "The Fast Transcription request tunnels through the proxy to the Azure host");
            check(heads.Any(head => head.Contains("Proxy-Authorization: Basic", StringComparison.OrdinalIgnoreCase)),
                "The Fast Transcription request offers the proxy credentials");
            check(heads.All(head => !head.Contains("proxy-password", StringComparison.Ordinal)),
                "The proxy request carries no plain password");
            check(heads.All(head => !head.Contains("test-key", StringComparison.Ordinal)),
                "The proxy request carries no speech key");
        }
        finally
        {
            cancellation.Cancel();
            listener.Stop();
            await server;
        }
    }
}
