mod agent_browser;
mod agent_file_scope;
mod api_inference;
mod app_updater;
mod audio_inference;
mod completion;
#[cfg(windows)]
mod completion_activation;
mod compute_budget;
mod desktop;
mod platform;
#[cfg(windows)]
mod runtime_metrics;
mod security_audit;
mod storage_materials;
mod test_environment;
mod test_environment_network;
#[cfg(windows)]
mod test_environment_runner;
mod video_inference;
mod video_input;
pub(crate) use desktop::open_attachment_in_default_app;
mod document_library;
mod documents;
mod fs_util;
mod gguf;
mod hardware;
mod history;
mod http;
mod hugging_face;
mod image_inference;
mod image_network;
mod inference;
mod lifecycle;
mod llama_engine;
mod llama_installer;
mod llama_pins;
mod managed_tools;
mod mcp;
mod mcp_worker;
mod model_compatibility;
mod model_library;
mod model_runtime;
mod model_setup;
mod model_speed;
mod model_vision;
mod models_registry;
mod native_error;
mod obsidian;
mod pdf;
mod persistent_memory;
mod personal_notes;
mod planning;
mod project_folders;
mod repo_map;
mod resource_scheduler;
mod runtime_install;
mod sd_installer;
mod sd_runtime;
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
use tauri::Manager;

pub(crate) fn verification_mode() -> bool {
    std::env::args_os().any(|arg| arg == "--verify-runtime")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    if !verification_mode() {
        // Diagnostics use an isolated profile and must not activate a user's app.
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                lifecycle::show(app);
            }))
            .plugin(tauri_plugin_notification::init());
    }
    builder
        .manage(inference::InferenceState::default())
        .manage(image_inference::ImageInferenceState::default())
        .manage(llama_engine::Engine::default())
        .manage(llama_installer::LlamaInstallState::default())
        .manage(sd_installer::SdInstallState::default())
        .manage(model_library::components::ComponentInstallState::default())
        .manage(resource_scheduler::ResourceScheduler::default())
        .manage(inference::ModelResidencyState::default())
        .manage(lifecycle::ShutdownState::default())
        .manage(lifecycle::TrayBehavior::default())
        .manage(model_setup::ModelDownloads::default())
        .manage(speech::SpeechState::default())
        .manage(model_library::LibraryDownloads::default())
        .manage(speech::MicrophoneAccess::default())
        .manage(tools::ToolState::default())
        .manage(security_audit::AuditState::default())
        .manage(mcp::McpState::default())
        .manage(skills::SkillsState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            storage::setup(app).map_err(std::io::Error::other)?;
            if let Ok(root) = storage::root(app.handle()) {
                tauri::async_runtime::spawn_blocking(move || {
                    runtime_install::cleanup_stale(&root, "sd-stage-");
                    runtime_install::cleanup_stale(&std::env::temp_dir(), "cosmocode-sd-");
                });
            }
            lifecycle::setup(app)?;
            thinking_registry::start(app.handle());
            models_registry::load(app.handle());
            if verification_mode() {
                if let Some(fixtures) = std::env::var_os("COSMOCODE_VERIFY_AUDIO_ROOT") {
                    audio_inference::verify::start(app.handle(), fixtures.into());
                }
            }
            if let Some(path) = std::env::var("COSMOCODE_VERIFY_ADAPTER_REPORT")
                .ok()
                .filter(|_| cfg!(debug_assertions) || verification_mode())
            {
                tools::verify_adapter(app.handle(), path);
            }
            #[cfg(debug_assertions)]
            if verification_mode() {
                if let Ok(path) = std::env::var("COSMOCODE_VERIFY_SECURITY_AUDIT_REPORT") {
                    security_audit::verify(app.handle(), path);
                }
            }
            #[cfg(debug_assertions)]
            if let Ok(path) = std::env::var("COSMOCODE_VERIFY_DEVELOPMENT_REPORT") {
                verify_development::start(app.handle(), path);
            }
            #[cfg(debug_assertions)]
            if let Ok(path) = std::env::var("COSMOCODE_VERIFY_SCOPE_REPORT") {
                verify_development::start_scope(app.handle(), path);
            }
            #[cfg(debug_assertions)]
            if verification_mode()
                && std::env::var("COSMOCODE_VERIFY_PROGRAM_BROWSER_AGENT").as_deref() == Ok("1")
            {
                verify_development::start_program_browser_agent_eval(app.handle());
            }
            #[cfg(debug_assertions)]
            if let Ok(path) = std::env::var("COSMOCODE_VERIFY_TEST_ENVIRONMENT_REPORT") {
                verify_development::start_test_environment(app.handle(), path);
            }
            if let Some(report) = std::env::var("COSMOCODE_VERIFY_SPEED_REPORT")
                .ok()
                .filter(|_| cfg!(debug_assertions) || verification_mode())
            {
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
            completion::completion_window_active,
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
            storage::api_set_credential,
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
            video_inference::video_catalog,
            video_inference::local_video_models,
            video_inference::video_model_capabilities,
            video_input::validate_video_input,
            video_inference::install_video_model,
            video_inference::delete_video_model,
            video_inference::generate_video,
            video_inference::list_cloud_video_jobs,
            video_inference::resume_cloud_video_job,
            video_inference::stop_video_generation,
            video_inference::list_stored_video,
            video_inference::read_generated_video,
            video_inference::export_stored_video_download,
            video_inference::reveal_stored_video,
            audio_inference::audio_model_capabilities,
            audio_inference::generate_audio,
            audio_inference::stop_audio_generation,
            audio_inference::library::list_stored_audio,
            audio_inference::library::read_generated_audio,
            audio_inference::library::export_stored_audio_download,
            audio_inference::library::export_stored_audio_format,
            audio_inference::library::reveal_stored_audio,
            audio_inference::local_audio_models,
            audio_inference::generative::generative_audio_catalog,
            audio_inference::generative::preview_generative_audio_model,
            audio_inference::generative::install_generative_audio_runtime,
            audio_inference::generative::install_generative_audio_model,
            audio_inference::conversion::audio_export_formats,
            audio_inference::delete_audio_model,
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
            llama_engine::list_llama_devices,
            llama_installer::install_llama_server,
            llama_installer::cancel_llama_install,
            sd_installer::sd_runtime_status,
            sd_installer::install_sd_engine,
            sd_installer::cancel_sd_install,
            model_library::models_folder_path,
            model_library::open_models_folder,
            model_library::components::install_model_components,
            model_library::components::select_local_model_component,
            model_library::components::retry_model_companion_sources,
            model_library::components::cancel_model_components,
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
            inference::suspend_model_task,
            inference::resume_model_task,
            inference::unload_idle_model,
            inference::finish_model_task,
            history::load_chat_history,
            history::load_chat_drafts,
            history::save_chat_draft,
            history::load_draft_files,
            desktop::read_dropped_file,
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
            security_audit::security_audit_run,
            security_audit::security_audit_cancel,
            security_audit::security_audit_evidence,
            test_environment::test_environment_status,
            test_environment::test_environment_delete,
            test_environment::test_environment_open,
            agent_browser::agent_browser_status,
            agent_browser::agent_browser_close,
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
            resource_scheduler::resource_queue_pause,
            resource_scheduler::resource_queue_promote,
            resource_scheduler::resource_queue_cancel,
            inference::model_hardware_info,
            model_speed::model_speed_history,
            model_compatibility::model_thinking_support,
            model_compatibility::model_compatibility_history,
            inference::local_chat,
            inference::cancel_local_chat,
            desktop::read_project_directory,
            desktop::open_project_file,
            desktop::open_project_folder,
            desktop::open_project_terminal,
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
            obsidian::obsidian_scoped_materials,
            obsidian::obsidian_agent_vault,
            obsidian::obsidian_agent_recall,
            obsidian::obsidian_attach_inline_agent,
            obsidian::obsidian_search_storage,
            obsidian::obsidian_storage_revision,
            obsidian::obsidian_attach_storage_material,
            obsidian::obsidian_read_asset,
            repo_map::project_repo_map,
            repo_map::project_rules,
            api_inference::api_test_connection,
            models_registry::models_dev_context,
            models_registry::models_dev_modalities,
            models_registry::models_dev_pricing,
            models_registry::models_image_capabilities,
            models_registry::local_image_capabilities,
            image_inference::generate_images,
            image_inference::stop_image_generation,
            image_inference::read_generated_image,
            image_inference::reveal_generated_image,
            image_inference::library::list_stored_images,
            image_inference::library::store_chat_image,
            image_inference::materials::image_material_targets,
            image_inference::materials::place_image_in_material,
            image_inference::materials::export_note_with_images,
            image_inference::library::save_image_version,
            image_inference::library::read_image_edit_recipe,
            image_inference::library::export_image_download,
            image_inference::library::export_stored_image_download,
            image_inference::list_local_image_engines,
            api_inference::api_model_thinking_support,
            api_inference::api_stream_chat,
            api_inference::api_stop_chat,
            api_inference::api_transcribe_speech,
            desktop::open_attachment_in_default_app,
            desktop::set_keep_awake,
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
async fn ensure_ollama_running(app: tauri::AppHandle) -> Result<bool, String> {
    if crate::llama_engine::runtime(&app).await.is_ok() {
        return Ok(true);
    }
    Ok(crate::llama_engine::restart(&app).await.is_ok())
}
