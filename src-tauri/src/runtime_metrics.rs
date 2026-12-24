//! Debug verification only. Windows Job commit peaks and sampled physical working sets
//! are different measurements; summed working sets can double-count shared pages.
use serde_json::{json, Value};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::{
        JobObjects::*,
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
        Threading::*,
    },
};
#[derive(Default)]
pub(crate) struct Metrics {
    samples: u32,
    complete: u32,
    peak_processes: u32,
    peak_complete_ws: Option<u64>,
    peak_partial_ws: Option<u64>,
    peak_individual_ws: Option<u64>,
    direct_process_peak_ws: Option<u64>,
}
pub(crate) fn enabled() -> bool {
    cfg!(debug_assertions) && crate::verification_mode()
}
fn update(target: &mut Option<u64>, value: u64) {
    *target = Some(target.unwrap_or(0).max(value))
}
fn process_counters(handle: HANDLE) -> Option<PROCESS_MEMORY_COUNTERS_EX> {
    // SAFETY: the caller owns a valid process handle with query access and the
    // output record is exactly the documented ABI size.
    unsafe {
        let mut m: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
        m.cb = std::mem::size_of_val(&m) as u32;
        if K32GetProcessMemoryInfo(
            handle,
            (&mut m as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
            m.cb,
        ) != 0
        {
            Some(m)
        } else {
            None
        }
    }
}
#[repr(C)]
struct Ids {
    assigned: u32,
    count: u32,
    ids: [usize; 32],
}
impl Metrics {
    pub(crate) fn sample(&mut self, job: HANDLE) {
        // SAFETY: borrowed live job handle, fixed oversized process-ID array and
        // bounded PID count. Every per-process handle is closed, no queries of
        // unrelated user processes.
        unsafe {
            let mut ids: Ids = std::mem::zeroed();
            let mut got = 0;
            let ok = QueryInformationJobObject(
                job,
                JobObjectBasicProcessIdList,
                (&mut ids as *mut Ids).cast(),
                std::mem::size_of_val(&ids) as u32,
                &mut got,
            );
            if ok == 0 || ids.count as usize > ids.ids.len() || ids.count == 0 {
                return;
            }
            self.samples += 1;
            self.peak_processes = self.peak_processes.max(ids.count);
            let mut sum = 0u64;
            let mut observed = 0u32;
            for pid in &ids.ids[..ids.count as usize] {
                let h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, *pid as u32);
                let h = if h.is_null() {
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid as u32)
                } else {
                    h
                };
                if h.is_null() {
                    continue;
                }
                if let Some(m) = process_counters(h) {
                    sum = sum.saturating_add(m.WorkingSetSize as u64);
                    observed += 1;
                    update(&mut self.peak_individual_ws, m.PeakWorkingSetSize as u64);
                }
                CloseHandle(h);
            }
            if observed > 0 {
                update(&mut self.peak_partial_ws, sum);
            }
            if observed == ids.count && ids.count == ids.assigned {
                self.complete += 1;
                update(&mut self.peak_complete_ws, sum);
            }
        }
    }
    pub(crate) fn process_peak(&mut self, handle: HANDLE) {
        if let Some(m) = process_counters(handle) {
            update(
                &mut self.direct_process_peak_ws,
                m.PeakWorkingSetSize as u64,
            );
        }
    }
    pub(crate) fn finish(&self, job: HANDLE) -> Value {
        // SAFETY: both records have the exact documented size; the job remains
        // open until all peak accounting has been retrieved.
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = std::mem::zeroed();
            let mut n = 0;
            let commit = QueryInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&mut info as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
                &mut n,
            ) != 0;
            let counted = QueryInformationJobObject(
                job,
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&accounting) as u32,
                &mut n,
            ) != 0;
            json!({"peakJobCommitBytes":commit.then_some(info.PeakJobMemoryUsed),"peakSingleProcessCommitBytes":commit.then_some(info.PeakProcessMemoryUsed),"sampledPeakSumOfWorkingSetsBytes":self.peak_complete_ws,"sampledPeakPartialWorkingSetBytes":self.peak_partial_ws,"sampledPeakIndividualWorkingSetBytes":self.peak_individual_ws,"directProcessPeakWorkingSetBytes":self.direct_process_peak_ws,"samples":self.samples,"completeSamples":self.complete,"peakSampledConcurrentProcesses":self.peak_processes,"totalJobProcesses":counted.then_some(accounting.TotalProcesses),"activeProcessesAtCompletion":counted.then_some(accounting.ActiveProcesses)})
        }
    }
}
