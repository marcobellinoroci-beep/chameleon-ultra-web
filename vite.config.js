import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Project site on GitHub Pages:
 * https://marcobellinoroci-beep.github.io/chameleon-ultra-web/
 * Asset URLs, the manifest and the service worker all live under this path.
 */
const pagesBase = "/chameleon-ultra-web/";

function walk(dir, prefix, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, `${prefix}${ent.name}/`, out);
    else if (ent.name !== "sw.js") out.push(`./${prefix}${ent.name}`);
  }
}

function withSlash(base) {
  return base.endsWith("/") ? base : `${base}/`;
}

/** `./` and `./assets/x` become `/chameleon-ultra-web/` and `/chameleon-ultra-web/assets/x`. */
function toScopeUrl(rel, base) {
  const root = withSlash(base);
  if (rel === "./") return root;
  return `${root}${rel.replace(/^\.\//, "")}`;
}

function resolveBuiltAsset(dir, href, base) {
  let rel = href;
  const root = withSlash(base);
  if (rel.startsWith(root)) rel = rel.slice(root.length);
  rel = rel.replace(/^\.\//, "").replace(/^\//, "");
  return path.join(dir, rel);
}

/** Writes a same-origin service worker into dist/. No CDN, no remote workbox. */
function offlineServiceWorker() {
  let base = pagesBase;
  let outDir = "dist";
  return {
    name: "offline-service-worker",
    apply: "build",
    configResolved(config) {
      base = config.base || pagesBase;
      outDir = config.build.outDir;
    },
    closeBundle() {
      const dist = path.resolve(outDir);
      const assets = ["./"];
      walk(dist, "", assets);
      const scope = withSlash(base);
      const unique = [...new Set(assets.map((rel) => toScopeUrl(rel, scope)))];
      if (!unique.every((url) => url.startsWith(scope))) {
        throw new Error(`Precache fuori da ${scope}`);
      }
      // Hash file bytes, not only names. The built names stay stable
      // (assets/index.js), and a name-only cache id would leave the old
      // service worker in place after a Pages update.
      const contentId = assets
        .map((rel) => {
          if (rel === "./") return "./";
          const body = fs.readFileSync(path.join(dist, rel.replace(/^\.\//, "")));
          return `${rel}:${crypto.createHash("sha256").update(body).digest("hex")}`;
        })
        .join("\n");
      const hash = crypto.createHash("sha256").update(contentId).digest("hex").slice(0, 12);
      const indexUrl = toScopeUrl("./index.html", scope);
      const source = `/* Generated at build time. Precaches this app only. No CDN. */
const CACHE = "cu-hf-${hash}";
const SCOPE = ${JSON.stringify(scope)};
const ASSETS = ${JSON.stringify(unique, null, 2)};
const INDEX = ${JSON.stringify(indexUrl)};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE)) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(event.request).catch(() => {
        if (event.request.mode === "navigate") return caches.match(INDEX);
        return undefined;
      });
    })
  );
});
`;
      fs.writeFileSync(path.join(dist, "sw.js"), source);
    },
  };
}

/** Collapses the Vite build into dist-single/index.html. No remote assets. */
function inlineSingleFile() {
  let base = pagesBase;
  let outDir = "dist-single";
  return {
    name: "inline-single-file",
    apply: "build",
    configResolved(config) {
      base = config.base || pagesBase;
      outDir = config.build.outDir;
    },
    closeBundle() {
      const dir = path.resolve(outDir);
      const htmlPath = path.join(dir, "index.html");
      let html = fs.readFileSync(htmlPath, "utf8");
      html = html.replace(/<link[^>]+rel="modulepreload"[^>]*>\s*/g, "");
      html = html.replace(/<link[^>]+rel="apple-touch-icon"[^>]*>\s*/g, "");
      html = html.replace(/<link[^>]+rel="manifest"[^>]*>\s*/g, "");

      const cssHref = html.match(/<link[^>]+href="([^"]+\.css)"[^>]*>/);
      const jsSrc = html.match(/<script[^>]+src="([^"]+\.js)"[^>]*><\/script>/);
      if (!cssHref || !jsSrc) {
        throw new Error("Build singolo: tag CSS o JS non trovato in index.html");
      }
      const css = fs.readFileSync(resolveBuiltAsset(dir, cssHref[1], base), "utf8");
      const js = fs.readFileSync(resolveBuiltAsset(dir, jsSrc[1], base), "utf8");
      html = html.replace(cssHref[0], () => `<style>\n${css}\n</style>`);
      // The bundle has no import/export, so a classic script also runs from a file URL.
      html = html.replace(jsSrc[0], () => `<script>\n${js}\n</script>`);

      const svgPath = path.join(dir, "favicon.svg");
      if (fs.existsSync(svgPath)) {
        const uri = `data:image/svg+xml,${encodeURIComponent(fs.readFileSync(svgPath, "utf8"))}`;
        html = html.replace(/href="[^"]*favicon\.svg"/, `href="${uri}"`);
      }
      fs.writeFileSync(htmlPath, html);
      fs.rmSync(path.join(dir, "assets"), { recursive: true, force: true });
      for (const extra of ["sw.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "favicon.svg"]) {
        fs.rmSync(path.join(dir, extra), { force: true });
      }
    },
  };
}

const singleFile = process.env.SINGLE_FILE === "1";

export default defineConfig({
  base: pagesBase,
  plugins: singleFile ? [inlineSingleFile()] : [offlineServiceWorker()],
  build: {
    outDir: singleFile ? "dist-single" : "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  server: { host: "0.0.0.0", port: 43123, strictPort: true },
  preview: { host: "0.0.0.0", port: 43123, strictPort: true },
});
