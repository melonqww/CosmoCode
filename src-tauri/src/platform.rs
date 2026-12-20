//! Packaged executable selection and identical background stdio process defaults.
//! Callers retain argument construction, credential scope and job ownership.
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

fn node_name(windows: bool) -> &'static str {
    if windows {
        "node.exe"
    } else {
        "node"
    }
}

pub(crate) fn node_path(resources: &Path) -> PathBuf {
    resources.join(node_name(cfg!(windows)))
}

pub(crate) fn adapter_command(executable: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packaged_node_uses_resource_root_and_platform_filename() {
        assert_eq!(node_name(true), "node.exe");
        assert_eq!(node_name(false), "node");
        let root = std::env::temp_dir().join("CosmoCode проект with spaces");
        let executable = node_path(&root);
        assert_eq!(executable.parent(), Some(root.as_path()));
        assert_eq!(executable.file_name().unwrap(), node_name(cfg!(windows)));
        let command = adapter_command(&executable);
        assert_eq!(command.as_std().get_program(), executable.as_os_str());
        assert_eq!(command.as_std().get_args().count(), 0);
    }
}
