mod cache;
mod metadata;
use base64::{engine::general_purpose::STANDARD, Engine};
use cache::fetch;
pub(crate) use metadata::normalize;
#[allow(unused_imports)] // Preserve the existing facade while metadata uses it internally.
pub use metadata::quant_from_name;
#[cfg(test)]
use metadata::{censorship, family, languages};
use metadata::{families, language_codes, matches_family};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

const ORIGIN: &str = "https://huggingface.co";
#[derive(Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    #[serde(default)]
    search: String,
    #[serde(default)]
    families: Vec<String>,
    #[serde(default)]
    quants: Vec<String>,
    #[serde(default)]
    exclude_repos: Vec<String>,
    max_parameters: Option<f64>,
    max_bytes: Option<u64>,
    #[serde(default)]
    sort: String,
    #[serde(default)]
    task: String,
    #[serde(default)]
    censorship: String,
    #[serde(default)]
    language: String,
    #[serde(default)]
    compatible_only: bool,
    limit: usize,
    cursor: Option<String>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Variant {
    pub quant: String,
    pub files: Vec<String>,
    pub bytes: Option<u64>,
    pub complete: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub name: String,
    pub family: String,
    pub billions: f64,
    pub variants: Vec<Variant>,
    pub task: String,
    pub downloads: u64,
    pub gated: bool,
    #[serde(default)]
    pub license: String,
    pub censorship: String,
    pub format: String,
    pub languages: Vec<String>,
    #[serde(default)]
    pub speech_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_companion_bytes: Option<u64>,
    #[serde(default)]
    pub image_recipe_verified: bool,
    #[serde(default)]
    pub image_companions_required: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    items: Vec<Model>,
    next_cursor: Option<String>,
    scanned: usize,
    stale: bool,
    partial_errors: usize,
}
#[derive(Serialize, Deserialize)]
struct Cursor {
    url: String,
    offset: usize,
    key: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Cached {
    at: u64,
    data: Value,
    next: Option<String>,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn allowed_url(value: &str) -> bool {
    reqwest::Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("huggingface.co")
            && url.port_or_known_default() == Some(443)
            && url.username().is_empty()
            && url.password().is_none()
            && url.path().starts_with("/api/models")
            && url.fragment().is_none()
    })
}
pub fn valid_repo(id: &str) -> bool {
    let parts: Vec<_> = id.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.len() <= 96
                && !part.contains("..")
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
}
pub fn valid_hf_tag(tag: &str) -> bool {
    let Some(rest) = tag
        .strip_prefix("hf.co/")
        .or_else(|| tag.strip_prefix("huggingface.co/"))
    else {
        return false;
    };
    let Some((repo, quant)) = rest.rsplit_once(':') else {
        return false;
    };
    valid_repo(repo)
        && !quant.is_empty()
        && quant.len() <= 32
        && quant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
async fn details(root: &std::path::Path, id: &str) -> Result<(Model, bool), String> {
    if !valid_repo(id) {
        return Err("hf_invalid_model".into());
    }
    if let Some(model) = crate::model_library::image_catalog::models()
        .into_iter()
        .find(|m| m.id.eq_ignore_ascii_case(id))
    {
        return Ok((model, false));
    }
    let (data, stale) = fetch(root, &format!("{ORIGIN}/api/models/{id}?blobs=true")).await?;
    Ok((normalize(&data.data).ok_or("hf_no_gguf")?, stale))
}
#[tauri::command]
pub async fn hf_model_files(app: tauri::AppHandle, id: String) -> Result<Model, String> {
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    details(&root, &id).await.map(|(model, _)| model)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Facets {
    families: Vec<String>,
    quants: Vec<String>,
    at: u64,
}
#[tauri::command]
pub async fn hf_catalog_facets(app: tauri::AppHandle, task: String) -> Result<Facets, String> {
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(40), facets(&root, &task))
        .await
        .map_err(|_| "hf_network".to_string())?
}
async fn facets(root: &std::path::Path, task: &str) -> Result<Facets, String> {
    let file = root.join(format!(
        "hf-facets-{:x}.json",
        Sha256::digest(task.as_bytes())
    ));
    let saved = std::fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Facets>(&bytes).ok());
    if let Some(ref cached) = saved {
        if now().saturating_sub(cached.at) < 3600 {
            return Ok(cached.clone());
        }
    }
    let result = async {
        let mut cursor = None;
        let mut family_names = std::collections::BTreeSet::new();
        let mut quants = std::collections::BTreeSet::new();
        for _ in 0..3 {
            let page = catalog(
                root,
                Query {
                    task: task.into(),
                    limit: 48,
                    cursor,
                    ..Default::default()
                },
            )
            .await?;
            for model in page.items {
                family_names.insert(model.family);
                for variant in model.variants {
                    quants.insert(variant.quant);
                }
            }
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        Ok::<Facets, String>(Facets {
            families: family_names.into_iter().collect(),
            quants: quants.into_iter().collect(),
            at: now(),
        })
    }
    .await;
    match result {
        Ok(value) => {
            let _ = std::fs::create_dir_all(root);
            if let Ok(bytes) = serde_json::to_vec(&value) {
                let _ = std::fs::write(file, bytes);
            }
            Ok(value)
        }
        Err(error) => saved.ok_or(error),
    }
}

pub async fn validate_download(app: &tauri::AppHandle, tag: &str) -> Result<(), String> {
    if !valid_hf_tag(tag) {
        return Err("hf_invalid_model".into());
    }
    let (id, quant) = tag
        .strip_prefix("hf.co/")
        .or_else(|| tag.strip_prefix("huggingface.co/"))
        .unwrap()
        .rsplit_once(':')
        .unwrap();
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let (model, stale) = details(&root, id).await?;
    validate_download_model(&model, quant, stale)
}
fn validate_download_model(model: &Model, quant: &str, stale: bool) -> Result<(), String> {
    if stale {
        return Err("hf_network".into());
    }
    if model.gated {
        return Err("hf_access".into());
    }
    // Curated primary recipes authorize only their exact weight variants.
    // Companion sizes are discovered separately and never authorize a primary download.
    if !matches!(
        model.task.as_str(),
        "" | "text-generation" | "image-text-to-text"
    ) && !(model.task == "text-to-image"
        && model.image_recipe_verified
        && crate::model_library::image_catalog::primary_variant_supported(&model.id, quant))
    {
        return Err("hf_no_variant".into());
    }
    if !model
        .variants
        .iter()
        .any(|variant| variant.quant.eq_ignore_ascii_case(quant) && variant.complete)
    {
        return Err("hf_no_variant".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn hf_catalog(app: tauri::AppHandle, query: Query) -> Result<Page, String> {
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(40), catalog(&root, query))
        .await
        .map_err(|_| "hf_network".to_string())?
}
// Small batches preserve upstream ordering and do not leave detached requests behind.
async fn load_batch<T, F, Fut>(items: Vec<T>, load: F) -> Vec<Fut::Output>
where
    F: Fn(T) -> Fut,
    Fut: std::future::Future,
{
    let mut items = items.into_iter();
    let mut output = Vec::new();
    loop {
        let (a, b, c) = (items.next(), items.next(), items.next());
        if a.is_none() {
            break;
        }
        let loader = &load;
        let one = |item: Option<T>| async move {
            match item {
                Some(item) => Some(loader(item).await),
                None => None,
            }
        };
        let (a, b, c) = tokio::join!(one(a), one(b), one(c));
        output.extend([a, b, c].into_iter().flatten());
    }
    output
}

async fn catalog(root: &std::path::Path, mut query: Query) -> Result<Page, String> {
    if query.search.len() > 200
        || query.families.len() > 128
        || query.quants.len() > 256
        || query.limit == 0
        || query.limit > 48
        || query
            .max_parameters
            .is_some_and(|n| !n.is_finite() || n < 0.0)
    {
        return Err("hf_invalid_query".into());
    }
    if !matches!(
        query.task.as_str(),
        "" | "text-generation"
            | "image-text-to-text"
            | "text-to-image"
            | "text-to-video"
            | "text-to-audio"
            | "automatic-speech-recognition"
    ) {
        return Err("hf_invalid_query".into());
    }
    if !matches!(
        query.censorship.as_str(),
        "" | "all" | "censored" | "uncensored" | "unknown"
    ) {
        return Err("hf_invalid_query".into());
    }
    if !matches!(query.language.as_str(), "" | "unknown")
        && !language_codes().contains(&query.language)
    {
        return Err("hf_invalid_query".into());
    }
    if query.task == "text-to-image" {
        let token = query.cursor.take();
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&query).map_err(|_| "hf_invalid_query")?)
        );
        let offset = match token {
            None => 0,
            Some(cursor) => {
                if cursor.len() > 100 {
                    return Err("hf_invalid_cursor".into());
                }
                let (offset, supplied) = cursor.split_once(':').ok_or("hf_invalid_cursor")?;
                if supplied != key {
                    return Err("hf_invalid_cursor".into());
                }
                offset.parse::<usize>().map_err(|_| "hf_invalid_cursor")?
            }
        };
        let search = query.search.trim().to_ascii_lowercase();
        let mut items = crate::model_library::image_catalog::models();
        let scanned = items.len();
        items.retain_mut(|model| {
            model.variants.retain(|v| {
                (query.quants.is_empty() || query.quants.contains(&v.quant))
                    && query.max_bytes.is_none_or(|max| {
                        v.bytes.is_some_and(|b| {
                            b.saturating_add(model.image_companion_bytes.unwrap_or(0)) <= max
                        })
                    })
            });
            !model.variants.is_empty()
                && (search.is_empty()
                    || format!("{} {}", model.id, model.name)
                        .to_ascii_lowercase()
                        .contains(&search))
                && (query.families.is_empty() || query.families.contains(&model.family))
                && !query
                    .exclude_repos
                    .iter()
                    .any(|id| id.eq_ignore_ascii_case(&model.id))
                && query
                    .max_parameters
                    .is_none_or(|max| model.billions > 0.0 && model.billions <= max)
                && matches!(query.language.as_str(), "" | "unknown")
                && matches!(query.censorship.as_str(), "" | "all" | "unknown")
        });
        if query.sort == "name" {
            items.sort_by(|a, b| a.name.cmp(&b.name));
        }
        if offset > items.len() {
            return Err("hf_invalid_cursor".into());
        }
        let end = offset.saturating_add(query.limit).min(items.len());
        let next_cursor = (end < items.len()).then(|| format!("{end}:{key}"));
        let items = items.into_iter().skip(offset).take(query.limit).collect();
        return Ok(Page {
            items,
            next_cursor,
            scanned,
            stale: false,
            partial_errors: 0,
        });
    }
    let gguf_only = matches!(
        query.task.as_str(),
        "" | "text-generation" | "image-text-to-text"
    );
    let seed = if query.search.trim().is_empty() && query.families.len() == 1 {
        families()
            .iter()
            .find(|family| family.name == query.families[0])
            .and_then(|family| family.search.as_deref())
    } else {
        None
    };
    let token = query.cursor.take();
    let key = serde_json::to_string(&query).map_err(|_| "hf_invalid_query")?;
    let mut url = reqwest::Url::parse(&format!("{ORIGIN}/api/models")).unwrap();
    {
        let mut params = url.query_pairs_mut();
        params.append_pair(
            "limit",
            &if query.families.is_empty()
                && query.quants.is_empty()
                && query.max_bytes.is_none()
                && !query.compatible_only
            {
                query.limit.clamp(12, 48)
            } else {
                48
            }
            .to_string(),
        );
        let mut filters = Vec::new();
        if gguf_only {
            filters.push("gguf");
        }
        if !matches!(query.language.as_str(), "" | "unknown") {
            filters.push(&query.language);
        }
        if !filters.is_empty() {
            params.append_pair("filter", &filters.join(","));
        }
        if let Some(search) = seed {
            params.append_pair("search", search);
        } else if !query.search.trim().is_empty() {
            params.append_pair("search", query.search.trim());
        }
        if !query.task.is_empty() {
            params.append_pair("pipeline_tag", &query.task);
        }
        params
            .append_pair(
                "sort",
                match query.sort.as_str() {
                    "name" => "id",
                    "newest" => "lastModified",
                    _ => "downloads",
                },
            )
            .append_pair("direction", if query.sort == "name" { "1" } else { "-1" });
        for field in [
            "siblings",
            "gguf",
            "tags",
            "downloads",
            "pipeline_tag",
            "gated",
            "safetensors",
        ] {
            params.append_pair("expand[]", field);
        }
    }
    let mut cursor = Cursor {
        url: url.to_string(),
        offset: 0,
        key: key.clone(),
    };
    if let Some(token) = token {
        if token.len() > 20000 {
            return Err("hf_invalid_cursor".into());
        }
        cursor = serde_json::from_slice(&STANDARD.decode(token).map_err(|_| "hf_invalid_cursor")?)
            .map_err(|_| "hf_invalid_cursor")?;
        if cursor.key != key || cursor.offset > 50 || !allowed_url(&cursor.url) {
            return Err("hf_invalid_cursor".into());
        }
    }
    let mut items = Vec::new();
    let mut scanned = 0;
    let mut stale = false;
    let next_cursor;
    let mut detail_requests = 0;
    let mut partial_errors = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(35);
    // Continue through upstream pages when filters are sparse, with a bounded amount of work per request.
    loop {
        let fetched = tokio::time::timeout_at(deadline, fetch(root, &cursor.url)).await;
        let (batch, old) = match fetched {
            Ok(Ok(value)) => value,
            failure => {
                if items.is_empty() {
                    return Err(match failure {
                        Ok(Err(error)) => error,
                        _ => "hf_network".into(),
                    });
                }
                partial_errors += 1;
                next_cursor = Some(STANDARD.encode(serde_json::to_vec(&cursor).unwrap()));
                break;
            }
        };
        stale |= old;
        let rows = batch.data.as_array().ok_or("hf_response")?;
        let mut offset = cursor.offset;
        while offset < rows.len()
            && items.len() < query.limit
            && scanned < 300
            && detail_requests < 24
            && tokio::time::Instant::now() < deadline
        {
            let mut pending = Vec::new();
            while offset < rows.len()
                && items.len() + pending.len() < query.limit
                && pending.len() < 3
                && scanned < 300
                && detail_requests < 24
            {
                let data = &rows[offset];
                offset += 1;
                scanned += 1;
                let Some(model) = normalize(data) else {
                    continue;
                };
                if query
                    .exclude_repos
                    .iter()
                    .any(|id| id.eq_ignore_ascii_case(&model.id))
                {
                    continue;
                }
                if query.task.is_empty()
                    && !matches!(
                        model.task.as_str(),
                        "" | "text-generation" | "image-text-to-text"
                    )
                {
                    continue;
                }
                if query.compatible_only {
                    if model.gated {
                        continue;
                    }
                    let installable = !model.variants.is_empty()
                        && matches!(
                            model.task.as_str(),
                            "" | "text-generation" | "image-text-to-text"
                        );
                    let has_complete_variant = model.variants.iter().any(|v| {
                        v.complete && (query.quants.is_empty() || query.quants.contains(&v.quant))
                    });
                    let speech_ok = !model.speech_files.is_empty();
                    if !speech_ok && !(installable && has_complete_variant) {
                        continue;
                    }
                }
                if !matches_family(data, &model, &query.families) {
                    continue;
                }
                if query.language == "unknown" && !model.languages.is_empty()
                    || !matches!(query.language.as_str(), "" | "unknown")
                        && !model.languages.contains(&query.language)
                {
                    continue;
                }
                if !matches!(query.censorship.as_str(), "" | "all")
                    && query.censorship != model.censorship
                {
                    continue;
                }
                if query
                    .max_parameters
                    .is_some_and(|max| model.billions <= 0.0 || model.billions > max)
                {
                    continue;
                }
                if !query.quants.is_empty()
                    && !model.variants.iter().any(|v| {
                        (!query.compatible_only || v.complete) && query.quants.contains(&v.quant)
                    })
                {
                    continue;
                }
                if query.max_bytes.is_some() {
                    detail_requests += 1;
                    pending.push(model);
                    continue;
                }
                items.push(model);
            }
            let resolved = load_batch(pending, |model: Model| async move {
                let end = deadline.min(tokio::time::Instant::now() + Duration::from_secs(8));
                tokio::time::timeout_at(end, details(root, &model.id))
                    .await
                    .map_err(|_| "hf_network".to_string())?
            })
            .await;
            for result in resolved {
                match result {
                    Ok((model, old)) => {
                        stale |= old;
                        if model.variants.iter().any(|v| {
                            v.complete
                                && (query.quants.is_empty() || query.quants.contains(&v.quant))
                                && v.bytes.is_some_and(|n| n <= query.max_bytes.unwrap())
                        }) {
                            items.push(model);
                        }
                    }
                    Err(_) => partial_errors += 1,
                }
            }
        }
        let next = if offset < rows.len() {
            Some(Cursor {
                url: cursor.url.clone(),
                offset,
                key: key.clone(),
            })
        } else {
            batch.next.map(|url| Cursor {
                url,
                offset: 0,
                key: key.clone(),
            })
        };
        if items.len() >= query.limit
            || scanned >= 300
            || detail_requests >= 24
            || next.is_none()
            || tokio::time::Instant::now() >= deadline
        {
            next_cursor = next.map(|cursor| STANDARD.encode(serde_json::to_vec(&cursor).unwrap()));
            break;
        }
        cursor = next.unwrap();
    }
    Ok(Page {
        items,
        next_cursor,
        scanned,
        stale,
        partial_errors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn size_filter_keeps_results_and_pagination_after_one_detail_failure() {
        let root = std::env::temp_dir().join(format!(
            "hf-partial-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let folder = root.join("hf-catalog-v1");
        std::fs::create_dir_all(&folder).unwrap();
        let save = |url: &str, data: Value| {
            let cached = Cached {
                at: now(),
                data,
                next: None,
            };
            std::fs::write(
                folder.join(format!("{:x}.json", Sha256::digest(url.as_bytes()))),
                serde_json::to_vec(&cached).unwrap(),
            )
            .unwrap();
        };
        let listing = "https://huggingface.co/api/models?fixture=partial";
        let models=(0..4).map(|id|serde_json::json!({"id":format!("test/model{id}"),"siblings":[{"rfilename":"model-Q4_K_M.gguf","size":10}]})).collect::<Vec<_>>();
        save(listing, serde_json::json!(models));
        for (index, model) in models.iter().enumerate() {
            save(
                &format!("https://huggingface.co/api/models/test/model{index}?blobs=true"),
                if index == 0 {
                    Value::Null
                } else {
                    model.clone()
                },
            );
        }
        let mut query = Query {
            max_bytes: Some(100),
            limit: 2,
            ..Default::default()
        };
        let cursor = Cursor {
            url: listing.into(),
            offset: 0,
            key: serde_json::to_string(&query).unwrap(),
        };
        query.cursor = Some(STANDARD.encode(serde_json::to_vec(&cursor).unwrap()));
        let page = catalog(&root, query.clone()).await.unwrap();
        assert_eq!(page.partial_errors, 1);
        assert_eq!(
            page.items.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["test/model1", "test/model2"]
        );
        query.cursor = page.next_cursor;
        let next = catalog(&root, query).await.unwrap();
        assert_eq!(
            next.items.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["test/model3"]
        );
        assert!(next.next_cursor.is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn detail_batches_bound_concurrency_preserve_order_and_keep_successes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let active = AtomicUsize::new(0);
        let peak = AtomicUsize::new(0);
        let result = load_batch((0..8).collect(), |id| {
            let active = &active;
            let peak = &peak;
            async move {
                let count = active.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(count, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(if id % 2 == 0 { 8 } else { 1 })).await;
                active.fetch_sub(1, Ordering::SeqCst);
                if id == 2 {
                    Err("unavailable")
                } else {
                    Ok(id)
                }
            }
        })
        .await;
        assert_eq!(peak.load(Ordering::SeqCst), 3);
        assert_eq!(active.load(Ordering::SeqCst), 0);
        assert_eq!(
            result
                .into_iter()
                .filter_map(Result::ok)
                .collect::<Vec<_>>(),
            vec![0, 1, 3, 4, 5, 6, 7]
        );
    }
    #[tokio::test]
    #[ignore = "Checks task-specific facets against public HF metadata; does not download model weights"]
    async fn live_task_facets() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../output/hf-live");
        let speech = facets(&root, "automatic-speech-recognition")
            .await
            .expect("Speech metadata facets");
        assert!(speech.families.contains(&"Whisper".to_owned()));
        let page = catalog(
            &root,
            Query {
                task: "automatic-speech-recognition".into(),
                limit: 48,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(page
            .items
            .iter()
            .all(|model| model.task == "automatic-speech-recognition"));
        assert!(page
            .items
            .iter()
            .all(|model| speech.families.contains(&model.family)));
        assert!(!speech.families.is_empty());
        std::fs::write(
            root.join("speech-facets.json"),
            serde_json::to_vec_pretty(&speech).unwrap(),
        )
        .unwrap();
        let chat = facets(&root, "text-generation")
            .await
            .expect("Text metadata facets");
        assert!(!chat.quants.is_empty());
        assert!(!chat.families.contains(&"Whisper".to_owned()));
        std::fs::write(
            root.join("text-facets.json"),
            serde_json::to_vec_pretty(&chat).unwrap(),
        )
        .unwrap();
    }
    #[test]
    fn validates_tags_and_cursors() {
        assert!(valid_hf_tag("hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M"));
        for bad in [
            "hf.co/../bad:Q4_K_M",
            "hf.co/user/repo:../../file",
            "https://example.com/a:b",
            "hf.co/u/repo:Q4;calc",
        ] {
            assert!(!valid_hf_tag(bad));
        }
        assert!(!allowed_url("https://evil.test/api/models"));
        assert!(!allowed_url("https://huggingface.co/api/../settings"));
    }
    #[test]
    fn speech_catalog_only_offers_whisper_ggml_files() {
        let model=normalize(&serde_json::json!({"id":"test/whisper-medium","pipeline_tag":"automatic-speech-recognition","siblings":[{"rfilename":"ggml-medium-q5_0.bin"},{"rfilename":"model.safetensors"},{"rfilename":"../ggml-base.bin"}]})).unwrap();
        assert_eq!(model.speech_files, vec!["ggml-medium-q5_0.bin"]);
        let other=normalize(&serde_json::json!({"id":"test/other-asr","pipeline_tag":"automatic-speech-recognition","siblings":[{"rfilename":"ggml-model.bin"}]})).unwrap();
        assert!(other.speech_files.is_empty());
    }
    #[test]
    fn variants_ignore_projectors_and_require_complete_shards() {
        let data = serde_json::json!({"id":"test/Qwen3.5-4B-GGUF","gguf":{"total":4200000000u64,"architecture":"qwen35"},"siblings":[{"rfilename":"model-Q4_K_M-00001-of-00002.gguf","size":10},{"rfilename":"model-Q4_K_M-00002-of-00002.gguf","size":20},{"rfilename":"mmproj-F16.gguf","size":100},{"rfilename":"model-Q8_0-00001-of-00002.gguf","size":30}]});
        let model = normalize(&data).unwrap();
        assert_eq!(model.family, "Qwen");
        assert_eq!(model.variants.len(), 2);
        assert_eq!(model.variants[0].bytes, Some(30));
        assert!(model.variants[0].complete);
        assert!(!model.variants[1].complete);
    }
    #[test]
    fn unknown_sizes_are_not_zero_and_names_are_not_quants() {
        assert_eq!(quant_from_name("Qwen3.5-4B.gguf"), None);
        assert_eq!(
            quant_from_name("UD-Q4_K_XL/model-UD-Q4_K_XL.gguf"),
            Some("UD-Q4_K_XL".into())
        );
        let model = normalize(
            &serde_json::json!({"id":"test/Llama","siblings":[{"rfilename":"model-Q4_K_M.gguf"}]}),
        )
        .unwrap();
        assert_eq!(model.variants[0].bytes, None);
        assert_eq!(
            quant_from_name("Model_4B_Q4_K_M.gguf"),
            Some("Q4_K_M".into())
        );
        assert_eq!(quant_from_name("Модель_Q4_K_M.gguf"), Some("Q4_K_M".into()));
        assert_eq!(
            family(
                &serde_json::json!({"gguf":{"architecture":"llama"}}),
                "test/Philosophy"
            ),
            "Llama"
        );
    }
    #[test]
    fn distillations_and_content_labels_are_not_lost() {
        let data = serde_json::json!({"id":"test/DeepSeek-R1-Distill-Qwen-7B-GGUF","gguf":{"architecture":"qwen2"},"siblings":[{"rfilename":"model-Q4_K_M.gguf"}]});
        let model = normalize(&data).unwrap();
        assert_eq!(model.family, "DeepSeek");
        assert!(matches_family(&data, &model, &["DeepSeek".into()]));
        assert!(matches_family(&data, &model, &["Qwen".into()]));
        assert_eq!(censorship(&Value::Null, "user/Model-Instruct"), "unknown");
        assert_eq!(
            censorship(&Value::Null, "user/Model-Uncensored"),
            "uncensored"
        );
        assert_eq!(
            censorship(&Value::Null, "user/Model-Abliterated"),
            "uncensored"
        );
        assert_eq!(censorship(&Value::Null, "user/Model-Censored"), "censored");
        assert_eq!(
            censorship(
                &serde_json::json!({"tags":["base_model:user/uncensored"]}),
                "user/Model-Instruct"
            ),
            "unknown"
        );
        let image=normalize(&serde_json::json!({"id":"test/FLUX-Image","pipeline_tag":"text-to-image","siblings":[{"rfilename":"model.safetensors"}]})).unwrap();
        assert!(image.variants.is_empty());
        assert_eq!(image.format, "Safetensors");
        assert_eq!(image.family, "FLUX");
        assert_eq!(
            languages(&serde_json::json!({"tags":["en","ru","gguf","language:kk","uncensored"]})),
            vec!["en", "ru", "kk"]
        );
        assert!(
            languages(&serde_json::json!({"id":"test/English-name","tags":["gguf"]})).is_empty()
        );
    }
    #[tokio::test]
    #[ignore = "Uses public metadata API for family and media task regression checks"]
    async fn live_family_and_media_filters() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../output/hf-live");
        let deepseek = catalog(
            &root,
            Query {
                families: vec!["DeepSeek".into()],
                limit: 4,
                ..Default::default()
            },
        )
        .await
        .expect("Targeted DeepSeek query");
        assert!(!deepseek.items.is_empty());
        assert!(deepseek
            .items
            .iter()
            .all(|model| model.family == "DeepSeek"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("deepseek.json"),
            serde_json::to_vec_pretty(&deepseek).unwrap(),
        )
        .unwrap();
        let mut media = Vec::new();
        for task in [
            "text-to-image",
            "text-to-video",
            "text-to-audio",
            "automatic-speech-recognition",
        ] {
            let page = catalog(
                &root,
                Query {
                    task: task.into(),
                    limit: 2,
                    ..Default::default()
                },
            )
            .await
            .expect("Real media task");
            assert!(!page.items.is_empty(), "No models for {task}");
            assert!(page.items.iter().all(|model| model.task == task));
            media.extend(page.items);
        }
        std::fs::write(
            root.join("media.json"),
            serde_json::to_vec_pretty(&media).unwrap(),
        )
        .unwrap();
        let uncensored = catalog(
            &root,
            Query {
                search: "uncensored".into(),
                censorship: "uncensored".into(),
                limit: 2,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!uncensored.items.is_empty());
        assert!(uncensored
            .items
            .iter()
            .all(|model| model.censorship == "uncensored"));
    }
    #[tokio::test]
    #[ignore = "Uses public metadata API for language-filter regression checks"]
    async fn live_language_filters() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../output/hf-live");
        let mut records = Vec::new();
        for (task, language) in [
            ("automatic-speech-recognition", "ru"),
            ("text-to-audio", "en"),
            ("text-to-video", "en"),
        ] {
            let page = catalog(
                &root,
                Query {
                    task: task.into(),
                    language: language.into(),
                    limit: 2,
                    ..Default::default()
                },
            )
            .await
            .expect("Real HF language query");
            assert!(
                !page.items.is_empty(),
                "No language models for {task}/{language}"
            );
            assert!(page
                .items
                .iter()
                .all(|model| model.languages.contains(&language.to_string())));
            records.extend(page.items);
        }
        std::fs::write(
            root.join("languages.json"),
            serde_json::to_vec_pretty(&records).unwrap(),
        )
        .unwrap();
    }
    #[tokio::test]
    #[ignore = "Uses public Hugging Face metadata API; never downloads weights"]
    async fn live_catalog_and_files() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../output/hf-live");
        let query = Query {
            search: "Qwen3.5-4B".into(),
            families: vec!["Qwen".into()],
            quants: vec!["Q4_K_M".into()],
            max_parameters: Some(8.0),
            limit: 4,
            sort: "popular".into(),
            ..Default::default()
        };
        let page = catalog(&root, query.clone())
            .await
            .expect("Live Hugging Face page");
        assert!(!page.items.is_empty());
        // Family filters include a published distillation's backbone; its displayed
        // family remains DeepSeek (see distillations_and_content_labels_are_not_lost).
        assert!(
            page.items.iter().all(|model| (model.family == "Qwen"
                || (model.family == "DeepSeek" && model.name.to_lowercase().contains("qwen")))
                && model.billions > 0.0
                && model.billions <= 8.0
                && model
                    .variants
                    .iter()
                    .any(|variant| variant.quant == "Q4_K_M")),
            "Unexpected live model metadata: {}",
            serde_json::to_string(&page).unwrap()
        );
        let (files, _) = details(&root, "unsloth/Qwen3.5-4B-GGUF")
            .await
            .expect("Real GGUF file sizes");
        assert!(files
            .variants
            .iter()
            .any(|variant| variant.quant == "Q4_K_M"
                && variant.complete
                && variant.bytes.is_some_and(|bytes| bytes > 1_000_000)));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("page.json"),
            serde_json::to_vec_pretty(&page).unwrap(),
        )
        .unwrap();
        std::fs::write(
            root.join("files.json"),
            serde_json::to_vec_pretty(&files).unwrap(),
        )
        .unwrap();
        if let Some(cursor) = page.next_cursor.clone() {
            let next = catalog(
                &root,
                Query {
                    cursor: Some(cursor),
                    ..query
                },
            )
            .await
            .unwrap();
            assert!(next
                .items
                .iter()
                .all(|model| !page.items.iter().any(|old| old.id == model.id)));
            std::fs::write(
                root.join("next.json"),
                serde_json::to_vec_pretty(&next).unwrap(),
            )
            .unwrap();
        }
        let disk = catalog(
            &root,
            Query {
                search: "unsloth/Qwen3.5-4B-GGUF".into(),
                quants: vec!["Q4_K_M".into()],
                max_bytes: Some(4 * 1024 * 1024 * 1024),
                limit: 4,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!disk.items.is_empty());
        assert!(disk
            .items
            .iter()
            .all(|model| model
                .variants
                .iter()
                .any(|variant| variant.quant == "Q4_K_M"
                    && variant
                        .bytes
                        .is_some_and(|size| size <= 4 * 1024 * 1024 * 1024))));
        let popular = catalog(
            &root,
            Query {
                limit: 48,
                ..Default::default()
            },
        )
        .await
        .expect("Default global catalog");
        assert!(!popular.items.is_empty());
        std::fs::write(
            root.join("popular.json"),
            serde_json::to_vec_pretty(&popular).unwrap(),
        )
        .unwrap();
        if let Some(cursor) = popular.next_cursor.clone() {
            let next = catalog(
                &root,
                Query {
                    limit: 48,
                    cursor: Some(cursor),
                    ..Default::default()
                },
            )
            .await
            .expect("Upstream Link cursor");
            assert!(next
                .items
                .iter()
                .all(|model| !popular.items.iter().any(|old| old.id == model.id)));
        }
        for sort in ["name", "newest"] {
            assert!(!catalog(
                &root,
                Query {
                    limit: 2,
                    sort: sort.into(),
                    ..Default::default()
                }
            )
            .await
            .expect("Real HF sorting")
            .items
            .is_empty());
        }
        println!(
            "Live metadata: {} models; {} quants; disk filter verified",
            page.items.len(),
            files.variants.len()
        );
    }
}

#[cfg(test)]
mod curated_image_catalog_tests {
    use super::*;
    #[test]
    fn actual_download_validation_accepts_only_curated_image_variants() {
        for model in crate::model_library::image_catalog::models() {
            for variant in &model.variants {
                assert!(valid_hf_tag(&format!(
                    "hf.co/{}:{}",
                    model.id, variant.quant
                )));
                assert!(validate_download_model(&model, &variant.quant, false).is_ok());
            }
            assert!(validate_download_model(&model, "wrong-quant", false).is_err());
            let mut generic = model.clone();
            assert!(generic.image_companion_bytes.is_none());
            generic.image_recipe_verified = false;
            assert!(validate_download_model(&generic, &generic.variants[0].quant, false).is_err());
            generic.id = "untrusted/fake-image".into();
            generic.image_recipe_verified = true;
            generic.image_companion_bytes = Some(1);
            assert!(validate_download_model(&generic, &generic.variants[0].quant, false).is_err());
        }
    }
    #[tokio::test]
    async fn offline_image_catalog_is_bounded_and_filtered() {
        let root = std::env::temp_dir();
        let page = catalog(
            &root,
            Query {
                task: "text-to-image".into(),
                limit: 12,
                compatible_only: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(page.items.len(), 12);
        let next = page
            .next_cursor
            .clone()
            .expect("image catalog has more than one page");
        let second = catalog(
            &root,
            Query {
                task: "text-to-image".into(),
                limit: 12,
                compatible_only: true,
                cursor: Some(next),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(!second.items.is_empty());
        assert!(second
            .items
            .iter()
            .all(|m| !page.items.iter().any(|p| p.id == m.id)));
        assert!(page.items.iter().all(|m| m.image_recipe_verified
            && m.image_companion_bytes.is_none()
            && m.variants.iter().all(|v| v.complete)));
        let mut ids = std::collections::HashSet::new();
        let mut cursor = None;
        loop {
            let page = catalog(
                &root,
                Query {
                    task: "text-to-image".into(),
                    limit: 4,
                    cursor,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            for model in page.items {
                assert!(ids.insert(model.id));
            }
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(ids.len(), 39);
        assert!(catalog(
            &root,
            Query {
                task: "text-to-image".into(),
                limit: 4,
                cursor: Some("100:invalid".into()),
                ..Default::default()
            }
        )
        .await
        .is_err());
        let page = catalog(
            &root,
            Query {
                task: "text-to-image".into(),
                search: "Z-Image".into(),
                quants: vec!["Q3_K".into()],
                limit: 12,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].variants.len(), 1);
        let page = catalog(
            &root,
            Query {
                task: "text-to-image".into(),
                search: "unverified".into(),
                limit: 12,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(page.items.is_empty());
    }
}
