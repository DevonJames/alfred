/**
 * 3D memory graph (beta) — ForceGraph3D + amber nebula look.
 * Graph mode lays nodes on three nested spheres (see memory-sphere-layout.js).
 * Reuses classic /memory/graph/data and node APIs.
 */
(() => {
  const sidebarEmbed = new URLSearchParams(location.search).get("embed") === "1";

  function apiUrl(path) {
    return typeof alfredUrl === "function" ? alfredUrl(path) : path;
  }

  // Saturated type hues — dark enough to survive bloom without washing to white
  const COLORS = {
    Entity: "#d4a017", // people / gold
    Organization: "#3d7ab8",
    Episode: "#3d8f5a",
    Assertion: "#c45a3a",
    Observation: "#3a9bb0",
    Artifact: "#8a7e6a",
  };

  const ACCENT_A = "#ffe9a8";
  const ACCENT_B = "#7ec8d6";
  const PATH_CORE = "#ffd978";
  const DIM = "rgba(48, 36, 22, 0.12)";
  const LINK_DIM = "rgba(48, 36, 22, 0.05)";
  const LINK_NEAR = "rgba(180, 140, 70, 0.22)";
  const LINK_HOT = "#ffe29a";
  const LINK_BASE = "rgba(196, 150, 70, 0.18)";

  function fadeColor(color, alpha) {
    const text = String(color || "").trim();
    const hex = text.match(/^#([0-9a-f]{6})$/i);
    if (hex) {
      const n = hex[1];
      return `rgba(${parseInt(n.slice(0, 2), 16)},${parseInt(n.slice(2, 4), 16)},${parseInt(n.slice(4, 6), 16)},${alpha})`;
    }
    const rgba = text.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?/i);
    if (rgba) {
      const base = rgba[4] == null ? 1 : Number(rgba[4]);
      return `rgba(${rgba[1]},${rgba[2]},${rgba[3]},${(base * alpha).toFixed(3)})`;
    }
    return `rgba(138,125,104,${alpha})`;
  }
  const LINK_HIGHWAY = "rgba(232, 180, 90, 0.45)";

  const isPublicEmbed = window.ALFRED_GRAPH_EMBED?.public === true;

  const state = {
    raw: null,
    types: new Set(
      isPublicEmbed
        ? ["Entity", "Organization", "Episode", "Assertion", "Observation", "Artifact"]
        : ["Entity", "Episode", "Assertion"],
    ),
    query: "",
    queryB: "",
    queryDate: "",
    queryAddedFrom: "",
    queryAddedTo: "",
    addedMode: "day",
    /** Observation subtypes. Transcripts start off so takeaways stay readable. */
    observationKinds: new Set(
      isPublicEmbed
        ? ["takeaway", "transcript", "summary", "action", "question", "photo", "other"]
        : ["takeaway", "summary", "action", "question", "photo", "other"],
    ),
    bridge: null,
    matchA: new Set(),
    matchB: new Set(),
    matchDate: new Set(),
    matchAdded: 0,
    egoId: null,
    focusId: null,
    activityFocus: null,
    activityNear: null,
    blinkOn: false,
    lastLit: null,
    nodes: [],
    links: [],
    graph: null,
    bloomReady: false,
    bloomPass: null,
    cameraKey: "",
    pathCore: null,
    cameraPrimed: false,
    labelIds: new Set(),
    /** @type {"graph" | "embedding"} */
    layoutMode: "graph",
    embeddingPositions: null,
    embeddingMeta: null,
    embeddingMissing: true,
    embeddingStale: false,
    /** @type {null | { method: string, dims: number, disclaimer: string, points: any[], metrics: any }} */
    semanticMap: null,
    embedMethod: "mds-cosine",
    embedDims: 2,
    embedKnnK: 3,
    embedSimThreshold: 0.55,
    embedShowEdges: true,
    embedRevealGroups: false,
    embedShowOutliers: false,
    forcesWired: false,
    layoutEngineApplied: null,
  };

  const elStage = document.getElementById("graph-3d");
  const elStats = document.getElementById("stats");
  const elDetail = document.getElementById("detail");
  const elDetailBody = document.getElementById("detail-body");
  const elOverlay = document.getElementById("detail-overlay");
  const elOverlayName = document.getElementById("detail-overlay-name");
  const elOverlayText = document.getElementById("detail-overlay-text");
  const elEmpty = document.getElementById("empty");
  const elEmptyTitle = elEmpty?.querySelector("h2");
  const elEmptyLead = document.getElementById("empty-lead");
  const elEmptyDiag = document.getElementById("empty-diag");
  const elQ = document.getElementById("q");
  const elQ2 = document.getElementById("q2");
  const elQDate = document.getElementById("qDate");
  const elQAddedFrom = document.getElementById("qAddedFrom");
  const elQAddedTo = document.getElementById("qAddedTo");
  const elAddedModes = document.getElementById("added-modes");
  const elBridgeHint = document.getElementById("bridge-hint");
  const elDateHint = document.getElementById("date-hint");
  const elAddedHint = document.getElementById("added-hint");
  const elJob = document.getElementById("job-progress");
  const elJobTitle = document.getElementById("job-progress-title");
  const elJobLabel = document.getElementById("job-progress-label");
  const elJobBar = document.getElementById("job-progress-bar");
  const elJobFill = document.getElementById("job-progress-fill");
  const elJobCount = document.getElementById("job-progress-count");
  const elJobPct = document.getElementById("job-progress-pct");

  function matchesDateHaystack(hay, query) {
    return window.AlfredDateQuery?.matchesDateHaystack?.(hay, query) === true;
  }

  function matchDateNodeIds(nodes, query) {
    const q = String(query || "").trim();
    if (!q) return new Set();
    const hits = new Set();
    for (const n of nodes) {
      const hay = `${n.label || ""} ${n.searchText || ""}`;
      if (matchesDateHaystack(hay, q)) hits.add(n.id);
    }
    return hits;
  }

  function typeColor(t) {
    return COLORS[t] || "#c4a35a";
  }

  function lightenHex(hex, amount) {
    const raw = String(hex || "").replace("#", "");
    if (raw.length !== 6) return hex;
    const n = Number.parseInt(raw, 16);
    if (!Number.isFinite(n)) return hex;
    const mix = (c) => Math.min(255, Math.round(c + (255 - c) * amount));
    const r = mix((n >> 16) & 255);
    const g = mix((n >> 8) & 255);
    const b = mix(n & 255);
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
  }

  function colorForNode(node) {
    const base = typeColor(displayType(node));
    const deg = node.degree || 0;
    // Mild hub brightening — keep chroma so bloom doesn't flatten to white
    if (deg >= 24) return lightenHex(base, 0.18);
    if (deg >= 12) return lightenHex(base, 0.1);
    return base;
  }

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < String(s).length; i++) h = (Math.imul(31, h) + String(s).charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  /** Pick stable long-range “highway” edges for particle streaks. */
  function pickHighwayKeys(nodes, links, budget) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const scored = [];
    for (const l of links) {
      const s = byId.get(linkEndId(l.source));
      const t = byId.get(linkEndId(l.target));
      if (!s || !t) continue;
      const same = displayType(s) === displayType(t);
      const deg = (s.degree || 1) * (t.degree || 1);
      // Prefer cross-type / hub bridges (read as long-range in the force layout)
      const score = (same ? deg * 0.15 : deg) + (same ? 0 : 400);
      if (score < 80) continue;
      const key = l.key || linkKey(s.id, t.id, l.predicate);
      scored.push({ key, score });
    }
    scored.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    return new Set(scored.slice(0, budget).map((x) => x.key));
  }

  /** Top entity hubs (+ orgs) for floating monospace cluster labels. */
  function pickLabelIds(nodes, limit = 14) {
    const entities = nodes
      .filter((n) => n.type === "Entity" || displayType(n) === "Organization")
      .slice()
      .sort((a, b) => (b.degree || 0) - (a.degree || 0) || String(a.label).localeCompare(String(b.label)));
    const ids = new Set();
    for (const n of entities) {
      if (ids.size >= limit) break;
      const label = String(n.label || "").trim();
      if (!label || label.length < 2) continue;
      if (/^\[superseded\]/i.test(label)) continue;
      ids.add(n.id);
    }
    return ids;
  }

  function formatClusterLabel(label) {
    return String(label || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 28);
  }

  function fillRoundRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  function makeClusterLabelSprite(text) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fontSize = 30;
    const padX = 16;
    const padY = 10;
    const height = fontSize + padY * 2;
    const font = `650 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.font = font;
    const width = Math.ceil(ctx.measureText(text).width) + padX * 2;
    canvas.width = Math.ceil(width * dpr);
    canvas.height = Math.ceil(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = font;
    ctx.textBaseline = "middle";
    // Fully opaque black pill — survives bloom better than translucent fills
    ctx.fillStyle = "#000000";
    ctx.strokeStyle = "rgba(232, 200, 120, 0.55)";
    ctx.lineWidth = 1.5;
    fillRoundRect(ctx, 1, 1, width - 2, height - 2, 10);
    const x = padX;
    const y = height / 2 + 1;
    ctx.fillStyle = "#f5f0e6";
    ctx.fillText(text, x, y);
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    if ("colorSpace" in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({
      map: tex,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 1,
    });
    if ("toneMapped" in mat) mat.toneMapped = false;
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(width / 9.5, height / 9.5, 1);
    sprite.position.y = 22;
    sprite.renderOrder = 10;
    return sprite;
  }

  /** Live sim node with coordinates (paint remaps lose x/y/z unless preserved). */
  function liveNode(id) {
    if (!id) return null;
    const fromGraph = state.graph?.graphData?.()?.nodes?.find((n) => n.id === id);
    if (fromGraph && Number.isFinite(fromGraph.x)) return fromGraph;
    const fromState = state.nodes.find((n) => n.id === id);
    if (fromState && Number.isFinite(fromState.x)) return fromState;
    return fromGraph || fromState || null;
  }

  let cameraFrame = 0;
  let refitWhenSettled = false;

  /**
   * Put the orbit target on the nodes and sit the camera far enough back that
   * those nodes fill the view. The bundled graph helper cannot do this: its
   * fit always looks at the world origin, and its animated move starts the
   * look-at a thousand units in front of the camera, past the cloud.
   */
  function aimCamera(nodes, opts = {}) {
    const Graph = state.graph;
    if (!Graph) return;
    const pts = (nodes || []).filter(
      (n) => n && Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z),
    );
    if (!pts.length) return;
    const look = opts.lookAt && Number.isFinite(opts.lookAt.x) ? opts.lookAt : null;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const n of pts) {
      cx += n.x;
      cy += n.y;
      cz += n.z;
    }
    cx /= pts.length;
    cy /= pts.length;
    cz /= pts.length;
    const lx = look ? look.x : cx;
    const ly = look ? look.y : cy;
    const lz = look ? look.z : cz;
    let radius = 0;
    for (const n of pts) {
      radius = Math.max(radius, Math.hypot(n.x - lx, n.y - ly, n.z - lz));
    }
    radius = Math.max(radius, 8);

    const camera = Graph.camera();
    const controls = Graph.controls?.();
    const aspect = camera.aspect > 0.05 ? camera.aspect : 1;
    const vFov = ((camera.fov || 50) * Math.PI) / 180;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const half = Math.min(vFov, hFov) / 2;
    const margin = opts.margin ?? 1.2;
    const distance = (radius / Math.tan(half)) * margin;

    const targetNow = controls?.target;
    let dx = camera.position.x - (targetNow?.x || 0);
    let dy = camera.position.y - (targetNow?.y || 0);
    let dz = camera.position.z - (targetNow?.z || 0);
    let len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) {
      dx = 0.4;
      dy = 0.75;
      dz = 0.55;
      len = Math.hypot(dx, dy, dz);
    }
    dx /= len;
    dy /= len;
    dz /= len;
    const to = { x: lx + dx * distance, y: ly + dy * distance, z: lz + dz * distance };
    const from = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    const fromLook = {
      x: Number.isFinite(targetNow?.x) ? targetNow.x : 0,
      y: Number.isFinite(targetNow?.y) ? targetNow.y : 0,
      z: Number.isFinite(targetNow?.z) ? targetNow.z : 0,
    };
    const ms = opts.ms ?? 700;
    const token = ++cameraFrame;
    const start = performance.now();
    const step = (now) => {
      if (token !== cameraFrame) return;
      const t = ms <= 0 ? 1 : Math.min(1, (now - start) / ms);
      const e = 1 - (1 - t) * (1 - t);
      const px = from.x + (to.x - from.x) * e;
      const py = from.y + (to.y - from.y) * e;
      const pz = from.z + (to.z - from.z) * e;
      const tx = fromLook.x + (lx - fromLook.x) * e;
      const ty = fromLook.y + (ly - fromLook.y) * e;
      const tz = fromLook.z + (lz - fromLook.z) * e;
      camera.position.set(px, py, pz);
      if (controls?.target) {
        controls.target.set(tx, ty, tz);
        controls.update();
      } else {
        camera.lookAt(tx, ty, tz);
      }
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    if (opts.settled || !opts.afterLayout) return;
    refitWhenSettled = true;
    window.setTimeout(() => {
      refitWhenSettled = false;
    }, 4000);
  }

  function graphNodes() {
    return state.graph?.graphData?.()?.nodes || state.nodes || [];
  }

  function flyToNode(idOrNode, opts = {}) {
    const node =
      typeof idOrNode === "string" || idOrNode == null
        ? liveNode(idOrNode)
        : Number.isFinite(idOrNode?.x)
          ? idOrNode
          : liveNode(idOrNode?.id);
    if (!node || !Number.isFinite(node.x)) return;
    const around = opts.around?.length ? opts.around : [node];
    aimCamera(around, { lookAt: node, margin: opts.margin ?? 1.35, ms: opts.ms ?? 700 });
  }

  function isOrganizationNode(node) {
    if (String(node?.type || "").trim() !== "Entity") return false;
    return String(node?.schemaType || "").toLowerCase().includes("organization");
  }

  function observationKind(node) {
    if (String(node?.type || "").trim() !== "Observation") return "";
    const label = String(node.label || "");
    const tail = label.includes(" · ") ? label.split(" · ").slice(1).join(" · ") : label;
    const kind = tail.trim().toLowerCase();
    if (kind.startsWith("transcript")) return "transcript";
    if (kind.startsWith("takeaway")) return "takeaway";
    if (kind.startsWith("summary")) return "summary";
    if (kind.startsWith("action")) return "action";
    if (kind.startsWith("question")) return "question";
    if (kind.startsWith("photo")) return "photo";
    return "other";
  }

  function nodePassesTypeFilter(node, types) {
    if (!types || types.size === 0) return true;
    const t = String(node.type || "").trim();
    if (t === "Entity") {
      const isOrg = isOrganizationNode(node);
      if (isOrg) return types.has("Organization");
      return types.has("Entity");
    }
    if (t === "Observation") {
      if (!types.has("Observation")) return false;
      return state.observationKinds.has(observationKind(node));
    }
    return types.has(t);
  }

  function displayType(node) {
    return isOrganizationNode(node) ? "Organization" : String(node.type || "Entity").trim();
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function formatNoteOffset(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${minutes}:${String(secs).padStart(2, "0")}`;
  }

  function parseAudioNote(data) {
    const rev = data?.revision || {};
    const schema = rev.schema || {};
    const type = String(rev.type || data?.index?.record_type || "");
    const isNote =
      type === "Episode" &&
      (rev.provenance?.sourceType === "audio_note" ||
        (schema["@type"] === "Event" &&
          typeof schema.transcript === "string" &&
          schema.processingStatus != null));
    if (!isNote) return null;
    return {
      id: data.index?.id || rev.id,
      title: data.index?.name || rev.name || schema.name || "Audio note",
      summary: (typeof schema.description === "string" && schema.description) || rev.text || "",
      takeaways: Array.isArray(schema.takeaways) ? schema.takeaways.map((item) => String(item)) : [],
      photos: Array.isArray(data.notePhotos) && data.notePhotos.length
        ? data.notePhotos
        : Array.isArray(schema.photos) ? schema.photos : [],
      videos: Array.isArray(schema.videos) ? schema.videos : [],
    };
  }

  function noteMediaUrl(note, item, kind) {
    if (item?.url) return apiUrl(item.url);
    const artifactId = item?.artifactId || item?.id;
    if (artifactId) return apiUrl(`/memory/graph/artifact/${encodeURIComponent(artifactId)}`);
    const id = encodeURIComponent(note.id);
    const itemId = encodeURIComponent(item?.id || "");
    return apiUrl(`/notes/${id}/${kind}/${itemId}`);
  }

  function renderNoteMedia(note) {
    const photos = note.photos || [];
    const videos = note.videos || [];
    const takeaways = note.takeaways || [];
    const stills = photos
      .map((photo) => {
        const caption = `${formatNoteOffset(photo.offsetSeconds)}${photo.analysis?.summary ? ` · ${photo.analysis.summary}` : ""}`;
        return `<figure>
          <img src="${escapeHtml(noteMediaUrl(note, photo, "photos"))}" alt="${escapeHtml(photo.filename || "Still")}" />
          <figcaption>${escapeHtml(caption)}</figcaption>
        </figure>`;
      })
      .join("");
    const clips = videos
      .map((video) => {
        const duration = video.durationSeconds ? ` · ${formatNoteOffset(video.durationSeconds)}` : "";
        return `<figure>
          <video controls src="${escapeHtml(noteMediaUrl(note, video, "videos"))}"></video>
          <figcaption>Video at ${escapeHtml(formatNoteOffset(video.offsetSeconds))}${escapeHtml(duration)}</figcaption>
        </figure>`;
      })
      .join("");
    const summary = note.summary
      ? `<p class="note-summary">${escapeHtml(note.summary)}</p>`
      : "";
    const takeawayHtml = takeaways.length
      ? `<ul class="note-takeaways">${takeaways.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
      : "";
    if (!summary && !takeawayHtml && !stills && !clips) return "";
    return `<div class="note-pane">
      ${summary}
      ${takeawayHtml}
      ${stills || clips ? `<div class="note-stills">${stills}${clips}</div>` : ""}
    </div>`;
  }

  function setEmpty(show, title, lead) {
    if (!elEmpty) return;
    elEmpty.classList.toggle("show", !!show);
    if (title && elEmptyTitle) elEmptyTitle.textContent = title;
    if (lead != null && elEmptyLead) elEmptyLead.innerHTML = lead;
  }

  function linkEndId(end) {
    if (end == null) return "";
    return typeof end === "object" ? String(end.id || "") : String(end);
  }

  function matchesQuery(node, q) {
    if (!q) return true;
    const hay = `${node.label || ""} ${node.searchText || ""} ${node.type || ""}`.toLowerCase();
    return q.split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
  }

  function linkKey(source, target, predicate) {
    return source < target
      ? `${source}|${target}|${predicate}`
      : `${target}|${source}|${predicate}`;
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function labelMatchesTokens(label, tokens) {
    const hay = String(label || "");
    return tokens.every((t) => {
      const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(t)}(?:[^a-z0-9]|$)`, "i");
      return re.test(hay);
    });
  }

  function matchNodeIds(nodes, q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    if (!tokens.length) return new Set();
    const needle = tokens.join(" ");

    const labelHits = nodes.filter((n) => labelMatchesTokens(n.label || "", tokens));
    let entities = labelHits.filter((n) => n.type === "Entity");

    const exact = entities.filter(
      (n) => String(n.label || "").trim().toLowerCase() === needle,
    );
    if (exact.length) entities = exact;

    if (entities.length > 1) {
      const orgs = entities.filter((n) =>
        String(n.schemaType || "").toLowerCase().includes("organization"),
      );
      if (orgs.length) entities = orgs;
    }

    const preferred =
      entities.length > 0 ? entities : labelHits.filter((n) => n.type !== "Assertion");
    const finalHits = preferred.length > 0 ? preferred : labelHits;
    if (finalHits.length > 0) return new Set(finalHits.map((n) => n.id));

    const hits = nodes.filter((n) => matchesQuery(n, q));
    const hitEntities = hits.filter((n) => n.type === "Entity");
    return new Set((hitEntities.length > 0 ? hitEntities : hits).map((n) => n.id));
  }

  function projectEntityLinks(nodes, links) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const byAssertion = new Map();

    const attach = (assertionId, endPred, entityId) => {
      const assertNode = byId.get(assertionId);
      if (!assertNode || assertNode.type !== "Assertion") return;
      const ent = byId.get(entityId);
      if (!ent || ent.type !== "Entity") return;
      let bucket = byAssertion.get(assertionId);
      if (!bucket) {
        const fromLabel =
          (String(assertNode.label || "").match(
            /\b(worksAt|worksWith|reportsTo|supervisorOf|colleagueOf|spouseOf|parentOf|partOf|runs|workplaceRole|relatedTo|hiredBy|inventorOf|founderOf|cofounderOf|hasBirthDate)\b/i,
          ) || [])[1] || "relatedTo";
        bucket = { subjects: [], objects: [], predicate: fromLabel };
        byAssertion.set(assertionId, bucket);
      }
      if (endPred === "subject") bucket.subjects.push(entityId);
      else if (endPred === "object") bucket.objects.push(entityId);
    };

    for (const l of links) {
      const s = byId.get(linkEndId(l.source));
      const t = byId.get(linkEndId(l.target));
      if (!s || !t) continue;
      const pred = String(l.predicate || "");
      if (s.type === "Assertion" && t.type === "Entity") {
        attach(s.id, pred === "object" ? "object" : "subject", t.id);
      } else if (t.type === "Assertion" && s.type === "Entity") {
        attach(t.id, pred === "object" ? "object" : "subject", s.id);
      }
    }

    const out = [];
    const seen = new Set();
    for (const [assertionId, bucket] of byAssertion) {
      for (const sub of bucket.subjects) {
        for (const obj of bucket.objects) {
          if (sub === obj) continue;
          const key = linkKey(sub, obj, bucket.predicate);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            source: sub,
            target: obj,
            predicate: bucket.predicate,
            via: assertionId,
            key,
          });
        }
      }
    }
    return out;
  }

  function shortestBridge(fromIds, toIds, entityLinks) {
    const bfsFrom = new Set(fromIds);
    const bfsTo = new Set(toIds);
    for (const id of bfsFrom) {
      if (bfsTo.has(id)) {
        return {
          nodeIds: new Set([id]),
          linkKeys: new Set(),
          hops: 0,
          viaAssertions: new Set(),
        };
      }
    }

    const adj = new Map();
    for (const l of entityLinks) {
      const s = linkEndId(l.source);
      const t = linkEndId(l.target);
      if (!adj.has(s)) adj.set(s, []);
      if (!adj.has(t)) adj.set(t, []);
      adj.get(s).push({ other: t, key: l.key, via: l.via });
      adj.get(t).push({ other: s, key: l.key, via: l.via });
    }

    const parent = new Map();
    const dist = new Map();
    const queue = [];
    for (const id of bfsFrom) {
      dist.set(id, 0);
      queue.push(id);
    }

    let minHops = null;
    const reachedTargets = [];
    while (queue.length) {
      const id = queue.shift();
      const d = dist.get(id) ?? 0;
      if (minHops != null && d > minHops) break;
      if (bfsTo.has(id) && !bfsFrom.has(id)) {
        minHops = d;
        reachedTargets.push(id);
        continue;
      }
      for (const edge of adj.get(id) || []) {
        if (parent.has(edge.other) || bfsFrom.has(edge.other)) continue;
        if (dist.has(edge.other)) continue;
        parent.set(edge.other, { prev: id, key: edge.key, via: edge.via });
        dist.set(edge.other, d + 1);
        queue.push(edge.other);
      }
    }

    if (minHops == null || !reachedTargets.length) {
      return {
        nodeIds: new Set([...bfsFrom, ...bfsTo]),
        linkKeys: new Set(),
        hops: null,
        viaAssertions: new Set(),
      };
    }

    const pathNodes = new Set();
    const pathLinks = new Set();
    const viaAssertions = new Set();
    for (const target of reachedTargets) {
      if ((dist.get(target) ?? Infinity) > minHops) continue;
      let cur = target;
      pathNodes.add(cur);
      while (cur && !bfsFrom.has(cur)) {
        const step = parent.get(cur);
        if (!step) break;
        pathLinks.add(step.key);
        pathNodes.add(step.prev);
        if (step.via) viaAssertions.add(step.via);
        cur = step.prev;
      }
    }
    return { nodeIds: pathNodes, linkKeys: pathLinks, hops: minHops, viaAssertions };
  }

  function expandNeighborhood(nodes, links, seedIds, hops = 2) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    let keep = new Set(seedIds);
    for (let i = 0; i < hops; i++) {
      const grow = new Set(keep);
      for (const l of links) {
        const s = linkEndId(l.source);
        const t = linkEndId(l.target);
        const tryAdd = (nid) => {
          if (keep.has(nid) || grow.has(nid)) return;
          const n = byId.get(nid);
          if (!n) return;
          if (isPublicEmbed || n.type === "Entity" || n.type === "Assertion") grow.add(nid);
        };
        if (keep.has(s)) tryAdd(t);
        if (keep.has(t)) tryAdd(s);
      }
      keep = grow;
    }
    return keep;
  }

  function updateBridgeHint() {
    if (!elBridgeHint) return;
    elBridgeHint.classList.remove("ok", "miss");
    if (state.egoId) {
      const ego = state.raw?.nodes?.find((n) => n.id === state.egoId);
      elBridgeHint.classList.add("ok");
      elBridgeHint.textContent = `Showing connections for “${ego?.label || "selected node"}”.`;
      return;
    }
    const qA = state.query.trim();
    const qB = state.queryB.trim();
    if (!qA || !qB) {
      elBridgeHint.textContent = "Fill both to trace the path between them.";
      return;
    }
    const b = state.bridge;
    if (!b) {
      elBridgeHint.textContent = "";
      return;
    }
    if (b.matchA === 0 || b.matchB === 0) {
      elBridgeHint.classList.add("miss");
      elBridgeHint.textContent =
        b.matchA === 0 && b.matchB === 0
          ? "No matches for either term."
          : b.matchA === 0
            ? `No match for “${qA}”.`
            : `No match for “${qB}”.`;
      return;
    }
    if (!b.connected) {
      elBridgeHint.classList.add("miss");
      elBridgeHint.textContent = `Found both, but no path between “${qA}” and “${qB}”.`;
      return;
    }
    elBridgeHint.classList.add("ok");
    elBridgeHint.textContent =
      b.hops === 0
        ? `Same node matches both “${qA}” and “${qB}”.`
        : `${b.hops} hop${b.hops === 1 ? "" : "s"} between “${qA}” and “${qB}”.`;
  }

  function updateDateHint() {
    if (!elDateHint) return;
    elDateHint.classList.remove("ok", "miss");
    const q = state.queryDate.trim();
    if (!q) {
      elDateHint.textContent = "Month names and numbers match the same dates.";
      return;
    }
    const n = state.matchDate?.size ?? 0;
    if (n === 0) {
      elDateHint.classList.add("miss");
      elDateHint.textContent = `No date matches for “${q}”. Try August, 08, or 08/15.`;
      return;
    }
    elDateHint.classList.add("ok");
    elDateHint.textContent = `${n} date match${n === 1 ? "" : "es"} for “${q}” (names ↔ numbers).`;
  }

  function nodeAddedAt(node) {
    return node?.addedAt || "";
  }

  function nodeAddedInRange(node, range) {
    return window.AlfredDateQuery?.isoInCalendarRange?.(nodeAddedAt(node), range) === true;
  }

  function resolveAddedRange() {
    const a = state.queryAddedFrom.trim();
    const b = state.queryAddedTo.trim();
    if (!a && !b) return null;
    if (a && b) return a <= b ? { start: a, end: b } : { start: b, end: a };
    const day = a || b;
    if (state.addedMode === "from") return { start: day, end: "" };
    if (state.addedMode === "until") return { start: "", end: day };
    return { start: day, end: day };
  }

  function addedRangeLabel(range) {
    if (!range) return "";
    if (range.start && range.end && range.start === range.end) return `on ${range.start}`;
    if (range.start && range.end) return `from ${range.start} through ${range.end}`;
    if (range.start) return `on or after ${range.start}`;
    if (range.end) return `on or before ${range.end}`;
    return "";
  }

  function syncAddedModes() {
    if (!elAddedModes) return;
    const a = state.queryAddedFrom.trim();
    const b = state.queryAddedTo.trim();
    elAddedModes.dataset.locked = a && b ? "1" : "";
    elAddedModes.querySelectorAll("[data-added-mode]").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-added-mode") === state.addedMode);
    });
  }

  function updateAddedHint() {
    if (!elAddedHint) return;
    elAddedHint.classList.remove("ok", "miss");
    const range = resolveAddedRange();
    if (!range) {
      elAddedHint.textContent =
        "One date = that day. Both dates = the range. From / Until open that side. Nodes without an added date stay hidden.";
      return;
    }
    const label = addedRangeLabel(range);
    const total = state.matchAdded ?? 0;
    const shown = state.nodes.length;
    if (total === 0) {
      elAddedHint.classList.add("miss");
      elAddedHint.textContent = `No memories were added ${label}.`;
      return;
    }
    elAddedHint.classList.add("ok");
    elAddedHint.textContent =
      shown === total
        ? `${total} memor${total === 1 ? "y" : "ies"} added ${label}.`
        : `${shown} shown of ${total} added ${label}.`;
  }

  function filteredGraph() {
    if (!state.raw?.nodes?.length) return { nodes: [], links: [] };
    const qA = state.query.trim().toLowerCase();
    const qB = state.queryB.trim().toLowerCase();
    const qDate = state.queryDate.trim();
    const addedRange = resolveAddedRange();
    const rawLinks = state.raw.links || [];

    state.matchA = new Set();
    state.matchB = new Set();
    state.matchDate = new Set();
    state.matchAdded = 0;
    state.bridge = null;
    state.pathCore = null;
    state.activityNear = null;

    const mapNode = (n) => ({
      id: n.id,
      label: n.label || n.type || n.id,
      type: String(n.type || "Entity").trim(),
      schemaType: n.schemaType ?? null,
      searchText: n.searchText || "",
      degree: n.degree || 0,
      updatedAt: n.updatedAt ?? null,
      addedAt: n.addedAt || null,
    });

    const typed = (state.raw.nodes || [])
      .filter((n) => nodePassesTypeFilter(n, state.types))
      .map(mapNode);

    const linksAmong = (nodeList) => {
      const ids = new Set(nodeList.map((n) => n.id));
      return rawLinks
        .map((l) => ({
          source: linkEndId(l.source),
          target: linkEndId(l.target),
          predicate: String(l.predicate || ""),
        }))
        .filter((l) => ids.has(l.source) && ids.has(l.target))
        .map((l) => ({
          ...l,
          key: linkKey(l.source, l.target, l.predicate),
        }));
    };

    const applyDateLens = (nodeList, allForExpand) => {
      if (!qDate) return nodeList;
      const dateIds = matchDateNodeIds(nodeList, qDate);
      state.matchDate = dateIds;
      if (!dateIds.size) return [];
      if (addedRange) return nodeList.filter((n) => dateIds.has(n.id));
      const keep = new Set(dateIds);
      const expanded = expandNeighborhood(allForExpand || nodeList, linksAmong(nodeList), dateIds, 1);
      for (const n of nodeList) {
        if (expanded.has(n.id) && (dateIds.has(n.id) || n.type === "Entity")) keep.add(n.id);
      }
      return nodeList.filter((n) => keep.has(n.id));
    };

    const applyAddedLens = (nodeList) => {
      if (!addedRange) return nodeList;
      state.matchAdded = (state.raw.nodes || []).filter((n) => nodeAddedInRange(n, addedRange)).length;
      return nodeList.filter((n) => nodeAddedInRange(n, addedRange));
    };

    const pool = applyAddedLens(typed);

    if (state.activityFocus?.targetId) {
      const targetId = state.activityFocus.targetId;
      const fromId = state.activityFocus.fromId;
      const links = linksAmong(pool);
      const keep = expandNeighborhood(pool, links, new Set([targetId]), 1);
      const pathNodes = new Set([targetId]);
      const pathLinks = new Set();
      if (fromId && fromId !== targetId) {
        const byId = new Map(pool.map((n) => [n.id, n]));
        const queue = [fromId];
        const prev = new Map();
        const seen = new Set([fromId]);
        while (queue.length) {
          const cur = queue.shift();
          if (cur === targetId) break;
          for (const link of links) {
            const s = link.source;
            const t = link.target;
            const next = s === cur ? t : t === cur ? s : null;
            if (!next || seen.has(next) || !byId.has(next)) continue;
            seen.add(next);
            prev.set(next, { id: cur, key: link.key });
            queue.push(next);
          }
        }
        let cur = targetId;
        while (prev.has(cur)) {
          const step = prev.get(cur);
          pathNodes.add(cur);
          pathLinks.add(step.key);
          pathNodes.add(step.id);
          cur = step.id;
        }
        pathNodes.add(fromId);
        for (const id of pathNodes) keep.add(id);
      }
      state.pathCore = pathNodes;
      state.matchA = new Set([targetId]);
      state.activityNear = keep;
      return {
        nodes: pool,
        links: linksAmong(pool),
        highlight: keep,
        pathLinks,
        pathMode: false,
        viaAssertions: new Set(),
      };
    }

    if (state.egoId) {
      const keep = expandNeighborhood(pool, linksAmong(pool), new Set([state.egoId]), 2);
      state.matchA = new Set([state.egoId]);
      state.pathCore = new Set([state.egoId]);
      let nodes = pool.filter((n) => keep.has(n.id));
      nodes = applyDateLens(nodes);
      const ids = new Set(nodes.map((n) => n.id));
      return {
        nodes,
        links: linksAmong(nodes),
        highlight: ids,
        pathLinks: null,
        pathMode: false,
      };
    }

    if (qA && qB) {
      const matchATyped = matchNodeIds(pool, qA);
      const matchBTyped = matchNodeIds(pool, qB);
      state.matchA = matchATyped.size
        ? matchATyped
        : matchNodeIds(pool, qA);
      state.matchB = matchBTyped.size
        ? matchBTyped
        : matchNodeIds(pool, qB);

      const entityLinks = projectEntityLinks(
        pool,
        rawLinks.map((l) => ({
          source: linkEndId(l.source),
          target: linkEndId(l.target),
          predicate: String(l.predicate || ""),
          key: linkKey(linkEndId(l.source), linkEndId(l.target), String(l.predicate || "")),
        })),
      );
      const bridge = shortestBridge(state.matchA, state.matchB, entityLinks);
      const connected = bridge.hops != null;
      state.bridge = {
        matchA: state.matchA.size,
        matchB: state.matchB.size,
        connected,
        hops: bridge.hops,
      };
      const pathCore = new Set([
        ...state.matchA,
        ...state.matchB,
        ...bridge.nodeIds,
        ...bridge.viaAssertions,
      ]);
      state.pathCore = pathCore;

      let nodes = applyDateLens(pool);
      const highlight = pathCore;
      return {
        nodes,
        links: linksAmong(nodes),
        highlight,
        pathLinks: bridge.linkKeys,
        pathMode: true,
        viaAssertions: bridge.viaAssertions,
      };
    }

    if (qA || qB) {
      state.matchA = qA ? matchNodeIds(pool, qA) : new Set();
      state.matchB = qB ? matchNodeIds(pool, qB) : new Set();
      const seeds = new Set([...state.matchA, ...state.matchB]);
      state.pathCore = seeds;
      let nodes = pool.filter((n) => seeds.has(n.id));
      if (!addedRange) {
        const expanded = expandNeighborhood(pool, linksAmong(pool), seeds, 1);
        nodes = pool.filter((n) => expanded.has(n.id));
      }
      nodes = applyDateLens(nodes);
      return {
        nodes,
        links: linksAmong(nodes),
        highlight: new Set(nodes.map((n) => n.id)),
        pathLinks: null,
        pathMode: false,
      };
    }

    if (qDate) {
      let nodes = applyDateLens(pool);
      const ids = new Set(nodes.map((n) => n.id));
      state.pathCore = state.matchDate;
      return {
        nodes,
        links: linksAmong(nodes),
        highlight: ids,
        pathLinks: null,
        pathMode: false,
      };
    }

    const nodes = pool;
    return {
      nodes,
      links: linksAmong(nodes),
      highlight: null,
      pathLinks: null,
      pathMode: false,
    };
  }

  function nodeVisualColor(node, highlight, pathMode) {
    if (state.layoutMode === "embedding") {
      if (state.embedShowOutliers && state.semanticMap?.points) {
        const hit = state.semanticMap.points.find((p) => p.id === node.id);
        if (hit?.isOutlier) return "#ff6b8a";
      }
      if (state.embedRevealGroups) return typeColor(displayType(node));
      return "#c4a35a";
    }
    if (state.activityFocus) {
      if (node.id === state.activityFocus.targetId) return "#d946ef";
      if (state.pathCore?.has(node.id)) return "#a855f7";
      if (highlight?.has(node.id)) return "#8b6cc4";
      return fadeColor(colorForNode(node), 0.5);
    }
    if (state.matchA.has(node.id) && state.matchB.has(node.id)) return ACCENT_A;
    if (state.matchA.has(node.id)) return ACCENT_A;
    if (state.matchB.has(node.id)) return ACCENT_B;
    if (state.matchDate.has(node.id)) return ACCENT_A;
    if (state.blinkOn && state.activityFocus?.targetId === node.id) return "#fff4d6";
    if (state.focusId === node.id) return "#fff4d6";
    if (pathMode) {
      if (state.pathCore?.has(node.id) || highlight?.has(node.id)) return PATH_CORE;
      return DIM;
    }
    if (highlight && !highlight.has(node.id)) return DIM;
    return colorForNode(node);
  }

  function linkVisualColor(link, pathLinks, highlight, pathMode) {
    const key = link.key || linkKey(linkEndId(link.source), linkEndId(link.target), link.predicate);
    if (state.activityFocus) {
      if (pathLinks && pathLinks.has(key)) return "#c084fc";
      const s = linkEndId(link.source);
      const t = linkEndId(link.target);
      if (highlight?.has(s) && highlight?.has(t)) return "#c084fc";
      return fadeColor(LINK_BASE, 0.5);
    }
    if (pathLinks && pathLinks.has(key)) return LINK_HOT;
    if (link.__highway) return LINK_HIGHWAY;
    if (pathMode) {
      const s = linkEndId(link.source);
      const t = linkEndId(link.target);
      if (state.pathCore?.has(s) && state.pathCore?.has(t)) return LINK_NEAR;
      return LINK_DIM;
    }
    if (highlight) {
      const s = linkEndId(link.source);
      const t = linkEndId(link.target);
      if (!highlight.has(s) || !highlight.has(t)) return LINK_DIM;
    }
    return LINK_BASE;
  }

  function buildSemanticMapLinks(nodes) {
    if (!state.embedShowEdges || !state.semanticMap?.points?.length) return [];
    const visible = new Set(nodes.map((n) => n.id));
    const seen = new Set();
    const links = [];
    for (const p of state.semanticMap.points) {
      if (!visible.has(p.id)) continue;
      for (const nb of p.neighbors || []) {
        if (nb.cosine < state.embedSimThreshold) continue;
        if (!visible.has(nb.id)) continue;
        const a = p.id;
        const b = nb.id;
        const key = a < b ? `${a}::${b}` : `${b}::${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const t = Math.max(
          0,
          Math.min(1, (nb.cosine - state.embedSimThreshold) / Math.max(0.01, 1 - state.embedSimThreshold)),
        );
        links.push({
          source: a,
          target: b,
          predicate: "knn",
          key,
          __hot: false,
          __highway: false,
          __spark: false,
          __width: 0.35 + t * 2.2,
          __color: `rgba(232, 200, 120, ${0.12 + t * 0.7})`,
        });
      }
    }
    return links;
  }

  function publicGraphVisible() {
    return !isPublicEmbed || document.body.classList.contains("view-graph");
  }

  function ensureGraph() {
    if (state.graph) return state.graph;
    if (!elStage || typeof ForceGraph3D !== "function") {
      throw new Error("ForceGraph3D failed to load");
    }

    const Graph = ForceGraph3D({ controlType: "orbit" })(elStage)
      .backgroundColor(new URLSearchParams(location.search).get("embed") === "1" ? "#05080f" : "#030201")
      .showNavInfo(false)
      .cooldownTicks(160)
      .d3AlphaDecay(0.022)
      .d3VelocityDecay(0.32)
      .nodeId("id")
      .nodeLabel(
        (n) =>
          `<div>${escapeHtml(n.label)}</div><span class="tip-type">${escapeHtml(displayType(n))}</span>`,
      )
      .nodeRelSize(3.6)
      .nodeVal((n) => Math.max(0.8, Math.sqrt(n.degree || 1)))
      .nodeOpacity(0.95)
      .nodeColor((n) => n.__color || colorForNode(n))
      .linkColor((l) => l.__color || LINK_BASE)
      .linkWidth((l) => (l.__hot ? 2.6 : l.__highway ? 0.7 : 0.18))
      .linkOpacity(0.92)
      .linkDirectionalParticles((l) =>
        sidebarEmbed ? 0 : l.__hot ? 7 : l.__highway ? 4 : l.__spark ? 1 : 0,
      )
      .linkDirectionalParticleWidth((l) => (l.__hot ? 2.4 : l.__highway ? 1.6 : 0.8))
      .linkDirectionalParticleSpeed((l) => (l.__highway || l.__hot ? 0.0065 : 0.004))
      .linkDirectionalParticleColor((l) => (l.__hot ? "#fff0c0" : "#ffd978"))
      .onNodeClick((node, event) => {
        if (event?.shiftKey) {
          state.focusId = node.id;
          paintGraph({ forceCamera: false });
          flyToNode(node, { dist: 180, ms: 750 });
          return;
        }
        selectNode(node.id);
      })
      .onBackgroundClick(() => {
        closeDetail();
        state.focusId = null;
        paintGraph();
      })
      .onEngineStop(() => {
        if (!refitWhenSettled) return;
        refitWhenSettled = false;
        const nodes = graphNodes();
        if (state.activityFocus?.targetId) {
          aimCamera(highlightedNodes(nodes), {
            lookAt: liveNode(state.activityFocus.targetId),
            margin: 1.25,
            ms: 450,
            settled: true,
          });
          return;
        }
        aimCamera(nodes, { margin: sidebarEmbed ? 1 / 1.3 : 1.12, ms: 500, settled: true });
      });

    wireOrbitPan(Graph);
    if (!sidebarEmbed) tryEnableBloom(Graph);
    state.graph = Graph;
    wireGraphForces(Graph);
    return Graph;
  }

  function wireGraphForces(Graph) {
    Graph.d3Force("center")?.strength?.(0.12);
    Graph.d3Force("charge")?.strength((node) => {
      if (state.layoutMode === "embedding") return 0;
      const deg = node.degree || 1;
      return -42 - Math.min(100, deg * 3.2);
    });
    Graph.d3Force("charge")?.distanceMax?.(420);
    Graph.d3Force("link")
      ?.distance((link) => {
        if (state.layoutMode === "embedding") return 1;
        const s = typeof link.source === "object" ? link.source : null;
        const t = typeof link.target === "object" ? link.target : null;
        if (!s || !t) return 48;
        const same = displayType(s) === displayType(t);
        const hub = Math.max(s.degree || 1, t.degree || 1) >= 18;
        if (same) return hub ? 12 : 20;
        return 120 + Math.min(100, ((s.degree || 0) + (t.degree || 0)) * 0.8);
      })
      ?.strength((link) => {
        if (state.layoutMode === "embedding") return 0;
        const s = typeof link.source === "object" ? link.source : null;
        const t = typeof link.target === "object" ? link.target : null;
        if (!s || !t) return 0.35;
        return displayType(s) === displayType(t) ? 1.15 : 0.1;
      });
    Graph.d3Force("center")?.strength?.(state.layoutMode === "embedding" ? 0 : 0.12);
    state.forcesWired = true;
  }

  function applyLayoutEngine(mode) {
    const Graph = ensureGraph();
    if (state.layoutEngineApplied === mode) {
      // Still refresh force strengths that close over layoutMode
      wireGraphForces(Graph);
      return;
    }
    if (mode === "embedding") {
      Graph.cooldownTicks(0);
      Graph.enableNodeDrag?.(false);
    } else {
      Graph.cooldownTicks(160);
      Graph.d3AlphaDecay(0.022);
      Graph.d3VelocityDecay(0.32);
      Graph.enableNodeDrag?.(true);
      Graph.d3ReheatSimulation?.();
    }
    wireGraphForces(Graph);
    state.layoutEngineApplied = mode;
  }

  /** ⌘ / ⌥ + drag pans; plain drag orbits. Right-drag also pans. */
  function wireOrbitPan(Graph) {
    try {
      const controls = Graph.controls?.();
      if (!controls) return;
      controls.enablePan = true;
      if ("screenSpacePanning" in controls) controls.screenSpacePanning = true;

      const mouse = typeof THREE !== "undefined" ? THREE.MOUSE : null;
      if (!mouse || !controls.mouseButtons) return;

      const setLeftMode = (pan) => {
        controls.mouseButtons.LEFT = pan ? mouse.PAN : mouse.ROTATE;
      };
      setLeftMode(false);

      const syncFromEvent = (e) => {
        setLeftMode(!!(e.metaKey || e.altKey));
      };

      // Capture so mode is set before OrbitControls sees the pointer.
      elStage.addEventListener("pointerdown", syncFromEvent, true);
      window.addEventListener("keydown", (e) => {
        if (e.key === "Meta" || e.key === "Alt" || e.metaKey || e.altKey) setLeftMode(true);
      });
      window.addEventListener("keyup", (e) => {
        if (e.key === "Meta" || e.key === "Alt" || (!e.metaKey && !e.altKey)) setLeftMode(false);
      });
      window.addEventListener("blur", () => setLeftMode(false));
    } catch (err) {
      console.warn("Orbit pan wiring failed:", err);
    }
  }

  function tryEnableBloom(Graph) {
    if (state.bloomReady) return;
    try {
      if (typeof THREE === "undefined" || !THREE.UnrealBloomPass) return;
      const composer = Graph.postProcessingComposer?.();
      if (!composer) return;
      // Low strength + high threshold so type colors stay visible in dense clouds
      const bloom = new THREE.UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.22,
        0.4,
        0.82,
      );
      composer.addPass(bloom);
      state.bloomPass = bloom;
      state.bloomReady = true;
      syncBloomForLayout();
    } catch (err) {
      console.warn("Bloom unavailable:", err);
    }
  }

  function syncBloomForLayout() {
    const bloom = state.bloomPass;
    if (!bloom) return;
    // Embedding space is dense — bloom turns every type into white otherwise
    if (state.layoutMode === "embedding") {
      bloom.strength = 0.08;
      bloom.threshold = 0.92;
      bloom.radius = 0.25;
    } else {
      bloom.strength = 0.28;
      bloom.threshold = 0.78;
      bloom.radius = 0.35;
    }
  }

  function parseLinkColor(color) {
    const text = String(color || "");
    const rgba = text.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?/i);
    if (rgba) {
      const hex = (Number(rgba[1]) << 16) | (Number(rgba[2]) << 8) | Number(rgba[3]);
      return { hex, opacity: rgba[4] == null ? 1 : Number(rgba[4]) };
    }
    const hex = text.match(/^#([0-9a-f]{6})$/i);
    if (hex) return { hex: Number.parseInt(hex[1], 16), opacity: 1 };
    return { hex: 0xc49646, opacity: 0.55 };
  }

  function sphereLinkObject() {
    const geom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]);
    const mat = new THREE.LineBasicMaterial({
      color: 0xc49646,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const line = new THREE.Line(geom, mat);
    line.frustumCulled = false;
    return line;
  }

  function updateSphereLink(obj, coords, link) {
    const start = coords.start;
    const end = coords.end;
    const source = typeof link.source === "object" ? link.source : null;
    const target = typeof link.target === "object" ? link.target : null;
    const color = String(link.__color || "");
    const key = [
      start.x.toFixed(2),
      start.y.toFixed(2),
      start.z.toFixed(2),
      end.x.toFixed(2),
      end.y.toFixed(2),
      end.z.toFixed(2),
      source?.__shell ?? "",
      target?.__shell ?? "",
      color,
      link.__hot ? "1" : "0",
    ].join("|");
    if (obj.userData.sphereKey === key) return true;
    obj.userData.sphereKey = key;
    const points = AlfredSphereLayout.linkPath(
      { x: start.x, y: start.y, z: start.z },
      { x: end.x, y: end.y, z: end.z },
      source?.__shell ?? null,
      target?.__shell ?? null,
    );
    const geom = new THREE.BufferGeometry().setFromPoints(
      points.map((point) => new THREE.Vector3(point.x, point.y, point.z)),
    );
    geom.computeBoundingSphere();
    obj.geometry?.dispose?.();
    obj.geometry = geom;
    const parsed = parseLinkColor(color);
    obj.material.color.setHex(parsed.hex);
    obj.material.opacity = link.__hot ? parsed.opacity : Math.max(parsed.opacity, 0.5);
    obj.material.transparent = obj.material.opacity < 1;
    obj.position.set(0, 0, 0);
    return true;
  }

  function paintGraph(opts = {}) {
    const { forceCamera = false } = opts;
    if (!publicGraphVisible()) return;
    const filtered = filteredGraph();
    updateBridgeHint();
    updateDateHint();

    const highlight = filtered.highlight;
    const pathLinks = filtered.pathLinks;
    const pathMode = !!filtered.pathMode;
    const nodeCount = filtered.nodes.length;

    const highwayBudget =
      state.layoutMode === "embedding"
        ? 0
        : pathMode
          ? 0
          : nodeCount > 1200
            ? 28
            : nodeCount > 600
              ? 40
              : 56;
    const highwayKeys = pickHighwayKeys(filtered.nodes, filtered.links, highwayBudget);
    const hubLabelIds = pickLabelIds(filtered.nodes, pathMode ? 8 : 16);
    state.labelIds = new Set([
      ...hubLabelIds,
      ...state.matchA,
      ...state.matchB,
      ...state.matchDate,
    ]);
    if (state.focusId) state.labelIds.add(state.focusId);
    if (pathMode && state.pathCore) {
      for (const id of state.pathCore) {
        const n = filtered.nodes.find((x) => x.id === id);
        if (n && (n.type === "Entity" || displayType(n) === "Organization")) {
          state.labelIds.add(id);
        }
      }
    }

    // Tiny ambient sparks (stable), separate from highways
    const sparkBudget =
      state.layoutMode === "embedding" || pathMode ? 0 : nodeCount > 800 ? 24 : 48;

    const prevById = new Map((state.nodes || []).map((n) => [n.id, n]));
    const embedPos = state.layoutMode === "embedding" ? state.embeddingPositions : null;
    const sphereLayout =
      !embedPos && globalThis.AlfredSphereLayout
        ? AlfredSphereLayout.layoutMemorySpheres(filtered.nodes, filtered.links)
        : null;
    const nodes = filtered.nodes.map((n) => {
      const onPath = !!(state.pathCore?.has(n.id) || highlight?.has(n.id));
      const prev = prevById.get(n.id);
      const next = {
        ...n,
        __color: nodeVisualColor(n, highlight, pathMode),
        __path: pathMode && onPath,
        __label: state.labelIds.has(n.id),
        __valBoost: pathMode && onPath ? 2.4 : n.degree >= 20 ? 1.35 : 1,
      };
      if (embedPos) {
        const p = embedPos[n.id];
        if (p && Number.isFinite(p.x)) {
          next.x = p.x;
          next.y = p.y;
          next.z = state.embedDims === 2 ? 0 : p.z;
          next.fx = next.x;
          next.fy = next.y;
          next.fz = next.z;
          next.vx = 0;
          next.vy = 0;
          next.vz = 0;
        } else {
          // Unembedded nodes park near origin so the cloud stays readable
          const h = hashStr(n.id);
          next.x = ((h % 40) - 20) * 0.4;
          next.y = (((h >> 8) % 40) - 20) * 0.4;
          next.z = (((h >> 16) % 40) - 20) * 0.4;
          next.fx = next.x;
          next.fy = next.y;
          next.fz = next.z;
        }
      } else if (sphereLayout?.positions[n.id]) {
        const spot = sphereLayout.positions[n.id];
        next.x = spot.x;
        next.y = spot.y;
        next.z = spot.z;
        next.fx = spot.x;
        next.fy = spot.y;
        next.fz = spot.z;
        next.vx = 0;
        next.vy = 0;
        next.vz = 0;
        next.__shell = spot.shell;
        next.__radius = spot.radius;
      } else {
        next.fx = undefined;
        next.fy = undefined;
        next.fz = undefined;
        // Keep sim positions so camera / layout don't jump to origin
        if (prev && Number.isFinite(prev.x)) {
          next.x = prev.x;
          next.y = prev.y;
          next.z = prev.z;
          if (Number.isFinite(prev.vx)) next.vx = prev.vx;
          if (Number.isFinite(prev.vy)) next.vy = prev.vy;
          if (Number.isFinite(prev.vz)) next.vz = prev.vz;
        }
      }
      return next;
    });

    const links =
      state.layoutMode === "embedding"
        ? buildSemanticMapLinks(nodes)
        : filtered.links.map((l) => {
            const key = l.key || linkKey(l.source, l.target, l.predicate);
            const s = linkEndId(l.source);
            const t = linkEndId(l.target);
            const hot = !!(pathMode && state.pathCore?.has(s) && state.pathCore?.has(t));
            const highway = !hot && highwayKeys.has(key);
            const spark =
              !hot &&
              !highway &&
              sparkBudget > 0 &&
              hashStr(key) % Math.max(8, Math.floor(filtered.links.length / sparkBudget)) === 0;
            const linkObj = {
              ...l,
              key,
              __hot: hot,
              __highway: highway,
              __near: false,
              __spark: spark,
            };
            linkObj.__color = hot
              ? LINK_HOT
              : linkVisualColor(linkObj, pathLinks, highlight, pathMode);
            return linkObj;
          });

    if (recolorLiveGraph(nodes, links)) return;
    state.nodes = nodes;
    state.links = links;
    syncAddedModes();
    updateAddedHint();

    const Graph = ensureGraph();
    applyLayoutEngine(state.layoutMode);
    syncBloomForLayout();
    if (state.layoutMode === "embedding") {
      Graph.numDimensions?.(state.embedDims);
      Graph.linkVisibility(true);
      Graph.linkWidth((l) => l.__width || 0.4);
      Graph.linkDirectionalParticles(0);
      Graph.linkThreeObject(() => false);
      Graph.linkPositionUpdate(() => false);
    } else {
      Graph.numDimensions?.(3);
      Graph.linkWidth((l) => (l.__hot ? 2.6 : l.__highway ? 0.7 : 0.18));
      if (sphereLayout) {
        Graph.cooldownTicks(1);
        Graph.enableNodeDrag?.(false);
        Graph.linkThreeObject(() => sphereLinkObject());
        Graph.linkThreeObjectExtend(false);
        Graph.linkPositionUpdate((obj, coords, link) => updateSphereLink(obj, coords, link));
        Graph.linkDirectionalParticles(0);
      } else {
        Graph.linkThreeObject(() => false);
        Graph.linkPositionUpdate(() => false);
        Graph.linkDirectionalParticles((l) =>
          sidebarEmbed ? 0 : l.__hot ? 7 : l.__highway ? 4 : l.__spark ? 1 : 0,
        );
      }
    }
    Graph.nodeVal((n) => Math.max(0.8, Math.sqrt(n.degree || 1) * (n.__valBoost || 1)));
    // Larger / more opaque spheres so type hue reads through density
    Graph.nodeRelSize(state.layoutMode === "embedding" ? 4.8 : 3.6);
    Graph.nodeOpacity(state.layoutMode === "embedding" ? 0.98 : 0.95);

    // Floating cluster labels (hubs / search / path) — hover tooltip stays on nodeLabel
    Graph.nodeThreeObject((node) => {
      if (typeof THREE === "undefined") return undefined;
      if (!node.__label) return undefined;
      return makeClusterLabelSprite(formatClusterLabel(node.label));
    });
    Graph.nodeThreeObjectExtend(true);
    Graph.nodeColor((n) => n.__color || colorForNode(n));
    Graph.linkColor((l) => l.__color || LINK_BASE);
    Graph.graphData({ nodes, links });
    if (isPublicEmbed && elStats) {
      elStats.textContent = `${nodes.length} memor${nodes.length === 1 ? "y" : "ies"} · ${links.length} links`;
    }

    if (state.layoutMode === "embedding" && state.embedDims === 2 && nodes.length) {
      window.setTimeout(() => aimCamera(nodes, { margin: 1.15, ms: 700 }), 60);
    }

    setEmpty(
      nodes.length === 0,
      state.raw?.nodes?.length ? "Nothing matches filters" : "No memory graph yet",
      state.raw?.nodes?.length
        ? "Try enabling more types or clearing From/To/Date/Added search."
        : undefined,
    );

    const cameraKey = [
      state.layoutMode,
      state.query.trim(),
      state.queryB.trim(),
      state.queryDate.trim(),
      state.queryAddedFrom.trim(),
      state.queryAddedTo.trim(),
      state.addedMode,
      state.egoId || "",
      pathMode ? "path" : "full",
      [...(state.pathCore || [])].slice(0, 8).join(","),
    ].join("|");

    const shouldFly =
      forceCamera ||
      (cameraKey !== state.cameraKey &&
        nodes.length &&
        (state.matchA.size ||
          state.matchB.size ||
          state.matchDate.size ||
          state.egoId ||
          (pathMode && state.pathCore?.size)));
    state.cameraKey = cameraKey;

    if (shouldFly && !state.activityFocus) {
      const focusId =
        (state.focusId && state.pathCore?.has(state.focusId) ? state.focusId : null) ||
        [...state.matchA][0] ||
        [...state.matchB][0] ||
        [...state.matchDate][0] ||
        state.egoId ||
        [...(state.pathCore || [])][0];
      // Prefer live coords after graphData merge
      requestAnimationFrame(() => flyToNode(focusId, { dist: 260, ms: 900 }));
    } else if (!state.cameraPrimed && nodes.length && !state.activityFocus) {
      state.cameraPrimed = true;
      const delay = state.layoutMode === "embedding" || sphereLayout ? 80 : 1400;
      window.setTimeout(() => {
        if (
          !state.graph ||
          state.query ||
          state.queryB ||
          state.queryDate ||
          state.queryAddedFrom ||
          state.queryAddedTo ||
          state.egoId
        )
          return;
        try {
          fitGraphToBox();
        } catch {
          state.graph.cameraPosition({ x: 140, y: 980, z: 720 }, { x: 0, y: 0, z: 0 }, 1400);
        }
      }, delay);
    }
  }

  function render(opts) {
    paintGraph(opts);
  }

  function syncLayoutModeUi() {
    document.querySelectorAll("#layout-mode button").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-layout") === state.layoutMode);
    });
    const rebuildBtn = document.getElementById("btn-rebuild-embeddings");
    if (rebuildBtn) rebuildBtn.hidden = state.layoutMode !== "embedding";
    const embedControls = document.getElementById("embed-controls");
    if (embedControls) embedControls.classList.toggle("on", state.layoutMode === "embedding");
    document.querySelectorAll("#embed-proj-seg button").forEach((btn) => {
      btn.classList.toggle("on", btn.getAttribute("data-proj") === state.embedMethod);
    });
    document.querySelectorAll("#embed-dim-seg button").forEach((btn) => {
      btn.classList.toggle("on", Number(btn.getAttribute("data-dims")) === state.embedDims);
    });
  }

  function nodesForSemanticMap() {
    // Type-filtered nodes (ignore search path focus for the map corpus)
    const typed = (state.raw?.nodes || []).filter((n) => nodePassesTypeFilter(n, state.types));
    const sorted = typed
      .slice()
      .sort((a, b) => (b.degree || 0) - (a.degree || 0) || String(a.label).localeCompare(String(b.label)));
    const MAX = 2500;
    return sorted.slice(0, MAX);
  }

  async function fetchEmbeddingSnapshot() {
    const res = await fetch(apiUrl("/memory/graph/embeddings"));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || "Failed to load embeddings");
    state.embeddingMeta = data.manifest || null;
    state.embeddingMissing = !!data.missing;
    state.embeddingStale = !!data.stale;
    return data;
  }

  async function loadSemanticMap() {
    const nodes = nodesForSemanticMap();
    if (nodes.length < 2) {
      throw new Error("Need at least 2 visible nodes for Semantic Map (check type filters).");
    }
    elStats.textContent = `Building Semantic Map for ${nodes.length} nodes…`;
    const res = await fetch(apiUrl("/memory/graph/embeddings/semantic-map"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nodeIds: nodes.map((n) => n.id),
        categories: nodes.map((n) => displayType(n)),
        method: state.embedMethod,
        dims: state.embedDims,
        knnK: state.embedKnnK,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || "Semantic map failed");
    if (data.missing) {
      state.embeddingMissing = true;
      state.semanticMap = null;
      state.embeddingPositions = null;
      return data;
    }
    state.embeddingMissing = false;
    state.embeddingStale = !!data.stale;
    state.embeddingMeta = data.manifest || state.embeddingMeta;
    state.semanticMap = data.map;
    const positions = {};
    for (const p of data.map?.points || []) {
      positions[p.id] = { x: p.x, y: p.y, z: p.z };
    }
    state.embeddingPositions = positions;
    const disc = document.getElementById("embed-disclaimer");
    if (disc) {
      disc.hidden = !data.map?.disclaimer;
      disc.textContent = data.map?.disclaimer || "";
    }
    return data;
  }

  async function rebuildEmbeddingsJob() {
    showJobProgress("Embedding space");
    const res = await fetch(apiUrl("/memory/graph/embeddings/rebuild"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: "{}",
    });
    const data = await readCleanIndexResponse(res, setJobProgress);
    await fetchEmbeddingSnapshot();
    setJobProgress({ label: "Projecting Semantic Map…", percent: 92, current: 1, total: 1 });
    await loadSemanticMap();
    setJobProgress({ label: "Done", percent: 100, current: 1, total: 1 });
    hideJobProgress();
    const model = data?.manifest?.model || state.embeddingMeta?.model || "embeddings";
    const n = data?.embedded ?? state.semanticMap?.points?.length ?? 0;
    elStats.textContent = `Embedded ${n} nodes · ${model} · ${state.semanticMap?.method || "map"}`;
    return data;
  }

  async function switchLayoutMode(mode) {
    if (mode !== "graph" && mode !== "embedding") return;
    if (mode === state.layoutMode) return;
    state.layoutMode = mode;
    syncLayoutModeUi();
    state.cameraPrimed = false;
    state.cameraKey = "";

    if (mode === "embedding") {
      elStats.textContent = "Loading embedding space…";
      try {
        const snap = await fetchEmbeddingSnapshot();
        if (snap.missing || snap.stale) {
          const reason = snap.missing
            ? "No embedding index yet. Build OpenAI embeddings for the current graph?"
            : "Embedding index looks stale vs the graph. Rebuild now?";
          const ok = window.confirm(
            `${reason}\n\nUses OPENAI_API_KEY · text-embedding-3-small (~$0.02 for ~5K records).`,
          );
          if (!ok) {
            state.layoutMode = "graph";
            syncLayoutModeUi();
            render({ forceCamera: true });
            return;
          }
          await rebuildEmbeddingsJob();
        } else {
          await loadSemanticMap();
        }
        render({ forceCamera: true });
        if (state.semanticMap) {
          elStats.textContent =
            `Semantic Map · ${state.semanticMap.points.length} nodes · ` +
            `${state.semanticMap.method} → ${state.semanticMap.dims}D` +
            (state.embeddingStale ? " · stale" : "");
        }
      } catch (err) {
        const message = err.message || String(err);
        elStats.textContent = message;
        failJobProgress(message);
        state.layoutMode = "graph";
        syncLayoutModeUi();
        render({ forceCamera: true });
      }
      return;
    }

    render({ forceCamera: true });
  }

  function toggleEgo(id) {
    if (state.egoId === id) state.egoId = null;
    else state.egoId = id;
    render({ forceCamera: true });
    selectNode(id);
  }

  function publicEgoButton(id) {
    return `<div class="detail-actions">
      <button type="button" id="btn-ego">${
        state.egoId === id ? "Show full graph" : "Show connections"
      }</button>
    </div>`;
  }

  function selectPublicNode(id) {
    state.focusId = id;
    paintGraph({ forceCamera: false });
    if (typeof window.AlfredPublicCollection?.onGraphNodeClick === "function") {
      if (window.AlfredPublicCollection.onGraphNodeClick(id)) return;
    }
    const node = (state.raw?.nodes || []).find((n) => n.id === id);
    if (!node || !elDetail || !elDetailBody) return;
    elDetail.classList.add("open");
    const neighbors = [];
    for (const l of state.raw?.links || []) {
      const s = linkEndId(l.source);
      const t = linkEndId(l.target);
      if (s === id) {
        const n = state.raw.nodes.find((x) => x.id === t);
        if (n) neighbors.push({ predicate: l.predicate, direction: "out", node: n });
      } else if (t === id) {
        const n = state.raw.nodes.find((x) => x.id === s);
        if (n) neighbors.push({ predicate: l.predicate, direction: "in", node: n });
      }
    }
    elDetailBody.innerHTML = [
      `<div class="meta">${escapeHtml(displayType(node))}</div>`,
      `<h2>${escapeHtml(node.label)}</h2>`,
      publicEgoButton(id),
      node.text ? `<p class="body">${escapeHtml(node.text)}</p>` : "",
      neighbors.length ? `<h3 class="meta" style="margin:1rem 0 0">Connections (${neighbors.length})</h3>` : "",
      neighbors.length
        ? `<ul class="neighbors">${neighbors
            .slice(0, 40)
            .map(
              (n) =>
                `<li data-id="${escapeHtml(n.node.id)}"><span class="pred">${
                  n.direction === "out" ? "→" : "←"
                } ${escapeHtml(n.predicate)}</span><span>${escapeHtml(n.node.label)}</span></li>`,
            )
            .join("")}</ul>`
        : "",
    ].join("");
    elDetailBody.querySelectorAll(".neighbors li").forEach((li) => {
      li.addEventListener("click", () => selectNode(li.getAttribute("data-id")));
    });
    document.getElementById("btn-ego")?.addEventListener("click", () => toggleEgo(id));
  }

  async function selectNode(id) {
    if (isPublicEmbed) {
      selectPublicNode(id);
      return;
    }
    state.focusId = id;
    // Update highlights/labels only — do not fly the camera on click
    paintGraph({ forceCamera: false });
    elDetail.classList.add("open");
    elDetailBody.innerHTML = "<p class='meta'>Loading…</p>";
    try {
      const res = await fetch(apiUrl(`/memory/graph/node/${encodeURIComponent(id)}`));
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Not found");
      const rev = data.revision || {};
      const schema = rev.schema || {};
      const text =
        rev.text ||
        schema.description ||
        schema.text ||
        (rev.predicate ? `${rev.predicate} → ${rev.object ?? ""}` : "") ||
        data.index?.search_text ||
        "";
      const name = data.index?.name || rev.name || data.index?.record_type || "";
      const email = typeof schema.email === "string" ? schema.email : "";
      const telephone = typeof schema.telephone === "string" ? schema.telephone : "";
      const birthDate = typeof schema.birthDate === "string" ? schema.birthDate : "";
      const typeLabel = isOrganizationNode({
        type: data.index.record_type,
        schemaType: data.index.schema_type,
      })
        ? "Organization"
        : data.index.record_type;
      const color = typeColor(typeLabel === "Organization" ? "Organization" : data.index.record_type);
      const neighbors = Array.isArray(data.neighbors) ? data.neighbors : [];
      const isPerson =
        String(schema["@type"] || "").toLowerCase() === "person" ||
        String(data.index.schema_type || "").includes("Person");
      const isSelf = !!(data.revision?.alfred && data.revision.alfred.isSelf);

      const file = data.file || data.image;
      const audioNote = parseAudioNote(data);
      const noteMedia = audioNote ? renderNoteMedia(audioNote) : "";
      const filePreview = file?.url
        ? file.kind === "video" || String(file.mimeType || "").startsWith("video/")
          ? `<figure class="detail-file"><video controls src="${escapeHtml(apiUrl(file.url))}"></video></figure>
             <a class="detail-file-open" href="${escapeHtml(apiUrl(file.url))}" target="_blank" rel="noreferrer">Open original · ${escapeHtml(file.filename || name)}</a>`
          : file.kind === "audio" || String(file.mimeType || "").startsWith("audio/")
          ? `<figure class="detail-file"><audio controls src="${escapeHtml(apiUrl(file.url))}"></audio></figure>
             <a class="detail-file-open" href="${escapeHtml(apiUrl(file.url))}" target="_blank" rel="noreferrer">Open original · ${escapeHtml(file.filename || name)}</a>`
          : file.kind === "image" || String(file.mimeType || "").startsWith("image/")
            ? `<figure class="detail-photo"><img src="${escapeHtml(apiUrl(file.url))}" alt="${escapeHtml(file.filename || name)}" /></figure>`
            : `<a class="detail-file-open" href="${escapeHtml(apiUrl(file.url))}" target="_blank" rel="noreferrer">Open original · ${escapeHtml(file.filename || name)}</a>`
        : "";

      elDetailBody.innerHTML = [
        `<div class="type-pill" style="color:${color}">${escapeHtml(typeLabel)}${
          isSelf ? " · you" : ""
        }</div>`,
        `<h2 id="detail-title">${escapeHtml(name)}</h2>`,
        filePreview,
        noteMedia,
        `<div class="meta">${escapeHtml(data.index.id)}${
          data.index.schema_type ? `<br>${escapeHtml(data.index.schema_type)}` : ""
        }</div>`,
        email || telephone || birthDate
          ? `<div class="contact-chip">${
              email ? `<div>✉ ${escapeHtml(email)}</div>` : ""
            }${telephone ? `<div>☎ ${escapeHtml(telephone)}</div>` : ""}${
              birthDate ? `<div>Birthday ${escapeHtml(birthDate)}</div>` : ""
            }</div>`
          : "",
        isSelf
          ? `<div class="contact-chip"><div>This is you — conversational facts attach here.</div></div>`
          : "",
        `<div class="edit-form" id="edit-form">
          <div>
            <label for="edit-name">Name</label>
            <input id="edit-name" name="name" type="text" value="${escapeHtml(name)}" autocomplete="off" />
          </div>
          <div>
            <div class="detail-label-row">
              <label for="edit-text">Details</label>
              <span>
                <button type="button" class="detail-expand" id="btn-copy-details">Copy</button>
                <button type="button" class="detail-expand" id="btn-download-details">Download</button>
                <button type="button" class="detail-expand" id="btn-expand-details">Expand</button>
              </span>
            </div>
            <textarea id="edit-text" name="text">${escapeHtml(String(text))}</textarea>
          </div>
          ${
            isPerson
              ? `<div>
            <label for="edit-email">Email</label>
            <input id="edit-email" name="email" type="text" value="${escapeHtml(email)}" autocomplete="off" />
          </div>
          <div>
            <label for="edit-telephone">Phone</label>
            <input id="edit-telephone" name="telephone" type="text" value="${escapeHtml(telephone)}" autocomplete="off" />
          </div>
          <div>
            <label for="edit-birthDate">Birthday</label>
            <input id="edit-birthDate" name="birthDate" type="text" value="${escapeHtml(birthDate)}" placeholder="YYYY-MM-DD or --MM-DD" autocomplete="off" />
          </div>`
              : ""
          }
          <div class="detail-actions">
            <button type="button" id="btn-ego">${
              state.egoId === id ? "Show full graph" : "Show connections"
            }</button>
            ${
              isPerson && !isSelf
                ? `<button type="button" id="btn-set-self">This is Me</button>`
                : ""
            }
            <button type="button" id="btn-save">Save changes</button>
            <button type="button" id="btn-center" class="ghost">Center</button>
            <button type="button" id="btn-delete" class="danger">Delete</button>
          </div>
          <div class="edit-status" id="edit-status"></div>
        </div>`,
        neighbors.length
          ? `<h3>Neighbors</h3>${neighbors
              .slice(0, 24)
              .map(
                (n) =>
                  `<button type="button" class="neighbor" data-id="${escapeHtml(n.id)}">${escapeHtml(
                    n.label || n.id,
                  )} <span class="meta">· ${escapeHtml(n.type || "")}</span></button>`,
              )
              .join("")}`
          : "",
      ].join("");

      elDetailBody.querySelectorAll(".neighbor").forEach((btn) => {
        btn.addEventListener("click", () => selectNode(btn.getAttribute("data-id")));
      });
      document.getElementById("btn-ego")?.addEventListener("click", () => {
        if (state.egoId === id) {
          state.egoId = null;
        } else {
          state.egoId = id;
          state.query = "";
          state.queryB = "";
          state.queryDate = "";
          elQ.value = "";
          elQ2.value = "";
          if (elQDate) elQDate.value = "";
        }
        render({ forceCamera: true });
        selectNode(id);
      });
      document.getElementById("btn-center")?.addEventListener("click", () => {
        flyToNode(id, { dist: 220, ms: 700 });
      });
      document.getElementById("btn-copy-details")?.addEventListener("click", () => {
        copyFieldText(document.getElementById("edit-text"), document.getElementById("btn-copy-details"));
      });
      document.getElementById("btn-download-details")?.addEventListener("click", () => {
        downloadFieldText(document.getElementById("edit-text"));
      });
      document.getElementById("btn-expand-details")?.addEventListener("click", () => {
        openDetailOverlay(name);
      });
      const editText = document.getElementById("edit-text");
      editText?.addEventListener("input", () => {
        if (elOverlay?.classList.contains("open") && elOverlayText && editText) {
          elOverlayText.value = editText.value;
        }
      });
      if (elOverlay?.classList.contains("open")) {
        syncDetailOverlay(name);
      }
      document.getElementById("btn-set-self")?.addEventListener("click", async () => {
        const label = name || id;
        const ok = window.confirm(
          `Mark “${label}” as you?\n\nFuture facts (birthday, worksAt, spouse, …) will attach here. The placeholder “User” node will be merged into this person.`,
        );
        if (!ok) return;
        const status = document.getElementById("edit-status");
        const btn = document.getElementById("btn-set-self");
        if (btn) btn.disabled = true;
        if (status) {
          status.className = "edit-status";
          status.textContent = "Linking self…";
        }
        try {
          const setRes = await fetch(apiUrl("/memory/graph/node/set-self"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
          });
          const setData = await setRes.json().catch(() => ({}));
          if (!setRes.ok) {
            throw new Error(setData.message || setData.error || `Failed (${setRes.status})`);
          }
          await load(state.types.has("Artifact"), true);
          await selectNode(setData.selfId || id);
          const st = document.getElementById("edit-status");
          if (st) {
            st.className = "edit-status ok";
            st.textContent = `You’re ${setData.selfName || label}. Migrated ${setData.migratedAssertions ?? 0} link(s).`;
          }
        } catch (err) {
          if (status) {
            status.className = "edit-status err";
            status.textContent = err.message || String(err);
          }
          if (btn) btn.disabled = false;
        }
      });
      document.getElementById("btn-delete")?.addEventListener("click", async () => {
        const label = name || id;
        const ok = window.confirm(`Delete “${label}” permanently from memory?\n\nThis cannot be undone.`);
        if (!ok) return;
        const status = document.getElementById("edit-status");
        const deleteBtn = document.getElementById("btn-delete");
        const saveBtn = document.getElementById("btn-save");
        if (deleteBtn) deleteBtn.disabled = true;
        if (saveBtn) saveBtn.disabled = true;
        if (status) {
          status.className = "edit-status";
          status.textContent = "Deleting…";
        }
        try {
          const delRes = await fetch(apiUrl("/memory/graph/node/delete"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
          });
          const delData = await delRes.json().catch(() => ({}));
          if (!delRes.ok) {
            throw new Error(delData.message || delData.error || `Delete failed (${delRes.status})`);
          }
          state.focusId = null;
          state.egoId = null;
          closeDetail();
          await load(state.types.has("Artifact"), true);
        } catch (err) {
          if (status) {
            status.className = "edit-status err";
            status.textContent = err.message || String(err);
          }
          if (deleteBtn) deleteBtn.disabled = false;
          if (saveBtn) saveBtn.disabled = false;
        }
      });
      document.getElementById("btn-save")?.addEventListener("click", async () => {
        const status = document.getElementById("edit-status");
        const nameInput = document.getElementById("edit-name");
        const textInput = document.getElementById("edit-text");
        const emailInput = document.getElementById("edit-email");
        const telInput = document.getElementById("edit-telephone");
        const birthInput = document.getElementById("edit-birthDate");
        const saveBtn = document.getElementById("btn-save");
        if (!nameInput || !textInput) return;
        const nextName = nameInput.value.trim();
        const nextText = textInput.value.trim();
        const nextEmail = emailInput ? emailInput.value.trim() : undefined;
        const nextTel = telInput ? telInput.value.trim() : undefined;
        const nextBirth = birthInput ? birthInput.value.trim() : undefined;
        if (!nextName) {
          if (status) {
            status.className = "edit-status err";
            status.textContent = "Name can’t be empty.";
          }
          return;
        }
        if (saveBtn) saveBtn.disabled = true;
        if (status) {
          status.className = "edit-status";
          status.textContent = "Saving…";
        }
        try {
          const body = { id, name: nextName, text: nextText };
          if (emailInput) body.email = nextEmail;
          if (telInput) body.telephone = nextTel;
          if (birthInput) body.birthDate = nextBirth;
          const patchRes = await fetch(apiUrl("/memory/graph/node/update"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          const patchData = await patchRes.json().catch(() => ({}));
          if (!patchRes.ok) {
            throw new Error(patchData.message || patchData.error || `Save failed (${patchRes.status})`);
          }
          if (state.raw?.nodes) {
            const n = state.raw.nodes.find((x) => x.id === id);
            if (n) {
              n.label = nextName;
              n.searchText = `${nextName} ${nextText} ${nextEmail || ""} ${nextTel || ""}`.trim();
            }
          }
          const simNode = state.nodes.find((x) => x.id === id);
          if (simNode) simNode.label = nextName;
          paintGraph();
          if (status) {
            status.className = "edit-status ok";
            status.textContent = "Saved.";
          }
          const title = document.getElementById("detail-title");
          if (title) title.textContent = nextName;
        } catch (err) {
          if (status) {
            status.className = "edit-status err";
            status.textContent = err.message || String(err);
          }
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
      });
    } catch (err) {
      elDetailBody.innerHTML = `<p class="meta">${escapeHtml(err.message || String(err))}</p>`;
    }
  }

  async function copyFieldText(field, btn) {
    const text = field?.value || "";
    if (!text || !btn) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      const start = field.selectionStart;
      const end = field.selectionEnd;
      field.focus();
      field.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      if (typeof start === "number" && typeof end === "number") field.setSelectionRange(start, end);
    }
    const previous = btn.textContent;
    btn.textContent = copied ? "Copied" : "Copy failed";
    window.setTimeout(() => {
      if (btn.isConnected) btn.textContent = previous;
    }, 1400);
  }

  function txtFilename(name) {
    const base = String(name || "memory")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const stem = base || "memory";
    return stem.toLowerCase().endsWith(".txt") ? stem : `${stem}.txt`;
  }

  async function downloadFieldText(field) {
    const text = field?.value || "";
    if (!text) return;
    const suggestedName = txtFilename(document.getElementById("detail-title")?.textContent);
    if (typeof window.showSaveFilePicker === "function") {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName,
          types: [{ description: "Text file", accept: { "text/plain": [".txt"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = suggestedName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function syncDetailOverlay(title) {
    const editText = document.getElementById("edit-text");
    if (elOverlayName) {
      elOverlayName.textContent =
        title || document.getElementById("detail-title")?.textContent || "";
    }
    if (elOverlayText && editText) elOverlayText.value = editText.value;
  }

  function openDetailOverlay(title) {
    if (!elOverlay) return;
    syncDetailOverlay(title);
    elOverlay.hidden = false;
    requestAnimationFrame(() => {
      elOverlay.classList.add("open");
      elOverlayText?.focus();
    });
  }

  function closeDetailOverlay() {
    if (!elOverlay) return;
    const editText = document.getElementById("edit-text");
    if (elOverlayText && editText) editText.value = elOverlayText.value;
    elOverlay.classList.remove("open");
    elOverlay.hidden = true;
  }

  function closeDetail() {
    closeDetailOverlay();
    elDetail?.classList.remove("open");
  }

  function showJobProgress(title) {
    if (!elJob) return;
    elJob.hidden = false;
    elJob.classList.remove("err");
    requestAnimationFrame(() => elJob.classList.add("on"));
    if (elJobTitle) elJobTitle.textContent = title;
    setJobProgress({ label: "Starting…", percent: 0, current: 0, total: 0 });
  }

  function setJobProgress(progress) {
    if (!elJob) return;
    const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));
    if (elJobLabel) elJobLabel.textContent = progress.label || "";
    if (elJobFill) elJobFill.style.width = `${percent}%`;
    if (elJobPct) elJobPct.textContent = `${percent}%`;
    const current = Number(progress.current) || 0;
    const total = Number(progress.total) || 0;
    if (elJobCount) elJobCount.textContent = total > 0 ? `${current} / ${total}` : "";
    if (elJobBar) {
      elJobBar.setAttribute("aria-valuenow", String(percent));
      elJobBar.setAttribute("aria-valuetext", progress.label || `${percent}%`);
    }
  }

  function hideJobProgress(delayMs) {
    if (!elJob) return;
    window.setTimeout(() => {
      elJob.classList.remove("on");
      window.setTimeout(() => {
        elJob.hidden = true;
      }, 200);
    }, delayMs ?? 900);
  }

  function failJobProgress(message) {
    if (!elJob) return;
    elJob.classList.add("err");
    setJobProgress({ label: message || "Clean failed", percent: 100, current: 0, total: 0 });
    hideJobProgress(3200);
  }

  async function readCleanIndexResponse(res, onProgress) {
    const ctype = res.headers.get("content-type") || "";
    if (ctype.includes("application/json")) {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || data.error || `Clean failed (${res.status})`);
      }
      return data;
    }
    if (!res.body) {
      throw new Error(`Clean failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let result = null;
    let streamError = null;
    const consumeBlock = (block) => {
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) return;
      const data = JSON.parse(dataLines.join("\n"));
      if (event === "progress") onProgress(data);
      else if (event === "done") result = data;
      else if (event === "error") streamError = data;
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split("\n\n");
      buf = blocks.pop() ?? "";
      for (const block of blocks) consumeBlock(block);
    }
    if (buf.trim()) consumeBlock(buf);
    if (streamError) {
      throw new Error(streamError.message || streamError.error || "Clean failed");
    }
    if (!res.ok && !result) {
      throw new Error(`Clean failed (${res.status})`);
    }
    return result || {};
  }

  async function pollAnalyzeEdges(jobId, onProgress) {
    const deadline = Date.now() + 20 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const res = await fetch(apiUrl(`/memory/graph/analyze-edges/${jobId}`));
      const job = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(job.message || job.error || "Analyze failed");
      if (job.progress) onProgress(job.progress);
      if (job.status === "done") return job.result || {};
      if (job.status === "error") throw new Error(job.error || "Analyze failed");
    }
    throw new Error("Analyze is still running after 20 minutes. Check the desktop log.");
  }

  async function load(includeArtifacts, forceRebuild) {
    elStats.textContent = forceRebuild ? "Rebuilding index…" : "Loading…";
    const params = new URLSearchParams();
    if (includeArtifacts) params.set("artifacts", "1");
    if (forceRebuild) params.set("rebuild", "1");
    const res = await fetch(apiUrl(`/memory/graph/data?${params}`));
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || "Failed to load graph");
    state.raw = {
      ...data,
      nodes: (data.nodes || []).map((n) => ({ ...n })),
      links: (data.links || []).map((l) => ({ ...l })),
    };
    const s = data.stats;
    elStats.textContent =
      `${s.nodes} nodes · ${s.links} links\n` +
      `${s.packagesOnDisk} packages on disk · ${s.recordsIndexed} indexed` +
      (s.rebuilt ? " · rebuilt" : "") +
      `\n${data.root}`;
    if (elEmptyDiag) {
      const sampleTypes = [...new Set((data.nodes || []).slice(0, 40).map((n) => n.type))].join(
        ", ",
      );
      elEmptyDiag.textContent = `root: ${data.root}\npackagesOnDisk: ${s.packagesOnDisk}\nrecordsIndexed: ${s.recordsIndexed}\nnodes: ${s.nodes}\nsampleTypes: ${sampleTypes || "(none)"}`;
    }
    state.cameraKey = "";
    state.cameraPrimed = false;
    render({ forceCamera: false });
    if (pendingFocusLabel) {
      const queued = pendingFocusLabel;
      pendingFocusLabel = "";
      focusMemoryLabel(queued);
    }
  }

  // Filters
  document.getElementById("filters")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-type]");
    if (!btn) return;
    const t = btn.getAttribute("data-type");
    if (state.types.has(t)) {
      state.types.delete(t);
      btn.classList.remove("on");
    } else {
      state.types.add(t);
      btn.classList.add("on");
    }
    refreshAfterTypeFilter();
  });

  function refreshAfterTypeFilter() {
    if (isPublicEmbed && !publicGraphVisible()) return;
    if (state.layoutMode === "embedding") {
      loadSemanticMap()
        .then(() => render({ forceCamera: true }))
        .catch((err) => {
          elStats.textContent = err.message || String(err);
        });
    } else {
      render();
    }
  }

  document.getElementById("obs-filters")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-obs]");
    if (!btn) return;
    const kind = btn.getAttribute("data-obs");
    if (!kind) return;
    if (!state.types.has("Observation")) {
      state.types.add("Observation");
      document.querySelector('#filters button[data-type="Observation"]')?.classList.add("on");
      state.observationKinds.add(kind);
      btn.classList.add("on");
    } else if (state.observationKinds.has(kind)) {
      state.observationKinds.delete(kind);
      btn.classList.remove("on");
    } else {
      state.observationKinds.add(kind);
      btn.classList.add("on");
    }
    refreshAfterTypeFilter();
  });

  document.getElementById("layout-mode")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-layout]");
    if (!btn) return;
    switchLayoutMode(btn.getAttribute("data-layout")).catch((err) => {
      elStats.textContent = err.message || String(err);
    });
  });
  syncLayoutModeUi();
  document.querySelectorAll("#obs-filters button").forEach((btn) => {
    btn.classList.toggle("on", state.observationKinds.has(btn.getAttribute("data-obs")));
  });

  async function reloadSemanticMapAndPaint() {
    if (state.layoutMode !== "embedding") return;
    try {
      await loadSemanticMap();
      state.cameraPrimed = false;
      render({ forceCamera: true });
      if (state.semanticMap) {
        elStats.textContent =
          `Semantic Map · ${state.semanticMap.points.length} nodes · ` +
          `${state.semanticMap.method} → ${state.semanticMap.dims}D`;
      }
    } catch (err) {
      elStats.textContent = err.message || String(err);
    }
  }

  document.getElementById("embed-proj-seg")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-proj]");
    if (!btn) return;
    state.embedMethod = btn.getAttribute("data-proj");
    syncLayoutModeUi();
    reloadSemanticMapAndPaint();
  });
  document.getElementById("embed-dim-seg")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-dims]");
    if (!btn) return;
    state.embedDims = Number(btn.getAttribute("data-dims"));
    syncLayoutModeUi();
    reloadSemanticMapAndPaint();
  });
  const knnEl = document.getElementById("embed-knn-k");
  knnEl?.addEventListener("input", () => {
    state.embedKnnK = Number(knnEl.value);
    document.getElementById("embed-knn-k-val").textContent = String(state.embedKnnK);
  });
  knnEl?.addEventListener("change", () => reloadSemanticMapAndPaint());
  const thrEl = document.getElementById("embed-sim-threshold");
  thrEl?.addEventListener("input", () => {
    state.embedSimThreshold = Number(thrEl.value);
    document.getElementById("embed-sim-threshold-val").textContent =
      state.embedSimThreshold.toFixed(2);
    if (state.layoutMode === "embedding") render();
  });
  document.getElementById("embed-show-edges")?.addEventListener("change", (e) => {
    state.embedShowEdges = !!e.target.checked;
    if (state.layoutMode === "embedding") render();
  });
  document.getElementById("embed-reveal-groups")?.addEventListener("change", (e) => {
    state.embedRevealGroups = !!e.target.checked;
    if (state.layoutMode === "embedding") render();
  });
  document.getElementById("embed-show-outliers")?.addEventListener("change", (e) => {
    state.embedShowOutliers = !!e.target.checked;
    if (state.layoutMode === "embedding") render();
  });

  let searchTimer = 0;
  function onSearchInput() {
    state.query = elQ.value || "";
    state.queryB = elQ2.value || "";
    state.queryDate = elQDate?.value || "";
    state.queryAddedFrom = elQAddedFrom?.value || "";
    state.queryAddedTo = elQAddedTo?.value || "";
    state.egoId = null;
    syncAddedModes();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => render({ forceCamera: true }), 180);
  }
  elQ?.addEventListener("input", onSearchInput);
  elQ2?.addEventListener("input", onSearchInput);
  elQDate?.addEventListener("input", onSearchInput);
  elQAddedFrom?.addEventListener("input", onSearchInput);
  elQAddedFrom?.addEventListener("change", onSearchInput);
  elQAddedTo?.addEventListener("input", onSearchInput);
  elQAddedTo?.addEventListener("change", onSearchInput);
  elAddedModes?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-added-mode]");
    if (!btn) return;
    state.addedMode = btn.getAttribute("data-added-mode") || "day";
    syncAddedModes();
    render({ forceCamera: true });
  });

  document.getElementById("btn-reload")?.addEventListener("click", () => {
    load(state.types.has("Artifact"), false).catch((err) => {
      elStats.textContent = err.message || String(err);
    });
  });
  document.getElementById("btn-rebuild")?.addEventListener("click", () => {
    load(state.types.has("Artifact"), true).catch((err) => {
      elStats.textContent = err.message || String(err);
    });
  });
  document.getElementById("btn-clean")?.addEventListener("click", async () => {
    const ok = window.confirm(
      "Clean Index merges duplicate entities with the same name and type.\n\n" +
        "Connections are unioned onto the kept node (if one copy linked X and Y and another only X, the survivor keeps X and Y).\n\n" +
        "It also strips legacy “[superseded] …” prefixes from names. Duplicates stay hidden via metadata, not renamed. Continue?",
    );
    if (!ok) return;
    const btn = document.getElementById("btn-clean");
    if (btn) btn.disabled = true;
    elStats.textContent = "Cleaning duplicates…";
    showJobProgress("Clean Index");
    try {
      const res = await fetch(apiUrl("/memory/graph/clean-index"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: "{}",
      });
      const data = await readCleanIndexResponse(res, setJobProgress);
      setJobProgress({ label: "Reloading graph…", percent: 96, current: 1, total: 1 });
      await load(state.types.has("Artifact"), true);
      setJobProgress({ label: "Done", percent: 100, current: 1, total: 1 });
      const summary =
        `Cleaned ${data.groupsMerged ?? 0} group(s) · ` +
        `scrubbed ${data.namesScrubbed ?? 0} names · ` +
        `superseded ${data.entitiesSuperseded ?? 0} entities · ` +
        `retargeted ${data.assertionsRetargeted ?? 0} links · ` +
        `collapsed ${data.assertionsSuperseded ?? 0} duplicate assertions. `;
      elStats.textContent = summary + (elStats.textContent || "");
      hideJobProgress();
    } catch (err) {
      const message = err.message || String(err);
      elStats.textContent = message;
      failJobProgress(message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  document.getElementById("btn-rebuild-embeddings")?.addEventListener("click", async () => {
    const ok = window.confirm(
      "Rebuild embedding index with OpenAI?\n\nUses OPENAI_API_KEY · re-embeds graph-visible nodes, then rebuilds the Semantic Map.",
    );
    if (!ok) return;
    const btn = document.getElementById("btn-rebuild-embeddings");
    if (btn) btn.disabled = true;
    try {
      await rebuildEmbeddingsJob();
      state.cameraPrimed = false;
      render({ forceCamera: true });
    } catch (err) {
      const message = err.message || String(err);
      elStats.textContent = message;
      failJobProgress(message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  document.getElementById("btn-analyze-edges")?.addEventListener("click", async () => {
    const nodeIds = (state.nodes || []).map((n) => n.id).filter(Boolean);
    if (nodeIds.length < 2) {
      elStats.textContent = "Search or filter until at least two memories are visible.";
      return;
    }
    if (nodeIds.length > 80) {
      elStats.textContent = `This view has ${nodeIds.length} nodes. Narrow the search to 80 or fewer, then analyze.`;
      return;
    }
    const ok = window.confirm(
      `Analyze the ${nodeIds.length} memories currently on screen?\n\n` +
        "Alfred will add missing edges and the records those memories imply: the event itself, its location, organizations, people, observations, and artifacts.\n\n" +
        "Uses OPENAI_API_KEY. Only the visible nodes are considered.",
    );
    if (!ok) return;
    const btn = document.getElementById("btn-analyze-edges");
    if (btn) btn.disabled = true;
    elStats.textContent = "Analyzing visible memories…";
    showJobProgress("Analyze and Create Edges");
    try {
      const added = typeof resolveAddedRange === "function" ? resolveAddedRange() : null;
      const res = await fetch(apiUrl("/memory/graph/analyze-edges"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeIds,
          view: {
            from: (state.query || "").trim(),
            to: (state.queryB || "").trim(),
            date: (state.queryDate || "").trim(),
            added: addedRangeLabel(added),
          },
        }),
      });
      const started = await res.json().catch(() => ({}));
      if (!res.ok || !started.jobId) {
        throw new Error(started.message || started.error || "Analyze failed");
      }
      const data = await pollAnalyzeEdges(started.jobId, setJobProgress);
      setJobProgress({ label: "Reloading graph…", percent: 96, current: 1, total: 1 });
      const created = data.created || [];
      const enableType = (type) => {
        state.types.add(type);
        document.querySelector(`#filters button[data-type="${type}"]`)?.classList.add("on");
      };
      if (
        (data.eventsCreated ?? 0) > 0 ||
        (data.eventsReused ?? 0) > 0 ||
        created.some((node) => node.kind === "event" || node.kind === "episode")
      ) {
        enableType("Episode");
      }
      if ((data.linksCreated ?? 0) > 0 || (data.membersLinked ?? 0) > 0) enableType("Assertion");
      if (created.some((node) => node.kind === "organization")) enableType("Organization");
      if (created.some((node) => node.kind === "person" || node.kind === "place")) enableType("Entity");
      if (created.some((node) => node.kind === "observation")) enableType("Observation");
      if (created.some((node) => node.kind === "artifact")) enableType("Artifact");
      await load(state.types.has("Artifact"), false);
      setJobProgress({ label: "Done", percent: 100, current: 1, total: 1 });
      const names = created
        .filter((node) => !node.reused)
        .map((node) => node.name)
        .filter(Boolean)
        .slice(0, 8)
        .join(", ");
      elStats.textContent =
        `Analyzed ${data.visible ?? nodeIds.length} · ` +
        `${data.eventsCreated ?? 0} events · ` +
        `${data.nodesCreated ?? 0} records · ` +
        `${data.linksCreated ?? 0} links` +
        (names ? ` (${names})` : "") +
        ".";
      hideJobProgress();
    } catch (err) {
      const message = err.message || String(err);
      elStats.textContent = message;
      failJobProgress(message);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  document.getElementById("btn-reset")?.addEventListener("click", () => {
    state.query = "";
    state.queryB = "";
    state.queryDate = "";
    state.queryAddedFrom = "";
    state.queryAddedTo = "";
    state.addedMode = "day";
    state.matchAdded = 0;
    state.egoId = null;
    state.focusId = null;
    state.pathCore = null;
    state.cameraKey = "";
    state.cameraPrimed = true;
    elQ.value = "";
    elQ2.value = "";
    if (elQDate) elQDate.value = "";
    if (elQAddedFrom) elQAddedFrom.value = "";
    if (elQAddedTo) elQAddedTo.value = "";
    syncAddedModes();
    closeDetail();
    render();
    window.setTimeout(() => {
      if (!state.graph) return;
      try {
        state.graph.zoomToFit(900, 110);
      } catch {
        state.graph.cameraPosition({ x: 140, y: 980, z: 720 }, { x: 0, y: 0, z: 0 }, 800);
      }
    }, 200);
  });
  document.getElementById("btn-ingest")?.addEventListener("click", () => {
    if (window.parent !== window && typeof window.alfredRequestShellNavigate === "function") {
      window.alfredRequestShellNavigate("ingest");
      return;
    }
    location.href = apiUrl("/memory/ingest");
  });
  document.getElementById("detail-close")?.addEventListener("click", () => {
    state.focusId = null;
    closeDetail();
    paintGraph();
  });
  document.getElementById("detail-overlay-close")?.addEventListener("click", closeDetailOverlay);
  document.getElementById("detail-overlay-done")?.addEventListener("click", closeDetailOverlay);
  document.getElementById("detail-overlay-copy")?.addEventListener("click", () => {
    copyFieldText(elOverlayText, document.getElementById("detail-overlay-copy"));
  });
  document.getElementById("detail-overlay-download")?.addEventListener("click", () => {
    downloadFieldText(elOverlayText);
  });
  document.getElementById("detail-overlay-save")?.addEventListener("click", () => {
    const editText = document.getElementById("edit-text");
    if (elOverlayText && editText) editText.value = elOverlayText.value;
    document.getElementById("btn-save")?.click();
  });
  elOverlayText?.addEventListener("input", () => {
    const editText = document.getElementById("edit-text");
    if (editText) editText.value = elOverlayText.value;
  });
  elOverlay?.addEventListener("click", (e) => {
    if (e.target === elOverlay) closeDetailOverlay();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && elOverlay?.classList.contains("open")) {
      e.preventDefault();
      closeDetailOverlay();
    }
  });

  let lastFitSize = "";
  function fitGraphToBox() {
    if (!state.graph || !elStage) return;
    const w = Math.max(1, elStage.clientWidth || window.innerWidth);
    const h = Math.max(1, elStage.clientHeight || window.innerHeight);
    const key = `${w}x${h}`;
    if (key === lastFitSize) return;
    lastFitSize = key;
    state.graph.width(w);
    state.graph.height(h);
    const nodes = graphNodes();
    if (state.activityFocus?.targetId) {
      aimCamera(highlightedNodes(nodes), {
        lookAt: liveNode(state.activityFocus.targetId),
        margin: 1.25,
        ms: 650,
      });
      return;
    }
    aimCamera(nodes, {
      margin: sidebarEmbed ? 1 / 1.3 : 1.12,
      ms: state.layoutMode === "embedding" ? 900 : 700,
      afterLayout: true,
    });
  }

  window.addEventListener("resize", () => fitGraphToBox());

  function ingestGraphData(data) {
    const nodes = (data.nodes || []).map((n) => ({ ...n }));
    const links = (data.links || []).map((l) => ({ ...l }));
    const deg = new Map();
    for (const l of links) {
      const s = linkEndId(l.source);
      const t = linkEndId(l.target);
      if (s) deg.set(s, (deg.get(s) || 0) + 1);
      if (t) deg.set(t, (deg.get(t) || 0) + 1);
    }
    for (const n of nodes) {
      if (!n.degree) n.degree = deg.get(n.id) || 0;
    }
    state.raw = { ...data, nodes, links };
    state.cameraKey = "";
    state.cameraPrimed = false;
  }

  function resizePublicGraph() {
    if (!state.graph || !elStage) return;
    const w = elStage.clientWidth || window.innerWidth;
    const h = elStage.clientHeight || window.innerHeight;
    state.graph.width(w);
    state.graph.height(h);
  }

  window.AlfredGraphBeta = {
    setData(data) {
      ingestGraphData(data);
    },
    show() {
      if (!state.raw) return;
      requestAnimationFrame(() => {
        render({ forceCamera: !state.cameraPrimed });
        resizePublicGraph();
      });
    },
    resize: resizePublicGraph,
    paint() {
      if (!state.raw) return;
      paintGraph({ forceCamera: false });
    },
    egoId() {
      return state.egoId;
    },
    focus(label) {
      focusMemoryLabel(label);
    },
    select(id) {
      if (id) selectNode(id);
    },
    toggleConnections(id) {
      if (!id) return state.egoId;
      toggleEgo(id);
      return state.egoId;
    },
  };

  if (new URLSearchParams(location.search).get("embed") === "1") {
    document.documentElement.classList.add("embed");
  }

  function selfNode() {
    return (state.raw?.nodes || []).find((n) => /^(me|devon|self)$/i.test(String(n.label || "").trim())) || null;
  }

  function nodesAreLinked(a, b) {
    return (state.raw?.links || []).some((l) => {
      const s = linkEndId(l.source);
      const t = linkEndId(l.target);
      return (s === a && t === b) || (s === b && t === a);
    });
  }

  function frameActivityFocus(attempt = 0) {
    const focus = state.activityFocus;
    const Graph = state.graph;
    if (!focus || !Graph) return;
    const target = liveNode(focus.targetId);
    const from = focus.fromId ? liveNode(focus.fromId) : null;
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.z)) {
      if (attempt < 25) window.setTimeout(() => frameActivityFocus(attempt + 1), 120);
      return;
    }
    aimCamera(highlightedNodes(graphNodes()), { lookAt: target, margin: 1.25, ms: 650 });
  }

  function highlightedNodes(nodes) {
    const target = liveNode(state.activityFocus?.targetId);
    if (!target || !Number.isFinite(target.x)) return nodes;
    const ids = state.activityNear;
    const pool = (ids?.size ? nodes.filter((n) => ids.has(n.id)) : nodes).filter(
      (n) => n && n.id !== target.id && Number.isFinite(n.x),
    );
    pool.sort(
      (a, b) =>
        Math.hypot(a.x - target.x, a.y - target.y, a.z - target.z) -
        Math.hypot(b.x - target.x, b.y - target.y, b.z - target.z),
    );
    return [target, ...pool.slice(0, 8)];
  }

  /** Recolor the sim that's already on screen. Replacing graph data reheats the layout and the camera then aims at nodes that are still moving. */
  function recolorLiveGraph(styledNodes, styledLinks) {
    const Graph = state.graph;
    const live = Graph?.graphData?.();
    if (!live?.nodes?.length || live.nodes.length !== styledNodes.length) return false;
    const byId = new Map(live.nodes.map((n) => [n.id, n]));
    if (byId.size !== styledNodes.length) return false;
    for (const n of styledNodes) if (!byId.has(n.id)) return false;
    const byKey = new Map();
    for (const l of live.links || []) {
      const key = l.key || linkKey(linkEndId(l.source), linkEndId(l.target), l.predicate);
      byKey.set(key, l);
    }
    for (const l of styledLinks) if (!byKey.has(l.key)) return false;
    for (const n of styledNodes) {
      const node = byId.get(n.id);
      node.__color = n.__color;
      node.__label = n.__label;
      node.__path = n.__path;
      node.__valBoost = n.__valBoost;
    }
    for (const l of styledLinks) {
      const link = byKey.get(l.key);
      link.__color = l.__color;
      link.__hot = l.__hot;
      link.__highway = l.__highway;
      link.__spark = l.__spark;
    }
    state.nodes = live.nodes;
    state.links = live.links;
    Graph.refresh?.();
    return true;
  }

  function clearActivityFocus() {
    if (!state.activityFocus && !state.activityNear) return;
    state.activityFocus = null;
    state.activityNear = null;
    state.pathCore = null;
    state.cameraKey = "";
    paintGraph({ forceCamera: false });
    aimCamera(graphNodes(), { margin: sidebarEmbed ? 1 / 1.3 : 1.12, ms: 700 });
  }

  let pendingFocusLabel = "";

  function focusMemoryLabel(label) {
    const q = String(label || "").trim().toLowerCase();
    if (!q) return;
    if (!state.raw?.nodes?.length) {
      pendingFocusLabel = label;
      return;
    }
    const skip = new Set([
      "what", "you", "your", "remember", "about", "from", "that", "this", "have", "with",
      "does", "know", "tell", "some", "info", "information", "memory", "stored", "the",
      "and", "for", "was", "were", "are", "not", "but", "his", "her", "its", "their",
      "who", "how", "when", "where", "which", "they", "them", "she", "him", "our",
      "all", "any", "can", "did", "had", "has", "just", "like", "than", "then", "too",
      "also", "into", "onto", "via", "per",
    ]);
    const words = q.split(/[^a-z0-9@.]+/).filter((word) => word.length > 2 && !skip.has(word));
    let target = null;
    let best = 0;
    for (const n of state.raw.nodes) {
      const lab = String(n.label || "").trim().toLowerCase();
      if (lab.length < 2) continue;
      let score = 0;
      if (lab === q) score = 10000 + lab.length;
      else if (q.includes(lab)) score = 500 + lab.length;
      else if (lab.includes(q) && q.length >= 4) score = 300 + q.length;
      else {
        const hits = words.filter((word) => lab === word || (word.length >= 4 && lab.includes(word)));
        if (hits.length) score = 40 + hits.reduce((sum, word) => sum + word.length, 0);
      }
      if (score > best) {
        best = score;
        target = n;
      }
    }
    if (!target || best < 40) return;
    const self = selfNode();
    const from = self && nodesAreLinked(self.id, target.id) ? self : state.lastLit;
    state.activityFocus = {
      targetId: target.id,
      fromId: from && from.id !== target.id ? from.id : null,
    };
    state.lastLit = target;
    state.egoId = null;
    state.cameraKey = "";
    paintGraph({ forceCamera: false });
    frameActivityFocus();
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data) return;
    if (data.type === "alfred.memory-clear") {
      clearActivityFocus();
      return;
    }
    if (data.type !== "alfred.memory-focus") return;
    focusMemoryLabel(data.label);
  });

  if (!isPublicEmbed) {
    load(false, false).catch((err) => {
      elStats.textContent = err.message || String(err);
      setEmpty(true, "Could not load graph", escapeHtml(err.message || String(err)));
    });
  }
})();
