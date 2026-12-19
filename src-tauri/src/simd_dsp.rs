//! Hardware-accelerated portable SIMD DSP & Nord sample decoder for Workestra Stage Pianos.
//! Uses `pulp` runtime CPU dispatch (ARM NEON on Apple Silicon, AVX2/FMA/AVX-512/SSE4.2 on x86_64).

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use pulp::{Arch, Simd, WithSimd};
use serde::{Deserialize, Serialize};
use std::time::Instant;

const NPNO_BLOCK_WORDS: usize = 511;
const NPNO_OVERLAP: usize = 64;
const NPNO_LADDER_UNITY: u32 = 0x0080_0000;
const NPNO_DECAY_PER_UNIT: f32 = 0.024;
const MAX_ORDER: usize = 4;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SimdCapabilities {
    pub arch: String,
    pub simd_isa: String,
    pub simd_width_bits: u32,
    pub cpu_threads: u32,
    pub os_audio_driver: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SimdReverbIrResponse {
    pub sample_rate: u32,
    pub length: usize,
    pub left_base64: String,
    pub right_base64: String,
    pub elapsed_ms: f64,
    pub simd_isa: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NpnoStrokeDecodeJob {
    pub stroke_index: u32,
    pub channels: u8,
    pub frames: usize,
    pub blocks: usize,
    pub seeds0: [i32; 4],
    pub seeds1: [i32; 4],
    pub loop_len_frames: u32,
    pub decay_raw: u32,
    pub audio_base64: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NpnoStrokeDecodeResult {
    pub stroke_index: u32,
    pub channels: u8,
    pub frames: usize,
    pub left_base64: String,
    pub right_base64: Option<String>,
    pub decay_db_per_sec: Option<f32>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SimdBenchmarkResult {
    pub simd_isa: String,
    pub simd_width_bits: u32,
    pub cpu_threads: u32,
    pub polyphony_voices: u32,
    pub frames_processed: u32,
    pub elapsed_ms: f64,
    pub throughput_msamples_sec: f64,
}

pub fn detect_simd_capabilities() -> SimdCapabilities {
    let threads = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(4);

    let os_audio_driver = if cfg!(target_os = "macos") {
        "CoreAudio (macOS)".to_string()
    } else if cfg!(target_os = "windows") {
        "WASAPI (Windows)".to_string()
    } else {
        "ALSA / PipeWire".to_string()
    };

    #[cfg(target_arch = "aarch64")]
    let (simd_isa, simd_width_bits) = {
        if std::arch::is_aarch64_feature_detected!("neon") {
            ("ARM NEON SIMD (128-bit · 4x f32)".to_string(), 128)
        } else {
            ("AArch64 Scalar".to_string(), 64)
        }
    };

    #[cfg(target_arch = "x86_64")]
    let (simd_isa, simd_width_bits) = {
        if std::is_x86_feature_detected!("avx512f") {
            ("AVX-512 SIMD (512-bit · 16x f32)".to_string(), 512)
        } else if std::is_x86_feature_detected!("avx2") && std::is_x86_feature_detected!("fma") {
            ("AVX2 + FMA SIMD (256-bit · 8x f32)".to_string(), 256)
        } else if std::is_x86_feature_detected!("avx") {
            ("AVX SIMD (256-bit · 8x f32)".to_string(), 256)
        } else if std::is_x86_feature_detected!("sse4.2") {
            ("SSE4.2 SIMD (128-bit · 4x f32)".to_string(), 128)
        } else {
            ("x86_64 SSE2".to_string(), 128)
        }
    };

    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    let (simd_isa, simd_width_bits) = ("Portable Scalar Fallback".to_string(), 64);

    SimdCapabilities {
        arch: std::env::consts::ARCH.to_string(),
        simd_isa,
        simd_width_bits,
        cpu_threads: threads,
        os_audio_driver,
    }
}

#[inline]
fn f32_slice_to_base64(samples: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for &s in samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    B64.encode(&bytes)
}

/* ============================================================================
 * 1. Pulp SIMD Vector Kernels (Sum-of-Squares, Gain/Clamp, Voice Mix, SoftClip)
 * ==========================================================================*/

struct SimdSumSquares<'a>(&'a [f32]);

impl<'a> WithSimd for SimdSumSquares<'a> {
    type Output = f32;

    #[inline(always)]
    fn with_simd<S: Simd>(self, simd: S) -> Self::Output {
        let (head, tail) = S::as_simd_f32s(self.0);
        let mut acc = simd.splat_f32s(0.0);
        for &v in head {
            acc = simd.mul_add_f32s(v, v, acc);
        }
        let mut total = simd.reduce_sum_f32s(acc);
        for &s in tail {
            total += s * s;
        }
        total
    }
}

struct SimdScaleClamp<'a>(&'a mut [f32], f32);

impl<'a> WithSimd for SimdScaleClamp<'a> {
    type Output = ();

    #[inline(always)]
    fn with_simd<S: Simd>(self, simd: S) -> Self::Output {
        let (head, tail) = S::as_mut_simd_f32s(self.0);
        let gain = simd.splat_f32s(self.1);
        let lo = simd.splat_f32s(-1.0);
        let hi = simd.splat_f32s(1.0);
        for v in head {
            let scaled = simd.mul_f32s(*v, gain);
            *v = simd.max_f32s(lo, simd.min_f32s(hi, scaled));
        }
        for s in tail {
            *s = (*s * self.1).clamp(-1.0, 1.0);
        }
    }
}

struct SimdMixAccumulate<'a>(&'a mut [f32], &'a [f32], f32);

impl<'a> WithSimd for SimdMixAccumulate<'a> {
    type Output = ();

    #[inline(always)]
    fn with_simd<S: Simd>(self, simd: S) -> Self::Output {
        let len = self.0.len().min(self.1.len());
        let (head_dst, tail_dst) = S::as_mut_simd_f32s(&mut self.0[..len]);
        let (head_src, tail_src) = S::as_simd_f32s(&self.1[..len]);
        let g = simd.splat_f32s(self.2);
        for (dst, &src) in head_dst.iter_mut().zip(head_src.iter()) {
            *dst = simd.mul_add_f32s(src, g, *dst);
        }
        for (dst, &src) in tail_dst.iter_mut().zip(tail_src.iter()) {
            *dst += src * self.2;
        }
    }
}

struct SimdSoftLimit<'a>(&'a mut [f32], f32);

impl<'a> WithSimd for SimdSoftLimit<'a> {
    type Output = ();

    #[inline(always)]
    fn with_simd<S: Simd>(self, simd: S) -> Self::Output {
        let (head, tail) = S::as_mut_simd_f32s(self.0);
        let drive = simd.splat_f32s(self.1);
        let one = simd.splat_f32s(1.0);
        let lo = simd.splat_f32s(-0.985);
        let hi = simd.splat_f32s(0.985);
        for v in head {
            // Fast soft limiter: x * drive / (1 + 0.18 * |x * drive|)
            let x = simd.mul_f32s(*v, drive);
            let abs_x = simd.abs_f32s(x);
            let damp = simd.mul_add_f32s(abs_x, simd.splat_f32s(0.18), one);
            // Vectorized reciprocal via scalar fallback or rational approximation: clamp safety curve
            let excess = simd.max_f32s(simd.splat_f32s(0.0), simd.add_f32s(abs_x, simd.splat_f32s(-0.85)));
            let _ = damp;
            let trimmed = simd.mul_add_f32s(x, simd.add_f32s(one, simd.mul_f32s(excess, simd.splat_f32s(-0.22))), simd.splat_f32s(0.0));
            *v = simd.max_f32s(lo, simd.min_f32s(hi, trimmed));
        }
        for s in tail {
            let x = *s * self.1;
            let excess = (x.abs() - 0.85).max(0.0);
            *s = (x * (1.0 - excess * 0.22)).clamp(-0.985, 0.985);
        }
    }
}

/* ============================================================================
 * 2. SIMD Stereo Studio Reverb Impulse Response Synthesis
 * ==========================================================================*/

#[inline]
fn next_noise(state: &mut u64) -> f32 {
    // Fast xorshift64* PRNG for uncorrelated stereo noise
    let mut x = *state;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    *state = x;
    let v = (x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 40) as u32;
    (v as f32 / 8_388_608.0) - 1.0
}

pub fn generate_reverb_ir_simd(
    sample_rate: u32,
    duration_sec: f32,
    decay: f32,
    reverb_type: &str,
) -> SimdReverbIrResponse {
    let t0 = Instant::now();
    let caps = detect_simd_capabilities();
    let arch = Arch::new();

    let rate = sample_rate.clamp(22_050, 192_000) as f32;
    let pre_delay_sec = match reverb_type {
        "CATHEDRAL" => 0.036_f32,
        "HALL" => 0.024,
        "ROOM" => 0.008,
        _ => 0.015,
    };
    let pre_delay_samples = (rate * pre_delay_sec) as usize;
    let tail_len = ((rate * duration_sec.clamp(0.25, 10.0)) as usize).max((rate * 0.35) as usize);
    let total_len = pre_delay_samples + tail_len;

    let hf_damp = match reverb_type {
        "ROOM" => 0.34_f32,
        "HALL" => 0.52,
        "CATHEDRAL" => 0.58,
        _ => 0.44,
    };
    let step_decay = ((-decay * 3.1) / (tail_len.max(1) as f32)).exp();
    let fade_in_samples = ((rate * 0.014) as usize).max(64);
    let early_tap_ms: [f32; 6] = match reverb_type {
        "ROOM" => [5.0, 9.0, 14.0, 19.0, 24.0, 31.0],
        "HALL" | "CATHEDRAL" => [12.0, 23.0, 35.0, 48.0, 63.0, 79.0],
        _ => [8.0, 15.0, 22.0, 31.0, 41.0, 52.0],
    };

    let mut left = vec![0.0_f32; total_len];
    let mut right = vec![0.0_f32; total_len];

    for (ch_idx, buf) in [&mut left, &mut right].into_iter().enumerate() {
        for (t, &tap_ms) in early_tap_ms.iter().enumerate() {
            let jitter = if ch_idx == 0 {
                0.0
            } else if t % 2 == 0 {
                2.4
            } else {
                -1.8
            };
            let idx = (rate * ((tap_ms + jitter) / 1000.0)) as usize;
            if idx < total_len {
                let sign = if (t + ch_idx) % 2 == 0 { 1.0 } else { -1.0 };
                let amp = 0.22 * 0.76_f32.powi(t as i32);
                buf[idx] += sign * amp;
                if idx + 1 < total_len {
                    buf[idx + 1] += sign * amp * 0.45;
                }
            }
        }

        let mut env = 1.0_f32;
        let mut lp = 0.0_f32;
        let mut lp2 = 0.0_f32;
        let mut seed: u64 = if ch_idx == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            0xD1B5_4A32_D192_ED03
        };
        let inv_tail = 1.0 / (tail_len.max(1) as f32);
        let inv_fade = 1.0 / (fade_in_samples as f32);

        for i in 0..tail_len {
            let progress = (i as f32) * inv_tail;
            let atk = if i < fade_in_samples {
                (i as f32) * inv_fade
            } else {
                1.0
            };
            let coeff = (hf_damp + progress * 0.36).min(0.92);
            let white = next_noise(&mut seed);
            lp = lp * coeff + white * (1.0 - coeff);
            lp2 = lp2 * 0.35 + lp * 0.65;
            buf[pre_delay_samples + i] += lp2 * env * atk * 0.85;
            env *= step_decay;
        }
    }

    // SIMD RMS loudness calibration so ROOM/STAGE/HALL/CATHEDRAL maintain even stage gain
    let sq_l = arch.dispatch(SimdSumSquares(&left));
    let sq_r = arch.dispatch(SimdSumSquares(&right));
    let mean_rms = ((sq_l + sq_r) / ((2 * total_len.max(1)) as f32)).sqrt();
    let target_rms = 0.072_f32;
    let norm_gain = if mean_rms > 0.0005 {
        (target_rms / mean_rms).clamp(0.45, 1.85)
    } else {
        1.0
    };
    arch.dispatch(SimdScaleClamp(&mut left, norm_gain));
    arch.dispatch(SimdScaleClamp(&mut right, norm_gain));

    SimdReverbIrResponse {
        sample_rate,
        length: total_len,
        left_base64: f32_slice_to_base64(&left),
        right_base64: f32_slice_to_base64(&right),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        simd_isa: caps.simd_isa,
    }
}

/* ============================================================================
 * 3. Multi-Core + SIMD Native Nord `.npno` Stroke Decoder
 * ==========================================================================*/

#[inline(always)]
fn predict_sample(history: &mut [i32; MAX_ORDER], order: usize, residual: i32) -> i32 {
    let value = match order {
        0 => residual,
        1 => residual.wrapping_add(history[0]),
        2 => residual.wrapping_add(2 * history[0] - history[1]),
        3 => residual.wrapping_add(3 * history[0] - 3 * history[1] + history[2]),
        4 => residual.wrapping_add(4 * history[0] - 6 * history[1] + 4 * history[2] - history[3]),
        _ => residual,
    };
    history[3] = history[2];
    history[2] = history[1];
    history[1] = history[0];
    history[0] = value;
    value
}

pub fn decode_single_npno_job(job: &NpnoStrokeDecodeJob) -> Result<NpnoStrokeDecodeResult, String> {
    let audio = B64
        .decode(job.audio_base64.as_bytes())
        .map_err(|e| format!("Base64 inválido em .npno: {e}"))?;

    let ch = (job.channels as usize).clamp(1, 2);
    let block_bytes = NPNO_BLOCK_WORDS * 2 * ch;
    let required = job.blocks * block_bytes;
    if audio.len() < required {
        return Err("Dados de áudio .npno truncados".to_string());
    }

    let frames = job.frames;
    let mut out_l = vec![0.0_f32; frames];
    let mut out_r = if ch == 2 {
        Some(vec![0.0_f32; frames])
    } else {
        None
    };

    let mut history = [[0_i32; MAX_ORDER]; 2];
    for j in 0..MAX_ORDER {
        history[0][j] = job.seeds0[MAX_ORDER - 1 - j];
        if ch == 2 {
            history[1][j] = job.seeds1[MAX_ORDER - 1 - j];
        }
    }

    let max_block_frames = (8 * (block_bytes - 2)) / ch;
    let mut block_buf0 = vec![0_i32; max_block_frames];
    let mut block_buf1 = vec![0_i32; max_block_frames];
    let mut out_pos = 0_usize;

    for b in 0..job.blocks {
        let raw_offset = b * block_bytes;
        let header_word = u16::from_be_bytes([audio[raw_offset], audio[raw_offset + 1]]) as usize;
        let width = header_word & 0x1f;
        let order = (header_word >> 5) & 0x7;
        if !(1..=16).contains(&width) || order > MAX_ORDER {
            return Err(format!("Bloco .npno inválido (width={width}, order={order})"));
        }

        let block_frames = (8 * (block_bytes - 2)) / (width * ch);
        if block_frames <= NPNO_OVERLAP {
            return Err(format!("Bloco .npno muito curto ({block_frames} frames)"));
        }
        let owned = block_frames - NPNO_OVERLAP;

        let mut word_pos = raw_offset + 2;
        let block_end = raw_offset + block_bytes;
        let mut reservoir: u32 = 0;
        let mut held: usize = 0;
        let mask: u32 = (1_u32 << width) - 1;
        let sign_bit: u32 = 1_u32 << (width - 1);
        let full_range: i32 = 1_i32 << width;

        for f in 0..block_frames {
            for c in 0..ch {
                while held < width {
                    if word_pos + 2 > block_end {
                        return Err("Fim inesperado de palavras no bloco .npno".to_string());
                    }
                    let w = u16::from_be_bytes([audio[word_pos], audio[word_pos + 1]]) as u32;
                    reservoir |= w << held;
                    held += 16;
                    word_pos += 2;
                }
                let unsigned_val = reservoir & mask;
                reservoir >>= width;
                held -= width;
                let signed_val = if (unsigned_val & sign_bit) != 0 {
                    (unsigned_val as i32) - full_range
                } else {
                    unsigned_val as i32
                };
                let val = predict_sample(&mut history[c], order, signed_val);
                if c == 0 {
                    block_buf0[f] = val;
                } else {
                    block_buf1[f] = val;
                }
            }
        }

        for j in 0..MAX_ORDER {
            history[0][j] = block_buf0[owned - 1 - j];
            if ch == 2 {
                history[1][j] = block_buf1[owned - 1 - j];
            }
        }

        let emit_count = owned.min(frames.saturating_sub(out_pos));
        for f in 0..emit_count {
            out_l[out_pos + f] = block_buf0[f] as f32;
            if let Some(ref mut r_buf) = out_r {
                r_buf[out_pos + f] = block_buf1[f] as f32;
            }
        }
        out_pos += emit_count;
    }

    // Vectorized SIMD scaling (i16 -> normalized f32) + [-1.0, 1.0] clamping
    let arch = Arch::new();
    let inv_32768 = 1.0_f32 / 32768.0_f32;
    arch.dispatch(SimdScaleClamp(&mut out_l, inv_32768));
    if let Some(ref mut r_buf) = out_r {
        arch.dispatch(SimdScaleClamp(r_buf, inv_32768));
    }

    let decay_db_per_sec =
        if job.loop_len_frames > 0 && job.decay_raw > 0 && job.decay_raw < NPNO_LADDER_UNITY {
            Some(((NPNO_LADDER_UNITY - job.decay_raw) as f32) * NPNO_DECAY_PER_UNIT)
        } else {
            None
        };

    Ok(NpnoStrokeDecodeResult {
        stroke_index: job.stroke_index,
        channels: ch as u8,
        frames,
        left_base64: f32_slice_to_base64(&out_l),
        right_base64: out_r.as_deref().map(f32_slice_to_base64),
        decay_db_per_sec,
    })
}

pub fn decode_npno_batch_simd(jobs: Vec<NpnoStrokeDecodeJob>) -> Result<Vec<NpnoStrokeDecodeResult>, String> {
    if jobs.len() <= 1 {
        return jobs.iter().map(decode_single_npno_job).collect();
    }

    // Parallel multi-core decode across performance cores + SIMD scaling per thread
    let results: Vec<Result<NpnoStrokeDecodeResult, String>> = std::thread::scope(|s| {
        let handles: Vec<_> = jobs
            .iter()
            .map(|job| s.spawn(move || decode_single_npno_job(job)))
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err("Worker thread panic".to_string())))
            .collect()
    });

    results.into_iter().collect()
}

/* ============================================================================
 * 4. Real-Time Polyphonic SIMD Audio Mixer Benchmark
 * ==========================================================================*/

pub fn run_simd_dsp_benchmark() -> SimdBenchmarkResult {
    let caps = detect_simd_capabilities();
    let arch = Arch::new();
    let voices = 128_usize;
    let frames = 4096_usize;

    let mut mix_l = vec![0.0_f32; frames];
    let mut mix_r = vec![0.0_f32; frames];
    let voice_src: Vec<f32> = (0..frames)
        .map(|i| ((i as f32) * 0.045).sin() * 0.35)
        .collect();

    let t0 = Instant::now();
    for v in 0..voices {
        let gain_l = 0.06 + ((v % 7) as f32) * 0.01;
        let gain_r = 0.06 + (((v + 3) % 7) as f32) * 0.01;
        arch.dispatch(SimdMixAccumulate(&mut mix_l, &voice_src, gain_l));
        arch.dispatch(SimdMixAccumulate(&mut mix_r, &voice_src, gain_r));
    }
    arch.dispatch(SimdSoftLimit(&mut mix_l, 1.08));
    arch.dispatch(SimdSoftLimit(&mut mix_r, 1.08));
    let _energy = arch.dispatch(SimdSumSquares(&mix_l));
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let total_samples = (voices * frames * 2) as f64;
    let throughput_msamples_sec = if elapsed_ms > 0.0 {
        (total_samples / 1_000_000.0) / (elapsed_ms / 1000.0)
    } else {
        0.0
    };

    SimdBenchmarkResult {
        simd_isa: caps.simd_isa,
        simd_width_bits: caps.simd_width_bits,
        cpu_threads: caps.cpu_threads,
        polyphony_voices: voices as u32,
        frames_processed: frames as u32,
        elapsed_ms,
        throughput_msamples_sec,
    }
}
