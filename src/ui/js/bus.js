const listeners = new Map();

export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, []);
    const list = listeners.get(evt);
    list.push(fn);
    return () => {
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    };
  },
  once(evt, fn) {
    const off = this.on(evt, (...args) => {
      off();
      fn(...args);
    });
    return off;
  },
  emit(evt, payload) {
    const list = listeners.get(evt);
    if (!list) return;
    for (const fn of list) {
      try { fn(payload); } catch (e) {
        console.error(`[bus] ${evt} handler error:`, e);
        setTimeout(() => { throw e; }, 0);   // reaches window.onerror → logged by the server
      }
    }
  }
};
