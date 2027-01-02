// Lazy toast bridge (post-762 speed audit): sonner is ~62 KB of
// source and sat in the entry chunk solely because App mounted
// <Toaster> eagerly and TopBar imported toast(). The Toaster now
// loads as its own chunk at boot (components/LazyToaster), and
// entry-chunk callers use toastError() here instead of importing
// sonner. Sonner drops toasts published before a Toaster subscribes
// (publish to zero subscribers, no replay), so calls that arrive
// before LazyToaster mounts are queued and flushed on ready; if the
// sonner chunk never loads, the queue simply never flushes — the
// same degradation as the Toaster itself failing to load.
const _queue = [];
let _ready = false;

function _deliver(message) {
    import("sonner")
        .then((m) => { m.toast.error(message); })
        .catch(() => { /* toast surface unavailable; never crash the caller */ });
}

export function toastError(message) {
    if (typeof message !== "string" || !message) return;
    if (_ready) { _deliver(message); return; }
    if (_queue.length < 10) _queue.push(message);
}

export function markToasterReady() {
    if (_ready) return;
    _ready = true;
    const pending = _queue.splice(0, _queue.length);
    pending.forEach(_deliver);
}
