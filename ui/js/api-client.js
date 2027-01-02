// Shared JSON requests and JSON event streams; loading this module has no side effects.
(() => {
    async function fetchJson(url, options) {
        const resp = await fetch(url, { cache: "no-store", ...(options || {}) });
        let data = null;
        try {
            data = await resp.json();
        } catch (e) {
            if (!resp.ok) {
                throw new Error(`Request failed (${resp.status})`);
            }
            throw new Error(`Invalid JSON response from ${url}`);
        }

        if (!resp.ok) {
            const message = data && data.error ? data.error : `Request failed (${resp.status})`;
            throw new Error(message);
        }

        return data;
    }

    // Most servers send one complete JSON object on a data line. Keep delivering
    // those immediately (including servers that omit the blank line), but assemble
    // a JSON object split across data lines before parsing it at an event boundary.
    // The caller owns reader cancellation and chooses how to handle malformed events.
    function mayContinueObject(data) {
        if (!data) return true;
        if (!data.startsWith("{")) return false;
        let depth = 0, quoted = false, escaped = false;
        for (const ch of data) {
            if (quoted) {
                if (escaped) escaped = false;
                else if (ch === "\\") escaped = true;
                else if (ch === '"') quoted = false;
            } else if (ch === '"') quoted = true;
            else if (ch === "{" || ch === "[") depth += 1;
            else if (ch === "}" || ch === "]") {
                depth -= 1;
                if (depth <= 0) return false;
            }
        }
        return !quoted && depth > 0;
    }

    function parseEvent(data) {
        const event = JSON.parse(data);
        if (event === null || typeof event !== "object" || Array.isArray(event)) {
            throw new TypeError("Expected a JSON object in the event stream");
        }
        return event;
    }

    async function* readSseEvents(reader, checkActive, onMalformed) {
        const decoder = new TextDecoder();
        let buffer = "";
        let fragments = [];

        function* finishEvent() {
            if (!fragments.length) return;
            const lines = fragments;
            fragments = [];
            const data = lines.join("\n").trim();
            let parsed;
            try {
                parsed = parseEvent(data);
            } catch (error) {
                // A malformed line from a server that omitted event separators
                // must not hide subsequent valid lines in ordinary Chat.
                for (const line of lines) {
                    checkActive();
                    let event;
                    try {
                        event = parseEvent(line);
                    } catch (lineError) {
                        onMalformed(lineError);
                        continue;
                    }
                    yield event;
                }
                return;
            }
            yield parsed;
        }

        while (true) {
            checkActive();
            const { done, value } = await reader.read();
            checkActive();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";
            if (done && buffer) lines.push(buffer);
            for (const line of lines) {
                checkActive();
                const trimmed = line.trim();
                if (!trimmed) {
                    yield* finishEvent();
                    continue;
                }
                if (!trimmed.startsWith("data:")) continue;
                const data = trimmed.slice(5).trimStart();
                if (data === "[DONE]") {
                    yield* finishEvent();
                    yield "[DONE]";
                    return;
                }
                if (!fragments.length) {
                    let parsed;
                    try {
                        parsed = parseEvent(data);
                    } catch (error) {
                        // Discard clearly malformed standalone lines without
                        // holding up subsequent line-delimited completions.
                        if (!mayContinueObject(data)) {
                            onMalformed(error);
                        } else {
                            fragments.push(data);
                        }
                        continue;
                    }
                    yield parsed;
                } else {
                    fragments.push(data);
                }
            }
            if (done) {
                yield* finishEvent();
                return;
            }
        }
    }

    window.LlamaGui = window.LlamaGui || {};
    window.LlamaGui.apiClient = { fetchJson, readSseEvents };
})();
