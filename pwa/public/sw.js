/* ───────────────────────────────────────────────────────
   Anki Vocab — Service Worker
   Linear dark-canvas PWA · offline-first architecture
   ─────────────────────────────────────────────────────── */

// The `anki-vocab-<version>` cache name below is rewritten at build time (see
// swPrecachePlugin in vite.config.ts) — the version is a hash of the final
// sw.js content, so any asset change automatically produces a new cache name.
// In dev the placeholder string stays as a stable literal.
const CACHE_NAME = "anki-vocab-__SW_CACHE_VERSION__";
// Tie the runtime cache to the app version so upgrades purge stale API/media
// responses (including cached due lists from older workers).
const RUNTIME_CACHE = `${CACHE_NAME}-runtime`;
const SYNC_TAG_REVIEWS = "sync-reviews";
const PERIODIC_TAG_CHECK = "periodic-check";

/* ── App Shell (pre-cached on install) ────────────────── */

const APP_SHELL = [
	"/",
	"/index.html",
	"/manifest.webmanifest",
	"/offline.html",
	"/icon.svg",
	"/icon-192.png",
	"/icon-512.png",
];

// Replaced at build time with the full list of build outputs (including
// content-hashed /assets/* bundles). In dev this stays empty and only
// APP_SHELL is precached.
const PRECACHE_URLS = [];

/* ── Cached API paths (GET requests only) ─────────────── */

const CACHED_API_PATHS = [
	"/api/review/familiar",
	"/api/review/quiz",
	"/api/stats/summary",
	"/api/notes/search",
	"/api/decks",
	"/api/models",
];

/* ═══════════════════════════════════════════════════════
   Install — pre-cache app shell
   ═══════════════════════════════════════════════════════ */

self.addEventListener("install", (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE_NAME);
			const urls = [...new Set([...APP_SHELL, ...PRECACHE_URLS])];
			// Cache entries individually: a single missing asset must not discard the
			// whole app shell (cache.addAll is atomic).
			const results = await Promise.allSettled(urls.map((url) => cache.add(url)));
			const failed = results.filter((result) => result.status === "rejected").length;
			if (failed > 0) {
				console.warn(`[sw] install: ${failed}/${urls.length} assets not cached`);
			}
			// No skipWaiting() here: the page decides when to activate a new
			// version so a reload never happens mid-review (see the update toast
			// in main.ts).
		})(),
	);
});

/* ═══════════════════════════════════════════════════════
   Activate — purge old caches, claim clients
   ═══════════════════════════════════════════════════════ */

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			const keep = [CACHE_NAME, RUNTIME_CACHE];
			await Promise.all(keys.filter((key) => !keep.includes(key)).map((key) => caches.delete(key)));
			await clients.claim();
		})(),
	);
});

/* ═══════════════════════════════════════════════════════
   Fetch — intelligent caching per request type
   ═══════════════════════════════════════════════════════ */

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") return;

	const url = new URL(request.url);

	// Only handle same-origin requests
	if (url.origin !== self.location.origin) return;

	// The due list is intentionally never cached here: IndexedDB owns the offline
	// review queue, and a stale HTTP copy could reintroduce already-rated cards.
	if (url.pathname.startsWith("/api/review/due")) {
		event.respondWith(fetch(request));
		return;
	}

	// API GET requests — network-first, cache fallback
	if (url.pathname.startsWith("/api/")) {
		if (shouldCacheApiPath(url.pathname)) {
			event.respondWith(networkFirstWithCache(request));
		} else {
			// Other API calls: network-only
			event.respondWith(fetch(request).catch(() => offlineResponse()));
		}
		return;
	}

	// Media files (dictionary images, screenshots) — immutable runtime cache
	if (url.pathname.startsWith("/media/")) {
		event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
		return;
	}

	// Navigation — network-first, offline fallback
	if (request.mode === "navigate") {
		event.respondWith(navigationStrategy(request));
		return;
	}

	// Static assets — stale-while-revalidate
	event.respondWith(staleWhileRevalidate(request));
});

/* ── Strategies ───────────────────────────────────────── */

async function navigationStrategy(request) {
	try {
		const response = await fetch(request);
		if (response.ok) {
			const cache = await caches.open(CACHE_NAME);
			cache.put(request, response.clone());
		}
		return response;
	} catch {
		// Try the requested URL, then the precached app shell, then the standalone
		// offline page. The shell always exists after install, so the app boots
		// (and shows cached cards) instead of a dead-end page.
		const cached = await caches.match(request);
		if (cached) return cached;

		const shell = await caches.match("/");
		if (shell) return shell;

		const offline = await caches.match("/offline.html");
		if (offline) return offline;

		return new Response("You're offline. Connect to the internet to continue.", {
			status: 503,
			statusText: "Service Unavailable",
			headers: { "Content-Type": "text/plain" },
		});
	}
}

async function staleWhileRevalidate(request, cacheName = CACHE_NAME) {
	const cache = await caches.open(cacheName);
	const cached = await cache.match(request);

	const fetchPromise = fetch(request)
		.then((response) => {
			if (response.ok) {
				cache.put(request, response.clone());
			}
			return response;
		})
		.catch(() => cached);

	return cached ?? fetchPromise;
}

async function networkFirstWithCache(request) {
	try {
		const response = await fetch(request);
		if (response.ok) {
			const cache = await caches.open(RUNTIME_CACHE);
			cache.put(request, response.clone());
		}
		return response;
	} catch {
		const cached = await caches.match(request);
		if (cached) {
			// Add header to indicate stale data
			const headers = new Headers(cached.headers);
			headers.set("X-Served-From", "cache");
			return new Response(cached.body, {
				status: cached.status,
				statusText: cached.statusText,
				headers,
			});
		}
		return offlineResponse();
	}
}

function shouldCacheApiPath(pathname) {
	return CACHED_API_PATHS.some((p) => pathname.startsWith(p));
}

function offlineResponse() {
	return new Response(JSON.stringify({ error: "offline", message: "You are currently offline." }), {
		status: 503,
		statusText: "Offline",
		headers: { "Content-Type": "application/json", "X-Served-From": "sw-offline" },
	});
}

/* ═══════════════════════════════════════════════════════
   Background Sync — review submissions
   ═══════════════════════════════════════════════════════ */

self.addEventListener("sync", (event) => {
	if (event.tag === SYNC_TAG_REVIEWS) {
		event.waitUntil(triggerClientSync());
	}
});

async function triggerClientSync() {
	const allClients = await clients.matchAll({ type: "window" });
	for (const client of allClients) {
		client.postMessage({ type: "trigger-sync" });
	}
}

/* ═══════════════════════════════════════════════════════
   Periodic Sync — background badge refresh
   ═══════════════════════════════════════════════════════ */

self.addEventListener("periodicsync", (event) => {
	if (event.tag === PERIODIC_TAG_CHECK) {
		event.waitUntil(requestBadgeRefresh());
	}
});

/**
 * Ask open pages to refresh the badge themselves. The SW cannot fetch
 * /api/review/due directly because it has no access to the Authorization
 * token (kept in localStorage on the page).
 */
async function requestBadgeRefresh() {
	const allClients = await clients.matchAll({ type: "window" });
	for (const client of allClients) {
		client.postMessage({ type: "trigger-badge-refresh" });
	}
}

/* ═══════════════════════════════════════════════════════
   Message Handlers
   ═══════════════════════════════════════════════════════ */

self.addEventListener("message", (event) => {
	const msg = event.data;
	if (!msg?.type) return;

	switch (msg.type) {
		case "SKIP_WAITING":
			self.skipWaiting();
			break;
		case "REGISTER_SYNC":
			if ("sync" in self.registration) {
				self.registration.sync.register(SYNC_TAG_REVIEWS).catch(() => {
					// Background sync not supported
				});
			}
			break;
		case "REGISTER_PERIODIC_SYNC":
			if ("periodicSync" in self.registration) {
				self.registration.periodicSync
					.register(PERIODIC_TAG_CHECK, { minInterval: 60 * 60 * 1000 }) // 1 hour min
					.catch(() => {
						// Periodic sync not supported/permitted
					});
			}
			break;
		case "UPDATE_BADGE":
			requestBadgeRefresh();
			break;
	}
});
