const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { getPackagePaths } = require("./script_order.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const context = {
    window: { LlamaGui: {} },
    console,
};

// The exported speculative helpers must also work without the browser's globals.
{
    const standalone = { window: {} };
    vm.createContext(standalone);
    vm.runInContext(fs.readFileSync(path.join(ROOT, "ui/js/flag-core.js"), "utf8"), standalone);
    const core = standalone.window.LlamaGui.flagCore;
    assert.equal(core.getCombinedSpeculativeType({ ngram_mod: true }), "ngram-mod");
    assert.equal(core.getCombinedSpeculativeType({ ngram_simple: true }), "ngram-simple");
    assert.equal(core.getCombinedSpeculativeType({ ngram_simple: " ngram-simple " }), "ngram-simple");
    assert.equal(core.getCombinedSpeculativeType({ ngram_simple_size_n: 8, ngram_simple_size_m: 16 }), "");
    const normalized = core.normalizeSpeculativeFlagValues({
        spec_type: "draft-mtp,ngram-simple,ngram-simple",
        ngram_simple: " ngram-simple ",
    });
    assert.equal(normalized.ngram_simple, true);
    assert.equal(normalized.spec_type, "draft-mtp");
    assert.equal(core.getCombinedSpeculativeType(normalized), "draft-mtp,ngram-simple");
    const disabled = core.normalizeSpeculativeFlagValues({ spec_type: "ngram-simple", ngram_simple: false });
    assert.equal(disabled.ngram_simple, false);
    assert.equal(core.getCombinedSpeculativeType(disabled), "");
}

context.window.window = context.window;
vm.createContext(context);

for (const file of [
    ...getPackagePaths("js/flags").map((src) => `ui/${src}`),
    "ui/js/flag-core.js",
]) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    vm.runInContext(source, context, { filename: file });
}

vm.runInContext(`
    const flagCore = window.LlamaGui.flagCore;
    flagCore.configure({
        getDefaultFlagValues: getDefaultValues,
        getFlags: () => FLAGS,
        normalizeMultiEnumValue: (value) => Array.isArray(value) ? value : [],
        shouldOmitSpeculativeFlag,
    });
    flagCore.setCurrentToolValue("llama-server");
    flagCore.setModelDirInfo({
        models_dir: "models",
        models_arg_root: "models",
        models_dir_is_default: true,
        models_dir_available: true,
        models_dir_error: "",
    });
    flagCore.replaceFlagValues(getDefaultValues());
`, context);

{
    const templateOptions = vm.runInContext("CHAT_TEMPLATE_PRESET_OPTIONS.map((option) => option.value)", context);
    assert.ok(!templateOptions.includes("__koboldcpp_automatic__"));
}

function flatLaunchArgs() {
    return vm.runInContext("window.LlamaGui.flagCore.getLaunchArgs().args.flat()", context);
}

function launchResult() {
    return vm.runInContext("window.LlamaGui.flagCore.getLaunchArgs()", context);
}

{
    for (const tool of ["llama-server", "llama-cli"]) {
        vm.runInContext(`window.LlamaGui.flagCore.setCurrentToolValue(${JSON.stringify(tool)})`, context);
        assert.ok(!flatLaunchArgs().includes("--moe-cache-cpu-share"));
        for (const share of [0.35, 1, 0, ""]) {
            vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("moe_cache_cpu_share", ${JSON.stringify(share)})`, context);
            const args = flatLaunchArgs();
            const index = args.indexOf("--moe-cache-cpu-share");
            if (share === 0 || share === "") {
                assert.equal(index, -1, "disabled or blank CPU share must be omitted");
            } else {
                assert.notEqual(index, -1);
                assert.equal(args[index + 1], String(share));
            }
        }
        vm.runInContext("window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues())", context);
    }
    vm.runInContext('window.LlamaGui.flagCore.setCurrentToolValue("llama-server")', context);
}

{
    assert.ok(!flatLaunchArgs().includes("--spec-draft-adaptive"));
    vm.runInContext(
        'window.LlamaGui.flagCore.setFlagValue("spec_draft_adaptive", true)',
        context
    );
    assert.ok(flatLaunchArgs().includes("--spec-draft-adaptive"));
    vm.runInContext("window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues())", context);
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue("llama-cli");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("single_turn", true);
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("-st"));
    assert.ok(!args.includes("-cnv"));
    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue("llama-server");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
}

{
    vm.runInContext(
        'window.LlamaGui.flagCore.setFlagValue("mmproj_device", "Vulkan0")',
        context
    );
    const args = flatLaunchArgs();
    const flagIndex = args.indexOf("--mmproj-device");
    assert.equal(args[flagIndex + 1], "Vulkan0");
    vm.runInContext("window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues())", context);
}

{
    let args = flatLaunchArgs();
    assert.ok(!args.includes("--kv-unified-per-slot"), "unset per-slot KV cap should be omitted");

    vm.runInContext(
        'window.LlamaGui.flagCore.setFlagValue("kv_unified_per_slot", 16000)',
        context
    );
    args = flatLaunchArgs();
    const perSlotIndex = args.indexOf("--kv-unified-per-slot");
    assert.notEqual(perSlotIndex, -1);
    assert.equal(args[perSlotIndex + 1], "16000");
    assert.ok(args.includes("-c") && args.includes("64000"), "per-slot cap should preserve total context");

    vm.runInContext(
        'window.LlamaGui.flagCore.setFlagValue("kv_unified", "disabled")',
        context
    );
    args = flatLaunchArgs();
    assert.ok(!args.includes("--kv-unified-per-slot"), "per-slot cap should be inert without unified KV");
    vm.runInContext(
        'window.LlamaGui.flagCore.setFlagValue("kv_unified", "enabled")',
        context
    );
    assert.ok(flatLaunchArgs().includes("--kv-unified-per-slot"), "re-enabling unified KV should restore the cap");

    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue("llama-cli");
    `, context);
    assert.ok(!flatLaunchArgs().includes("--kv-unified-per-slot"), "per-slot KV cap is server-only");
    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue("llama-server");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
}

{
    const recognizedModelArgs = [
        [["-m", "models/local.gguf"]],
        [["--model", "models/local.gguf"]],
        [["-hf", "owner/repo"]],
        [["--hf-repo=owner/repo"]],
        [["-mu", "https://example.test/model.gguf"]],
        [["--model-url", "https://example.test/model.gguf"]],
        ["--model-url=https://example.test/model.gguf?signature=a=b"],
    ];
    for (const args of recognizedModelArgs) {
        context.modelArgs = args;
        assert.equal(
            vm.runInContext("window.LlamaGui.flagCore.hasLaunchModelArg(modelArgs)", context),
            true,
            `expected a recognized model source in ${JSON.stringify(args)}`
        );
    }
    context.modelArgs = ["https://example.test/model.gguf", "--model-url-draft"];
    assert.equal(
        vm.runInContext("window.LlamaGui.flagCore.hasLaunchModelArg(modelArgs)", context),
        false,
        "model URLs and similarly prefixed flags must not count without a recognized model-source flag"
    );
    delete context.modelArgs;
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("api_key", "primary-secret,backup-secret");
    `, context);
    const args = flatLaunchArgs();
    const apiKeyIndex = args.indexOf("--api-key");
    assert.notEqual(apiKeyIndex, -1, "configured API key should be emitted for llama-server");
    assert.equal(args[apiKeyIndex + 1], "primary-secret,backup-secret");

    const redacted = vm.runInContext(
        "window.LlamaGui.flagCore.redactSensitiveTokens(['--api-key', 'primary-secret', '--api-key=backup-secret', '-hft', 'hf-secret', '--hf-token=hf-secret'])",
        context
    );
    assert.deepEqual(Array.from(redacted), ["--api-key", "<redacted>", "--api-key=<redacted>", "-hft", "<redacted>", "--hf-token=<redacted>"]);
    vm.runInContext("window.LlamaGui.flagCore.setFlagValue('api_key', undefined)", context);
}

{
    const args = flatLaunchArgs();
    assert.equal(
        vm.runInContext("window.LlamaGui.flagCore.getFlagValues().mmap", context),
        false,
        "legacy mmap control should be disabled by default"
    );
    assert.ok(args.includes("--load-mode") && args.includes("auto"), "default launch args should use auto load mode");
    assert.ok(!args.includes("--mmap") && !args.includes("--no-mmap"), "default launch args should not use legacy mmap flags");
    assert.ok(args.includes("--jinja"), "default launch args should reflect llama.cpp's enabled Jinja default");
    assert.ok(!args.includes("--no-jinja"), "default launch args should not disable Jinja");
    const timeoutIndex = args.indexOf("-to");
    assert.notEqual(timeoutIndex, -1, "default launch args should include server timeout");
    assert.equal(args[timeoutIndex + 1], "3600");
    for (const flag of [
        "--dry-base",
        "--dry-allowed-length",
        "--dry-penalty-last-n",
        "--dry-sequence-breaker",
        "--dynatemp-exp",
        "--xtc-probability",
        "--xtc-threshold",
        "--image-min-tokens",
        "--image-max-tokens",
        "--mirostat",
        "--mirostat-lr",
        "--mirostat-ent",
        "--mtmd-batch-max-tokens",
        "--reasoning-format",
        "--lazy-mode",
    ]) {
        assert.ok(!args.includes(flag), `default launch args should omit ${flag}`);
    }
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("fit", "off");
    `, context);
    let args = flatLaunchArgs();
    const fitIndex = args.indexOf("-fit");
    assert.notEqual(fitIndex, -1);
    assert.equal(args[fitIndex + 1], "off");
    assert.ok(!args.includes("-fitt"), "disabled auto-fit should omit its target margin");
    assert.ok(!args.includes("-fitc"), "disabled auto-fit should omit its context floor");

    vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("fit", "on")`, context);
    args = flatLaunchArgs();
    assert.ok(args.includes("-fitt"), "re-enabled auto-fit should restore its target margin");
    assert.ok(args.includes("-fitc"), "re-enabled auto-fit should restore its context floor");
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            dry_multiplier: 0.8,
            dry_penalty_last_n: 2048,
            dry_sequence_breakers: ["—", "##"],
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--dry-penalty-last-n") && args.includes("2048"));
    assert.equal(args.filter(value => value === "--dry-sequence-breaker").length, 2);
    assert.ok(args.includes("—") && args.includes("##"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("dry_sequence_breakers", ["none"]);
    `, context);
    let args = flatLaunchArgs();
    assert.ok(args.includes("--dry-sequence-breaker") && args.includes("none"));

    vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("dry_sequence_breakers", undefined)`, context);
    args = flatLaunchArgs();
    assert.ok(!args.includes("--dry-sequence-breaker"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
    let args = flatLaunchArgs();
    let loadModeIndex = args.indexOf("--load-mode");
    assert.notEqual(loadModeIndex, -1);
    assert.equal(args[loadModeIndex + 1], "auto");

    vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("load_mode", "mmap+mlock")`, context);
    args = flatLaunchArgs();
    loadModeIndex = args.indexOf("--load-mode");
    assert.equal(args[loadModeIndex + 1], "mmap+mlock");

    vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("load_mode", "dio")`, context);
    args = flatLaunchArgs();
    assert.ok(args.includes("--load-mode") && args.includes("dio"));
    assert.ok(!args.includes("--mmap") && !args.includes("--no-mmap"));
    assert.ok(!args.includes("--mlock") && !args.includes("-dio"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("tools", ["get_datetime", "get_info"]);
    `, context);
    const result = launchResult();
    const args = Array.from(result.args).flat().map(String);
    const toolsIndex = args.indexOf("--tools");
    assert.notEqual(toolsIndex, -1);
    assert.equal(args[toolsIndex + 1], "get_info");
    assert.ok(Array.from(result.warnings).some((warning) => warning.includes('get_datetime')));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("tensor_read_lazy", "on");
    `, context);
    let args = flatLaunchArgs();
    let flagIndex = args.indexOf("--lazy-mode");
    assert.notEqual(flagIndex, -1);
    assert.equal(args[flagIndex + 1], "on");

    vm.runInContext(`window.LlamaGui.flagCore.setFlagValue("tensor_read_lazy", "off")`, context);
    args = flatLaunchArgs();
    flagIndex = args.indexOf("--lazy-mode");
    assert.notEqual(flagIndex, -1);
    assert.equal(args[flagIndex + 1], "off");
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        const external = ["first"];
        window.LlamaGui.flagCore.setFlagValue("dry_sequence_breakers", external);
        external.push("mutated-outside");
        this.__isolatedBreakers = window.LlamaGui.flagCore.getFlagValues().dry_sequence_breakers;
    `, context);
    const isolated = vm.runInContext("Array.from(this.__isolatedBreakers)", context);
    assert.deepEqual(Array.from(isolated), ["first"]);
}

{
    vm.runInContext(`
        const firstDefaults = getDefaultValues();
        firstDefaults.dry_sequence_breakers.push("mutated-default");
        this.__freshDefaultBreakers = getDefaultValues().dry_sequence_breakers;
    `, context);
    const freshDefaults = vm.runInContext("Array.from(this.__freshDefaultBreakers)", context);
    assert.deepEqual(Array.from(freshDefaults), []);
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            xtc_probability: 0,
            xtc_threshold: 1.0,
            mirostat: "0",
            mirostat_lr: 0.1,
            mirostat_ent: 5,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(!args.includes("--xtc-probability"), "disabled XTC probability should be omitted");
    assert.ok(!args.includes("--xtc-threshold"), "disabled XTC threshold should be omitted");
    assert.ok(!args.includes("--mirostat"), "disabled Mirostat should be omitted");
    assert.ok(!args.includes("--mirostat-lr"), "Mirostat LR should be omitted when Mirostat is disabled");
    assert.ok(!args.includes("--mirostat-ent"), "Mirostat entropy should be omitted when Mirostat is disabled");
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("custom_args", "--temp 0.5");
    `, context);
    assert.deepEqual(
        Array.from(launchResult().warnings),
        ["Custom launch args duplicate UI-managed flags: --temp"]
    );

    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("custom_args", "--temp=0.5");
    `, context);
    assert.deepEqual(
        Array.from(launchResult().warnings),
        ["Custom launch args duplicate UI-managed flags: --temp"]
    );
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            mmproj_url: "https://example.com/mmproj.gguf",
            mtmd_batch_max_tokens: 2048,
            op_offload: false,
            sampler_seq: "edskypmxt",
            reasoning_format: "none",
            reasoning_budget_message: "Reasoning budget exhausted.",
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--mmproj-url") && args.includes("https://example.com/mmproj.gguf"));
    assert.ok(args.includes("--mtmd-batch-max-tokens") && args.includes("2048"));
    assert.ok(args.includes("--no-op-offload"));
    assert.ok(args.includes("--sampler-seq") && args.includes("edskypmxt"));
    assert.ok(args.includes("--reasoning-format") && args.includes("none"));
    assert.ok(args.includes("--reasoning-budget-message") && args.includes("Reasoning budget exhausted."));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            dry_multiplier: 0.8,
            dynatemp_range: 0.5,
            xtc_probability: 0.1,
            mirostat: "2",
            mirostat_lr: 0.2,
            mirostat_ent: 6,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--dry-multiplier") && args.includes("0.8"));
    assert.ok(args.includes("--dynatemp-range") && args.includes("0.5"));
    assert.ok(args.includes("--xtc-probability") && args.includes("0.1"));
    assert.ok(args.includes("--mirostat") && args.includes("2"));
    assert.ok(args.includes("--mirostat-lr") && args.includes("0.2"));
    assert.ok(args.includes("--mirostat-ent") && args.includes("6"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            image_min_tokens: 256,
            image_max_tokens: 1024,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--image-min-tokens") && args.includes("256"));
    assert.ok(args.includes("--image-max-tokens") && args.includes("1024"));
    assert.ok(!args.includes("--image-min-token"), "singular image min token flag should not be emitted");
    assert.ok(!args.includes("--image-max-token"), "singular image max token flag should not be emitted");
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
    let args = flatLaunchArgs();
    assert.ok(!args.includes("--reasoning-preserve"), "preserve reasoning default should be omitted");

    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("reasoning_preserve", true);
    `, context);
    args = flatLaunchArgs();
    assert.ok(args.includes("--reasoning-preserve"), "enabled preserve reasoning should emit upstream flag");
    assert.ok(!args.includes("--chat-template-kwargs"), "preserve reasoning should not use legacy template kwargs");
}

{
    const core = context.window.LlamaGui.flagCore;
    for (const [value, mode, expected] of [
        [undefined, "auto", []], [null, "auto", []], ["", "auto", []],
        [false, "auto", []], [true, "enabled", ["--reasoning-preserve"]],
        ["auto", "auto", []], ["enabled", "enabled", ["--reasoning-preserve"]],
        ["disabled", "disabled", ["--no-reasoning-preserve"]],
    ]) {
        const flags = value === undefined ? {} : { reasoning_preserve: value };
        const original = JSON.stringify(flags);
        assert.equal(core.buildEffectiveFlagValues(flags).reasoning_preserve, mode);
        core.applyFlagValues(flags);
        assert.equal(core.getFlagValues().reasoning_preserve, mode);
        if (value !== undefined) {
            core.replaceFlagValues(flags);
            assert.equal(core.getFlagValues().reasoning_preserve, mode);
            core.setFlagValue("reasoning_preserve", value);
            assert.equal(core.getFlagValues().reasoning_preserve, mode);
        }
        for (const tool of ["llama-server", "llama-cli"]) {
            const result = core.buildLaunchArgs({ tool, flags });
            assert.equal(result.error, null);
            assert.deepEqual(Array.from(result.args.flat()), expected, `${tool}: ${JSON.stringify(value)}`);
        }
        const comparison = core.compareLaunchSettings({
            tool: "llama-server", launch_settings: { flags: { reasoning_preserve: value } },
        });
        assert.equal(comparison.changes.length, 0, "legacy runtime values compare with their migrated mode");
        assert.equal(JSON.stringify(flags), original, "normalization must not mutate its input");
    }
    core.setFlagValue("reasoning_preserve", "disabled");
    assert.equal(core.compareLaunchSettings({
        tool: "llama-server", launch_settings: { flags: { reasoning_preserve: false } },
    }).changes.length, 1, "explicit Disabled differs from the legacy unchecked state");
    const invalid = core.buildLaunchArgs({ tool: "llama-server", flags: { reasoning_preserve: "invalid" } });
    assert.equal(invalid.args.length, 0);
    assert.equal(invalid.warnings.length, 1);
}

{
    // Legacy binaries (pre-b10434 installs, custom backends, unknown tags)
    // keep the single merged --chat-template-kwargs object.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("b10375");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
    let args = flatLaunchArgs();
    assert.ok(!args.includes("--chat-template-kwargs"), "Auto effort should leave the template default unchanged");
    assert.ok(!args.includes("--reasoning-effort"), "Auto effort must not emit the native flag");

    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("preserve_thinking", true);
    `, context);
    args = flatLaunchArgs();
    assert.equal(args.filter((arg) => arg === "--chat-template-kwargs").length, 1);
    assert.ok(args.includes('{"preserve_thinking":true}'));

    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            chat_template_reasoning_effort: "high",
            preserve_thinking: false,
        });
    `, context);
    args = flatLaunchArgs();
    assert.equal(args.filter((arg) => arg === "--chat-template-kwargs").length, 1);
    assert.ok(args.includes('{"reasoning_effort":"high"}'));

    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            chat_template_reasoning_effort: "xhigh",
            preserve_thinking: true,
        });
    `, context);
    args = flatLaunchArgs();
    assert.equal(args.filter((arg) => arg === "--chat-template-kwargs").length, 1);
    assert.ok(args.includes('{"preserve_thinking":true,"reasoning_effort":"xhigh"}'));

    // Non-release tags stay on the legacy path too.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("custom");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("chat_template_reasoning_effort", "medium");
    `, context);
    args = flatLaunchArgs();
    assert.ok(args.includes('{"reasoning_effort":"medium"}'), "custom backend keeps the kwargs fallback");
    assert.ok(!args.includes("--reasoning-effort"));
}

{
    // llama.cpp b10434+ gets the native --reasoning-effort launch flag, and
    // Preserve Thinking returns to its own --chat-template-kwargs object.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("b10502");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
    let args = flatLaunchArgs();
    assert.ok(!args.includes("--reasoning-effort"), "Auto effort omits the native flag");
    assert.ok(!args.includes("--chat-template-kwargs"), "Auto effort emits no template kwargs");

    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("chat_template_reasoning_effort", "high");
    `, context);
    args = flatLaunchArgs();
    assert.ok(args.includes("--reasoning-effort"), "native flag emitted on current builds");
    assert.ok(args.includes("high"));
    assert.ok(!args.includes("--chat-template-kwargs"));

    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            chat_template_reasoning_effort: "xhigh",
            preserve_thinking: true,
        });
    `, context);
    args = flatLaunchArgs();
    assert.ok(args.includes("--reasoning-effort") && args.includes("xhigh"));
    assert.equal(args.filter((arg) => arg === "--chat-template-kwargs").length, 1);
    assert.ok(args.includes('{"preserve_thinking":true}'), "preserve thinking keeps its own kwargs object");

    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({
            chat_template_reasoning_effort: "auto",
            preserve_thinking: true,
        });
    `, context);
    args = flatLaunchArgs();
    assert.ok(!args.includes("--reasoning-effort"));
    assert.equal(args.filter((arg) => arg === "--chat-template-kwargs").length, 1);
    assert.ok(args.includes('{"preserve_thinking":true}'));

    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
}

{
    // Recovery removes the same managed argument on both emission paths.
    for (const tag of ["custom", "b12489"]) {
        const result = vm.runInContext(`
            window.LlamaGui.flagCore.setBinaryTag(${JSON.stringify(tag)});
            window.LlamaGui.flagCore.buildLaunchArgs({
                tool: "llama-server",
                flags: { preserve_thinking: true, chat_template_reasoning_effort: "minimal" },
            });
        `, context);
        assert.deepEqual(Array.from(result.autoReasoningArgs.flat()), ["--chat-template-kwargs", '{"preserve_thinking":true}']);
    }
    const customOverride = vm.runInContext(`
        window.LlamaGui.flagCore.buildLaunchArgs({
            tool: "llama-server",
            flags: { chat_template_reasoning_effort: "minimal", custom_args: "--reasoning-effort=high" },
        });
    `, context);
    assert.equal(customOverride.autoReasoningArgs, undefined, "recovery must leave competing custom overrides alone");
    const jinjaDisabled = vm.runInContext(`
        window.LlamaGui.flagCore.buildLaunchArgs({
            tool: "llama-server",
            flags: { jinja: false, chat_template_reasoning_effort: "minimal" },
        });
    `, context);
    assert.equal(jinjaDisabled.autoReasoningArgs, undefined);
    vm.runInContext('window.LlamaGui.flagCore.setBinaryTag("b10502")', context);
}

{
    // llama.cpp b10875+ removed --mmap/--no-mmap, --mlock, and
    // -dio/--direct-io/--no-direct-io from llama-server/llama-cli (PR #28334).
    // Legacy controls stay for older builds; new builds get a warn-only hint.
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), false);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10874")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), false);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10875")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), true);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("custom")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), false);
    // Suffixed build tags (variant suffixes) must still gate on the number.
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10875-cuda")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), true);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10917 (vulkan)")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), true);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("b10874-cuda")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), false);
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("custom")`, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.supportsLoadModeOnly()", context), false);

    // Old builds stay silent on the legacy path.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("b10874");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({ load_mode: "", mlock: true });
    `, context);
    let legacyResult = launchResult();
    let legacyFlat = Array.from(legacyResult.args).flat().map(String);
    assert.ok(legacyFlat.includes("--mlock"), "legacy mlock must still emit on old builds");
    assert.equal(legacyResult.warnings.length, 0, "old builds must not warn about legacy load flags");

    // New builds stay silent on the default auto path.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("b10875");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
    legacyResult = launchResult();
    legacyFlat = Array.from(legacyResult.args).flat().map(String);
    assert.ok(legacyFlat.includes("--load-mode") && legacyFlat.includes("auto"));
    assert.ok(!legacyFlat.includes("--mlock") && !legacyFlat.includes("--mmap"));
    assert.equal(legacyResult.warnings.filter((w) => String(w).includes("b10875")).length, 0);

    // New builds warn (but still emit) on the legacy path.
    vm.runInContext(`
        window.LlamaGui.flagCore.setMultipleFlagValues({ load_mode: "", mlock: true });
    `, context);
    legacyResult = launchResult();
    legacyFlat = Array.from(legacyResult.args).flat().map(String);
    assert.ok(legacyFlat.includes("--mlock"), "legacy mlock must still emit so old presets round-trip");
    assert.ok(legacyResult.warnings.some((w) => String(w).includes("b10875")), "new builds must warn about legacy load flags");

    // Custom backends and unknown tags stay silent like the reasoning gate.
    vm.runInContext(`window.LlamaGui.flagCore.setBinaryTag("custom")`, context);
    legacyResult = launchResult();
    assert.equal(legacyResult.warnings.filter((w) => String(w).includes("b10875")).length, 0);

    // Custom args with removed spellings warn on new builds.
    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("b10875");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("custom_args", "--no-mmap");
    `, context);
    legacyResult = launchResult();
    assert.ok(legacyResult.warnings.some((w) => String(w).includes("b10875")), "custom legacy spellings must warn on new builds");

    vm.runInContext(`
        window.LlamaGui.flagCore.setFlagValue("custom_args", "-ndio");
    `, context);
    legacyResult = launchResult();
    assert.ok(legacyResult.warnings.some((w) => String(w).includes("b10875")), "custom -ndio spellings must warn on new builds");

    vm.runInContext(`
        window.LlamaGui.flagCore.setBinaryTag("");
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
    `, context);
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            spec_type: "draft-eagle3",
            draft_max: 8,
            gpu_layers_draft: "auto",
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--spec-type") && args.includes("draft-eagle3"));
    assert.ok(args.includes("--spec-draft-n-max") && args.includes("8"));
    assert.ok(args.includes("--spec-draft-ngl") && args.includes("auto"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            spec_type: "draft-dflash",
            draft_max: 15,
            flash_attn: "on",
            jinja: true,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--spec-type") && args.includes("draft-dflash"));
    assert.ok(args.includes("--spec-draft-n-max") && args.includes("15"));
    assert.ok(args.includes("-fa") && args.includes("on"));
    assert.ok(args.includes("--jinja"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            spec_type: "draft-dspark",
            draft_max: 7,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--spec-type") && args.includes("draft-dspark"));
    assert.ok(args.includes("--spec-draft-n-max") && args.includes("7"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            spec_type: "draft-dfly",
            draft_max: 5,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--spec-type") && args.includes("draft-dfly"));
    assert.ok(args.includes("--spec-draft-n-max") && args.includes("5"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            spec_type: "draft-eagle3",
            ngram_mod: true,
            ngram_simple: true,
            ngram_mod_n_match: 24,
            ngram_mod_n_min: 48,
            ngram_mod_n_max: 64,
            ngram_map_k4v: true,
            ngram_map_k4v_size_n: 12,
            ngram_map_k4v_size_m: 48,
            ngram_map_k4v_min_hits: 1,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.equal(args.filter((arg) => arg === "--spec-type").length, 1);
    assert.ok(
        args.includes("draft-eagle3,ngram-mod,ngram-map-k4v,ngram-simple"),
        "draft and ngram methods must share one --spec-type value"
    );
    assert.ok(args.includes("--spec-ngram-mod-n-match") && args.includes("24"));
    assert.ok(args.includes("--spec-ngram-mod-n-min") && args.includes("48"));
    assert.ok(args.includes("--spec-ngram-mod-n-max") && args.includes("64"));
    assert.ok(args.includes("--spec-ngram-map-k4v-size-n") && args.includes("12"));
    assert.ok(args.includes("--spec-ngram-map-k4v-size-m") && args.includes("48"));
    assert.ok(args.includes("--spec-ngram-map-k4v-min-hits") && args.includes("1"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            ngram_mod: true,
            ngram_mod_n_match: 12,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.equal(args.filter((arg) => arg === "--spec-type").length, 1);
    assert.ok(args.includes("ngram-mod"), "ngram-only speculation must emit ngram-mod");
    assert.ok(args.includes("--spec-ngram-mod-n-match") && args.includes("12"));
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            ngram_simple: false,
            ngram_simple_size_n: 8,
            ngram_simple_size_m: 16,
            ngram_mod: false,
            ngram_mod_n_match: 12,
            ngram_mod_n_min: 48,
            ngram_mod_n_max: 64,
            ngram_map_k4v: false,
            ngram_map_k4v_size_n: 12,
            ngram_map_k4v_size_m: 48,
            ngram_map_k4v_min_hits: 1,
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(!args.includes("--spec-type"), "disabled ngram-mod must not emit --spec-type");
    for (const flag of [
        "--spec-ngram-simple-size-n",
        "--spec-ngram-simple-size-m",
        "--spec-ngram-mod-n-match",
        "--spec-ngram-mod-n-min",
        "--spec-ngram-mod-n-max",
        "--spec-ngram-map-k4v-size-n",
        "--spec-ngram-map-k4v-size-m",
        "--spec-ngram-map-k4v-min-hits",
    ]) {
        assert.ok(!args.includes(flag), `${flag} must be inert while its ngram mode is disabled`);
    }
}

for (const tool of ["llama-server", "llama-cli"]) {
    for (const specType of ["auto", "none", "ngram-simple", "draft-mtp", "draft-simple"]) {
        for (const size of [undefined, 0, 8]) {
            vm.runInContext(`window.LlamaGui.flagCore.setCurrentToolValue(${JSON.stringify(tool)});
                window.LlamaGui.flagCore.applyFlagValues({ spec_type: ${JSON.stringify(specType)},
                    draft_ubatch_size: ${JSON.stringify(size)} });`, context);
            const args = Array.from(flatLaunchArgs());
            const index = args.indexOf("--spec-draft-n-ubatch");
            const expected = size !== undefined && ["draft-mtp", "draft-simple"].includes(specType);
            assert.equal(index >= 0, expected, `${tool}: draft batch ${size} with ${specType}`);
            if (expected) assert.equal(args[index + 1], String(size));
        }
    }
}

for (const tool of ["llama-server", "llama-cli"]) {
    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue(${JSON.stringify(tool)});
        window.LlamaGui.flagCore.applyFlagValues({});
    `, context);
    assert.equal(vm.runInContext("window.LlamaGui.flagCore.getFlagValues().spec_type", context), "auto");
    assert.ok(!flatLaunchArgs().includes("--spec-type"), "Auto leaves type detection to llama.cpp");
    vm.runInContext('window.LlamaGui.flagCore.setFlagValue("spec_type", "draft-mtp")', context);
    assert.ok(!flatLaunchArgs().includes("--spec-draft-sampling"), "greedy default must remain compatible with older builds");
    vm.runInContext('window.LlamaGui.flagCore.setFlagValue("draft_sampling", "probabilistic")', context);
    const samplingArgs = Array.from(flatLaunchArgs());
    assert.equal(samplingArgs[samplingArgs.indexOf("--spec-draft-sampling") + 1], "probabilistic");
    vm.runInContext(`window.LlamaGui.flagCore.applyFlagValues({
        spec_type: "none", model_draft: "draft.gguf", hf_repo_draft: "org/draft",
        draft_sampling: "probabilistic",
        draft_max: 8, draft_min: 2, draft_ubatch_size: 8, draft_p_min: 0.5, draft_p_split: 0.1,
        gpu_layers_draft: "all", draft_device: "CUDA0",
        draft_cache_type_k: "q8_0", draft_cache_type_v: "q8_0",
        ngram_simple: true, ngram_mod: true, ngram_map_k4v: true,
        ngram_simple_size_n: 8, ngram_simple_size_m: 16,
        ngram_mod_n_match: 12, ngram_mod_n_min: 24, ngram_mod_n_max: 48,
        ngram_map_k4v_size_n: 8, ngram_map_k4v_size_m: 16, ngram_map_k4v_min_hits: 2,
        ctx_size_draft: 2048, spec_draft_adaptive: true, temperature: 0.42,
    })`, context);
    let args = Array.from(flatLaunchArgs());
    assert.deepEqual(args.filter(arg => arg.startsWith("--spec-")), ["--spec-type"]);
    assert.equal(args[args.indexOf("--spec-type") + 1], "none");
    for (const flag of ["-md", "-hfd", "-devd", "-ctkd", "-ctvd", "-cd"]) {
        assert.ok(!args.includes(flag), `${flag} must be omitted when speculation is disabled`);
    }
    assert.equal(args[args.indexOf("--temp") + 1], "0.42", "unrelated flags remain active");
    assert.equal(vm.runInContext("isSpeculativeDecodingEnabled(window.LlamaGui.flagCore.getFlagValues())", context), false);
    vm.runInContext('window.LlamaGui.flagCore.setFlagValue("spec_type", "auto")', context);
    args = Array.from(flatLaunchArgs());
    assert.equal(args[args.indexOf("--spec-type") + 1], "ngram-mod,ngram-map-k4v,ngram-simple");
    assert.equal(args[args.indexOf("-md") + 1], "draft.gguf", "switching back restores saved draft arguments");
    assert.equal(args[args.indexOf("--spec-draft-sampling") + 1], "probabilistic", "switching back restores draft sampling");
    assert.equal(args[args.indexOf("--spec-draft-n-ubatch") + 1], "8", "switching back restores the draft batch size");
    vm.runInContext(`window.LlamaGui.flagCore.setMultipleFlagValues({
        ngram_simple: false, ngram_mod: false, ngram_map_k4v: false,
    })`, context);
    args = Array.from(flatLaunchArgs());
    assert.ok(!args.includes("--spec-type"), "Auto with a draft model omits the type argument");
    assert.ok(args.includes("-md") && args.includes("-hfd"));
    vm.runInContext('window.LlamaGui.flagCore.applyFlagValues({ spec_type: "none" })', context);
    args = Array.from(flatLaunchArgs());
    assert.equal(args[args.indexOf("--spec-type") + 1], "none", "None emits even without draft settings");
}

for (const tool of ["llama-server", "llama-cli"]) {
    vm.runInContext(`
        window.LlamaGui.flagCore.setCurrentToolValue(${JSON.stringify(tool)});
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("ngram_simple", true);
    `, context);
    let args = flatLaunchArgs();
    assert.equal(args.filter(arg => arg === "--spec-type").length, 1);
    assert.equal(args[args.indexOf("--spec-type") + 1], "ngram-simple");
    assert.ok(!args.includes("--spec-ngram-simple-size-n"), "blank match size uses the binary default");
    assert.ok(!args.includes("--spec-ngram-simple-size-m"), "blank draft size uses the binary default");
    assert.ok(!args.includes("--spec-draft-n-max"), "Simple does not need draft-model tuning");
    vm.runInContext(`window.LlamaGui.flagCore.setMultipleFlagValues({
        ngram_simple_size_n: 8, ngram_simple_size_m: 16,
    })`, context);
    args = flatLaunchArgs();
    assert.equal(args[args.indexOf("--spec-ngram-simple-size-n") + 1], "8");
    assert.equal(args[args.indexOf("--spec-ngram-simple-size-m") + 1], "16");
    vm.runInContext(`window.LlamaGui.flagCore.setMultipleFlagValues({
        ngram_simple: false, ngram_mod: true,
    })`, context);
    args = flatLaunchArgs();
    assert.equal(args[args.indexOf("--spec-type") + 1], "ngram-mod");
    assert.ok(!args.includes("--spec-ngram-simple-size-n"), "Simple tuning stays inert even with another speculator active");
    assert.ok(!args.includes("--spec-ngram-simple-size-m"));
    vm.runInContext('window.LlamaGui.flagCore.setFlagValue("ngram_simple", true)', context);
    args = flatLaunchArgs();
    assert.equal(args[args.indexOf("--spec-ngram-simple-size-n") + 1], "8", "toggling preserves match size");
    assert.equal(args[args.indexOf("--spec-ngram-simple-size-m") + 1], "16", "toggling preserves draft size");
    assert.equal(args[args.indexOf("--spec-type") + 1], "ngram-mod,ngram-simple", "upstream permits Simple plus Mod");
}
vm.runInContext('window.LlamaGui.flagCore.setCurrentToolValue("llama-server")', context);

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setSelectedModelValue("live-a.gguf");
        window.LlamaGui.flagCore.setFlagValue("temperature", 0.11);
    `, context);
    const pendingBefore = vm.runInContext(`JSON.stringify({
        tool: window.LlamaGui.flagCore.getCurrentTool(),
        model: window.LlamaGui.flagCore.getSelectedModel(),
        flags: window.LlamaGui.flagCore.getFlagValues(),
    })`, context);
    const target = vm.runInContext(`(() => {
        const core = window.LlamaGui.flagCore;
        const flags = core.buildEffectiveFlagValues({
            temperature: 0.42,
            custom_args: "--parallel 2",
        });
        return core.buildLaunchArgs({
            tool: "llama-server",
            model: "target-b.gguf",
            flags,
        });
    })()`, context);
    const targetArgs = Array.from(target.args).flat().map(String);
    assert.ok(targetArgs.includes("models/target-b.gguf"));
    assert.ok(targetArgs.includes("0.42"));
    assert.ok(targetArgs.includes("--parallel") && targetArgs.includes("2"));
    assert.ok(targetArgs.includes("-to") && targetArgs.includes("3600"), "effective target flags should include defaults");
    assert.equal(target.error, null);
    const pendingAfter = vm.runInContext(`JSON.stringify({
        tool: window.LlamaGui.flagCore.getCurrentTool(),
        model: window.LlamaGui.flagCore.getSelectedModel(),
        flags: window.LlamaGui.flagCore.getFlagValues(),
    })`, context);
    assert.equal(pendingAfter, pendingBefore, "explicit target argument generation must not mutate pending state");

    const liveArgs = flatLaunchArgs();
    assert.ok(liveArgs.includes("models/live-a.gguf"));
    assert.ok(liveArgs.includes("0.11"));
    assert.ok(!liveArgs.includes("models/target-b.gguf"));
}

{
    const pendingBefore = vm.runInContext(
        "JSON.stringify(window.LlamaGui.flagCore.getFlagValues())",
        context
    );
    const invalid = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "target-b.gguf",
        flags: { custom_args: "--flag 'unterminated" },
    })`, context);
    assert.match(invalid.error, /unmatched single quote/);
    assert.equal(
        vm.runInContext("JSON.stringify(window.LlamaGui.flagCore.getFlagValues())", context),
        pendingBefore,
        "invalid target args must not mutate pending state"
    );

    const unsupported = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-bench",
        model: "target-b.gguf",
        flags: {},
    })`, context);
    assert.match(unsupported.error, /Unsupported/);
}

{
    const nested = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "vendor/nested.gguf",
        flags: {},
    })`, context);
    assert.equal(nested.error, null);
    const nestedFlat = nested.args.flat().map(String);
    assert.ok(nestedFlat.includes("-m"));
    assert.ok(nestedFlat.includes("models/vendor/nested.gguf"));

    const escaped = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "../secret.gguf",
        flags: {},
    })`, context);
    assert.match(escaped.error, /Invalid model filename/);

    const absolute = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "/tmp/model.gguf",
        flags: {},
    })`, context);
    assert.match(absolute.error, /Invalid model filename/);

    const windowsAbsolute = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "C:/models/model.gguf",
        flags: {},
    })`, context);
    assert.match(windowsAbsolute.error, /Invalid model filename/);

    context.customModelDir = {
        models_dir: String.raw`D:\My Models`,
        models_arg_root: String.raw`D:\My Models`,
        models_dir_is_default: false,
        models_dir_available: true,
        models_dir_error: "",
    };
    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(customModelDir)", context);
    const custom = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "vendor/nested.gguf",
        flags: {},
    })`, context);
    assert.ok(custom.args.flat().includes(String.raw`D:\My Models/vendor/nested.gguf`));

    context.customModelDir = {
        ...context.customModelDir,
        models_dir: String.raw`\\server\models`,
        models_arg_root: String.raw`\\server\models`,
    };
    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(customModelDir)", context);
    const unc = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "vendor/nested.gguf",
        flags: {},
    })`, context);
    assert.ok(unc.args.flat().includes(String.raw`\\server\models/vendor/nested.gguf`));

    context.unavailableModelDir = {
        models_dir: String.raw`D:\Offline Models`,
        models_arg_root: "",
        models_dir_is_default: false,
        models_dir_available: false,
        models_dir_error: "Configured models folder is offline.",
    };
    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(unavailableModelDir)", context);
    const unavailable = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "vendor/nested.gguf",
        flags: {},
    })`, context);
    assert.match(unavailable.error, /offline/);

    vm.runInContext("window.LlamaGui.flagCore.setModelDirInfo(null)", context);
    const unknown = vm.runInContext(`window.LlamaGui.flagCore.buildLaunchArgs({
        tool: "llama-server",
        model: "vendor/nested.gguf",
        flags: {},
    })`, context);
    assert.match(unknown.error, /status is not available/);
    vm.runInContext(`window.LlamaGui.flagCore.setModelDirInfo({
        models_dir: "models",
        models_arg_root: "models",
        models_dir_is_default: true,
        models_dir_available: true,
        models_dir_error: "",
    })`, context);
    delete context.customModelDir;
    delete context.unavailableModelDir;
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setFlagValue("jinja", false);
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--no-jinja"), "disabled Jinja should emit the upstream negated flag");
    assert.ok(!args.includes("--jinja"), "disabled Jinja should not emit the positive flag");
}

{
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setMultipleFlagValues({
            chat_template: "chatml",
            chat_template_custom: "ui/templates/custom.jinja",
        });
    `, context);
    const args = flatLaunchArgs();
    assert.ok(args.includes("--chat-template-file"));
    assert.ok(!args.includes("--chat-template"), "a custom template file must take precedence over a builtin name");
}

// Command preview quoting: the preview is copy-pasteable, so any value holding a
// space (a Windows model path, most often) has to survive the round trip.
{
    const quoteArg = vm.runInContext("window.LlamaGui.flagCore.quoteArg", context);
    assert.equal(quoteArg("plain"), "plain", "an ordinary token must not be quoted");
    assert.equal(quoteArg("C:\\My Models\\qwen.gguf"), '"C:\\My Models\\qwen.gguf"');
    assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""', "embedded quotes must be escaped");
    assert.equal(quoteArg(7), "7", "non-strings must be coerced");
}

{
    // A model-relative subfolder with a space must remain one preview argument.
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.flagCore.setSelectedModelValue("My Models/qwen.gguf");
    `, context);
    const { command } = vm.runInContext("window.LlamaGui.flagCore.updateCommandPreview()", context);
    assert.match(
        command,
        /-m "models\/My Models\/qwen\.gguf"/,
        "a model path containing spaces must be quoted in the copyable command"
    );
    assert.ok(
        !/-m models\/My Models/.test(command),
        "an unquoted path would split into two arguments when pasted"
    );
}

{
    const core = context.window.LlamaGui.flagCore;
    core.replaceFlagValues({ ctx_size: 64000, api_key: "snapshot-secret", hf_token: "hf-secret", custom_args: "--api-key custom-secret", devices: ["0", "1"] });
    const captured = core.captureLaunchSettings();
    assert.equal(captured.has_custom_args, true);
    assert.ok(!JSON.stringify(captured).includes("secret"), "launch snapshots exclude sensitive controls and custom args");
    assert.ok(Object.hasOwn(captured.flags, "threads"), "unset inputs are explicit, not filled from future defaults");
    assert.equal(captured.flags.threads, null);
    const runtime = { tool: "llama-server", launch_settings: captured };
    assert.equal(core.compareLaunchSettings(runtime).changes.length, 0);
    core.setFlagValue("ctx_size", "64000");
    assert.equal(core.compareLaunchSettings(runtime).changes.length, 0, "numeric strings and numbers compare equally");
    core.setMultipleFlagValues({ ctx_size: 8192, api_key: "another-secret", custom_args: "--threads 3" });
    assert.deepEqual(Array.from(core.compareLaunchSettings(runtime).changes, entry => entry.flag.id), ["ctx_size"]);
    assert.equal(captured.flags.ctx_size, 64000, "editing pending values cannot mutate a launch snapshot");
    assert.equal(core.compareLaunchSettings({ tool: "llama-cli", launch_settings: captured }).available, false);
    assert.equal(core.compareLaunchSettings({ tool: "llama-server" }).available, false);
    assert.equal(core.compareLaunchSettings(null).available, false);
    const partial = { tool: "llama-server", launch_settings: { flags: { ctx_size: 64000 } } };
    assert.equal(core.compareLaunchSettings(partial).entries.length, 1, "unknown baseline fields stay unknown");
    core.setFlagValue("grammar", "a".repeat(17000));
    assert.ok(!Object.hasOwn(core.captureLaunchSettings().flags, "grammar"), "large values are omitted from optional metadata, not rejected at launch");
    assert.ok(core.getLaunchArgs().args.flat().includes("a".repeat(17000)), "comparison limits do not alter launch arguments");
    core.setModelDirInfo({ models_dir: "other", models_arg_root: "other", models_dir_available: true, models_dir_is_default: false });
    assert.equal(core.compareLaunchSettings(runtime).modelRootChanged, true, "a different root changes the model source even when the relative filename matches");
    core.setModelDirInfo({ models_dir: "models", models_arg_root: "models", models_dir_available: true, models_dir_is_default: true });
    core.replaceFlagValues(core.buildEffectiveFlagValues({}));
}

{
    // Regression: --load-mode "Legacy controls" ("") must survive the Configure
    // dropdown, preset save, and preset load. `sel.value || undefined` used to
    // delete the key, so the "mmap" default resurrected on preset load and
    // shouldOmitLegacyLoadFlag silently dropped the saved legacy switches.
    const byId = new Map();
    const makeElement = (tag = "div") => {
        const el = {
            tagName: tag.toUpperCase(),
            children: [],
            className: "",
            value: "",
            textContent: "",
            dataset: {},
            listeners: {},
            appendChild(child) { el.children.push(child); return child; },
            append(...children) { children.forEach(child => el.appendChild(child)); },
            setAttribute(name, value) { el[name] = String(value); },
            querySelector(selector) {
                if (selector.startsWith("#")) return byId.get(selector.slice(1)) || null;
                return el.children.find(child => child.className === selector.slice(1)) || null;
            },
            addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
            fire(type) { for (const fn of el.listeners[type] || []) fn(); },
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        };
        Object.defineProperty(el, "id", {
            set(id) { if (id) byId.set(id, el); },
            get() { return ""; },
        });
        return el;
    };
    context.document = {
        createElement: makeElement,
        getElementById: (id) => byId.get(id) || null,
        querySelectorAll: () => [],
    };
    context.localStorage = { getItem: () => null, setItem: () => {} };
    byId.set("flags-container", makeElement());

    // Package order comes from ui/index.html via the shared loader helper
    // (script_order.cjs).
    const files = [
        "ui/js/config-flags-ui.js",
        ...getPackagePaths("js/presets").map(src => `ui/${src}`),
    ];
    for (const file of files) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), context, { filename: file });
    }

    // Fresh launches use upstream's new default; loading saved presets must not
    // change their addresses, including old presets that omitted the port.
    const core = context.window.LlamaGui.flagCore;
    const presets = context.window.LlamaGui.presets;
    core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
    assert.equal(core.getFlagValues().port, 9931);
    assert.equal(flatLaunchArgs()[flatLaunchArgs().indexOf("--port") + 1], "9931");
    const freshPreset = JSON.parse(JSON.stringify(vm.runInContext("buildCurrentPresetData()", context)));
    assert.equal(freshPreset.flags.port, 9931);
    for (const [preset, expectedPort] of [
        [{ flags: { host: "127.0.0.2", port: 8080 } }, 8080],
        [{ flags: { port: 9050 } }, 9050],
        [{ flags: { temperature: 0.7 } }, 8080],
        [{ temperature: 0.7 }, 8080],
        [freshPreset, 9931],
    ]) {
        const before = JSON.stringify(preset);
        core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
        presets.applyPresetData(preset);
        assert.equal(core.getFlagValues().port, expectedPort);
        if (preset.flags?.host) assert.equal(core.getFlagValues().host, preset.flags.host);
        const args = flatLaunchArgs();
        assert.equal(args[args.indexOf("--port") + 1], String(expectedPort));
        assert.equal(vm.runInContext("buildCurrentPresetData().flags.port", context), expectedPort);
        assert.equal(JSON.stringify(preset), before, "loading must not mutate saved preset data");
    }
    core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));

    const loadModeFlag = vm.runInContext(
        "FLAGS.find((flag) => flag.id === 'load_mode')",
        context
    );
    const numaFlag = vm.runInContext("FLAGS.find((flag) => flag.id === 'numa')", context);
    context.window.LlamaGui.configFlagsUi.configure({
        getFlagsByCategory: () => ({ context: { name: "Context", flags: [loadModeFlag, numaFlag] } }),
        getFlags: () => [loadModeFlag, numaFlag],
        refreshQuickLaunchUI: () => {},
    });
    vm.runInContext("window.LlamaGui.configFlagsUi.renderFlags()", context);
    const loadModeSelect = byId.get("flag-load_mode");
    const numaSelect = byId.get("flag-numa");
    assert.ok(loadModeSelect && numaSelect, "renderFlags must create the enum dropdowns");

    // Pick "Legacy controls" and enable the legacy mlock switch, like a real session.
    loadModeSelect.value = "";
    loadModeSelect.fire("change");
    vm.runInContext("window.LlamaGui.flagCore.setFlagValue('mlock', true)", context);
    assert.equal(
        vm.runInContext("window.LlamaGui.flagCore.getFlagValues().load_mode", context),
        "",
        "the Legacy controls option must be stored as a real value, not deleted"
    );

    // Sibling enums with a "" option still treat it as unset (numa has no default).
    numaSelect.value = "";
    numaSelect.fire("change");
    assert.ok(
        !Object.prototype.hasOwnProperty.call(
            vm.runInContext("window.LlamaGui.flagCore.getFlagValues()", context),
            "numa"
        ),
        "empty enum options without a non-empty default must still collapse to unset"
    );

    const saved = vm.runInContext("buildCurrentPresetData()", context);
    assert.equal(saved.flags.load_mode, "", "a saved preset must keep load_mode: \"\"");
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.presets.applyPresetData(${JSON.stringify(saved)});
    `, context);
    assert.equal(
        vm.runInContext("window.LlamaGui.flagCore.getFlagValues().load_mode", context),
        "",
        "loading the preset must restore Legacy controls, not the auto default"
    );
    const roundTripArgs = flatLaunchArgs();
    assert.ok(roundTripArgs.includes("--mlock"), "legacy mlock must survive a Legacy-controls preset round-trip");
    assert.ok(!roundTripArgs.includes("--load-mode"), "Legacy controls must not emit --load-mode");

    const legacyNgram = vm.runInContext(`window.LlamaGui.presets.preparePresetLaunchState({
        tool: "llama-server",
        model: "",
        flags: { spec_type: "ngram-mod", ngram_mod_n_match: 12 },
    })`, context);
    assert.equal(legacyNgram.flags.spec_type, "auto", "legacy ngram spec_type should migrate to the draft-only field");
    assert.equal(legacyNgram.flags.ngram_mod, true, "legacy ngram spec_type should enable the shared ngram control");
    assert.equal(
        legacyNgram.flags.ngram_mod_n_match,
        12,
        "legacy ngram tuning values should survive preset migration"
    );

    const legacyNgramMap = vm.runInContext(`window.LlamaGui.presets.preparePresetLaunchState({
        tool: "llama-server",
        model: "",
        flags: { spec_type: "ngram-map-k4v", ngram_map_k4v_size_n: 10 },
    })`, context);
    assert.equal(legacyNgramMap.flags.spec_type, "auto", "legacy map spec_type should migrate to the draft-only field");
    assert.equal(legacyNgramMap.flags.ngram_map_k4v, true, "legacy map spec_type should enable the shared map control");
    assert.equal(
        legacyNgramMap.flags.ngram_map_k4v_size_n,
        10,
        "legacy map tuning values should survive preset migration"
    );

    const simplePreset = vm.runInContext(`window.LlamaGui.presets.preparePresetLaunchState({
        tool: "llama-server", model: "",
        flags: { spec_type: "draft-mtp,ngram-simple,ngram-mod,ngram-simple", ngram_simple_size_n: 8, ngram_simple_size_m: 16 },
    })`, context);
    assert.equal(simplePreset.flags.spec_type, "draft-mtp");
    assert.equal(simplePreset.flags.ngram_simple, true);
    assert.equal(simplePreset.flags.ngram_mod, true);
    vm.runInContext(`window.LlamaGui.presets.applyPresetData(${JSON.stringify(simplePreset)})`, context);
    const simpleArgs = Array.from(flatLaunchArgs());
    assert.equal(simpleArgs.filter(arg => arg === "--spec-type").length, 1);
    assert.equal(simpleArgs[simpleArgs.indexOf("--spec-type") + 1], "draft-mtp,ngram-mod,ngram-simple");
    const savedSimple = vm.runInContext("buildCurrentPresetData()", context);
    vm.runInContext(`
        window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues());
        window.LlamaGui.presets.applyPresetData(${JSON.stringify(savedSimple)});
    `, context);
    assert.deepEqual(Array.from(flatLaunchArgs()), simpleArgs, "Simple survives preset save and reload");
    const disabledSimple = vm.runInContext(`window.LlamaGui.presets.preparePresetLaunchState({
        tool: "llama-server", model: "",
        flags: { spec_type: "ngram-simple", ngram_simple: false, ngram_simple_size_n: 8 },
    })`, context);
    assert.equal(disabledSimple.flags.ngram_simple, false, "explicit toggle wins over an imported spec_type");
    assert.equal(disabledSimple.flags.spec_type, "auto");
    assert.equal(disabledSimple.flags.ngram_simple_size_n, 8);

    for (const [value, mode] of [
        [undefined, "auto"], [false, "auto"], [true, "enabled"],
        ["auto", "auto"], ["enabled", "enabled"], ["disabled", "disabled"],
    ]) {
        const preset = { tool: "llama-server", model: "", flags: value === undefined ? {} : { reasoning_preserve: value } };
        const original = JSON.stringify(preset);
        const prepared = context.window.LlamaGui.presets.preparePresetLaunchState(preset);
        assert.equal(prepared.flags.reasoning_preserve, mode, "preset and model-switch launch preparation migrates legacy booleans");
        assert.equal(context.window.LlamaGui.presets.formatSavedPresetValue("reasoning_preserve", value),
            { auto: "Auto", enabled: "Enabled", disabled: "Disabled" }[mode],
            "preset summaries use the same mode as launch preparation");
        const overrides = vm.runInContext(`getNonDefaultPresetFlagIds(${JSON.stringify(preset)})`, context);
        assert.deepEqual(Array.from(overrides), mode === "auto" ? [] : ["reasoning_preserve"],
            "legacy Auto presets are excluded from override counts and flag searches");
        context.window.LlamaGui.presets.applyPresetData(preset);
        const before = Array.from(flatLaunchArgs());
        const saved = vm.runInContext("buildCurrentPresetData()", context);
        assert.equal(saved.flags.reasoning_preserve, mode, "saved presets use canonical enum values");
        context.window.LlamaGui.flagCore.applyFlagValues({});
        context.window.LlamaGui.presets.applyPresetData(JSON.parse(JSON.stringify(saved)));
        assert.equal(context.window.LlamaGui.flagCore.getFlagValues().reasoning_preserve, mode);
        assert.deepEqual(Array.from(flatLaunchArgs()), before, "reasoning preservation survives preset save/reload");
        assert.equal(JSON.stringify(preset), original);
    }
}

console.log("load-mode preset round-trip tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const paths = [String.raw`D:\My Models\engrams.gguf`, '/mnt/fast/part,2.gguf', '/mnt/fast/a"b.gguf'];
    const expected = [
        ["--shard", paths[0]],
        ["--shard", '"/mnt/fast/part,2.gguf"'],
        ["--shard", '"/mnt/fast/a""b.gguf"'],
    ];
    for (const tool of ["llama-server", "llama-cli"]) {
        core.setCurrentToolValue(tool);
        core.setSelectedModelValue("main.gguf");
        core.applyFlagValues({ model_shards: paths });
        assert.deepEqual(JSON.parse(JSON.stringify(core.getLaunchArgs().args.filter(arg => arg[0] === "--shard"))), expected);
        assert.ok(flatLaunchArgs().includes("models/main.gguf"), "shards must not replace the main model");
        assert.ok(!flatLaunchArgs().includes("--ple"), "emit only the canonical flag");
        const saved = vm.runInContext("buildCurrentPresetData()", context);
        assert.deepEqual(Array.from(saved.flags.model_shards), paths);
        core.applyFlagValues({});
        context.window.LlamaGui.presets.applyPresetData(JSON.parse(JSON.stringify(saved)));
        assert.deepEqual(Array.from(core.getFlagValues().model_shards), paths, "paths survive a preset JSON round-trip");
        saved.flags.model_shards.push("mutated.gguf");
        assert.deepEqual(Array.from(core.getFlagValues().model_shards), paths, "presets cannot mutate shared array state");
        const baseline = { tool, launch_settings: core.captureLaunchSettings() };
        assert.equal(core.compareLaunchSettings(baseline).changes.length, 0);
        core.setFlagValue("model_shards", paths.slice().reverse());
        assert.ok(core.compareLaunchSettings(baseline).changes.some(entry => entry.flag.id === "model_shards"));
        for (const custom of ["--shard extra.gguf", "--ple=extra.gguf"]) {
            core.setFlagValue("custom_args", custom);
            assert.ok(core.getLaunchArgs().warnings.some(warning => /duplicate UI-managed flags/.test(warning)));
        }
        core.setBinaryTag("b12191");
        assert.ok(core.getLaunchArgs().warnings.some(warning => /update llama.cpp/.test(warning)));
        for (const tag of ["custom", "", "b99999"]) {
            core.setBinaryTag(tag);
            assert.ok(!core.getLaunchArgs().warnings.some(warning => /update llama.cpp/.test(warning)));
        }
        core.setFlagValue("custom_args", undefined);
        for (const empty of [undefined, [], ["", " "]]) {
            core.setFlagValue("model_shards", empty);
            assert.ok(!flatLaunchArgs().includes("--shard"));
        }
    }
    core.setCurrentToolValue("llama-server");
    core.setSelectedModelValue("");
    core.setBinaryTag("");
    core.applyFlagValues({});
}
console.log("shard file-list launch and preset round-trip tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const adapters = ["first.gguf", "second.gguf"];
    for (const tool of ["llama-server", "llama-cli"]) {
        core.setCurrentToolValue(tool);
        core.setSelectedModelValue("main.gguf");
        core.applyFlagValues({ lora: adapters });
        // One comma-separated --lora, never repeated flags (upstream help).
        assert.deepEqual(JSON.parse(JSON.stringify(core.getLaunchArgs().args.filter(arg => arg[0] === "--lora"))), [["--lora", "first.gguf,second.gguf"]]);
        const saved = vm.runInContext("buildCurrentPresetData()", context);
        assert.deepEqual(Array.from(saved.flags.lora), adapters);
        core.applyFlagValues({});
        context.window.LlamaGui.presets.applyPresetData(JSON.parse(JSON.stringify(saved)));
        assert.deepEqual(Array.from(core.getFlagValues().lora), adapters, "paths survive a preset JSON round-trip");
        const baseline = { tool, launch_settings: core.captureLaunchSettings() };
        assert.equal(core.compareLaunchSettings(baseline).changes.length, 0);
        core.setFlagValue("lora", adapters.slice().reverse());
        assert.ok(core.compareLaunchSettings(baseline).changes.some(entry => entry.flag.id === "lora"));
        core.setFlagValue("custom_args", "--lora extra.gguf");
        assert.ok(core.getLaunchArgs().warnings.some(warning => /duplicate UI-managed flags/.test(warning)));
        core.setFlagValue("custom_args", undefined);
        for (const empty of [undefined, [], ["", " "]]) {
            core.setFlagValue("lora", empty);
            assert.ok(!flatLaunchArgs().includes("--lora"));
        }
    }
    // Legacy presets stored one comma-separated string; split it on load.
    core.setCurrentToolValue("llama-server");
    core.setSelectedModelValue("main.gguf");
    core.applyFlagValues({ lora: "legacy-one.gguf, legacy-two.gguf" });
    assert.deepEqual(Array.from(core.getFlagValues().lora), ["legacy-one.gguf", "legacy-two.gguf"]);
    assert.deepEqual(JSON.parse(JSON.stringify(core.getLaunchArgs().args.filter(arg => arg[0] === "--lora"))), [["--lora", "legacy-one.gguf,legacy-two.gguf"]]);
    // Comma/quote paths must be CSV-escaped before joining, as with --shard:
    // parse_csv_row would otherwise split or mangle them.
    core.applyFlagValues({ lora: [String.raw`D:\My Models\engrams.gguf`, '/mnt/fast/part,2.gguf', '/mnt/fast/a"b.gguf'] });
    assert.deepEqual(JSON.parse(JSON.stringify(core.getLaunchArgs().args.filter(arg => arg[0] === "--lora"))), [["--lora", String.raw`D:\My Models\engrams.gguf,"/mnt/fast/part,2.gguf","/mnt/fast/a""b.gguf"`]]);
    core.setSelectedModelValue("");
    core.applyFlagValues({});
}
console.log("LoRA file-list launch, legacy-string migration and preset round-trip tests passed");

{
    // llama.cpp b12340+ exits when tools, MCP servers, or the MCP proxy are
    // enabled on a non-loopback host without an API key (PR #32113).
    const core = context.window.LlamaGui.flagCore;
    const reset = () => vm.runInContext("window.LlamaGui.flagCore.replaceFlagValues(getDefaultValues())", context);
    const authWarnings = () => core.getLaunchArgs().warnings.filter(warning => String(warning).includes("b12340"));

    reset();
    for (const tag of ["b12339", "custom", ""]) {
        core.setBinaryTag(tag);
        core.applyFlagValues({ host: "0.0.0.0", tools: ["get_info"] });
        assert.equal(authWarnings().length, 0, `${tag || "empty tag"} must not warn about the tools auth check`);
    }

    core.setBinaryTag("b12340");
    core.applyFlagValues({ host: "0.0.0.0", tools: ["get_info"] });
    assert.equal(authWarnings().length, 1, "non-loopback tools without an API key must warn on b12340+");

    core.applyFlagValues({ host: "0.0.0.0", tools: ["get_info"], api_key: "secret" });
    assert.equal(authWarnings().length, 0, "an API key satisfies the auth check");

    core.applyFlagValues({ host: "0.0.0.0", tools: ["get_info"], allow_unauthenticated_tools: true });
    assert.equal(authWarnings().length, 0, "the opt-in flag satisfies the auth check");

    core.applyFlagValues({ host: "0.0.0.0", webui_mcp_proxy: true });
    assert.equal(authWarnings().length, 1, "the MCP proxy counts as tools");

    core.applyFlagValues({ host: "127.0.0.1", tools: ["get_info"] });
    assert.equal(authWarnings().length, 0, "loopback hosts are exempt");

    core.applyFlagValues({ host: "localhost", tools: ["get_info"] });
    assert.equal(authWarnings().length, 0, "localhost is exempt");
    core.applyFlagValues({ host: "127.0.0.2", tools: ["get_info"] });
    assert.equal(authWarnings().length, 0, "127.0.0.0/8 is exempt");
    core.applyFlagValues({ host: "0.0.0.0" });
    assert.equal(authWarnings().length, 0, "no tools means no auth check");

    const authCases = [
        [{ host: "127.0.0.1,0.0.0.0", tools: ["get_info"] }, 1, "a public host after loopback must warn"],
        [{ host: "0.0.0.0,127.0.0.1", tools: ["get_info"] }, 1, "a public host before loopback must warn"],
        [{ host: " localhost, ::1, [::1], 127.0.0.2, /tmp/llama.sock ", tools: ["get_info"] }, 0, "all-loopback host lists are exempt"],
        [{ host: '"/tmp/llama,server.sock", localhost', tools: ["get_info"] }, 0, "quoted socket paths can contain commas"],
        [{ host: '"127.0.0.1","0.0.0.0"', tools: ["get_info"] }, 1, "quoted host lists still detect public addresses"],
        [{ host: "0.0.0.0", custom_args: "--mcp-servers-json {}" }, 1, "custom MCP JSON enables the auth check"],
        [{ host: "0.0.0.0", custom_args: "--mcp-servers-config='mcp config.json'" }, 1, "custom MCP config supports inline values and spaces"],
        [{ host: "0.0.0.0", custom_args: "--mcp-servers-json {} --mcp-servers-json ''" }, 0, "the last MCP config value wins"],
        [{ host: "0.0.0.0", custom_args: "--tools=get_info" }, 1, "custom tools enable the auth check"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--tools ''" }, 1, "an empty tools CSV still creates an upstream tool entry"],
        [{ host: "0.0.0.0", custom_args: "--ui-mcp-proxy" }, 1, "custom proxy enables the auth check"],
        [{ host: "0.0.0.0", custom_args: "--webui-mcp-proxy" }, 1, "the legacy proxy alias enables the auth check"],
        [{ host: "0.0.0.0", webui_mcp_proxy: true, custom_args: "--no-ui-mcp-proxy" }, 0, "custom arguments can disable the UI proxy"],
        [{ host: "0.0.0.0", custom_args: "--webui-mcp-proxy --no-webui-mcp-proxy" }, 0, "the last proxy alias wins"],
        [{ host: "0.0.0.0", custom_args: "--agent" }, 1, "agent mode enables tools and proxy"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "-no-ag" }, 0, "the negative agent alias clears tools and proxy"],
        [{ host: "localhost", tools: ["get_info"], custom_args: "--host=0.0.0.0" }, 1, "custom hosts override the UI host"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--host localhost" }, 0, "custom loopback hosts override public UI hosts"],
        [{ host: "localhost", tools: ["get_info"], custom_args: "--host localhost --host '127.0.0.1, 0.0.0.0'" }, 1, "the last custom host list wins"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--api-key example" }, 0, "a custom API key satisfies authentication"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--api-key=example" }, 0, "an inline custom API key satisfies authentication"],
        [{ host: "0.0.0.0", tools: ["get_info"], api_key: "example", custom_args: "--api-key ''" }, 0, "API keys accumulate rather than replacing earlier keys"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--api-key=,," }, 1, "empty CSV fields do not provide authentication"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--api-key-file 'keys file.txt'" }, 0, "a custom API key file supplies authentication"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--allow-unauthenticated-tools" }, 0, "custom opt-in satisfies the auth check"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--alias '--allow-unauthenticated-tools'" }, 1, "a flag-like value is not an opt-in"],
        [{ host: "0.0.0.0", tools: ["get_info"], custom_args: "--alias '--api-key'" }, 1, "a flag-like value is not authentication"],
        [{ host: "0.0.0.0", custom_args: "--alias '--tools'" }, 0, "a flag-like value does not enable tools"],
        [{ host: "0.0.0.0", tools: ["unsupported-stale-tool"] }, 0, "omitted unsupported tools do not enable the auth check"],
    ];
    for (const [flags, expected, why] of authCases) {
        core.applyFlagValues(flags);
        assert.equal(authWarnings().length, expected, why);
    }

    core.applyFlagValues({ host: "0.0.0.0", allow_unauthenticated_tools: true });
    assert.ok(flatLaunchArgs().includes("--allow-unauthenticated-tools"), "the opt-in flag must reach the launch args");
    core.applyFlagValues({ allow_unauthenticated_tools: false });
    assert.ok(!flatLaunchArgs().includes("--allow-unauthenticated-tools"), "the opt-in flag is omitted when disabled");

    core.setBinaryTag("b12339");
    core.applyFlagValues({ allow_unauthenticated_tools: true });
    assert.ok(core.getLaunchArgs().warnings.some(warning => String(warning).includes("--allow-unauthenticated-tools")),
        "older builds must warn about the unsupported opt-in flag");
    core.applyFlagValues({ custom_args: "--allow-unauthenticated-tools" });
    assert.ok(authWarnings().length > 0, "older builds must also warn about a custom opt-in flag");
    core.setCurrentToolValue("llama-cli");
    core.applyFlagValues({ allow_unauthenticated_tools: true });
    assert.equal(authWarnings().length, 0, "an omitted server-only flag must not warn for CLI");
    core.setCurrentToolValue("llama-server");

    // FP8 KV cache types require b12274+; older builds reject the value.
    const fp8Warnings = () => core.getLaunchArgs().warnings.filter(warning => String(warning).includes("b12274"));
    core.setBinaryTag("b12273");
    core.applyFlagValues({ cache_type_k: "f8_e4m3" });
    assert.equal(fp8Warnings().length, 1, "older builds must warn about FP8 cache types");
    assert.ok(flatLaunchArgs().includes("f8_e4m3"));
    core.applyFlagValues({ draft_cache_type_k: "f8_e4m3" });
    assert.equal(fp8Warnings().length, 0, "an omitted draft cache type must not warn");
    assert.ok(!flatLaunchArgs().includes("f8_e4m3"), "a draft cache type without a draft model must stay omitted");
    core.setBinaryTag("b12274");
    core.applyFlagValues({ cache_type_k: "f8_e4m3" });
    assert.equal(fp8Warnings().length, 0, "b12274 accepts FP8 cache types");
    core.applyFlagValues({ draft_cache_type_v: "f8_e4m3" });
    assert.equal(fp8Warnings().length, 0, "draft FP8 cache types use the same gate");
    core.setBinaryTag("custom");
    core.applyFlagValues({ cache_type_v: "f8_e4m3" });
    assert.equal(fp8Warnings().length, 0, "custom builds stay silent");

    core.setBinaryTag("");
    reset();
    core.setSelectedModelValue("");
}
console.log("tools authentication and FP8 cache launch warning tests passed");

{
    // Draft DFly (--spec-type draft-dfly) arrived in llama.cpp b13841 (PR #35929);
    // older builds reject the enum value at argument parse time, and upstream
    // rejects combining draft-dfly with other speculative types or probabilistic sampling.
    const core = context.window.LlamaGui.flagCore;
    const reset = () => {
        core.setCurrentToolValue("llama-server");
        core.setBinaryTag("");
        core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
    };
    const dflyWarnings = () => core.getLaunchArgs().warnings.filter(warning => String(warning).includes("draft-dfly"));
    const dflyBuildWarnings = () => dflyWarnings().filter(warning => String(warning).includes("b13841"));
    const dflyComboWarnings = () => dflyWarnings().filter(warning => String(warning).includes("cannot be combined"));
    const dflySamplingWarnings = () => dflyWarnings().filter(warning => String(warning).includes("greedy Draft Sampling"));

    reset();
    core.applyFlagValues({ spec_type: "draft-dfly", draft_max: 5 });
    assert.equal(dflyWarnings().length, 0, "unrecognized build tags stay silent for valid draft-dfly");
    core.setBinaryTag("custom");
    assert.equal(dflyWarnings().length, 0, "custom builds stay silent for valid draft-dfly");
    core.setBinaryTag("b13840");
    assert.equal(dflyBuildWarnings().length, 1, "b13840 must warn about draft-dfly");
    core.setCurrentToolValue("llama-cli");
    assert.equal(dflyBuildWarnings().length, 1, "llama-cli must also warn about draft-dfly on b13840");
    core.setCurrentToolValue("llama-server");
    core.setBinaryTag("b13841-cuda");
    assert.equal(dflyWarnings().length, 0, "b13841 accepts draft-dfly");

    // Negative cases: other speculative types on b13840 must not trigger draft-dfly warnings.
    core.setBinaryTag("b13840");
    core.applyFlagValues({ spec_type: "draft-dflash", draft_max: 5 });
    assert.equal(dflyWarnings().length, 0, "draft-dflash must not trigger draft-dfly warnings");
    core.applyFlagValues({ spec_type: "none", draft_max: 5 });
    assert.equal(dflyWarnings().length, 0, "spec_type none must not trigger draft-dfly warnings");

    // Custom-arg forms: space-separated, equals, and underscore-normalized.
    for (const customArgs of [
        "--spec-type draft-dfly",
        "--spec-type=draft-dfly",
        "--spec_type draft-dfly",
    ]) {
        core.applyFlagValues({ custom_args: customArgs });
        assert.equal(dflyBuildWarnings().length, 1, `custom ${customArgs} must warn on b13840`);
        assert.equal(dflyComboWarnings().length, 0, `solo custom ${customArgs} must not warn about combinations`);
    }

    // Combining draft-dfly with any other speculative type warns on all builds.
    core.applyFlagValues({ spec_type: "draft-dfly", ngram_mod: true });
    assert.equal(dflyBuildWarnings().length, 1, "combined --spec-type values must still detect draft-dfly on b13840");
    assert.equal(dflyComboWarnings().length, 1, "combining draft-dfly with ngram_mod must warn");
    core.setBinaryTag("b13841-cuda");
    assert.equal(dflyBuildWarnings().length, 0, "b13841 clears the version warning");
    assert.equal(dflyComboWarnings().length, 1, "b13841 still warns when draft-dfly is combined with ngram_mod");
    core.applyFlagValues({ spec_type: "draft-dfly", ngram_simple: true });
    assert.equal(dflyComboWarnings().length, 1, "combining draft-dfly with ngram_simple must warn");
    core.applyFlagValues({ spec_type: "draft-dfly", ngram_map_k4v: true });
    assert.equal(dflyComboWarnings().length, 1, "combining draft-dfly with ngram_map_k4v must warn");
    core.applyFlagValues({ custom_args: "--spec-type=draft-dfly,ngram-mod" });
    assert.equal(dflyComboWarnings().length, 1, "custom combined --spec-type must warn");

    // Probabilistic Draft Sampling with draft-dfly warns on all builds; greedy clears it.
    core.applyFlagValues({ spec_type: "draft-dfly", draft_sampling: "probabilistic" });
    assert.equal(dflySamplingWarnings().length, 1, "probabilistic Draft Sampling with draft-dfly must warn");
    core.applyFlagValues({ spec_type: "draft-dfly", custom_args: "--spec-draft-sampling probabilistic" });
    assert.equal(dflySamplingWarnings().length, 1, "custom probabilistic Draft Sampling with draft-dfly must warn");
    core.applyFlagValues({
        spec_type: "draft-dfly",
        draft_sampling: "probabilistic",
        custom_args: "--spec-draft-sampling greedy",
    });
    assert.equal(dflySamplingWarnings().length, 0, "later --spec-draft-sampling greedy override clears the warning");

    reset();
}
console.log("Draft DFly launch and build warning tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const conflict = /Ignore EOS.*grammar or JSON schema/;
    const build = (tag, flags, tool = "llama-server") => {
        core.setBinaryTag(tag);
        return core.buildLaunchArgs({ tool, flags });
    };

    for (const tool of ["llama-server", "llama-cli"]) {
        for (const [id, value] of [
            ["grammar", 'root ::= "ok"'],
            ["grammar_file", "rules.gbnf"],
            ["json_schema", "{}"],
            ["json_schema_file", "schema.json"],
        ]) {
            assert.match(build("b12489-cuda", { ignore_eos: true, [id]: value }, tool).error, conflict);
        }
    }

    const flags = { ignore_eos: true, grammar: 'root ::= "ok"' };
    assert.equal(build("b12488", flags).error, null);
    assert.ok(!build("b12488", flags).warnings.some(warning => conflict.test(warning)));
    for (const tag of ["custom", ""]) {
        const result = build(tag, flags);
        assert.equal(result.error, null);
        assert.ok(result.warnings.some(warning => conflict.test(warning)));
    }

    assert.match(build("b12489", { custom_args: "--ignore_eos --json_schema '{}'" }).error, conflict);
    assert.match(build("b12489", { grammar_file: "rules.gbnf", custom_args: "--ignore-eos" }).error, conflict);
    assert.equal(build("b12489", { ...flags, custom_args: "--grammar ''" }).error, null);
    assert.match(build("b12489", {
        ...flags,
        custom_args: "--grammar '' --json-schema-file schema.json",
    }).error, conflict);
    assert.equal(build("b12489", { grammar: flags.grammar, custom_args: "--alias '--ignore-eos'" }).error, null);
    assert.equal(build("b12489", { ignore_eos: true, custom_args: "--alias '--grammar'" }).error, null);
    assert.equal(build("b12489", { ignore_eos: true }).error, null);
    core.setBinaryTag("");
}
console.log("Ignore EOS and grammar launch validation tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const reset = () => {
        core.setCurrentToolValue("llama-server");
        core.setBinaryTag("");
        core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
    };

    for (const tool of ["llama-server", "llama-cli"]) {
        reset();
        core.setCurrentToolValue(tool);
        const defaultArgs = flatLaunchArgs();
        assert.ok(!defaultArgs.includes("--moe-cache-fit"), `${tool}: disabled by default`);
        assert.ok(defaultArgs.includes("-b") && defaultArgs.includes("2048"), `${tool}: default launch keeps -b 2048`);
        assert.ok(defaultArgs.includes("-ub") && defaultArgs.includes("512"), `${tool}: default launch keeps -ub 512`);
        assert.ok(defaultArgs.includes("--load-mode") && defaultArgs.includes("auto"), `${tool}: default launch keeps --load-mode auto`);

        core.setFlagValue("moe_cache_fit", true);
        const autoFitArgs = flatLaunchArgs();
        assert.ok(autoFitArgs.includes("--moe-cache-fit"), `${tool}: emits --moe-cache-fit when enabled`);
        assert.ok(!autoFitArgs.includes("-b"), `${tool}: omits default -b 2048 so --moe-cache-fit can tune batch size`);
        assert.ok(!autoFitArgs.includes("-ub"), `${tool}: omits default -ub 512 so --moe-cache-fit can tune ubatch size`);
        assert.ok(!autoFitArgs.includes("--load-mode"), `${tool}: omits default --load-mode auto so --moe-cache-fit can pick pinned load mode`);

        core.setMultipleFlagValues({ batch_size: 4096, ubatch_size: 1024, load_mode: "dio" });
        const customOverrideArgs = flatLaunchArgs();
        assert.equal(customOverrideArgs[customOverrideArgs.indexOf("-b") + 1], "4096", `${tool}: keeps explicit -b`);
        assert.equal(customOverrideArgs[customOverrideArgs.indexOf("-ub") + 1], "1024", `${tool}: keeps explicit -ub`);
        assert.equal(customOverrideArgs[customOverrideArgs.indexOf("--load-mode") + 1], "dio", `${tool}: keeps explicit --load-mode`);

        // --moe-cache-fit reads --fit-target even when --fit is off, while --fit-ctx stays suppressed.
        core.setMultipleFlagValues({ fit: "off", fit_target: "2048", fit_ctx: 32768 });
        const fitOffArgs = flatLaunchArgs();
        assert.equal(fitOffArgs[fitOffArgs.indexOf("-fitt") + 1], "2048", `${tool}: keeps -fitt when fit is off and moe_cache_fit is on`);
        assert.ok(!fitOffArgs.includes("-fitc"), `${tool}: still omits -fitc when fit is off`);

        core.setFlagValue("moe_cache_fit", false);
        const bothOffArgs = flatLaunchArgs();
        assert.ok(!bothOffArgs.includes("-fitt"), `${tool}: omits -fitt when both fit and moe_cache_fit are off`);
    }

    reset();
    const moeWarnings = () => core.getLaunchArgs().warnings.filter(warning => String(warning).includes("--moe-cache-fit"));
    core.setBinaryTag("b13433");
    core.setFlagValue("moe_cache_fit", true);
    assert.equal(moeWarnings().length, 1, "b13433 must warn about --moe-cache-fit");
    core.setBinaryTag("b13435");
    assert.equal(moeWarnings().length, 0, "b13435 accepts --moe-cache-fit without warning");
    core.setBinaryTag("custom");
    assert.equal(moeWarnings().length, 0, "custom builds stay silent for --moe-cache-fit");
    core.setBinaryTag("b13433");
    core.setFlagValue("moe_cache_fit", false);
    core.setFlagValue("custom_args", "--moe-cache-fit");
    assert.ok(moeWarnings().some(warning => String(warning).includes("PR #34318")), "custom --moe-cache-fit also warns on b13433");
    assert.ok(core.getLaunchArgs().warnings.some(warning => String(warning).includes("duplicate UI-managed flags") && String(warning).includes("--moe-cache-fit")));

    reset();
}
console.log("MoE cache auto-fit launch argument tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const defaults = vm.runInContext("getDefaultValues()", context);
    const build = (flags, tool = "llama-server", tag = "") => {
        core.setBinaryTag(tag);
        return core.buildLaunchArgs({ tool, flags });
    };
    const flat = result => Array.from(result.args.flat());
    const diskFlagNames = ["--cache-disk", "--cache-disk-max-size", "--cache-disk-min-tokens"];
    const hasDiskFlag = (result, name) => flat(result).includes(name);
    const diskWarnings = result => Array.from(result.warnings).filter(warning => String(warning).includes("b13372"));

    for (const tool of ["llama-server", "llama-cli"]) {
        const result = build(defaults, tool);
        assert.equal(result.error, null);
        for (const name of diskFlagNames) assert.ok(!hasDiskFlag(result, name), `${tool}: disk cache is inert by default`);
        assert.ok(!Object.hasOwn(defaults, "cache_disk"));
        assert.ok(!Object.hasOwn(defaults, "cache_disk_max_size"));
        assert.ok(!Object.hasOwn(defaults, "cache_disk_min_tokens"));
    }

    const configured = { cache_disk: "  /tmp/prompt cache  ", cache_disk_max_size: 4096, cache_disk_min_tokens: 2048 };
    const cli = build(configured, "llama-cli");
    assert.equal(cli.error, null);
    for (const name of diskFlagNames) assert.ok(!hasDiskFlag(cli, name), "llama-cli omits every disk-cache control");
    const server = build(configured);
    assert.equal(server.error, null);
    assert.deepEqual(JSON.parse(JSON.stringify(server.args)), [
        ["--cache-disk", "/tmp/prompt cache"],
        ["--cache-disk-max-size", "4096"],
        ["--cache-disk-min-tokens", "2048"],
    ], "GUI emits the long path flag, trims it, and preserves definition order");

    for (const directory of ["", "   ", undefined, null]) {
        const result = build({ cache_disk: directory, cache_disk_max_size: 0, cache_disk_min_tokens: -1 });
        assert.equal(result.error, null, "dependent values are not validated without a directory");
        for (const name of diskFlagNames) assert.ok(!hasDiskFlag(result, name));
        assert.equal(diskWarnings(result).length, 0);
    }
    const blankNumerics = build({ cache_disk: "/cache", cache_disk_max_size: "", cache_disk_min_tokens: null });
    assert.equal(blankNumerics.error, null);
    assert.deepEqual(JSON.parse(JSON.stringify(blankNumerics.args)), [["--cache-disk", "/cache"]]);

    for (const [id, value, expected] of [
        ["cache_disk_max_size", -1, "-1"], ["cache_disk_max_size", 4096, "4096"],
        ["cache_disk_max_size", "4096", "4096"], ["cache_disk_max_size", " 4096 ", "4096"],
        ["cache_disk_min_tokens", 0, "0"], ["cache_disk_min_tokens", "-0", "0"],
        ["cache_disk_min_tokens", 2048, "2048"], ["cache_disk_min_tokens", " 2048 ", "2048"],
    ]) {
        assert.equal(core.validateDiskCacheNumericFlag(id, value), "", `${id}=${value} passes validator`);
        const result = build({ cache_disk: "/cache", [id]: value });
        assert.equal(result.error, null, `${id}=${value} is valid`);
        const flag = id === "cache_disk_max_size" ? "--cache-disk-max-size" : "--cache-disk-min-tokens";
        assert.equal(flat(result)[flat(result).indexOf(flag) + 1], expected);
    }

    for (const [id, values] of [
        ["cache_disk_max_size", [0, "-0", -2, -1.5, 1.5, true, false, " ", "abc", Infinity, NaN, "999999999999999999999"]],
        ["cache_disk_min_tokens", [-1, -0.5, 1.5, true, false, " ", "abc", Infinity, NaN, "999999999999999999999"]],
    ]) {
        for (const value of values) {
            assert.ok(core.validateDiskCacheNumericFlag(id, value), `${id}=${String(value)} fails validator`);
            const result = build({ cache_disk: "/cache", [id]: value });
            assert.ok(result.error, `${id}=${String(value)} must block launch`);
            assert.equal(result.errorField, id);
        }
    }

    const ramWarning = result => Array.from(result.warnings).some(warning => String(warning).includes("Prompt Cache Disk Directory requires"));
    for (const cacheRam of [0, "0", 0.0]) {
        const result = build({ cache_disk: "/cache", cache_ram: cacheRam });
        assert.ok(ramWarning(result), `cache_ram=${cacheRam} warns`);
        assert.ok(hasDiskFlag(result, "--cache-disk"), "the configured disk flag is still emitted");
    }
    for (const cacheRam of [-1, "", "   ", undefined, null, false]) {
        assert.equal(ramWarning(build({ cache_disk: "/cache", cache_ram: cacheRam })), false, `blank/unlimited cache_ram=${String(cacheRam)} does not warn`);
    }
    assert.equal(ramWarning(build({ cache_disk: "/cache", cache_ram: 0 }, "llama-cli")), false, "llama-cli does not emit disk-cache RAM warnings");

    core.setBinaryTag("");
    core.setCurrentToolValue("llama-server");
    core.setSelectedModelValue("");
    core.replaceFlagValues(defaults);
}
console.log("disk prompt cache launch argument tests passed");

{
    const core = context.window.LlamaGui.flagCore;
    const build = (flags, tag = "b13371") => {
        core.setBinaryTag(tag);
        return core.buildLaunchArgs({ tool: "llama-server", flags });
    };
    const diskWarnings = result => Array.from(result.warnings).filter(warning => String(warning).includes("PR #32303"));

    for (const flags of [
        { cache_disk: "/cache" },
        { cache_disk: "/cache", cache_disk_max_size: 4096 },
        { cache_disk: "/cache", cache_disk_min_tokens: 0 },
    ]) {
        assert.equal(diskWarnings(build(flags)).length, 1, "UI-managed disk flags warn on b13371");
    }
    for (const custom of [
        "--cache-disk /cache", "-cdisk /cache", "-cdisk=/cache",
        "--cache-disk-max-size 4096", "--cache-disk-min-tokens 2048",
        "--cache_disk /cache", "--cache_disk_max_size 4096", "--cache_disk_min_tokens 2048",
    ]) {
        const result = build({ custom_args: custom });
        assert.equal(diskWarnings(result).length, 1, `${custom} warns on b13371`);
    }
    const alias = build({ custom_args: "-cdisk /cache" });
    assert.ok(Array.from(alias.warnings).some(warning => String(warning).includes("duplicate UI-managed flags") && String(warning).includes("-cdisk")));
    assert.equal(diskWarnings(build({ custom_args: "--alias -cdisk" })).length, 0, "a quoted flag-like value is not a disk-cache flag");
    assert.equal(diskWarnings(build({ custom_args: "--alias -cdisk --cache-disk-max-size 4096" })).length, 1, "scanning resumes after the alias value");

    for (const tag of ["b13372", "b13372-cuda", "b99999", "custom", ""]) {
        assert.equal(diskWarnings(build({ cache_disk: "/cache" }, tag)).length, 0, `${tag || "unknown"} does not warn`);
    }

    core.setBinaryTag("");
    core.setCurrentToolValue("llama-server");
    core.setSelectedModelValue("");
    core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
    core.applyFlagValues({ cache_disk: " /cache ", cache_disk_max_size: 4096, cache_disk_min_tokens: 2048 });
    const saved = JSON.parse(JSON.stringify(vm.runInContext("buildCurrentPresetData()", context)));
    assert.equal(saved.flags.cache_disk, " /cache ");
    assert.equal(saved.flags.cache_disk_max_size, 4096);
    assert.equal(saved.flags.cache_disk_min_tokens, 2048);
    core.applyFlagValues({});
    context.window.LlamaGui.presets.applyPresetData(saved);
    assert.equal(core.getFlagValues().cache_disk, " /cache ");
    assert.equal(core.getFlagValues().cache_disk_max_size, 4096);
    assert.equal(core.getFlagValues().cache_disk_min_tokens, 2048);
    assert.ok(core.getLaunchArgs().args.some(entry => Array.isArray(entry) && entry[0] === "--cache-disk" && entry[1] === "/cache"));
    core.setFlagValue("cache_disk", undefined);
    assert.equal(core.getFlagValues().cache_disk_max_size, 4096, "clearing the path preserves dependent state");
    assert.equal(core.getFlagValues().cache_disk_min_tokens, 2048);
    const cleared = core.getLaunchArgs();
    assert.equal(cleared.error, null);
    assert.ok(!cleared.args.flat().includes("--cache-disk"));
    assert.ok(!cleared.args.flat().includes("--cache-disk-max-size"));
    assert.ok(!cleared.args.flat().includes("--cache-disk-min-tokens"));
    core.replaceFlagValues(vm.runInContext("getDefaultValues()", context));
}
console.log("disk prompt cache compatibility and preset tests passed");
