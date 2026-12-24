//! Bounded image-provider response IO; provider-supplied URLs cannot reach local networks.
use reqwest::{Client, Response, Url};
use std::{
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    time::Duration,
};
pub(crate) const MAX_IMAGE: usize = 40 * 1024 * 1024;
pub(crate) const MAX_JSON: usize = 64 * 1024 * 1024;
pub(crate) async fn read_bounded(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err("IMAGE_RESPONSE_TOO_LARGE".into());
    }
    let mut out = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "IMAGE_RESPONSE_READ_FAILED")?
    {
        if chunk.len() > limit.saturating_sub(out.len()) {
            return Err("IMAGE_RESPONSE_TOO_LARGE".into());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}
pub(crate) async fn read_text(response: Response) -> Result<String, String> {
    let limit = if response.status().is_success() {
        MAX_JSON
    } else {
        65536
    };
    String::from_utf8(read_bounded(response, limit).await?)
        .map_err(|_| "IMAGE_RESPONSE_ENCODING".into())
}
fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let a = v.octets();
            !(a[0] == 0
                || a[0] == 10
                || a[0] == 127
                || a[0] >= 224
                || (a[0] == 100 && (64..=127).contains(&a[1]))
                || (a[0] == 169 && a[1] == 254)
                || (a[0] == 172 && (16..=31).contains(&a[1]))
                || (a[0] == 192
                    && (a[1] == 168
                        || (a[1] == 0 && a[2] == 0)
                        || (a[1] == 0 && a[2] == 2)
                        || (a[1] == 88 && a[2] == 99)))
                || (a[0] == 198 && (a[1] == 18 || a[1] == 19 || (a[1] == 51 && a[2] == 100)))
                || (a[0] == 203 && a[1] == 0 && a[2] == 113))
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(v4));
            }
            let s = v.segments();
            (s[0] & 0xe000) == 0x2000
                && !(s[0] == 0x2001 && (s[1] == 0xdb8 || s[1] < 0x200))
                && s[0] != 0x2002
                && !(s[0] == 0x3fff && (s[1] & 0xf000) == 0)
        }
    }
}
pub(crate) fn public_url(raw: &str) -> Result<Url, String> {
    if raw.len() > 8192 {
        return Err("IMAGE_URL_BLOCKED".into());
    }
    let url = Url::parse(raw).map_err(|_| "IMAGE_URL_BLOCKED")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return Err("IMAGE_URL_BLOCKED".into());
    }
    let host = url
        .host_str()
        .ok_or("IMAGE_URL_BLOCKED")?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
    {
        return Err("IMAGE_URL_BLOCKED".into());
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if !public_ip(ip) {
            return Err("IMAGE_URL_BLOCKED".into());
        }
    }
    Ok(url)
}
pub(crate) fn validated_addresses(addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, String> {
    if addrs.is_empty()
        || addrs.len() > 64
        || addrs.iter().any(|a| a.port() != 443 || !public_ip(a.ip()))
    {
        return Err("IMAGE_URL_BLOCKED".into());
    }
    Ok(addrs)
}
pub(crate) async fn fetch_public_image(raw: &str) -> Result<(Vec<u8>, Option<String>), String> {
    let mut url = public_url(raw)?;
    for hop in 0..=5 {
        let host = url
            .host_str()
            .ok_or("IMAGE_URL_BLOCKED")?
            .trim_matches(['[', ']'])
            .to_owned();
        let resolver_host = host.clone();
        let addrs = tokio::time::timeout(
            Duration::from_secs(10),
            tokio::task::spawn_blocking(move || {
                (resolver_host.as_str(), 443)
                    .to_socket_addrs()
                    .map(|a| a.collect::<Vec<_>>())
            }),
        )
        .await
        .map_err(|_| "IMAGE_DNS_FAILED")?
        .map_err(|_| "IMAGE_DNS_FAILED")?
        .map_err(|_| "IMAGE_DNS_FAILED")?;
        let addrs = validated_addresses(addrs)?;
        // Pin the validated DNS answer for the actual TLS connection. Disable proxies and automatic redirects.
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(90))
            .resolve_to_addrs(&host, &addrs)
            .build()
            .map_err(|_| "IMAGE_HTTP_CLIENT")?;
        let response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| "IMAGE_DOWNLOAD_FAILED")?;
        if response.status().is_redirection() {
            if hop == 5 {
                return Err("IMAGE_REDIRECT_LIMIT".into());
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|s| s.to_str().ok())
                .ok_or("IMAGE_URL_BLOCKED")?;
            url = public_url(
                url.join(location)
                    .map_err(|_| "IMAGE_URL_BLOCKED")?
                    .as_str(),
            )?;
            continue;
        }
        if !response.status().is_success() {
            return Err(format!("IMAGE_HTTP_STATUS:{}", response.status().as_u16()));
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or(s).to_owned());
        return Ok((read_bounded(response, MAX_IMAGE).await?, mime));
    }
    Err("IMAGE_REDIRECT_LIMIT".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    #[test]
    fn rejects_local_urls_and_alternate_ip_forms() {
        for u in [
            "http://example.com/a",
            "https://localhost/a",
            "https://x.local/a",
            "https://127.1/a",
            "https://2130706433/a",
            "https://0x7f000001/a",
            "https://[::1]/a",
            "https://[::ffff:127.0.0.1]/a",
            "https://10.1.2.3/a",
            "https://169.254.169.254/a",
            "https://100.64.0.1/a",
            "https://192.168.1.1/a",
            "https://198.19.1.1/a",
            "https://u:p@example.com/a",
            "https://example.com:8443/a",
            "file:///a",
        ] {
            assert!(public_url(u).is_err(), "{u}")
        }
        assert!(public_url("https://cdn.example.com/a.png?signature=test").is_ok());
    }
    #[test]
    fn mixed_dns_and_redirects_cannot_bypass() {
        let public = "8.8.8.8:443".parse().unwrap();
        assert!(validated_addresses(vec![public]).is_ok());
        assert!(validated_addresses(vec![public, "127.0.0.1:443".parse().unwrap()]).is_err());
        let start = public_url("https://cdn.example.com/a").unwrap();
        assert!(public_url(start.join("http://127.0.0.1/").unwrap().as_str()).is_err());
        assert!(validated_addresses(vec!["[fd00::1]:443".parse().unwrap()]).is_err());
        assert!(validated_addresses(vec!["[2606:4700:4700::1111]:443".parse().unwrap()]).is_ok());
    }
    #[tokio::test]
    async fn streaming_limits_check_unknown_length_and_control() {
        for (bytes, limit, ok) in [(12, 16, true), (40, 16, false)] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let thread = std::thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let mut b = [0; 1024];
                let _ = s.read(&mut b);
                let body = vec![b'x'; bytes];
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
                let _ = s.write_all(&body);
            });
            let response = Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(format!("http://{addr}"))
                .send()
                .await
                .unwrap();
            assert_eq!(read_bounded(response, limit).await.is_ok(), ok);
            thread.join().unwrap();
        }
    }
}
