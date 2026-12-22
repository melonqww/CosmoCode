use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoMapResult {
    pub files_scanned: usize,
    pub files_included: usize,
    pub symbols_extracted: usize,
    pub map_text: String,
}

fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "out"
            | ".next"
            | ".nuxt"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".mypy_cache"
            | ".pytest_cache"
            | ".ruff_cache"
            | ".idea"
            | ".vscode"
            | "vendor"
            | "bin"
            | "obj"
            | "coverage"
            | "output"
            | ".tauri"
            | ".turbo"
            | ".cache"
    )
}

fn is_source_ext(ext: &str) -> bool {
    matches!(
        ext,
        "ts" | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "rs"
            | "py"
            | "go"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "cc"
            | "cxx"
            | "cs"
            | "java"
            | "kt"
            | "kts"
            | "php"
            | "rb"
            | "swift"
            | "vue"
            | "svelte"
    )
}

fn is_manifest_file(name: &str) -> bool {
    matches!(
        name,
        "package.json"
            | "Cargo.toml"
            | "pyproject.toml"
            | "go.mod"
            | "requirements.txt"
            | "CMakeLists.txt"
            | "Makefile"
            | "docker-compose.yml"
            | "Dockerfile"
    )
}

fn take_ident(s: &str) -> Option<String> {
    let trimmed = s.trim_start();
    let ident: String = trimmed
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    if ident.len() >= 2 && !ident.chars().next().unwrap_or('0').is_ascii_digit() {
        Some(ident)
    } else {
        None
    }
}

fn extract_symbols(ext: &str, content: &str) -> Vec<String> {
    let mut symbols = Vec::new();
    let mut push_sym = |sym: String| {
        if !symbols.iter().any(|s| s == &sym) && symbols.len() < 18 {
            symbols.push(sym);
        }
    };

    for raw_line in content.lines().take(600) {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("//")
            || line.starts_with("/*")
            || line.starts_with('*')
            || line.starts_with('#')
        {
            continue;
        }

        match ext {
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "vue" | "svelte" => {
                let s = line
                    .strip_prefix("export default ")
                    .or_else(|| line.strip_prefix("export "))
                    .unwrap_or(line);
                let s = s.strip_prefix("declare ").unwrap_or(s);
                let s = s.strip_prefix("async ").unwrap_or(s);
                for kw in ["function ", "class ", "interface ", "type ", "enum "] {
                    if let Some(rest) = s.strip_prefix(kw) {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                        }
                    }
                }
                if line.starts_with("export const ") || line.starts_with("export let ") {
                    if let Some(rest) = s.strip_prefix("const ").or_else(|| s.strip_prefix("let "))
                    {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                        }
                    }
                }
            }
            "rs" => {
                let s = line
                    .strip_prefix("pub(crate) ")
                    .or_else(|| line.strip_prefix("pub(super) "))
                    .or_else(|| line.strip_prefix("pub "))
                    .unwrap_or(line);
                let s = s.strip_prefix("async ").unwrap_or(s);
                let s = s.strip_prefix("unsafe ").unwrap_or(s);
                for kw in ["fn ", "struct ", "enum ", "trait ", "type ", "mod "] {
                    if let Some(rest) = s.strip_prefix(kw) {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                        }
                    }
                }
            }
            "py" => {
                let s = line.strip_prefix("async ").unwrap_or(line);
                for kw in ["class ", "def "] {
                    if let Some(rest) = s.strip_prefix(kw) {
                        if let Some(id) = take_ident(rest) {
                            if !id.starts_with("__") {
                                push_sym(id);
                            }
                        }
                    }
                }
            }
            "go" => {
                if let Some(rest) = line.strip_prefix("func ") {
                    let after_recv = if rest.starts_with('(') {
                        rest.split_once(')')
                            .map(|(_, r)| r.trim_start())
                            .unwrap_or(rest)
                    } else {
                        rest
                    };
                    if let Some(id) = take_ident(after_recv) {
                        push_sym(id);
                    }
                } else if let Some(rest) = line.strip_prefix("type ") {
                    if let Some(id) = take_ident(rest) {
                        push_sym(id);
                    }
                }
            }
            "cs" | "java" | "kt" | "kts" | "swift" | "php" => {
                for kw in [
                    "class ",
                    "interface ",
                    "struct ",
                    "enum ",
                    "record ",
                    "trait ",
                    "protocol ",
                    "fun ",
                    "func ",
                    "function ",
                ] {
                    if let Some((_, rest)) = line.split_once(kw) {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                            break;
                        }
                    }
                }
            }
            "c" | "h" | "cpp" | "hpp" | "cc" | "cxx" => {
                for kw in ["class ", "struct ", "enum ", "namespace "] {
                    if let Some(rest) = line.strip_prefix(kw) {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                        }
                    }
                }
            }
            "rb" => {
                for kw in ["class ", "module ", "def "] {
                    if let Some(rest) = line.strip_prefix(kw) {
                        if let Some(id) = take_ident(rest) {
                            push_sym(id);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    symbols
}

fn walk_project(_root: &Path, dir: &Path, out: &mut Vec<PathBuf>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<PathBuf> = read.filter_map(|e| e.ok().map(|v| v.path())).collect();
    items.sort();
    for path in items {
        if out.len() >= limit {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if meta.is_dir() {
            if should_skip_dir(name) || name.starts_with('.') {
                continue;
            }
            walk_project(_root, &path, out, limit);
        } else if meta.is_file() && meta.len() <= 256 * 1024 {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if is_source_ext(&ext) || is_manifest_file(name) {
                out.push(path);
            }
        }
    }
}

fn query_keywords(query: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
    {
        if raw.chars().count() < 3 {
            continue;
        }
        if !out.iter().any(|w| w == raw) {
            out.push(raw.to_owned());
        }
        if out.len() >= 12 {
            break;
        }
    }
    out
}

#[tauri::command]
pub fn project_repo_map(
    roots: Vec<String>,
    query: String,
    max_chars: Option<usize>,
) -> Result<RepoMapResult, String> {
    let budget = max_chars.unwrap_or(4000).clamp(800, 12000);
    let keywords = query_keywords(&query);
    let mut all_entries: Vec<(u32, String, Vec<String>)> = Vec::new();
    let mut files_scanned = 0usize;
    let multi_root = roots.len() > 1;

    for root_str in roots {
        let Ok(canonical) = Path::new(&root_str).canonicalize() else {
            continue;
        };
        if !canonical.is_dir() {
            continue;
        }
        let root_label = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_owned();
        let mut files = Vec::new();
        walk_project(&canonical, &canonical, &mut files, 1200);
        files_scanned += files.len();

        for path in files {
            let Ok(rel) = path.strip_prefix(&canonical) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let display_path = if multi_root && !root_label.is_empty() {
                format!("{root_label}/{rel_str}")
            } else {
                rel_str
            };
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let symbols = if is_source_ext(&ext) {
                fs::read_to_string(&path)
                    .map(|content| extract_symbols(&ext, &content))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };

            let path_lower = display_path.to_lowercase();
            let mut score: u32 = if is_manifest_file(file_name) {
                5
            } else if matches!(
                file_name,
                "App.tsx"
                    | "main.tsx"
                    | "main.ts"
                    | "index.ts"
                    | "main.rs"
                    | "lib.rs"
                    | "main.py"
                    | "app.py"
                    | "main.go"
            ) {
                4
            } else if !symbols.is_empty() {
                2
            } else {
                1
            };

            for kw in &keywords {
                if path_lower.contains(kw.as_str()) {
                    score += 12;
                }
                if symbols
                    .iter()
                    .any(|s| s.to_lowercase().contains(kw.as_str()))
                {
                    score += 8;
                }
            }

            all_entries.push((score, display_path, symbols));
        }
    }

    all_entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut lines = Vec::new();
    let mut used = 0usize;
    let mut symbols_extracted = 0usize;
    let mut files_included = 0usize;

    for (_, path, symbols) in all_entries {
        let line = if symbols.is_empty() {
            path
        } else {
            format!("{path}: {}", symbols.join(", "))
        };
        if used + line.len() + 1 > budget {
            break;
        }
        used += line.len() + 1;
        symbols_extracted += symbols.len();
        files_included += 1;
        lines.push(line);
    }

    Ok(RepoMapResult {
        files_scanned,
        files_included,
        symbols_extracted,
        map_text: lines.join("\n"),
    })
}

fn split_markdown_sections(content: &str) -> Vec<(String, String)> {
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut current_heading = String::new();
    let mut current_lines: Vec<&str> = Vec::new();

    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("# ") || trimmed.starts_with("## ") || trimmed.starts_with("### ") {
            if !current_lines.is_empty() || !current_heading.is_empty() {
                sections.push((
                    current_heading.clone(),
                    current_lines.join("\n").trim().to_owned(),
                ));
                current_lines.clear();
            }
            current_heading = trimmed.to_owned();
        } else {
            current_lines.push(line);
        }
    }
    if !current_lines.is_empty() || !current_heading.is_empty() {
        sections.push((current_heading, current_lines.join("\n").trim().to_owned()));
    }
    sections
}

fn select_smart_rules(rel: &str, raw: &str, keywords: &[String], budget: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= budget {
        return format!("### {rel}\n{trimmed}");
    }
    let sections = split_markdown_sections(trimmed);
    if sections.len() <= 1 {
        let head: String = trimmed.chars().take(budget).collect();
        return format!("### {rel}\n{}…", head.trim());
    }

    const CORE_HEADINGS: &[&str] = &[
        "rule",
        "command",
        "build",
        "test",
        "constraint",
        "architecture",
        "style",
        "convention",
        "workflow",
        "setup",
        "правил",
        "команд",
        "сборк",
        "тест",
        "архитектур",
    ];

    let mut ranked: Vec<(usize, u32, &str, &str)> = sections
        .iter()
        .enumerate()
        .map(|(idx, (heading, body))| {
            let h_low = heading.to_lowercase();
            let b_low = body.to_lowercase();
            let mut score: u32 = if idx == 0 { 12 } else { 1 };
            if CORE_HEADINGS.iter().any(|k| h_low.contains(k)) {
                score += 6;
            }
            for kw in keywords {
                if h_low.contains(kw.as_str()) {
                    score += 10;
                }
                if b_low.contains(kw.as_str()) {
                    score += 4;
                }
            }
            (idx, score, heading.as_str(), body.as_str())
        })
        .collect();

    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut chosen_indices: Vec<usize> = Vec::new();
    let mut used = 0usize;
    let reserve_for_index = 180usize;
    let effective_budget = budget.saturating_sub(reserve_for_index).max(400);

    for (idx, _, heading, body) in &ranked {
        let block_len = heading.chars().count() + body.chars().count() + 4;
        if used + block_len <= effective_budget {
            chosen_indices.push(*idx);
            used += block_len;
        }
    }
    chosen_indices.sort_unstable();

    let mut out = Vec::new();
    let mut omitted_headings = Vec::new();
    for (idx, (heading, body)) in sections.iter().enumerate() {
        if chosen_indices.contains(&idx) {
            if heading.is_empty() {
                if !body.is_empty() {
                    out.push(body.clone());
                }
            } else if body.is_empty() {
                out.push(heading.clone());
            } else {
                out.push(format!("{heading}\n{body}"));
            }
        } else if !heading.is_empty() {
            omitted_headings.push(heading.trim_start_matches('#').trim().to_owned());
        }
    }

    let mut result = format!("### {rel}\n{}", out.join("\n\n"));
    if !omitted_headings.is_empty() {
        result.push_str(&format!(
            "\n\n[Other sections in {rel}: {} — read the file if needed]",
            omitted_headings.join(", ")
        ));
    }
    result
}

#[tauri::command]
pub fn project_rules(
    roots: Vec<String>,
    query: Option<String>,
    max_chars: Option<usize>,
) -> Result<String, String> {
    let budget = max_chars.unwrap_or(3000).clamp(600, 12000);
    let keywords = query_keywords(query.as_deref().unwrap_or(""));
    const CANDIDATES: &[&str] = &[
        "AGENTS.md",
        "CLAUDE.md",
        "OPENCODE.md",
        ".opencode/AGENTS.md",
    ];
    let mut parts: Vec<String> = Vec::new();
    let mut used = 0usize;

    for root_str in roots {
        let Ok(canonical) = Path::new(&root_str).canonicalize() else {
            continue;
        };
        if !canonical.is_dir() {
            continue;
        }
        for rel in CANDIDATES {
            let path = canonical.join(rel);
            if !path.is_file() {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            if raw.trim().is_empty() {
                continue;
            }
            let remaining = budget.saturating_sub(used);
            if remaining < 200 {
                break;
            }
            let selected = select_smart_rules(rel, &raw, &keywords, remaining);
            used += selected.chars().count();
            parts.push(selected);
        }
    }

    Ok(parts.join("\n\n"))
}
