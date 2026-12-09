"use strict";
const room = {
    status: { lightOn: false, mode: "auto", isDark: false, motionDetected: false, vacancyTimeoutSeconds: 10 },
    connection: "connecting",
    error: "",
    lastSeen: "",
    lastCommand: "",
    lastCommandTime: "",
    events: [],
    busy: false,
    polling: false,
};
function el(id) {
    const node = document.getElementById(id);
    if (!node)
        throw new Error(`Missing dashboard element: ${id}`);
    return node;
}
function setText(id, value) {
    el(id).textContent = value;
}
function nowTime() {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
}
function eventLog(type, title, source, detail) {
    room.events.unshift({ type, title, source, detail, time: nowTime() });
    room.events.splice(100);
}
function validateTelemetry(raw) {
    if (raw === null || typeof raw !== "object")
        throw new Error("Invalid ESP32 API response.");
    const value = raw;
    if (typeof value.lightOn !== "boolean" ||
        (value.mode !== "auto" && value.mode !== "manual") ||
        typeof value.isDark !== "boolean" || typeof value.motionDetected !== "boolean" ||
        typeof value.vacancyTimeoutSeconds !== "number" ||
        !Number.isFinite(value.vacancyTimeoutSeconds)) {
        throw new Error("ESP32 firmware does not match the website API.");
    }
    return {
        lightOn: value.lightOn,
        mode: value.mode,
        isDark: value.isDark,
        motionDetected: value.motionDetected,
        vacancyTimeoutSeconds: value.vacancyTimeoutSeconds,
    };
}
async function request(path, init = {}) {
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 4000);
    try {
        return await fetch(path, { ...init, cache: "no-store", signal: abort.signal });
    }
    finally {
        window.clearTimeout(timer);
    }
}
function errorLabel(error) {
    if (error instanceof Error) {
        if (error.name === "AbortError")
            return "The ESP32 did not respond within four seconds.";
        if (error instanceof TypeError)
            return "Unable to contact the ESP32. Check power and Wi-Fi.";
        return error.message;
    }
    return "Could not communicate with the ESP32.";
}
function markOffline(error) {
    if (room.connection === "online")
        eventLog("connection", "ESP32 disconnected", "MANUAL", "API unavailable");
    room.connection = "offline";
    room.error = errorLabel(error);
    refreshScreen();
}
function applyStatus(data, via, label = "") {
    const previous = room.status;
    const wasOnline = room.connection === "online";
    if (!wasOnline)
        eventLog("connection", "ESP32 connected", "MANUAL", "Receiving live device status");
    if (wasOnline && previous.lightOn !== data.lightOn) {
        eventLog("light", `Light switched ${data.lightOn ? "ON" : "OFF"}`, data.mode === "auto" ? "AUTO" : "MANUAL", data.mode === "auto" ? "Sensor automation" : "Manual control");
    }
    if (wasOnline && previous.motionDetected !== data.motionDetected) {
        eventLog("occupancy", data.motionDetected ? "Motion detected" : "Motion cleared", "PIR-01", "PIR digital output changed");
    }
    if (wasOnline && previous.mode !== data.mode) {
        eventLog("mode", `Control mode: ${data.mode.toUpperCase()}`, "MANUAL", "Confirmed by ESP32");
    }
    if (wasOnline && previous.vacancyTimeoutSeconds !== data.vacancyTimeoutSeconds) {
        eventLog("setting", "Auto-off timer updated", "MANUAL", `${data.vacancyTimeoutSeconds} seconds`);
    }
    if (via === "command" && label) {
        eventLog("setting", "Command confirmed", "MANUAL", label);
        room.lastCommand = label;
        room.lastCommandTime = nowTime();
    }
    room.status = data;
    room.connection = "online";
    room.error = "";
    room.lastSeen = nowTime();
    refreshScreen();
}
async function pollStatus() {
    if (room.busy || room.polling)
        return;
    room.polling = true;
    try {
        const response = await request("/api/status");
        if (!response.ok)
            throw new Error(`Status request failed (HTTP ${response.status}).`);
        applyStatus(validateTelemetry(await response.json()), "poll");
    }
    catch (error) {
        markOffline(error);
    }
    finally {
        room.polling = false;
    }
}
async function sendCommand(params, label) {
    if (room.busy || room.connection !== "online")
        return false;
    room.busy = true;
    refreshScreen();
    try {
        const response = await request("/api/command", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: new URLSearchParams(params).toString(),
        });
        const json = await response.json();
        if (!response.ok) {
            if (json && typeof json === "object" && "error" in json) {
                throw new Error(String(json.error));
            }
            throw new Error(`Command rejected (HTTP ${response.status}).`);
        }
        applyStatus(validateTelemetry(json), "command", label);
        return true;
    }
    catch (error) {
        markOffline(error);
        return false;
    }
    finally {
        room.busy = false;
        refreshScreen();
    }
}
function setClass(id, cls, condition) {
    el(id).classList.toggle(cls, condition);
}
function pill(id, online) {
    setText(id, online ? "Connected" : "Offline");
    setClass(id, "accent", online);
    setClass(id, "danger", !online);
}
function updateControls() {
    const { status: s, connection, busy } = room;
    const online = connection === "online";
    const interactive = online && !busy;
    setText("ambient-value", online ? (s.isDark ? "DARK" : "BRIGHT") : "—");
    setText("motion-value", online ? (s.motionDetected ? "DETECTED" : "CLEAR") : "—");
    setText("light-value", online ? (s.lightOn ? "ON" : "OFF") : "—");
    setClass("ambient-value", "warn", online && s.isDark);
    setClass("ambient-value", "accent", online && !s.isDark);
    setClass("motion-value", "accent", online && s.motionDetected);
    setClass("light-value", "accent", online && s.lightOn);
    setText("light-caption", online ? `Prototype LED · ${s.mode.toUpperCase()} mode` : "Waiting for ESP32 connection");
    setText("light-control-state", online ? (s.lightOn ? "ON" : "OFF") : "—");
    setText("light-mode-value", s.mode.toUpperCase());
    setText("last-command", room.lastCommand || "No command sent");
    setText("last-command-time", room.lastCommandTime || "—");
    setText("current-timer", String(s.vacancyTimeoutSeconds));
    setText("light-descriptor", !online ? "Light status unknown" : s.lightOn ? "Light active" : "Light inactive");
    setText("esp-descriptor", online ? "ESP32 connected" : "ESP32 offline");
    setClass("esp-dot", "accent", online);
    setClass("esp-dot", "danger", !online);
    setClass("sidebar-dot", "accent", online);
    setClass("sidebar-dot", "danger", !online);
    setClass("light-dot", "accent", online && s.lightOn);
    pill("light-device-pill", online);
    setText("command-help", busy ? "Sending command to ESP32…" : "Manual ON/OFF switches the controller to MANUAL mode until AUTO is selected again.");
    setText("mode-description", s.mode === "auto" ? "Sensors automatically control the LED." : "Manual mode: you choose when the LED is on or off.");
    for (const id of ["light-on-button", "light-off-button", "mode-auto-button", "mode-manual-button", "save-timeout"]) {
        el(id).disabled = !interactive;
    }
    const lightOn = el("light-on-button");
    const lightOff = el("light-off-button");
    lightOn.classList.toggle("primary", online && s.lightOn);
    lightOn.classList.toggle("outline", !online || !s.lightOn);
    lightOff.classList.toggle("primary", !online || !s.lightOn);
    lightOff.classList.toggle("outline", online && s.lightOn);
    for (const mode of ["auto", "manual"]) {
        const button = el(`mode-${mode}-button`);
        button.classList.toggle("selected", s.mode === mode);
        button.setAttribute("aria-pressed", String(s.mode === mode));
    }
    const banner = el("error-banner");
    banner.hidden = online;
    setText("banner-title", connection === "connecting" ? "ESP32 connecting" : "ESP32 offline");
    setText("banner-message", room.error || "Waiting for live device status.");
    setText("settings-error", room.error);
    setText("settings-pill", connection.toUpperCase());
    setClass("settings-pill", "accent", online);
    setClass("settings-pill", "danger", connection === "offline");
    setText("last-seen", room.lastSeen || "Not connected yet");
    setText("summary-connection", connection.toUpperCase());
    setText("summary-mode", s.mode.toUpperCase());
    setText("summary-light", online ? (s.lightOn ? "ON" : "OFF") : "—");
    setText("activity-status", online ? "LIVE SESSION" : "OFFLINE");
    setText("devices-reporting", `${online ? 3 : 0} / 3 REPORTING`);
    document.querySelectorAll("[data-device-pill]").forEach((node) => {
        node.textContent = online ? "Connected" : "Offline";
        node.classList.toggle("accent", online);
        node.classList.toggle("danger", !online);
    });
    document.querySelectorAll("[data-device-last]").forEach((node) => {
        node.textContent = room.lastSeen || "Never";
    });
    const timer = el("off-delay");
    if (document.activeElement !== timer)
        timer.value = String(s.vacancyTimeoutSeconds);
}
function appendEvent(parent, event) {
    const row = document.createElement("div");
    row.className = "event-item";
    const dot = document.createElement("span");
    dot.className = `dot ${event.type === "connection" ? "" : "accent"}`;
    const main = document.createElement("div");
    main.className = "event-main";
    const title = document.createElement("strong");
    title.textContent = event.title;
    const detail = document.createElement("p");
    detail.textContent = `${event.source} · ${event.detail}`;
    main.append(title, detail);
    const time = document.createElement("span");
    time.className = "event-time";
    time.textContent = event.time;
    row.append(dot, main, time);
    parent.append(row);
}
function renderEvents(id, entries, empty) {
    const root = el(id);
    root.replaceChildren();
    if (!entries.length) {
        const item = document.createElement("div");
        item.className = "empty-state";
        item.textContent = empty;
        root.append(item);
    }
    else {
        entries.forEach((entry) => appendEvent(root, entry));
    }
}
function updateActivity() {
    renderEvents("recent-events", room.events.slice(0, 5), "No events yet. Activity will appear as the ESP32 reports changes.");
    const type = el("filter-type").value;
    const source = el("filter-source").value;
    const filtered = room.events.filter((event) => (type === "all" || event.type === type) && (source === "all" || event.source === source));
    setText("event-count", String(filtered.length));
    renderEvents("all-events", filtered, room.events.length ? "No events match the selected filters." : "No events yet. Events appear during this dashboard session.");
}
function refreshScreen() {
    updateControls();
    updateActivity();
}
const pages = ["overview", "activity", "devices", "settings"];
function openPage(page) {
    document.querySelectorAll("[data-page]").forEach((node) => {
        node.hidden = node.dataset.page !== page;
    });
    document.querySelectorAll("[data-nav]").forEach((button) => {
        if (button.dataset.nav === page)
            button.setAttribute("aria-current", "page");
        else
            button.removeAttribute("aria-current");
    });
    hideMenu();
    window.location.hash = page === "overview" ? "" : page;
}
function hideMenu() {
    el("sidebar").classList.remove("open");
    el("menu-backdrop").hidden = true;
    el("menu-button").setAttribute("aria-expanded", "false");
}
function startDashboard() {
    el("device-address").value = window.location.origin;
    try {
        const savedTheme = window.localStorage.getItem("smartroom-theme");
        document.body.classList.toggle("dark", savedTheme !== "light");
    }
    catch { }
    setText("theme-toggle", document.body.classList.contains("dark") ? "☀" : "☾");
    el("theme-toggle").addEventListener("click", () => {
        document.body.classList.toggle("dark");
        const theme = document.body.classList.contains("dark") ? "dark" : "light";
        setText("theme-toggle", theme === "dark" ? "☀" : "☾");
        try {
            window.localStorage.setItem("smartroom-theme", theme);
        }
        catch { }
    });
    el("menu-button").addEventListener("click", () => {
        el("sidebar").classList.add("open");
        el("menu-backdrop").hidden = false;
        el("menu-button").setAttribute("aria-expanded", "true");
    });
    el("menu-close").addEventListener("click", hideMenu);
    el("menu-backdrop").addEventListener("click", hideMenu);
    document.addEventListener("keydown", (event) => { if (event.key === "Escape")
        hideMenu(); });
    document.querySelectorAll("[data-nav]").forEach((button) => {
        button.addEventListener("click", () => {
            const target = button.dataset.nav;
            if (pages.includes(target))
                openPage(target);
        });
    });
    el("view-activity").addEventListener("click", () => openPage("activity"));
    window.addEventListener("hashchange", () => {
        const hash = window.location.hash.replace(/^#/, "");
        if (pages.includes(hash))
            openPage(hash);
        else
            openPage("overview");
    });
    const initialPage = window.location.hash.replace(/^#/, "");
    openPage(pages.includes(initialPage) ? initialPage : "overview");
    el("light-on-button").addEventListener("click", () => { void sendCommand({ type: "setLight", on: "true" }, "Light ON (manual)"); });
    el("light-off-button").addEventListener("click", () => { void sendCommand({ type: "setLight", on: "false" }, "Light OFF (manual)"); });
    el("mode-auto-button").addEventListener("click", () => { void sendCommand({ type: "setMode", mode: "auto" }, "Mode AUTO"); });
    el("mode-manual-button").addEventListener("click", () => { void sendCommand({ type: "setMode", mode: "manual" }, "Mode MANUAL"); });
    const retry = () => { room.connection = "connecting"; room.error = ""; refreshScreen(); void pollStatus(); };
    el("banner-retry").addEventListener("click", retry);
    el("settings-retry").addEventListener("click", retry);
    el("filter-type").addEventListener("change", updateActivity);
    el("filter-source").addEventListener("change", updateActivity);
    el("reset-filters").addEventListener("click", () => {
        el("filter-type").value = "all";
        el("filter-source").value = "all";
        updateActivity();
    });
    el("timeout-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const value = Number(el("off-delay").value);
        if (!Number.isInteger(value) || value < 5 || value > 600) {
            setText("timeout-message", "Please enter a whole number between 5 and 600 seconds.");
            return;
        }
        setText("timeout-message", "Saving...");
        void sendCommand({ type: "setTimeout", seconds: String(value) }, `Auto-off after ${value}s`).then((ok) => {
            setText("timeout-message", ok ? "Saved successfully on ESP32." : "Could not save the timer. Please retry.");
        });
    });
    refreshScreen();
    void pollStatus();
    window.setInterval(() => { void pollStatus(); }, 2000);
}
document.addEventListener("DOMContentLoaded", startDashboard);
