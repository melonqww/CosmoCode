use std::{
    fs,
    path::{Component, Path, PathBuf},
};

/// Trusted host scope. An agent cannot choose its roots or exclusions.
/// Reject reparse paths and outside-root access before returning any metadata.
#[derive(Clone, Debug)]
pub(crate) struct AgentFileScope {
    roots: Vec<PathBuf>,
    excluded: Vec<PathBuf>,
}

fn denied() -> String {
    "File or folder not found.".to_owned()
}
fn normalized(path: &Path) -> String {
    let path = crate::fs_util::strip_windows_prefix(path)
        .to_string_lossy()
        .replace('\\', "/");
    #[cfg(windows)]
    {
        path.trim_end_matches('/').to_lowercase()
    }
    #[cfg(not(windows))]
    {
        path.trim_end_matches('/').to_owned()
    }
}
fn contains(root: &Path, candidate: &Path) -> bool {
    let r = normalized(root);
    let c = normalized(candidate);
    c == r || c.starts_with(&(r + "/"))
}
fn invalid_component(component: Component<'_>) -> bool {
    match component {
        Component::ParentDir => true,
        Component::Normal(n) => {
            let n = n.to_string_lossy();
            #[cfg(windows)]
            {
                n.contains(':') || n.ends_with('.') || n.ends_with(' ')
            }
            #[cfg(not(windows))]
            {
                let _ = n;
                false
            }
        }
        _ => false,
    }
}
pub(crate) fn is_reparse(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

impl AgentFileScope {
    pub(crate) fn new(roots: &[String], excluded: &[String]) -> Result<Self, String> {
        let roots = roots
            .iter()
            .map(|p| fs::canonicalize(p).map_err(|_| denied()))
            .collect::<Result<Vec<_>, _>>()?;
        let mut deny = Vec::new();
        for path in excluded {
            let path = PathBuf::from(path);
            if !path.is_absolute() || path.components().any(invalid_component) {
                return Err(denied());
            }
            // Keep the lexical spelling even if a previously excluded file was deleted.
            deny.push(path.clone());
            if let Ok(real) = fs::canonicalize(&path) {
                deny.push(real);
            }
        }
        Ok(Self {
            roots,
            excluded: deny,
        })
    }

    pub(crate) fn for_vault(root: &Path, exclusions: &[String]) -> Result<Self, String> {
        let mut absolute = Vec::new();
        for value in exclusions {
            let path = Path::new(value);
            if path.components().any(invalid_component) {
                return Err(denied());
            }
            let absolute_path = if path.is_absolute() {
                path.to_path_buf()
            } else {
                if path
                    .components()
                    .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir))
                {
                    return Err(denied());
                }
                root.join(path)
            };
            absolute.push(absolute_path.to_string_lossy().into_owned());
        }
        Self::new(&[root.to_string_lossy().into_owned()], &absolute)
    }

    pub(crate) fn has_exclusions(&self) -> bool {
        !self.excluded.is_empty()
    }

    fn is_excluded(&self, path: &Path) -> bool {
        self.excluded.iter().any(|p| contains(p, path))
    }

    /// Only direct paths under a connected root may be accessed. No symlink or junction
    /// traversal, including an existing parent of a not-yet-created file.
    pub(crate) fn check(&self, requested: &str) -> Result<PathBuf, String> {
        let input = Path::new(requested);
        if input.components().any(invalid_component) {
            return Err(denied());
        }
        let candidate = if input.is_absolute() {
            input.to_path_buf()
        } else {
            self.roots.first().ok_or_else(denied)?.join(input)
        };
        if self.is_excluded(&candidate) {
            return Err(denied());
        }
        let root = self
            .roots
            .iter()
            .find(|p| contains(p, &candidate))
            .ok_or_else(denied)?;
        // Windows canonical roots may use a verbatim prefix. Normalize solely to
        // identify the relative suffix; never lower-case actual filesystem paths.
        let clean_root = crate::fs_util::strip_windows_prefix(root);
        let clean_candidate = crate::fs_util::strip_windows_prefix(&candidate);
        let skip = clean_root.components().count();
        let mut current = root.clone();
        for comp in clean_candidate.components().skip(skip) {
            let Component::Normal(name) = comp else {
                continue;
            };
            current.push(name);
            if self.is_excluded(&current) {
                return Err(denied());
            }
            match fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if is_reparse(&meta) {
                        return Err(denied());
                    }
                    let real = fs::canonicalize(&current).map_err(|_| denied())?;
                    if !contains(root, &real) || self.is_excluded(&real) {
                        return Err(denied());
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(denied()),
            }
        }
        if self.is_excluded(&current) {
            return Err(denied());
        }
        Ok(current)
    }

    pub(crate) fn allows(&self, path: &Path) -> bool {
        self.check(&path.to_string_lossy()).is_ok()
    }

    pub(crate) fn guard_args(
        &self,
        name: &str,
        mut args: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use serde_json::json;
        if matches!(
            name,
            "create_document"
                | "create_spreadsheet"
                | "read_web_page"
                | "web_search"
                | "news_search"
                | "image_search"
        ) {
            return Ok(args);
        }
        if name == "read_multiple_files" {
            let items = args["paths"].as_array().ok_or_else(denied)?;
            if items.len() > 8 {
                return Err(denied());
            }
            let paths = items
                .iter()
                .map(|value| {
                    let path = self.check(value.as_str().ok_or_else(denied)?)?;
                    if !path.is_file() {
                        return Err(denied());
                    }
                    Ok(crate::fs_util::strip_windows_prefix(&path)
                        .to_string_lossy()
                        .into_owned())
                })
                .collect::<Result<Vec<_>, String>>()?;
            args["paths"] = json!(paths);
        } else {
            let requested = args["path"].as_str().unwrap_or(".");
            let path = self.check(requested)?;
            if matches!(
                name,
                "read_text_file"
                    | "read_document"
                    | "read_word_document"
                    | "read_spreadsheet"
                    | "edit_document"
                    | "edit_spreadsheet"
                    | "edit_file"
            ) && !path.is_file()
            {
                return Err(denied());
            }
            if name == "get_file_info" && !path.exists() {
                return Err(denied());
            }
            if matches!(name, "list_directory" | "search_files") && !path.is_dir() {
                return Err(denied());
            }
            if name == "write_file" && path.is_dir() {
                return Err(denied());
            }
            args["path"] = json!(crate::fs_util::strip_windows_prefix(&path).to_string_lossy());
        }
        Ok(args)
    }
    pub(crate) fn search_files(
        &self,
        requested: &str,
        query: &str,
    ) -> Result<serde_json::Value, String> {
        let root = self.check(requested)?;
        if query.trim().is_empty() || query.len() > 240 || !root.is_dir() {
            return Err(denied());
        }
        let needle = query.to_lowercase();
        let mut pending = vec![root.clone()];
        let mut visited = 0;
        let mut results = Vec::new();
        while let Some(dir) = pending.pop() {
            if !self.allows(&dir) {
                continue;
            }
            let Ok(iter) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in iter.flatten() {
                let path = entry.path();
                if !self.allows(&path) {
                    continue;
                }
                visited += 1;
                if visited > 10000 || results.len() >= 100 {
                    break;
                }
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if is_reparse(&meta) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.to_lowercase().contains(&needle) {
                    if let Ok(relative) = path.strip_prefix(&root) {
                        results.push(serde_json::json!({"path":relative.to_string_lossy().replace('\\',"/"),"isDirectory":meta.is_dir()}));
                    }
                }
                if meta.is_dir() && !matches!(name.as_str(), ".git" | "node_modules" | "target") {
                    pending.push(path);
                }
            }
            if visited > 10000 || results.len() >= 100 {
                break;
            }
        }
        Ok(
            serde_json::json!({"matches":results,"limit":100,"truncated":visited>10000||results.len()>=100}),
        )
    }

    pub(crate) fn list_directory(&self, requested: &str) -> Result<serde_json::Value, String> {
        let directory = self.check(requested)?;
        if !directory.is_dir() {
            return Err(denied());
        }
        let mut entries = Vec::new();
        for entry in fs::read_dir(&directory).map_err(|_| denied())?.flatten() {
            let path = entry.path();
            if !self.allows(&path) {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if is_reparse(&meta) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            entries.push(serde_json::json!({"name":name,"isDirectory":meta.is_dir(),"type":if meta.is_dir(){"directory"}else{"file"}}));
            if entries.len() >= 1000 {
                break;
            }
        }
        entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        Ok(serde_json::json!({"entries":entries,"limit":1000}))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn denies_excluded_descendants_aliases_and_outside_paths() {
        let temp = std::env::temp_dir().join(format!("cosmocode-scope-{}", std::process::id()));
        fs::create_dir_all(temp.join("private")).unwrap();
        fs::create_dir_all(temp.join("private-other")).unwrap();
        fs::write(temp.join("private/secret.txt"), "secret").unwrap();
        fs::write(temp.join("private-other/visible.txt"), "ok").unwrap();
        let root = temp.canonicalize().unwrap();
        let scope = AgentFileScope::for_vault(&root, &["private".into()]).unwrap();
        assert!(scope.check("private/secret.txt").is_err());
        assert!(scope.check("private/new.txt").is_err());
        for name in ["read_text_file", "get_file_info", "edit_file"] {
            let denied = scope
                .guard_args(name, serde_json::json!({"path":"private/secret.txt"}))
                .unwrap_err();
            let absent = scope
                .guard_args(name, serde_json::json!({"path":"absent.txt"}))
                .unwrap_err();
            assert_eq!(denied, absent);
            assert_eq!(denied, "File or folder not found.");
        }
        assert!(scope
            .guard_args("write_file", serde_json::json!({"path":"private/new.txt"}))
            .is_err());
        let results = scope.search_files(".", "secret").unwrap();
        assert_eq!(results["matches"].as_array().unwrap().len(), 0);
        assert_eq!(
            scope.search_files(".", "missing").unwrap()["matches"],
            results["matches"]
        );

        assert!(scope.check("private/../private-other/visible.txt").is_err());
        assert!(scope.check("private-other/visible.txt").is_ok());
        assert!(scope
            .check(&root.parent().unwrap().to_string_lossy())
            .is_err());
        #[cfg(windows)]
        assert!(scope.check("PRIVATE/secret.txt").is_err());
        let list = scope.list_directory(".").unwrap().to_string();
        assert!(list.contains("private-other"));
        assert!(!list.contains("\"private\""));
        // A link into an excluded directory must never become another path to it.
        #[cfg(windows)]
        {
            if std::os::windows::fs::symlink_dir(root.join("private"), root.join("alias")).is_ok() {
                assert!(scope.check("alias/secret.txt").is_err());
                fs::remove_dir(root.join("alias")).unwrap();
            }
        }
        #[cfg(windows)]
        {
            let alias = crate::fs_util::strip_windows_prefix(&root.join("junction"));
            let target = crate::fs_util::strip_windows_prefix(&root.join("private"));
            let result = std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(&alias)
                .arg(&target)
                .output();
            if result.is_ok_and(|result| result.status.success()) {
                assert!(scope.check("junction/secret.txt").is_err());
                assert!(!scope
                    .list_directory(".")
                    .unwrap()
                    .to_string()
                    .contains("junction"));
                fs::remove_dir(&alias).unwrap();
                eprintln!("PASS actual Windows junction cannot reveal excluded folder");
            } else {
                eprintln!(
                    "Windows junction fixture unavailable; symlink/lexical guard tests remain"
                );
            }
        }
        assert_eq!(
            scope
                .guard_args("write_file", serde_json::json!({"path":"private/new.txt"}))
                .unwrap_err(),
            "File or folder not found."
        );
        assert!(scope
            .guard_args("write_file", serde_json::json!({"path":"new-allowed.txt"}))
            .is_ok());
        fs::remove_file(root.join("private/secret.txt")).unwrap();
        fs::remove_file(root.join("private-other/visible.txt")).unwrap();
        fs::remove_dir(root.join("private")).unwrap();
        fs::remove_dir(root.join("private-other")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
