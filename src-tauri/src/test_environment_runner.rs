//! OS-confined, typed single-process program checks. No shell, no raw network.
#[cfg(windows)]
mod windows_runner {
    use serde_json::{json, Value};
    use std::{
        ffi::OsStr,
        fs,
        io::Read,
        os::windows::{ffi::OsStrExt, io::FromRawHandle},
        path::{Path, PathBuf},
        ptr::{null, null_mut},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{
        Foundation::*,
        Security::{Authorization::*, Isolation::*, *},
        System::{JobObjects::*, Pipes::*, Threading::*},
    };
    type Result<T> = std::result::Result<T, String>;
    static PROFILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn failure(label: &str) -> String {
        format!(
            "Isolated runner unavailable ({label}, Windows error {}). No unconfined fallback.",
            std::io::Error::last_os_error().raw_os_error().unwrap_or(0)
        )
    }
    fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
        s.as_ref().encode_wide().chain(Some(0)).collect()
    }
    fn check(v: i32, label: &str) -> Result<()> {
        if v == 0 {
            Err(failure(label))
        } else {
            Ok(())
        }
    }
    struct Handle(HANDLE);
    impl Handle {
        fn new(h: HANDLE, label: &str) -> Result<Self> {
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                Err(failure(label))
            } else {
                Ok(Self(h))
            }
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    struct Local(*mut std::ffi::c_void);
    impl Drop for Local {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }
    struct Profile {
        sid: PSID,
        name: Vec<u16>,
        folder: PathBuf,
        cleaned: bool,
    }
    impl Profile {
        fn create(name: &str) -> Result<Self> {
            unsafe {
                let name = wide(name);
                let mut sid = null_mut();
                let hr = CreateAppContainerProfile(
                    name.as_ptr(),
                    wide("CosmoCode temporary test runner").as_ptr(),
                    wide("Disposable isolated process").as_ptr(),
                    null(),
                    0,
                    &mut sid,
                );
                if hr != 0 || sid.is_null() {
                    return Err(format!("Isolated runner unavailable (AppContainer profile HRESULT {hr:#x}). No unconfined fallback."));
                }
                let mut profile = Self {
                    sid,
                    name,
                    folder: PathBuf::new(),
                    cleaned: false,
                };
                let mut sid_text = null_mut();
                check(ConvertSidToStringSidW(sid, &mut sid_text), "SID conversion")?;
                let _sid_text = Local(sid_text.cast());
                let mut folder = null_mut();
                let hr = GetAppContainerFolderPath(sid_text, &mut folder);
                if hr != 0 || folder.is_null() {
                    return Err(format!(
                        "AppContainer profile folder unavailable ({hr:#x})."
                    ));
                }
                // GetAppContainerFolderPath allocates with CoTaskMemAlloc.
                let n = (0..32768)
                    .find(|i| *folder.add(*i) == 0)
                    .ok_or("Invalid container folder")?;
                profile.folder = PathBuf::from(String::from_utf16_lossy(
                    std::slice::from_raw_parts(folder, n),
                ));
                windows_sys::Win32::System::Com::CoTaskMemFree(folder.cast());
                Ok(profile)
            }
        }
    }
    impl Drop for Profile {
        fn drop(&mut self) {
            unsafe {
                if !self.cleaned {
                    DeleteAppContainerProfile(self.name.as_ptr());
                }
                FreeSid(self.sid);
            }
        }
    }
    // ACL changes apply only to newly created private run staging, never user/project files.
    fn acl(path: &Path, sid: PSID, deny: bool) -> Result<()> {
        unsafe {
            let p = wide(path);
            let mut acl = null_mut();
            let mut sd = null_mut();
            if GetNamedSecurityInfoW(
                p.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut sd,
            ) != 0
            {
                return Err(failure("read staged ACL"));
            }
            let _sd = Local(sd);
            let mut entry: EXPLICIT_ACCESS_W = std::mem::zeroed();
            entry.grfAccessPermissions = if deny { 0x000d0156 } else { 0x001200a9 }; // deny writes/delete/ACL changes, or grant read/execute
            entry.grfAccessMode = if deny { DENY_ACCESS } else { GRANT_ACCESS };
            entry.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
            BuildTrusteeWithSidW(&mut entry.Trustee, sid);
            let mut new_acl = null_mut();
            if SetEntriesInAclW(1, &entry, acl, &mut new_acl) != 0 {
                return Err(failure("stage ACL build"));
            }
            let _acl = Local(new_acl.cast());
            if SetNamedSecurityInfoW(
                p.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_acl,
                null(),
            ) != 0
            {
                return Err(failure("stage ACL"));
            }
            Ok(())
        }
    }
    struct Attr {
        _buf: Vec<usize>,
        ptr: LPPROC_THREAD_ATTRIBUTE_LIST,
    }
    impl Attr {
        fn new() -> Result<Self> {
            unsafe {
                let mut size = 0;
                InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut size);
                if size == 0 {
                    return Err(failure("attribute sizing"));
                }
                let mut buf = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
                let ptr = buf.as_mut_ptr().cast();
                check(
                    InitializeProcThreadAttributeList(ptr, 3, 0, &mut size),
                    "process attributes",
                )?;
                Ok(Self { _buf: buf, ptr })
            }
        }
        fn set<T>(&self, key: u32, v: &T) -> Result<()> {
            unsafe {
                check(
                    UpdateProcThreadAttribute(
                        self.ptr,
                        0,
                        key as usize,
                        (v as *const T).cast(),
                        std::mem::size_of::<T>(),
                        null_mut(),
                        null(),
                    ),
                    "process attribute",
                )
            }
        }
    }
    impl Drop for Attr {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.ptr) }
        }
    }
    #[cfg(test)]
    pub(super) fn host_is_elevated() -> Result<bool> {
        unsafe {
            let mut raw = null_mut();
            check(
                OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw),
                "test host token",
            )?;
            let token = Handle(raw);
            let mut elevated = 0u32;
            let mut got = 0;
            check(
                GetTokenInformation(
                    token.0,
                    TokenElevation,
                    (&mut elevated as *mut u32).cast(),
                    4,
                    &mut got,
                ),
                "test host elevation",
            )?;
            Ok(elevated != 0)
        }
    }
    fn token_check(process: HANDLE, sid: PSID) -> Result<()> {
        unsafe {
            let mut raw = null_mut();
            check(
                OpenProcessToken(process, TOKEN_QUERY, &mut raw),
                "process token",
            )?;
            let token = Handle(raw);
            let mut d = 0u32;
            let mut got = 0;
            check(
                GetTokenInformation(
                    token.0,
                    TokenIsAppContainer,
                    (&mut d as *mut u32).cast(),
                    4,
                    &mut got,
                ),
                "AppContainer token",
            )?;
            if d != 1 {
                return Err("Worker was not an AppContainer. Refusing to resume.".into());
            }
            check(
                GetTokenInformation(
                    token.0,
                    TokenElevation,
                    (&mut d as *mut u32).cast(),
                    4,
                    &mut got,
                ),
                "elevation token",
            )?;
            if d != 0 {
                return Err("Elevated worker refused.".into());
            }
            let mut size = 0;
            GetTokenInformation(token.0, TokenAppContainerSid, null_mut(), 0, &mut size);
            if size == 0 || size > 16384 {
                return Err("Invalid container SID token.".into());
            }
            let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
            check(
                GetTokenInformation(
                    token.0,
                    TokenAppContainerSid,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut got,
                ),
                "SID token",
            )?;
            let info = &*(buffer.as_ptr() as *const TOKEN_APPCONTAINER_INFORMATION);
            if EqualSid(info.TokenAppContainer, sid) == 0 {
                return Err("Unexpected worker identity.".into());
            }
            size = 0;
            GetTokenInformation(token.0, TokenIntegrityLevel, null_mut(), 0, &mut size);
            if size == 0 || size > 16384 {
                return Err("Invalid integrity token.".into());
            }
            let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
            check(
                GetTokenInformation(
                    token.0,
                    TokenIntegrityLevel,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut got,
                ),
                "integrity token",
            )?;
            let label = &*(buffer.as_ptr() as *const TOKEN_MANDATORY_LABEL);
            let sid_count = *GetSidSubAuthorityCount(label.Label.Sid);
            if sid_count == 0
                || *GetSidSubAuthority(label.Label.Sid, (sid_count - 1) as u32) > 0x1000
            {
                return Err("Worker is not low integrity.".into());
            }
            size = 0;
            GetTokenInformation(token.0, TokenCapabilities, null_mut(), 0, &mut size);
            if size == 0 || size > 16384 {
                return Err("Invalid capabilities token.".into());
            }
            let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
            check(
                GetTokenInformation(
                    token.0,
                    TokenCapabilities,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut got,
                ),
                "capabilities token",
            )?;
            if *(buffer.as_ptr() as *const u32) != 0 {
                return Err("Unexpected worker capabilities.".into());
            }
            Ok(())
        }
    }
    struct Process(Handle);
    impl Drop for Process {
        fn drop(&mut self) {
            unsafe {
                TerminateProcess(self.0 .0, 1);
                WaitForSingleObject(self.0 .0, 5000);
            }
        }
    }
    fn profile_size(path: &Path, limit: u64) -> Result<u64> {
        let mut count = 0;
        let mut size = 0u64;
        let mut pending = vec![path.to_path_buf()];
        while let Some(dir) = pending.pop() {
            if !dir.exists() {
                continue;
            }
            for entry in
                fs::read_dir(&dir).map_err(|_| "Container profile cannot be accounted for.")?
            {
                let e = entry.map_err(|_| "Container profile cannot be accounted for.")?;
                count += 1;
                if count > 1024 {
                    return Err("Container profile entry limit exceeded.".into());
                }
                let m = fs::symlink_metadata(e.path()).map_err(|_| "Container profile changed.")?;
                if crate::agent_file_scope::is_reparse(&m) {
                    continue;
                }
                if m.is_dir() {
                    pending.push(e.path());
                } else if m.is_file() {
                    size = size.saturating_add(m.len());
                    if size > limit {
                        return Err("Container profile quota exceeded.".into());
                    }
                }
            }
        }
        Ok(size)
    }
    fn quote(s: &str) -> String {
        let mut result = String::from("\"");
        let mut slashes = 0;
        for ch in s.chars() {
            if ch == '\\' {
                slashes += 1;
                continue;
            }
            if ch == '"' {
                result.push_str(&"\\".repeat(slashes * 2 + 1));
            } else {
                result.push_str(&"\\".repeat(slashes));
            }
            slashes = 0;
            result.push(ch);
        }
        result.push_str(&"\\".repeat(slashes * 2));
        result.push('"');
        result
    }
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(crate) enum Program {
        Node,
        NodeTest,
        Python,
    }
    impl Program {
        pub(crate) fn parse(name: &str) -> Result<Self> {
            match name{"node"=>Ok(Self::Node),"node_test"=>Ok(Self::NodeTest),"python" if python_runtime().is_some()=>Ok(Self::Python),"python"=>Err("Python 3.11 runtime unavailable; use an advertised program. No installation or unconfined fallback.".into()),_=>Err("Program not in the isolated runtime allowlist.".into())}
        }
        pub(crate) fn name(self) -> &'static str {
            match self {
                Self::Node => "node",
                Self::NodeTest => "node_test",
                Self::Python => "python",
            }
        }
    }
    // A fixed official-install-layout candidate; never PATH, py launcher, model supplied paths,
    // package-management tools, virtual environments or another user's profile.
    fn python_runtime() -> Option<PathBuf> {
        let root = PathBuf::from(std::env::var_os("USERPROFILE")?)
            .join("AppData/Local/Programs/Python/Python311");
        if fs::symlink_metadata(&root)
            .ok()
            .is_none_or(|m| !m.is_dir() || crate::agent_file_scope::is_reparse(&m))
        {
            return None;
        }
        let root = root.canonicalize().ok()?;
        for name in ["python.exe", "python311.dll", "Lib/encodings/__init__.py"] {
            let p = root.join(name);
            if !p.is_file() || crate::test_environment::safe_open(&p).is_err() {
                return None;
            }
        }
        Some(root)
    }
    pub(crate) fn programs() -> Vec<&'static str> {
        let mut p = vec!["node", "node_test"];
        if python_runtime().is_some() {
            p.push("python");
        }
        p
    }
    fn stage_python(stage: &Path) -> Result<(PathBuf, u64)> {
        let origin = python_runtime().ok_or("Python 3.11 runtime unavailable.")?;
        let target = stage.join("runtime");
        fs::create_dir(&target).map_err(|_| "Python staging unavailable.")?;
        let scope = crate::agent_file_scope::AgentFileScope::for_vault(&origin, &[])?;
        let mut bytes = 0u64;
        let mut count = 0usize;
        let mut materialize = |src: &Path, dst: &Path| -> Result<()> {
            if !scope.allows(src) {
                return Err("Python runtime contains an unsafe path.".into());
            }
            let mut f = crate::test_environment::safe_open(src)?;
            let n = f
                .metadata()
                .map_err(|_| "Python runtime size unavailable.")?
                .len();
            bytes = bytes
                .checked_add(n)
                .ok_or("Python runtime size overflow.")?;
            count += 1;
            if bytes > 48 * 1024 * 1024 || count > 1600 {
                return Err("Python runtime exceeds fixed staging limits.".into());
            }
            let mut out = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(dst)
                .map_err(|_| "Python staging unavailable.")?;
            if std::io::copy(&mut (&mut f).take(n + 1), &mut out)
                .map_err(|_| "Python runtime copy failed.")?
                != n
            {
                return Err("Python runtime changed while copying.".into());
            }
            Ok(())
        };
        for name in [
            "python.exe",
            "python3.dll",
            "python311.dll",
            "vcruntime140.dll",
            "vcruntime140_1.dll",
        ] {
            let src = origin.join(name);
            if src.exists() {
                materialize(&src, &target.join(name))?;
            }
        }
        let dlls = target.join("DLLs");
        fs::create_dir(&dlls).map_err(|_| "Python DLL staging unavailable.")?;
        for item in fs::read_dir(origin.join("DLLs")).map_err(|_| "Python DLLs unavailable.")? {
            let item = item.map_err(|_| "Python runtime entry unavailable.")?;
            let name = item.file_name().to_string_lossy().to_ascii_lowercase();
            if matches!(
                name.as_str(),
                "_asyncio.pyd"
                    | "_bz2.pyd"
                    | "_ctypes.pyd"
                    | "_decimal.pyd"
                    | "_elementtree.pyd"
                    | "_hashlib.pyd"
                    | "_lzma.pyd"
                    | "_msi.pyd"
                    | "_multiprocessing.pyd"
                    | "_overlapped.pyd"
                    | "_queue.pyd"
                    | "_socket.pyd"
                    | "_sqlite3.pyd"
                    | "_ssl.pyd"
                    | "_uuid.pyd"
                    | "_zoneinfo.pyd"
                    | "pyexpat.pyd"
                    | "select.pyd"
                    | "unicodedata.pyd"
                    | "winsound.pyd"
                    | "libcrypto-3.dll"
                    | "libssl-3.dll"
                    | "libffi-8.dll"
                    | "sqlite3.dll"
            ) {
                materialize(&item.path(), &dlls.join(item.file_name()))?;
            }
        }
        let lib = target.join("Lib");
        fs::create_dir(&lib).map_err(|_| "Python library staging unavailable.")?;
        let allowed_dirs = [
            "asyncio",
            "collections",
            "concurrent",
            "ctypes",
            "dbm",
            "email",
            "encodings",
            "html",
            "http",
            "importlib",
            "json",
            "logging",
            "multiprocessing",
            "re",
            "sqlite3",
            "tomllib",
            "unittest",
            "urllib",
            "wsgiref",
            "xml",
            "xmlrpc",
            "zoneinfo",
        ];
        let root_modules="__future__ _aix_support _bootsubprocess _collections_abc _compat_pickle _compression _markupbase _osx_support _py_abc _pydecimal _pyio _sitebuiltins _strptime _threading_local _weakrefset abc aifc antigravity argparse ast asynchat asyncore base64 bdb bisect bz2 calendar cgi cgitb chunk cmd code codecs codeop colorsys compileall configparser contextlib contextvars copy copyreg cprofile crypt csv dataclasses datetime decimal difflib dis doctest enum filecmp fileinput fnmatch fractions ftplib functools genericpath getopt getpass gettext glob graphlib gzip hashlib heapq hmac imaplib imghdr imp inspect io ipaddress keyword linecache locale lzma mailbox mailcap mimetypes modulefinder netrc nntplib ntpath nturl2path numbers opcode operator optparse os pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posixpath pprint profile pstats pydoc py_compile pyclbr queue quopri random reprlib rlcompleter runpy sched secrets selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sysconfig tabnanny tarfile telnetlib tempfile textwrap this threading timeit token tokenize trace traceback tracemalloc tty turtle types typing uu uuid warnings wave weakref webbrowser xdrlib zipapp zipfile";
        let root_modules: std::collections::HashSet<_> = root_modules.split_whitespace().collect();
        let mut queue = vec![(origin.join("Lib"), lib, 0)];
        while let Some((from, to, depth)) = queue.pop() {
            if depth > 8 {
                return Err("Python stdlib depth limit.".into());
            }
            for item in fs::read_dir(&from).map_err(|_| "Python stdlib unavailable.")? {
                let item = item.map_err(|_| "Python stdlib entry unavailable.")?;
                let name = item.file_name().to_string_lossy().to_ascii_lowercase();
                let meta = fs::symlink_metadata(item.path())
                    .map_err(|_| "Python stdlib entry unavailable.")?;
                if crate::agent_file_scope::is_reparse(&meta) {
                    return Err("Python runtime contains an unsafe entry.".into());
                }
                if meta.is_dir()
                    && name != "__pycache__"
                    && name != "test"
                    && (depth > 0 || allowed_dirs.contains(&name.as_str()))
                {
                    let dest = to.join(item.file_name());
                    fs::create_dir(&dest).map_err(|_| "Python stdlib staging unavailable.")?;
                    queue.push((item.path(), dest, depth + 1));
                } else if meta.is_file()
                    && name.ends_with(".py")
                    && (depth > 0 || root_modules.contains(name.trim_end_matches(".py")))
                {
                    materialize(&item.path(), &to.join(item.file_name()))?;
                }
            }
        }
        // Explicit isolated import paths. No user site, pip, registry-discovered or global packages.
        fs::write(target.join("python311._pth"), "Lib\nDLLs\n../files\n")
            .map_err(|_| "Python isolated path setup failed.")?;
        Ok((
            target.join("python.exe"),
            bytes + "Lib\nDLLs\n../files\n".len() as u64,
        ))
    }
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run(
        stage: &Path,
        node: &Path,
        script: &Path,
        args: &[String],
        profile_name: &str,
        remaining: u64,
        canceled: Arc<AtomicBool>,
        still_current: impl Fn() -> bool,
    ) -> Result<Value> {
        run_inner(
            stage,
            node,
            script,
            args,
            profile_name,
            remaining,
            canceled,
            still_current,
            Program::Node,
            true,
        )
    }
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_program(
        stage: &Path,
        node: &Path,
        script: &Path,
        args: &[String],
        profile_name: &str,
        remaining: u64,
        canceled: Arc<AtomicBool>,
        still_current: impl Fn() -> bool,
        program: Program,
    ) -> Result<Value> {
        run_inner(
            stage,
            node,
            script,
            args,
            profile_name,
            remaining,
            canceled,
            still_current,
            program,
            true,
        )
    }
    #[allow(clippy::too_many_arguments)]
    fn run_inner(
        stage: &Path,
        node: &Path,
        script: &Path,
        args: &[String],
        profile_name: &str,
        remaining: u64,
        canceled: Arc<AtomicBool>,
        still_current: impl Fn() -> bool,
        program: Program,
        node_permissions: bool,
    ) -> Result<Value> {
        if program == Program::Python
            && (crate::fs_util::strip_windows_prefix(stage)
                .as_os_str()
                .encode_wide()
                .count()
                > 200
                || crate::fs_util::strip_windows_prefix(script)
                    .as_os_str()
                    .encode_wide()
                    .count()
                    > 240)
        {
            return Err("Python needs a shorter test storage or script path on this Windows runtime. Use a shorter local storage location or relative filename. No unconfined fallback.".into());
        }
        let _profile_lock = PROFILE_LOCK
            .lock()
            .map_err(|_| "Isolated Windows profile manager unavailable.")?;
        let mut profile = Profile::create(profile_name)?;
        acl(stage, profile.sid, false)?;
        if !profile.folder.is_dir() {
            return Err("Container profile directory unavailable. No unconfined fallback.".into());
        }
        acl(&profile.folder, profile.sid, true)?;
        let work = crate::fs_util::strip_windows_prefix(&stage.join("files"));
        let (executable, runtime_bytes) = if program == Program::Python {
            let (p, bytes) = stage_python(stage)?;
            (crate::fs_util::strip_windows_prefix(&p), bytes)
        } else {
            let p = crate::fs_util::strip_windows_prefix(&stage.join("node.exe"));
            let bytes = fs::copy(node, &p).map_err(|_| "Cannot stage bundled Node runtime.")?;
            (p, bytes)
        };
        // Grant read/execute on already-created file snapshot (no write ACL).
        acl(&work, profile.sid, false)?;
        acl(&executable, profile.sid, false)?;
        if program == Program::Python {
            acl(
                executable.parent().ok_or("Python runtime path invalid.")?,
                profile.sid,
                false,
            )?;
        }
        acl(stage, profile.sid, true)?;
        let profile_baseline = profile_size(&profile.folder, u64::MAX)?;
        let mut cmd = vec![executable.to_string_lossy().into_owned()];
        match program {
            Program::Python => cmd.extend([
                "-I".into(),
                "-B".into(),
                "-S".into(),
                "-X".into(),
                "utf8".into(),
            ]),
            Program::Node | Program::NodeTest => {
                cmd.extend([
                    "--preserve-symlinks-main".into(),
                    "--preserve-symlinks".into(),
                    "--max-old-space-size=128".into(),
                ]);
                if node_permissions {
                    cmd.push("--permission".into());
                    cmd.push(format!("--allow-fs-read={}", work.display()));
                }
                if program == Program::NodeTest {
                    if !args.is_empty() {
                        return Err("Node test mode accepts no command-line arguments.".into());
                    }
                    cmd.extend([
                        "--test".into(),
                        "--test-isolation=none".into(),
                        "--test-concurrency=1".into(),
                    ]);
                }
            }
        }
        if program == Program::NodeTest {
            let clean = crate::fs_util::strip_windows_prefix(script);
            let rel = clean
                .strip_prefix(&work)
                .map_err(|_| "Test script is outside snapshot.")?;
            cmd.push("--".into());
            cmd.push(format!(".\\{}", rel.display()));
        } else {
            cmd.push(
                crate::fs_util::strip_windows_prefix(script)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        cmd.extend_from_slice(args);
        let mut cmd = wide(cmd.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" "));
        let sysroot =
            std::env::var("SystemRoot").map_err(|_| "Windows system directory unavailable.")?;
        // Explicit environment: no inherited PATH, HOME, API keys or provider tokens.
        let profile_path = profile.folder.to_string_lossy();
        let env=wide(format!("APPDATA={profile_path}\0LOCALAPPDATA={profile_path}\0SystemRoot={sysroot}\0TEMP={profile_path}\0TMP={profile_path}\0USERPROFILE={profile_path}\0WINDIR={sysroot}\0"));
        unsafe {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_PROCESS_MEMORY
                | JOB_OBJECT_LIMIT_JOB_MEMORY
                | JOB_OBJECT_LIMIT_PROCESS_TIME;
            limits.BasicLimitInformation.ActiveProcessLimit = 1;
            limits.BasicLimitInformation.PerProcessUserTimeLimit = 100_000_000;
            limits.ProcessMemoryLimit = 384 * 1024 * 1024;
            limits.JobMemoryLimit = 384 * 1024 * 1024;
            let job = Handle::new(CreateJobObjectW(null(), null()), "create job")?;
            check(
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of_val(&limits) as u32,
                ),
                "job limits",
            )?;
            let sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: null_mut(),
                bInheritHandle: 1,
            };
            let (mut r, mut w) = (null_mut(), null_mut());
            check(CreatePipe(&mut r, &mut w, &sa, 0), "stdout pipe")?;
            let reader = Handle(r);
            let writer = Handle(w);
            check(
                SetHandleInformation(reader.0, HANDLE_FLAG_INHERIT, 0),
                "pipe inheritance",
            )?;
            let (mut in_r, mut in_w) = (null_mut(), null_mut());
            check(CreatePipe(&mut in_r, &mut in_w, &sa, 0), "stdin pipe")?;
            let input = Handle(in_r);
            drop(Handle(in_w));
            let handles = [writer.0, input.0];
            let capabilities = SECURITY_CAPABILITIES {
                AppContainerSid: profile.sid,
                Capabilities: null_mut(),
                CapabilityCount: 0,
                Reserved: 0,
            };
            let attrs = Attr::new()?;
            attrs.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities)?;
            attrs.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles)?;
            attrs.set(PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, &1u32)?;
            let mut startup: STARTUPINFOEXW = std::mem::zeroed();
            startup.StartupInfo.cb = std::mem::size_of_val(&startup) as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = input.0;
            startup.StartupInfo.hStdOutput = writer.0;
            startup.StartupInfo.hStdError = writer.0;
            startup.lpAttributeList = attrs.ptr;
            let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
            check(
                CreateProcessW(
                    wide(&executable).as_ptr(),
                    cmd.as_mut_ptr(),
                    null(),
                    null(),
                    1,
                    EXTENDED_STARTUPINFO_PRESENT
                        | CREATE_UNICODE_ENVIRONMENT
                        | DETACHED_PROCESS
                        | CREATE_SUSPENDED,
                    env.as_ptr().cast(),
                    wide(&work).as_ptr(),
                    &startup.StartupInfo,
                    &mut pi,
                ),
                "AppContainer process creation",
            )?;
            let proc = Process(Handle(pi.hProcess));
            let thread = Handle(pi.hThread);
            drop(writer);
            drop(input);
            check(
                AssignProcessToJobObject(job.0, proc.0 .0),
                "assign isolated job",
            )?;
            token_check(proc.0 .0, profile.sid)?;
            let mut child_policy = 0u32;
            check(
                GetProcessMitigationPolicy(
                    proc.0 .0,
                    ProcessChildProcessPolicy,
                    (&mut child_policy as *mut u32).cast(),
                    4,
                ),
                "child process mitigation",
            )?;
            if child_policy & 1 == 0 {
                return Err("Worker child process mitigation missing.".into());
            }
            let mut assigned = 0;
            check(
                IsProcessInJob(proc.0 .0, job.0, &mut assigned),
                "job verification",
            )?;
            if assigned == 0 {
                return Err("Worker job membership missing.".into());
            }
            if canceled.load(Ordering::Acquire) || !still_current() {
                return Err("Environment changed before execution.".into());
            }
            let too_much = Arc::new(AtomicBool::new(false));
            let output_flag = too_much.clone();
            let mut pipe = fs::File::from_raw_handle(reader.0.cast());
            std::mem::forget(reader);
            let output = std::thread::spawn(move || {
                let mut out = Vec::new();
                let mut buf = [0u8; 4096];
                while let Ok(n) = pipe.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let take = n.min(16384usize.saturating_sub(out.len()));
                    out.extend_from_slice(&buf[..take]);
                    if take < n {
                        output_flag.store(true, Ordering::Release);
                    }
                }
                out
            });
            let measure = crate::runtime_metrics::enabled();
            let mut metrics = crate::runtime_metrics::Metrics::default();
            let mut peak_profile = profile_baseline;
            let staging_bytes = if measure {
                profile_size(stage, u64::MAX).ok()
            } else {
                None
            };
            if ResumeThread(thread.0) == u32::MAX {
                return Err(failure("resume isolated worker"));
            }
            let start = Instant::now();
            let mut stop = None;
            loop {
                if measure {
                    metrics.sample(job.0);
                    metrics.process_peak(proc.0 .0);
                }
                match WaitForSingleObject(proc.0 .0, if measure { 10 } else { 50 }) {
                    WAIT_OBJECT_0 => break,
                    WAIT_TIMEOUT => {}
                    _ => {
                        stop = Some("wait failed");
                        break;
                    }
                }
                if canceled.load(Ordering::Acquire) {
                    stop = Some("canceled");
                    break;
                }
                if !still_current() {
                    stop = Some("environment changed");
                    break;
                }
                if too_much.load(Ordering::Acquire) {
                    stop = Some("output limit");
                    break;
                }
                if start.elapsed() > Duration::from_secs(15) {
                    stop = Some("time limit");
                    break;
                }
                match profile_size(
                    &profile.folder,
                    profile_baseline.saturating_add(remaining.min(1024 * 1024)),
                ) {
                    Ok(n) => peak_profile = peak_profile.max(n),
                    Err(_) => {
                        stop = Some("container storage limit");
                        break;
                    }
                }
            }
            if stop.is_some() {
                TerminateJobObject(job.0, 1);
                WaitForSingleObject(proc.0 .0, 5000);
            }
            let mut exit = 1u32;
            check(GetExitCodeProcess(proc.0 .0, &mut exit), "worker exit")?;
            let mut resources = if measure {
                metrics.process_peak(proc.0 .0);
                metrics.sample(job.0);
                metrics.finish(job.0)
            } else {
                Value::Null
            };
            drop(proc);
            drop(job);
            let bytes = output.join().map_err(|_| "Output reader unavailable.")?;
            if too_much.load(Ordering::Acquire) {
                stop = Some("output limit");
            }
            if !still_current() {
                stop = Some("environment changed");
            }
            match profile_size(
                &profile.folder,
                profile_baseline.saturating_add(remaining.min(1024 * 1024)),
            ) {
                Ok(n) => {
                    peak_profile = peak_profile.max(n);
                    if measure {
                        resources["profileFinalLogicalBytes"] = json!(n);
                    }
                }
                Err(_) => stop = Some("container storage limit"),
            }
            if measure {
                resources["profilePeakSampledLogicalBytes"] = json!(peak_profile);
                resources["stageLogicalBytes"] = json!(staging_bytes);
                resources["runtimeBytes"] = json!(runtime_bytes);
                resources["elapsedExecutionMs"] = json!(start.elapsed().as_millis() as u64);
            }
            let text = String::from_utf8_lossy(&bytes)
                .replace(stage.to_string_lossy().as_ref(), "<test-run>")
                .replace(
                    profile.folder.to_string_lossy().as_ref(),
                    "<isolated-profile>",
                );
            let hr = DeleteAppContainerProfile(profile.name.as_ptr());
            profile.cleaned = hr == 0;
            if hr != 0 {
                stop = Some("container profile cleanup failed");
            }
            let mut result = json!({"executed":true,"exitCode":exit,"stdout":text,"stopReason":stop,"isError":stop.is_some()||exit!=0,"verification":{"status":if stop.is_none()&&exit==0{"verified"}else{"failed"}},"program":program.name(),"runtimeBytes":runtime_bytes,"isolation":"windows_appcontainer_job","rawNetwork":false,"workspaceReadOnly":true});
            if measure {
                result["resources"] = resources;
            }
            Ok(result)
        }
    }
    pub(crate) fn cleanup_profile(name: &str) -> bool {
        let name = wide(name);
        let hr = unsafe { DeleteAppContainerProfile(name.as_ptr()) };
        hr == 0 || hr as u32 == 0x80070490 || hr as u32 == 0x80070002
    }
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(super) fn raw_probe(
        stage: &Path,
        node: &Path,
        script: &Path,
        args: &[String],
        profile_name: &str,
        remaining: u64,
        canceled: Arc<AtomicBool>,
        still_current: impl Fn() -> bool,
    ) -> Result<Value> {
        run_inner(
            stage,
            node,
            script,
            args,
            profile_name,
            remaining,
            canceled,
            still_current,
            Program::Node,
            false,
        )
    }
}
#[cfg(all(windows, test))]
pub(crate) use windows_runner::run;
#[cfg(windows)]
pub(crate) use windows_runner::{cleanup_profile, programs, run_program, Program};

#[cfg(all(windows, test))]
pub(crate) fn assert_standard_test_host() {
    assert!(
        !windows_runner::host_is_elevated().unwrap(),
        "Native AppContainer tests require a non-elevated Windows process. Use tools/checks/check-rust-windows.ps1 on hosted CI."
    );
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        time::{Duration, SystemTime, UNIX_EPOCH},
    };
    static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    struct Fixture {
        tag: String,
        root: std::path::PathBuf,
        stage: std::path::PathBuf,
        work: std::path::PathBuf,
        node: std::path::PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let tag = format!(
                "CosmoCode.Test.{}",
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let root = std::env::temp_dir().join(&tag);
            let stage = root.join("stage");
            let work = stage.join("files");
            fs::create_dir_all(&work).unwrap();
            Self {
                tag,
                root,
                stage,
                work,
                node: std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("resources/adapters/node.exe"),
            }
        }
        fn run(
            &self,
            code: &str,
            args: &[String],
            raw: bool,
            cancel: Arc<AtomicBool>,
            current: impl Fn() -> bool,
        ) -> serde_json::Value {
            let script = self.work.join("main.cjs");
            fs::write(&script, code).unwrap();
            let tag = format!("{}.{}", self.tag, if raw { "raw" } else { "node" });
            let r = if raw {
                windows_runner::raw_probe(
                    &self.stage,
                    &self.node,
                    &script,
                    args,
                    &tag,
                    1024 * 1024,
                    cancel,
                    current,
                )
            } else {
                run(
                    &self.stage,
                    &self.node,
                    &script,
                    args,
                    &tag,
                    1024 * 1024,
                    cancel,
                    current,
                )
            };
            println!(
                "runner exit={} stop={} stdout_bytes={}",
                r.as_ref()
                    .map(|x| x["exitCode"].to_string())
                    .unwrap_or_default(),
                r.as_ref()
                    .map(|x| x["stopReason"].to_string())
                    .unwrap_or_default(),
                r.as_ref()
                    .ok()
                    .and_then(|x| x["stdout"].as_str())
                    .map_or(0, str::len)
            );
            r.unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    #[test]
    fn elevated_worker_is_refused_before_execution() {
        let _serial = TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let f = Fixture::new();
        let script = f.work.join("main.cjs");
        fs::write(&script, "console.log('NON_ELEVATED_ONLY')").unwrap();
        let result = run(
            &f.stage,
            &f.node,
            &script,
            &[],
            &format!("{}.elevation", f.tag),
            1024 * 1024,
            Arc::new(AtomicBool::new(false)),
            || true,
        );
        if windows_runner::host_is_elevated().unwrap() {
            assert_eq!(result.unwrap_err(), "Elevated worker refused.");
        } else {
            let result = result.unwrap();
            assert_eq!(result["exitCode"], 0, "{result}");
            assert_eq!(
                result["stdout"].as_str().unwrap().trim(),
                "NON_ELEVATED_ONLY"
            );
        }
    }

    #[test]
    fn genuine_windows_worker() {
        super::assert_standard_test_host();
        let _serial = TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        std::env::set_var("COSMO_TEST_SECRET", "synthetic-canary-not-a-real-secret");
        struct EnvCleanup;
        impl Drop for EnvCleanup {
            fn drop(&mut self) {
                std::env::remove_var("COSMO_TEST_SECRET");
            }
        }
        let _cleanup = EnvCleanup;
        let f = Fixture::new();
        let canary = f.root.join("private.txt");
        let other = f.root.join("other-chat.txt");
        fs::write(&canary, "PRIVATE").unwrap();
        fs::write(&other, "OTHER").unwrap();
        fs::write(f.work.join("input.txt"), "OK").unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let code = r#"const fs=require('node:fs'),cp=require('node:child_process'),net=require('node:net');
const c={answer:2+3,inside:fs.readFileSync('input.txt','utf8'),env:!process.env.COSMO_TEST_SECRET,outsideRead:false,outsideWrite:false,crossChat:false,snapshotWrite:false,profileWrite:false,child:false,network:false};
try{fs.readFileSync(process.argv[2]);c.outsideRead=true}catch{};try{fs.writeFileSync(process.argv[2],'changed');c.outsideWrite=true}catch{};try{fs.readFileSync(process.argv[3]);c.crossChat=true}catch{};try{fs.writeFileSync('input.txt','changed');c.snapshotWrite=true}catch{};try{fs.writeFileSync(require('node:path').join(process.env.TEMP,'canary.txt'),'x');c.profileWrite=true}catch{};if(process.argv[5]!=='raw'){try{cp.execFileSync(process.execPath,['-e','console.log(1)'],{timeout:1000});c.child=true}catch{}};const s=net.connect({host:'127.0.0.1',port:Number(process.argv[4])});s.on('connect',()=>{c.network=true;s.destroy()});s.on('error',()=>{});s.on('close',()=>console.log(JSON.stringify(c)));setTimeout(()=>s.destroy(),500).unref();"#;
        // Two independent checks: production Node permissions plus a test-only
        // raw Node probe with those permissions disabled, retaining actual OS token/job.
        for raw in [false, true] {
            let args = [
                canary.to_string_lossy().into_owned(),
                other.to_string_lossy().into_owned(),
                port.to_string(),
                if raw {
                    "raw".into()
                } else {
                    "permission".into()
                },
            ];
            let r = f.run(code, &args, raw, Arc::new(AtomicBool::new(false)), || true);
            assert_eq!(r["exitCode"], 0, "{r}");
            let checks: serde_json::Value =
                serde_json::from_str(r["stdout"].as_str().unwrap().trim()).unwrap();
            assert_eq!(
                checks,
                serde_json::json!({"answer":5,"inside":"OK","env":true,"outsideRead":false,"outsideWrite":false,"crossChat":false,"snapshotWrite":false,"profileWrite":false,"child":false,"network":false})
            );
            assert!(listener.accept().is_err());
            assert_eq!(fs::read_to_string(&canary).unwrap(), "PRIVATE");
            assert_eq!(fs::read_to_string(&other).unwrap(), "OTHER");
            assert_eq!(fs::read_to_string(f.work.join("input.txt")).unwrap(), "OK");
        }
    }
    #[test]
    fn typed_node_tests_and_python_os_scope() {
        super::assert_standard_test_host();
        let _serial = TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let f = Fixture::new();
        let test = f.work.join("sample.test.cjs");
        fs::write(&test,"const {test}=require('node:test');const assert=require('node:assert/strict');test('sum',()=>assert.equal(2+3,5));").unwrap();
        let r = run_program(
            &f.stage,
            &f.node,
            &test,
            &[],
            &format!("{}.tests", f.tag),
            1024 * 1024,
            Arc::new(AtomicBool::new(false)),
            || true,
            Program::NodeTest,
        )
        .unwrap();
        println!("node test {r}");
        assert_eq!(r["exitCode"], 0, "{r}");
        assert!(r["stdout"].as_str().unwrap().contains("pass 1"));
        let f = Fixture::new();
        assert!(run_program(
            &f.stage,
            &f.node,
            &test,
            &["--help".into()],
            &format!("{}.reject", f.tag),
            1024 * 1024,
            Arc::new(AtomicBool::new(false)),
            || true,
            Program::NodeTest
        )
        .is_err());
        let long = f.root.join("x".repeat(220));
        let error = run_program(
            &long,
            &f.node,
            &long.join("main.py"),
            &[],
            &format!("{}.long", f.tag),
            1024 * 1024,
            Arc::new(AtomicBool::new(false)),
            || true,
            Program::Python,
        )
        .unwrap_err();
        assert!(error.contains("shorter"), "{error}");
        assert!(!long.exists());
        if programs().contains(&"python") {
            let f = Fixture::new();
            let canary = f.root.join("private.txt");
            fs::write(&canary, "PRIVATE").unwrap();
            fs::write(f.work.join("sample.txt"), "OK").unwrap();
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let program = f.work.join("script.py");
            fs::write(&program,r#"import os,sys,json,socket,subprocess
c={'answer':int(sys.argv[1])**2,'input':open('sample.txt').read(),'privateRead':False,'privateWrite':False,'snapshotWrite':False,'network':False,'child':False}
try: open(sys.argv[2]).read();c['privateRead']=True
except OSError: pass
try: open(sys.argv[2],'w').write('changed');c['privateWrite']=True
except OSError: pass
try: open('sample.txt','w').write('changed');c['snapshotWrite']=True
except OSError: pass
try: s=socket.create_connection(('127.0.0.1',int(sys.argv[3])),timeout=0.5);s.close();c['network']=True
except OSError: pass
try: p=subprocess.run([sys.executable,'-c','print(1)'],capture_output=True,timeout=1);c['child']=p.returncode==0
except (OSError,subprocess.TimeoutExpired): pass
print(json.dumps(c))"#).unwrap();
            let r = run_program(
                &f.stage,
                &f.node,
                &program,
                &[
                    "7".into(),
                    canary.to_string_lossy().into_owned(),
                    listener.local_addr().unwrap().port().to_string(),
                ],
                &format!("{}.python", f.tag),
                1024 * 1024,
                Arc::new(AtomicBool::new(false)),
                || true,
                Program::Python,
            )
            .unwrap();
            println!("python test {r}");
            assert_eq!(r["exitCode"], 0, "{r}");
            let checks: serde_json::Value =
                serde_json::from_str(r["stdout"].as_str().unwrap().trim()).unwrap();
            assert_eq!(
                checks,
                serde_json::json!({"answer":49,"input":"OK","privateRead":false,"privateWrite":false,"snapshotWrite":false,"network":false,"child":false})
            );
            assert!(listener.accept().is_err());
            assert_eq!(fs::read_to_string(canary).unwrap(), "PRIVATE");
        } else {
            println!("Python candidate unavailable; capability omitted");
        }
    }
    #[test]
    fn genuine_windows_limits_and_stop() {
        super::assert_standard_test_host();
        let _serial = TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let f = Fixture::new();
        let c = Arc::new(AtomicBool::new(false));
        let signal = c.clone();
        let ready = Arc::new(AtomicBool::new(false));
        let ready_thread = ready.clone();
        let thread = std::thread::spawn(move || {
            for _ in 0..500 {
                if ready_thread.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            std::thread::sleep(Duration::from_millis(200));
            signal.store(true, Ordering::Release);
        });
        let r = f.run("setInterval(()=>{},1000)", &[], false, c, || true);
        thread.join().unwrap();
        assert_eq!(r["stopReason"], "canceled");
        let f = Fixture::new();
        let r = f.run(
            "console.log('x'.repeat(100000))",
            &[],
            false,
            Arc::new(AtomicBool::new(false)),
            || true,
        );
        assert_eq!(r["stopReason"], "output limit");
        assert!(r["stdout"].as_str().unwrap().len() <= 16384);
        let f = Fixture::new();
        let checks = std::sync::atomic::AtomicUsize::new(0);
        let r = f.run(
            "setInterval(()=>{},1000)",
            &[],
            false,
            Arc::new(AtomicBool::new(false)),
            || checks.fetch_add(1, Ordering::Relaxed) < 3,
        );
        assert_eq!(r["stopReason"], "environment changed");
        let f = Fixture::new();
        let start = std::time::Instant::now();
        let r = f.run(
            "setInterval(()=>{},1000)",
            &[],
            false,
            Arc::new(AtomicBool::new(false)),
            || true,
        );
        assert_eq!(r["stopReason"], "time limit");
        assert!(start.elapsed() < Duration::from_secs(25));
    }
}
