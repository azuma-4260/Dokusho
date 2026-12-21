export function watchVersion(registration: ServiceWorkerRegistration, notify: () => void) {
  function check() {
    if (registration.active && registration.waiting) notify();
  }
  function track() {
    registration.installing?.addEventListener("statechange", check);
  }
  registration.addEventListener("updatefound", track);
  track();
  check();
}

export function switchVersion(registration: ServiceWorkerRegistration, reload: () => void) {
  const next = registration.waiting;
  if (!next) {
    reload();
    return;
  }
  next.addEventListener("statechange", () => {
    if (next.state !== "activating") reload();
  });
  next.postMessage("switch");
}
