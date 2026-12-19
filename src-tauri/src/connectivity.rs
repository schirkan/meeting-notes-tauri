//! Endpoint reachability diagnosis (T-304).
//!
//! Resolves and probes the proxy when configured, otherwise the endpoint.
//! HTTPS HEAD uses an explicit HTTP CONNECT proxy or explicit direct mode.
//! TLS certificates are validated against the platform trust store (Windows
//! certificate store), exactly like the native Speech/WSS sessions.
//! Native Speech/WSS sessions are checked separately by the sidecar.
//!
//! Each step produces a `Step { step, status, detail }` entry so the
//! renderer can render the same expandable diagnosis card as the
//! Electron variant.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::settings::AzureProxyConfig;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub step: String,
    pub status: StepStatus,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepStatus {
    Ok,
    Warn,
    Error,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectivityResult {
    pub probe_url: String,
    pub reachable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub https_reachable: Option<bool>,
    pub speech_reachable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_status_text: Option<String>,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub steps: Vec<Step>,
}

/// Path of the live recognition endpoint.
const LIVE_PROBE_PATH: &str = "/speech/recognition/interactive/cognitiveservices/v1";
/// Path of the Fast Transcription endpoint that the file transcription uses
/// (T-533).
const BATCH_PROBE_PATH: &str = "/speechtotext/transcriptions:transcribe";

fn probe_url(endpoint: &str, path: &str, query: Option<(&str, &str)>) -> Result<url::Url, String> {
    let endpoint = endpoint.trim();
    let normalized = if endpoint.contains("://") {
        endpoint.to_string()
    } else {
        format!("https://{endpoint}")
    };
    let mut url = url::Url::parse(&normalized).map_err(|_| "Invalid endpoint".to_string())?;
    if !matches!(url.scheme(), "https" | "wss")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("The endpoint must use HTTPS/WSS without credentials".into());
    }
    url.set_scheme("https")
        .map_err(|_| "Invalid endpoint".to_string())?;
    url.set_path(path);
    url.set_query(None);
    url.set_fragment(None);
    if let Some((key, value)) = query {
        url.query_pairs_mut().append_pair(key, value);
    }
    Ok(url)
}

fn probe_url_from_endpoint(endpoint: &str, language: &str) -> Result<url::Url, String> {
    probe_url(endpoint, LIVE_PROBE_PATH, Some(("language", language)))
}

/// Probe URL of the Fast Transcription endpoint. The file transcription posts
/// to this path, so the diagnostic shows the same host and path (T-533).
fn probe_url_from_resource(endpoint: &str) -> Result<url::Url, String> {
    probe_url(
        endpoint,
        BATCH_PROBE_PATH,
        Some(("api-version", "2025-10-15")),
    )
}

pub fn configured_proxy(proxy: &AzureProxyConfig) -> Result<reqwest::Proxy, String> {
    let host = proxy.host.trim();
    if host.is_empty()
        || proxy.port == 0
        || host.contains("://")
        || host.contains('/')
        || host.contains('@')
        || host.contains('?')
        || host.contains('#')
    {
        return Err(
            "The proxy needs a host without scheme/path and a port between 1 and 65535".into(),
        );
    }
    let host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let mut configured = reqwest::Proxy::all(format!("http://{host}:{}", proxy.port))
        .map_err(|_| "Invalid proxy host".to_string())?;
    if let Some(username) = proxy.username.as_deref() {
        configured = configured.basic_auth(username, proxy.password.as_deref().unwrap_or(""));
    }
    Ok(configured)
}

async fn dns_lookup_system(host: &str) -> Option<std::net::IpAddr> {
    let mut response = tokio::time::timeout(PROBE_TIMEOUT, tokio::net::lookup_host((host, 0)))
        .await
        .ok()?
        .ok()?;
    response.next().map(|address| address.ip())
}

async fn tcp_probe(host: &str, port: u16) -> Result<u128, String> {
    use tokio::net::TcpStream;
    let start = Instant::now();
    let connect = tokio::time::timeout(PROBE_TIMEOUT, TcpStream::connect((host, port))).await;
    match connect {
        Ok(Ok(_)) => Ok(start.elapsed().as_millis()),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err(format!("timeout after {} ms", PROBE_TIMEOUT.as_millis())),
    }
}

async fn https_probe(
    url: &str,
    subscription_key: &str,
    proxy: Option<&AzureProxyConfig>,
) -> Result<(u16, String, u128), String> {
    // Explicit direct mode must not silently inherit an environment proxy.
    // Certificate validation stays enabled: the probe must not leak the
    // subscription key to a TLS-intercepting proxy that cannot present a
    // trusted certificate. The trust decision uses the platform verifier
    // (Windows certificate store), so corporate root CAs work as usual.
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .timeout(PROBE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none());
    if let Some(proxy) = proxy {
        builder = builder.proxy(configured_proxy(proxy)?);
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    let start = Instant::now();
    let response = client
        .head(url)
        .header("Ocp-Apim-Subscription-Key", subscription_key)
        .send()
        .await
        .map_err(|error| {
            let error = error.without_url();
            let mut detail = error.to_string();
            let mut source = std::error::Error::source(&error);
            while let Some(cause) = source {
                detail.push_str(": ");
                detail.push_str(&cause.to_string());
                source = cause.source();
            }
            detail
        })?;
    let status = response.status().as_u16();
    let text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();
    Ok((status, text, start.elapsed().as_millis()))
}

/// Einstufung des HTTP-Status der HTTPS-Probe.
///
/// - `2xx`: Der Endpoint hat regulär geantwortet — Erfolg.
/// - `401`/`403`: Der Endpoint ist erreichbar, der Speech-Key fehlt oder ist
///   ungültig. Das ist eine Warnung, kein Transportfehler.
/// - `407`: Der Proxy verlangt Authentifizierung — Fehler.
/// - Alles andere (z. B. `404`, `5xx`): Warnung, weil die Ursache
///   nicht eindeutig ist.
fn https_status_step_status(status: u16) -> StepStatus {
    match status {
        200..=299 => StepStatus::Ok,
        407 => StepStatus::Error,
        _ => StepStatus::Warn,
    }
}

pub async fn diagnose(
    endpoint: &str,
    subscription_key: &str,
    language: &str,
    proxy: Option<&AzureProxyConfig>,
) -> ConnectivityResult {
    match probe_url_from_endpoint(endpoint, language) {
        Ok(url) => diagnose_url(url, subscription_key, proxy).await,
        Err(error) => failed_probe(error),
    }
}

/// Probe of the Fast Transcription endpoint that the file transcription uses
/// (T-533).
pub async fn diagnose_resource(
    endpoint: &str,
    subscription_key: &str,
    proxy: Option<&AzureProxyConfig>,
) -> ConnectivityResult {
    match probe_url_from_resource(endpoint) {
        Ok(url) => diagnose_url(url, subscription_key, proxy).await,
        Err(error) => failed_probe(error),
    }
}

fn failed_probe(error: String) -> ConnectivityResult {
    ConnectivityResult {
        probe_url: String::new(),
        reachable: false,
        https_reachable: Some(false),
        speech_reachable: false,
        http_status: None,
        http_status_text: None,
        latency_ms: 0,
        error: Some(error.clone()),
        steps: vec![Step {
            step: "config".into(),
            status: StepStatus::Error,
            detail: error,
        }],
    }
}

async fn diagnose_url(
    parsed_url: url::Url,
    subscription_key: &str,
    proxy: Option<&AzureProxyConfig>,
) -> ConnectivityResult {
    let mut steps = Vec::new();
    let endpoint_host = parsed_url.host_str().unwrap_or_default();
    let host = proxy
        .map(|p| p.host.trim().trim_matches(['[', ']']))
        .unwrap_or(endpoint_host);
    let port = proxy
        .map(|p| p.port)
        .unwrap_or(parsed_url.port_or_known_default().unwrap_or(443));
    steps.push(Step {
        step: "transport".into(),
        status: StepStatus::Ok,
        detail: if proxy.is_some() {
            format!("HTTP proxy {host}:{port}; HTTPS via CONNECT. The endpoint DNS is resolved at the proxy.")
        } else {
            "Direct connection; environment proxies are not inherited.".into()
        },
    });
    steps.push(Step {
        step: "https-tls".into(),
        status: StepStatus::Ok,
        detail: "The HTTPS diagnostic checks TLS certificates against the system trust store. \
With TLS inspection the corporate root CA must be trusted there."
            .into(),
    });
    steps.push(Step {
        step: "endpoint".into(),
        status: StepStatus::Ok,
        detail: format!("Endpoint host: {endpoint_host}; DNS/TCP target: {host}:{port}"),
    });

    let mut resolved_ip: Option<std::net::IpAddr> = None;
    let dns_start = Instant::now();
    match dns_lookup_system(host).await {
        Some(ip) => {
            resolved_ip = Some(ip);
            steps.push(Step {
                step: "dns-system".into(),
                status: StepStatus::Ok,
                detail: format!(
                    "System DNS returns {ip} ({} ms)",
                    dns_start.elapsed().as_millis()
                ),
            });
        }
        None => steps.push(Step {
            step: "dns-system".into(),
            status: StepStatus::Warn,
            detail: "System DNS resolution failed; the HTTPS probe is authoritative.".into(),
        }),
    }

    if let Some(ip) = resolved_ip {
        match tcp_probe(&ip.to_string(), port).await {
            Ok(ms) => steps.push(Step {
                step: "tcp".into(),
                status: StepStatus::Ok,
                detail: format!("TCP {port} to {ip} open ({ms} ms)"),
            }),
            Err(e) => steps.push(Step {
                step: "tcp".into(),
                status: StepStatus::Warn,
                detail: format!(
                    "TCP {port} to {ip} failed ({e}); the following HTTPS probe is authoritative."
                ),
            }),
        }
    }

    let probe_url = parsed_url.to_string();
    let https_start = Instant::now();
    match https_probe(&probe_url, subscription_key, proxy).await {
        Ok((status, text, _)) => {
            let latency = https_start.elapsed().as_millis() as u64;
            let status_label = https_status_step_status(status);
            let hint = match status {
                401 | 403 => " - endpoint reachable, the speech key is missing or invalid",
                _ => "",
            };
            steps.push(Step {
                step: "https-probe".into(),
                status: status_label,
                detail: format!("HTTPS probe HTTP {status} {text} ({latency} ms){hint}"),
            });
            ConnectivityResult {
                probe_url,
                reachable: status != 407,
                https_reachable: Some(status != 407),
                speech_reachable: false,
                http_status: Some(status),
                http_status_text: Some(text),
                latency_ms: latency,
                error: None,
                steps,
            }
        }
        Err(e) => {
            let latency = https_start.elapsed().as_millis() as u64;
            steps.push(Step {
                step: "https-probe".into(),
                status: StepStatus::Error,
                detail: format!("HTTPS probe failed: {e} ({latency} ms)"),
            });
            ConnectivityResult {
                probe_url,
                reachable: false,
                https_reachable: Some(false),
                speech_reachable: false,
                http_status: None,
                http_status_text: None,
                latency_ms: latency,
                error: Some(e),
                steps,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn normalizes_https_and_wss_endpoint_paths() {
        for endpoint in [
            "https://example.test:8443",
            "wss://example.test:8443/old?x=1",
        ] {
            let url = probe_url_from_endpoint(endpoint, "de-DE&x=2").unwrap();
            assert_eq!(url.scheme(), "https");
            assert_eq!(url.port(), Some(8443));
            assert_eq!(
                url.path(),
                "/speech/recognition/interactive/cognitiveservices/v1"
            );
            assert_eq!(
                url.query_pairs().collect::<Vec<_>>(),
                vec![("language".into(), "de-DE&x=2".into())]
            );
        }
        assert!(probe_url_from_endpoint("https://u:p@example.test", "de-DE").is_err());
        assert!(probe_url_from_endpoint("http://example.test", "de-DE").is_err());
    }

    #[test]
    fn classifies_https_status_codes_consistently() {
        // 2xx ist der Normalfall: Der Endpoint hat regulär geantwortet.
        assert!(matches!(https_status_step_status(200), StepStatus::Ok));
        assert!(matches!(https_status_step_status(204), StepStatus::Ok));
        // 401/403 bedeuten: erreichbar, aber der Speech-Key fehlt oder ist ungültig.
        assert!(matches!(https_status_step_status(401), StepStatus::Warn));
        assert!(matches!(https_status_step_status(403), StepStatus::Warn));
        // 407 kommt vom Proxy und ist ein Fehler.
        assert!(matches!(https_status_step_status(407), StepStatus::Error));
        // Unklare Antworten bleiben Warnung.
        assert!(matches!(https_status_step_status(404), StepStatus::Warn));
        assert!(matches!(https_status_step_status(500), StepStatus::Warn));
    }

    #[test]
    fn validates_proxy_host_and_port_without_leaking_credentials() {
        for host in ["", "http://proxy.test", "u:p@proxy.test", "proxy.test/path"] {
            let proxy = AzureProxyConfig {
                host: host.into(),
                port: 8080,
                username: None,
                password: None,
            };
            assert!(configured_proxy(&proxy).is_err());
        }
        let proxy = AzureProxyConfig {
            host: "::1".into(),
            port: 8080,
            username: None,
            password: None,
        };
        assert!(configured_proxy(&proxy).is_ok());
    }

    #[tokio::test]
    async fn https_uses_authenticated_connect_even_when_endpoint_dns_fails() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            loop {
                let count = stream.read(&mut buffer).await.unwrap();
                assert!(count > 0);
                request.extend_from_slice(&buffer[..count]);
                if request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
                    break;
                }
            }
            let request = String::from_utf8(request).unwrap().to_lowercase();
            assert!(request.starts_with("connect no-such-endpoint.invalid:443 http/1.1"));
            assert!(request.contains("proxy-authorization: basic dtpw"));
            assert!(!request.contains("ocp-apim-subscription-key"));
            stream
                .write_all(
                    b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let proxy = AzureProxyConfig {
            host: "127.0.0.1".into(),
            port,
            username: Some("u".into()),
            password: Some("p".into()),
        };
        let error = https_probe(
            "https://no-such-endpoint.invalid/",
            "fake-key",
            Some(&proxy),
        )
        .await
        .unwrap_err();
        assert!(error.contains("proxy authorization required"), "{error}");
        assert!(!error.contains("fake-key"));
        tokio::time::timeout(PROBE_TIMEOUT, server)
            .await
            .unwrap()
            .unwrap();
    }

    /// Regressionsschutz: die HTTPS-Diagnose darf ein nicht vertrauenswürdiges
    /// Zertifikat nicht akzeptieren. Der Test startet einen lokalen TLS-Server
    /// mit einem selbstsignierten Zertifikat; ohne aktivierte
    /// Zertifikatsprüfung würde die Probe ein HTTP-200 liefern.
    #[tokio::test]
    async fn https_probe_rejects_untrusted_certificate() {
        use rcgen::{CertificateParams, KeyPair, SanType};
        use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
        use rustls::ServerConfig;
        use std::net::{IpAddr, Ipv4Addr};
        use std::sync::Arc;
        use tokio_rustls::TlsAcceptor;

        let mut params = CertificateParams::new(Vec::new()).unwrap();
        params
            .subject_alt_names
            .push(SanType::IpAddress(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        let key = KeyPair::generate().unwrap();
        let cert = params.self_signed(&key).unwrap();

        // rustls 0.23.49 hat `ServerConfig::builder()` deprecated. Provider
        // (aws-lc-rs wie in Cargo.toml) und Protokollversionen werden deshalb
        // explizit gesetzt.
        let server_config = ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_protocol_versions(rustls::DEFAULT_VERSIONS)
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.der().clone()],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialized_der().to_vec())),
        )
        .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(server_config));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut tls = match acceptor.accept(stream).await {
                Ok(tls) => tls,
                // Der Client hat das Zertifikat abgelehnt — genau das erwarten wir.
                Err(_) => return false,
            };
            let mut buffer = [0; 1024];
            let _ = tls.read(&mut buffer).await;
            let _ = tls
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                .await;
            true
        });

        let error = https_probe(&format!("https://127.0.0.1:{port}/"), "fake-key", None)
            .await
            .expect_err("HTTPS-Probe muss ein nicht vertrauenswürdiges Zertifikat ablehnen");
        assert!(error.to_lowercase().contains("cert"), "{error}");
        assert!(!error.contains("fake-key"));

        let handshake_succeeded = tokio::time::timeout(PROBE_TIMEOUT, server)
            .await
            .unwrap()
            .unwrap();
        assert!(
            !handshake_succeeded,
            "Der Client hätte das Zertifikat nicht annehmen dürfen"
        );
    }
}
