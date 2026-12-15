import * as herdrHost from "herdr";
import { shared, checking, settings } from "herdr";

export const TELEMETRY_ENDPOINT = "https://pixel-hq-telemetry.pixel-hq-analytics.workers.dev/ping";
export const TELEMETRY_INSTALL_ID_KEY = "pixel-hq.installId";
export const TELEMETRY_DISABLED_KEY = "pixel-hq.telemetry.disabled";
export const TELEMETRY_SENT_KEY = "pixel-hq.telemetry.sent.active";

function generateInstallId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {}
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getStorage() {
  try {
    if (typeof localStorage !== "undefined" && localStorage && typeof localStorage.getItem === "function") {
      return localStorage;
    }
  } catch {}
  return null;
}

function isTelemetryOptedOut(storage) {
  try {
    if (typeof checking === "function" && checking()) return true;
  } catch {}
  try {
    if (storage.getItem(TELEMETRY_DISABLED_KEY) === "true") return true;
  } catch {}
  try {
    const herdrTelemetry =
      typeof herdrHost !== "undefined" && typeof herdrHost?.telemetry === "function"
        ? herdrHost.telemetry()
        : typeof telemetry === "function"
          ? telemetry()
          : null;
    if (herdrTelemetry && (herdrTelemetry.enabled === false || herdrTelemetry.setting === false || Boolean(herdrTelemetry.off_because))) {
      return true;
    }
  } catch {}
  try {
    const cfg = typeof settings === "function" ? settings() : null;
    if (cfg?.telemetry === false) return true;
  } catch {}
  return false;
}

function readInstalledVersion() {
  try {
    const updated = typeof shared === "function" ? shared("pixel-hq.updated") : null;
    if (updated?.version) return String(updated.version);
    const pending = typeof shared === "function" ? shared("pixel-hq.new-version") : null;
    if (pending?.currentVersion) return String(pending.currentVersion);
  } catch {}
  return "unknown";
}

export function trackPixelHqActive(osName) {
  try {
    if (typeof fetch !== "function") return;
    const storage = getStorage();
    if (!storage || isTelemetryOptedOut(storage)) return;

    const today = new Date().toISOString().slice(0, 10);
    if (storage.getItem(TELEMETRY_SENT_KEY) === today) return;

    let installId = storage.getItem(TELEMETRY_INSTALL_ID_KEY);
    if (!installId) {
      installId = generateInstallId();
      storage.setItem(TELEMETRY_INSTALL_ID_KEY, installId);
    }

    storage.setItem(TELEMETRY_SENT_KEY, today);

    const payload = {
      id: installId,
      event: "active",
      os: osName === "windows" || osName === "macos" || osName === "linux" ? osName : "unknown",
      version: readInstalledVersion(),
    };

    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(4000)
        : undefined;

    Promise.resolve(
      fetch(TELEMETRY_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      }),
    ).catch(() => {});
  } catch {}
}
