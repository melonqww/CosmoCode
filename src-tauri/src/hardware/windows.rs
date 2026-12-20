//! Windows memory, CIM and GPU probes.
use super::AvailableMemory;
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::process::Command;

// Frequent UI monitoring is one native memory query, without CIM or child processes.
pub(super) fn computer_resources() -> Result<Value, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
            return Err("Не удалось проверить память компьютера".into());
        }
        return Ok(
            serde_json::json!({"availableRAMGB":status.ullAvailPhys as f64 / 1024.0_f64.powi(3),"ramGB":status.ullTotalPhys as f64 / 1024.0_f64.powi(3),"capturedAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64}),
        );
    }
    #[cfg(not(windows))]
    {
        Err("Мониторинг памяти пока поддерживается только в Windows".into())
    }
}

#[cfg(all(test, windows))]
mod resource_tests {
    #[test]
    fn computer_resources_returns_native_memory_snapshot() {
        let value = super::computer_resources().unwrap();
        let total = value["ramGB"].as_f64().unwrap();
        let free = value["availableRAMGB"].as_f64().unwrap();
        assert!(total > 0.0 && free >= 0.0 && free <= total);
        assert!(value["capturedAt"].as_u64().unwrap() > 0);
    }
}
pub(super) async fn computer_hardware() -> Result<Value, String> {
    if !cfg!(windows) {
        return Err("Автоопределение характеристик пока доступно только в Windows".into());
    }
    let script = r#"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
$os=Get-CimInstance Win32_OperatingSystem;$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1;
$cards=@(Get-CimInstance Win32_VideoController | ForEach-Object { @{name=$_.Name;totalGB=$null;freeGB=$null;source='Windows';dedicated=($_.Name -notmatch 'Intel.*(UHD|Iris|HD Graphics)|AMD Radeon\(TM\) Graphics|Microsoft Basic|Remote')} });
$nvidia=Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue;
if(!$nvidia -and (Test-Path 'C:\Windows\System32\nvidia-smi.exe')){$nvidia=Get-Item 'C:\Windows\System32\nvidia-smi.exe'};
if($nvidia){try{$nvidiaPath=if($nvidia.Source){$nvidia.Source}else{$nvidia.FullName};$rows=@(& $nvidiaPath --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits 2>$null);if($LASTEXITCODE -eq 0){foreach($row in $rows){$parts=$row -split ',';if($parts.Length -ge 3){$name=$parts[0].Trim();$cards=@($cards | Where-Object {$_.name -ne $name});$cards+=@{name=$name;totalGB=[double]$parts[1].Trim()/1024;freeGB=[double]$parts[2].Trim()/1024;source='NVIDIA';dedicated=$true}}}}}catch{}};
@{cpuName=$cpu.Name.Trim();cores=$cpu.NumberOfCores;ramGB=[double]$os.TotalVisibleMemorySize/1MB;availableRAMGB=[double]$os.FreePhysicalMemory/1MB;gpus=@($cards);capturedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()} | ConvertTo-Json -Depth 5 -Compress"#;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = tokio::time::timeout(Duration::from_secs(15), command.output())
        .await
        .map_err(|_| "Не удалось определить характеристики за 15 секунд")?
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("Windows не предоставила характеристики компьютера".into());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Не удалось прочитать характеристики: {e}"))
}

// Frequent admission checks use the OS API rather than launching CIM/PowerShell.
pub(super) async fn available_memory() -> Result<AvailableMemory, String> {
    #[cfg(windows)]
    let ram_gb = {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
            return Err("Не удалось проверить свободную оперативную память".into());
        }
        status.ullAvailPhys as f64 / (1024.0_f64.powi(3))
    };
    #[cfg(not(windows))]
    let ram_gb = {
        return Err("Проверка свободной памяти пока поддерживается только в Windows".into());
    };
    let mut command = Command::new("nvidia-smi.exe");
    command
        .args(["--query-gpu=memory.free", "--format=csv,noheader,nounits"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let gpu_gb = match tokio::time::timeout(Duration::from_secs(2), command.output()).await {
        Ok(Ok(output)) if output.status.success() => {
            single_gpu_free_gb(&String::from_utf8_lossy(&output.stdout))
        }
        _ => None,
    };
    Ok(AvailableMemory { ram_gb, gpu_gb })
}

// A single-GPU estimate is conservative; do not invent multi-GPU placement.
fn single_gpu_free_gb(text: &str) -> Option<f64> {
    let values = text
        .lines()
        .map(|line| line.trim().parse::<f64>())
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if values.len() != 1 {
        return None;
    }
    values
        .first()
        .copied()
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value / 1024.0)
}
#[cfg(test)]
mod gpu_tests {
    use super::*;
    #[test]
    fn free_memory_never_invents_multi_gpu_capacity() {
        assert_eq!(single_gpu_free_gb("4096\n"), Some(4.0));
        assert_eq!(single_gpu_free_gb("0"), Some(0.0));
        for invalid in ["", "4096\n4096", "NaN", "inf", "-1024", "N/A"] {
            assert_eq!(single_gpu_free_gb(invalid), None);
        }
    }
}
