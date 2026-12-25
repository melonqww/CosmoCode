//! Exact, approved public HTTPS GET only. No cookies, bearer tokens, proxies,
//! request body, private endpoints, redirect following or raw sockets.
use reqwest::{Client, Url};
use std::{net::ToSocketAddrs, time::Duration};
const LIMIT: usize = 128 * 1024;
pub(crate) fn validate(raw: &str) -> Result<Url, String> {
    let url = crate::image_network::public_url(raw)
        .map_err(|_| "Only public HTTPS URLs on port 443 are allowed.")?;
    if url.query().is_some() || raw.len() > 2048 {
        return Err("Use a public HTTPS URL without query parameters or credentials.".into());
    }
    Ok(url)
}
async fn verified_client(url: &Url) -> Result<Client, String> {
    let host = url
        .host_str()
        .ok_or("Invalid HTTPS host.")?
        .trim_matches(['[', ']'])
        .to_owned();
    let dns_host = host.clone();
    let addrs = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::task::spawn_blocking(move || {
            (dns_host.as_str(), 443)
                .to_socket_addrs()
                .map(|x| x.collect::<Vec<_>>())
        }),
    )
    .await
    .map_err(|_| "HTTPS DNS timeout.")?
    .map_err(|_| "HTTPS DNS failed.")?
    .map_err(|_| "HTTPS DNS failed.")?;
    let addrs = crate::image_network::validated_addresses(addrs)
        .map_err(|_| "Private, local or mixed DNS addresses are denied.")?;
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .resolve_to_addrs(&host, &addrs)
        .build()
        .map_err(|_| "HTTPS client unavailable.".to_owned())
}
pub(crate) async fn fetch(raw: &str) -> Result<String, String> {
    let url = validate(raw)?;
    let client = verified_client(&url).await?;
    let response = client
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "text/plain, application/json, text/html, application/xml",
        )
        .send()
        .await
        .map_err(|_| "HTTPS GET failed.")?;
    response_text(response).await
}
/// Safe, one-request observation. No body, cookies, authorization, or redirect following.
/// Only fixed derived fields can be returned, never raw response header values.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditHeaders {
    pub status: u16,
    pub tls_validated: bool,
    pub redirect_blocked: bool,
    pub html: bool,
    pub hsts: bool,
    pub nosniff: bool,
    pub csp: bool,
    pub frame_protection: bool,
    pub cookies_without_secure: u16,
    pub cookies_without_http_only: u16,
}
fn header_observation(
    status: u16,
    headers: &reqwest::header::HeaderMap,
    tls_validated: bool,
) -> AuditHeaders {
    let header = |key: &str| headers.get(key).and_then(|v| v.to_str().ok()).unwrap_or("");
    let hsts = header("strict-transport-security").split(';').any(|s| {
        s.trim().split_once('=').is_some_and(|(k, v)| {
            k.eq_ignore_ascii_case("max-age")
                && v.trim_matches('"')
                    .trim()
                    .parse::<u64>()
                    .is_ok_and(|n| n > 0)
        })
    });
    let csp = header("content-security-policy");
    let frame_protection = csp.split(';').any(|s| {
        s.split_whitespace()
            .next()
            .is_some_and(|v| v.eq_ignore_ascii_case("frame-ancestors"))
    }) || matches!(
        header("x-frame-options")
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "deny" | "sameorigin"
    );
    let mut secure = 0u16;
    let mut http_only = 0u16;
    for cookie in headers
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .take(256)
    {
        let attrs = cookie.split(';').skip(1).map(str::trim).collect::<Vec<_>>();
        secure += u16::from(!attrs.iter().any(|a| a.eq_ignore_ascii_case("secure")));
        http_only += u16::from(!attrs.iter().any(|a| a.eq_ignore_ascii_case("httponly")));
    }
    AuditHeaders {
        status,
        tls_validated,
        redirect_blocked: (300..400).contains(&status),
        html: header("content-type")
            .to_ascii_lowercase()
            .starts_with("text/html"),
        hsts,
        nosniff: header("x-content-type-options")
            .trim()
            .eq_ignore_ascii_case("nosniff"),
        csp: !csp.trim().is_empty(),
        frame_protection,
        cookies_without_secure: secure,
        cookies_without_http_only: http_only,
    }
}
pub(crate) async fn audit_headers(raw: &str) -> Result<AuditHeaders, String> {
    let url = validate(raw)?;
    let client = verified_client(&url).await?;
    let response = client
        .head(url)
        .send()
        .await
        .map_err(|_| "HTTPS HEAD failed or TLS validation failed.")?;
    Ok(header_observation(
        response.status().as_u16(),
        response.headers(),
        true,
    ))
}
async fn response_text(response: reqwest::Response) -> Result<String, String> {
    if response.status().is_redirection() {
        let candidate = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| response.url().join(s).ok())
            .filter(|u| validate(u.as_str()).is_ok());
        return Err(candidate.map_or_else(||"Redirect blocked. A new valid public HTTPS URL must be approved separately.".into(),|u|format!("Redirect blocked. Ask the user to approve this exact new public URL separately: {u}")));
    }
    if !response.status().is_success() {
        return Err(format!("HTTPS status {}", response.status().as_u16()));
    }
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim();
    if !(mime.starts_with("text/")
        || matches!(
            mime,
            "application/json" | "application/xml" | "application/javascript"
        ))
    {
        return Err("Only public text or JSON responses are accepted.".into());
    }
    let body = crate::image_network::read_bounded(response, LIMIT)
        .await
        .map_err(|_| "HTTPS response exceeds the 128 KiB limit or could not be read.")?;
    let text = String::from_utf8(body).map_err(|_| "Response is not UTF-8 text.")?;
    if text.contains('\0') {
        return Err("Response is not UTF-8 text.".into());
    }
    Ok(text)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn redirect_status_and_response_size_fail_closed() {
        use std::io::{Read, Write};
        for (header,size,ok) in [("HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1/\r\nContent-Type: text/plain\r\n",0,false),("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n",32,true),("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n",LIMIT+1,false),("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n",10,false)]{
            // Local fixtures exercise response handling only; production URL validation rejects localhost.
            let listener=std::net::TcpListener::bind("127.0.0.1:0").unwrap();let addr=listener.local_addr().unwrap();let server=std::thread::spawn(move||{let (mut stream,_)=listener.accept().unwrap();let mut request=[0;4096];let _=stream.read(&mut request);let _=stream.write_all(format!("{header}Connection: close\r\nContent-Length: {size}\r\n\r\n").as_bytes());let _=stream.write_all(&vec![b'x';size]);});
            let response=Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().unwrap().get(format!("http://{addr}")).send().await.unwrap();assert_eq!(response_text(response).await.is_ok(),ok);server.join().unwrap();
        }
    }
    #[tokio::test]
    async fn audit_head_fixture_never_returns_raw_headers_or_cookie_values() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let n = stream.read(&mut request).unwrap();
            let req = std::str::from_utf8(&request[..n]).unwrap();
            assert!(req.starts_with("HEAD / "));
            assert!(
                !req.to_lowercase().contains("cookie:")
                    && !req.to_lowercase().contains("authorization:")
            );
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://127.0.0.1/private-canary\r\nSet-Cookie: session=synthetic-cookie-canary; Secure\r\nSet-Cookie: other=synthetic-second-cookie; HttpOnly\r\nStrict-Transport-Security: max-age=1000\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
        });
        // Production validation rejects this private address. Only the response parser is exercised here.
        let response = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
            .head(format!("http://{addr}/"))
            .send()
            .await
            .unwrap();
        let observation = header_observation(response.status().as_u16(), response.headers(), false);
        assert!(observation.redirect_blocked && observation.html && observation.hsts);
        assert!(!observation.tls_validated && !observation.nosniff && !observation.csp);
        assert_eq!(observation.cookies_without_secure, 1);
        assert_eq!(observation.cookies_without_http_only, 1);
        let json = serde_json::to_string(&observation).unwrap();
        for secret in [
            "private-canary",
            "synthetic-cookie-canary",
            "synthetic-second-cookie",
            "127.0.0.1",
            "session=",
        ] {
            assert!(!json.contains(secret));
        }
        server.join().unwrap();
        assert!(audit_headers(&format!("https://{addr}/")).await.is_err());
    }
    #[test]
    fn exact_public_https_only() {
        for u in [
            "https://localhost/",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://169.254.169.254/",
            "https://10.0.0.1/",
            "https://user:pw@example.com/",
            "https://example.com/a?token=secret",
            "https://example.com/a#fragment",
            "http://example.com/",
            "https://example.com:444/",
        ] {
            assert!(validate(u).is_err(), "{u}");
        }
        assert!(validate("https://example.com/").is_ok());
    }
}
