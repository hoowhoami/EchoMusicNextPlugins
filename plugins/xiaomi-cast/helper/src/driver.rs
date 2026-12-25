// SPDX-License-Identifier: GPL-3.0-only
//! The parent owns the queue. This process owns only a Xiaomi login and the
//! selected speaker. Only the private saveSession message carries credentials.
use crate::{
    auth, control, lan, mina,
    poll::{Poll, Sample},
    qr,
    types::{XiaomiCredentials, XiaomiDeviceInfo, XiaomiPlayOptions, XiaomiPlayStatus},
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    time::{Duration, Instant},
};
use tokio::time::timeout;

fn emit(value: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}
fn field<'a>(v: &'a Value, name: &str) -> &'a str {
    v[name].as_str().unwrap_or_default()
}
async fn login(app: &AppState) -> Result<(), ()> {
    let qr = qr::start_qr_login(app).await.map_err(|_| ())?;
    let image = if !qr.login_url.is_empty() {
        let code = qrcode::QrCode::new(qr.login_url.as_bytes()).map_err(|_| ())?;
        let svg = code
            .render::<qrcode::render::svg::Color>()
            .min_dimensions(320, 320)
            .build();
        format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg))
    } else {
        let url = url::Url::parse(&qr.qr_image_url).map_err(|_| ())?;
        if !qr::is_xiaomi_host(&url) {
            return Err(());
        }
        let mut response = app
            .http
            .get(url)
            .send()
            .await
            .map_err(|_| ())?
            .error_for_status()
            .map_err(|_| ())?;
        let mut bytes = Vec::new();
        while let Some(block) = response.chunk().await.map_err(|_| ())? {
            if bytes.len() + block.len() > 120000 {
                return Err(());
            }
            bytes.extend_from_slice(&block);
        }
        let kind = if bytes.starts_with(b"\x89PNG") {
            "png"
        } else if bytes.starts_with(&[255, 216]) {
            "jpeg"
        } else {
            return Err(());
        };
        format!("data:image/{kind};base64,{}", STANDARD.encode(bytes))
    };
    emit(json!({"type":"qr","image":image}));
    loop {
        let result = qr::poll_qr_login(app, &qr.session_id).await;
        match result.state.as_str() {
            "waiting" => {
                if result.message.starts_with("已扫码") {
                    emit(json!({"type":"scanned"}));
                }
                tokio::time::sleep(Duration::from_millis(500)).await
            }
            "confirmed" if result.credentials.is_some() => return Ok(()),
            _ => return Err(()),
        }
    }
}

// Compare consecutive device positions, never the host's projected ticks.
// This can expose slow progress, but cannot establish an audible dropout.
#[derive(Default)]
struct ProgressMonitor {
    previous: Option<(Instant, i64)>,
    slow_samples: u8,
}

impl ProgressMonitor {
    fn observe(&mut self, now: Instant, position: i64) -> Option<(bool, u64, i64)> {
        let (last, at) = self.previous.replace((now, position))?;
        let elapsed = now.duration_since(last).as_millis() as u64;
        let advanced = position - at;
        let was_slow = self.slow_samples >= 2;
        if advanced < 0 || elapsed > 10000 {
            self.slow_samples = 0;
            return None;
        }
        if elapsed >= 1500 && advanced < (elapsed / 2) as i64 {
            self.slow_samples = self.slow_samples.saturating_add(1);
        } else {
            self.slow_samples = 0;
        }
        let slow = self.slow_samples >= 2;
        (was_slow != slow).then_some((slow, elapsed, advanced))
    }
}

#[derive(Default)]
struct Driver {
    devices: Vec<XiaomiDeviceInfo>,
    device: String,
    session: String,
    generation: String,
    url: String,
    duration: i64,
    offset: i64,
    position: i64,
    playing: bool,
    started: bool,
    stamp: Option<Instant>,
    poll: Poll,
    progress: ProgressMonitor,
    saved_version: u64,
    last_volume: Option<Instant>,
}
fn decode_session(text: &str) -> Result<XiaomiCredentials, ()> {
    let c: XiaomiCredentials = serde_json::from_str(text).map_err(|_| ())?;
    if c.user_id.is_empty() || c.service_token.is_empty() {
        return Err(());
    }
    for value in [
        &c.user_id,
        &c.service_token,
        &c.pass_token,
        &c.device_id,
        &c.c_user_id,
    ] {
        auth::validate_cookie_field("credential", value).map_err(|_| ())?;
    }
    Ok(c)
}

impl Driver {
    // QR login and automatic token refresh both update the same versioned slot.
    fn save_if_changed(&mut self, app: &AppState) {
        let _ = app.with_session(|slot, version| {
            if self.saved_version != version {
                if let Some(c) = slot {
                    emit(json!({"type":"saveSession","text":serde_json::to_string(c).unwrap_or_default()}));
                }
                self.saved_version = version;
            }
        });
    }

    fn event(&self, name: &str, mut data: Value) {
        data["type"] = json!("output");
        data["event"] = json!(name);
        data["session"] = json!(self.session);
        data["generation"] = json!(self.generation);
        emit(data)
    }
    fn position_now(&self) -> i64 {
        let elapsed = if self.playing {
            self.stamp
                .map(|s| s.elapsed().as_millis() as i64)
                .unwrap_or_default()
        } else {
            0
        };
        let p = self.position.saturating_add(elapsed);
        if self.duration > 0 {
            p.min(self.duration)
        } else {
            p
        }
    }
    fn state(&self) {
        self.event(
            "state",
            json!({"playing":self.playing,"positionMs":self.position_now()}),
        )
    }
    async fn refresh(&mut self, app: &AppState) -> Result<(), String> {
        let devices = mina::list_devices(app).await?;
        let neighbors =
            lan::discover(devices.iter().take(32).filter_map(|d| d.mac.as_deref())).await;
        let mut rows = Vec::new();
        for d in devices.iter().take(32) {
            let ip = neighbors.address(d.mac.as_deref().unwrap_or_default());
            rows.push(json!({"id":d.device_id,"title":d.name,"model":d.hardware,"address":ip}));
        }
        self.devices = devices;
        emit(json!({"type":"devices","rows":rows}));
        Ok(())
    }
    async fn stop(&mut self, app: &AppState) {
        if self.started {
            control::stop_fast(app, &self.device).await;
        }
        self.playing = false;
        self.started = false;
        self.url.clear();
        self.progress = ProgressMonitor::default();
    }
    async fn command(&mut self, app: &AppState, v: Value) -> Result<(), ()> {
        let action = field(&v, "action");
        if action == "restore" {
            let Ok(credentials) = decode_session(field(&v, "text")) else {
                emit(json!({"type":"invalidSession"}));
                return Ok(());
            };
            app.set_session(credentials).map_err(|_| ())?;
            self.saved_version = app.with_session(|_, version| version).map_err(|_| ())?;
        }
        if action == "login" {
            if login(app).await.is_err() {
                emit(json!({"type":"loginFailed"}));
                return Ok(());
            }
            self.save_if_changed(app);
            emit(json!({"type":"signedIn"}));
        }
        if matches!(action, "login" | "restore" | "refresh") {
            match timeout(Duration::from_secs(10), self.refresh(app)).await {
                Ok(Ok(())) => (),
                Ok(Err(e)) if e.starts_with("AUTH_EXPIRED:") => emit(json!({"type":"authFailed"})),
                _ => emit(json!({"type":"listFailed"})),
            }
            return Ok(());
        }
        if action == "connect" {
            self.stop(app).await;
            self.session = field(&v, "session").into();
            self.generation = field(&v, "generation").into();
            self.device = field(&v, "device").into();
            self.poll = Poll::default();
            self.last_volume = None;
            if !self.devices.iter().any(|d| d.device_id == self.device) {
                return Err(());
            }
            let st = mina::get_play_status(app, &self.device)
                .await
                .map_err(|_| ())?;
            self.event(
                "connected",
                json!({"volume":st.volume.unwrap_or(-1.).round() as i32}),
            );
            return Ok(());
        }
        if self.session.is_empty() || field(&v, "session") != self.session {
            return Ok(());
        }
        self.generation = field(&v, "generation").into();
        match action {
            "load" | "seek" => {
                self.stop(app).await;
                self.url = field(&v, "url").to_owned();
                self.offset = v["positionMs"].as_i64().unwrap_or(0);
                self.duration = v["durationMs"].as_i64().unwrap_or(0);
                self.position = self.offset;
                self.stamp = None;
                self.poll = Poll::default();
                self.event(
                    if action == "load" { "ready" } else { "seeked" },
                    json!({"positionMs":self.offset}),
                )
            }
            "play" => {
                if self.url.is_empty() {
                    return Err(());
                }
                if !self.started {
                    let options = XiaomiPlayOptions {
                        hardware: self
                            .devices
                            .iter()
                            .find(|d| d.device_id == self.device)
                            .map(|d| d.hardware.clone()),
                        ..Default::default()
                    };
                    // EOF can interrupt the request while the speaker is already starting.
                    self.started = true;
                    let result = control::play_url(app, &self.device, &self.url, &options).await;
                    if !result {
                        return Err(());
                    }
                } else if !self.playing {
                    control::resume(app, &self.device).await.map_err(|_| ())?
                }
                self.playing = true;
                self.progress = ProgressMonitor::default();
                self.stamp = Some(Instant::now());
                self.poll = Poll::default();
                self.state();
            }
            "pause" => {
                if self.started && self.playing {
                    let position = self.position_now();
                    let result = control::pause(app, &self.device).await.map_err(|_| ())?;
                    self.started = result.outcome != "stopped";
                    self.position = if result.position_sec > 0. {
                        self.offset + (result.position_sec * 1000.) as i64
                    } else {
                        position
                    };
                }
                self.playing = false;
                self.poll = Poll::default();
                self.state();
                if !self.started && self.position > self.offset {
                    self.event("stopped", json!({"positionMs":self.position}));
                }
            }
            "volume" => {
                let n = v["volume"].as_u64().ok_or(())?.min(100);
                control::set_volume(app, &self.device, n as u32)
                    .await
                    .map_err(|_| ())?;
                self.last_volume = Some(Instant::now());
                self.event("volume", json!({"volume":n}));
            }
            "stop" | "disconnect" => {
                self.stop(app).await;
                if action == "disconnect" {
                    self.session.clear();
                }
            }
            _ => return Err(()),
        }
        Ok(())
    }
    async fn next_sample(&self, app: &AppState) -> Option<Sample> {
        if !self.started {
            tokio::time::sleep(Duration::from_secs(2)).await;
            return None;
        }
        Some(
            self.poll
                .read(mina::get_play_status(app, &self.device))
                .await,
        )
    }
    async fn apply_sample(&mut self, app: &AppState, result: Option<Sample>) {
        let Some(result) = result else {
            self.state();
            return;
        };
        let expired = self.poll.record(&result, |kind, failures, elapsed| {
            emit(json!({"type":"poll","kind":kind,"failures":failures,"elapsedMs":elapsed}));
        });
        let st = match result {
            Ok(st) => st,
            Err(_) => {
                if expired {
                    let message = if self.poll.auth_failed() {
                        "小米账号验证失败，请在插件设置中重新登录"
                    } else {
                        "长时间未获取到音箱播放状态，已切回本机"
                    };
                    self.event("disconnected", json!({"message":message}));
                    self.stop(app).await;
                }
                return;
            }
        };
        if self.last_volume.is_none_or(|t| t.elapsed().as_secs() >= 4) {
            if let Some(vol) = st.volume {
                self.event("volume", json!({"volume":vol.round() as i32}));
            }
        }
        let p = self.position_now();
        if self.duration <= 0 && st.duration_sec > 0. {
            self.duration = (1000. * st.duration_sec) as i64 + self.offset;
        }
        // A playing-to-playing rewind requires a real, recent device anchor.
        // A clock estimate followed by another zero is not evidence of EOF.
        let previous = self
            .progress
            .previous
            .filter(|(at, _)| at.elapsed() <= Duration::from_secs(10))
            .map(|(_, ms)| ms);
        if self.playing && at_end(p, self.duration, self.offset, previous, &st) {
            self.event("ended", json!({}));
            // Some firmware immediately replays the same URL after reaching EOF.
            if st.status == 1 {
                self.stop(app).await;
            }
            self.started = false;
            self.playing = false;
            self.url.clear();
            return;
        }
        if st.status == 0 && self.playing && p < self.offset + 12000 {
            self.event(
                "error",
                json!({"message":"音箱未能拉取音频，请检查同网地址和音质"}),
            );
            self.started = false;
            self.url.clear();
            return;
        }
        let now = Instant::now();
        let reported = (st.position_sec * 1000.) as i64;
        // Some firmware always sends a zero position while streaming. It is
        // not a seek back to the start. EOF rewind detection already ran above.
        let has_position = st.position_reported && (st.status != 1 || reported > 0);
        if self.playing && st.status == 1 && has_position {
            if let Some((slow, elapsed, advanced)) = self.progress.observe(now, reported) {
                emit(
                    json!({"type":"progress","slow":slow,"elapsedMs":elapsed,"advancedMs":advanced}),
                );
            }
        } else {
            self.progress = ProgressMonitor::default();
        }
        self.position = if has_position {
            self.offset.saturating_add(reported)
        } else {
            p
        };
        self.stamp = Some(now);
        if st.status >= 0 {
            self.playing = st.status == 1;
        }
        if st.status == 0 {
            self.started = false;
        }
        self.state();
    }
}
fn at_end(
    p: i64,
    duration: i64,
    offset: i64,
    previous: Option<i64>,
    st: &XiaomiPlayStatus,
) -> bool {
    duration > 0
        && ((st.status == 0 && p >= duration - 3000)
            || (st.status == 1
                && st.position_reported
                && p >= duration - 5000
                && st.position_sec < 5.
                && previous.is_some_and(|ms| {
                    offset.saturating_add(ms) >= duration - 10000
                        && ms >= (st.position_sec * 1000.) as i64 + 10000
                })))
}

enum Work {
    Command(Value),
    Status(Option<Sample>),
}

// A command cancels only a read, releasing its device lock. Never interrupt
// a control write or apply a sample from the old track.
async fn next_work(
    driver: &Driver,
    app: &AppState,
    rx: &mut tokio::sync::mpsc::Receiver<Value>,
    closed: &mut tokio::sync::oneshot::Receiver<()>,
) -> Option<Work> {
    tokio::select! {
        biased;
        _ = closed => None,
        item = rx.recv() => item.map(Work::Command),
        result = driver.next_sample(app), if !driver.url.is_empty() => Some(Work::Status(result)),
    }
}

pub fn run() {
    let Ok(app) = AppState::new() else { return };
    let (tx, mut rx) = tokio::sync::mpsc::channel(32);
    let (done, mut closed) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if line.len() > 262144 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                break;
            };
            if tx.try_send(v).is_err() {
                break;
            }
        }
        let _ = done.send(());
    });
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let mut driver = Driver::default();
        loop {
            let Some(next) = next_work(&driver, &app, &mut rx, &mut closed).await else {
                break;
            };
            let work = async {
                match next {
                    Work::Command(v) => {
                        let login = field(&v, "action") == "login";
                        let seconds = if login { 300 } else { 16 };
                        if timeout(Duration::from_secs(seconds), driver.command(&app, v))
                            .await
                            .ok()
                            != Some(Ok(()))
                        {
                            if login {
                                emit(json!({"type":"loginFailed"}));
                            } else {
                                driver.event(
                                    "error",
                                    json!({"message":"小爱音箱操作失败，请检查设备或重新登录"}),
                                );
                            }
                        }
                    }
                    Work::Status(result) => driver.apply_sample(&app, result).await,
                }
                driver.save_if_changed(&app);
            };
            tokio::select! { _ = &mut closed => break, _ = work => {} }
        }
        let _ = timeout(Duration::from_millis(1450), driver.stop(&app)).await;
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restore_requires_a_valid_session_and_rejects_cookie_injection() {
        let mut data = json!({"userId":"123","serviceToken":"token","passToken":"refresh","ssecurity":"","deviceId":"id","cUserId":"","obtainedAtMs":1.});
        assert!(decode_session(&data.to_string()).is_ok());
        data["serviceToken"] = json!("bad; cookie=1");
        assert!(decode_session(&data.to_string()).is_err());
        data["serviceToken"] = json!("");
        assert!(decode_session(&data.to_string()).is_err());
        assert!(decode_session("{}").is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn changing_tracks_and_seeking_reset_the_read_deadline() {
        let app = AppState::new().unwrap();
        let mut driver = Driver {
            session: "test".into(),
            ..Default::default()
        };
        for action in ["load", "seek", "pause"] {
            tokio::time::advance(Duration::from_secs(27)).await;
            driver
                .command(
                    &app,
                    json!({"action": action, "session":"test","url":"test"}),
                )
                .await
                .unwrap();
            let result = driver.poll.read(async { Err("error".into()) }).await;
            assert!(matches!(result, Err("request")));
            assert!(!driver.poll.record(&result, |_, n, _| assert_eq!(n, 1)));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn next_track_preempts_a_blocked_status_read() {
        let app = AppState::new().unwrap();
        let driver = Driver {
            url: "test".into(),
            started: true,
            device: "speaker".into(),
            ..Default::default()
        };
        let _blocked = mina::acquire_device_lock(&app, &driver.device).await;
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let (_done, mut closed) = tokio::sync::oneshot::channel();
        let start = tokio::time::Instant::now();
        let command = json!({"action":"load","generation":"2"});
        let (_, work) = tokio::join!(
            async {
                tokio::time::sleep(Duration::from_secs(3)).await;
                tx.send(command.clone()).await.unwrap();
            },
            next_work(&driver, &app, &mut rx, &mut closed)
        );
        assert!(matches!(work, Some(Work::Command(v)) if v==command));
        assert_eq!(start.elapsed(), Duration::from_secs(3));
    }

    #[test]
    fn slow_progress_requires_two_reports_and_logs_only_transitions() {
        let mut monitor = ProgressMonitor::default();
        let start = Instant::now();
        let mut sample = |i, p| monitor.observe(start + Duration::from_secs(i), p);
        assert_eq!(sample(0, 5000), None);
        assert_eq!(sample(2, 7000), None);
        assert_eq!(sample(4, 7200), None);
        assert_eq!(sample(6, 7200), Some((true, 2000, 0)));
        assert_eq!(sample(8, 7300), None);
        assert_eq!(sample(10, 9350), Some((false, 2000, 2050)));
        assert_eq!(sample(12, 500), None);
    }
    #[tokio::test]
    async fn zero_while_playing_does_not_rewind_the_track() {
        let app = AppState::new().unwrap();
        let mut driver = Driver {
            position: 9000,
            started: true,
            playing: true,
            duration: 120000,
            ..Default::default()
        };
        let sample = XiaomiPlayStatus {
            status: 1,
            position_reported: true,
            position_sec: 0.,
            volume: None,
            duration_sec: 120.,
        };
        driver.apply_sample(&app, Some(Ok(sample))).await;
        assert_eq!(driver.position, 9000);
    }
    #[test]
    fn eof_requires_tail() {
        let mut s = XiaomiPlayStatus {
            status: 0,
            position_reported: true,
            position_sec: 0.,
            volume: None,
            duration_sec: 120.,
        };
        assert!(!at_end(25000, 120000, 0, Some(117000), &s));
        assert!(at_end(119500, 120000, 0, Some(117000), &s));
        s.status = 2;
        assert!(!at_end(120000, 120000, 0, Some(117000), &s));
        s.status = 1;
        assert!(!at_end(119500, 120000, 0, None, &s));
        assert!(!at_end(119500, 120000, 0, Some(95000), &s));
        assert!(at_end(119500, 120000, 0, Some(117000), &s));
        assert!(!at_end(119500, 120000, 115000, Some(4000), &s));
    }
}
