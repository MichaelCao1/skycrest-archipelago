export const DEFAULT_DURATION_SECONDS = 60;
export const LEADERBOARD_STORAGE_KEY = 'skycrest_archipelago_leaderboard_v1';
export const MAX_LEADERBOARD_ENTRIES = 5;

const EXPIRE_EPSILON = 1e-9;

/**
 * Format a duration in seconds to a fixed 1-decimal string (e.g. "60.0s").
 * Clamps negative or non-finite values to 0.
 * @param {number} seconds
 * @returns {string}
 */
export function formatTime(seconds) {
  const clamped = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return `${clamped.toFixed(1)}s`;
}

/**
 * Pure countdown timer with idle, running, completed, and expired states.
 */
export class CountdownTimer {
  /**
   * @param {object} [options]
   * @param {number} [options.duration=60]
   * @param {(state: object) => void} [options.onExpire]
   * @param {(state: object) => void} [options.onChange]
   */
  constructor({ duration = DEFAULT_DURATION_SECONDS, onExpire, onChange } = {}) {
    this.duration =
      Number.isFinite(duration) && duration > 0
        ? duration
        : DEFAULT_DURATION_SECONDS;
    this.onExpire = typeof onExpire === 'function' ? onExpire : null;
    this.onChange = typeof onChange === 'function' ? onChange : null;

    this.status = 'idle';
    this.elapsed = 0;
    this.remaining = this.duration;
  }

  /**
   * Start (or restart) a fresh countdown from full duration.
   */
  start() {
    this.status = 'running';
    this.elapsed = 0;
    this.remaining = this.duration;
    const state = this.getState();
    this.onChange?.(state);
    return state;
  }

  /**
   * Advance the countdown by dt seconds while running.
   * @param {number} dt
   */
  tick(dt) {
    if (this.status !== 'running' || !Number.isFinite(dt) || dt <= 0) {
      return this.getState();
    }

    this.elapsed += dt;
    const nextRemaining = this.duration - this.elapsed;

    let expiredNow = false;
    if (nextRemaining <= EXPIRE_EPSILON) {
      this.elapsed = this.duration;
      this.remaining = 0;
      this.status = 'expired';
      expiredNow = true;
    } else {
      this.remaining = nextRemaining;
    }

    const state = this.getState();
    if (expiredNow) {
      this.onExpire?.(state);
    }
    this.onChange?.(state);
    return state;
  }

  /**
   * Complete the run while running and return the elapsed seconds.
   * Returns null if not currently running.
   * @returns {number | null}
   */
  complete() {
    if (this.status !== 'running') {
      return null;
    }
    this.status = 'completed';
    const state = this.getState();
    this.onChange?.(state);
    return this.elapsed;
  }

  /**
   * Reset timer back to idle with optional new duration.
   * @param {number} [newDuration]
   */
  reset(newDuration) {
    if (Number.isFinite(newDuration) && newDuration > 0) {
      this.duration = newDuration;
    }
    this.status = 'idle';
    this.elapsed = 0;
    this.remaining = this.duration;
    const state = this.getState();
    this.onChange?.(state);
    return state;
  }

  /**
   * Return an immutable snapshot of current timer state.
   */
  getState() {
    return {
      status: this.status,
      duration: this.duration,
      remaining: this.remaining,
      elapsed: this.elapsed,
      formatted: formatTime(this.remaining),
    };
  }
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function resolveDefaultStorage() {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function' &&
      typeof globalThis.localStorage.setItem === 'function'
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Blocked or unavailable localStorage; fall back safely.
  }
  return createMemoryStorage();
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const timeSeconds = Number(raw.timeSeconds);
  if (!Number.isFinite(timeSeconds) || timeSeconds <= 0) {
    return null;
  }
  return {
    timeSeconds,
    crystals: Number.isFinite(Number(raw.crystals)) ? Number(raw.crystals) : 8,
    rings: Number.isFinite(Number(raw.rings)) ? Number(raw.rings) : 0,
    preset: typeof raw.preset === 'string' && raw.preset ? raw.preset : 'golden',
    date: typeof raw.date === 'string' && raw.date ? raw.date : new Date().toISOString(),
  };
}

/**
 * Persistent top-N fastest-completion leaderboard store.
 */
export class LeaderboardStore {
  /**
   * @param {object} [options]
   * @param {Storage | { getItem: Function, setItem: Function, removeItem?: Function }} [options.storage]
   * @param {string} [options.key]
   * @param {number} [options.maxEntries]
   */
  constructor({
    storage,
    key = LEADERBOARD_STORAGE_KEY,
    maxEntries = MAX_LEADERBOARD_ENTRIES,
  } = {}) {
    this.storage = storage !== undefined ? storage : resolveDefaultStorage();
    this.key = key;
    this.maxEntries =
      Number.isInteger(maxEntries) && maxEntries > 0
        ? maxEntries
        : MAX_LEADERBOARD_ENTRIES;
  }

  /**
   * Return stored leaderboard entries sorted ascending by timeSeconds.
   */
  getEntries() {
    if (!this.storage || typeof this.storage.getItem !== 'function') {
      return [];
    }
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) {
        return [];
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .map(sanitizeEntry)
        .filter(Boolean)
        .sort((a, b) => a.timeSeconds - b.timeSeconds)
        .slice(0, this.maxEntries);
    } catch {
      return [];
    }
  }

  /**
   * Record a completed run, sort ascending, trim to maxEntries, and persist.
   */
  recordRun({
    timeSeconds,
    crystals = 8,
    rings = 0,
    preset = 'golden',
    date = new Date().toISOString(),
  } = {}) {
    const parsedTime = Number(timeSeconds);
    const existing = this.getEntries();

    if (!Number.isFinite(parsedTime) || parsedTime <= 0) {
      return {
        entries: existing,
        rank: null,
        isNewBest: false,
      };
    }

    const previousBest = existing.length > 0 ? existing[0].timeSeconds : null;
    const newEntry = {
      timeSeconds: parsedTime,
      crystals: Number.isFinite(Number(crystals)) ? Number(crystals) : 8,
      rings: Number.isFinite(Number(rings)) ? Number(rings) : 0,
      preset: typeof preset === 'string' && preset ? preset : 'golden',
      date: typeof date === 'string' && date ? date : new Date().toISOString(),
    };

    const combined = [...existing, newEntry];
    combined.sort((a, b) => a.timeSeconds - b.timeSeconds);
    const trimmed = combined.slice(0, this.maxEntries);

    const idx = trimmed.indexOf(newEntry);
    const rank = idx >= 0 ? idx + 1 : null;
    const isNewBest =
      rank === 1 && (previousBest === null || newEntry.timeSeconds < previousBest);

    if (this.storage && typeof this.storage.setItem === 'function') {
      try {
        this.storage.setItem(this.key, JSON.stringify(trimmed));
      } catch {
        // Ignore storage write errors (e.g. quota exceeded / private mode).
      }
    }

    return {
      entries: trimmed.map((e) => ({ ...e })),
      rank,
      isNewBest,
    };
  }

  /**
   * Remove stored leaderboard entries.
   */
  clear() {
    if (this.storage && typeof this.storage.removeItem === 'function') {
      try {
        this.storage.removeItem(this.key);
      } catch {
        // Ignore storage errors.
      }
    }
  }
}
