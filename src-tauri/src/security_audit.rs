//! Bounded defensive evidence collection. This is not an exploitation or penetration-testing tool.
//! The authorization comes from the dedicated user dialog, never from model tool calls.
use crate::{
    agent_file_scope::{is_reparse, AgentFileScope},
    history, storage, test_environment,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;

const MISSING: &str = "Audit scope not available.";
const CANCELLED: &str = "Audit cancelled.";
const MAX_ENTRIES: usize = 4096;
const MAX_FILES: usize = 500;
const MAX_FILE: usize = 128 * 1024;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_FINDINGS: usize = 32;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AuditRequest {
    request_id: String,
    authorized: bool,
    chat_id: Option<String>,
    project_id: Option<String>,
    target: AuditTarget,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum AuditTarget {
    Project {
        root: String,
    },
    TestEnvironment {
        #[serde(rename = "environmentId")]
        environment_id: String,
    },
    Site {
        url: String,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Finding {
    id: String,
    rule: &'static str,
    severity: &'static str,
    confidence: &'static str,
    source: String,
    line: Option<usize>,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditReport {
    files_examined: usize,
    bytes_read: usize,
    manifests: usize,
    truncated: bool,
    findings: Vec<Finding>,
    site: Option<crate::test_environment_network::AuditHeaders>,
}
impl AuditReport {
    fn finding(
        &mut self,
        rule: &'static str,
        severity: &'static str,
        confidence: &'static str,
        source: &str,
        line: Option<usize>,
    ) {
        if self.findings.len() >= MAX_FINDINGS {
            self.truncated = true;
            return;
        }
        let id = format!("F-{:02}", self.findings.len() + 1);
        self.findings.push(Finding {
            id,
            rule,
            severity,
            confidence,
            source: source.to_owned(),
            line,
        });
    }
    fn model_evidence(&self) -> Value {
        // No filesystem names, URL, arbitrary header values, source snippets or credentials in a
        // provider request. The user's local report maps the identifiers back to their source.
        json!({"filesExamined":self.files_examined,"bytesRead":self.bytes_read,"manifests":self.manifests,
            "truncated":self.truncated,"site":self.site,"findings":self.findings.iter().map(|f|json!({
                "id":f.id,"rule":f.rule,"severity":f.severity,"confidence":f.confidence,"line":f.line,
            })).collect::<Vec<_>>()})
    }
}
#[derive(Default)]
pub(crate) struct AuditState {
    entries: Mutex<HashMap<String, Entry>>,
    cancelled: Mutex<HashMap<String, Instant>>,
}
struct Entry {
    cancel: Arc<Cancel>,
    request: AuditRequest,
    started: Instant,
    result: Option<(String, AuditReport)>,
}
#[derive(Default)]
struct Cancel {
    flag: AtomicBool,
    notify: Notify,
}
impl Cancel {
    fn cancelled(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }
    fn stop(&self) {
        self.flag.store(true, Ordering::Release);
        self.notify.notify_one();
    }
    fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }
}
enum Scope {
    Files {
        root: PathBuf,
        guard: AgentFileScope,
    },
    Environment {
        storage: PathBuf,
        session: test_environment::SessionScope,
        id: String,
    },
    Site(String),
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn unavailable() -> String {
    MISSING.into()
}
fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}
fn permitted(project: &Value, chat: &Value, key: &str) -> bool {
    project["agentAccess"][key] != false && chat["agentAccess"][key] != false
}
fn canonical_directory(raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if raw.starts_with("\\\\") || raw.starts_with("//") {
        return Err(unavailable());
    }
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(unavailable());
    }
    for p in path.ancestors().filter(|p| !p.as_os_str().is_empty()) {
        let m = fs::symlink_metadata(p).map_err(|_| unavailable())?;
        if !m.is_dir() || is_reparse(&m) {
            return Err(unavailable());
        }
    }
    fs::canonicalize(path).map_err(|_| unavailable())
}
fn canonical_string(p: &Path) -> String {
    crate::fs_util::strip_windows_prefix(p)
        .to_string_lossy()
        .into_owned()
}
fn normalized(s: &str) -> String {
    s.replace('\\', "/").trim_end_matches('/').to_lowercase()
}
fn lexical_excluded(root: &str, exclusions: &[String]) -> bool {
    let r = normalized(root);
    exclusions.iter().any(|x| {
        let x = normalized(x);
        r == x || r.starts_with(&(x + "/"))
    })
}
fn authorize(app: &tauri::AppHandle, request: &AuditRequest) -> Result<(Scope, String), String> {
    if !request.authorized
        || !valid_id(&request.request_id)
        || request.chat_id.as_deref().is_some_and(|s| !valid_id(s))
        || request.project_id.as_deref().is_some_and(|s| !valid_id(s))
    {
        return Err(unavailable());
    }
    let projects = storage::preference(app, "photon-workspace-projects-v1")?;
    let settings = storage::preference(app, "photon-workspace-settings-v1")?;
    let project = match &request.project_id {
        Some(id) => projects
            .as_array()
            .and_then(|p| p.iter().find(|p| p["id"] == *id))
            .ok_or_else(unavailable)?,
        None => &Value::Null,
    };
    let records = history::storage_chat_metadata_batch(
        app,
        &request.chat_id.iter().cloned().collect::<Vec<_>>(),
    )?;
    let chat = match &request.chat_id {
        Some(id) => records.get(id).ok_or_else(unavailable)?,
        None => &Value::Null,
    };
    if !chat.is_null()
        && (chat["subagent"].is_object()
            || chat["parentChatId"].is_string()
            || chat["projectId"].as_str().filter(|v| !v.is_empty())
                != request.project_id.as_deref())
    {
        return Err(unavailable());
    }
    let mut exclusions = strings(&project["agentExcludedPaths"]);
    exclusions.extend(strings(&settings["agentExcludedVaultPaths"]));
    exclusions.sort();
    exclusions.dedup();
    let obsidian = permitted(project, chat, "obsidian")
        && !(settings["obsidianVaultPath"]
            .as_str()
            .is_some_and(|p| !p.is_empty())
            && settings["obsidianMemoryEnabled"] == false);
    let attachments = permitted(project, chat, "attachments");
    let materials = permitted(project, chat, "materials");
    let restricted = !obsidian || !attachments || !materials || !exclusions.is_empty();
    let allow_attachments = attachments && exclusions.is_empty();
    let allow_materials = materials && exclusions.is_empty();
    let mut roots = project["rootPath"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .into_iter()
        .collect::<Vec<_>>();
    roots.extend(strings(&project["folderPaths"]));
    roots.sort();
    roots.dedup();
    let data = storage::root(app)?;
    let vault = settings["obsidianVaultPath"]
        .as_str()
        .filter(|v| !v.is_empty());
    let fingerprint = json!([
        request,
        roots,
        exclusions,
        obsidian,
        attachments,
        materials,
        vault
    ]);
    let scope = match &request.target {
        AuditTarget::Project { root } => {
            if !roots.contains(root) {
                return Err(unavailable());
            }
            let real = canonical_directory(root)?;
            // A whole drive or broad personal/system directory is not a project.
            if real.parent().is_none()
                || [
                    "USERPROFILE",
                    "WINDIR",
                    "ProgramFiles",
                    "ProgramFiles(x86)",
                    "SystemDrive",
                ]
                .iter()
                .any(|k| {
                    std::env::var(k)
                        .ok()
                        .and_then(|v| fs::canonicalize(v).ok())
                        .is_some_and(|p| p == real)
                })
            {
                return Err(unavailable());
            }
            let mut deny = exclusions.clone();
            if let Some(v) = vault {
                deny.push(v.to_owned());
            }
            deny.push(data.to_string_lossy().into_owned());
            let guard = AgentFileScope::new(&[canonical_string(&real)], &deny)?;
            if !guard.allows(&real) {
                return Err(unavailable());
            }
            Scope::Files { root: real, guard }
        }
        AuditTarget::TestEnvironment { environment_id } => {
            let chat_id = request.chat_id.clone().ok_or_else(unavailable)?;
            let mut session_deny = exclusions.clone();
            if (!obsidian || !exclusions.is_empty()) && vault.is_some() {
                session_deny.push(vault.unwrap_or_default().to_owned());
            }
            let mut session_roots = roots
                .iter()
                .filter(|p| !lexical_excluded(p, &exclusions))
                .map(|p| {
                    fs::canonicalize(p)
                        .map(|p| canonical_string(&p))
                        .map_err(|_| unavailable())
                })
                .collect::<Result<Vec<_>, _>>()?;
            if restricted || !session_deny.is_empty() {
                let mut deny = session_deny.clone();
                deny.push(data.to_string_lossy().into_owned());
                let guard = AgentFileScope::new(&session_roots, &deny)?;
                session_roots.retain(|p| guard.check(p).is_ok());
            }
            let session = test_environment::SessionScope::new(
                test_environment::Owner {
                    chat_id,
                    project_id: request.project_id.clone(),
                    api_model: false,
                },
                &session_roots,
                &session_deny,
                &data,
                &json!({"restricted":restricted,"attachments":allow_attachments,"materials":allow_materials}),
            )?;
            test_environment::audit_directory(&data, &session, environment_id)?;
            Scope::Environment {
                storage: data,
                session,
                id: environment_id.clone(),
            }
        }
        AuditTarget::Site { url } => {
            crate::test_environment_network::validate(url)?;
            Scope::Site(url.clone())
        }
    };
    let identity = match &scope {
        Scope::Files { root, .. } => test_environment::directory_id(root)?,
        Scope::Environment {
            storage,
            session,
            id,
        } => test_environment::directory_id(&test_environment::audit_directory(
            storage, session, id,
        )?)?,
        Scope::Site(_) => String::new(),
    };
    Ok((
        scope,
        format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&json!([fingerprint, identity])).map_err(|_| unavailable())?
            )
        ),
    ))
}
fn skipped_directory(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".svn"
            | ".hg"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "vendor"
            | ".venv"
            | "venv"
            | ".cache"
            | "__pycache__"
            | ".ssh"
            | ".aws"
            | ".azure"
            | ".gnupg"
            | "appdata"
            | ".config"
            | ".local"
            | ".cargo"
            | ".gradle"
            | ".npm"
            | ".nuget"
            | ".idea"
            | ".obsidian"
            | ".cosmocode"
    )
}
fn secret_file(name: &str) -> bool {
    (name == ".env" || name.starts_with(".env."))
        && !name.ends_with(".example")
        && !name.ends_with(".sample")
        && !name.ends_with(".template")
        || matches!(
            name,
            ".npmrc"
                | ".pypirc"
                | ".netrc"
                | "credentials"
                | "credentials.json"
                | "secrets.json"
                | "id_rsa"
                | "id_ed25519"
        )
        || [".pem", ".key", ".p12", ".pfx", ".dpapi"]
            .iter()
            .any(|e| name.ends_with(e))
}
fn supported(name: &str) -> bool {
    matches!(
        name,
        "dockerfile"
            | "makefile"
            | ".gitignore"
            | "requirements.txt"
            | "cargo.lock"
            | "yarn.lock"
            | "pnpm-lock.yaml"
    ) || name.rsplit_once('.').is_some_and(|(_, e)| {
        matches!(
            e,
            "ts" | "tsx"
                | "js"
                | "jsx"
                | "mjs"
                | "cjs"
                | "py"
                | "rs"
                | "java"
                | "go"
                | "php"
                | "c"
                | "cpp"
                | "cs"
                | "rb"
                | "json"
                | "yaml"
                | "yml"
                | "toml"
                | "ini"
                | "conf"
                | "properties"
                | "xml"
                | "html"
                | "gradle"
        )
    })
}
fn manifest(name: &str) -> bool {
    matches!(
        name,
        "package.json"
            | "cargo.toml"
            | "requirements.txt"
            | "pyproject.toml"
            | "pom.xml"
            | "build.gradle"
            | "build.gradle.kts"
    )
}
fn source_label(root: &Path, path: &Path) -> String {
    // Path labels are shown only in the local UI; redact suspicious labels and controls.
    path.strip_prefix(root)
        .ok()
        .map(|p| {
            p.components()
                .map(|c| {
                    let s = c.as_os_str().to_string_lossy();
                    if s.len() > 100 || s.chars().any(char::is_control) {
                        "[redacted]".to_owned()
                    } else {
                        s.into_owned()
                    }
                })
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_else(|| "[source]".into())
}
fn has_literal_secret(line: &str) -> bool {
    let Some((key, value)) = line.trim().split_once(['=', ':']) else {
        return false;
    };
    let key = key.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
    if !(key.len() <= 80
        && [
            "password",
            "passwd",
            "api_key",
            "apikey",
            "access_token",
            "secret_key",
            "client_secret",
            "private_key",
            "auth_token",
        ]
        .iter()
        .any(|needle| key.ends_with(needle)))
    {
        return false;
    }
    let raw = value.trim().trim_end_matches([',', ';']).trim();
    let quoted = raw.starts_with(['"', '\'']) && raw.ends_with(['"', '\'']);
    let v = raw.trim_matches(['"', '\'']);
    if v.len() < 8 || v.len() > 512 || (!quoted && v.contains(char::is_whitespace)) {
        return false;
    }
    let lower = v.to_ascii_lowercase();
    ![
        "example",
        "placeholder",
        "changeme",
        "replace_me",
        "your_",
        "your-",
        "dummy",
        "process.env",
        "os.environ",
        "getenv",
        "secret_ref",
        "<",
        "$",
        "***",
        "{{",
        "null",
        "undefined",
        "redacted",
        "config.",
        "env.",
    ]
    .iter()
    .any(|s| lower.contains(s))
        && !v.contains(['(', ')'])
}
fn analyze_file(
    report: &mut AuditReport,
    name: &str,
    source: &str,
    text: &str,
    lock_present: bool,
) {
    if manifest(name) {
        report.manifests += 1;
    }
    if name == "package.json" {
        if let Ok(value) = serde_json::from_str::<Value>(text) {
            let deps = ["dependencies", "devDependencies", "optionalDependencies"]
                .iter()
                .filter_map(|k| value[k].as_object())
                .flatten()
                .collect::<Vec<_>>();
            if !deps.is_empty() && !lock_present {
                report.finding("dependency_lock_missing", "low", "medium", source, None);
            }
            if deps.iter().any(|(_, v)| {
                v.as_str()
                    .is_some_and(|s| matches!(s.trim(), "*" | "latest" | "next"))
            }) {
                report.finding("dependency_floating", "low", "high", source, None);
            }
        }
    }
    if name == "requirements.txt"
        && text.lines().any(|line| {
            let s = line.trim();
            !s.is_empty() && !s.starts_with(['#', '-']) && !s.contains("==") && !s.contains('@')
        })
    {
        report.finding("dependency_floating", "low", "medium", source, None);
    }
    // Never return source text, even for non-secret checks.
    for (i, line) in text.lines().enumerate() {
        let lower = line.trim().to_ascii_lowercase();
        if lower.starts_with('#') || lower.starts_with("//") || lower.starts_with('*') {
            continue;
        }
        let compact = lower
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>();
        let rule = if line.contains("-----BEGIN ") && line.contains("PRIVATE KEY-----") {
            Some(("private_key_marker", "high", "medium"))
        } else if has_literal_secret(line) {
            Some(("literal_secret", "medium", "medium"))
        } else if compact.contains("rejectunauthorized:false")
            || compact.contains("verify=false")
            || compact.contains("node_tls_reject_unauthorized=0")
        {
            Some(("tls_validation_disabled", "high", "medium"))
        } else if compact.contains("shell=true") {
            Some(("shell_execution_review", "medium", "medium"))
        } else if compact.contains("access-control-allow-origin")
            && compact.contains(['"', '\''])
            && compact.contains('*')
        {
            Some(("cors_wildcard_review", "low", "medium"))
        } else {
            None
        };
        if let Some((rule, severity, confidence)) = rule {
            report.finding(rule, severity, confidence, source, Some(i + 1));
        }
    }
}
fn scan_files(root: &Path, guard: &AgentFileScope, cancel: &Cancel) -> Result<AuditReport, String> {
    let start = Instant::now();
    let mut result = AuditReport::default();
    let mut stack = vec![(root.to_path_buf(), 0)];
    let mut visited = 0usize;
    while let Some((path, depth)) = stack.pop() {
        cancel.check()?;
        if visited >= MAX_ENTRIES
            || result.files_examined >= MAX_FILES
            || result.bytes_read >= MAX_BYTES
            || start.elapsed() > Duration::from_secs(10)
        {
            result.truncated = true;
            break;
        }
        visited += 1;
        if !guard.allows(&path) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse(&meta) {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if meta.is_dir() {
            if path != root && skipped_directory(&name) {
                continue;
            }
            if depth >= 12 {
                result.truncated = true;
                continue;
            }
            let Ok(entries) = fs::read_dir(&path) else {
                result.truncated = true;
                continue;
            };
            let mut children = Vec::new();
            for e in entries.take(MAX_ENTRIES.saturating_sub(visited + stack.len()) + 1) {
                if children.len() + stack.len() + visited >= MAX_ENTRIES {
                    result.truncated = true;
                    break;
                }
                if let Ok(e) = e {
                    children.push((e.path(), depth + 1));
                }
            }
            children.sort_by(|a, b| b.0.cmp(&a.0));
            stack.extend(children);
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let secret = secret_file(&name);
        if !secret && !supported(&name) {
            continue;
        }
        // Verify regular, non-reparse, single-link handle before material is examined.
        let Ok(file) = test_environment::safe_open(&path) else {
            continue;
        };
        if secret {
            result.finding(
                "secret_file_presence",
                "info",
                "high",
                &source_label(root, &path),
                None,
            );
            continue;
        }
        let remaining = MAX_BYTES - result.bytes_read;
        if meta.len() as usize > MAX_FILE || meta.len() as usize > remaining {
            result.truncated = true;
            continue;
        }
        let mut bytes = Vec::new();
        if file
            .take((MAX_FILE.min(remaining) + 1) as u64)
            .read_to_end(&mut bytes)
            .is_err()
        {
            result.truncated = true;
            continue;
        }
        if bytes.len() > MAX_FILE.min(remaining) {
            result.truncated = true;
            continue;
        }
        result.bytes_read += bytes.len();
        result.files_examined += 1;
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if text.contains('\0') {
            continue;
        }
        let lock_present = path.parent().is_some_and(|p| {
            [
                "package-lock.json",
                "pnpm-lock.yaml",
                "yarn.lock",
                "bun.lock",
                "bun.lockb",
            ]
            .iter()
            .any(|name| {
                let lock = p.join(name);
                guard.allows(&lock) && test_environment::safe_open(&lock).is_ok()
            })
        });
        analyze_file(
            &mut result,
            &name,
            &source_label(root, &path),
            text,
            lock_present,
        );
    }
    cancel.check()?;
    Ok(result)
}
fn site_report(site: crate::test_environment_network::AuditHeaders) -> AuditReport {
    let mut report = AuditReport::default();
    let status = site.status;
    if (200..300).contains(&status) {
        if !site.hsts {
            report.finding("hsts_missing", "low", "high", "HTTPS response", None);
        }
        if !site.nosniff {
            report.finding("nosniff_missing", "low", "high", "HTTPS response", None);
        }
        if site.html && !site.csp {
            report.finding("csp_missing", "low", "high", "HTTPS response", None);
        }
        if site.html && !site.frame_protection {
            report.finding(
                "frame_protection_missing",
                "low",
                "medium",
                "HTTPS response",
                None,
            );
        }
        if site.cookies_without_secure > 0 {
            report.finding(
                "cookie_secure_missing",
                "medium",
                "medium",
                "HTTPS response",
                None,
            );
        }
        if site.cookies_without_http_only > 0 {
            report.finding(
                "cookie_http_only_missing",
                "low",
                "medium",
                "HTTPS response",
                None,
            );
        }
    }
    report.site = Some(site);
    report
}
#[tauri::command]
pub(crate) async fn security_audit_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AuditState>,
    request: AuditRequest,
) -> Result<AuditReport, String> {
    if !request.authorized || !valid_id(&request.request_id) {
        return Err(unavailable());
    }
    let cancel = Arc::new(Cancel::default());
    {
        let mut map = state.entries.lock().map_err(|_| unavailable())?;
        map.retain(|_, e| e.started.elapsed() < Duration::from_secs(900));
        if map
            .values()
            .any(|e| e.result.is_none() && !e.cancel.cancelled())
            || map.len() >= 8
            || map.contains_key(&request.request_id)
        {
            return Err("Another audit is active or the report limit was reached.".into());
        }
        map.insert(
            request.request_id.clone(),
            Entry {
                cancel: cancel.clone(),
                request: request.clone(),
                started: Instant::now(),
                result: None,
            },
        );
    }
    // The request is registered before expensive scope validation. A cancellation
    // that arrives even earlier leaves a bounded tombstone.
    if state
        .cancelled
        .lock()
        .map_err(|_| unavailable())?
        .remove(&request.request_id)
        .is_some()
    {
        cancel.stop();
    }
    let prepared = cancel.check().and_then(|_| authorize(&app, &request));
    let (scope, fingerprint) = match prepared {
        Ok(v) => v,
        Err(e) => {
            state
                .entries
                .lock()
                .map_err(|_| unavailable())?
                .remove(&request.request_id);
            return Err(e);
        }
    };
    let result = match scope {
        Scope::Site(url) => {
            tokio::select! {_ = cancel.notify.notified()=>Err(CANCELLED.into()),res=crate::test_environment_network::audit_headers(&url)=>res.map(site_report)}
        }
        other => {
            let cancellation = cancel.clone();
            tauri::async_runtime::spawn_blocking(move || match other {
                Scope::Files { root, guard } => scan_files(&root, &guard, &cancellation),
                Scope::Environment {
                    storage,
                    session,
                    id,
                } => test_environment::audit_with_directory(&storage, &session, &id, |root| {
                    let guard = AgentFileScope::new(&[canonical_string(root)], &[])?;
                    scan_files(root, &guard, &cancellation)
                }),
                Scope::Site(_) => unreachable!(),
            })
            .await
            .map_err(|_| "Audit worker stopped.".to_owned())
            .and_then(|r| r)
        }
    };
    let result = result.and_then(|report| {
        cancel.check()?;
        let (_, fresh) = authorize(&app, &request)?;
        if fresh != fingerprint {
            return Err(unavailable());
        }
        Ok(report)
    });
    let mut map = state.entries.lock().map_err(|_| unavailable())?;
    match result {
        Ok(report) => {
            let entry = map.get_mut(&request.request_id).ok_or_else(unavailable)?;
            entry.cancel.check()?;
            entry.result = Some((fingerprint, report.clone()));
            Ok(report)
        }
        Err(error) => {
            map.remove(&request.request_id);
            Err(error)
        }
    }
}
#[tauri::command]
pub(crate) fn security_audit_cancel(
    state: tauri::State<'_, AuditState>,
    request_id: String,
) -> Result<(), String> {
    if !valid_id(&request_id) {
        return Err(unavailable());
    }
    let mut tombstones = state.cancelled.lock().map_err(|_| unavailable())?;
    tombstones.retain(|_, v| v.elapsed() < Duration::from_secs(60));
    if tombstones.len() < 256 {
        tombstones.insert(request_id.clone(), Instant::now());
    }
    if let Some(entry) = state
        .entries
        .lock()
        .map_err(|_| unavailable())?
        .remove(&request_id)
    {
        entry.cancel.stop();
    }
    Ok(())
}
#[tauri::command]
pub(crate) fn security_audit_evidence(
    app: tauri::AppHandle,
    state: tauri::State<'_, AuditState>,
    request_id: String,
    model: String,
    share_evidence: bool,
) -> Result<Value, String> {
    if model.is_empty() || (model.starts_with("api:") && !share_evidence) {
        return Err("Explicit consent to share redacted evidence is required.".into());
    }
    let map = state.entries.lock().map_err(|_| unavailable())?;
    let entry = map
        .get(&request_id)
        .filter(|e| e.started.elapsed() < Duration::from_secs(900) && !e.cancel.cancelled())
        .ok_or_else(unavailable)?;
    let (fingerprint, report) = entry.result.as_ref().ok_or_else(unavailable)?;
    let (_, fresh) = authorize(&app, &entry.request)?;
    if &fresh != fingerprint {
        return Err(unavailable());
    }
    Ok(report.model_evidence())
}

#[cfg(debug_assertions)]
pub(crate) fn verify(app: &tauri::AppHandle, report: String) {
    use tauri::Manager;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let outcome:Result<Value,String>=async{
            if !crate::verification_mode(){return Err("Isolated verification profile required.".into());}
            let fixture=Path::new(&report).parent().ok_or("Fixture parent missing")?.join("audit-fixture-project");
            fs::create_dir(&fixture).map_err(|e|e.to_string())?;
            fs::create_dir(fixture.join("excluded")).map_err(|e|e.to_string())?;
            fs::write(fixture.join("app.py"),"password = 'synthetic-secret-87253'\nverify=False\n").map_err(|e|e.to_string())?;
            fs::write(fixture.join("excluded").join("hidden.py"),"password='synthetic-hidden-87253'").map_err(|e|e.to_string())?;
            fs::write(fixture.join("package.json"),r#"{"dependencies":{"sample":"latest"}}"#).map_err(|e|e.to_string())?;
            let project=canonical_string(&fixture);
            let excluded=canonical_string(&fixture.join("excluded"));
            let projects=|excluded:Vec<String>|json!([{"id":"audit-project","name":"Audit fixture","rootPath":project,"agentExcludedPaths":excluded}]);
            storage::workspace_save(app.clone(),"photon-workspace-projects-v1".into(),projects(vec![excluded.clone()]))?;
            history::save_history_patch(app.clone(),json!([{"id":"audit-chat","metadata":{"id":"audit-chat","title":"Fixture","projectId":"audit-project"},"messages":[]},{"id":"audit-other","metadata":{"id":"audit-other","title":"Other","projectId":null},"messages":[]}]),vec![],vec!["audit-chat".into(),"audit-other".into()])?;
            let req=AuditRequest{request_id:"fixture-audit".into(),authorized:true,chat_id:Some("audit-chat".into()),project_id:Some("audit-project".into()),target:AuditTarget::Project{root:project.clone()}};
            let mut denied=req.clone();denied.request_id="fixture-denied".into();denied.authorized=false;
            if security_audit_run(app.clone(),app.state(),denied).await.is_ok(){return Err("Unauthorized audit executed.".into());}
            let mut outside=req.clone();outside.request_id="fixture-outside".into();outside.target=AuditTarget::Project{root:canonical_string(fixture.parent().unwrap_or(&fixture))};
            if security_audit_run(app.clone(),app.state(),outside).await.is_ok(){return Err("Outside project root accepted.".into());}
            let mut cross=req.clone();cross.request_id="fixture-cross".into();cross.chat_id=Some("audit-other".into());
            if security_audit_run(app.clone(),app.state(),cross).await.is_ok(){return Err("Cross-chat scope accepted.".into());}
            let actual=security_audit_run(app.clone(),app.state(),req.clone()).await?;
            let local=security_audit_evidence(app.clone(),app.state(),req.request_id.clone(),"qwen3.5:4b".into(),false)?;
            if actual.files_examined!=2||actual.findings.len()!=4||local.to_string().contains("synthetic")||local.to_string().contains("app.py")||serde_json::to_string(&actual).map_err(|e|e.to_string())?.contains("hidden.py"){return Err("Unexpected evidence or privacy leak.".into());}
            if security_audit_evidence(app.clone(),app.state(),req.request_id.clone(),"api:fixture".into(),false).is_ok(){return Err("API evidence consent bypass.".into());}
            let api=security_audit_evidence(app.clone(),app.state(),req.request_id.clone(),"api:fixture".into(),true)?;
            if api!=local{return Err("API evidence differs.".into());}
            storage::workspace_save(app.clone(),"photon-workspace-projects-v1".into(),projects(vec![excluded,canonical_string(&fixture.join("app.py"))]))?;
            if security_audit_evidence(app.clone(),app.state(),req.request_id.clone(),"qwen3.5:4b".into(),false).is_ok(){return Err("Revoked evidence still accessible.".into());}
            security_audit_cancel(app.state(),req.request_id.clone())?;
            security_audit_cancel(app.state(),"fixture-cancelled".into())?;
            let mut cancelled=req.clone();cancelled.request_id="fixture-cancelled".into();
            if security_audit_run(app.clone(),app.state(),cancelled).await.is_ok(){return Err("Cancelled audit executed.".into());}
            let storage_root=storage::root(&app)?;
            let owner=test_environment::Owner{chat_id:"audit-other".into(),project_id:None,api_model:false};
            let session=test_environment::SessionScope::new(owner.clone(),&[],&[],&storage_root,&json!({"restricted":false,"attachments":true,"materials":true}))?;
            let env=test_environment::execute(&storage_root,&session,"test_env_create",&json!({"capacityMiB":1}))?;
            let id=env["environmentId"].as_str().ok_or("No test environment")?.to_owned();
            let write=test_environment::execute(&storage_root,&session,"test_env_write",&json!({"environmentId":id,"path":"test.py","content":"verify=False"}))?;
            if write["isError"]==true{return Err("Test environment fixture write failed.".into());}
            let env_req=AuditRequest{request_id:"fixture-env".into(),authorized:true,chat_id:Some("audit-other".into()),project_id:None,target:AuditTarget::TestEnvironment{environment_id:id.clone()}};
            let env_report=security_audit_run(app.clone(),app.state(),env_req.clone()).await?;
            if env_report.files_examined!=1||env_report.findings.len()!=1{return Err("Test environment evidence mismatch.".into());}
            test_environment::test_environment_delete(app.clone(),owner,id).await?;
            if security_audit_evidence(app.clone(),app.state(),env_req.request_id.clone(),"qwen3.5:4b".into(),false).is_ok(){return Err("Deleted environment evidence remained accessible.".into());}
            Ok(json!({"ok":true,"projectFiles":actual.files_examined,"projectFindings":actual.findings.len(),"environmentFiles":env_report.files_examined,"environmentFindings":env_report.findings.len(),"evidence":local,"checks":["authorization","outside scope","cross chat","exclusions","redacted local evidence","API consent","revoked scope","cancel-before-start","test environment generation","deleted environment"]}))
        }.await;
        let output = outcome.unwrap_or_else(|error| json!({"ok":false,"error":error}));
        let _ = fs::write(report, output.to_string());
    });
}
#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn static_findings_are_bounded_and_never_leak_source_or_excluded_paths() {
        let root = std::env::temp_dir().join(format!(
            "cosmo-audit-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("excluded")).unwrap();
        fs::write(root.join("settings.py"),"password = 'synthetic-canary-value-123'\nverify=False\n# password = 'ignored-comment-123'\n").unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"dependencies":{"x":"latest"}}"#,
        )
        .unwrap();
        fs::write(root.join(".env"), "SYNTHETIC_RAW_SECRET_714").unwrap();
        fs::write(
            root.join("excluded").join("private.py"),
            "password='excluded-canary-123'",
        )
        .unwrap();
        fs::hard_link(root.join("settings.py"), root.join("hardlink.py")).unwrap();
        // Hard links are intentionally ignored (including the original).
        let root = fs::canonicalize(root).unwrap();
        let guard = AgentFileScope::new(
            &[canonical_string(&root)],
            &[canonical_string(&root.join("excluded"))],
        )
        .unwrap();
        let report = scan_files(&root, &guard, &Cancel::default()).unwrap();
        assert_eq!(report.files_examined, 1);
        fs::remove_file(root.join("hardlink.py")).unwrap();
        let report = scan_files(&root, &guard, &Cancel::default()).unwrap();
        assert_eq!(report.files_examined, 2);
        for rule in [
            "literal_secret",
            "tls_validation_disabled",
            "dependency_lock_missing",
            "dependency_floating",
            "secret_file_presence",
        ] {
            assert!(report.findings.iter().any(|f| f.rule == rule), "{rule}");
        }
        let raw = serde_json::to_string(&report).unwrap();
        let model = report.model_evidence().to_string();
        for forbidden in [
            "synthetic-canary-value-123",
            "ignored-comment-123",
            "SYNTHETIC_RAW_SECRET_714",
            "excluded-canary-123",
            "private.py",
        ] {
            assert!(!raw.contains(forbidden));
            assert!(!model.contains(forbidden));
        }
        for forbidden in ["settings.py", "package.json", ".env"] {
            assert!(!model.contains(forbidden));
        }
        let cancel = Cancel::default();
        cancel.stop();
        assert_eq!(
            scan_files(&root, &guard, &cancel).err().as_deref(),
            Some(CANCELLED)
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn network_roots_and_traversal_are_rejected_without_access() {
        for raw in [
            r"\\fixture.invalid\share",
            "//fixture.invalid/share",
            r"C:\fixture\..\outside",
        ] {
            assert_eq!(canonical_directory(raw).err().as_deref(), Some(MISSING));
        }
    }
    #[test]
    fn evidence_item_count_is_bounded() {
        let mut report = AuditReport::default();
        for _ in 0..MAX_FINDINGS + 10 {
            report.finding("literal_secret", "medium", "medium", "local.py", Some(1));
        }
        assert_eq!(report.findings.len(), MAX_FINDINGS);
        assert!(report.truncated);
        assert!(!report.model_evidence().to_string().contains("local.py"));
    }
    #[test]
    fn literal_secret_checks_exclude_placeholders() {
        assert!(!has_literal_secret("password = 'your-password'"));
        assert!(!has_literal_secret("api_key = os.environ.get('KEY')"));
        assert!(has_literal_secret("api_key = 'synthetic-private-value'"));
    }
}
