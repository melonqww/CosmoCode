use super::{
    canonical_root, extract_keywords, has_explicit_obsidian_trigger, walk_vault, ObsidianEntry,
    ObsidianRecallNote, ObsidianRecallResult,
};
use crate::agent_file_scope::AgentFileScope;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::Path,
};

const MAX_ENTRIES: usize = 1500;
const MAX_NOTE_BYTES: usize = 256 * 1024;
const MAX_CORPUS_BYTES: usize = 16 * 1024 * 1024;

struct Note {
    entry: ObsidianEntry,
    blocks: Vec<Block>,
    links: Vec<usize>,
}
struct Block {
    start: usize,
    end: usize,
    text: String,
    terms: HashSet<String>,
}

fn key(s: &str) -> String {
    s.replace('\\', "/").to_lowercase()
}
fn stem(s: &str) -> String {
    // A conservative bilingual inflection reduction; exact matches still get priority.
    for suffix in [
        "иями", "ами", "ями", "ого", "ему", "ому", "иях", "ения", "ость", "ение", "ать", "ить",
        "ыми", "ими", "ing", "ers", "ed", "es", "ый", "ий", "ая", "ое", "ые", "ов", "ам", "ах",
        "ей", "ия", "ие", "ой", "ом", "ы", "а", "я", "у", "е", "и", "s",
    ] {
        if let Some(base) = s.strip_suffix(suffix) {
            if base.chars().count() >= 4 {
                return base.to_owned();
            }
        }
    }
    s.to_owned()
}
fn terms(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|w| w.chars().count() >= 3 && !super::is_stopword(w))
        .map(stem)
        .take(4096)
        .collect()
}
// Deliberately modest multilingual concept bridges; not a neural embedding model.
// Corpus-local co-occurrence below learns additional associations from allowed text.
const CONCEPTS: &[&[&str]] = &[
    &[
        "budget",
        "cost",
        "expense",
        "price",
        "бюджет",
        "стоимость",
        "расход",
        "цена",
    ],
    &["deadline", "due", "submission", "срок", "дедлайн", "подача"],
    &[
        "backup",
        "restore",
        "recovery",
        "резерв",
        "восстановление",
        "копия",
    ],
    &[
        "university",
        "college",
        "admission",
        "университет",
        "вуз",
        "поступление",
    ],
    &[
        "appointment",
        "meeting",
        "schedule",
        "встреча",
        "расписание",
        "прием",
    ],
    &[
        "health",
        "medical",
        "doctor",
        "здоровье",
        "медицина",
        "врач",
    ],
    &[
        "training",
        "exercise",
        "practice",
        "тренировка",
        "упражнение",
        "практика",
    ],
    &["travel", "journey", "trip", "поездка", "путешествие"],
    &[
        "security",
        "privacy",
        "protection",
        "безопасность",
        "защита",
        "конфиденциальность",
    ],
    &[
        "performance",
        "latency",
        "speed",
        "производительность",
        "скорость",
        "задержка",
    ],
    &["purchase", "buy", "shopping", "покупка", "приобретение"],
    &["invoice", "payment", "bill", "счет", "оплата", "платеж"],
];
fn concept_terms(query: &HashSet<String>) -> HashSet<String> {
    let mut result = HashSet::new();
    for group in CONCEPTS {
        let group: HashSet<_> = group.iter().map(|w| stem(w)).collect();
        if !query.is_disjoint(&group) {
            result.extend(group);
        }
    }
    result.retain(|w| !query.contains(w));
    result
}
fn bounded_read(path: &Path, remaining: usize) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file()
        || super::is_reparse(&meta)
        || meta.len() as usize > MAX_NOTE_BYTES.min(remaining)
    {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take((MAX_NOTE_BYTES.min(remaining) + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > MAX_NOTE_BYTES.min(remaining) {
        return None;
    }
    String::from_utf8(bytes).ok()
}
fn normalized_relative(base: &str, target: &str) -> Option<String> {
    let mut parts: Vec<&str> = base.split('/').filter(|s| !s.is_empty()).collect();
    if target.starts_with('/') || target.contains(':') {
        return None;
    }
    for p in target.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(p),
        }
    }
    Some(parts.join("/"))
}
fn decode_target(raw: &str) -> String {
    let b = raw.as_bytes();
    let mut v = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(s) = std::str::from_utf8(&b[i + 1..i + 3]) {
                if let Ok(n) = u8::from_str_radix(s, 16) {
                    v.push(n);
                    i += 3;
                    continue;
                }
            }
        }
        v.push(b[i]);
        i += 1;
    }
    String::from_utf8(v)
        .unwrap_or_else(|_| raw.to_owned())
        .replace('\\', "/")
}
struct LinkIndex<'a> {
    root: &'a Path,
    scope: Option<&'a AgentFileScope>,
    paths: HashMap<String, usize>,
    names: HashMap<String, Option<usize>>,
}
impl<'a> LinkIndex<'a> {
    fn new(root: &'a Path, scope: Option<&'a AgentFileScope>, entries: &[ObsidianEntry]) -> Self {
        let mut paths = HashMap::new();
        let mut names = HashMap::new();
        for (i, e) in entries.iter().enumerate() {
            if e.is_directory {
                continue;
            }
            paths.insert(key(&e.relative_path), i);
            let name = key(&e.name);
            names
                .entry(name)
                .and_modify(|v| *v = None)
                .or_insert(Some(i));
        }
        Self {
            root,
            scope,
            paths,
            names,
        }
    }
    fn resolve(&self, source: &str, target: &str, wiki: bool) -> (bool, Option<usize>) {
        let target = decode_target(target.trim().trim_matches(['<', '>']));
        if target.starts_with('#') {
            return (true, None);
        }
        if target.starts_with("https://")
            || target.starts_with("http://")
            || target.starts_with("mailto:")
        {
            return (true, None);
        }
        let raw = target.split('#').next().unwrap_or("").trim();
        if raw.is_empty() {
            return (false, None);
        }
        let base = source.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
        let file_name = if Path::new(raw).extension().is_none() {
            format!("{raw}.md")
        } else {
            raw.to_owned()
        };
        let candidates = if wiki {
            [
                normalized_relative("", &file_name),
                normalized_relative(base, &file_name),
            ]
        } else {
            [
                normalized_relative(base, &file_name),
                normalized_relative("", &file_name),
            ]
        };
        for c in candidates.into_iter().flatten() {
            if let Some(&id) = self.paths.get(&key(&c)) {
                return (true, Some(id));
            }
            let path = self.root.join(&c);
            if self.scope.is_none_or(|g| g.allows(&path))
                && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && !super::is_reparse(&m))
            {
                // Unindexed notes aren't graph targets. Existing allowed attachments remain visible.
                if !c.to_lowercase().ends_with(".md") {
                    return (true, None);
                }
            }
        }
        if wiki && !file_name.contains('/') {
            if let Some(Some(id)) = self.names.get(&key(&file_name)) {
                return (true, Some(*id));
            }
        }
        (false, None)
    }
    // Process inline wiki and Markdown links. Missing and denied targets are removed
    // alike in the AI view (never in the user's real Markdown). Retain line boundaries.
    fn filter(&self, source: &str, text: &str) -> (String, Vec<usize>) {
        let mut out = String::with_capacity(text.len());
        let mut links = Vec::new();
        let restricted = self.scope.is_some_and(|scope| scope.has_exclusions());
        for line in text.split_inclusive('\n') {
            // Reference definitions can name a hidden path even without an inline target.
            if restricted && line.trim_start().starts_with('[') {
                if let Some((_, target)) = line.trim_start().split_once("]:") {
                    let target = target.split_whitespace().next().unwrap_or("");
                    if !self.resolve(source, target, false).0 {
                        if line.ends_with('\n') {
                            out.push('\n');
                        }
                        continue;
                    }
                }
            }
            let mut rest = line;
            while let Some(start) = rest.find('[') {
                let prefix = &rest[..start];
                let image = prefix.ends_with('!');
                let after = &rest[start..];
                let parsed = if let Some(w) = after.strip_prefix("[[") {
                    w.find("]]").map(|end| {
                        let inner = &w[..end];
                        (end + 4, inner.split('|').next().unwrap_or(inner), true)
                    })
                } else if let Some(mid) = after.find("](") {
                    after[mid + 2..]
                        .find(')')
                        .map(|end| (mid + 3 + end, &after[mid + 2..mid + 2 + end], false))
                } else if restricted {
                    after.find("][").and_then(|mid| {
                        after[mid + 2..]
                            .find(']')
                            .map(|end| (mid + 3 + end, "", false))
                    })
                } else {
                    None
                };
                if let Some((end, target, wiki)) = parsed {
                    let (allowed, id) = self.resolve(source, target, wiki);
                    if let Some(id) = id {
                        if !links.contains(&id) && links.len() < 32 {
                            links.push(id);
                        }
                    }
                    if allowed || self.scope.is_none_or(|scope| !scope.has_exclusions()) {
                        out.push_str(prefix);
                        out.push_str(&after[..end]);
                    } else {
                        out.push_str(if image {
                            &prefix[..prefix.len() - 1]
                        } else {
                            prefix
                        });
                    }
                    rest = &after[end..];
                } else {
                    out.push_str(prefix);
                    out.push('[');
                    rest = &after[1..];
                }
            }
            out.push_str(rest);
        }
        (out, links)
    }
}
fn blocks(text: &str) -> Vec<Block> {
    // Line ranges remain primary-source references; long blocks are split on line boundaries.
    let mut result = Vec::new();
    let mut start = 1;
    let mut end = 0;
    let mut chunk = String::new();
    for (idx, line) in text.lines().enumerate() {
        let n = idx + 1;
        if !chunk.is_empty()
            && (line.trim().is_empty()
                || line.starts_with('#')
                || chunk.chars().count() + line.chars().count() > 700)
        {
            let text = std::mem::take(&mut chunk);
            let terms = terms(&text);
            result.push(Block {
                start,
                end,
                text,
                terms,
            });
        }
        if line.trim().is_empty() {
            continue;
        }
        if chunk.is_empty() {
            start = n;
        } else {
            chunk.push('\n');
        }
        chunk.extend(line.chars().take(1500));
        end = n;
        if result.len() >= 256 {
            break;
        }
    }
    if !chunk.is_empty() {
        let terms = terms(&chunk);
        result.push(Block {
            start,
            end,
            text: chunk,
            terms,
        });
    }
    result
}
fn load(root: &Path, scope: Option<&AgentFileScope>) -> Vec<Note> {
    let mut entries = Vec::new();
    walk_vault(root, root, &mut entries, MAX_ENTRIES, scope);
    let mut raw = Vec::new();
    let mut remaining = MAX_CORPUS_BYTES;
    for entry in entries.into_iter().filter(|e| !e.is_directory) {
        let path = root.join(&entry.relative_path);
        if scope.is_some_and(|s| !s.allows(&path)) {
            continue;
        }
        if let Some(text) = bounded_read(&path, remaining) {
            remaining = remaining.saturating_sub(text.len());
            raw.push((entry, text));
        }
        if remaining == 0 {
            break;
        }
    }
    let entries: Vec<_> = raw
        .iter()
        .map(|(e, _)| ObsidianEntry {
            name: e.name.clone(),
            relative_path: e.relative_path.clone(),
            is_directory: false,
            modified: e.modified,
        })
        .collect();
    let resolver = LinkIndex::new(root, scope, &entries);
    raw.into_iter()
        .map(|(entry, text)| {
            let (text, links) = resolver.filter(&entry.relative_path, &text);
            let blocks = blocks(&text);
            Note {
                entry,
                blocks,
                links,
            }
        })
        .collect()
}
fn score_terms(
    t: &HashSet<String>,
    q: &HashSet<String>,
    concept: &HashSet<String>,
    learned: &HashMap<String, f32>,
) -> f32 {
    let direct = t.intersection(q).count() as f32;
    let semantic = t.intersection(concept).count() as f32;
    let matches: Vec<_> = t.iter().filter_map(|w| learned.get(w)).collect();
    let indirect = if matches.len() >= 2 {
        (matches.into_iter().sum::<f32>() * 1.7).min(4.0)
    } else {
        0.0
    };
    direct * 6.0 + semantic.min(3.0) * 3.2 + indirect
}
fn associations(notes: &[Note], q: &HashSet<String>) -> HashMap<String, f32> {
    // Distributional evidence: terms that repeatedly share a paragraph with query
    // terms, weighted against corpus frequency. No excluded note is read or counted.
    let mut df: HashMap<String, u32> = HashMap::new();
    let mut co: HashMap<String, u32> = HashMap::new();
    for n in notes {
        for b in &n.blocks {
            let match_count = b.terms.intersection(q).count();
            for w in &b.terms {
                *df.entry(w.clone()).or_default() += 1;
                if match_count > 0 && !q.contains(w) {
                    *co.entry(w.clone()).or_default() += 1;
                }
            }
        }
    }
    let mut ranked: Vec<_> = co
        .into_iter()
        .filter(|(_, n)| *n >= 2)
        .map(|(w, n)| {
            let strength = n as f32 / (df[&w] as f32).sqrt();
            (w, strength)
        })
        .filter(|(_, v)| *v >= 1.0)
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ranked
        .into_iter()
        .take(24)
        .map(|(w, v)| (w, v.min(2.0)))
        .collect()
}
pub(super) fn recall(
    root: &str,
    query: &str,
    max_notes: Option<usize>,
    max_chars: Option<usize>,
    scope: Option<&AgentFileScope>,
) -> Result<ObsidianRecallResult, String> {
    let root = canonical_root(root)?;
    let notes = load(&root, scope);
    let total_notes = notes.len();
    let explicit = has_explicit_obsidian_trigger(&query.to_lowercase());
    let q: HashSet<String> = extract_keywords(query).iter().map(|w| stem(w)).collect();
    let concept = concept_terms(&q);
    let learned = associations(&notes, &q);
    let mut scores: Vec<f32> = notes
        .iter()
        .map(|n| {
            let title = terms(&n.entry.name);
            let best = n
                .blocks
                .iter()
                .map(|b| score_terms(&b.terms, &q, &concept, &learned))
                .fold(0.0, f32::max);
            score_terms(&title, &q, &concept, &learned) * 1.7 + best
        })
        .collect();
    let mut seeds: Vec<usize> = (0..notes.len()).filter(|i| scores[*i] >= 3.0).collect();
    seeds.sort_by(|a, b| {
        scores[*b].total_cmp(&scores[*a]).then_with(|| {
            notes[*a]
                .entry
                .relative_path
                .cmp(&notes[*b].entry.relative_path)
        })
    });
    // Only high-scoring seeds expand one hop; both backlinks and outgoing links.
    let mut edges = vec![Vec::<usize>::new(); notes.len()];
    for (i, n) in notes.iter().enumerate() {
        for &j in &n.links {
            if i != j {
                if !edges[i].contains(&j) {
                    edges[i].push(j);
                }
                if !edges[j].contains(&i) {
                    edges[j].push(i);
                }
            }
        }
    }
    for &i in seeds.iter().take(3) {
        for &j in edges[i].iter().take(8) {
            scores[j] += 3.5;
        }
    }
    let mut order: Vec<usize> = (0..notes.len()).filter(|i| scores[*i] >= 3.0).collect();
    order.sort_by(|a, b| {
        scores[*b].total_cmp(&scores[*a]).then_with(|| {
            notes[*a]
                .entry
                .relative_path
                .cmp(&notes[*b].entry.relative_path)
        })
    });
    let count = max_notes.unwrap_or(4).clamp(1, 10);
    let mut remaining = max_chars.unwrap_or(5000).clamp(600, 18000);
    let per = (remaining / count).max(140);
    let mut result = Vec::new();
    for i in order.into_iter().take(count) {
        let n = &notes[i];
        let related: Vec<_> = edges[i]
            .iter()
            .take(4)
            .map(|&j| notes[j].entry.relative_path.clone())
            .collect();
        let refs_cost = n.entry.relative_path.chars().count()
            + related.iter().map(|p| p.chars().count()).sum::<usize>()
            + 90;
        if remaining <= refs_cost + 60 {
            break;
        }
        let budget = (remaining - refs_cost).min(per);
        let best = n.blocks.iter().max_by(|a, b| {
            score_terms(&a.terms, &q, &concept, &learned)
                .total_cmp(&score_terms(&b.terms, &q, &concept, &learned))
                .then_with(|| b.start.cmp(&a.start))
        });
        let Some(block) = best else {
            continue;
        };
        let excerpt: String = block.text.chars().take(budget).collect();
        let end_line = block.start + excerpt.lines().count().saturating_sub(1);
        remaining = remaining.saturating_sub(refs_cost + excerpt.chars().count());
        result.push(ObsidianRecallNote {
            name: n.entry.name.clone(),
            relative_path: n.entry.relative_path.clone(),
            excerpt,
            score: (scores[i] * 10.0) as u32,
            start_line: block.start,
            end_line: end_line.min(block.end),
            related_paths: related,
        });
    }
    let vault_name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Obsidian Vault")
        .to_owned();
    let all_notes = if explicit {
        notes
            .iter()
            .take(60)
            .map(|n| n.entry.relative_path.clone())
            .collect()
    } else {
        Vec::new()
    };
    Ok(ObsidianRecallResult {
        vault_name,
        total_notes,
        all_notes,
        notes: result,
    })
}
pub(super) fn read_view(
    root: &Path,
    target: &Path,
    scope: &AgentFileScope,
    start: Option<usize>,
    end: Option<usize>,
) -> Result<String, String> {
    let relative = target
        .strip_prefix(root)
        .map_err(|_| "File or folder not found.")?
        .to_string_lossy()
        .replace('\\', "/");
    let text = fs::read_to_string(target).map_err(|_| "File or folder not found.")?;
    let mut entries = Vec::new();
    walk_vault(root, root, &mut entries, MAX_ENTRIES, Some(scope));
    let resolver = LinkIndex::new(root, Some(scope), &entries);
    let (view, _) = resolver.filter(&relative, &text);
    if let Some(start) = start {
        if start == 0 {
            return Err("Invalid line range.".into());
        }
        let end = end.unwrap_or(start).min(start.saturating_add(199));
        if end < start {
            return Err("Invalid line range.".into());
        }
        return Ok(view
            .lines()
            .skip(start - 1)
            .take(end - start + 1)
            .collect::<Vec<_>>()
            .join("\n"));
    }
    Ok(view)
}

#[cfg(test)]
mod tests {
    use super::super::{obsidian_agent_recall, obsidian_agent_vault, obsidian_read_note};
    use serde_json::{json, Value};
    use std::{
        fs,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "cosmocode-hybrid-{}",
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(p.join("restricted")).unwrap();
            Self(p)
        }
        fn put(&self, p: &str, t: &str) {
            fs::write(self.0.join(p), t).unwrap();
        }
        fn root(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
        fn recall(&self, q: &str, denied: bool) -> Value {
            serde_json::to_value(
                obsidian_agent_recall(
                    self.root(),
                    if denied {
                        vec!["restricted".into()]
                    } else {
                        vec![]
                    },
                    q.into(),
                    Some(5),
                    Some(3000),
                )
                .unwrap(),
            )
            .unwrap()
        }
        fn call(&self, action: &str, args: Value) -> Result<Value, String> {
            obsidian_agent_vault(self.root(), vec!["restricted".into()], action.into(), args)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn hybrid_lexical_bilingual_concept_and_distributional_matches_with_bounded_graph() {
        let f = Fixture::new();
        f.put("Recovery.md","# Restore procedure\n\nRecover a backup safely. Snapshot repository. [[Key steps]] [[restricted/HIDDEN-ALPHA|hidden alias]]");
        f.put("Key steps.md", "Rotate encryption key after verification.");
        f.put(
            "Followup.md",
            "Verify checksums before deleting originals. [[Recovery]]",
        );
        f.put("Expense.md", "Оплата: стоимость поездки 5000 тенге.");
        f.put("Noise.md", "Cats eat fish. Unrelated material.");
        f.put(
            "Research.md",
            "Quasar spectroscopy redshift.\n\nQuasar spectroscopy redshift.",
        );
        f.put(
            "Distance.md",
            "Redshift determines distance. Spectroscopy evidence.",
        );
        f.put(
            "restricted/HIDDEN-ALPHA.md",
            "Quasar backup стоимость hidden secret contents",
        );
        let a = f.recall("backup", true);
        let names = a["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["relativePath"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(names.first(), Some(&"Recovery.md"));
        assert!(names.contains(&"Key steps.md") && names.contains(&"Followup.md"));
        assert!(!names.contains(&"Noise.md"));
        assert!(a["notes"][0]["relatedPaths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "Key steps.md"));
        assert!(!a.to_string().contains("HIDDEN-ALPHA"));
        let b = f.recall("budget", true);
        assert_eq!(b["notes"][0]["relativePath"], "Expense.md");
        let b = f.recall("quasar", true);
        assert_eq!(b["notes"][0]["relativePath"], "Research.md");
        assert!(
            b["notes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|n| n["relativePath"] == "Distance.md"),
            "{b}"
        );
        let p = a["notes"][0]["relativePath"].as_str().unwrap();
        let range=f.call("read",json!({"relativePath":p,"startLine":a["notes"][0]["startLine"],"endLine":a["notes"][0]["endLine"]})).unwrap();
        assert!(range.as_str().unwrap().contains("Recover a backup"));
        assert!(!range.to_string().contains("HIDDEN-ALPHA"));
        assert!(a.to_string().len() < 3000);
    }
    #[test]
    fn exclusions_fresh_graph_and_link_views_and_original_note_preserved() {
        let f = Fixture::new();
        let content="Topic retrieval\n\n[[restricted/HIDDEN-ZULU|secret alias]] [private label](restricted/HIDDEN-ZULU.md)\n[hidden-ref]: restricted/HIDDEN-ZULU.md\n[secret][hidden-ref]\n[[Missing-ZULU|missing alias]]\n[[Visible]]";
        f.put("Index.md", content);
        f.put("Visible.md", "Linked data");
        f.put(
            "restricted/HIDDEN-ZULU.md",
            "Topic retrieval unique forbidden phrase",
        );
        assert!(f
            .recall("topic retrieval", false)
            .to_string()
            .contains("HIDDEN-ZULU"));
        for data in [
            f.recall("topic retrieval", true),
            f.call("search", json!({"query":"topic retrieval"}))
                .unwrap(),
            f.call("read", json!({"relativePath":"Index.md"})).unwrap(),
        ] {
            let s = data.to_string();
            for hidden in [
                "HIDDEN-ZULU",
                "secret alias",
                "private label",
                "hidden-ref",
                "Missing-ZULU",
                "missing alias",
                "unique forbidden phrase",
            ] {
                assert!(!s.contains(hidden), "{hidden}: {s}");
            }
        }
        let absent = f
            .call("read", json!({"relativePath":"absent.md"}))
            .unwrap_err();
        assert_eq!(
            f.call("read", json!({"relativePath":"restricted/HIDDEN-ZULU.md"}))
                .unwrap_err(),
            absent
        );
        assert_eq!(
            f.call("search", json!({"query":"unique forbidden phrase"}))
                .unwrap(),
            json!([])
        );
        assert!(f
            .call(
                "write",
                json!({"relativePath":"Index.md","content":"overwrite"})
            )
            .is_err());
        assert_eq!(
            obsidian_read_note(f.root(), "Index.md".into()).unwrap(),
            content
        );
        f.call(
            "append",
            json!({"relativePath":"Index.md","addition":"New safe paragraph"}),
        )
        .unwrap();
        assert!(obsidian_read_note(f.root(), "Index.md".into())
            .unwrap()
            .starts_with(content));
        fs::rename(f.0.join("Visible.md"), f.0.join("restricted/Visible.md")).unwrap();
        let fresh = f.recall("topic retrieval", true).to_string();
        assert!(!fresh.contains("Visible.md"));
        assert!(!fresh.contains("[[Visible]]"));
    }
}
