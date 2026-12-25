// SPDX-License-Identifier: GPL-3.0-only
// Adapted from xiaotian2333/EchoMusic b46a10d4, native/echo-xiaomi-cast (2026-12-25).
#![deny(unsafe_code)]
mod arp;
mod auth;
mod catalog;
mod control;
mod lan;
mod mina;
mod poll;
mod qr;
mod types;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use tokio::sync::Mutex as AsyncMutex;

use crate::types::XiaomiCredentials;
mod driver;
fn main() {
    driver::run();
}

pub(crate) struct AppState {
    pub http: reqwest::Client,
    /// 会话凭据与版本号必须始终在同一把 `session` 锁内读写，
    /// 禁止直接访问这两个字段，统一走下方 `impl AppState` 中的会话 helper。
    pub session: Mutex<Option<XiaomiCredentials>>,
    pub credentials_version: AtomicU64,
    /// 自动续期 single-flight 互斥锁：同一时刻只允许一个请求执行 passToken 换票。
    pub refresh_lock: AsyncMutex<()>,
    /// 登录失败时间戳（ms），用于 5 次/5 分钟限速窗口，防小米风控。
    pub login_guard: Mutex<Vec<f64>>,
    pub qr_sessions: AsyncMutex<HashMap<String, qr::QrSession>>,
    pub music_api_failed: AsyncMutex<HashSet<String>>,
    pub ubus_locks: Mutex<HashMap<String, std::sync::Arc<AsyncMutex<()>>>>,
}

impl AppState {
    fn new() -> Result<Self, String> {
        Ok(Self {
            http: auth::build_http_client()?,
            session: Mutex::new(None),
            credentials_version: AtomicU64::new(0),
            refresh_lock: AsyncMutex::new(()),
            login_guard: Mutex::new(Vec::new()),
            qr_sessions: AsyncMutex::new(HashMap::new()),
            music_api_failed: AsyncMutex::new(HashSet::new()),
            ubus_locks: Mutex::new(HashMap::new()),
        })
    }

    /// 在同一把 `session` 锁内读取当前凭据与版本号，用于续期前判定等只读场景。
    pub(crate) fn with_session<R>(
        &self,
        f: impl FnOnce(Option<&XiaomiCredentials>, u64) -> R,
    ) -> std::result::Result<R, String> {
        let slot = self
            .session
            .lock()
            .map_err(|_| "会话锁已损坏".to_string())?;
        let version = self.credentials_version.load(Ordering::SeqCst);
        Ok(f(slot.as_ref(), version))
    }

    /// 在同一把 `session` 锁内执行「复核 + 写回」；闭包返回 `true` 表示写回了新凭据，
    /// 此时在同一临界区内递增版本号，保证凭据变更与版本推进不可分割。
    pub(crate) fn update_session<R>(
        &self,
        f: impl FnOnce(&mut Option<XiaomiCredentials>, u64) -> (R, bool),
    ) -> std::result::Result<R, String> {
        let mut slot = self
            .session
            .lock()
            .map_err(|_| "会话锁已损坏".to_string())?;
        let version = self.credentials_version.load(Ordering::SeqCst);
        let (result, bumped) = f(&mut slot, version);
        if bumped {
            self.credentials_version.fetch_add(1, Ordering::SeqCst);
        }
        Ok(result)
    }

    /// 在同一把锁内同时获取凭据快照与对应版本号，用于请求发起与续期决策。
    pub(crate) fn session_snapshot(
        &self,
    ) -> std::result::Result<(Option<XiaomiCredentials>, u64), String> {
        self.with_session(|slot, version| (slot.cloned(), version))
    }

    /// 仅读取当前凭据快照（导出、存在性检查等只读场景）。
    #[cfg(test)]
    pub(crate) fn session_credentials(
        &self,
    ) -> std::result::Result<Option<XiaomiCredentials>, String> {
        self.with_session(|slot, _| slot.cloned())
    }

    /// 读取当前凭据版本号（与凭据写入同锁，保证版本号对应已提交的凭据状态）。
    #[cfg(test)]
    pub(crate) fn session_version(&self) -> std::result::Result<u64, String> {
        self.with_session(|_, version| version)
    }

    /// 写入/替换会话凭据并在同一把锁内递增版本号。
    pub(crate) fn set_session(
        &self,
        credentials: XiaomiCredentials,
    ) -> std::result::Result<(), String> {
        self.update_session(move |slot, _| {
            *slot = Some(credentials);
            ((), true)
        })
    }

    /// 清空会话并在同一把锁内递增版本号。
    #[cfg(test)]
    pub(crate) fn clear_session(&self) -> std::result::Result<(), String> {
        self.update_session(|slot, _| {
            *slot = None;
            ((), true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_credentials(user_id: &str, service_token: &str) -> XiaomiCredentials {
        XiaomiCredentials {
            user_id: user_id.to_string(),
            service_token: service_token.to_string(),
            ssecurity: String::new(),
            pass_token: "PASS_TOKEN".to_string(),
            c_user_id: String::new(),
            device_id: "device".to_string(),
            obtained_at_ms: 0.0,
        }
    }

    #[test]
    fn session_snapshot_reads_credentials_and_version_atomically() {
        let app = AppState::new().unwrap();
        let (credentials, version) = app.session_snapshot().unwrap();
        assert!(credentials.is_none());
        assert_eq!(version, 0);

        // 写入凭据必须同步推进版本号，快照中的二者严格对应。
        app.set_session(test_credentials("u1", "tok-1")).unwrap();
        let (credentials, version) = app.session_snapshot().unwrap();
        assert_eq!(version, 1);
        let credentials = credentials.expect("凭据应已写入");
        assert_eq!(credentials.user_id, "u1");
        assert_eq!(credentials.service_token, "tok-1");
        assert_eq!(app.session_version().unwrap(), 1);
        assert_eq!(
            app.session_credentials().unwrap().unwrap().service_token,
            "tok-1"
        );

        // 换号覆盖会话同样在同一把锁内推进版本号。
        app.set_session(test_credentials("u2", "tok-2")).unwrap();
        let (credentials, version) = app.session_snapshot().unwrap();
        assert_eq!(version, 2);
        assert_eq!(credentials.unwrap().user_id, "u2");

        // 清空会话同样在同一把锁内推进版本号。
        app.clear_session().unwrap();
        let (credentials, version) = app.session_snapshot().unwrap();
        assert!(credentials.is_none());
        assert_eq!(version, 3);
        assert_eq!(app.session_version().unwrap(), 3);
    }

    #[test]
    fn update_session_only_bumps_version_when_closure_reports_write() {
        let app = AppState::new().unwrap();
        app.set_session(test_credentials("u1", "tok-1")).unwrap();
        let before = app.session_version().unwrap();

        // 闭包未写回时版本号不得变化（如续期复核后决定复用当前凭据）。
        let seen = app
            .update_session(|slot, version| {
                assert_eq!(version, before);
                (slot.as_ref().map(|c| c.user_id.clone()), false)
            })
            .unwrap();
        assert_eq!(seen.as_deref(), Some("u1"));
        assert_eq!(app.session_version().unwrap(), before);

        // 闭包写回时版本号在同一临界区内递增。
        app.update_session(|slot, _| {
            *slot = Some(test_credentials("u1", "tok-2"));
            ((), true)
        })
        .unwrap();
        let (credentials, version) = app.session_snapshot().unwrap();
        assert_eq!(version, before + 1);
        assert_eq!(credentials.unwrap().service_token, "tok-2");
    }
}
