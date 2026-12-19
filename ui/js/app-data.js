// Shared pure data: QUICK_PROFILES, BUILTIN_SAMPLER_PRESETS, CHAT_SAMPLER_SLIDER_MAP,
// and shared piecewise sampler slider scale helpers.

// Piecewise Min-P slider stops across [0, 1] giving fine precision in the
// heavily used low-probability region:
//   0.000-0.010 in 0.001 steps (11 stops; 0.005 sits at 10% of the track)
//   0.015-0.050 in 0.005 steps (8 stops)
//   0.06 -0.20  in 0.01  steps (15 stops)
//   0.25 -1.00  in 0.05  steps (16 stops)
const MIN_P_SLIDER_STOPS = Object.freeze([
    0, 0.001, 0.002, 0.003, 0.004, 0.005, 0.006, 0.007, 0.008, 0.009, 0.01,
    0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.045, 0.05,
    0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.16, 0.17, 0.18, 0.19, 0.2,
    0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1,
]);

function sliderStopToValue(stops, index) {
    if (!Array.isArray(stops) || stops.length === 0) return NaN;
    const numeric = Number(index);
    if (!Number.isFinite(numeric)) return stops[0];
    const clamped = Math.min(stops.length - 1, Math.max(0, Math.round(numeric)));
    return stops[clamped];
}

function valueToSliderStopIndex(stops, value) {
    if (!Array.isArray(stops) || stops.length === 0) return 0;
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= stops[0]) return 0;
    const last = stops.length - 1;
    if (numeric >= stops[last]) return last;
    for (let i = 0; i < last; i += 1) {
        if (numeric <= stops[i + 1]) {
            const distLow = Math.abs(numeric - stops[i]);
            const distHigh = Math.abs(stops[i + 1] - numeric);
            return distHigh < distLow ? i + 1 : i;
        }
    }
    return last;
}

function formatAdaptiveDecimal(value, minDecimals = 2, maxDecimals = 6) {
    if (!Number.isFinite(value)) return "—";
    const fixed = value.toFixed(maxDecimals);
    const [whole, frac = ""] = fixed.split(".");
    const trimmed = frac.replace(/0+$/, "");
    if (minDecimals <= 0 && !trimmed) return whole;
    return `${whole}.${trimmed.padEnd(minDecimals, "0")}`;
}

const CHAT_SAMPLER_SLIDER_MAP = {
    "chat-slider-temp": { flag: "temperature", decimals: 2, fallback: 0.8 },
    "chat-slider-top-p": { flag: "top_p", decimals: 2, fallback: 0.95 },
    "chat-slider-top-k": { flag: "top_k", decimals: 0, fallback: 40 },
    "chat-slider-min-p": {
        flag: "min_p",
        decimals: 2,
        fallback: 0.05,
        stops: MIN_P_SLIDER_STOPS,
    },
    "chat-slider-repeat": { flag: "repeat_penalty", decimals: 2, fallback: 1.0 },
    "chat-slider-max-tokens": { flag: "n_predict", decimals: 0 },
};

const SAMPLER_PRESET_STORAGE_KEY = "llama_gui_sampler_presets_v1";
const BUILTIN_SAMPLER_PRESETS = {
    Neutral: {
        temperature: 1.0,
        top_k: 0,
        top_p: 1.0,
        min_p: 0,
        top_n_sigma: -1,
        xtc_probability: 0,
        xtc_threshold: 1.0,
        typical_p: 1.0,
        repeat_last_n: 64,
        repeat_penalty: 1.0,
        presence_penalty: 0,
        frequency_penalty: 0,
        dry_multiplier: 0,
        dynatemp_range: 0,
        mirostat: "0",
    },
    Balanced: {
        temperature: 1.0,
        top_k: 0,
        top_p: 0.95,
        min_p: 0.1,
        top_n_sigma: -1,
        xtc_probability: 0,
        xtc_threshold: 1.0,
        typical_p: 1.0,
        repeat_last_n: 64,
        repeat_penalty: 1.03,
        presence_penalty: 0,
        frequency_penalty: 0,
        dry_multiplier: 0,
        dry_base: 1.75,
        dry_allowed_length: 2,
        dynatemp_range: 0,
        dynatemp_exp: 1.0,
        mirostat: "0",
        mirostat_lr: 0.1,
        mirostat_ent: 5,
        seed: -1,
        ignore_eos: false,
    },
    Creative: {
        temperature: 1.0,
        top_k: 100,
        top_p: 0.98,
        min_p: 0,
        repeat_penalty: 1.1,
        repeat_last_n: 64,
    },
    Precise: {
        temperature: 0.3,
        top_k: 25,
        top_p: 0.6,
        min_p: 0,
        repeat_penalty: 1.02,
        repeat_last_n: 64,
    },
};

const QUICK_CONTEXT_PRESETS = ["8192", "16000", "32768", "64000", "128000", "256000"];
const QUICK_PROFILES = Object.fromEntries(
    [64000, 128000, 256000].flatMap(ctx => ["none", "auto"].map(specType => {
        const size = `${ctx / 1000}K`;
        const mode = specType === "auto" ? "Auto" : "Off";
        return [`${size.toLowerCase()}-mtp-${mode.toLowerCase()}`, {
            label: `${size} · MTP ${mode}`,
            summary: `${size} context · MTP ${mode} · Automatic runtime settings. `
                + (specType === "auto" ? "MTP depends on model/build support; draft max uses the llama.cpp default. " : "Speculative decoding disabled. ")
                + "Samplers unchanged.",
            flags: { ctx_size: ctx, spec_type: specType },
        }];
    }))
);
