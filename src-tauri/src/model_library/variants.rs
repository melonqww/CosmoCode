use super::ModelFile;

pub(super) fn shards(path: &str) -> Option<Vec<String>> {
    let (base, extension) = path.split_at_checked(path.len().checked_sub(5)?)?;
    if !extension.eq_ignore_ascii_case(".gguf") {
        return None;
    }
    if let Some((head, n)) = base.rsplit_once("-of-") {
        if n.len() == 5 && n.bytes().all(|b| b.is_ascii_digit()) {
            let prefix = head.strip_suffix("-00001")?;
            let count = n.parse::<usize>().ok().filter(|v| (1..=512).contains(v))?;
            return Some(
                (1..=count)
                    .map(|i| format!("{prefix}-{i:05}-of-{n}{extension}"))
                    .collect(),
            );
        }
    }
    Some(vec![path.to_owned()])
}
pub(super) fn pick_gguf_variant_files(files: &[ModelFile], quant: &str) -> Vec<ModelFile> {
    let is_proj = |p: &str| {
        let lower = p.to_ascii_lowercase();
        lower.contains("mmproj")
            || lower.contains("projector")
            || super::mtp_companions::is_head_name(p)
    };
    let ggufs: Vec<&ModelFile> = files
        .iter()
        .filter(|f| f.path.to_ascii_lowercase().ends_with(".gguf") && !is_proj(&f.path))
        .collect();
    if ggufs.is_empty() {
        return Vec::new();
    }
    let matches_quant = |path: &str, q: &str| -> bool {
        let lower = path.to_ascii_lowercase();
        let needle = q.to_ascii_lowercase();
        if needle.is_empty() {
            return false;
        }
        // Match quant surrounded by non-alphanumeric delimiters (e.g. -Q4_K_M.gguf or .q4_k_m-00001-of-00002.gguf)
        for (idx, _) in lower.match_indices(&needle) {
            let before_ok = idx == 0 || !lower.as_bytes()[idx - 1].is_ascii_alphanumeric();
            let after_idx = idx + needle.len();
            let after_ok =
                after_idx >= lower.len() || !lower.as_bytes()[after_idx].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
        }
        false
    };
    let mut selected_primary: Option<&ModelFile> = None;
    let candidates: Vec<&ModelFile> = if !quant.is_empty() {
        ggufs
            .iter()
            .copied()
            .filter(|f| matches_quant(&f.path, quant))
            .collect()
    } else {
        Vec::new()
    };
    let pool = if !candidates.is_empty() {
        candidates
    } else {
        let mut fallback = Vec::new();
        for pref in ["q4_k_m", "q4_k_s", "q4_0", "q5_k_m", "q8_0"] {
            let found: Vec<&ModelFile> = ggufs
                .iter()
                .copied()
                .filter(|f| matches_quant(&f.path, pref))
                .collect();
            if !found.is_empty() {
                fallback = found;
                break;
            }
        }
        if fallback.is_empty() {
            ggufs.clone()
        } else {
            fallback
        }
    };
    for f in &pool {
        if shards(&f.path).is_some() {
            selected_primary = Some(*f);
            break;
        }
    }
    let Some(primary) = selected_primary else {
        return Vec::new();
    };
    let shard_paths = shards(&primary.path).unwrap_or_default();
    let mut result = Vec::new();
    for sp in &shard_paths {
        if let Some(f) = files.iter().find(|f| f.path == *sp) {
            result.push(f.clone());
        } else {
            return Vec::new();
        }
    }
    // Vision is an optional, model-specific follow-up download. Do not infer
    // compatibility from a generic mmproj filename or download it automatically.
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(path: &str) -> ModelFile {
        ModelFile {
            path: path.into(),
            bytes: 5,
            sha256: None,
        }
    }
    #[test]
    fn mtp_companions_are_not_primary_variants() {
        let files = vec![
            file("MTP/mtp-gemma-4-E2B-it-Q8_0.gguf"),
            file("mtp-gemma-4-E2B-it.gguf"),
            file("gemma-4-E2B-it-Q4_K_M.gguf"),
        ];
        let selected = pick_gguf_variant_files(&files, "Q4_K_M");
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].path, files[2].path);
        assert!(pick_gguf_variant_files(&files[..2], "Q8_0").is_empty());
        assert_eq!(
            pick_gguf_variant_files(&[file("Qwen3.5-4B-Q4_K_M-MTP.gguf")], "Q4_K_M").len(),
            1
        );
    }
    #[test]
    fn upper_case_extension_preserves_remote_paths_and_complete_first_shard() {
        let files = vec![
            file("模型-Q4_K_M-00002-of-00002.GGUF"),
            file("模型-Q4_K_M-00001-of-00002.GGUF"),
        ];
        assert!(shards(&files[0].path).is_none());
        let picked = pick_gguf_variant_files(&files, "Q4_K_M");
        assert_eq!(
            picked.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            vec![files[1].path.as_str(), files[0].path.as_str()]
        );
        assert!(pick_gguf_variant_files(&files[1..], "Q4_K_M").is_empty());
        let single = pick_gguf_variant_files(&[file("Model-Q4_K_M.GgUf")], "Q4_K_M");
        assert_eq!(single[0].path, "Model-Q4_K_M.GgUf");
        assert!(shards("模型😀").is_none());
    }
}
