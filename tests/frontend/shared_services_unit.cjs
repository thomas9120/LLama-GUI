const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { UI_DIR, getScriptPaths } = require("./script_order.cjs");

const elements = new Map();
let domReads = 0;
let requests = 0;
function eventTarget() {
    const listeners = new Map();
    return {
        listeners,
        addEventListener(type, handler) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(handler);
        },
        removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
        emit(type, event = {}) {
            for (const handler of [...(listeners.get(type) || [])]) handler({ target: this, ...event });
        },
        classList: { add() {}, remove() {} },
        focus() { document.activeElement = this; },
        select() { this.selected = true; },
    };
}
const document = {
    ...eventTarget(),
    getElementById(id) {
        domReads++;
        if (!elements.has(id)) elements.set(id, eventTarget());
        return elements.get(id);
    },
};
let response;
let request;
const context = vm.createContext({
    window: {}, document, TextDecoder,
    fetch: async (url, options) => {
        requests++;
        request = { url, options };
        if (response instanceof Error) throw response;
        return response;
    },
});
for (const src of getScriptPaths().filter(src => ["js/api-client.js", "js/dialogs.js"].includes(src))) {
    vm.runInContext(fs.readFileSync(path.join(UI_DIR, src), "utf8"), context, { filename: src });
}
assert.equal(domReads, 0, "service evaluation must not touch the DOM");
assert.equal(requests, 0, "service evaluation must not start requests");
const { apiClient, dialogs } = context.window.LlamaGui;
function assertClean() {
    for (const target of [document, ...elements.values()]) {
        for (const handlers of target.listeners.values()) assert.equal(handlers.size, 0, "dialog listeners are removed");
    }
}

(async () => {
    response = { ok: true, json: async () => ({ value: 1 }) };
    assert.deepEqual(await apiClient.fetchJson("/api/test"), { value: 1 });
    assert.equal(request.options.cache, "no-store");
    const signal = new AbortController().signal;
    const headers = { "Content-Type": "application/json" };
    await apiClient.fetchJson("/api/test", { method: "POST", body: "{}", headers, signal, cache: "reload" });
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.body, "{}");
    assert.equal(request.options.headers, headers);
    assert.equal(request.options.signal, signal);
    assert.equal(request.options.cache, "reload");
    response = { ok: true, json: async () => null };
    assert.equal(await apiClient.fetchJson("/api/test"), null);
    response = { ok: true, json: async () => { throw new Error("not JSON"); } };
    await assert.rejects(apiClient.fetchJson("/api/test"), /Invalid JSON response from \/api\/test/);
    response = { ok: false, status: 503, json: async () => { throw new Error("not JSON"); } };
    await assert.rejects(apiClient.fetchJson("/api/test"), /Request failed \(503\)/);
    response = { ok: false, status: 409, json: async () => ({ error: "Conflict detail" }) };
    await assert.rejects(apiClient.fetchJson("/api/test"), /Conflict detail/);
    response = { ok: false, status: 404, json: async () => null };
    await assert.rejects(apiClient.fetchJson("/api/test"), /Request failed \(404\)/);
    response = new Error("aborted");
    await assert.rejects(apiClient.fetchJson("/api/test"), error => error === response);

    // Exercise the production transport without DOM or network dependencies.
    const encoder = new TextEncoder();
    const events = async (wire, widths, strict = true) => {
        const bytes = encoder.encode(wire);
        let offset = 0, readCount = 0, errors = 0;
        const reader = { read: async () => {
            if (offset >= bytes.length) return { done: true };
            const start = offset;
            offset += widths[readCount++ % widths.length];
            return { done: false, value: bytes.subarray(start, offset) };
        } };
        const values = [];
        for await (const value of apiClient.readSseEvents(reader, () => {}, error => {
            errors += 1;
            if (strict) throw error;
        })) {
            values.push(JSON.parse(JSON.stringify(value)));
            if (value === "[DONE]") break;
        }
        return { values, errors };
    };
    const wire = ': keepalive\r\n' +
        'data: {"choices":[{\r\ndata: "delta":{"content":"中文 🌍"}}]}\r\n\r\n' +
        'data: {"usage":{\r\ndata: "total_tokens":3}}\r\n\r\n' +
        'data: [DONE]';
    const expected = [{ choices: [{ delta: { content: "中文 🌍" } }] }, { usage: { total_tokens: 3 } }, "[DONE]"];
    for (const widths of [[1], [2, 11, 3], [1000]]) {
        assert.deepEqual(await events(wire, widths), { values: expected, errors: 0 });
    }
    // Existing line-only streams stay progressive; EOF flushes the last line.
    assert.deepEqual((await events('data: {"n":1}\ndata: {"n":2}\ndata: [DONE]', [1])).values,
        [{ n: 1 }, { n: 2 }, "[DONE]"]);
    const bad = 'data: invalid\ndata: {"n":2}\ndata: [DONE]\n';
    assert.deepEqual(await events(bad, [9], false), { values: [{ n: 2 }, "[DONE]"], errors: 1 });
    await assert.rejects(events(bad, [9]), /JSON|Unexpected token/);
    const brokenObject = 'data: {"broken":\ndata: {"n":2}\ndata: [DONE]\n';
    assert.deepEqual(await events(brokenObject, [10], false), { values: [{ n: 2 }, "[DONE]"], errors: 1 });
    // Only the unquoted SSE marker ends the stream. Non-object JSON, even
    // when recovered from a truncated multi-line event, is not a chat event.
    for (const payload of ['"[DONE]"', "null", "[]", "true", "42"]) {
        const tail = `data: ${payload}\ndata: {"n":2}\ndata: [DONE]\n`;
        assert.deepEqual(await events(tail, [1], false), { values: [{ n: 2 }, "[DONE]"], errors: 1 });
        assert.deepEqual(await events('data: {"broken":\n' + tail, [5], false),
            { values: [{ n: 2 }, "[DONE]"], errors: 2 });
        await assert.rejects(events(tail, [1]), /JSON object/);
    }
    const progressiveReader = {
        read: (() => {
            const parts = ['data: {bad}\n', 'data: {"text":"unfinished\n', 'data: {bad}{\n', 'data: {"n":3}\n'];
            return async () => {
                assert.ok(parts.length, "must yield the next valid line without waiting for another read");
                return { done: false, value: encoder.encode(parts.shift()) };
            };
        })(),
    };
    const progressive = apiClient.readSseEvents(progressiveReader, () => {}, () => {});
    assert.deepEqual(JSON.parse(JSON.stringify((await progressive.next()).value)), { n: 3 });
    await progressive.return();
    // A nested line can itself be JSON; it still belongs to the enclosing event.
    assert.deepEqual((await events('data: {"choices":[\ndata: {"delta":{"content":"x"}}\ndata: ]}\n\n', [5])).values,
        [{ choices: [{ delta: { content: "x" } }] }]);

    for (const [action, expected] of [["confirm", true], ["cancel", false], ["escape", false], ["backdrop", false], ["enter-cancel", false], ["enter", true]]) {
        const pending = dialogs.confirmAction("<title>", "<message>", "Proceed");
        const modal = elements.get("confirm-modal");
        const cancel = elements.get("confirm-modal-cancel");
        const ok = elements.get("confirm-modal-ok");
        assert.equal(document.activeElement, ok);
        assert.equal(elements.get("confirm-modal-title").textContent, "<title>");
        assert.equal(elements.get("confirm-modal-message").textContent, "<message>");
        if (action === "confirm") ok.emit("click");
        else if (action === "cancel") cancel.emit("click");
        else if (action === "backdrop") modal.emit("click");
        else document.emit("keydown", { key: action === "escape" ? "Escape" : "Enter", target: action === "enter-cancel" ? cancel : ok, preventDefault() {} });
        assert.equal(await pending, expected);
        assertClean();
    }
    for (const [action, expected] of [["cancel", null], ["escape", null], ["backdrop", null], ["empty", ""], ["enter", "changed"]]) {
        const pending = dialogs.promptAction("Rename", "Name", "original", "Save");
        const input = elements.get("prompt-modal-input");
        assert.equal(document.activeElement, input);
        assert.equal(input.value, "original");
        assert.equal(input.selected, true);
        input.value = action === "empty" ? "   " : " changed ";
        if (action === "cancel") elements.get("prompt-modal-cancel").emit("click");
        else if (action === "backdrop") elements.get("prompt-modal").emit("click");
        else if (action === "empty") elements.get("prompt-modal-ok").emit("click");
        else document.emit("keydown", { key: action === "escape" ? "Escape" : "Enter", preventDefault() {} });
        assert.equal(await pending, expected);
        assertClean();
    }
    console.log("shared services unit tests passed");
})().catch(error => { console.error(error); process.exit(1); });
