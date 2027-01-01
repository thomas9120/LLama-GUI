# Upstream Changes

Track announced llama.cpp changes that may require coordinated Llama-GUI updates. Remove an entry after the local change is completed or deliberately declined.

## Pending

### HY4 Flash DFly2 speculative decoding (`--spec-type draft-dfly`) - - - Done

- **Upstream:** [ggml-org/llama.cpp#35929](https://github.com/ggml-org/llama.cpp/pull/35929), merged December 30, 2026 as `f9400339`; first release **b13841**. `--spec-type` gained `draft-dfly`, which auto-detects a schema-1 `hy_v4_next_dfly` sidecar from `-md`. It is greedy-only, requires a dedicated draft model and no other speculative types, and defaults `--spec-draft-n-max` to 5 when the flag is not passed explicitly. Quantized target KV caches and mmproj support arrived in [ggml-org/llama.cpp#36345](https://github.com/ggml-org/llama.cpp/pull/36345), merged December 31, 2026 as `7d9b57b7`; first release **b13866**.
- **Local handling (2027-01-01):** Added **Draft DFly** (`draft-dfly`) to the Configure → Speculative Decoding **Speculative Type** dropdown, added it to `draftSpeculativeTypes` and `hasDraftModelSpeculation`, and documented the greedy, dedicated-draft, and no-other-types requirements in the control descriptions. The command preview warns when `--spec-type` includes `draft-dfly` on known builds older than **b13841** (unknown and custom builds stay silent for the version gate), when `draft-dfly` is combined with other speculative types, or when `draft-dfly` is paired with probabilistic Draft Sampling, including via custom arguments.

### Disk prompt cache (`--cache-disk`, `--cache-disk-max-size`, `--cache-disk-min-tokens`) - - - Done

- **Upstream:** [ggml-org/llama.cpp#32303](https://github.com/ggml-org/llama.cpp/pull/32303), commit `571cefad`; first published release **b13372**. The flags persist prompts evicted from the RAM prompt cache in an experimental on-disk cache and reload compatible entries automatically, including after restart. The CI binary pin (`b11515`) does not contain these flags.
- **Local handling (2026-12-23):** Exposed three server-only controls in Configure → Context & Memory directly after **Prompt Cache RAM Limit**: **Prompt Cache Disk Directory** (`cache_disk`, with `-cdisk` alias and native folder picker), **Prompt Cache Disk Limit (MiB)** (`cache_disk_max_size`), and **Prompt Cache Disk Min Tokens** (`cache_disk_min_tokens`). All default to blank/omitted. The directory is trimmed and must already exist; numeric dependents stay stored but are disabled, omitted, and not validated while it is blank. Active values require a disk limit of `-1` or a positive integer and a non-negative minimum-token count. An explicit RAM cache limit of `0` emits a warning while preserving the configured disk arguments.
- **Compatibility:** Temporary `introduced_after: "b13371"` allows known builds through b13371 (including the CI pin) to omit these flags in binary compatibility checks; b13372 and newer, and unknown builds, remain strict. Known builds through b13371 also show a command-preview warning when any disk-cache flag or alias is emitted, including underscore variants and custom args. Remove the exemption and old-build warning once the supported binary floor includes b13372.

### MoE cache auto-fit (`--moe-cache-fit`) - - - Done

- **Upstream:** [ggml-org/llama.cpp#34318](https://github.com/ggml-org/llama.cpp/pull/34318), merged December 17, 2026 as `0c93da0d76cbbb62489684e048407cfeff73bd31`; first published release **b13435**. Earlier published releases b13432 and b13433 were built before `0c93da0d` and do not contain the flag. Boolean flag, default off, both `llama-server` and `llama-cli`, env `LLAMA_ARG_MOE_CACHE_FIT`.
- **Behavior:** Runs in `common_init_result` before `--fit` and picks unset MoE cache arguments from free device memory, available RAM, and CPUs: CPU expert placement (`-cmoe`), `--moe-cache-mib`, `--load-mode` (`none` / `dio` for pinned host experts on CUDA), `--ubatch-size` / `--batch-size`, and thread caps when `--moe-cache-cpu-share` is set. Dense models and models that fit in VRAM are unchanged. Explicitly passed `-b`, `-ub`, or `--load-mode` values are marked "kept as given" even when equal to upstream defaults, and `--fit-target` controls VRAM headroom even when `--fit off`.
- **Local handling (2026-12-17):** Exposed as **MoE Cache Auto-Fit** (`moe_cache_fit`, default `false`) in Configure → GPU / Acceleration beside the other MoE cache controls, and mirrored in Quick Launch → Memory & GPU → **Advanced fit options** (with `#quick-fit-summary` reflecting when it is active). While `moe_cache_fit` is enabled, `flag-core.js` omits unchanged GUI defaults for `-b 2048`, `-ub 512`, and `--load-mode auto` so upstream can auto-tune them while preserving any explicit user overrides, and continues emitting `-fitt` even when `-fit off`.
- **Compatibility:** Temporary `introduced_after: "b13433"` allows known builds through b13433 (including the CI pin) to omit `--moe-cache-fit` in binary compatibility checks; b13435 and newer, and unknown builds, remain strict. Known builds through b13433 also show a command-preview warning when `--moe-cache-fit` is emitted. Remove the exemption once the supported binary floor includes b13435.

### Flag surface audit, 2026-12-04 → 2026-12-11 - - - Handled (2026-12-11)

- **Result:** `common/arg.cpp` at b12992 (2026-12-04 audit baseline) and master (b13190 and later) differ by one addition and no removals. Only two commits touched `common/arg.cpp` in the window: `f98f290a` (deprecates `--ui-agent`) and `ab8c2a34` (adds `--service-sock`). The 7-day window added no other CLI flags; `common/sampling.{h,cpp}` and the cache-type, `--spec-type`, `--tools`, and built-in `--chat-template` value lists are unchanged.
  - Added `--service-sock` (server; env `LLAMA_ARG_SERVICE_SOCK`) in `ab8c2a34` ([#31489](https://github.com/ggml-org/llama.cpp/pull/31489), Dec 10) — first tagged build **b13177**; no published release at audit time (latest **b13171** does not contain it). Router-only; deferred locally (see below).
  - Deprecated `--ui-agent` (server; env `LLAMA_ARG_UI_AGENT`) in `f98f290a` ([#34107](https://github.com/ggml-org/llama.cpp/pull/34107), Dec 8) — first release **b13111**. Still accepted as a no-op; `/props.ui_agent` removed. See the updated entry below.
- **Behavior change to existing flags:** `-cms` / `--checkpoint-min-step` now prunes context checkpoints before the `-ctxcp` / `--ctx-checkpoints` list fills: the current task's checkpoints, the last min-step span, and the oldest are kept (`882eca0e`, [#34101](https://github.com/ggml-org/llama.cpp/pull/34101), Dec 8; first release **b13101**). The GUI descriptions remain accurate; `-ctxcp` stays an upper bound.
- **No changes:** KV cache type list, `--spec-type` enum, `--tools` names, built-in `--chat-template` list, reasoning formats, and sampler options. The server README flag table adds only `--service-sock`.
- **Non-flag changes, no local action:** media markers use a Jinja bitmask (`8b8de44c`, [#33555](https://github.com/ggml-org/llama.cpp/pull/33555), Dec 4), Cohere Transcribe 2.0 support (`7bc93942`, [#34034](https://github.com/ggml-org/llama.cpp/pull/34034), Dec 11), and `/models/unload?wait=1` (`0a78c1a3`, [#34351](https://github.com/ggml-org/llama.cpp/pull/34351), Dec 11).

### Service socket (`--service-sock`) - - - Deferred (no router mode)

- **Upstream:** `ab8c2a34` ([#31489](https://github.com/ggml-org/llama.cpp/pull/31489), Dec 10). Server-only, env `LLAMA_ARG_SERVICE_SOCK`. PATH must end in `.sock` and is made absolute. In router mode it binds a second HTTP listener on a UNIX socket that serves the router API without the API key plus `/service/status|spawn|stop|logs`; the `llama` wrapper exposes `llama service start|stop|restart|status|run`.
- **Constraint:** router-only. `llama-server` exits with an error when `--service-sock` is combined with model options (`-m`, `-hf`, ...), and its help text marks the flag "for router server".
- **Local handling (2026-12-11):** deferred. Llama-GUI launches `llama-server` in single-model mode and exposes no router flags (`--models-dir`, `--models-preset`, `--models-max`, `--models-autoload`, `--models-memory-margin` are all absent), so the flag cannot be used from the GUI and no control is added. Revisit only if router/multi-model support is added; then gate at **b13177** and warn that router mode is required, that model options conflict, and that the socket API bypasses the API key for local users. First tagged build is b13177; no published release contains it yet (latest b13171).

### Flag surface audit, 2026-11-13 → 2026-12-04 - - - Handled

- **Result:** `common/arg.cpp` at b12347 (last audit) and b12992/master differ by three additions and no removals. The 7-day window (Nov 27 → Dec 4) added no CLI flags: b12852 and b12992/master have identical option sets.
  - Added `--ui-mcp-proxy-allow-private-urls` (server; env `LLAMA_ARG_UI_MCP_PROXY_ALLOW_PRIVATE_URLS`) in `36cd3aff` ([#32633](https://github.com/ggml-org/llama.cpp/pull/32633), Nov 20) — first release **b12580**.
  - Added `--ui-agent` (server; env `LLAMA_ARG_UI_AGENT`) in `e8906e6b` ([#33004](https://github.com/ggml-org/llama.cpp/pull/33004), Nov 25) — first release **b12726**.
  - Added `--tts-speaker-text` (TTS example only; not advertised by `llama-server`) in `a68c6136` ([#32330](https://github.com/ggml-org/llama.cpp/pull/32330), Nov 16) — first release **b12452**.
- **Enum changes:** `--spec-type` gained `draft-dflash2` and `draft-lilicorr` in `32bdc3a8` ([#32016](https://github.com/ggml-org/llama.cpp/pull/32016), Nov 14) — first release **b12377**. `draft-dflash` still auto-detects both from the draft model metadata, so the new values are only needed to force a type.
- **No changes:** the server cache-type list (`--cache-type-k` / `-ctk` and `-ctv`), `--tools` values, built-in `--chat-template` list, and `common/sampling.{h,cpp}` sampler options are unchanged across the window.
- **7-day behavior changes:** `--json-schema` / `-j` and `--json-schema-file` / `-jf` now pass the schema into chat parsing (`57577675`, [#31862](https://github.com/ggml-org/llama.cpp/pull/31862), Nov 29) — first release **b12853**. llama-bench `-ctk` / `-ctv` now accept `f32` through the shared KV parser (`9fcc40d3`, [#32831](https://github.com/ggml-org/llama.cpp/pull/32831), Nov 30) — first release **b12854**.
- **Minor behavior changes, no local action:** `--ignore-eos` with a grammar or JSON schema is rejected at parse time (`955c4e8e`, [#32377](https://github.com/ggml-org/llama.cpp/pull/32377), Nov 17; first release **b12489**). `--tensor-split` / `--fit-target` accept exactly `llama_max_devices()` values (`7804be06`, [#31435](https://github.com/ggml-org/llama.cpp/pull/31435), Nov 16; first release **b12452**). `--split-mode tensor` is rejected for Hadamard-folded models (b12779). The server accepts `repetition_penalty` as an alias for `repeat_penalty` (`c82b7988`, [#33439](https://github.com/ggml-org/llama.cpp/pull/33439), Dec 1).

### Private MCP proxy URLs (`--ui-mcp-proxy-allow-private-urls`) - - - Done (declined)

- **Upstream:** `36cd3aff` ([#32633](https://github.com/ggml-org/llama.cpp/pull/32633), Nov 20), first release **b12580**. Server-only bool, env `LLAMA_ARG_UI_MCP_PROXY_ALLOW_PRIVATE_URLS`. It lets the MCP CORS proxy reach local or private addresses (localhost, LAN, link-local); without it the proxy still refuses them. Only effective with `--ui-mcp-proxy`.
- **Local handling (2026-12-11):** skipped. Llama-GUI keeps exposing **UI MCP Proxy** (`webui_mcp_proxy`, `--ui-mcp-proxy`) but adds no control for the private-address opt-in; users who need it can pass it through custom launch arguments. The flag stays security-sensitive: it lets anyone who can reach the proxy reach localhost, LAN, and link-local addresses, so enabling it on a non-loopback host is unsafe.
- **Revisit:** only if local or LAN MCP servers become a supported GUI workflow; then add a dependent bool beside `webui_mcp_proxy` with an `introduced_after: "b12579"` gate, preview warnings when it is set without `--ui-mcp-proxy` or below b12580, and a non-loopback-host warning.

### Llama Chat agent mode without server tools (`--ui-agent`) - - - Done (deprecated upstream)

- **Upstream:** `e8906e6b` ([#33004](https://github.com/ggml-org/llama.cpp/pull/33004), Nov 25), first release **b12726**. Server-only bool, env `LLAMA_ARG_UI_AGENT`. It enables agent mode in the built-in Llama Chat with only the tools that run in the browser and MCP servers the browser reaches itself; it is not needed with `--agent`, `--tools`, or `--ui-mcp-proxy`.
- **Deprecated upstream (2026-12-11):** `f98f290a` ([#34107](https://github.com/ggml-org/llama.cpp/pull/34107), Dec 8), first release **b13111**. `--ui-agent` is still accepted but is a deprecated no-op that logs `DEPRECATED: --ui-agent is ignored`; `/props.ui_agent` was removed from the server. Llama Chat now always offers its browser-side tools and MCP servers, so the flag is no longer needed; `--agent` still enables server tools and the MCP proxy.
- **Local handling:** no GUI change (2026-12-11). Llama-GUI never exposed `--ui-agent` and does not read `/props.ui_agent`; the GUI's own Chat is unaffected. The earlier question about the **Web UI** link is resolved upstream: no flag is needed. Track eventual removal.

### TTS speaker transcript (`--tts-speaker-text`) - - - Done (declined)

- **Upstream:** `a68c6136` ([#32330](https://github.com/ggml-org/llama.cpp/pull/32330), Nov 16), first release **b12452**. `--tts-speaker-text TEXT` is the transcript of `--tts-speaker-file`, for models that need it to clone a voice. It is registered for `LLAMA_EXAMPLE_TTS` only, so `llama-server --help` does not advertise it.
- **Local handling:** declined (2026-12-04). Llama-GUI has no TTS or audio playback path. Revisit only if audio generation is added.

### DFlash2 and LiliCorr speculative types (`draft-dflash2`, `draft-lilicorr`) - - - Done (no GUI change)

- **Upstream:** `32bdc3a8` ([#32016](https://github.com/ggml-org/llama.cpp/pull/32016), Nov 14), first release **b12377**. `--spec-type` now accepts `draft-dflash2` and `draft-lilicorr` alongside `draft-dflash`. The existing `draft-dflash` value still auto-detects both variants from the draft model metadata; the new values force a specific type and reject a draft that does not match.
- **Local handling:** no GUI change (2026-12-04). The `spec_type` dropdown keeps Auto, None, Draft Simple, Draft EAGLE-3, Draft DFlash, Draft DSpark, and Draft MTP; `draft-dflash` covers DFlash2 and LiliCorr models. Add the explicit values only if users need to force a type, with a build warning below b12377 and matching updates to `draftSpeculativeTypes` and `hasDraftModelSpeculation`.

### Launch-time JSON schema in chat (`--json-schema` / `--json-schema-file`) - - - Done

- **Upstream:** `57577675` ([#31862](https://github.com/ggml-org/llama.cpp/pull/31862), Nov 29), first release **b12853**. The schema from `--json-schema` / `-j` or `--json-schema-file` / `-jf` is now passed into chat parsing instead of only building an upfront grammar. `/chat/completions` uses it, including reasoning/tool-call templates; llama.cpp drops the schema grammar when the template does not use a grammar. A request-level `response_format` or `json_schema` combined with tools now returns HTTP 400. `--grammar` / `--grammar-file` clear the stored schema, and the last constraint flag wins.
- **Local handling (2026-12-01):** `definitions-server.js` descriptions for **JSON Schema** and **JSON Schema File** document the b12853+ chat behavior. Llama-GUI never sends `response_format` or a request schema, so the new 400 cannot reject a GUI request; enabling the GUI's Chat tools with a launch-time schema makes llama-server ignore the schema rather than fail. Consider adding the template caveat ("when the model's chat template supports structured output") to those descriptions.

### llama-bench F32 KV cache (`-ctk f32` / `-ctv f32`) - - - Done

- **Upstream:** `9fcc40d3` ([#32831](https://github.com/ggml-org/llama.cpp/pull/32831), Nov 30), first release **b12854**. llama-bench replaced its local cache-type parser with `common_parse_kv_cache_type()`, so `-ctk` / `-ctv` now accept the server's full list, including `f32`. Before b12854, `f32` was rejected.
- **Local handling (2026-12-01):** `benchmark-ui.js` blocks `f32` for `-ctk` / `-ctv` on builds older than b12854 with an actionable error, and passes it through on b12854+. No other GUI change is needed because the server already accepted `f32`.

### Ignore EOS with grammar or JSON schema (`--ignore-eos`) - - - Done

- **Upstream:** `955c4e8e` ([#32377](https://github.com/ggml-org/llama.cpp/pull/32377), Nov 17), first release **b12489**. `--ignore-eos` is now rejected at argument parse time when a grammar or JSON schema is set. The sampler also rejects banning an EOG token through logit bias while a grammar is active.
- **Local handling (2026-11-20):** `flag-core.js` blocks the launch on b12489+ and warns on unknown builds when Ignore EOS and a grammar/schema are both set. Llama-GUI has no logit-bias control, so the sampler check cannot be triggered from the GUI.

### Tensor split mode rejected for Hadamard-folded models - - - Done

- **Upstream:** b12779. `--split-mode tensor` / `-sm tensor` is rejected for models with Hadamard-folded weights; use `layer` instead.
- **Local handling (2026-12-01):** the **Split Mode** description in `definitions-hardware.js` tells users to choose Layer for Hadamard-folded models on b12779+.

### Flag surface audit, 2026-11-06 → 2026-11-13 - - - Handled

- **Result:** `common/arg.cpp` at window start `bbc2e4b657` (Nov 6; 515 unique option names) and master (Nov 13; 518) differ by two additions and one removal. The remaining deltas are the already-tracked `--moe-cache-cpu-share`, `--ple`, and `--shard`.
  - Added `--allow-unauthenticated-tools` (server; env `LLAMA_ARG_ALLOW_UNAUTHENTICATED_TOOLS`) in `a1a68eb7` ([#32113](https://github.com/ggml-org/llama.cpp/pull/32113), Nov 12) — first release **b12340**.
  - Added `--media-allow-private-urls` (server; env `LLAMA_ARG_MEDIA_ALLOW_PRIVATE_URLS`) in `8954f194` ([#32115](https://github.com/ggml-org/llama.cpp/pull/32115), Nov 12) — first release **b12340**.
  - Removed `-dt` / `--defrag-thold` in `8ca5a800` ([#30565](https://github.com/ggml-org/llama.cpp/pull/30565), Nov 12) — first release **b12347**.
- **Enum and `set_examples` changes:** `f8_e4m3` joined the `--cache-type-k` / `--cache-type-v` and draft cache type values (first release **b12274**). `--tts-lang` and `--tts-voice` now include `LLAMA_EXAMPLE_SERVER` (first release **b12261**), so `llama-server --help` advertises them. `--ui-mcp-proxy` and `--cors-origins` help text changed without option-name changes.
- **No local action:** `common/sampling.{h,cpp}` are identical across the window, and the `--tools` value list and built-in `--chat-template` list are unchanged.

### Server tools on non-loopback hosts require authentication (`--allow-unauthenticated-tools`) - - - Done

- **Upstream:** `a1a68eb7` ([#32113](https://github.com/ggml-org/llama.cpp/pull/32113), Nov 12), first release **b12340**. `llama-server` now exits at startup when built-in tools, MCP servers (`--mcp-servers-config` / `--mcp-servers-json`), or `--ui-mcp-proxy` are enabled, every `--host` is non-loopback, and no `--api-key` is set. Loopback means `localhost`, `::1`, `127.*`, or a `.sock` path. The new flag opts out of that refusal.
- **Local handling (2026-11-13):** MCP Settings exposes **Allow Unauthenticated Tools** (`allow_unauthenticated_tools`, default off, `introduced_after: "b12339"` so older builds stay below the compatibility exemption). The command preview warns on b12340+ when the launch would be rejected and names the three fixes (API key, loopback host, or the new flag), and warns when the opt-in flag is enabled on an older build that does not accept it. The **Built-in Tools** and **UI MCP Proxy** descriptions document the requirement.

### FP8 KV cache types (`f8_e4m3`) - - - Done

- **Upstream:** `202c1a22` ([#28392](https://github.com/ggml-org/llama.cpp/pull/28392), Nov 10), first release **b12274**. `f8_e4m3` is accepted by `--cache-type-k` / `-ctk`, `--cache-type-v` / `-ctv`, and the draft equivalents. The model must carry K/V cache scale tensors; MLA and the direct-cache-consumer architectures abort with "FP8 cache is not supported for architecture", and quantized V still requires Flash Attention.
- **Local handling (2026-11-13):** `CACHE_TYPE_OPTIONS` now includes **FP8 (E4M3)**, which updates the main and draft cache type controls from the single shared list. The command preview warns when `f8_e4m3` is selected on a build older than b12274. Model compatibility cannot be checked from the GUI; unsupported architectures fail at server start with upstream's error.

### Private media URLs (`--media-allow-private-urls`) - - - Done (declined)

- **Upstream:** `8954f194` ([#32115](https://github.com/ggml-org/llama.cpp/pull/32115), Nov 12), first release **b12340**. `http(s)` media URLs (`image_url`, `input_audio`, `input_video`) must now resolve to public addresses; local and private addresses are refused unless this server-only flag is passed. `--ui-mcp-proxy` similarly refuses local and private MCP addresses.
- **Local handling:** declined (2026-11-13). Chat sends image attachments as base64 `data:` URLs (`ui/js/chat/chat-images.js`) and never asks `llama-server` to fetch an `http(s)` media URL, so the new restriction cannot reject a GUI request. Revisit if URL-based attachments are added.

### Deprecated KV defragmentation threshold removed (`-dt` / `--defrag-thold`) - - - Done

- **Upstream:** `8ca5a800` ([#30565](https://github.com/ggml-org/llama.cpp/pull/30565), Nov 12), first release **b12347**. The long-deprecated no-op option is gone from `common/arg.cpp`.
- **Local handling (2026-11-13):** Llama-GUI never exposed it. `-dt` / `--defrag-thold` were removed from `_ESTIMATE_VALUE_FLAGS` in `backend/services/process_manager.py`, so custom-argument usage is dropped before the `llama-fit-params` memory estimate instead of being forwarded to a newer binary that rejects it.

### Flag surface audit, 2026-10-30 → 2026-11-06 - - - No local changes needed

- **Result:** flag sets parsed from `common/arg.cpp` at the window-start commit 36a0e2ff, b12024, b12167, b12173, and master are identical — 513 names, no additions, removals, renames, enum-value changes, or `set_examples` group changes. `common/sampling.{h,cpp}` are also unchanged, so the GUI's sampler option list needs no update. The only `arg.cpp` edits in the window are plumbing: HF token restricted to `huggingface.co` hosts (`bbc2e4b6`), path-helper removals (`a34de861`, `52e53a76`), and the Windows argv-manifest change already tracked below (`aa588a34`). Pre-window additions (`--tts-voice`, `--models-memory-margin`) remain documented below.

### CUDA 13.4 packages retired in favor of 13.5 - - - Done

- **Upstream:** `3ed7284f` ([#31788](https://github.com/ggml-org/llama.cpp/pull/31788), 2026-11-06) bumps CUDA 13 release builds from 13.4 to 13.5. The last release publishing `cuda-13.4` is b12167 (2026-11-06 09:45Z); the first publishing `cuda-13.5` is **b12170** (2026-11-06 13:50Z). CUDA 12.4 (Windows x64) and 12.8 (Linux x64) are unchanged.
- **Local handling (2026-11-06):** `build_backend_specs()` adds a non-legacy `cuda-13.5` spec for Windows x64 and marks `cuda-13.4` with `legacy: True`; discovery covers Linux x64 and Windows arm64. `official_backends.RETIRED_PACKAGES` now includes `cuda-13.4`, so retained release records cannot keep offering it for new installs. CUDA 13.5 is the only non-legacy CUDA entry offered for new installs; the Backend dropdown keeps the previous or installed selection rather than auto-selecting 13.5, and `/api/status` hides 13.4 unless it is the configured backend or the recorded `official_install.backend`.
- **Saved 13.4 installs:** there are no newer 13.4 assets, so the spec now preserves repair and activate only. Updates resolve up to b12167 while that release is inside the 300-release lookback; after that the update route reports "No compatible release found for the installed backend" and directs the user to Install to switch to 13.5. No automatic backend migration is performed.

### CUDA 13.3 and ROCm 7.14 packages retired from releases - - - Done

- **Upstream:** The last release with a CUDA 13.3 package was b11070 (2026-09-21); the last with a ROCm 7.14 package was b10766 (2026-09-02). Recent releases, including b12024 (2026-10-31), publish only CUDA 12.4 (Windows x64), CUDA 12.8 (Linux x64), CUDA 13.4 (Windows/Linux, x64 and arm64; 13.5 from b12170), and ROCm 10.0 (Windows/Linux x64).
- **Local handling:** `build_backend_specs()` marks `cuda-13.3`, `hip` (Windows ROCm 7.14), and `rocm` (Linux ROCm 7.14) with `legacy: True`. The specs remain so saved installs can update, repair, and activate, but `/api/status` drops them from `available_backends` unless the id is the active `backend` or the `official_install.backend` that switching to a custom backend records; that keeps **Activate Existing** reachable for a retired official install. Discovery marks the retired package IDs itself (`official_backends.RETIRED_PACKAGES`), so release records retained in `llama/official-backends.json` cannot resurrect them on platforms without built-in specs (Linux x64, Windows arm64). Remove an ID from that set if upstream republishes the package.

### TTS voice selection (`--tts-voice`) - - - Done (declined)

- **Upstream:** [ggml-org/llama.cpp#31257](https://github.com/ggml-org/llama.cpp/pull/31257), merged October 27, 2026 as `19ff817`.
- **New flag surface:** `--tts-voice VOICE` (string, model-dependent; `female` / `male` for LFM3-Audio). It was originally registered with `LLAMA_EXAMPLE_TTS` only; `203b5f40` ([#31982](https://github.com/ggml-org/llama.cpp/pull/31982), Nov 10) added `LLAMA_EXAMPLE_SERVER`, so releases from **b12261** advertise `--tts-lang`, `--tts-voice`, and the other `--tts-*` flags in `llama-server --help`. `08f945ff` ([#31763](https://github.com/ggml-org/llama.cpp/pull/31763)) also added the OpenAI-compatible `/v1/audio/speech` endpoint. The original commit adds an optional `voice` field to `POST /tts` and documents model-specific `--tts-lang` codes (no flag change).
- **Local handling:** declined (2026-10-30, re-confirmed 2026-11-13). Llama-GUI launches `llama-server` but has no TTS / audio playback path, so there is no control or launch argument. Revisit only if audio generation is added.

### Windows argv encoding relies on the app manifest

- **Upstream:** `d63fbfe` ([#31329](https://github.com/ggml-org/llama.cpp/pull/31329), October 30, 2026) embeds an app manifest in all Windows executables; `aa588a3` ([#31417](https://github.com/ggml-org/llama.cpp/pull/31417)) then removes the runtime `CommandLineToArgvW` reconstruction from `common/arg.cpp`.
- **Effect:** Windows builds at or above these commits get UTF-8 `argv` from the manifest, while older or custom binaries built without it lose the runtime repair. Llama-GUI needs no change, but non-ASCII model paths on custom Windows builds may regress.

### Router device memory margin (`--models-memory-margin`) - - - Done (declined)

- **Upstream:** [ggml-org/llama.cpp#21231](https://github.com/ggml-org/llama.cpp/pull/21231), merged October 27, 2026 as `85cc432e`; **first release b11930**.
- **New flag surface:** `--models-memory-margin N` — `llama-server` only, router mode, int MiB of device memory kept free per device (default `0` = disabled), env `LLAMA_ARG_MODELS_MEMORY_MARGIN`. It drives the new `common/fit.cpp` accounting: LRU router models are unloaded until the incoming model fits.
- **Local handling:** deliberately declined (2026-10-27). Llama-GUI launches `llama-server` in single-model mode and exposes no router flags (`--models-dir`, `--models-preset`, `--models-max`, `--models-autoload` are all absent from `ui/js/` and the launch path), so no control is needed. If router/multi-model support is added, expose this beside `--models-max` with an `introduced_after: "b11930"` gate.
- **Out-of-window check (2026-10-20 → 2026-10-27):** flag sets parsed from `common/arg.cpp` at b11747 (511 flags) and at master (512) differ by this flag only — no removals, renames, or enum value changes. Non-flag behavior worth knowing: `-sm` / `--split-mode tensor` is now denied for the `MELLUM` and `FLINT` architectures (`30322097`), and grammar/Jinja/JSON-schema handling is hard-capped at 128 nesting levels (`48c9f08b`).

### Draft physical batch size — release compatibility window -- implemented

- **Upstream:** [ggml-org/llama.cpp#30459](https://github.com/ggml-org/llama.cpp/pull/30459), merged October 14, 2026 as `3fb4767`.
- **Local handling:** Configure → Speculative Decoding exposes **Draft Physical Batch Size** (`--spec-draft-n-ubatch`) for server and CLI. Blank omits the argument; 0 inherits the target physical batch size. Smaller values can reduce draft compute-buffer VRAM. The setting is retained but omitted when speculation is disabled or only ngram methods are active.
- **Compatibility:** Verified against upstream `common/arg.cpp` at each release tag (2026-10-25): releases b11515 through b11628 do not contain the flag, b11629 was never published, and **b11630 is the first release advertising it**. The definition's temporary `introduced_after: "b11628"` allows known older builds (including the CI pin b11515) to omit it in the compatibility check; newer and unknown builds remain strict.
- **Remaining:** Update the CI binary pin (`tests/llama-cpp-pin.json`, still b11515) to a release at or above b11630 with its checksum and a compat run, then remove `introduced_after` and its compatibility exemption once the supported floor includes b11630.

### Direct reads for lazy embedding tables (`--lazy-mode on-direct`) - - - Done

- **Upstream:** [ggml-org/llama.cpp#28136](https://github.com/ggml-org/llama.cpp/pull/28136).
- **Status:** Resolved as declined upstream (verified 2026-10-25). The PR chain ended without the enum value: #28136 was closed 2026-09-25 superseded by [#29030](https://github.com/ggml-org/llama.cpp/pull/29030), which was closed 2026-10-06 superseded by [#29599](https://github.com/ggml-org/llama.cpp/pull/29599) ("llama: llama_prefetch_rows"), merged 2026-09-30 as `185103d`. The merged result adds an internal row-prefetch API only; upstream `--lazy-mode` / `-lzm` still accepts just `on`, `auto`, and `off`, so `on-direct` will never appear in an official release.
- **Behavior:** Reads needed rows from eligible per-layer embedding tables explicitly instead of relying on memory-mapped page faults. This aims to improve prompt processing when the tables are not already cached; performance depends on hardware and workload.
- **Local handling:** The `on-direct` option stays in the Configure → Advanced **Lazy Mode** dropdown (`tensor_read_lazy` in `ui/js/flags/definitions-server.js`) for custom builds that carry the author's branch, labelled experimental; Auto remains the default. Help text was corrected (2026-10-25) to state the PRs were closed without merging and upstream accepts only `on`/`auto`/`off`. Remove the option if it should be limited to upstream-supported values.

### Legacy load flags removed in favor of --load-mode - - - Done

- **Upstream:** b10875, Sep 9 (PR #28334): `--mmap` / `--no-mmap`, `--mlock`, and `-dio` / `-ndio` / `--direct-io` / `--no-direct-io` removed from `llama-cli` / `llama-server` in favor of `--load-mode`. Installed b10917 `--help` output confirms `llama-bench` / `llama-perplexity` also only advertise `--load-mode`.
- **Status:** Implemented (2026-09-11). `--load-mode` was already the default (`auto`); the legacy `mmap`, `mlock`, and `direct_io` definitions are retained for builds at or below b10874 with updated descriptions pointing at `--load-mode`. Explicit load-mode selection still suppresses the legacy arguments via `shouldOmitLegacyLoadFlag()`. On b10875+ (gated by the installed build tag from `/api/status`, like the reasoning-effort gate), emitting a removed flag — via Legacy controls or custom args — adds a warn-only hint to select a `--load-mode` instead; older, custom, and unknown tags stay silent. Benchmark commands translate the legacy toggles on b10875+: perplexity Memory Mapping off emits `--load-mode none` instead of `--no-mmap`; llama-bench mmap on/off emits `--load-mode mmap` / `none` instead of `-mmp 1/0`; Direct I/O on emits `--load-mode dio` instead of `-dio 1`, and off emits nothing. The legacy definitions carry `removed_in: "b10875"`, which `llama_flags_supported_unit.cjs` honors by exempting them when the probed binary's build (parsed from `--version`) is at or above the tag.
- **Remaining:** removal of the legacy definitions and their `removed_in` exemptions once the supported binary floor is past b10875.

### Native reasoning-effort support — residual compatibility window - - - Done

- **Upstream:** [ggml-org/llama.cpp#26941](https://github.com/ggml-org/llama.cpp/pull/26941), merged on 2026-08-14 as commit `7e4c0a9`, first release `b10434`.
- **Status:** Implemented (2026-08-19). The Default Reasoning Effort control emits native `--reasoning-effort LEVEL` on b10434+ (gated by the installed build tag from `/api/status`), Chat sends top-level `reasoning_effort` with the nested `chat_template_kwargs` fallback, and `/props` `chat_template_caps.supports_reasoning_effort` drives a Chat sidebar hint via the new `GET /api/llama/props` proxy.
- **Remaining:** the dual paths stay until the supported binary floor makes them dead code — the legacy merged-kwargs launch path (`flag-core.js`) and the nested `chat_template_kwargs` copy in Chat requests (`chat-request.js` `getChatThinkingParams`) can then be removed in one sweep.
- **Upstream caution:** [ggml-org/llama.cpp#27023](https://github.com/ggml-org/llama.cpp/issues/27023) remains open and reports Low/High having no effect on some models in an earlier build. Smoke-test levels visibly before treating them as verified on a given model.

### Fork-only acceptance-based draft sizing (`--spec-draft-adaptive`)

- **Implementation:** [LaurentZuijdwijk/llama.cpp `common/arg.cpp`](https://github.com/LaurentZuijdwijk/llama.cpp/blob/master/common/arg.cpp#L3999-L4005).
- **Status:** Implemented in that fork but absent from upstream `ggml-org/llama.cpp` as of 2026-08-25. It is a default-off boolean available to `llama-speculative`, `llama-server`, and `llama-cli`, with env `LLAMA_ARG_SPEC_DRAFT_ADAPTIVE`.
- **Behavior:** Sizes each draft from measured acceptance instead of always drafting the `--spec-draft-n-max` token count. This is separate from the open upstream adaptive-MTP proposal tracked below.
- **Local handling:** Llama-GUI exposes the checkbox in the temporary **Experimental** Configure category. The definition carries `fork_only: true`, so `tests/frontend/llama_flags_supported_unit.cjs` skips it when comparing GUI flags against an installed binary's `--help`. When this exact feature merges upstream, re-verify its spelling and semantics, then move the control into **Speculative Decoding** and drop `fork_only`.

### Adaptive MTP draft depth (`draft-mtp-adaptive`)

- **Upstream:** [ggml-org/llama.cpp#27210](https://github.com/ggml-org/llama.cpp/pull/27210) (branch `stew675:adaptive-mtp`; head moved `77cd0e8` → `c1c2b28` since this was first tracked). The `08ae079..77cd0e8` range linked in tracking is a final commit: it gates the adaptive range validation on adaptive mode so plain `draft-mtp` no longer aborts when the effective `n_max` is below the default floor of 3 (e.g. `--spec-draft-n-max 2`), and improves the abort message when `n_max` was capped by the model's MTP layer count.
- **Status:** Open, not merged (re-checked 2026-10-25; head `c1c2b28`). Awaiting review from `ggerganov`; labels `server`, `testing`. Third-party backports already exist (e.g. giveen/llama-cpp-turboquant `4be91d6`), so flag spellings are circulating before an upstream release. The flag surface below was verified against head `77cd0e8`; re-verify against the merged commit.
- **Why this matters:** Adaptive MTP draft depth auto-tunes speculative depth per workload: deep drafts for highly predictable content (code recall, repeated phrasing) and shallow drafts for hard prose/reasoning where deep drafts mostly miss. PR benchmarks show coding throughput ~86 t/s adaptive vs ~79 t/s fixed depth 3 (Qwen3.8-27B Q8_0, ROCm), with no regression floor on prose. Recommended upstream config: `--spec-type draft-mtp-adaptive --spec-draft-n-max 12`.
- **New user-facing CLI surface (verified against PR head `common/arg.cpp`):**
  1. **New `--spec-type` enum value `draft-mtp-adaptive`.** Maps to the new `COMMON_SPECULATIVE_TYPE_DRAFT_MTP_ADAPTIVE` enum (type count 11 → 12; `--spec-type` help is generated from the type list, so the new value appears automatically). Available in `llama-speculative`, `llama-server`, `llama-cli`; env `LLAMA_ARG_SPEC_TYPE`. Like `draft-mtp`, it sets `load_mtp` so MTP layers load from the main model (no separate draft model). The type works alongside the other `--spec-type` combinability rules (comma-separated list).
  2. **New flag `--spec-draft-n-min-adaptive N` (int).** Help text: "minimum adaptive MTP draft depth; the depth starts here and never drops below it (default: 3)". Default `3` (`common_params_speculative_draft::n_min_adaptive`). Available in `llama-speculative`, `llama-server`, `llama-cli`; env `LLAMA_ARG_SPEC_DRAFT_N_MIN_ADAPTIVE`. Only meaningful with `draft-mtp-adaptive`; ignored by plain `draft-mtp` after the final fix commit. Validation at init: must be in `[1, n_max]`, otherwise the server aborts with `invalid adaptive draft range: n_min_adaptive=…, n_max=…`; if `n_max` was internally capped by the model MTP layer count, the abort says so and suggests `--spec-draft-n-min-adaptive ≤ <MTP layer count>`.
  3. **Changed semantics of existing flags under the new type (no new flag names):**
     - `--spec-draft-n-max` becomes the **ceiling** of the adaptive depth range (its normal default `3` still applies, so users wanting deep adaptation must raise it, e.g. `12`). Internally still capped at the model's MTP layer count when chained heads are used (multi-layer MTP, non-shared memory).
     - `--spec-draft-n-min` is **independent** of the adaptive depth and keeps its old meaning (minimum draft length to verify) only for the non-adaptive spec types; the generic `n_min` draft cutoff is explicitly skipped for `draft-mtp-adaptive`.
- **Controller algorithm (new file `common/speculative-adaptive.h`, useful for UI help text):** per-sequence hysteresis state machine. Cold-start depth = floor `max(1, n_min_adaptive)` clamped to `n_max`. Climb: one step up after `climb_threshold(depth)` consecutive verifies that accepted every drafted token — thresholds are 2 at depth 1, 4 at depth 2, 6 at depth 3, then 5/4/3/2 from depth 4 upward (fast early and at depth, sticky around 3 where marginal acceptance collapses). Drop: every miss adds `n_draft − n_accepted` to a pressure accumulator; one step down when it reaches `max(depth * 5, 20)`, then resets; a full accept clears pressure; at the floor no pressure accumulates. Truncated-but-fully-accepted drafts count as full accepts; only drafts produced by the MTP implementation update the controller (`is_other` results from other speculators are ignored). Depth changes log `adaptive draft depth seq …: A -> B` at spec debug level.
- **Upstream tests:** new `tests/test-speculative-adaptive.cpp` (registered in `tests/CMakeLists.txt`) plus arg-parser cases in `tests/test-arg-parser.cpp` asserting the default `3`, explicit parse of `--spec-draft-n-min-adaptive 5`, and `--spec-type draft-mtp-adaptive` → `COMMON_SPECULATIVE_TYPE_DRAFT_MTP_ADAPTIVE`.
- **Planned local implementation (after merge, once a bundled/downloaded binary advertises the flag):**
  1. Add `{ value: "draft-mtp-adaptive", label: "Draft MTP (Adaptive Depth)" }` (or similar) to the `spec_type` enum options in `ui/js/flags/definitions-speculative.js`; it shares the existing `--spec-type` flag and the ngram-mod stacking control already emits duplicate `--spec-type` values, so no second control is needed.
  2. Add a `--spec-draft-n-min-adaptive` int flag definition (category `speculative`, `tool: "both"`, min 1, placeholder "llama.cpp default", default 3 upstream) beside `draft_min`/`draft_max`; surface it only when the spec type includes `draft-mtp-adaptive`.
  3. Consider a hint on the `draft_max` (Draft Tokens) control that with `draft-mtp-adaptive` it sets the adaptive ceiling and upstream recommends ~12, and that `draft_min` does not apply to the adaptive type.
  4. Run `npm run test:flag-definitions` and `npm run test:frontend`; update `docs/directory.md` script/flag notes only if structure changes.
- **Cautions:**
  - Do not ship the enum/flag before the supported binary floor includes the merge commit; older binaries will reject the unknown `--spec-type` value / flag at launch. Confirm via `llama-server --help` as with `--reasoning-effort` above.
  - The PR description body contains a typo (`--spec-draft-n-min-adpative`); the actual flag name is `--spec-draft-n-min-adaptive`.
  - The PR is still open and could be reshaped by maintainer review (a related adaptive-length effort exists in PR #25726 / Us5rName's rolling-window branch); re-verify exact flag names, defaults, and help text against the merged commit before implementing.

### MoE host-cache CPU share (`--moe-cache-cpu-share`)

- **Upstream:** [b12191](https://github.com/ggml-org/llama.cpp/releases/tag/b12191) includes [ggml-org/llama.cpp#30966](https://github.com/ggml-org/llama.cpp/pull/30966). Verified against the release's `common/arg.cpp` and [MoE cache documentation](https://github.com/ggml-org/llama.cpp/blob/b12191/docs/moe-cache.md) on 2026-11-09.
- **Flag surface:** `--moe-cache-cpu-share F` accepts a float from 0 to 1 (default 0, env `LLAMA_ARG_MOE_CACHE_CPU_SHARE`). Once the GPU cache is full, the CPU computes this fraction of cache misses from host experts instead of uploading them. Cache hits still run on the GPU. It requires an enabled `--moe-cache-mib` cache and CPU-resident experts.
- **Local handling:** implemented in GPU / Acceleration, directly below CPU MoE Layers. Blank/0 omits the flag so default launches remain compatible with older builds. Positive values require b12191 or newer.
- **Compatibility:** b12190's `common/arg.cpp` does not advertise this flag. Temporary `introduced_after: "b12190"` permits known older builds (including the CI pin b11515) to omit it in compatibility checks; newer and unknown builds remain strict. Remove this exemption after advancing the supported binary floor and CI pin to b12191 or newer.
- **Not GUI flag surface:** `LLAMA_MOE_CACHE_TRACE`, [moe-cache-tune.py](https://github.com/ggml-org/llama.cpp/blob/b12191/scripts/moe-cache-tune.py), and upstream cache documentation remain upstream diagnostics/tuning tools.

### Additional GGUF shards / PLE (`--shard`, alias `--ple`)

- **Upstream:** [ggml-org/llama.cpp#31185](https://github.com/ggml-org/llama.cpp/pull/31185), merged November 9, 2026 as `5f490d7bfe78844e6390c869454c149fd7e003a8`. Verified against that commit's `common/arg.cpp`: both aliases accept CSV paths, repeated occurrences append files, and the environment variable is `LLAMA_ARG_SHARD`.
- **Local handling:** Configure → Model exposes an ordered file list before Draft Model, saved as `model_shards`. Both CLI and server emit repeated `--shard` arguments with each path CSV-escaped. Blank lists emit nothing; custom argument warnings recognize `--ple` as UI-managed too. The removed proposal for a shard-count mismatch flag is not exposed.
- **Compatibility:** b12191's `common/arg.cpp` does not advertise the flag. Temporary `introduced_after: "b12191"` allows known older binaries, including CI's b11515 pin, to lack it; newer and unknown binaries remain strict. Known builds through b12191 show an update warning when either alias is used. Custom builds are allowed for backports. Remove the exemption when the supported binary floor includes this change.

Last checked: 2026-12-11 (flag surface audited b12992 → b13190/master; changes verified against release tags b13101, b13111, and b13171, and tagged build b13177 which has no published release yet).
