//! Session authorization and operation classification shared by policy and execution.
use super::Session;

pub(super) fn ensure_tool(session: &Session, name: &str) -> Result<(), String> {
    if !session.names.iter().any(|allowed| allowed == name) {
        return Err("Инструмент не разрешён в этой сессии".into());
    }
    Ok(())
}

pub(super) fn is_read_only(name: &str) -> bool {
    matches!(
        name,
        "read_text_file"
            | "read_multiple_files"
            | "list_directory"
            | "search_files"
            | "test_env_list"
            | "test_env_read"
            | "test_env_programs"
            | "agent_browser_current"
            | "agent_browser_logs"
            | "get_file_info"
            | "code_search"
            | "code_intelligence"
            | "read_document"
            | "read_word_document"
            | "read_spreadsheet"
            | "list_note_folders"
            | "list_image_materials"
            | "read_web_page"
            | "web_search"
            | "news_search"
            | "image_search"
    )
}

pub(super) fn ensure_confirmation(mode: &str, approved: bool) -> Result<(), String> {
    if mode == "confirm" && !approved {
        return Err("Нужно подтверждение пользователя".into());
    }
    Ok(())
}

pub(super) fn ensure_approved_paths(
    expected: &[String],
    current: &mut [String],
    message: &str,
) -> Result<(), String> {
    let mut expected = expected.to_vec();
    expected.sort();
    current.sort();
    if expected != current {
        return Err(message.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    #[test]
    fn confirmation_and_exact_path_set_are_required() {
        assert!(ensure_confirmation("confirm", false).is_err());
        assert!(ensure_confirmation("confirm", true).is_ok());
        let paths = |items: &[&str]| {
            items
                .iter()
                .map(|item| item.to_string())
                .collect::<Vec<_>>()
        };
        let approved = paths(&["vault/a.txt", "vault/b.txt"]);
        assert!(ensure_approved_paths(
            &approved,
            &mut paths(&["vault/b.txt", "vault/a.txt"]),
            "changed"
        )
        .is_ok());
        for changed in [
            paths(&["vault/a.txt"]),
            paths(&["vault/a.txt", "outside/secret.txt"]),
            paths(&["vault/a.txt", "vault/b.txt", "outside/extra"]),
        ] {
            assert!(ensure_approved_paths(&approved, &mut changed.clone(), "changed").is_err());
        }
    }

    #[test]
    fn session_membership_is_exact_and_unknown_operations_are_not_reads() {
        let session = Session {
            planning: false,
            roots: vec![],
            mode: "full".into(),
            config: Default::default(),
            names: vec!["read_text_file".into()],
            schemas: HashMap::new(),
            file_scope: None,
            allowed_documents: Default::default(),
            allowed_images: Vec::new(),
            read_versions: Arc::new(Mutex::new(HashMap::new())),
            test_environment: None,
        };
        assert!(ensure_tool(&session, "read_text_file").is_ok());
        for name in ["read_text_file_extra", "READ_TEXT_FILE", "write_file", ""] {
            assert!(ensure_tool(&session, name).is_err());
        }
        for name in [
            "write_file",
            "edit_file",
            "apply_patch",
            "delete_path",
            "run_command",
            "unknown",
        ] {
            assert!(!is_read_only(name), "{name} must hold an exclusive lease");
        }
        assert!(is_read_only("read_text_file"));
    }
}
