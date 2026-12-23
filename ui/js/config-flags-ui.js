// Configure tab: flag rendering, search/filter, expand/collapse state, type-specific
// input builders, input restoration, and high-risk multi_enum warnings.
(function () {
    window.LlamaGui = window.LlamaGui || {};

    let openCategories = new Set();
    let openSubmenus = new Set();
    let savedOpenSubmenus = null;
    let configSearchQuery = "";
    let changesOnly = false;
    let dependencies = {};
    let tensorBufferTypesPromise = null;
    let tensorBufferTypesState = { buffers: ["CPU"], default: "CPU", detail: "" };

    const MOE_EXPERT_OVERRIDE_PATTERN = "blk.*.ffn_.*_exps.weight";
    const PLE_CPU_OVERRIDE = "per_layer_token_embd=CPU";
    const PLE_CPU_OFFLOAD_LABEL = "Offload PLE / engram weights to CPU";

    function configure(options) {
        dependencies = Object.assign({}, dependencies, options || {});
    }

    function getFlagCore() {
        return window.LlamaGui.flagCore;
    }

    function getFlagValues() {
        const core = getFlagCore();
        return core ? core.getFlagValues() : {};
    }

    function getCurrentTool() {
        const core = getFlagCore();
        return core ? core.getCurrentTool() : "llama-server";
    }

    function getGroups() {
        const getFlagsByCategory = dependencies.getFlagsByCategory || window.getFlagsByCategory;
        return getFlagsByCategory(getCurrentTool());
    }

    function openMatchingSearchSections() {
        const groups = getGroups();
        openCategories = new Set(Object.keys(groups));
        openSubmenus = new Set();
        for (const [catId, group] of Object.entries(groups)) {
            const categoryMatches = group.name.toLowerCase().includes(configSearchQuery);
            for (const flag of group.flags) {
                const submenu = String(flag.submenu || "").trim();
                if (submenu && (categoryMatches || flagMatchesSearch(flag, configSearchQuery))) {
                    openSubmenus.add(`${catId}::${submenu}`);
                }
            }
        }
    }

    function initConfigControls() {
        const environmentInput = document.getElementById("environment-variables");
        environmentInput?.addEventListener("input", () => {
            getFlagCore().setFlagValue("custom_env", environmentInput.value.trim() ? environmentInput.value : undefined);
        });
        const search = document.getElementById("config-search");
        if (!search) return;

        const clearSearch = () => {
            search.value = "";
            configSearchQuery = "";
            if (savedOpenSubmenus !== null) {
                openSubmenus = savedOpenSubmenus;
                savedOpenSubmenus = null;
            }
            renderFlags();
            search.focus();
        };

        search.addEventListener("input", dependencies.debounce(() => {
            const previousQuery = configSearchQuery;
            configSearchQuery = search.value.trim().toLowerCase();
            if (configSearchQuery) {
                if (!previousQuery) {
                    savedOpenSubmenus = openSubmenus;
                }
                openMatchingSearchSections();
            } else if (previousQuery && savedOpenSubmenus !== null) {
                openSubmenus = savedOpenSubmenus;
                savedOpenSubmenus = null;
            }
            renderFlags();
        }, 200));

        search.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && (search.value || configSearchQuery)) {
                e.preventDefault();
                clearSearch();
            }
        });

        document.getElementById("btn-clear-search").addEventListener("click", clearSearch);

        const resetDialog = document.getElementById("config-reset-dialog");
        document.getElementById("btn-config-reset").addEventListener("click", () => {
            resetDialog.returnValue = "cancel";
            resetDialog.showModal();
        });
        resetDialog.addEventListener("close", () => {
            if (resetDialog.returnValue !== "reset") return;
            getFlagCore().applyFlagValues({});
            dependencies.showToast("Configuration reset to defaults.", "success");
        });

        document.getElementById("btn-configure-hf-download").addEventListener("click", () => {
            dependencies.switchTab("quick-launch");
            const repoInput = document.getElementById("hf-repo-input");
            if (repoInput) repoInput.focus();
        });

        document.getElementById("btn-expand-all").addEventListener("click", () => {
            const groups = getGroups();
            openCategories = new Set(Object.keys(groups));
            openSubmenus.clear();
            for (const [catId, group] of Object.entries(groups)) {
                for (const flag of group.flags) {
                    const submenu = String(flag.submenu || "").trim();
                    if (submenu) {
                        openSubmenus.add(`${catId}::${submenu}`);
                    }
                }
            }
            renderFlags();
        });

        document.getElementById("btn-collapse-all").addEventListener("click", () => {
            openCategories.clear();
            openSubmenus.clear();
            renderFlags();
        });

        document.getElementById("config-changes-only").addEventListener("change", (event) => {
            changesOnly = event.target.checked;
            if (changesOnly) openMatchingSearchSections();
            renderFlags();
        });
        document.getElementById("config-revert-changes").addEventListener("click", () => {
            const runtime = getComparisonRuntime();
            const comparison = getFlagCore().compareLaunchSettings(runtime);
            const patch = {};
            for (const { flag } of comparison.changes) patch[flag.id] = runtime.launch_settings.flags[flag.id] ?? undefined;
            getFlagCore().setMultipleFlagValues(patch);
            document.getElementById("config-changes-only").focus();
        });
        document.getElementById("flags-container").addEventListener("focusout", () => {
            if (changesOnly) requestAnimationFrame(refreshComparison);
        });
        document.getElementById("config-restart").addEventListener("click", restartWithChanges);
    }

    async function restartWithChanges() {
        const lifecycle = dependencies.processLifecycle;
        const state = lifecycle.getSnapshot();
        const generation = Number(state.activeRuntime && state.activeRuntime.generation);
        if (state.busy || state.activeRuntime?.tool !== "llama-server" || getCurrentTool() !== "llama-server"
            || !Number.isSafeInteger(generation) || generation < 1) return;
        const errorMessage = document.getElementById("config-restart-error");
        errorMessage.textContent = "";
        errorMessage.classList.add("hidden");
        try {
            // Launch the validated snapshot; later edits remain pending.
            const outcome = await lifecycle.restart(dependencies.buildLaunchRequest, generation);
            if (!outcome.ok && !outcome.cancelled) {
                errorMessage.textContent = outcome.error || "Could not restart the server.";
                errorMessage.classList.remove("hidden");
                if (outcome.status?.running) dependencies.resumeRuntimePolling(outcome.status);
            }
        } catch (error) {
            console.warn("Configure restart failed", error);
            errorMessage.textContent = "Could not restart the server. Check Monitor for details.";
            errorMessage.classList.remove("hidden");
        } finally {
            refreshComparison();
        }
    }

    function resetOpenCategories() {
        openCategories.clear();
        openSubmenus.clear();
        savedOpenSubmenus = null;
        if (configSearchQuery) {
            savedOpenSubmenus = new Set();
            openMatchingSearchSections();
        }
    }

    function flagMatchesSearch(flag, query) {
        if (!query) return true;

        const terms = [
            flag.flag,
            ...(flag.aliases || []),
            flag.label,
            flag.id,
            flag.desc,
            flag.short_desc,
            flag.beginner_tip,
            flag.submenu,
        ];

        if (flag.id === "override_tensor") {
            terms.push("moe", "expert", "experts", "tensor buffer", "cuda", "gpu", "accelerator");
            terms.push(PLE_CPU_OFFLOAD_LABEL, "ple shards", PLE_CPU_OVERRIDE);
        }

        if (Array.isArray(flag.options)) {
            for (const opt of flag.options) {
                terms.push(opt.label, opt.value);
            }
        }

        return terms
            .filter(Boolean)
            .some(v => String(v).toLowerCase().includes(query));
    }

    function getFlagDescriptionParts(flag) {
        const full = String((flag && flag.desc) || "").trim();
        const short = String((flag && flag.short_desc) || "").trim();

        if (short) {
            return {
                summary: short,
                details: full && full !== short ? full : "",
            };
        }
        if (!full) return { summary: "", details: "" };

        const sentenceMatch = full.match(/^(.+?[.!?])(?:\s|$)/);
        let summary = sentenceMatch ? sentenceMatch[1].trim() : full;

        if (summary.length > 140) {
            summary = summary.slice(0, 137).trimEnd() + "...";
        }

        const details = full !== summary ? full : "";
        return { summary, details };
    }

    function renderFlags() {
        const container = document.getElementById("flags-container");
        if (!container) return;
        container.innerHTML = "";
        const groups = getGroups();

        let visibleGroups = 0;

        for (const [catId, group] of Object.entries(groups)) {
            const categoryMatches = group.name.toLowerCase().includes(configSearchQuery);
            const visibleFlags = configSearchQuery
                ? group.flags.filter(f => categoryMatches || flagMatchesSearch(f, configSearchQuery))
                : group.flags;

            if (visibleFlags.length === 0) {
                continue;
            }

            visibleGroups += 1;

            const acc = document.createElement("div");
            acc.className = "accordion";
            acc.dataset.categoryId = catId;

            const heading = document.createElement("h3");
            heading.className = "accordion-heading";
            const header = document.createElement("button");
            header.type = "button";
            header.className = "accordion-header";
            const countText = visibleFlags.length === group.flags.length
                ? `${group.flags.length} ${group.flags.length === 1 ? "setting" : "settings"}`
                : `${visibleFlags.length} of ${group.flags.length} settings`;

            const arrow = document.createElement("span");
            arrow.className = "arrow";
            arrow.textContent = "\u25B6";
            arrow.setAttribute("aria-hidden", "true");

            const title = document.createElement("span");
            title.className = "accordion-title";
            title.textContent = group.name;

            const count = document.createElement("span");
            count.className = "count";
            count.textContent = countText;
            count.dataset.settingCount = countText;

            header.appendChild(arrow);
            header.appendChild(title);
            header.appendChild(count);

            const body = document.createElement("div");
            body.className = "accordion-body";
            body.id = `flag-category-${catId}`;
            header.setAttribute("aria-controls", body.id);
            header.setAttribute("aria-expanded", String(openCategories.has(catId)));

            if (openCategories.has(catId)) {
                header.classList.add("open");
                body.classList.add("open");
            }

            header.addEventListener("click", () => {
                header.classList.toggle("open");
                body.classList.toggle("open");
                header.setAttribute("aria-expanded", String(body.classList.contains("open")));
                if (body.classList.contains("open")) {
                    openCategories.add(catId);
                } else {
                    openCategories.delete(catId);
                }
            });

            if (catId === "sampling") {
                body.appendChild(dependencies.createSamplerPresetControls());
            }

            const topLevelFlags = visibleFlags.filter(f => !String(f.submenu || "").trim());
            const submenuMap = new Map();
            for (const f of visibleFlags) {
                const submenu = String(f.submenu || "").trim();
                if (!submenu) continue;
                if (!submenuMap.has(submenu)) submenuMap.set(submenu, []);
                submenuMap.get(submenu).push(f);
            }

            for (const f of topLevelFlags) {
                body.appendChild(createFlagRow(f));
            }

            for (const [submenuName, submenuFlags] of sortSubmenus(submenuMap, group.submenuOrder)) {
                body.appendChild(createSubmenuBlock(catId, submenuName, submenuFlags));
            }

            heading.appendChild(header);
            acc.appendChild(heading);
            acc.appendChild(body);
            container.appendChild(acc);
        }

        if (visibleGroups === 0) {
            const empty = document.createElement("div");
            empty.className = "flags-empty";
            empty.textContent = "No configuration options match your search.";
            container.appendChild(empty);
        }

        restoreFlagInputs();
        refreshComparison();
        dependencies.refreshQuickLaunchUI();
    }

    // Orders submenu blocks by the category's optional submenuOrder hint. Names not listed
    // there keep their definition order and sort after every listed name.
    function sortSubmenus(submenuMap, submenuOrder) {
        const entries = Array.from(submenuMap.entries());
        if (!Array.isArray(submenuOrder) || submenuOrder.length === 0) return entries;

        const rank = new Map(submenuOrder.map((name, index) => [name, index]));
        const unlisted = submenuOrder.length;
        return entries
            .map((entry, index) => ({ entry, index, rank: rank.has(entry[0]) ? rank.get(entry[0]) : unlisted }))
            .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
            .map(item => item.entry);
    }

    function createSubmenuBlock(categoryId, submenuName, submenuFlags) {
        const wrap = document.createElement("div");
        wrap.className = "flag-submenu";

        const header = document.createElement("button");
        header.type = "button";
        header.className = "flag-submenu-header";

        const arrow = document.createElement("span");
        arrow.className = "arrow";
        arrow.textContent = "\u25B6";
        arrow.setAttribute("aria-hidden", "true");

        const title = document.createElement("span");
        title.className = "submenu-title";
        title.textContent = submenuName;

        const count = document.createElement("span");
        count.className = "count";
        count.textContent = String(submenuFlags.length);

        header.appendChild(arrow);
        header.appendChild(title);
        header.appendChild(count);

        const body = document.createElement("div");
        body.className = "flag-submenu-body";
        body.id = `flag-submenu-${categoryId}-${encodeURIComponent(submenuName)}`;

        const key = `${categoryId}::${submenuName}`;
        header.setAttribute("aria-controls", body.id);
        header.setAttribute("aria-expanded", String(openSubmenus.has(key)));
        if (openSubmenus.has(key)) {
            header.classList.add("open");
            body.classList.add("open");
        }

        header.addEventListener("click", () => {
            header.classList.toggle("open");
            body.classList.toggle("open");
            header.setAttribute("aria-expanded", String(body.classList.contains("open")));
            if (body.classList.contains("open")) {
                openSubmenus.add(key);
            } else {
                openSubmenus.delete(key);
            }
        });

        for (const flag of submenuFlags) {
            body.appendChild(createFlagRow(flag));
        }

        wrap.appendChild(header);
        wrap.appendChild(body);
        return wrap;
    }

    function createFlagRow(f) {
        const row = document.createElement("div");
        row.className = "flag-row";
        row.dataset.flagId = f.id;
        if (f.sensitive) row.dataset.comparisonExcluded = "true";
        if (["path", "path_list", "text_list", "multi_enum"].includes(f.type) || f.sensitive || f.id === "override_tensor") {
            row.classList.add("flag-row-wide");
        }

        const label = createFlagLabel(f);
        const input = document.createElement("div");
        input.className = "flag-input";

        const builder = {
            bool: createBoolInput,
            enum: createEnumInput,
            multi_enum: createMultiEnumInput,
            text_list: createTextListInput,
            path: createPathInput,
            path_list: createPathListInput,
            int: createIntInput,
            float: createFloatInput,
            text: createTextInput,
        }[f.type] || createTextInput;

        input.appendChild(builder(f));
        const control = input.querySelector(`#flag-${f.id}`);
        const description = label.querySelector(".flag-desc");
        if (control) {
            if (f.type === "path_list") control.setAttribute("role", "group");
            control.setAttribute("aria-labelledby", `flag-label-${f.id} flag-switch-${f.id}`);
            if (description) control.setAttribute("aria-describedby", description.id);
        } else if (f.type === "multi_enum") {
            input.setAttribute("role", "group");
            input.setAttribute("aria-labelledby", `flag-label-${f.id} flag-switch-${f.id}`);
            if (description) input.setAttribute("aria-describedby", description.id);
        }
        row.appendChild(label);
        row.appendChild(input);
        const baseline = document.createElement("div");
        baseline.className = "flag-baseline hidden";
        const baselineLabel = document.createElement("span");
        baselineLabel.className = "flag-baseline-label";
        baselineLabel.textContent = "At launch";
        const value = document.createElement("span");
        value.className = "flag-baseline-value";
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "btn btn-sm flag-revert";
        reset.textContent = "Use launch value";
        reset.setAttribute("aria-label", `Use launch value for ${f.label || f.flag}`);
        reset.addEventListener("click", () => {
            const runtime = getComparisonRuntime();
            const entry = getFlagCore().compareLaunchSettings(runtime).entries.find(entry => entry.flag.id === f.id);
            if (!entry) return;
            const nextValue = runtime.launch_settings.flags[f.id] ?? undefined;
            getFlagCore().setFlagValue(f.id, nextValue);
            const target = changesOnly ? document.getElementById("config-changes-only") : control || input.querySelector("input, select, textarea");
            if (target) target.focus();
        });
        baseline.append(baselineLabel, value, reset);
        row.appendChild(baseline);
        return row;
    }

    function getComparisonRuntime() {
        const state = dependencies.getLifecycleSnapshot ? dependencies.getLifecycleSnapshot() : {};
        return state.activeRuntime || null;
    }

    function openLaunchComparison() {
        dependencies.switchTab("configure");
        refreshComparison();
        const review = document.getElementById("config-change-review");
        if (!review.classList.contains("hidden")) {
            review.open = true;
            review.querySelector("summary").focus();
            review.scrollIntoView({ block: "nearest" });
        } else {
            const summary = document.getElementById("config-runtime-state");
            summary.tabIndex = -1;
            summary.focus();
            summary.scrollIntoView({ block: "nearest" });
        }
    }

    function formatComparisonValue(flag, value) {
        const option = value !== null && value !== undefined && (flag.options || []).find(option => String(option.value) === String(value));
        if (option) return option.label;
        if (value === null || value === undefined || value === "") return "Not set";
        if (flag.type === "bool") return value === true ? "Enabled" : "Disabled";
        if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
        return String(value);
    }

    function refreshComparison() {
        const summary = document.getElementById("config-runtime-state");
        if (!summary) return;
        const state = dependencies.getLifecycleSnapshot ? dependencies.getLifecycleSnapshot() : {};
        const runtime = state.activeRuntime;
        const status = dependencies.getLatestStatus ? dependencies.getLatestStatus() : null;
        const external = !runtime && status && status.external_chat_target && status.external_chat_target.connected;
        const restarting = state.busy && state.operation === "restart";
        const restartVisible = restarting || (runtime?.tool === "llama-server" && getCurrentTool() === "llama-server");
        const restart = document.getElementById("config-restart");
        restart.classList.toggle("hidden", !restartVisible);
        restart.disabled = Boolean(state.busy);
        restart.textContent = restarting
            ? ({ stopping: "Stopping…", starting: "Starting…", loading: "Loading…" }[state.phase] || "Checking…")
            : "Restart with changes";
        document.getElementById("config-restart-help").classList.toggle("hidden", !restartVisible);
        const comparison = getFlagCore().compareLaunchSettings(runtime);
        const entries = new Map(comparison.entries.map(entry => [entry.flag.id, entry]));
        const phaseNames = { idle: "Stopped", starting: "Starting", loading: "Loading", ready: "Ready", running: "Running", stopping: "Stopping", failed: "Failed" };
        summary.textContent = external ? "External server" : (phaseNames[state.phase] || "Stopped");
        if (runtime && state.phase === "failed") summary.textContent = "Process active · action failed";
        const identity = document.getElementById("config-runtime-model");
        identity.textContent = runtime
            ? [runtime.tool, runtime.alias || runtime.model || "Model unavailable", runtime.host && runtime.port ? `${runtime.host}:${runtime.port}` : ""].filter(Boolean).join(" · ")
            : external ? "Managed outside this app" : "No local process running";
        identity.title = identity.textContent;
        document.getElementById("config-runtime-build").textContent = runtime ? [runtime.backend, runtime.version].filter(Boolean).join(" · ") : "";
        const count = comparison.changes.length;
        const changeText = comparison.available
            ? count ? `${count} ${count === 1 ? "setting changed" : "settings changed"} since launch` : "Settings match launch"
            : "Comparison unavailable";
        const changeCount = document.getElementById("config-change-count");
        if (changeCount.textContent !== changeText) changeCount.textContent = changeText;
        const filter = document.getElementById("config-changes-only");
        filter.disabled = !comparison.available;
        if (!comparison.available) changesOnly = false;
        filter.checked = changesOnly;
        document.getElementById("config-comparison-note").textContent = comparison.available
            ? "Changes apply on your next launch or restart. Sampling changes also apply to new messages in Chat."
            : runtime && runtime.tool !== getCurrentTool()
                ? `Select ${runtime.tool} to compare with this process.`
                : runtime || external
                    ? "This process has no recorded GUI launch settings. Its values will not be inferred from your edits."
                    : "Launch a model to compare edits with its launch settings.";
        const exclusions = document.getElementById("config-comparison-exclusions");
        const notes = [];
        if (comparison.available) {
            notes.push("“At launch” shows the settings you chose when starting the server. Automatic values, API keys, and custom launch arguments aren’t compared. Reverting settings keeps your current model selection.");
            if (runtime.launch_settings.has_custom_args || String(getFlagValues().custom_args || "").trim()) {
                notes.push("Custom launch arguments can override the settings shown here.");
            }
            if (comparison.modelChanged) notes.push("You’ve selected a different model.");
            if ((runtime.launch_settings.flags.custom_env || "") !== (getFlagValues().custom_env || "")) {
                notes.push("Environment Variables have changed. Relaunch to apply them; the flag comparison and revert controls do not include these variables.");
            }
            if (comparison.modelRootChanged) notes.push("You’ve changed the models folder. Reverting settings keeps your current folder.");
        }
        exclusions.textContent = notes.join(" ");
        document.getElementById("config-comparison-about").classList.toggle("hidden", !notes.length);

        let visibleRows = 0;
        for (const row of document.querySelectorAll(".flag-row")) {
            const entry = entries.get(row.dataset.flagId);
            const changed = Boolean(entry && entry.changed);
            const showBaseline = comparison.available && row.dataset.comparisonExcluded !== "true";
            row.classList.toggle("flag-row-comparing", showBaseline);
            row.classList.toggle("flag-row-changed", changed);
            const editing = row.contains(document.activeElement);
            row.classList.toggle("hidden", changesOnly && !changed && !editing);
            if (!changesOnly || changed || editing) visibleRows += 1;
            const baseline = row.querySelector(".flag-baseline");
            if (!baseline) continue;
            baseline.classList.toggle("hidden", !showBaseline);
            baseline.querySelector(".flag-baseline-value").textContent = entry ? formatComparisonValue(entry.flag, entry.before) : "Unknown";
            baseline.querySelector(".flag-revert").classList.toggle("hidden", !changed);
        }
        const groups = getGroups();
        for (const category of document.querySelectorAll(".accordion[data-category-id]")) {
            const group = groups[category.dataset.categoryId];
            const changedCount = group ? group.flags.filter(flag => entries.get(flag.id)?.changed).length : 0;
            const categoryCount = category.querySelector(".accordion-header .count");
            categoryCount.textContent = categoryCount.dataset.settingCount + (changedCount ? ` · ${changedCount} changed` : "");
            category.classList.toggle("hidden", changesOnly && !category.querySelector(".flag-row:not(.hidden)"));
            for (const submenu of category.querySelectorAll(".flag-submenu")) {
                submenu.classList.toggle("hidden", changesOnly && !submenu.querySelector(".flag-row:not(.hidden)"));
            }
        }
        document.getElementById("config-comparison-empty").classList.toggle("hidden", !changesOnly || visibleRows > 0);
        const searchEmpty = document.querySelector("#flags-container > .flags-empty");
        if (searchEmpty) searchEmpty.classList.toggle("hidden", changesOnly);
        const review = document.getElementById("config-change-review");
        // Keep the disclosure itself mounted so editing a value doesn't close it.
        review.classList.toggle("hidden", !comparison.available || !count);
        const list = document.getElementById("config-change-list");
        list.replaceChildren();
        for (const entry of comparison.changes) {
            const row = document.createElement("tr");
            for (const text of [entry.flag.label || entry.flag.flag, formatComparisonValue(entry.flag, entry.before), formatComparisonValue(entry.flag, entry.after)]) {
                const cell = document.createElement("td");
                cell.textContent = text;
                row.appendChild(cell);
            }
            list.appendChild(row);
        }
    }

    function createFlagLabel(f) {
        const label = document.createElement("div");
        label.className = "flag-label";

        const titleRow = document.createElement("div");
        titleRow.className = "flag-title-row";

        const grouped = f.type === "multi_enum" || f.type === "path_list";
        const settingName = document.createElement(grouped ? "span" : "label");
        settingName.className = "flag-setting-name";
        settingName.id = `flag-label-${f.id}`;
        if (!grouped) settingName.htmlFor = `flag-${f.id}`;
        settingName.textContent = f.label || f.flag;
        titleRow.appendChild(settingName);

        const flagName = document.createElement("code");
        flagName.className = "flag-name";
        flagName.id = `flag-switch-${f.id}`;
        flagName.textContent = f.flag;
        titleRow.appendChild(flagName);

        const { summary, details } = getFlagDescriptionParts(f);
        label.appendChild(titleRow);
        if (summary) {
            const flagDesc = document.createElement("span");
            flagDesc.className = "flag-desc";
            flagDesc.id = `flag-desc-${f.id}`;
            flagDesc.textContent = summary;
            label.appendChild(flagDesc);
        }

        const metadata = document.createElement("div");
        metadata.className = "flag-meta";
        if (f.default !== undefined) {
            const flagDefault = document.createElement("span");
            flagDefault.className = "flag-default";
            flagDefault.textContent = `GUI default: ${String(f.default) || "not set"}`;
            metadata.appendChild(flagDefault);
        }

        if (f.type === "bool" && f.false_flag) {
            const toggleHint = document.createElement("span");
            toggleHint.className = "flag-toggle-hint";
            toggleHint.textContent = `Off → ${f.false_flag}`;
            metadata.appendChild(toggleHint);
        }

        if (details || f.beginner_tip) {
            const more = document.createElement("details");
            more.className = "flag-more";

            const moreSummary = document.createElement("summary");
            moreSummary.textContent = "Details";
            moreSummary.setAttribute("aria-label", `Details about ${f.label || f.flag}`);

            const moreText = document.createElement("div");
            moreText.className = "flag-more-text";
            if (details) {
                const description = document.createElement("p");
                description.textContent = details;
                moreText.appendChild(description);
            }
            if (f.beginner_tip) {
                const tipText = document.createElement("p");
                tipText.className = "flag-tip-text";
                tipText.textContent = f.beginner_tip;
                moreText.appendChild(tipText);
            }

            more.appendChild(moreSummary);
            more.appendChild(moreText);
            metadata.appendChild(more);
        }
        if (metadata.childElementCount) label.appendChild(metadata);

        return label;
    }

    function createBoolInput(f) {
        const cb = document.createElement("div");
        cb.className = "checkbox-group";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = "flag-" + f.id;
        checkbox.dataset.flagId = f.id;
        checkbox.dataset.flagType = "bool";
        checkbox.checked = getFlagValues()[f.id] === true;
        checkbox.indeterminate = getFlagValues()[f.id] === "";
        checkbox.addEventListener("change", () => {
            getFlagCore().setFlagValue(f.id, checkbox.checked);
        });
        const lbl = document.createElement("label");
        lbl.htmlFor = "flag-" + f.id;
        lbl.textContent = checkbox.indeterminate ? "llama.cpp default" : checkbox.checked ? "Enabled" : "Disabled";
        checkbox.addEventListener("change", () => {
            lbl.textContent = checkbox.checked ? "Enabled" : "Disabled";
        });
        cb.appendChild(checkbox);
        cb.appendChild(lbl);
        return cb;
    }

    function ensureInheritedEnumOption(select, flag, value) {
        if (value !== "" || flag.options.some(option => option.value === "")
            || select.querySelector('option[value=""]')) return;
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "llama.cpp default";
        option.disabled = true;
        select.prepend(option);
    }

    function createEnumInput(f) {
        const values = getFlagValues();
        const sel = document.createElement("select");
        sel.id = "flag-" + f.id;
        sel.dataset.flagId = f.id;
        sel.dataset.flagType = "enum";
        for (const opt of f.options) {
            const o = document.createElement("option");
            o.value = opt.value;
            o.textContent = opt.label;
            o.selected = String(values[f.id] || "") === opt.value;
            sel.appendChild(o);
        }
        ensureInheritedEnumOption(sel, f, values[f.id]);
        if (values[f.id] === "") sel.value = "";
        if (f.id === "chat_template") {
            ensureChatTemplateOption(sel, values[f.id]);
        }
        sel.addEventListener("change", () => {
            if (f.id === "chat_template") {
                dependencies.setChatTemplateValue(sel.value);
            } else if (f.id === "load_mode") {
                // "" ("Legacy controls") is a deliberate choice, not "unset":
                // undefined would delete the key, so a saved preset would lose
                // it and loading would resurrect the "auto" default, silently
                // suppressing the legacy mlock/mmap/direct_io switches saved
                // alongside it.
                getFlagCore().setFlagValue(f.id, sel.value);
            } else {
                getFlagCore().setFlagValue(f.id, sel.value || undefined);
            }
        });
        return sel;
    }

    function ensureChatTemplateOption(select, value) {
        if (!select) return;
        const normalized = String(value || "");
        for (const option of Array.from(select.options || [])) {
            if (option.dataset.chatTemplateFallback === "true") option.remove();
        }
        let hasOption = Array.from(select.options || []).some((option) => option.value === normalized);
        if (!hasOption && normalized && isSupportedChatTemplateValue(normalized)) {
            const option = document.createElement("option");
            option.value = normalized;
            option.textContent = `${normalized} (llama.cpp built-in)`;
            option.dataset.chatTemplateFallback = "true";
            select.appendChild(option);
            hasOption = true;
        }
        select.value = hasOption ? normalized : "";
    }

    function createMultiEnumInput(f) {
        const values = getFlagValues();
        const selected = normalizeMultiEnumValue(values[f.id]);
        const input = document.createElement("div");
        const optionWrap = document.createElement("div");
        optionWrap.className = "flag-multi-options";
        const hasHighRiskOptions = (f.options || []).some(opt => opt.risk === "high");
        const warning = document.createElement("div");
        warning.className = "flag-multi-warning hidden";
        warning.dataset.flagWarningId = f.id;
        warning.textContent = "High-risk tools selected. Only enable on trusted/local environments.";

        const updateWarning = (selectedValues) => {
            if (!hasHighRiskOptions) return;
            warning.classList.toggle("hidden", !hasSelectedHighRiskOption(f.options, selectedValues));
        };

        const setValueAndRefresh = (arr) => {
            const unique = [...new Set(arr.filter(Boolean))];
            const val = unique.length > 0 ? unique : undefined;
            getFlagCore().setFlagValue(f.id, val);
        };

        for (const opt of f.options || []) {
            const row = document.createElement("label");
            row.className = "flag-multi-option";

            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.dataset.flagId = f.id;
            cb.dataset.flagType = "multi_enum";
            cb.dataset.optionValue = opt.value;
            cb.checked = selected.includes(opt.value);

            cb.addEventListener("change", () => {
                const current = normalizeMultiEnumValue(getFlagValues()[f.id]);
                let nextSelected;
                if (opt.value === "all" && cb.checked) {
                    nextSelected = ["all"];
                } else {
                    nextSelected = cb.checked
                        ? [...current.filter(v => v !== "all"), opt.value]
                        : current.filter(v => v !== opt.value);
                }

                setValueAndRefresh(nextSelected);
                for (const other of optionWrap.querySelectorAll('input[type="checkbox"]')) {
                    other.checked = nextSelected.includes(other.dataset.optionValue);
                }
                updateWarning(nextSelected);
            });

            const text = document.createElement("span");
            text.textContent = opt.label;

            row.appendChild(cb);
            row.appendChild(text);
            if (opt.risk === "high") {
                const badge = document.createElement("span");
                badge.className = "flag-risk-badge";
                badge.textContent = "High risk";
                row.appendChild(badge);
            }
            optionWrap.appendChild(row);
        }

        input.appendChild(optionWrap);
        if (hasHighRiskOptions) {
            updateWarning(selected);
            input.appendChild(warning);
        }
        return input;
    }

    function createPathInput(f) {
        const input = document.createDocumentFragment();
        const textField = document.createElement("input");
        textField.type = "text";
        textField.id = "flag-" + f.id;
        textField.dataset.flagId = f.id;
        textField.dataset.flagType = "path";
        textField.placeholder = f.placeholder || "Path...";
        textField.value = getFlagValues()[f.id] || "";
        textField.addEventListener("input", () => {
            getFlagCore().setPathFlagValue(f.id, textField.value || undefined);
        });
        const browseBtn = document.createElement("button");
        browseBtn.type = "button";
        browseBtn.className = "btn btn-sm";
        browseBtn.textContent = "Browse";
        browseBtn.addEventListener("click", async () => {
            const previousValue = textField.value;
            browseBtn.disabled = true;
            try {
                const selectedPath = await dependencies.browseForPathFlag(f);
                // A preset load, reset or edit supersedes the open picker.
                if (!selectedPath || !textField.isConnected || textField.value !== previousValue) return;
                textField.value = selectedPath;
                getFlagCore().setPathFlagValue(f.id, selectedPath);
                textField.focus();
            } catch (e) {
                const pickerKind = f.picker === "folder" ? "folder" : "file";
                dependencies.showStatus("error", `Failed to select ${pickerKind}: ` + e.message);
            } finally {
                browseBtn.disabled = false;
            }
        });
        input.appendChild(textField);
        input.appendChild(browseBtn);
        return input;
    }

    function createPathListInput(f) {
        const control = document.createElement("div");
        control.id = "flag-" + f.id;
        control.className = "flag-path-list";
        control.tabIndex = -1;
        const rows = document.createElement("div");
        rows.className = "flag-path-list-rows";
        control.appendChild(rows);
        const add = document.createElement("button");
        add.type = "button";
        add.className = "btn btn-sm";
        add.textContent = "Add file";
        add.addEventListener("click", () => appendPathListRow(control, f, "").focus());
        control.appendChild(add);
        restorePathListInput(control, f, getFlagValues()[f.id], true);
        return control;
    }

    function pathListValues(control) {
        return Array.from(control.querySelectorAll("input"), field => field.value.trim()).filter(Boolean);
    }

    function appendPathListRow(control, f, value) {
        const row = document.createElement("div");
        row.className = "flag-path-list-row";
        const field = document.createElement("input");
        field.type = "text";
        field.value = value;
        field.placeholder = "Path to GGUF file...";
        field.dataset.flagId = f.id;
        field.dataset.flagType = "path_list";
        field.setAttribute("aria-label", `${f.label} file path`);
        const save = () => {
            const paths = pathListValues(control);
            getFlagCore().setFlagValue(f.id, paths.length ? paths : undefined);
        };
        field.addEventListener("input", save);
        const browse = document.createElement("button");
        browse.type = "button";
        browse.className = "btn btn-sm";
        browse.textContent = "Browse";
        browse.setAttribute("aria-label", `Browse for ${f.label} file`);
        browse.addEventListener("click", async () => {
            const previousValue = field.value;
            browse.disabled = true;
            try {
                const selected = await dependencies.browseForPathFlag(f);
                // A preset load, reset or row removal supersedes the open picker.
                if (!selected || !field.isConnected || field.value !== previousValue) return;
                field.value = selected;
                save();
                field.focus();
            } catch (error) {
                dependencies.showStatus("error", "Failed to select file: " + error.message);
            } finally {
                browse.disabled = false;
            }
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn btn-sm btn-ghost";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${f.label} file`);
        remove.addEventListener("click", () => {
            const next = row.nextElementSibling || row.previousElementSibling;
            row.remove();
            const target = next ? next.querySelector("input") : appendPathListRow(control, f, "");
            save();
            target.focus();
        });
        row.append(field, browse, remove);
        control.querySelector(".flag-path-list-rows").appendChild(row);
        return field;
    }

    function restorePathListInput(control, f, value, force) {
        const paths = (Array.isArray(value) ? value : []).map(path => String(path).trim()).filter(Boolean);
        // Preserve blank draft rows, caret position and partial typing during sync.
        if (!force && JSON.stringify(pathListValues(control)) === JSON.stringify(paths)) return;
        control.querySelector(".flag-path-list-rows").replaceChildren();
        for (const path of paths.length ? paths : [""]) appendPathListRow(control, f, path);
    }

    function createIntInput(f) {
        const numField = document.createElement("input");
        numField.type = "number";
        numField.id = "flag-" + f.id;
        numField.dataset.flagId = f.id;
        numField.dataset.flagType = "int";
        numField.placeholder = f.placeholder || String(f.default ?? "");
        numField.value = getFlagValues()[f.id] ?? "";
        if (f.min !== undefined) numField.min = f.min;
        if (f.max !== undefined) numField.max = f.max;
        if (f.step !== undefined) numField.step = f.step;
        numField.addEventListener("input", () => {
            if (numField.value === "") {
                getFlagCore().setFlagValue(f.id, undefined);
            } else {
                const v = Number(numField.value);
                getFlagCore().setFlagValue(f.id, Number.isFinite(v) ? v : undefined);
            }
        });
        return numField;
    }

    function createFloatInput(f) {
        const numField = document.createElement("input");
        numField.type = "number";
        numField.id = "flag-" + f.id;
        numField.dataset.flagId = f.id;
        numField.dataset.flagType = "float";
        numField.placeholder = f.placeholder || String(f.default ?? "");
        numField.value = getFlagValues()[f.id] ?? "";
        numField.step = f.step || "0.01";
        if (f.min !== undefined) numField.min = f.min;
        if (f.max !== undefined) numField.max = f.max;
        numField.addEventListener("input", () => {
            if (numField.value === "") {
                getFlagCore().setFlagValue(f.id, undefined);
            } else {
                const v = parseFloat(numField.value);
                getFlagCore().setFlagValue(f.id, Number.isNaN(v) ? undefined : v);
            }
        });
        return numField;
    }

    function createTextInput(f) {
        if (f.id === "override_tensor") {
            return createOverrideTensorInput(f);
        }

        if (f.sensitive) {
            return createSensitiveTextInput(f);
        }

        const textField = document.createElement("input");
        textField.type = "text";
        textField.id = "flag-" + f.id;
        textField.dataset.flagId = f.id;
        textField.dataset.flagType = "text";
        textField.placeholder = f.placeholder || "";
        textField.value = getFlagValues()[f.id] || "";
        textField.addEventListener("input", () => {
            const raw = textField.value || undefined;
            if (f.id === "gpu_layers") {
                const normalized = getFlagCore().normalizeGpuLayersValue(raw);
                textField.setCustomValidity(raw && normalized === undefined ? "Use auto, all, 0, or a non-negative integer." : "");
                getFlagCore().setFlagValue(f.id, normalized);
                return;
            }
            getFlagCore().setFlagValue(f.id, raw);
        });
        return textField;
    }

    function createTextListInput(f) {
        const field = document.createElement("textarea");
        field.id = "flag-" + f.id;
        field.dataset.flagId = f.id;
        field.dataset.flagType = "text_list";
        field.rows = 4;
        field.placeholder = f.placeholder || "One value per line";
        const current = getFlagValues()[f.id];
        field.value = Array.isArray(current) ? current.join("\n") : String(current || "");
        field.addEventListener("input", () => {
            const values = field.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
            getFlagCore().setFlagValue(f.id, values.length > 0 ? values : undefined);
        });
        return field;
    }

    function generateSensitiveValue() {
        if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
            throw new Error("Secure random generation is unavailable in this browser.");
        }
        const bytes = new Uint8Array(32);
        window.crypto.getRandomValues(bytes);
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return window.btoa(binary)
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/g, "");
    }

    function syncSensitiveTextInput(control, value) {
        if (!control) return;
        const input = control.querySelector("[data-sensitive-input]");
        const hasValue = String(value || "").length > 0;
        if (input && input.value !== String(value || "")) input.value = String(value || "");
        for (const button of control.querySelectorAll("[data-sensitive-requires-value]")) {
            button.disabled = !hasValue;
        }
    }

    function supportsSensitiveTextMasking() {
        return Boolean(
            window.CSS
            && typeof window.CSS.supports === "function"
            && window.CSS.supports("-webkit-text-security", "disc")
        );
    }

    function setSensitiveTextInputRevealed(input, revealed) {
        if (!input) return;
        if (input.dataset.sensitiveMaskMode === "css") {
            input.type = "text";
            input.classList.toggle("sensitive-input-masked", !revealed);
            return;
        }
        input.classList.remove("sensitive-input-masked");
        input.type = revealed ? "text" : "password";
    }

    function initializeSensitiveTextInput(input) {
        if (!input) return false;
        input.autocomplete = "off";
        input.spellcheck = false;
        input.dataset.sensitiveMaskMode = supportsSensitiveTextMasking() ? "css" : "password";
        setSensitiveTextInputRevealed(input, false);
        return true;
    }

    function createSensitiveTextInput(f, options = {}) {
        const control = document.createElement("div");
        control.className = "sensitive-input-control";

        const textField = document.createElement("input");
        textField.id = options.inputId || ("flag-" + f.id);
        textField.dataset.flagId = f.id;
        textField.dataset.flagType = "text";
        textField.dataset.sensitiveInput = "true";
        initializeSensitiveTextInput(textField);
        textField.placeholder = f.placeholder || "Leave blank for no authentication";
        textField.value = getFlagValues()[f.id] || "";
        textField.addEventListener("input", () => {
            getFlagCore().setFlagValue(f.id, textField.value || undefined);
            syncSensitiveTextInput(control, textField.value);
        });

        const actions = document.createElement("div");
        actions.className = "sensitive-input-actions";

        const showButton = document.createElement("button");
        showButton.type = "button";
        showButton.className = "btn btn-sm btn-ghost";
        showButton.textContent = "Show";
        showButton.dataset.sensitiveRequiresValue = "true";
        showButton.addEventListener("click", () => {
            const isHidden = textField.dataset.sensitiveMaskMode === "css"
                ? textField.classList.contains("sensitive-input-masked")
                : textField.type === "password";
            setSensitiveTextInputRevealed(textField, isHidden);
            showButton.textContent = isHidden ? "Hide" : "Show";
            showButton.setAttribute("aria-pressed", String(isHidden));
        });

        const generateButton = document.createElement("button");
        generateButton.type = "button";
        generateButton.className = "btn btn-sm";
        generateButton.textContent = "Generate";
        generateButton.addEventListener("click", () => {
            try {
                const value = generateSensitiveValue();
                getFlagCore().setFlagValue(f.id, value);
                textField.value = value;
                syncSensitiveTextInput(control, value);
                if (dependencies.showToast) dependencies.showToast("Generated a new API key", "success");
            } catch (error) {
                if (dependencies.showToast) dependencies.showToast(error.message, "error");
                else console.warn(error.message);
            }
        });

        const copyButton = document.createElement("button");
        copyButton.type = "button";
        copyButton.className = "btn btn-sm btn-ghost";
        copyButton.textContent = "Copy key";
        copyButton.dataset.sensitiveRequiresValue = "true";
        copyButton.addEventListener("click", () => {
            if (!textField.value) return;
            if (dependencies.copyText) dependencies.copyText(textField.value);
            if (dependencies.showToast) dependencies.showToast("API key copied", "success");
        });

        actions.appendChild(showButton);
        actions.appendChild(generateButton);
        actions.appendChild(copyButton);
        control.appendChild(textField);
        control.appendChild(actions);
        syncSensitiveTextInput(control, textField.value);
        return control;
    }

    function createOverrideTensorInput(f) {
        const wrap = document.createElement("div");
        wrap.className = "override-tensor-control";

        const textField = document.createElement("input");
        textField.type = "text";
        textField.id = "flag-" + f.id;
        textField.dataset.flagId = f.id;
        textField.dataset.flagType = "text";
        textField.placeholder = f.placeholder || "";
        textField.value = getFlagValues()[f.id] || "";
        textField.addEventListener("input", () => {
            getFlagCore().setFlagValue(f.id, textField.value || undefined);
        });
        wrap.appendChild(textField);

        const pleControl = document.createElement("div");
        pleControl.className = "checkbox-group";
        const pleCheckbox = document.createElement("input");
        pleCheckbox.type = "checkbox";
        pleCheckbox.id = "offload-ple-cpu";
        pleCheckbox.addEventListener("change", () => {
            const entries = String(getFlagValues()[f.id] ?? "").split(",")
                .filter(entry => entry && entry !== PLE_CPU_OVERRIDE);
            // llama.cpp uses the first matching tensor override.
            if (pleCheckbox.checked) entries.unshift(PLE_CPU_OVERRIDE);
            textField.value = entries.join(",");
            getFlagCore().setFlagValue(f.id, textField.value || undefined);
        });
        const pleLabel = document.createElement("label");
        pleLabel.htmlFor = pleCheckbox.id;
        pleLabel.textContent = PLE_CPU_OFFLOAD_LABEL;
        pleControl.append(pleCheckbox, pleLabel);
        wrap.appendChild(pleControl);

        const helper = document.createElement("div");
        helper.className = "override-tensor-helper";

        const select = document.createElement("select");
        select.className = "override-tensor-buffer-select";
        select.setAttribute("aria-label", "MoE expert tensor buffer");
        populateTensorBufferSelect(select, tensorBufferTypesState);

        const applyBtn = document.createElement("button");
        applyBtn.type = "button";
        applyBtn.className = "btn btn-sm";
        applyBtn.textContent = "Apply MoE Experts";
        applyBtn.addEventListener("click", () => {
            const bufferType = select.value || tensorBufferTypesState.default || "CPU";
            const nextValue = mergeMoEExpertOverride(getFlagValues()[f.id], bufferType);
            textField.value = nextValue;
            const patch = { [f.id]: nextValue };
            if (String(bufferType).toUpperCase() !== "CPU") {
                patch.cpu_moe = undefined;
                patch.n_cpu_moe = undefined;
            }
            getFlagCore().setMultipleFlagValues(patch);
        });

        helper.appendChild(select);
        helper.appendChild(applyBtn);
        wrap.appendChild(helper);

        const note = document.createElement("div");
        note.className = "override-tensor-note";
        note.textContent = "Experimental. MoE models only: assigns matching expert weight tensors, not prompt-active experts. GPU targets clear CPU MoE settings to avoid conflicts.";
        wrap.appendChild(note);

        loadTensorBufferTypes().then((state) => {
            populateTensorBufferSelect(select, state);
        });

        return wrap;
    }

    function populateTensorBufferSelect(select, state) {
        const current = select.value;
        const buffers = Array.isArray(state.buffers) && state.buffers.length ? state.buffers : ["CPU"];
        select.textContent = "";
        for (const bufferType of buffers) {
            const option = document.createElement("option");
            option.value = bufferType;
            option.textContent = bufferType;
            select.appendChild(option);
        }
        const preferred = current && buffers.includes(current) ? current : (state.default || buffers[0]);
        select.value = buffers.includes(preferred) ? preferred : buffers[0];
        if (state.detail) {
            select.title = state.detail;
        }
    }

    function loadTensorBufferTypes() {
        if (tensorBufferTypesPromise) return tensorBufferTypesPromise;
        const fetchJson = dependencies.fetchJson;
        if (typeof fetchJson !== "function") {
            tensorBufferTypesPromise = Promise.resolve(tensorBufferTypesState);
            return tensorBufferTypesPromise;
        }
        tensorBufferTypesPromise = fetchJson("/api/llama/buffer-types")
            .then((data) => {
                if (data && Array.isArray(data.buffers) && data.buffers.length) {
                    tensorBufferTypesState = {
                        buffers: data.buffers.map(v => String(v)).filter(Boolean),
                        default: data.default || data.buffers[0],
                        detail: data.error || data.detail || "",
                    };
                }
                return tensorBufferTypesState;
            })
            .catch((error) => {
                tensorBufferTypesState = {
                    buffers: ["CPU"],
                    default: "CPU",
                    detail: error && error.message ? error.message : "Unable to discover buffer types.",
                };
                return tensorBufferTypesState;
            });
        return tensorBufferTypesPromise;
    }

    function mergeMoEExpertOverride(currentValue, bufferType) {
        const nextEntry = `${MOE_EXPERT_OVERRIDE_PATTERN}=${bufferType || "CPU"}`;
        const entries = String(currentValue || "")
            .split(",")
            .map(v => v.trim())
            .filter(Boolean);
        const existingIndex = entries.findIndex((entry) => (
            entry.split("=", 1)[0].trim() === MOE_EXPERT_OVERRIDE_PATTERN
        ));
        if (existingIndex >= 0) {
            entries[existingIndex] = nextEntry;
        } else {
            entries.push(nextEntry);
        }
        return entries.join(",");
    }

    // Every Configure input writes flag state on each keystroke, and that write
    // loops straight back here through postUpdate(). Re-assigning el.value while
    // the user is mid-edit resets the caret, and on type="number" it destroys the
    // keystroke outright: the browser reports partial input ("-", "0.", "0.0") as
    // "", so state holds undefined and writing that back clears the field. Leave
    // the focused input alone and sync every other field from state as usual;
    // applyFlagValues() passes force so a wholesale replace still wins.
    function isFlagInputBeingEdited(el, force) {
        if (force || !el) return false;
        const doc = el.ownerDocument || document;
        return Boolean(doc) && doc.activeElement === el;
    }

    function restoreFlagInputs(options) {
        const force = Boolean(options && options.force);
        const values = getFlagValues();
        const core = getFlagCore();
        const cacheDiskActive = String(values.cache_disk || "").trim() !== "";
        const environmentInput = document.getElementById("environment-variables");
        if (environmentInput) {
            if (force || document.activeElement !== environmentInput) environmentInput.value = values.custom_env ?? "";
            const error = getFlagCore().parseEnvironmentVariables(values.custom_env).error;
            environmentInput.setAttribute("aria-invalid", String(Boolean(error)));
            const status = document.getElementById("environment-variables-status");
            if (status) {
                status.textContent = error || "";
                status.classList.toggle("error", Boolean(error));
            }
        }
        const getFlags = dependencies.getFlags || (() => window.FLAGS || FLAGS);
        for (const f of getFlags()) {
            const el = document.getElementById("flag-" + f.id);
            const val = values[f.id];
            if (f.type === "path_list") {
                if (el) restorePathListInput(el, f, val, force);
                continue;
            }
            if (f.type === "multi_enum") {
                const selected = normalizeMultiEnumValue(val);
                const multiInputs = document.querySelectorAll(`input[data-flag-id="${f.id}"][data-flag-type="multi_enum"]`);
                for (const input of multiInputs) {
                    input.checked = selected.includes(input.dataset.optionValue);
                }
                const warning = document.querySelector(`.flag-multi-warning[data-flag-warning-id="${f.id}"]`);
                if (warning) {
                    warning.classList.toggle("hidden", !hasSelectedHighRiskOption(f.options, selected));
                }
                continue;
            }
            if (f.type === "text_list") {
                const nextValue = Array.isArray(val) ? val.join("\n") : String(val || "");
                if (el && !isFlagInputBeingEdited(el, force) && el.value !== nextValue) {
                    el.value = nextValue;
                }
                continue;
            }
            if (!el) continue;
            if (f.id === "kv_unified_per_slot") el.disabled = values.kv_unified === "disabled";
            if (f.id === "cache_disk_max_size" || f.id === "cache_disk_min_tokens") {
                el.disabled = !cacheDiskActive;
                const error = cacheDiskActive && core && typeof core.validateDiskCacheNumericFlag === "function"
                    ? core.validateDiskCacheNumericFlag(f.id, val)
                    : "";
                el.setCustomValidity(error);
                el.setAttribute("aria-invalid", String(Boolean(error)));
            }
            if (f.type === "bool") {
                el.checked = val === true;
                el.indeterminate = val === "";
                const lbl = el.parentElement.querySelector("label");
                if (lbl) lbl.textContent = el.indeterminate ? "llama.cpp default" : val === true ? "Enabled" : "Disabled";
            } else if (f.type === "enum") {
                if (f.id === "chat_template") {
                    ensureChatTemplateOption(
                        el,
                        dependencies.getSelectedChatTemplateDropdownValue()
                    );
                } else {
                    ensureInheritedEnumOption(el, f, val);
                    el.value = val !== undefined ? String(val) : "";
                }
            } else {
                const nextValue = val !== undefined ? String(val) : "";
                if (!isFlagInputBeingEdited(el, force) && el.value !== nextValue) {
                    el.value = nextValue;
                }
                if (f.id === "override_tensor") {
                    document.getElementById("offload-ple-cpu").checked = nextValue.split(",").includes(PLE_CPU_OVERRIDE);
                }
                if (f.sensitive) {
                    syncSensitiveTextInput(el.closest(".sensitive-input-control"), val);
                }
            }
        }
    }

    function normalizeMultiEnumValue(value) {
        if (Array.isArray(value)) return value.map(v => String(v)).filter(Boolean);
        if (typeof value === "string" && value.trim()) {
            return value
                .split(",")
                .map(v => v.trim())
                .filter(Boolean);
        }
        return [];
    }

    function hasSelectedHighRiskOption(options, selectedValues) {
        const highRiskValues = new Set((options || [])
            .filter(opt => opt && opt.risk === "high")
            .map(opt => String(opt.value)));
        return selectedValues.some(v => highRiskValues.has(String(v)));
    }

    window.LlamaGui.configFlagsUi = {
        openLaunchComparison,
        refreshComparison,
        configure,
        initConfigControls,
        resetOpenCategories,
        renderFlags,
        restoreFlagInputs,
        normalizeMultiEnumValue,
        initializeSensitiveTextInput,
        createSensitiveTextInput,
        syncSensitiveTextInput,
        ensureChatTemplateOption,
    };
})();
