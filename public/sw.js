/* Term Organize notifications and offline navigation. */
self.addEventListener("push", (event) => {
  let payload = { title: "Seat alert", body: "A watched section changed.", url: "/watchlist" };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    /* keep the fallback copy */
  }
  event.waitUntil(self.registration.showNotification(payload.title, { body: payload.body, data: { url: payload.url } }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/watchlist";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Only intercept document navigations. Never cache pages, API data or user input.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(navigate(request));
});

async function navigate(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response.status < 500) return response;
  } catch {
    // The server may be unreachable even when the browser reports being online.
  } finally {
    clearTimeout(timer);
  }

  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page unavailable | Term Organize</title>
<style>
  body { font: 1rem/1.5 system-ui, sans-serif; margin: 10vh auto; max-width: 36rem; padding: 1rem; background: #f3efe9; color: #1c1416 }
  button { font: inherit; padding: .75rem 1.25rem; border: 0; border-radius: 2rem; background: #c8102e; color: white; cursor: pointer }
  button:focus-visible { outline: 3px solid; outline-color: #1c1416; outline-offset: 3px }
</style>
<main>
  <h1>Term Organize is unavailable</h1>
  <p role="alert">You may be offline or the server may be slow. Check your connection and retry this page.</p>
  <button type="button" onclick="location.reload()">Retry page</button>
</main>
<footer><p>Unofficial. Not affiliated with, endorsed by, or sponsored by Northeastern University or Sandbox.</p></footer>
</html>`, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
