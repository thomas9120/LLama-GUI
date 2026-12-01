const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const outputCursorSource = fs.readFileSync(path.join(ROOT, "ui", "js", "output-cursor.js"), "utf8");
const flagHelpersSource = fs.readFileSync(path.join(ROOT, "ui", "js", "flags", "helpers.js"), "utf8");
// benchmark-ui borrows flagCore.normalizeModelRelPath so the -m rules stay in one
// place; flag-core takes all its flag data through configure(), so loading it here
// needs no other module.
const flagCoreSource = fs.readFileSync(path.join(ROOT, "ui", "js", "flag-core.js"), "utf8");
const source = fs.readFileSync(path.join(ROOT, "ui", "js", "benchmark-ui.js"), "utf8");

const context = {
    window: {
        LlamaGui: {},
        addEventListener: () => {},
        // Must be set before benchmark-ui.js is evaluated: _testPollOutput is
        // only attached to the namespace when this opt-in flag is present.
        __LLAMA_GUI_TEST_HOOKS__: true,
    },
    document: {
        getElementById: () => null,
        createElement: () => ({
            appendChild: () => {},
            classList: { toggle: () => {}, add: () => {}, remove: () => {} },
        }),
    },
    console: { ...console, debug: () => {} },
    setInterval,
    clearInterval,
};

context.window.window = context.window;
vm.createContext(context);
vm.runInContext(outputCursorSource, context, { filename: "ui/js/output-cursor.js" });
vm.runInContext(flagHelpersSource, context, { filename: "ui/js/flags/helpers.js" });
vm.runInContext(flagCoreSource, context, { filename: "ui/js/flag-core.js" });
vm.runInContext(`window.LlamaGui.flagCore.setModelDirInfo({
    models_dir: "models",
    models_arg_root: "models",
    models_dir_is_default: true,
    models_dir_available: true,
    models_dir_error: "",
})`, context);
vm.runInContext(source, context, { filename: "ui/js/benchmark-ui.js" });

const adapter = context.window.LlamaGui.benchmarkUi;
context.window.LlamaGui.presets = {
    resolvePresetModelName: (model, candidates) => (
        model === "nested.gguf" && candidates.includes("vendor/nested.gguf")
            ? "vendor/nested.gguf"
            : model
    ),
};

const flags = [
    { id: "ctx_size", flag: "-c", type: "int", label: "Context" },
    { id: "gpu_layers", flag: "-ngl", type: "text", label: "GPU Layers" },
    { id: "threads", flag: "-t", type: "int", label: "Threads" },
    { id: "load_mode", flag: "--load-mode", type: "enum", label: "Load Mode" },
    { id: "mmap", flag: "--mmap", false_flag: "--no-mmap", type: "bool", label: "Mmap" },
    { id: "mlock", flag: "--mlock", type: "bool", label: "Mlock" },
    { id: "direct_io", flag: "-dio", type: "bool", label: "Direct I/O" },
    { id: "hf_repo", flag: "-hf", type: "text", label: "HF Repo" },
    { id: "temperature", flag: "--temp", type: "float", label: "Temperature" },
    { id: "port", flag: "--port", type: "int", label: "Port" },
];

function flat(result) {
    return Array.from(adapter.flattenArgs(result.args));
}

{
    const cacheFlags = [
        { id: "cache_type_k", flag: "-ctk", type: "enum" },
        { id: "cache_type_v", flag: "-ctv", type: "enum" },
    ];
    const options = {
        flags: cacheFlags,
        source: { model: "tiny.gguf", flags: { cache_type_k: "f32", cache_type_v: "f32" } },
    };

    for (const { id } of cacheFlags) {
        const result = adapter.buildBenchmarkArgs({
            ...options,
            binaryTag: "b12853",
            source: { ...options.source, flags: { [id]: "f32" } },
        });
        assert.match(result.error, /F32 KV cache.*b12854/);
        assert.ok(!flat(result).includes("f32"));
    }

    for (const binaryTag of ["b12854", "b12855-cuda", "custom", undefined]) {
        const result = adapter.buildBenchmarkArgs({ ...options, binaryTag });
        assert.equal(result.error, null);
        assert.deepEqual(flat(result).slice(2, 6), ["-ctk", "f32", "-ctv", "f32"]);
    }

    const standard = adapter.buildBenchmarkArgs({
        ...options,
        binaryTag: "b12853",
        source: { ...options.source, flags: { cache_type_k: "f16", cache_type_v: "f16" } },
    });
    assert.equal(standard.error, null);
    assert.deepEqual(flat(standard).slice(2, 6), ["-ctk", "f16", "-ctv", "f16"]);

    const perplexity = adapter.buildBenchmarkArgs({
        ...options,
        benchmarkType: "perplexity",
        binaryTag: "b12853",
        promptFile: "test.txt",
        pplCacheTypeK: "f32",
        pplCacheTypeV: "f32",
    });
    assert.equal(perplexity.error, null);
    assert.equal(flat(perplexity).filter(value => value === "f32").length, 2);
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags: [
            { id: "tensor_split", flag: "-ts", type: "text" },
            { id: "device", flag: "-dev", type: "text" },
            { id: "hf_token", flag: "-hft", type: "text", sensitive: true },
        ],
        source: { model: "tiny.gguf", flags: { tensor_split: "3, 1", device: "CUDA0,CUDA1", hf_token: "hf_private" } },
    });
    assert.equal(result.error, null);
    assert.deepEqual(flat(result).slice(2, 8), ["-ts", "3/1", "-dev", "CUDA0/CUDA1", "-hft", "hf_private"]);
    assert.ok(!result.command.includes("hf_private"), "copyable commands must redact HF credentials");
    assert.ok(!JSON.stringify(result.applied).includes("hf_private"), "the settings summary must redact HF credentials");
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: {
            model: "tiny.gguf",
            flags: {
                ctx_size: 4096,
                gpu_layers: "auto",
                threads: 8,
                temperature: 0.4,
                custom_args: "--danger",
            },
        },
        repetitions: 3,
        nPrompt: 256,
        nGen: 64,
        outputFormat: "json",
    });

    assert.equal(result.error, null);
    assert.deepEqual(flat(result), [
        "-m", "models/tiny.gguf",
        "-t", "8",
        "-r", "3",
        "-p", "256",
        "-n", "64",
        "-o", "json",
    ]);
    assert.ok(result.excluded.some((item) => item.label === "Context"));
    assert.ok(result.excluded.some((item) => item.label === "GPU Layers"));
    assert.ok(result.excluded.some((item) => item.label === "Temperature"));
    assert.ok(result.excluded.some((item) => item.label === "Custom Launch Args"));
}

{
    const nested = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "vendor/nested.gguf", flags: {} },
    });
    assert.equal(nested.error, null);
    assert.ok(flat(nested).includes("models/vendor/nested.gguf"));

    const legacyPreset = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { sourceType: "preset", model: "nested.gguf", flags: {} },
        modelCandidates: ["vendor/nested.gguf"],
    });
    assert.equal(legacyPreset.error, null);
    assert.ok(flat(legacyPreset).includes("models/vendor/nested.gguf"));

    const escaped = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "../secret.gguf", flags: {} },
    });
    assert.match(escaped.error, /Invalid model filename/);

    context.customModelDir = {
        models_dir: "/mnt/My Models",
        models_arg_root: "/mnt/My Models",
        models_dir_is_default: false,
        models_dir_available: true,
        models_dir_error: "",
    };
    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(customModelDir)", context);
    const custom = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "vendor/nested.gguf", flags: {} },
    });
    assert.ok(flat(custom).includes("/mnt/My Models/vendor/nested.gguf"));

    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(null)", context);
    const unknown = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "vendor/nested.gguf", flags: {} },
    });
    assert.match(unknown.error, /status is not available/);
    vm.runInContext(`window.LlamaGui.flagCore.setModelDirInfo({
        models_dir: "models",
        models_arg_root: "models",
        models_dir_is_default: true,
        models_dir_available: true,
        models_dir_error: "",
    })`, context);
    delete context.customModelDir;
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: {
            model: "tiny.gguf",
            flags: { load_mode: "dio", mmap: true, direct_io: true },
        },
    });

    const args = flat(result);
    assert.ok(args.includes("--load-mode") && args.includes("dio"));
    assert.ok(!args.includes("-mmp") && !args.includes("-dio"));
}

{
    const textListFlags = [
        { id: "hf_repo", flag: "--item", type: "text_list", label: "Items" },
    ];
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags: textListFlags,
        source: { model: "tiny.gguf", flags: { hf_repo: ["first", "second"] } },
    });
    const args = flat(result);
    assert.equal(args.filter(value => value === "--item").length, 2);
    assert.ok(args.includes("first") && args.includes("second"));
}

{
    const preset = {
        tool: "llama-server",
        model: "preset-model.gguf",
        flags: { ctx_size: 8192, port: 8080 },
    };
    const original = JSON.stringify(preset);
    const normalized = adapter.normalizePresetData(preset);
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: normalized,
    });

    assert.equal(JSON.stringify(preset), original, "preset data should not be mutated");
    assert.ok(flat(result).includes("models/preset-model.gguf"));
    assert.ok(result.excluded.some((item) => item.label === "Context"));
    assert.ok(result.excluded.some((item) => item.label === "Port"));
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "", flags: {} },
    });

    assert.match(result.error, /Select a model/);
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: { hf_repo: "owner/model-GGUF:Q4_K_M", mmap: false, ctx_size: 100000 } },
        promptFile: "eval.txt",
        pplContextSize: 4096,
        pplBatchSize: 2048,
        pplUbatchSize: 512,
        pplThreads: -1,
        pplGpuLayers: "auto",
        pplFlashAttention: "auto",
        pplCacheTypeK: "f16",
        pplCacheTypeV: "f16",
        pplMmap: false,
        chunks: 5,
        pplStride: 64,
        warmup: false,
    });

    assert.equal(result.error, null);
    assert.deepEqual(flat(result), [
        "-m", "models/ppl-model.gguf",
        "-c", "4096",
        "-b", "2048",
        "-ub", "512",
        "-t", "-1",
        "-ngl", "auto",
        "-fa", "auto",
        "-ctk", "f16",
        "-ctv", "f16",
        "--no-mmap",
        "-f", "eval.txt",
        "--chunks", "5",
        "--ppl-stride", "64",
        "--no-warmup",
    ]);
    assert.ok(result.excluded.some((item) => item.label === "Configure/Preset Flags"));
    assert.ok(!flat(result).includes("-hf"));
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: {} },
        promptFile: "wiki.test.raw",
        pplCleanRun: true,
        pplContextSize: 4096,
        pplBatchSize: 2048,
        pplUbatchSize: 512,
        pplThreads: -1,
        pplGpuLayers: "auto",
        pplFlashAttention: "auto",
        pplCacheTypeK: "f16",
        pplCacheTypeV: "f16",
        pplMmap: false,
        chunks: 5,
        pplStride: 0,
        warmup: false,
    });

    assert.equal(result.error, null);
    assert.deepEqual(flat(result), ["-m", "models/ppl-model.gguf", "-f", "wiki.test.raw"]);
    assert.ok(result.excluded.some((item) => item.label === "Perplexity Controls"));
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: {} },
        promptFile: "eval.txt",
        pplMmap: true,
    });

    assert.equal(result.error, null);
    assert.ok(!flat(result).includes("--no-mmap"));
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: {} },
    });

    assert.match(result.error, /prompt\/data file/);
}

{
    const result = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: {} },
        promptFile: "eval.txt",
        pplCleanRun: true,
    });

    assert.equal(result.error, null);
    assert.deepEqual(flat(result), ["-m", "models/ppl-model.gguf", "-f", "eval.txt"]);
}

{
    function element(value = "") {
        return {
            value,
            checked: false,
            type: "text",
            className: "",
            textContent: "",
            classList: { toggle: () => {}, add: () => {}, remove: () => {} },
            appendChild: () => {},
        };
    }

    const elements = {
        "benchmark-ppl-preset": element("clean"),
        "benchmark-ppl-ctx": element("4096"),
        "benchmark-ppl-batch": element("2048"),
        "benchmark-ppl-ubatch": element("512"),
        "benchmark-ppl-threads": element("-1"),
        "benchmark-ppl-gpu-layers": element("auto"),
        "benchmark-ppl-flash-attn": element("auto"),
        "benchmark-ppl-cache-k": element("f16"),
        "benchmark-ppl-cache-v": element("f16"),
        "benchmark-ppl-mmap": { ...element(""), type: "checkbox", checked: false },
        "benchmark-chunks": element("5"),
        "benchmark-ppl-stride": element("0"),
        "benchmark-warmup": { ...element(""), type: "checkbox", checked: false },
    };
    context.document.getElementById = (id) => elements[id] || null;

    assert.equal(adapter.applyPerplexityPreset("llamacpp"), true);
    assert.equal(elements["benchmark-ppl-preset"].value, "llamacpp");
    assert.equal(elements["benchmark-ppl-ctx"].value, "512");
    assert.equal(elements["benchmark-chunks"].value, "-1");
    assert.equal(elements["benchmark-ppl-batch"].value, "2048");
    assert.equal(elements["benchmark-ppl-ubatch"].value, "512");
    assert.equal(elements["benchmark-ppl-threads"].value, "-1");
    assert.equal(elements["benchmark-ppl-gpu-layers"].value, "auto");
    assert.equal(elements["benchmark-ppl-flash-attn"].value, "auto");
    assert.equal(elements["benchmark-ppl-cache-k"].value, "f16");
    assert.equal(elements["benchmark-ppl-cache-v"].value, "f16");
    assert.equal(elements["benchmark-ppl-mmap"].checked, true);
    assert.equal(elements["benchmark-ppl-stride"].value, "0");
    assert.equal(elements["benchmark-warmup"].checked, true);

    assert.equal(adapter.applyPerplexityPreset("gui"), true);
    assert.equal(elements["benchmark-ppl-preset"].value, "gui");
    assert.equal(elements["benchmark-ppl-ctx"].value, "4096");
    assert.equal(elements["benchmark-chunks"].value, "5");
}

{
    // llama.cpp b10875+ removed the legacy load flags from llama-bench and
    // llama-perplexity too, so benchmark commands must translate them into
    // --load-mode values instead of emitting flags the tools would reject.
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10917")`, context);

    const ppl = adapter.buildBenchmarkArgs({
        benchmarkType: "perplexity",
        flags,
        source: { model: "ppl-model.gguf", flags: {} },
        promptFile: "eval.txt",
        pplMmap: false,
    });
    assert.equal(ppl.error, null);
    const pplFlat = flat(ppl);
    assert.ok(!pplFlat.includes("--no-mmap"), "new builds must not emit --no-mmap for perplexity");
    const pplLoadModeIndex = pplFlat.indexOf("--load-mode");
    assert.notEqual(pplLoadModeIndex, -1, "mmap-off must translate to a load mode");
    assert.equal(pplFlat[pplLoadModeIndex + 1], "none");
    assert.ok(ppl.applied.some((item) => item.label === "Memory Mapping"
        && item.value === "Off (--load-mode none)"), "the settings summary must show the translated flag");

    const benchMmapOff = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", mmap: false } },
        defaultFlags: { mmap: false },
    });
    assert.equal(benchMmapOff.error, null);
    assert.ok(!flat(benchMmapOff).includes("-mmp"), "new builds must not emit -mmp");
    assert.ok(flat(benchMmapOff).includes("--load-mode") && flat(benchMmapOff).includes("none"));

    const benchMmapOn = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", mmap: true } },
    });
    assert.equal(benchMmapOn.error, null);
    assert.ok(!flat(benchMmapOn).includes("-mmp"));
    assert.ok(flat(benchMmapOn).includes("--load-mode") && flat(benchMmapOn).includes("mmap"));

    const benchDio = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", direct_io: true } },
    });
    assert.equal(benchDio.error, null);
    assert.ok(!flat(benchDio).includes("-dio"), "new builds must not emit -dio");
    assert.ok(flat(benchDio).includes("--load-mode") && flat(benchDio).includes("dio"));

    const benchDioOff = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", direct_io: false } },
        defaultFlags: { direct_io: false },
    });
    assert.equal(benchDioOff.error, null);
    assert.ok(!flat(benchDioOff).includes("-dio"));
    assert.ok(!flat(benchDioOff).includes("--load-mode"),
        "dio-off is the default load behavior on new builds; nothing may be emitted");

    // An explicit load mode still suppresses the legacy toggles entirely.
    const benchExplicitMode = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "mmap+mlock", mmap: false, direct_io: true } },
    });
    assert.equal(benchExplicitMode.error, null);
    assert.equal(flat(benchExplicitMode).filter((token) => token === "--load-mode").length, 1);
    assert.ok(flat(benchExplicitMode).includes("mmap+mlock"));

    const benchMlockOn = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", mlock: true } },
    });
    assert.equal(benchMlockOn.error, null);
    assert.ok(!flat(benchMlockOn).includes("--mlock"), "new builds must not emit --mlock");
    assert.ok(flat(benchMlockOn).includes("--load-mode") && flat(benchMlockOn).includes("mlock"));

    const mlockFirstFlags = [...flags];
    const mmapIndex = mlockFirstFlags.findIndex((flag) => flag.id === "mmap");
    const mlockIndex = mlockFirstFlags.findIndex((flag) => flag.id === "mlock");
    [mlockFirstFlags[mmapIndex], mlockFirstFlags[mlockIndex]] = [mlockFirstFlags[mlockIndex], mlockFirstFlags[mmapIndex]];
    for (const orderedFlags of [flags, mlockFirstFlags]) {
        const benchMmapMlock = adapter.buildBenchmarkArgs({
            benchmarkType: "bench",
            flags: orderedFlags,
            source: { model: "tiny.gguf", flags: { load_mode: "", mmap: true, mlock: true } },
        });
        assert.equal(benchMmapMlock.error, null);
        assert.equal(flat(benchMmapMlock).filter((token) => token === "--load-mode").length, 1);
        assert.ok(flat(benchMmapMlock).includes("mmap+mlock"),
            "enabled mmap and mlock toggles must preserve the supported combined mode in either flag order");
        assert.ok(!benchMmapMlock.excluded.some((item) => item.label === "Mmap" || item.label === "Mlock"));
    }

    // Incompatible legacy toggles cannot share one --load-mode slot: the loser
    // names the winner instead of a generic exclusion. FLAGS order decides.
    const benchConflict = adapter.buildBenchmarkArgs({
        benchmarkType: "bench",
        flags,
        source: { model: "tiny.gguf", flags: { load_mode: "", mmap: false, direct_io: true } },
    });
    assert.equal(benchConflict.error, null);
    assert.equal(flat(benchConflict).filter((token) => token === "--load-mode").length, 1);
    assert.ok(benchConflict.excluded.some((item) => String(item.reason).includes("--load-mode")),
        "the losing legacy toggle must name the winning --load-mode value");

    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("")`, context);
}

function trackedClassList(initial = []) {
    const values = new Set(initial);
    return {
        toggle(name, force) {
            if (force === undefined ? !values.has(name) : force) values.add(name);
            else values.delete(name);
        },
        add(name) { values.add(name); },
        remove(name) { values.delete(name); },
        contains(name) { return values.has(name); },
    };
}

(async () => {
    const manualModelSelect = {
        value: "",
        children: [],
        appendChild(option) { this.children.push(option); },
    };
    Object.defineProperty(manualModelSelect, "textContent", {
        set() { this.children = []; },
    });
    context.document.getElementById = id => (
        id === "benchmark-manual-model" ? manualModelSelect : null
    );
    adapter.configure({
        fetchJson: async () => { throw new Error("Configured models folder is offline."); },
    });
    await adapter._testLoadModelsForSelect();
    assert.equal(
        manualModelSelect.children[0].textContent,
        "Models unavailable: Configured models folder is offline."
    );

    const runButton = { classList: trackedClassList(["hidden"]) };
    const stopButton = { classList: trackedClassList() };
    context.document.getElementById = id => ({
        "btn-run-benchmark": runButton,
        "btn-stop-benchmark": stopButton,
    })[id] || null;
    let refreshCount = 0;
    adapter.configure({
        fetchJson: async () => ({
            lines: ["replacement server output"],
            next_cursor: 1,
            dropped: false,
            running: true,
            runtime_generation: 2,
            active_process_tool: "llama-server",
        }),
        refreshRuntimeStatusPanels: async () => { refreshCount += 1; },
        processLifecycle: {
            getSnapshot: () => ({ activeRuntime: { generation: 1, tool: "llama-bench" } }),
        },
    });

    await adapter._testPollOutput();

    assert.equal(runButton.classList.contains("hidden"), false);
    assert.equal(stopButton.classList.contains("hidden"), true);
    assert.equal(refreshCount, 1);

    // A transient /api/output failure must not flip the UI to "not running".
    // The benchmark is still going, so the Run button that used to reappear is
    // rejected by the backend with "A process is already running", and the Stop
    // button the user actually needs is gone.
    const liveRun = { classList: trackedClassList(["hidden"]) };
    const liveStop = { classList: trackedClassList() };
    context.document.getElementById = id => ({
        "btn-run-benchmark": liveRun,
        "btn-stop-benchmark": liveStop,
    })[id] || null;
    adapter.configure({
        fetchJson: async () => { throw new Error("network blip"); },
        refreshRuntimeStatusPanels: async () => {},
        processLifecycle: {
            getSnapshot: () => ({ activeRuntime: { generation: 1, tool: "llama-bench" } }),
        },
    });

    for (let i = 0; i < 4; i += 1) {
        await adapter._testPollOutput();
    }
    assert.equal(
        liveRun.classList.contains("hidden"), true,
        "Run must stay hidden while the benchmark is still running"
    );
    assert.equal(
        liveStop.classList.contains("hidden"), false,
        "a transient poll error must leave Stop available"
    );

    // Once we do give up watching, Stop must still be there to end the process.
    await adapter._testPollOutput();
    await adapter._testPollOutput();
    assert.equal(
        liveStop.classList.contains("hidden"), false,
        "Stop must remain available even after polling gives up"
    );

    console.log("benchmark adapter tests passed");
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
