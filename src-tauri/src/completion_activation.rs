//! Per-user desktop toast activation. No notification arguments are executed.
use std::ffi::c_void;
use tauri::Manager;
use windows::{
    core::{implement, Error, IUnknown, Interface, Ref, Result, BOOL, GUID, HRESULT, PCWSTR},
    Win32::{
        System::Com::{
            CoRegisterClassObject, CoRevokeClassObject, IClassFactory, IClassFactory_Impl,
            CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE,
        },
        UI::Notifications::{
            INotificationActivationCallback, INotificationActivationCallback_Impl,
            NOTIFICATION_USER_INPUT_DATA,
        },
    },
};

pub const CLSID: GUID = GUID::from_u128(0x5f28f6f4_ae94_4fd2_a113_ddb670d35cab);
pub const CLSID_TEXT: &str = "{5F28F6F4-AE94-4FD2-A113-DDB670D35CAB}";

#[implement(INotificationActivationCallback)]
struct Activation {
    app: tauri::AppHandle,
}
impl INotificationActivationCallback_Impl for Activation_Impl {
    fn Activate(
        &self,
        app_id: &PCWSTR,
        args: &PCWSTR,
        _data: *const NOTIFICATION_USER_INPUT_DATA,
        _count: u32,
    ) -> Result<()> {
        if app_id.is_null() || unsafe { app_id.to_string()? } != self.app.config().identifier {
            return Err(Error::from_hresult(HRESULT(0x80070005u32 as i32)));
        }
        let target = if args.is_null() {
            String::new()
        } else {
            unsafe { args.to_string()? }
        };
        crate::completion::activate_target(&self.app, &target);
        Ok(())
    }
}

#[implement(IClassFactory)]
struct Factory {
    app: tauri::AppHandle,
}
impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        iid: *const GUID,
        output: *mut *mut c_void,
    ) -> Result<()> {
        if !outer.is_null() {
            return Err(Error::from_hresult(HRESULT(0x80040110u32 as i32)));
        }
        if iid.is_null() || output.is_null() {
            return Err(Error::from_hresult(HRESULT(0x80004003u32 as i32)));
        }
        unsafe {
            *output = std::ptr::null_mut();
            let callback: INotificationActivationCallback = Activation {
                app: self.app.clone(),
            }
            .into();
            callback.query(iid, output).ok()
        }
    }
    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}

pub struct Registration(u32);
impl Drop for Registration {
    fn drop(&mut self) {
        unsafe {
            let _ = CoRevokeClassObject(self.0);
        }
    }
}

pub fn register(app: &tauri::AppHandle) -> std::result::Result<(), String> {
    if app.try_state::<Registration>().is_some() {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let (server, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .create_subkey(format!(
            "Software\\Classes\\CLSID\\{CLSID_TEXT}\\LocalServer32"
        ))
        .map_err(|e| e.to_string())?;
    server
        .set_value(
            "",
            &format!("\"{}\" --cosmocode-notification-activated", exe.display()),
        )
        .map_err(|e| e.to_string())?;
    let factory: IClassFactory = Factory { app: app.clone() }.into();
    let cookie =
        unsafe { CoRegisterClassObject(&CLSID, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE) }
            .map_err(|e| e.to_string())?;
    app.manage(Registration(cookie));
    Ok(())
}
