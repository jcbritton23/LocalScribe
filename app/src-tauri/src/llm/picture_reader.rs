//! Optional picture reading. A second, short-lived llama-server is started only when the clinician
//! asks to read a picture, and is closed as soon as the text comes back. The drafting server, its
//! launch settings and its memory use are not touched. The picture and its text stay in memory only.

use serde_json::json;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use super::runner::{find_available_port, hide_spawned_process_window, prepend_windows_path};

/// Exact sizes of the two files this was tested with. Anything else is refused, not guessed at.
const DRAFTING_MODEL_BYTES: u64 = 1_984_990_240;
const PICTURE_ADDON_BYTES: u64 = 672_423_616;
const LOAD_TIMEOUT: Duration = Duration::from_secs(180);
/// A full page took about three minutes on a base M1; computers without a usable GPU need far longer.
const READ_TIMEOUT: Duration = Duration::from_secs(1800);
/// Room for one large picture plus a full page of text.
const CONTEXT_TOKENS: &str = "12288";
const MAX_OUTPUT_TOKENS: u32 = 3000;
/// The same line this many times over, after the first, means the model is stuck.
const MAX_SAME_LINES: usize = 11;
const FAILED: &str = "The picture could not be read. Try again, or type the text in with Edit.";
const TOO_UNCLEAR: &str = "This picture is too unclear to read. Try a sharper, straighter, better-lit photo or scan.";
const MISALIGNED: &str = "The rows and columns in this picture did not line up, so this reading was not kept. Try a straighter, sharper photo or scan.";
const TOO_LONG: &str = "There was too much text in this picture to read in one go. Crop it into smaller pictures and try again.";
const CANCELLED: &str = "Picture reading was cancelled.";
const BUSY: &str = "Another picture is being read. Wait for it to finish.";

const INSTRUCTION: &str = "Copy all of the text in this picture exactly as written, from top to bottom. \
Put each table row on its own line with | between columns, and keep every number in its own row. \
Do not explain, summarize, correct or add anything. \
If something cannot be read, write [unclear] in its place. Do not guess.";

static READER: Mutex<Option<Child>> = Mutex::new(None);
/// Changes whenever a read starts or is cancelled, so a cancelled read can never start or return late.
static READ_ID: AtomicU64 = AtomicU64::new(0);
static BUSY_FLAG: Mutex<()> = Mutex::new(());

fn check_file(path: &str, expected: u64, missing: &str) -> Result<(), String> {
    match std::fs::metadata(Path::new(path)) {
        Ok(meta) if meta.is_file() && meta.len() == expected => Ok(()),
        _ => Err(missing.to_string()),
    }
}

/// Only PNG and JPEG are sent on; the type comes from the bytes, not from the caller.
fn picture_mime(image_base64: &str) -> Result<&'static str, String> {
    if image_base64.starts_with("iVBORw0KGgo") {
        Ok("image/png")
    } else if image_base64.starts_with("/9j/") {
        Ok("image/jpeg")
    } else {
        Err("This picture could not be opened for reading.".to_string())
    }
}

/// Collects the reply as it arrives. A reply that repeats itself or is cut off is refused: a missing
/// or invented row must never look complete.
#[derive(Default)]
struct Reply {
    text: String,
    finished: bool,
}

impl Reply {
    fn add(&mut self, event: &serde_json::Value) -> Result<(), String> {
        let choice = &event["choices"][0];
        if let Some(piece) = choice["delta"]["content"].as_str() {
            self.text.push_str(piece);
            if piece.contains('\n') {
                if self.repeats() {
                    return Err(TOO_UNCLEAR.to_string());
                }
                self.check_columns(false)?;
            }
        }
        match choice["finish_reason"].as_str() {
            Some("stop") => self.finished = true,
            Some(_) => return Err(TOO_LONG.to_string()),
            None => {}
        }
        Ok(())
    }

    /// Every row of a table must have as many cells as the row above it: when the model loses its place
    /// it drops cells and slides numbers into the wrong rows. One-cell rows are ordinary text.
    fn check_columns(&self, complete: bool) -> Result<(), String> {
        let lines: Vec<&str> = self.text.split('\n').map(str::trim).collect();
        let whole = if complete { &lines[..] } else { &lines[..lines.len() - 1] };
        let mut columns = 0;
        for line in whole {
            let Some(row) = line.strip_prefix('|') else {
                columns = 0;
                continue;
            };
            let cells = row.strip_suffix('|').unwrap_or(row).split('|').count();
            if cells > 1 && columns > 1 && cells != columns {
                return Err(MISALIGNED.to_string());
            }
            columns = cells.max(columns);
        }
        Ok(())
    }

    /// Unreadable pictures can send the model round in circles for many minutes.
    fn repeats(&self) -> bool {
        let mut lines = self.text.trim_end().lines().rev().map(str::trim).filter(|l| !l.is_empty());
        let Some(last) = lines.next() else { return false };
        lines.take(MAX_SAME_LINES).filter(|line| *line == last).count() == MAX_SAME_LINES
    }

    fn finish(self) -> Result<String, String> {
        self.check_columns(true)?;
        let text = self.text.trim();
        if !self.finished {
            return Err(FAILED.to_string());
        }
        if text.is_empty() {
            return Err("No text was found in this picture.".to_string());
        }
        if !text.replace("[unclear]", "").chars().any(char::is_alphanumeric) {
            return Err(TOO_UNCLEAR.to_string());
        }
        Ok(text.to_string())
    }
}

/// An earlier crash in this file must not leave the process running or block later reads.
fn reader() -> MutexGuard<'static, Option<Child>> {
    READER.lock().unwrap_or_else(PoisonError::into_inner)
}

fn stop_reader() {
    if let Some(mut child) = reader().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Stops the reader however a read ends, including a panic.
struct StopWhenDone;

impl Drop for StopWhenDone {
    fn drop(&mut self) {
        stop_reader();
    }
}

/// Also called when the app shuts down, so the reader never outlives LocalScribe.
pub fn cancel_reader() {
    READ_ID.fetch_add(1, Ordering::SeqCst);
    stop_reader();
}

#[tauri::command]
pub fn cancel_picture_reading() {
    cancel_reader();
}

#[tauri::command]
pub async fn read_picture_with_model(
    app: tauri::AppHandle,
    model_path: String,
    addon_path: String,
    image_base64: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        let exe = super::runner::find_windows_llama_server_exe_pub(&app)?;
        #[cfg(target_os = "macos")]
        let exe = super::runner::find_macos_llama_server_exe_pub(&app)?;
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let exe: Option<std::path::PathBuf> = {
            let _ = &app;
            None
        };
        let exe = exe.ok_or_else(|| "The part of LocalScribe that runs models could not be found.".to_string())?;
        read_picture(&exe, &model_path, &addon_path, &image_base64)
    })
    .await
    .map_err(|_| "Picture reading stopped unexpectedly.".to_string())?
}

fn read_picture(exe: &Path, model_path: &str, addon_path: &str, image_base64: &str) -> Result<String, String> {
    let _only_one = match BUSY_FLAG.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(broken)) => broken.into_inner(),
        Err(TryLockError::WouldBlock) => return Err(BUSY.to_string()),
    };
    let read_id = READ_ID.fetch_add(1, Ordering::SeqCst) + 1;
    let cancelled = || READ_ID.load(Ordering::SeqCst) != read_id;

    check_file(model_path, DRAFTING_MODEL_BYTES, "Picture reading needs the recommended drafting model. Download it in Settings > Models.")?;
    check_file(addon_path, PICTURE_ADDON_BYTES, "The picture reading download is missing or damaged. Remove it in Settings > Models and download it again.")?;
    let mime = picture_mime(image_base64)?;

    let port = find_available_port()?;
    let cwd = exe.parent().ok_or_else(|| "The part of LocalScribe that runs models could not be found.".to_string())?;
    let mut cmd = Command::new(exe);
    hide_spawned_process_window(&mut cmd);
    prepend_windows_path(&mut cmd, cwd);
    cmd.current_dir(cwd)
        .arg("--model").arg(model_path)
        .arg("--mmproj").arg(addon_path)
        .arg("--host").arg("127.0.0.1")
        .arg("--port").arg(port.to_string())
        .arg("--ctx-size").arg(CONTEXT_TOKENS)
        .arg("--parallel").arg("1")
        .arg("--no-direct-io")
        .arg("--mmap")
        // Nothing is logged: the output could describe a client's document.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // Only this read's own process can be there: BUSY_FLAG is held until after this is dropped.
    let _stop = StopWhenDone;
    {
        let mut guard = reader();
        if cancelled() {
            return Err(CANCELLED.to_string());
        }
        *guard = Some(cmd.spawn().map_err(|_| "Picture reading could not start.".to_string())?);
    }
    let result = ask_reader(port, mime, image_base64, &cancelled);
    if cancelled() {
        return Err(CANCELLED.to_string());
    }
    result
}

fn ask_reader(port: u16, mime: &str, image_base64: &str, cancelled: &dyn Fn() -> bool) -> Result<String, String> {
    let could_not_start = "Picture reading could not start. There may not be enough free memory. Close other apps and try again.";
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(READ_TIMEOUT)
        .build()
        .map_err(|_| could_not_start.to_string())?;

    let health = format!("http://127.0.0.1:{}/health", port);
    let started = Instant::now();
    loop {
        if cancelled() {
            return Err(CANCELLED.to_string());
        }
        let exited = reader().as_mut().map_or(true, |child| !matches!(child.try_wait(), Ok(None)));
        if exited || started.elapsed() > LOAD_TIMEOUT {
            return Err(could_not_start.to_string());
        }
        let ready = client.get(&health).timeout(Duration::from_secs(2)).send();
        if ready.map(|r| r.status().is_success()).unwrap_or(false) {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    let body = json!({
        "messages": [{ "role": "user", "content": [
            { "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", mime, image_base64) } },
            { "type": "text", "text": INSTRUCTION }
        ]}],
        "temperature": 0,
        "max_tokens": MAX_OUTPUT_TOKENS,
        "stream": true,
        "chat_template_kwargs": { "enable_thinking": false }
    });
    let response = client
        .post(format!("http://127.0.0.1:{}/v1/chat/completions", port))
        .json(&body)
        .send()
        .map_err(|_| FAILED.to_string())?;
    if !response.status().is_success() {
        return Err(FAILED.to_string());
    }
    let mut reply = Reply::default();
    for line in BufReader::new(response).lines() {
        let line = line.map_err(|_| FAILED.to_string())?;
        if let Some(event) = line.strip_prefix("data: ").and_then(|data| serde_json::from_str(data).ok()) {
            reply.add(&event)?;
        }
    }
    reply.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_all(pieces: &[&str], reason: Option<&str>) -> Result<String, String> {
        let mut reply = Reply::default();
        for piece in pieces {
            reply.add(&json!({"choices": [{"delta": {"content": piece}, "finish_reason": null}]}))?;
        }
        if let Some(reason) = reason {
            reply.add(&json!({"choices": [{"delta": {}, "finish_reason": reason}]}))?;
        }
        reply.finish()
    }

    #[test]
    fn a_reply_that_is_cut_off_stuck_or_unreadable_is_refused() {
        assert_eq!(read_all(&["Anxiety", " | 64", " \n"], Some("stop")).unwrap(), "Anxiety | 64");
        assert_eq!(read_all(&["Anxiety | 64"], Some("length")).unwrap_err(), TOO_LONG);
        assert_eq!(read_all(&["Anxiety | 64"], None).unwrap_err(), FAILED);
        assert!(read_all(&["  "], Some("stop")).is_err());
        assert_eq!(read_all(&["| [unclear] | [unclear] |\n|---|---|\n"], Some("stop")).unwrap_err(), TOO_UNCLEAR);
        assert_eq!(read_all(&["Mood | 1\n"; 12], None).unwrap_err(), TOO_UNCLEAR);
        assert_eq!(read_all(&["| Scale | Raw | T |\n|---|---|---|\n| Mood | 74 |\n"], None).unwrap_err(), MISALIGNED);
        assert_eq!(read_all(&["| Scale | Raw |\n| Mood | 74 | 8 |"], Some("stop")).unwrap_err(), MISALIGNED);
        assert!(read_all(&["| A summary |\n| Scale | Raw |\n| Mood | 7 |\n| Closing line |\n\n| A | B | C |\n| 1 | 2 | 3 |"], Some("stop")).is_ok());
        // A short run of identical rows, as on a blank form, is fine.
        assert!(read_all(&["Mood | 1\n"; 8], Some("stop")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_crash_while_reading_stops_the_process_and_does_not_block_the_next_read() {
        let pid = std::thread::spawn(|| {
            let _only_one = BUSY_FLAG.lock().unwrap();
            let _stop = StopWhenDone;
            let child = Command::new("sleep").arg("60").spawn().unwrap();
            println!("{}", child.id());
            *reader() = Some(child);
            panic!("made-up crash");
        })
        .join();
        assert!(pid.is_err());
        assert!(reader().is_none());
        assert_ne!(read_picture(Path::new("/no/such/app"), "/no/model", "/no/addon", "").unwrap_err(), BUSY);
    }

    #[test]
    fn only_png_and_jpeg_and_exact_files_are_accepted() {
        assert_eq!(picture_mime("iVBORw0KGgoAAAA").unwrap(), "image/png");
        assert_eq!(picture_mime("/9j/4AAQ").unwrap(), "image/jpeg");
        assert!(picture_mime("PHN2Zz4=").is_err());
        assert!(check_file("/no/such/file", 1, "missing").is_err());
        let me = std::env::current_exe().unwrap();
        assert!(check_file(me.to_str().unwrap(), 1, "wrong size").is_err());
    }

    /// Real run: LS_PICTURE_EXE, LS_PICTURE_MODEL, LS_PICTURE_ADDON and LS_PICTURE_IMAGE (PNG or JPEG).
    #[test]
    #[ignore]
    fn reads_a_real_picture() {
        use base64::Engine as _;
        let var = |name: &str| std::env::var(name).unwrap();
        let image = base64::engine::general_purpose::STANDARD.encode(std::fs::read(var("LS_PICTURE_IMAGE")).unwrap());
        let exe = std::path::PathBuf::from(var("LS_PICTURE_EXE"));
        let started = Instant::now();
        let text = read_picture(&exe, &var("LS_PICTURE_MODEL"), &var("LS_PICTURE_ADDON"), &image).unwrap();
        println!("{}\n[{:.1}s]", text, started.elapsed().as_secs_f32());
        assert!(READER.lock().unwrap().is_none());

        // Cancelling part way stops the process and reports it.
        let (e, m, a) = (exe.clone(), var("LS_PICTURE_MODEL"), var("LS_PICTURE_ADDON"));
        let running = std::thread::spawn(move || read_picture(&e, &m, &a, &image));
        std::thread::sleep(Duration::from_secs(5));
        cancel_reader();
        assert_eq!(running.join().unwrap().unwrap_err(), CANCELLED);
        assert!(READER.lock().unwrap().is_none());
    }
}
