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
pub(crate) async fn fetch(raw: &str) -> Result<String, String> {
    let url = validate(raw)?;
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
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .resolve_to_addrs(&host, &addrs)
        .build()
        .map_err(|_| "HTTPS client unavailable.")?;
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
