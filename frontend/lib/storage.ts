type Area = 'localStorage' | 'sessionStorage';

/**
 * Browser storage that never throws. Private windows, blocked site data and the server all read as
 * empty and drop writes: everything kept here is a convenience the page works without.
 */
function safe(area: Area) {
  return {
    get(key: string): string | null {
      try {
        return window[area].getItem(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string) {
      try {
        window[area].setItem(key, value);
      } catch {}
    },
    remove(key: string) {
      try {
        window[area].removeItem(key);
      } catch {}
    },
    /** A stored JSON value, or `fallback` when it is missing or unreadable. */
    getJson<T>(key: string, fallback: T): T {
      const raw = this.get(key);
      if (raw === null) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    },
    setJson(key: string, value: unknown) {
      this.set(key, JSON.stringify(value));
    },
  };
}

export const local = safe('localStorage');
export const session = safe('sessionStorage');
