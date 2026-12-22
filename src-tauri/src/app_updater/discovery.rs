use super::{find_installer_asset, github_client, is_newer_version, parse_semver};
use serde_json::{json, Value};

const RELEASES: &str = "https://github.com/melonqww/CosmoCode/releases";
const ASSET_PREFIX: &str = "/melonqww/CosmoCode/releases/download/";

async fn text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("GitHub HTTP {}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("GitHub release response exceeds 2 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

// Only extract quoted hrefs from actual link/anchor start tags. Release notes are
// XML-escaped in Atom and therefore cannot introduce release entries or assets.
fn hrefs<'a>(body: &'a str, element: &str) -> Vec<&'a str> {
    body.split(&format!("<{element} "))
        .skip(1)
        .filter_map(|tail| tail.split_once('>').map(|(tag, _)| tag))
        .filter_map(|tag| {
            let tail = tag.split_once("href=")?.1;
            let quote = tail.chars().next()?;
            if quote != '\'' && quote != '"' {
                return None;
            }
            tail[1..].split_once(quote).map(|(href, _)| href)
        })
        .collect()
}

fn release_tags(feed: &str, current: &str) -> Result<Vec<String>, String> {
    if !feed.contains("<feed ") || !feed.contains("</feed>") {
        return Err("Invalid GitHub release feed".into());
    }
    let prefix = format!("{RELEASES}/tag/");
    let mut all = Vec::new();
    for href in hrefs(feed, "link") {
        let Some(tag) = href.strip_prefix(&prefix) else {
            continue;
        };
        if !tag.is_empty()
            && tag
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
            && parse_semver(tag).is_some()
        {
            all.push(tag.to_string());
        }
    }
    if all.is_empty() {
        return Err("GitHub release feed contains no supported versions".into());
    }
    all.retain(|tag| is_newer_version(tag, current));
    all.sort_by_key(|tag| std::cmp::Reverse((parse_semver(tag), !tag.contains('-'))));
    all.dedup();
    all.truncate(15);
    Ok(all)
}

fn assets(html: &str, tag: &str) -> Result<Vec<Value>, String> {
    if !html.contains("</ul>") {
        return Err("Invalid GitHub release asset list".into());
    }
    let prefix = format!("{ASSET_PREFIX}{tag}/");
    Ok(hrefs(html, "a")
        .into_iter()
        .filter_map(|href| {
            let name = href.strip_prefix(&prefix)?;
            // Published application assets have simple ASCII basenames. Never
            // interpret arbitrary feed content as a URL or a local filename.
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
            {
                return None;
            }
            Some(json!({"name": name, "browser_download_url": format!("https://github.com{href}")}))
        })
        .collect())
}

async fn public_releases(client: &reqwest::Client, current: &str) -> Result<Vec<Value>, String> {
    let feed = text(client, &format!("{RELEASES}.atom")).await?;
    for tag in release_tags(&feed, current)? {
        let html = text(client, &format!("{RELEASES}/expanded_assets/{tag}")).await?;
        let release = json!({
            "tag_name": tag, "name": format!("CosmoCode {}", tag.trim_start_matches('v')),
            "html_url": format!("{RELEASES}/tag/{tag}"), "draft": false,
            "prerelease": tag.contains('-'), "assets": assets(&html, &tag)?,
        });
        if find_installer_asset(&release).is_some() {
            if !release["assets"].as_array().unwrap().iter().any(|asset| {
                asset["name"]
                    .as_str()
                    .is_some_and(|name| name.to_ascii_lowercase().contains("sha256"))
            }) {
                return Err("Public release has no SHA-256 checksum asset".into());
            }
            return Ok(vec![release]);
        }
    }
    Ok(vec![])
}

pub(super) async fn releases_from(
    client: &reqwest::Client,
    api: &str,
    current: &str,
    fallback: impl AsyncFnOnce() -> Result<Vec<Value>, String>,
) -> Result<Vec<Value>, String> {
    let primary: Result<Vec<Value>, String> = async {
        let body = text(client, api).await?;
        let value: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        value
            .as_array()
            .cloned()
            .ok_or_else(|| "Invalid GitHub Releases response".into())
    }
    .await;
    match primary {
        Ok(releases) => Ok(releases),
        Err(primary) => fallback().await.map_err(|secondary| format!(
            "Не удалось проверить обновления: {primary}. Резервный источник: {secondary} (версия {current})."
        )),
    }
}

pub(super) async fn releases(current: &str) -> Result<Vec<Value>, String> {
    let client = github_client()?;
    releases_from(&client, super::REPO_API_RELEASES, current, async || {
        public_releases(&client, current).await
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn http_fixture(status: u16, body: &'static str) -> String {
        use std::io::{Read, Write};
        let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", socket.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = socket.accept().unwrap();
            let mut request = [0; 4096];
            let _ = stream.read(&mut request);
            write!(stream, "HTTP/1.1 {status} Fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        url
    }

    #[tokio::test]
    async fn failed_api_uses_fallback_and_never_reports_a_failed_check_as_up_to_date() {
        let client = github_client().unwrap();
        for (status, body) in [
            (403, "API rate limit exceeded"),
            (429, "slow down"),
            (200, "{\"message\":\"unexpected\"}"),
        ] {
            let found = releases_from(&client, &http_fixture(status, body), "0.3.0", async || {
                Ok(vec![json!({"tag_name":"v0.4.1-beta"})])
            })
            .await
            .unwrap();
            assert_eq!(found[0]["tag_name"], "v0.4.1-beta");
        }
        let error = releases_from(
            &client,
            &http_fixture(403, "rate limit"),
            "0.3.0",
            async || Err("network unavailable".into()),
        )
        .await
        .unwrap_err();
        assert!(error.contains("403") && error.contains("network unavailable"));
        let found = releases_from(&client, &http_fixture(200, "[]"), "0.3.0", async || {
            panic!("valid API must not trigger fallback")
        })
        .await
        .unwrap();
        assert!(found.is_empty());
    }

    #[test]
    fn public_feed_includes_beta_and_stable_without_trusting_notes() {
        let feed = format!("<feed xmlns='atom'><link href='{RELEASES}/tag/v0.4.1-beta'/><link href='{RELEASES}/tag/v1.0.0'/><link href='{RELEASES}/tag/v0.3.0'/>&lt;link href='{RELEASES}/tag/v99.0.0'/&gt;<link href='https://evil.invalid/tag/v88.0.0'/></feed>");
        assert_eq!(
            release_tags(&feed, "0.3.0").unwrap(),
            ["v1.0.0", "v0.4.1-beta"]
        );
        assert!(release_tags(&feed, "1.0.0").unwrap().is_empty());
        assert!(release_tags("<html>rate limited</html>", "0.3.0").is_err());
    }

    #[test]
    fn public_assets_only_accept_current_release_files() {
        let html = format!("<ul><a href='{ASSET_PREFIX}v0.4.1-beta/CosmoCode_0.4.1_x64-setup.exe'>setup</a><a href='{ASSET_PREFIX}v0.4.1-beta/SHA256SUMS.txt'>sum</a><a href='{ASSET_PREFIX}v0.3.0/old.exe'>old</a><a href='https://evil.invalid/setup.exe'>evil</a></ul>");
        let found = assets(&html, "v0.4.1-beta").unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[1]["name"], "SHA256SUMS.txt");
    }

    #[tokio::test]
    #[ignore = "requires public GitHub network access; checks discovery only, never installs"]
    async fn live_public_beta_discovery() {
        let found = public_releases(&github_client().unwrap(), "0.3.0")
            .await
            .unwrap();
        let (_, installer, version) = super::super::select_latest_release(&found, "0.3.0").unwrap();
        assert!(is_newer_version(&version, "0.3.0"));
        println!("Public fallback: {version}, {}", installer["name"]);
    }

    #[tokio::test]
    #[ignore = "requires public GitHub network access; checks API/fallback and published checksum, never installs"]
    async fn live_update_from_030() {
        let found = releases("0.3.0").await.unwrap();
        let (release, installer, version) =
            super::super::select_latest_release(&found, "0.3.0").unwrap();
        let checksum = release["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["name"] == "SHA256SUMS.txt")
            .unwrap();
        let body = text(
            &github_client().unwrap(),
            checksum["browser_download_url"].as_str().unwrap(),
        )
        .await
        .unwrap();
        let name = installer["name"].as_str().unwrap();
        assert!(super::super::extract_sha256_for_asset(&body, name).is_some());
        println!("0.3.0 -> {version}; installer={name}; published SHA-256 found");
    }
}
