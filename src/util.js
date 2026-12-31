/** An expected failure whose message is safe to show to the Discord user. */
export class UserError extends Error {}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

export function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Map with a maximum size and per-entry lifetime. Oldest entries go first. */
export class TtlCache {
  #map = new Map();

  constructor({ ttlMs, max }) {
    this.ttlMs = ttlMs;
    this.max = max;
  }

  get(key) {
    const hit = this.#map.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.#map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value) {
    this.#map.delete(key);
    this.#map.set(key, { value, expires: Date.now() + this.ttlMs });
    if (this.#map.size > this.max) this.#map.delete(this.#map.keys().next().value);
  }

  delete(key) {
    this.#map.delete(key);
  }
}
