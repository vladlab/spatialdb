//! A WAVEFORM of a record's audio, asked for BY HAND (▶ Waveform in the record tray)
//! — never at a drop: it reads every audio sample of the file off the NAS.
//!
//! What it is for (the owner, Dec 21): a broad fingerprint. "Is there any audio on
//! this channel", "does this look like a 5.1 in the right place", "does a track
//! stop early" — with the emphasis on roughly. So the result is small and coarse:
//! `COLUMNS` columns per channel whatever the length, and in each column two
//! levels on a 16-step dB scale shared by every channel — the PEAK (catches a
//! 2-pop, shows where audio stops) and the RMS (the density that makes dialogue
//! look punchy and music look full). Two hex digits a column; a 16-channel file is
//! under 8 KB, kept in the record itself (contract/waveform.ts), no image.
//!
//! EVERY sample is read — no skipping. A sampled read would call a track with only
//! a pop on it silent, which is the first question the picture has to answer. The
//! cost is the audio's bytes, not the picture's: `-vn` on the input, so a MOV's
//! video chunks are never read.
//!
//! How: ffprobe says which audio streams there are and how long; ONE ffmpeg decodes
//! them all to interleaved 16-bit PCM on its stdout, and the reduction is done here
//! (`Reducer`). Arguments are built here, never sent by a page (lib.rs, rule 2).
//!
//! Channel ORDER is the file's: stream by stream, each stream's channels as stored
//! (a channel set: member by member, in manifest order). Several streams are joined
//! with `amerge`, which reorders channels when the inputs' layouts are disjoint (a
//! mono FC beside a stereo FL+FR would come out FL FR FC) — so every channel is
//! first taken apart into a plain mono stream (`pan`), and mono + mono + … is never
//! disjoint. A stream shorter than the longest is padded with silence (`apad`), so
//! "stops early" shows as columns of nothing rather than cutting every lane short.

use super::classify::Unit;
use super::probe;
use serde_json::{json, Value};
use std::{io::Read, path::{Path, PathBuf}, process::{Command, Stdio}, sync::OnceLock};

/// Columns per channel, whatever the duration: a 90-minute file is ~22 s a column.
pub const COLUMNS: usize = 240;
/// Level 0 is at or under this; level 15 is full scale. 4 dB a step.
pub const FLOOR_DB: f64 = -60.0;
/// `amerge` takes at most this many inputs, and nothing real has more channels.
const MAX_CHANNELS: usize = 64;

/// WHICH ffmpeg, decided once — the same search as `probe::ffprobe_path`, plus the
/// folder the ffprobe in use lives in (they are installed together).
pub fn ffmpeg_path() -> Option<PathBuf> {
    static FOUND: OnceLock<Option<PathBuf>> = OnceLock::new();
    FOUND.get_or_init(|| {
        let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        if let Some(p) = std::env::var_os("SPATIALDB_FFMPEG").map(PathBuf::from) { if p.is_file() { return Some(p); } }
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) { dirs.push(d); }
        if let Some(d) = probe::ffprobe_path().and_then(|p| p.parent().map(Path::to_path_buf)) { dirs.push(d); }
        if let Some(path) = std::env::var_os("PATH") { dirs.extend(std::env::split_paths(&path)); }
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/run/current-system/sw/bin", "/usr/bin"].iter().map(PathBuf::from));
        dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
    }).clone()
}

/// One audio stream of one input file.
#[derive(Debug, Clone, PartialEq)]
pub struct Source { pub input: usize, pub stream: usize, pub channels: usize, pub rate: u32, pub seconds: f64 }

/// What will be read: the files, their audio streams in order, and the common
/// rate and length everything is brought to.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan { pub files: Vec<String>, pub sources: Vec<Source>, pub rate: u32, pub seconds: f64 }

impl Plan {
    pub fn channels(&self) -> usize { self.sources.iter().map(|s| s.channels).sum() }
    pub fn frames(&self) -> u64 { (self.seconds * self.rate as f64).round().max(1.0) as u64 }
    /// The PCM ffmpeg will write: what a progress bar counts.
    pub fn pcm_bytes(&self) -> u64 { self.frames() * self.channels() as u64 * 2 }
}

fn num(v: &Value) -> Option<f64> { v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())) }

/// The audio streams ffprobe reported for input number `input`, in stream order.
/// A stream that does not say how long it is takes the container's duration.
pub fn sources_of(input: usize, probed: &Value) -> Vec<Source> {
    let whole = num(&probed["format"]["duration"]);
    let empty = Vec::new();
    probed["streams"].as_array().unwrap_or(&empty).iter()
        .filter(|s| s["codec_type"] == "audio")
        .enumerate()
        .filter_map(|(k, s)| {
            let channels = s["channels"].as_u64()? as usize;
            let rate = num(&s["sample_rate"])? as u32;
            let seconds = num(&s["duration"]).filter(|d| *d > 0.0).or(whole)?;
            (channels > 0 && rate > 0 && seconds > 0.0).then_some(Source { input, stream: k, channels, rate, seconds })
        })
        .collect()
}

/// Which files hold the unit's audio, or why it has none to draw.
fn files_of(unit: &Unit) -> Result<Vec<String>, String> {
    match unit.kind.as_str() {
        "file" => Ok(vec![unit.path.clone()]),
        "channel_set" => Ok(unit.members.clone()),
        "sequence" => Err("an image sequence has no audio to draw".into()),
        _ => Err("a waveform of an IMF or DCP package is not built yet: its audio is in track files that the CPL orders".into()),
    }
}

/// Ask ffprobe what there is to read.
pub fn plan(unit: &Unit) -> Result<Plan, String> {
    let files = files_of(unit)?;
    let mut sources = Vec::new();
    for (i, f) in files.iter().enumerate() { sources.extend(sources_of(i, &probe::run_ffprobe(f)?)); }
    plan_from(files, sources)
}

pub fn plan_from(files: Vec<String>, sources: Vec<Source>) -> Result<Plan, String> {
    if sources.is_empty() { return Err("no audio in this file".into()); }
    let channels: usize = sources.iter().map(|s| s.channels).sum();
    if channels > MAX_CHANNELS { return Err(format!("{channels} audio channels: more than the {MAX_CHANNELS} a waveform is drawn for")); }
    let rate = sources[0].rate;
    let seconds = sources.iter().map(|s| s.seconds).fold(0.0, f64::max);
    Ok(Plan { files, sources, rate, seconds })
}

/// ffmpeg's arguments for a plan: every audio channel, in order, as one interleaved
/// s16le stream on stdout. One multichannel stream is mapped as it is; anything else
/// goes through the graph the module comment describes.
pub fn ffmpeg_args(p: &Plan) -> Vec<String> {
    let mut a: Vec<String> = ["-v", "error", "-nostdin"].iter().map(|s| s.to_string()).collect();
    for f in &p.files { a.extend(["-vn", "-sn", "-dn", "-i"].iter().map(|s| s.to_string())); a.push(f.clone()); }
    if p.sources.len() == 1 {
        a.extend(["-map".to_string(), format!("{}:a:{}", p.sources[0].input, p.sources[0].stream)]);
    } else {
        let mut graph = Vec::new();
        let mut monos = Vec::new();
        for (i, s) in p.sources.iter().enumerate() {
            let mut chain = format!("[{}:a:{}]", s.input, s.stream);
            if s.rate != p.rate { chain += &format!("aresample={},", p.rate); }
            chain += &format!("apad=whole_dur={:.6}", p.seconds);
            if s.channels == 1 {
                graph.push(format!("{chain},pan=mono|c0=c0[m{i}_0]"));
                monos.push(format!("[m{i}_0]"));
            } else {
                let outs: String = (0..s.channels).map(|c| format!("[s{i}_{c}]")).collect();
                graph.push(format!("{chain},asplit={}{outs}", s.channels));
                for c in 0..s.channels {
                    graph.push(format!("[s{i}_{c}]pan=mono|c0=c{c}[m{i}_{c}]"));
                    monos.push(format!("[m{i}_{c}]"));
                }
            }
        }
        graph.push(format!("{}amerge=inputs={}[out]", monos.concat(), monos.len()));
        a.extend(["-filter_complex".to_string(), graph.join(";"), "-map".to_string(), "[out]".to_string()]);
    }
    a.extend(["-c:a", "pcm_s16le", "-f", "s16le", "-"].iter().map(|s| s.to_string()));
    a
}

/// A level, 0–15: 0 is nothing (at or under `FLOOR_DB`), 15 is full scale.
pub fn level(amplitude: f64) -> u8 {
    if amplitude <= 0.0 { return 0; }
    let db = 20.0 * amplitude.log10();
    if db <= FLOOR_DB { return 0; }
    (((db - FLOOR_DB) / (-FLOOR_DB / 15.0)).ceil() as i64).clamp(1, 15) as u8
}

/// Interleaved s16le in, `columns` × `channels` peaks and sums of squares out.
/// Fed in whatever pieces the pipe hands over; a frame split across two reads is
/// carried. Frames past the expected count land in the last column.
pub struct Reducer {
    channels: usize,
    columns: usize,
    per: u64,
    frame: u64,
    peak: Vec<u16>,
    sum: Vec<u64>,
    count: Vec<u64>,
    carry: Vec<u8>,
}

impl Reducer {
    pub fn new(channels: usize, frames: u64, columns: usize) -> Self {
        let per = frames.div_ceil(columns as u64).max(1);
        Reducer { channels, columns, per, frame: 0, peak: vec![0; columns * channels], sum: vec![0; columns * channels], count: vec![0; columns], carry: Vec::new() }
    }
    pub fn frames_seen(&self) -> u64 { self.frame }
    pub fn feed(&mut self, bytes: &[u8]) {
        let size = self.channels * 2;
        let mut data = bytes;
        if !self.carry.is_empty() {
            let need = size - self.carry.len();
            if data.len() < need { self.carry.extend_from_slice(data); return; }
            let mut one = std::mem::take(&mut self.carry);
            one.extend_from_slice(&data[..need]);
            self.frame_in(&one);
            data = &data[need..];
        }
        let whole = data.len() / size * size;
        for f in data[..whole].chunks_exact(size) { self.frame_in(f); }
        self.carry.extend_from_slice(&data[whole..]);
    }
    #[inline]
    fn frame_in(&mut self, f: &[u8]) {
        let col = ((self.frame / self.per) as usize).min(self.columns - 1);
        let at = col * self.channels;
        for c in 0..self.channels {
            let a = i16::from_le_bytes([f[2 * c], f[2 * c + 1]]).unsigned_abs();
            if a > self.peak[at + c] { self.peak[at + c] = a; }
            self.sum[at + c] += (a as u64) * (a as u64);
        }
        self.count[col] += 1;
        self.frame += 1;
    }
    /// Per channel: the peak digits and the RMS digits, one hex digit a column.
    pub fn finish(&self) -> Vec<(String, String)> {
        let hex = |l: u8| std::char::from_digit(l as u32, 16).unwrap();
        (0..self.channels).map(|c| {
            let (mut peak, mut rms) = (String::with_capacity(self.columns), String::with_capacity(self.columns));
            for col in 0..self.columns {
                let n = self.count[col];
                let i = col * self.channels + c;
                peak.push(hex(level(self.peak[i] as f64 / 32768.0)));
                rms.push(hex(if n == 0 { 0 } else { level((self.sum[i] as f64 / n as f64).sqrt() / 32768.0) }));
            }
            (peak, rms)
        }).collect()
    }
}

/// The value the page stores (contract/waveform.ts `Waveform`).
pub fn value(plan: &Plan, lanes: &[(String, String)], stat: Option<&Value>) -> Value {
    let mut v = json!({
        "columns": COLUMNS,
        "seconds": (plan.seconds * 1000.0).round() / 1000.0,
        "floor": FLOOR_DB,
        "tracks": plan.sources.iter().map(|s| s.channels).collect::<Vec<_>>(),
        "channels": lanes.iter().map(|(peak, rms)| json!({ "peak": peak, "rms": rms })).collect::<Vec<_>>(),
    });
    // What the file measured when it was read, so a waveform of a file that has
    // since been replaced can say so (the manifest's own `stat`).
    if let Some(s) = stat.filter(|s| s.is_object()) { v["of"] = s.clone(); }
    v
}

/// Read the plan's audio and reduce it. `tick(bytes)` is called as PCM arrives and
/// may refuse (a cancel) — the ffmpeg is then killed and nothing is returned.
pub fn run(plan: &Plan, unit: &Unit, tick: &mut dyn FnMut(u64) -> Result<(), String>) -> Result<Value, String> {
    let bin = ffmpeg_path().ok_or("ffmpeg was not found on this machine (not next to ffprobe, not on PATH, not in /opt/homebrew/bin or /usr/local/bin)")?;
    let mut child = Command::new(bin).args(ffmpeg_args(plan))
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("ffmpeg could not be run ({e})"))?;
    let mut out = child.stdout.take().ok_or("ffmpeg gave no output to read")?;
    // Its complaints are read on their own thread: a full stderr pipe would stall it.
    let mut err = child.stderr.take().ok_or("ffmpeg gave no error stream")?;
    let said = std::thread::spawn(move || { let mut s = String::new(); let _ = err.read_to_string(&mut s); s });

    let mut reducer = Reducer::new(plan.channels(), plan.frames(), COLUMNS);
    let mut buf = vec![0u8; 1 << 20];
    let stopped = loop {
        match out.read(&mut buf) {
            Ok(0) => break None,
            Ok(n) => { reducer.feed(&buf[..n]); if let Err(e) = tick(n as u64) { break Some(e); } }
            Err(e) => break Some(format!("reading ffmpeg's output: {e}")),
        }
    };
    if let Some(why) = stopped { let _ = child.kill(); let _ = child.wait(); return Err(why); }
    let status = child.wait().map_err(|e| e.to_string())?;
    let said = said.join().unwrap_or_default();
    if !status.success() { return Err(format!("ffmpeg: {}", said.trim().lines().last().unwrap_or("it failed without saying why"))); }
    if reducer.frames_seen() == 0 { return Err("ffmpeg read no audio from this file".into()); }
    Ok(value(plan, &reducer.finish(), Some(&unit.manifest["stat"])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn src(input: usize, stream: usize, channels: usize, seconds: f64) -> Source { Source { input, stream, channels, rate: 48000, seconds } }

    #[test]
    fn levels_are_four_db_steps_from_minus_sixty() {
        assert_eq!(level(0.0), 0);
        assert_eq!(level(1.0), 15);
        assert_eq!(level(0.001), 0);                    // −60 dB: the floor itself is nothing
        assert_eq!(level(0.0011), 1);                   // just over it
        assert_eq!(level(10f64.powf(-20.0 / 20.0)), 10); // −20 dB tone
        assert_eq!(level(10f64.powf(-3.0 / 20.0)), 15);  // a full-scale sine's RMS
    }

    #[test]
    fn the_reducer_buckets_frames_and_survives_split_reads() {
        // 2 channels, 8 frames, 4 columns: ch0 loud in the first half, ch1 one full-scale sample in the last frame.
        let mut pcm = Vec::new();
        for f in 0..8i32 {
            let a: i16 = if f < 4 { 16384 } else { 0 };
            let b: i16 = if f == 7 { i16::MIN } else { 0 };
            pcm.extend_from_slice(&a.to_le_bytes()); pcm.extend_from_slice(&b.to_le_bytes());
        }
        let mut whole = Reducer::new(2, 8, 4);
        whole.feed(&pcm);
        let mut pieces = Reducer::new(2, 8, 4);
        for chunk in pcm.chunks(3) { pieces.feed(chunk); }   // every frame split somewhere
        assert_eq!(whole.finish(), pieces.finish());
        let lanes = whole.finish();
        assert_eq!(lanes[0].0, "ee00");                     // −6 dB peak → level 14
        assert_eq!(lanes[0].1, "ee00");
        assert_eq!(lanes[1].0, "000f");                     // the pop is not missed
        assert_eq!(lanes[1].1, "000f");                     // RMS of (0, full) is −3 dB
        assert_eq!(whole.frames_seen(), 8);
    }

    #[test]
    fn a_short_read_leaves_the_rest_empty_and_a_long_one_lands_in_the_last_column() {
        let loud = 16384i16.to_le_bytes();
        let mut short = Reducer::new(1, 8, 4);
        for _ in 0..4 { short.feed(&loud); }
        assert_eq!(short.finish()[0].0, "ee00");
        let mut long = Reducer::new(1, 4, 4);
        for _ in 0..9 { long.feed(&loud); }
        assert_eq!(long.finish()[0].0, "eeee");
    }

    #[test]
    fn one_stream_is_mapped_as_it_is() {
        let p = plan_from(vec!["/m/a.mov".into()], vec![src(0, 0, 6, 10.0)]).unwrap();
        assert_eq!(ffmpeg_args(&p), ["-v", "error", "-nostdin", "-vn", "-sn", "-dn", "-i", "/m/a.mov", "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le", "-"]);
        assert_eq!(p.pcm_bytes(), 480000 * 6 * 2);
    }

    #[test]
    fn several_streams_are_taken_apart_to_mono_padded_and_merged_in_order() {
        let p = plan_from(vec!["/m/a.mov".into()], vec![src(0, 0, 2, 10.0), src(0, 1, 1, 6.0)]).unwrap();
        assert_eq!(p.seconds, 10.0);
        let args = ffmpeg_args(&p);
        let graph = &args[args.iter().position(|a| a == "-filter_complex").unwrap() + 1];
        assert_eq!(graph, "[0:a:0]apad=whole_dur=10.000000,asplit=2[s0_0][s0_1];[s0_0]pan=mono|c0=c0[m0_0];[s0_1]pan=mono|c0=c1[m0_1];[0:a:1]apad=whole_dur=10.000000,pan=mono|c0=c0[m1_0];[m0_0][m0_1][m1_0]amerge=inputs=3[out]");
        assert!(args.windows(2).any(|w| w == ["-map", "[out]"]));
    }

    #[test]
    fn a_channel_set_is_one_input_a_member_and_rates_are_brought_together() {
        let mut odd = src(1, 0, 1, 5.0); odd.rate = 44100;
        let p = plan_from(vec!["/m/L.wav".into(), "/m/R.wav".into()], vec![src(0, 0, 1, 5.0), odd]).unwrap();
        let args = ffmpeg_args(&p);
        assert_eq!(args.iter().filter(|a| *a == "-i").count(), 2);
        let graph = &args[args.iter().position(|a| a == "-filter_complex").unwrap() + 1];
        assert!(graph.contains("[1:a:0]aresample=48000,apad=whole_dur=5.000000,pan=mono|c0=c0[m1_0]"));
    }

    #[test]
    fn nothing_to_draw_says_why() {
        assert!(plan_from(vec![], vec![]).unwrap_err().contains("no audio"));
        assert!(plan_from(vec![], vec![src(0, 0, 65, 1.0)]).unwrap_err().contains("65 audio channels"));
    }

    #[test]
    fn sources_come_from_ffprobe_in_audio_order() {
        let probed = json!({ "format": { "duration": "12.5" }, "streams": [
            { "codec_type": "video" },
            { "codec_type": "audio", "channels": 2, "sample_rate": "48000", "duration": "12.000000" },
            { "codec_type": "audio", "channels": 6, "sample_rate": "48000" },
        ] });
        assert_eq!(sources_of(0, &probed), vec![src(0, 0, 2, 12.0), src(0, 1, 6, 12.5)]);
    }

    #[test]
    fn the_value_is_what_the_contract_names() {
        let p = plan_from(vec!["/m/a.mov".into()], vec![src(0, 0, 2, 10.0), src(0, 1, 1, 6.0)]).unwrap();
        let lanes = vec![("0f".to_string(), "0e".to_string()); 3];
        let v = value(&p, &lanes, Some(&json!({ "files": 1, "bytes": 12, "modified": 5 })));
        assert_eq!(v["columns"], COLUMNS);
        assert_eq!(v["tracks"], json!([2, 1]));
        assert_eq!(v["channels"][2], json!({ "peak": "0f", "rms": "0e" }));
        assert_eq!(v["of"]["bytes"], 12);
        assert!(value(&p, &lanes, Some(&Value::Null)).get("of").is_none());
    }
}
