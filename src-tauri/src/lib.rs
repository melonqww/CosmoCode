mod api_inference;
mod app_updater;
mod completion;
#[cfg(windows)]
mod completion_activation;
mod compute_budget;
mod project_folders;
mod document_library;
mod documents;
mod fs_util;
mod hardware;
mod history;
mod http;
mod hugging_face;
mod inference;
mod lifecycle;
mod managed_tools;
mod mcp;
mod mcp_worker;
mod model_compatibility;
mod model_vision;
mod model_library;
mod model_runtime;
mod model_setup;
mod model_speed;
mod models_registry;
mod obsidian;
mod pdf;
mod persistent_memory;
mod personal_notes;
mod planning;
mod repo_map;
mod resource_scheduler;
mod search_settings;
mod skills;
mod source_index;
mod speech;
mod storage;
mod thinking_registry;
mod token_count;
mod token_usage;
mod tokenizer_registry;
mod tools;
#[cfg(debug_assertions)]
mod verify_development;
#[cfg(debug_assertions)]
mod verify_note_tools;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectEntry {
    name: String,
    relative_path: String,
    is_directory: bool,
}

fn project_path(root: &str, relative_path: Option<&str>) -> Result<(PathBuf, PathBuf), String> {
    let root = Path::new(root)
        .canonicalize()
        .map_err(|error| format!("Не удалось открыть папку проекта: {error}"))?;
    let requested = relative_path
        .filter(|value| !value.is_empty())
        .map(|value| root.join(value))
        .unwrap_or_else(|| root.clone());
    let target = requested
        .canonicalize()
        .map_err(|error| format!("Не удалось прочитать путь: {error}"))?;
    if !target.starts_with(&root) {
        return Err("Путь находится за пределами папки проекта".into());
    }
    Ok((root, target))
}

#[tauri::command]
fn read_project_directory(
    root: String,
    relative_path: Option<String>,
) -> Result<Vec<ProjectEntry>, String> {
    let (root, directory) = project_path(&root, relative_path.as_deref())?;
    if !directory.is_dir() {
        return Err("Это не папка".into());
    }

    let mut entries = Vec::new();
    for item in
        fs::read_dir(&directory).map_err(|error| format!("Не удалось прочитать папку: {error}"))?
    {
        let item = item.map_err(|error| format!("Не удалось прочитать элемент папки: {error}"))?;
        let path = item.path();
        let metadata = fs::symlink_metadata(&path)
            .map_err(|error| format!("Не удалось проверить элемент: {error}"))?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        let canonical = path
            .canonicalize()
            .map_err(|error| format!("Не удалось проверить путь элемента: {error}"))?;
        if !canonical.starts_with(&root) {
            continue;
        }
        let relative = canonical
            .strip_prefix(&root)
            .map_err(|_| "Путь находится за пределами папки проекта".to_owned())?;
        entries.push(ProjectEntry {
            name: item.file_name().to_string_lossy().into_owned(),
            relative_path: relative.to_string_lossy().replace('\\', "/"),
            is_directory: metadata.is_dir(),
        });
    }
    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
fn open_project_file(
    app: tauri::AppHandle,
    root: String,
    relative_path: String,
) -> Result<(), String> {
    let (root, path) = project_path(&root, Some(&relative_path))?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err("Файл не найден в папке проекта".into());
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть файл: {error}"))
}

#[tauri::command]
fn open_project_folder(
    app: tauri::AppHandle,
    root: String,
    relative_path: Option<String>,
) -> Result<(), String> {
    let (_, directory) = project_path(&root, relative_path.as_deref())?;
    if !directory.is_dir() {
        return Err("Папка не найдена в проекте".into());
    }
    app.opener()
        .open_path(directory.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть Проводник: {error}"))
}

#[tauri::command]
fn open_project_terminal(root: String) -> Result<(), String> {
    let (_, directory) = project_path(&root, None)?;
    if !directory.is_dir() {
        return Err("Папка проекта не найдена".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

        // Pass the working directory separately; never interpolate it into a shell command.
        let path = directory.to_string_lossy();
        let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
        if path.starts_with(r"UNC\") || path.starts_with(r"\\") {
            return Err("Командная строка требует локальную папку проекта".into());
        }
        let system_root = std::env::var_os("SystemRoot")
            .ok_or_else(|| "Не удалось найти командную строку Windows".to_owned())?;
        let executable = PathBuf::from(system_root).join("System32").join("cmd.exe");
        let wide = |value: &std::ffi::OsStr| -> Vec<u16> {
            value.encode_wide().chain(std::iter::once(0)).collect()
        };
        let executable = wide(executable.as_os_str());
        let working_directory = wide(std::ffi::OsStr::new(path));
        let parameters = wide(std::ffi::OsStr::new("/D /K"));
        let verb = wide(std::ffi::OsStr::new("open"));
        // Shell creates an independent interactive console without inheriting app pipes.
        // SAFETY: all strings are NUL-terminated and remain alive for the entire call.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                executable.as_ptr(),
                parameters.as_ptr(),
                working_directory.as_ptr(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if result <= 32 {
            return Err(format!(
                "Не удалось открыть командную строку (код Windows: {result})"
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Командная строка Windows доступна только в Windows".into())
    }
}

#[tauri::command]
fn open_attachment_in_default_app(
    app: tauri::AppHandle,
    name: String,
    data_url: String,
) -> Result<(), String> {
    let (_, encoded) = data_url
        .split_once(',')
        .ok_or_else(|| "Не удалось прочитать данные вложения".to_owned())?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|error| format!("Повреждены данные вложения: {error}"))?;
    let raw_name = Path::new(&name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("attachment.bin");
    let safe_name: String = raw_name
        .chars()
        .filter(|character| !character.is_control() && !"<>:\"/\\|?*".contains(*character))
        .collect();
    let file_name = if safe_name.trim().is_empty() {
        "attachment.bin"
    } else {
        &safe_name
    };
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Не удалось создать имя временного файла: {error}"))?
        .as_nanos();
    let temp_dir = std::env::temp_dir()
        .join("CosmoCode")
        .join("opened-attachments");
    fs::create_dir_all(&temp_dir)
        .map_err(|error| format!("Не удалось создать временную папку: {error}"))?;
    let path = temp_dir.join(format!("{timestamp}-{file_name}"));
    let mut file = fs::File::create(&path)
        .map_err(|error| format!("Не удалось сохранить вложение: {error}"))?;
    file.write_all(&bytes)
        .map_err(|error| format!("Не удалось записать вложение: {error}"))?;
    drop(file);
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть файл приложением Windows: {error}"))
}

pub(crate) fn verification_mode() -> bool {
    std::env::args_os().any(|arg| arg == "--verify-runtime")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    if !verification_mode() {
        // Diagnostics use an isolated profile and must not activate a user's app.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            lifecycle::show(app);
        })).plugin(tauri_plugin_notification::init());
    }
    builder
        .manage(inference::InferenceState::default())
        .manage(resource_scheduler::ResourceScheduler::default())
        .manage(inference::ModelResidencyState::default())
        .manage(lifecycle::ShutdownState::default())
        .manage(lifecycle::TrayBehavior::default())
        .manage(model_setup::ModelDownloads::default())
        .manage(speech::SpeechState::default())
        .manage(model_library::LibraryDownloads::default())
        .manage(speech::MicrophoneAccess::default())
        .manage(tools::ToolState::default())
        .manage(mcp::McpState::default())
        .manage(skills::SkillsState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            storage::setup(app).map_err(std::io::Error::other)?;
            lifecycle::setup(app)?;
            thinking_registry::start(app.handle());
            models_registry::load(app.handle());
            if let Some(path) = std::env::var("COSMOCODE_VERIFY_ADAPTER_REPORT").ok().filter(|_| cfg!(debug_assertions) || verification_mode()) {
                tools::verify_adapter(app.handle(), path);
            }
            #[cfg(debug_assertions)]
            if let Ok(path) = std::env::var("COSMOCODE_VERIFY_DEVELOPMENT_REPORT") {
                verify_development::start(app.handle(), path);
            }
            if let Some(report) = std::env::var("COSMOCODE_VERIFY_SPEED_REPORT").ok().filter(|_| cfg!(debug_assertions) || verification_mode()) {
                model_speed::verify_native(app.handle(), report);
            }
            if let Err(error) = completion::setup(app.handle()) {
                eprintln!("Completion notification setup: {error}");
            }
            #[cfg(all(windows, debug_assertions))]
            if let Some(report) = std::env::var_os("COSMOCODE_VERIFY_COMPLETION_REPORT") {
                completion::verify_native(app.handle().clone(), report.into());
            }
            #[cfg(debug_assertions)]
            if let Ok(report) = std::env::var("COSMOCODE_VERIFY_STORAGE_REPORT") {
                storage::verify_native(app.handle(), report);
            }
            #[cfg(debug_assertions)]
            if let Ok(report) = std::env::var("COSMOCODE_VERIFY_NOTES_REPORT") {
                verify_note_tools::start(app.handle(), report);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if storage::root(window.app_handle()).is_ok() {
                    api.prevent_close();
                    let minimize_to_tray = window
                        .app_handle()
                        .state::<lifecycle::TrayBehavior>()
                        .0
                        .load(std::sync::atomic::Ordering::SeqCst);
                    if minimize_to_tray {
                        let _ = window.hide();
                    } else {
                        lifecycle::request_exit(window.app_handle());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            model_library::model_repository_files,
            model_library::download_model_repository,
            model_library::resume_model_repository,
            model_library::pending_library_downloads,
            model_library::discard_library_download,
            model_library::cancel_library_download,
            model_library::library_models,
            model_library::open_model_folder,
            compute_budget::compute_limits,
            speech::delete_speech_model,
            speech::install_catalog_speech_model,
            completion::show_completion_notification,
            completion::take_completion_activation,
            project_folders::sync_project_folders,
            completion::completion_notifications_enabled,
            completion::completion_sounds,
            completion::import_completion_sound,
            completion::update_completion_sound,
            completion::remove_completion_sound,
            completion::play_completion_sound,
            completion::stop_completion_sound,
            storage::workspace_bootstrap,
            storage::workspace_save,
            storage::storage_info,
            storage::storage_open,
            storage::storage_backup,
            storage::transfer::storage_export,
            storage::transfer::storage_export_backup,
            storage::transfer::storage_import_preview,
            storage::transfer::storage_import_cancel,
            storage::transfer::storage_import_commit,
            storage::transfer::storage_import_restart,
            storage::transfer::storage_open_previous,
            skills::catalog_refresh,
            skills::skills_create,
            skills::skills_create_policy,
            skills::skills_list,
            skills::skills_availability,
            skills::skills_install,
            skills::skills_cancel,
            skills::skills_remove,
            skills::skills_read,
            skills::skills_github::skills_inspect_github,
            skills::skills_github::skills_import_github,
            skills::skills_github::skills_check_github_updates,
            skills::skills_github::skills_update_github,
            skills::skills_github::mcp_inspect_github,
            mcp::mcp_open_blender_addon,
            mcp::mcp_install_package,
            mcp::mcp_uninstall_package,
            mcp::mcp_set_secret,
            mcp::mcp_index,
            mcp::mcp_catalog,
            mcp::mcp_agent_policy,
            mcp::mcp_runtime,
            mcp::mcp_probe,
            mcp::mcp_agent_call,
            mcp::mcp_list,
            mcp::mcp_save,
            mcp::mcp_remove,
            mcp::mcp_inspect,
            mcp::mcp_call,
            mcp::mcp_stop,
            planning::save_plan_artifact,
            planning::export_plan_artifact,
            speech::speech_status,
            speech::allow_microphone_access,
            speech::install_speech_model,
            speech::transcribe_speech,
            speech::cancel_speech,
            model_setup::model_downloads,
            hugging_face::hf_catalog,
            hugging_face::hf_catalog_facets,
            hugging_face::hf_model_files,
            model_setup::local_runtime_status,
            model_setup::launch_ollama,
            hardware::computer_resources,
            model_setup::start_model_download,
            model_setup::cancel_model_download,
            model_setup::busy_models,
            model_setup::delete_local_model,
            lifecycle::set_interface_labels,
            lifecycle::shutdown_requested,
            lifecycle::abort_app_exit,
            lifecycle::complete_app_exit,
            inference::begin_model_task,
            inference::finish_model_task,
            history::load_chat_history,
            history::load_chat_drafts,
            history::save_chat_draft,
            history::load_draft_files,
            read_dropped_file,
            history::import_chat_history,
            history::list_history_library_files,
            history::open_history_library_file,
            history::export_history_library_file,
            history::load_chat_messages,
            history::load_task_memory_sources,
            history::search_context_fragments,
            history::save_history_patch,
            documents::extract_document_attachment,
            history::load_history_pdf_sources,
            history::read_history_pdf_attachment,
            documents::document_details,
            documents::open_document,
            documents::export_document,
            personal_notes::list_personal_notes,
            personal_notes::search_personal_notes,
            personal_notes::file_blocks::list_note_file_blocks,
            personal_notes::file_blocks::commit_note_file_blocks,
            personal_notes::file_blocks::add_note_file_block,
            personal_notes::file_blocks::update_note_file_block,
            personal_notes::file_blocks::remove_note_file_block,
            personal_notes::file_blocks::open_note_file_block,
            personal_notes::file_blocks::read_note_file_image,
            personal_notes::file_blocks::export_note_file_block,
            personal_notes::set_personal_note_pinned,
            personal_notes::set_note_folder_pinned,
            personal_notes::personal_note_details,
            personal_notes::save_personal_note,
            personal_notes::delete_personal_note,
            personal_notes::save_note_folder,
            personal_notes::delete_note_folder,
            personal_notes::open_personal_note_attachment,
            personal_notes::export_personal_note_attachment,
            search_settings::save_search_key,
            tools::adapter_settings,
            tools::save_adapter_settings,
            tools::prepare_agent_tools,
            tools::execute_agent_tool,
            tools::agent_tool_policy,
            tools::finish_agent_tools,
            tools::project_git,
            tools::list_file_changes,
            tools::file_change_diff,
            tools::restore_file_change,
            inference::count_local_tokens,
            inference::local_models,
            model_vision::model_image_support,
            hardware::computer_hardware,
            resource_scheduler::configure_resource_policy,
            resource_scheduler::resource_schedule,
            inference::model_hardware_info,
            model_speed::model_speed_history,
            model_compatibility::model_thinking_support,
            inference::local_chat,
            inference::cancel_local_chat,
            read_project_directory,
            open_project_file,
            open_project_folder,
            open_project_terminal,
            document_library::load_library_state,
            document_library::save_library_state,
            document_library::export_library_archive,
            document_library::export_library_upload,
            document_library::export_library_attachment,
            document_library::delete_library_upload,
            document_library::list_library_uploads,
            document_library::import_library_upload,
            document_library::open_library_upload,
            obsidian::obsidian_list_vault,
            obsidian::obsidian_read_note,
            obsidian::obsidian_write_note,
            obsidian::obsidian_append_note,
            obsidian::obsidian_delete_note,
            obsidian::obsidian_delete_entry,
            obsidian::obsidian_open_in_explorer,
            obsidian::obsidian_create_folder,
            obsidian::obsidian_move_entry,
            obsidian::obsidian_search_vault,
            obsidian::obsidian_recall_context,
            obsidian::obsidian_save_asset,
            obsidian::obsidian_read_asset,
            repo_map::project_repo_map,
            repo_map::project_rules,
            api_inference::api_test_connection,
            models_registry::models_dev_context,
            models_registry::models_dev_pricing,
            api_inference::api_model_thinking_support,
            api_inference::api_stream_chat,
            api_inference::api_stop_chat,
            api_inference::api_transcribe_speech,
            open_attachment_in_default_app,
            set_keep_awake,
            ensure_ollama_running,
            persistent_memory::memory_get_state,
            persistent_memory::memory_save_content,
            persistent_memory::memory_update_entry,
            persistent_memory::memory_open_file,
            persistent_memory::memory_open_folder,
            app_updater::app_update_check,
            app_updater::app_update_download,
            app_updater::app_update_cancel,
            app_updater::app_update_install,
            lifecycle::set_minimize_to_tray
        ])
        .run(tauri::generate_context!())
        .expect("error while running CosmoCode");
}

#[tauri::command]
fn set_keep_awake(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        const ES_CONTINUOUS: u32 = 0x80000000;
        const ES_SYSTEM_REQUIRED: u32 = 0x00000001;
        extern "system" {
            fn SetThreadExecutionState(es_flags: u32) -> u32;
        }
        let flags = if enabled {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        unsafe {
            SetThreadExecutionState(flags);
        }
    }
    let _ = enabled;
    Ok(())
}

#[tauri::command]
async fn ensure_ollama_running() -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;
    let is_up = || async {
        client
            .get("http://127.0.0.1:11434/api/tags")
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
    };
    if is_up().await {
        return Ok(true);
    }
    let mut cmd = std::process::Command::new("ollama");
    cmd.arg("serve")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let _ = cmd.spawn();
    for _ in 0..15 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if is_up().await {
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
fn read_dropped_file(path: String) -> Result<serde_json::Value, String> {
    let path = Path::new(&path);
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err("Only files can be attached".into());
    }
    const MAX: u64 = 25 * 1024 * 1024;
    if metadata.len() > MAX {
        return Err("File exceeds 25 MB".into());
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid file name")?;
    let mut bytes = Vec::new();
    use std::io::Read;
    (&mut file)
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX {
        return Err("File exceeds 25 MB".into());
    }
    Ok(serde_json::json!({"name":name,"data":STANDARD.encode(bytes)}))
}
