//! Child environments never inherit another search provider's credentials.
use tokio::process::Command;

pub(super) fn configure_search_credentials(
    command: &mut Command,
    selected: Option<(&str, &str)>,
) -> Result<(), String> {
    command
        .env_remove("COSMOCODE_TAVILY_KEY")
        .env_remove("COSMOCODE_BRAVE_KEY");
    if let Some((provider, key)) = selected {
        let variable = match provider {
            "tavily" => "COSMOCODE_TAVILY_KEY",
            "brave" => "COSMOCODE_BRAVE_KEY",
            _ => return Err("Unknown credential provider".into()),
        };
        command.env(variable, key);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[tokio::test]
    async fn actual_child_receives_only_selected_synthetic_key() {
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/adapters");
        let node = crate::platform::node_path(&resources);
        assert!(node.is_file(), "Prepared Node runtime is required");
        for selected in [
            None,
            Some(("tavily", "synthetic-tavily")),
            Some(("brave", "synthetic-brave")),
        ] {
            let mut command = crate::platform::adapter_command(&node);
            command
                .env("COSMOCODE_TAVILY_KEY", "stale-tavily")
                .env("COSMOCODE_BRAVE_KEY", "stale-brave");
            configure_search_credentials(&mut command, selected).unwrap();
            command.args(["-e", "process.stdout.write(JSON.stringify({tavily:process.env.COSMOCODE_TAVILY_KEY??null,brave:process.env.COSMOCODE_BRAVE_KEY??null}))"]);
            let output = command.output().await.unwrap();
            assert!(output.status.success());
            let value: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
            match selected {
                None => {
                    assert!(value["tavily"].is_null());
                    assert!(value["brave"].is_null());
                }
                Some(("tavily", key)) => {
                    assert_eq!(value["tavily"], key);
                    assert!(value["brave"].is_null());
                }
                Some(("brave", key)) => {
                    assert_eq!(value["brave"], key);
                    assert!(value["tavily"].is_null());
                }
                _ => unreachable!(),
            }
        }
    }

    #[test]
    fn unknown_provider_cannot_select_a_different_secret_slot() {
        let mut command = Command::new("unused");
        assert!(
            configure_search_credentials(&mut command, Some(("unknown", "synthetic"))).is_err()
        );
        assert!(command
            .as_std()
            .get_envs()
            .all(|(_, value)| value.is_none()));
    }
}
