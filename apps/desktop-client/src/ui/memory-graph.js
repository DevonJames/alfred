/**
 * Self-contained memory graph renderer (no CDN).
 * Simple force-directed layout + canvas.
 */
(() => {
  function apiUrl(path) {
    return typeof alfredUrl === "function" ? alfredUrl(path) : path;
  }

  const COLORS = {
    Entity: "#c4a35a",
    Organization: "#6b9ac4",
    Episode: "#6b9e78",
    Assertion: "#d4785a",
    Observation: "#7eb8c9",
    Artifact: "#9a9588",
  };

  const state = {
    raw: null,
    types: new Set(["Entity", "Episode", "Assertion", "Observation"]),
    /** Observation subtypes. Transcripts start off so takeaways stay readable. */
    observationKinds: new Set(["takeaway", "summary", "action", "question", "photo", "other"]),
    query: "",
    queryB: "",
    queryDate: "",
    queryAddedFrom: "",
    queryAddedTo: "",
    addedMode: "day",
    loadStats: "",
    bridge: null,
    matchA: new Set(),
    matchB: new Set(),
    matchDate: new Set(),
    matchAdded: 0,
    egoId: null,
    focusId: null,
    hoverId: null,
    activeNote: null,
    noteView: "brief",
    nodes: [],
    links: [],
    sim: null,
    raf: 0,
    transform: { x: 0, y: 0, k: 1 },
    dragging: null,
    panning: null,
    collecting: false,
    collectMode: null,
    collectionIds: new Set(),
    collections: [],
    editingSlug: null,
    editScopeIds: null,
    lastPublished: null,
  };

  const canvas = document.getElementById("graph-canvas");
  const ctx = canvas.getContext("2d");
  const elStats = document.getElementById("stats");
  const elDetail = document.getElementById("detail");
  const elDetailBody = document.getElementById("detail-body");
  const elEmpty = document.getElementById("empty");
  const elEmptyTitle = elEmpty.querySelector("h2");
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
    return COLORS[t] || "#93a094";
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

  /** Entity + optional Organization subtype (schema.org). */
  function nodePassesTypeFilter(node, types) {
    if (!types || types.size === 0) return true;
    const t = String(node.type || "").trim();
    if (t === "Entity") {
      const isOrg = isOrganizationNode(node);
      if (types.has("Organization") && !types.has("Entity")) return isOrg;
      if (types.has("Organization") && types.has("Entity")) return isOrg;
      if (types.has("Entity")) return true;
      return false;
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

  function expandNeighborhood(nodes, links, seedIds, hops = 1) {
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
          // Ego view: keep structural neighbors (entities + assertions)
          if (n.type === "Entity" || n.type === "Assertion") grow.add(nid);
        };
        if (keep.has(s)) tryAdd(t);
        if (keep.has(t)) tryAdd(s);
      }
      keep = grow;
    }
    return keep;
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function setEmpty(show, title, lead) {
    elEmpty.classList.toggle("show", !!show);
    if (title) elEmptyTitle.textContent = title;
    if (lead != null) elEmptyLead.innerHTML = lead;
  }

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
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
      entities.length > 0
        ? entities
        : labelHits.filter((n) => n.type !== "Assertion");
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
            /\b(worksAt|worksWith|reportsTo|supervisorOf|colleagueOf|spouseOf|parentOf|partOf|runs|workplaceRole|relatedTo|hiredBy)\b/i,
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
      const pred = String(l.predicate || "").toLowerCase();
      const sid = linkEndId(l.source);
      const tid = linkEndId(l.target);
      if (s?.type === "Assertion" && (pred === "subject" || pred === "object")) {
        attach(sid, pred, tid);
      }
      if (t?.type === "Assertion" && (pred === "subject" || pred === "object")) {
        attach(tid, pred, sid);
      }
    }

    const projected = [];
    for (const [assertionId, bucket] of byAssertion) {
      for (const sub of bucket.subjects) {
        for (const obj of bucket.objects) {
          if (sub === obj) continue;
          projected.push({
            source: sub,
            target: obj,
            predicate: bucket.predicate,
            viaAssertion: assertionId,
          });
        }
      }
    }
    return projected;
  }

  function connectingSubgraph(links, fromIds, toIds) {
    const endpoints = new Set([...fromIds, ...toIds]);
    if (!fromIds.size || !toIds.size) {
      return { nodeIds: endpoints, linkKeys: new Set(), hops: null, viaAssertions: new Set() };
    }
    const onlyA = [...fromIds].filter((id) => !toIds.has(id));
    const onlyB = [...toIds].filter((id) => !fromIds.has(id));
    if (onlyA.length === 0 && onlyB.length === 0) {
      return { nodeIds: new Set(fromIds), linkKeys: new Set(), hops: 0, viaAssertions: new Set() };
    }

    const bfsFrom = new Set(onlyA.length ? onlyA : fromIds);
    const bfsTo = new Set(onlyB.length ? onlyB : toIds);

    const adj = new Map();
    for (const l of links) {
      const s = linkEndId(l.source);
      const t = linkEndId(l.target);
      const key = linkKey(s, t, l.predicate);
      if (!adj.has(s)) adj.set(s, []);
      if (!adj.has(t)) adj.set(t, []);
      adj.get(s).push({ other: t, key, via: l.viaAssertion });
      adj.get(t).push({ other: s, key, via: l.viaAssertion });
    }

    const parent = new Map();
    const dist = new Map();
    const queue = [];
    for (const id of bfsFrom) {
      parent.set(id, null);
      dist.set(id, 0);
      queue.push(id);
    }

    let minHops = null;
    const reachedTargets = [];
    for (let qi = 0; qi < queue.length; qi++) {
      const id = queue[qi];
      const d = dist.get(id) ?? 0;
      if (minHops != null && d > minHops) break;
      if (bfsTo.has(id)) {
        minHops = d;
        reachedTargets.push(id);
        continue;
      }
      for (const edge of adj.get(id) || []) {
        if (parent.has(edge.other)) continue;
        parent.set(edge.other, { prev: id, key: edge.key, via: edge.via });
        dist.set(edge.other, d + 1);
        queue.push(edge.other);
      }
    }

    if (minHops == null || !reachedTargets.length) {
      return { nodeIds: endpoints, linkKeys: new Set(), hops: null, viaAssertions: new Set() };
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

    const linksAmong = (nodeList) => {
      const ids = new Set(nodeList.map((n) => n.id));
      return rawLinks
        .map((l) => ({
          source: linkEndId(l.source),
          target: linkEndId(l.target),
          predicate: l.predicate,
        }))
        .filter((l) => l.source && l.target && ids.has(l.source) && ids.has(l.target));
    };

    const applyDateLens = (nodeList) => {
      if (!qDate) return nodeList;
      const dateIds = matchDateNodeIds(nodeList, qDate);
      state.matchDate = dateIds;
      if (!dateIds.size) return [];
      // Range / added filters are membership-only. Do not pull in neighbors
      // that never mentioned the date (assertions, entities, artifacts, …).
      if (addedRange) return nodeList.filter((n) => dateIds.has(n.id));
      // Birthday-style: Date Thing → Person. Stop before the extra hop
      // that used to drag in undated assertions and artifacts.
      const keep = new Set(dateIds);
      const expanded = expandNeighborhood(nodeList, rawLinks, dateIds, 1);
      for (const n of nodeList) {
        if (expanded.has(n.id) && (dateIds.has(n.id) || n.type === "Entity")) keep.add(n.id);
      }
      return nodeList.filter((n) => keep.has(n.id));
    };

    const applyAddedLens = (nodeList) => {
      if (!addedRange) return nodeList;
      const dated = (state.raw.nodes || []).filter((n) => nodeAddedInRange(n, addedRange));
      state.matchAdded = dated.length;
      return nodeList.filter((n) => nodeAddedInRange(n, addedRange));
    };

    const scope =
      state.collecting && state.collectMode === "edit" && state.editScopeIds?.size
        ? state.editScopeIds
        : null;
    const source = scope ? state.raw.nodes.filter((n) => scope.has(n.id)) : state.raw.nodes;
    let nodes = source.filter((n) => nodePassesTypeFilter(n, state.types));
    if (!nodes.length && source.length) nodes = [...source];
    // Added range is a hard cut: no timestamp in range → never shown, even as a neighbor.
    nodes = applyAddedLens(nodes);

    // Ego mode: 2 hops so Org → Assertion → Person (edges are Assertion↔ends)
    if (state.egoId) {
      const pool = addedRange ? nodes : source;
      const keep = expandNeighborhood(pool, rawLinks, new Set([state.egoId]), 2);
      nodes = pool.filter((n) => keep.has(n.id));
      nodes = applyDateLens(nodes);
      state.matchA = new Set([state.egoId]);
      return { nodes: nodes.map(mapNode), links: linksAmong(nodes) };
    }

    if (qA && qB) {
      const setA = matchNodeIds(nodes, qA);
      const setB = matchNodeIds(nodes, qB);
      state.matchA = setA;
      state.matchB = setB;
      const projected = projectEntityLinks(nodes, rawLinks);
      const bridge = connectingSubgraph(projected, setA, setB);
      state.bridge = {
        hops: bridge.hops,
        matchA: setA.size,
        matchB: setB.size,
        connected: bridge.hops != null,
      };
      const keep = new Set(bridge.nodeIds);
      for (const id of bridge.viaAssertions || []) keep.add(id);
      if (bridge.hops == null) {
        for (const id of setA) keep.add(id);
        for (const id of setB) keep.add(id);
      }
      nodes = nodes.filter((n) => keep.has(n.id));
      nodes = applyDateLens(nodes);
      return { nodes: nodes.map(mapNode), links: linksAmong(nodes) };
    }

    const q = qA || qB;
    if (q) {
      const hitIds = new Set(nodes.filter((n) => matchesQuery(n, q)).map((n) => n.id));
      if (qA) state.matchA = new Set(hitIds);
      if (qB) state.matchB = new Set(hitIds);
      if (!addedRange) {
        for (const l of rawLinks) {
          const s = linkEndId(l.source);
          const t = linkEndId(l.target);
          if (hitIds.has(s)) hitIds.add(t);
          if (hitIds.has(t)) hitIds.add(s);
        }
      }
      const allow = new Set(nodes.map((n) => n.id));
      nodes = nodes.filter((n) => allow.has(n.id) && hitIds.has(n.id));
      nodes = applyDateLens(nodes);
      return { nodes: nodes.map(mapNode), links: linksAmong(nodes) };
    }

    nodes = applyDateLens(nodes);
    return { nodes: nodes.map(mapNode), links: linksAmong(nodes) };
  }

  function layoutMetrics() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Use the shorter viewport axis so the cloud stays round on wide screens.
    const R = Math.min(w, h) * 0.38;
    return { w, h, cx: w / 2, cy: h / 2, R };
  }

  function buildSimulation(nodes, links) {
    const { cx, cy, R } = layoutMetrics();
    const byId = new Map();
    const count = Math.max(nodes.length, 1);
    // Fibonacci/golden-angle disc: fills a circle evenly instead of a ring or blob.
    const golden = Math.PI * (3 - Math.sqrt(5));
    const simNodes = nodes.map((n, i) => {
      const t = (i + 0.5) / count;
      const radius = R * Math.sqrt(t) * 0.92;
      const angle = i * golden;
      const node = {
        ...n,
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
        vx: 0,
        vy: 0,
      };
      byId.set(n.id, node);
      return node;
    });
    const simLinks = links
      .map((l) => ({
        source: byId.get(l.source),
        target: byId.get(l.target),
        predicate: l.predicate,
      }))
      .filter((l) => l.source && l.target);

    return { nodes: simNodes, links: simLinks, alpha: 1 };
  }

  function tick(sim) {
    const { nodes, links } = sim;
    const n = nodes.length;
    if (!n) return;
    const { cx, cy, R } = layoutMetrics();

    // Charge (repulsion) — sampled for large graphs
    const sample = n > 250 ? 2 : 1;
    for (let i = 0; i < n; i += sample) {
      const a = nodes[i];
      for (let j = i + sample; j < n; j += sample) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist2 = dx * dx + dy * dy || 0.01;
        const force = 900 / dist2;
        const fx = dx * force;
        const fy = dy * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }

    // Springs — a bit shorter so clusters stay inside the sphere
    for (const l of links) {
      const dx = l.target.x - l.source.x;
      const dy = l.target.y - l.source.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const ideal = 55;
      const k = 0.025 * (dist - ideal);
      const fx = (dx / dist) * k;
      const fy = (dy / dist) * k;
      l.source.vx += fx;
      l.source.vy += fy;
      l.target.vx -= fx;
      l.target.vy -= fy;
    }

    // Spherical bowl: soft pull toward a disc of radius R (not a point, not a box).
    for (const node of nodes) {
      if (state.dragging === node) continue;
      const dx = node.x - cx;
      const dy = node.y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const ux = dx / dist;
      const uy = dy / dist;

      // Mild outward pressure near the center so it doesn't collapse into a knot
      if (dist < R * 0.25) {
        node.vx += ux * 0.15;
        node.vy += uy * 0.15;
      }

      // Soft radial spring toward R * 0.72 (fills the circle)
      const target = R * 0.72;
      node.vx += ux * (target - dist) * 0.012;
      node.vy += uy * (target - dist) * 0.012;

      // Hard-ish containment past the rim
      if (dist > R) {
        const pull = (dist - R) * 0.08;
        node.vx -= ux * pull;
        node.vy -= uy * pull;
      }

      // Light centering so widescreen doesn't stretch into an ellipse
      node.vx += (cx - node.x) * 0.002;
      node.vy += (cy - node.y) * 0.002;

      node.vx *= 0.86;
      node.vy *= 0.86;
      node.x += node.vx * sim.alpha;
      node.y += node.vy * sim.alpha;
    }
    sim.alpha *= 0.988;
  }

  function screenToWorld(sx, sy) {
    const { x, y, k } = state.transform;
    return { x: (sx - x) / k, y: (sy - y) / k };
  }

  function nodeRadius(node) {
    return 4 + Math.min(10, (node.degree || 0) * 0.45);
  }

  function nodeFlags(node) {
    const focused = state.focusId === node.id;
    const hovered = state.hoverId === node.id;
    const isA = state.matchA.has(node.id);
    const isB = state.matchB.has(node.id);
    const isDate = state.matchDate.has(node.id);
    const selected = state.collecting && state.collectionIds.has(node.id);
    let linked = false;
    if (state.focusId && !focused) {
      linked = state.links.some(
        (l) =>
          (l.source.id === state.focusId && l.target.id === node.id) ||
          (l.target.id === state.focusId && l.source.id === node.id),
      );
    }
    const dimmed = !!(state.focusId && !focused && !linked);
    return { focused, hovered, isA, isB, isDate, selected, linked, dimmed };
  }

  function labelRect(node, text, fontSize, k) {
    const r = nodeRadius(node);
    const width = ctx.measureText(text).width;
    const pad = 5 / k;
    const y = node.y + r + 12 / k;
    return {
      left: node.x - width / 2 - pad,
      right: node.x + width / 2 + pad,
      top: y - fontSize - pad,
      bottom: y + pad * 0.35,
    };
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function labelPriority(node, flags) {
    if (flags.focused) return 1e9;
    if (flags.hovered) return 1e8;
    if (flags.selected) return 1e7 + 50 + (node.degree || 0);
    if (flags.isA || flags.isB || flags.isDate) return 1e7 + (node.degree || 0);
    if (flags.linked) return 1e6 + (node.degree || 0);
    return node.degree || 0;
  }

  function pickVisibleLabels(k) {
    const fontSize = 12 / k;
    ctx.font = `${fontSize}px "DM Sans", system-ui, sans-serif`;
    const candidates = [];
    for (const node of state.nodes) {
      const flags = nodeFlags(node);
      if (flags.dimmed) continue;
      const must =
        flags.focused ||
        flags.hovered ||
        flags.linked ||
        flags.isA ||
        flags.isB ||
        flags.isDate ||
        flags.selected;
      const eligible =
        must ||
        state.transform.k > 1.3 ||
        (node.degree || 0) >= 4 ||
        state.nodes.length < 80;
      if (!eligible) continue;
      const text = truncate(node.label, 28);
      if (!text) continue;
      candidates.push({
        node,
        flags,
        must,
        text,
        priority: labelPriority(node, flags),
        rect: labelRect(node, text, fontSize, k),
      });
    }
    candidates.sort((a, b) => b.priority - a.priority || a.text.length - b.text.length);
    const placed = [];
    const visible = [];
    for (const item of candidates) {
      if (!item.must && placed.some((rect) => rectsOverlap(rect, item.rect))) continue;
      placed.push(item.rect);
      visible.push(item);
    }
    return visible;
  }

  function hitTest(sx, sy) {
    const p = screenToWorld(sx, sy);
    let best = null;
    let bestD = Infinity;
    for (const node of state.nodes) {
      const dx = node.x - p.x;
      const dy = node.y - p.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const r = nodeRadius(node) + 4;
      if (d <= r && d < bestD) {
        best = node;
        bestD = d;
      }
    }
    return best;
  }

  function draw() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(state.transform.x, state.transform.y);
    ctx.scale(state.transform.k, state.transform.k);

    const bridging = !!(state.query.trim() && state.queryB.trim());

    // Links
    for (const l of state.links) {
      const focused =
        state.focusId &&
        (l.source.id === state.focusId || l.target.id === state.focusId);
      const onBridge = bridging;
      const dimmed = state.focusId && !focused;
      ctx.beginPath();
      ctx.moveTo(l.source.x, l.source.y);
      ctx.lineTo(l.target.x, l.target.y);
      ctx.strokeStyle = focused
        ? "rgba(196, 163, 90, 0.85)"
        : onBridge
          ? "rgba(196, 163, 90, 0.7)"
          : dimmed
            ? "rgba(147, 160, 148, 0.06)"
            : "rgba(147, 160, 148, 0.35)";
      ctx.lineWidth = focused || onBridge ? 2.25 / state.transform.k : 1 / state.transform.k;
      ctx.stroke();
    }

    // Nodes
    for (const node of state.nodes) {
      const { focused, isA, isB, isDate, selected, dimmed } = nodeFlags(node);
      const r = nodeRadius(node) + (isA || isB || isDate || selected ? 2 : 0);
      ctx.beginPath();
      ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      ctx.fillStyle = focused
        ? "#f0e6c8"
        : selected
          ? "#d4c07a"
          : isA
            ? "#c4a35a"
            : isB
              ? "#7eb8c9"
              : isDate
                ? "#6b9e78"
                : dimmed
                  ? "rgba(147,160,148,0.2)"
                  : typeColor(displayType(node));
      ctx.fill();
      if (isA || isB || isDate || selected) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 3 / state.transform.k, 0, Math.PI * 2);
        ctx.strokeStyle = selected
          ? "#f0e6c8"
          : isA && isB
            ? "#f0e6c8"
            : isA
              ? "#c4a35a"
              : isB
                ? "#7eb8c9"
                : "#6b9e78";
        ctx.lineWidth = 1.5 / state.transform.k;
        ctx.stroke();
      }
    }

    // Labels: keep the most central name in each screen region.
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const k = state.transform.k;
    for (const item of pickVisibleLabels(k)) {
      const r = nodeRadius(item.node);
      ctx.font = `${12 / k}px "DM Sans", system-ui, sans-serif`;
      ctx.fillStyle = item.flags.focused || item.flags.hovered
        ? "rgba(240, 230, 200, 0.96)"
        : "rgba(231, 238, 230, 0.9)";
      ctx.fillText(item.text, item.node.x, item.node.y + r + 12 / k);
    }
    ctx.restore();
  }

  function truncate(s, n) {
    const t = String(s || "");
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  }

  function loop() {
    if (state.sim && state.sim.alpha > 0.02) {
      tick(state.sim);
      draw();
      state.raf = requestAnimationFrame(loop);
    } else {
      draw();
      state.raf = 0;
    }
  }

  function restartSim() {
    if (state.raf) cancelAnimationFrame(state.raf);
    const data = filteredGraph();
    updateBridgeHint();
    updateDateHint();
    syncAddedModes();
    state.sim = buildSimulation(data.nodes, data.links);
    state.nodes = state.sim.nodes;
    state.links = state.sim.links;
    updateAddedHint();
    updateShownStats();
    updateCollectionBar();
    state.raf = requestAnimationFrame(loop);
  }

  function updateShownStats() {
    if (!elStats || !state.loadStats) return;
    const shown = state.nodes.length;
    const total = state.raw?.nodes?.length || 0;
    const extra =
      shown === total ? `${shown} shown` : `${shown} shown of ${total}`;
    elStats.textContent = `${state.loadStats}\n${extra}`;
  }

  function collectionBySlug(slug) {
    return state.collections.find((c) => c.slug === slug) || null;
  }

  function collectionUrlText(collection) {
    if (!collection) return "";
    return collection.publicUrl || collection.localUrl || `/@${collection.handle || ""}/${collection.slug || ""}`;
  }

  function collectionOptionLabel(collection) {
    const url = collectionUrlText(collection);
    const path = url.replace(/^https?:\/\/[^/]+/, "") || `/${collection.slug || ""}`;
    return `${collection.name} · ${path} (${collection.nodeCount})`;
  }

  function fillCollectionSelects(selectedSlug) {
    const slug = selectedSlug || state.editingSlug || "";
    const opts = state.collections
      .map(
        (c) =>
          `<option value="${escapeHtml(c.slug)}"${c.slug === slug ? " selected" : ""}>${escapeHtml(collectionOptionLabel(c))}</option>`,
      )
      .join("");
    const empty = `<option value="">${state.collections.length ? "Choose a collection…" : "No collections yet"}</option>`;
    const html = empty + opts;
    const barSelect = document.getElementById("collection-target");
    const overlaySelect = document.getElementById("publish-collection");
    if (barSelect) barSelect.innerHTML = html;
    if (overlaySelect) overlaySelect.innerHTML = html;
    const urlLine = document.getElementById("collection-target-url");
    if (urlLine) urlLine.textContent = collectionUrlText(collectionBySlug(slug));
  }

  async function loadCollections() {
    const res = await fetch(apiUrl("/memory/graph/collections"));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Could not load collections");
    state.collections = Array.isArray(data.collections) ? data.collections : [];
    fillCollectionSelects(state.editingSlug);
    return state.collections;
  }

  async function loadCollectionForEdit(slug) {
    const want = String(slug || "").trim();
    if (!want) {
      state.editingSlug = null;
      state.editScopeIds = null;
      return null;
    }
    const res = await fetch(apiUrl(`/memory/graph/collections/${encodeURIComponent(want)}`));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Collection not found");
    const collection = data.collection || {};
    state.editingSlug = collection.slug || want;
    state.collectionIds = new Set(Array.isArray(collection.nodeIds) ? collection.nodeIds : []);
    state.editScopeIds = new Set(state.collectionIds);
    if (state.focusId && !state.editScopeIds.has(state.focusId)) state.focusId = null;
    const nameField = document.getElementById("publish-name");
    const descField = document.getElementById("publish-description");
    if (nameField) nameField.value = collection.name || "";
    if (descField) descField.value = collection.description || "";
    fillCollectionSelects(state.editingSlug);
    updateCollectionBar();
    render();
    if (state.focusId) selectNode(state.focusId);
    return collection;
  }

  function updateCollectionBar() {
    const bar = document.getElementById("collection-bar");
    const status = document.getElementById("collection-status");
    const targetWrap = document.getElementById("collection-target-wrap");
    const btnNew = document.getElementById("btn-new-collection");
    const btnAdd = document.getElementById("btn-add-to-collection");
    const btnEdit = document.getElementById("btn-edit-collection");
    const btnPublish = document.getElementById("btn-publish");
    if (bar) bar.hidden = !state.collecting;
    if (btnNew) {
      btnNew.textContent = state.collecting && state.collectMode === "new" ? "Cancel collection" : "New Collection";
      btnNew.classList.toggle("on", state.collecting && state.collectMode === "new");
    }
    if (btnAdd) {
      btnAdd.textContent = state.collecting && state.collectMode === "add" ? "Cancel add" : "Add to Collection";
      btnAdd.classList.toggle("on", state.collecting && state.collectMode === "add");
    }
    if (btnEdit) {
      btnEdit.textContent = state.collecting && state.collectMode === "edit" ? "Cancel edit" : "Edit Collection";
      btnEdit.classList.toggle("on", state.collecting && state.collectMode === "edit");
    }
    if (targetWrap) targetWrap.hidden = !state.collecting || state.collectMode === "new";
    const n = state.collectionIds.size;
    const shown = state.nodes.length;
    const chosen = collectionBySlug(state.editingSlug);
    if (status) {
      if (state.collectMode === "add") {
        status.textContent = n
          ? `${n} selected to add${chosen ? ` to ${chosen.name}` : ""}.`
          : "Select memories, then choose a collection.";
      } else if (state.collectMode === "edit") {
        status.textContent = chosen
          ? `Editing ${chosen.name} · ${n} in collection · ${shown} shown.`
          : "Choose a collection to edit, then add or remove memories.";
      } else {
        status.textContent = n
          ? `${n} selected · ${shown} currently shown.`
          : "Select memories to publish. Search first, then add everything shown.";
      }
    }
    if (btnPublish) {
      const needsTarget = state.collectMode === "add" || state.collectMode === "edit";
      btnPublish.disabled = !state.collecting || n === 0 || (needsTarget && !state.editingSlug);
      btnPublish.textContent =
        state.collectMode === "add" ? "Add to collection" : state.collectMode === "edit" ? "Save collection" : "Publish";
    }
    const btnRemove = document.getElementById("btn-remove-selected");
    if (btnRemove) {
      const shownSelected = state.nodes.filter((node) => node?.id && state.collectionIds.has(node.id)).length;
      btnRemove.disabled = !state.collecting || shownSelected === 0;
    }
    const btnDelete = document.getElementById("btn-delete-collection");
    if (btnDelete) {
      btnDelete.hidden = !state.collecting || (state.collectMode !== "add" && state.collectMode !== "edit");
      btnDelete.disabled = !state.editingSlug;
    }
    const urlLine = document.getElementById("collection-target-url");
    if (urlLine) urlLine.textContent = collectionUrlText(chosen);
  }

  function toggleCollectionNode(id) {
    if (!id || !state.collecting) return;
    if (state.collectionIds.has(id)) state.collectionIds.delete(id);
    else state.collectionIds.add(id);
    updateCollectionBar();
    draw();
  }

  function addShownToCollection() {
    if (!state.collecting) return;
    for (const node of state.nodes) {
      if (node?.id) state.collectionIds.add(node.id);
    }
    updateCollectionBar();
    draw();
    if (state.focusId) selectNode(state.focusId);
  }

  function removeSelectedFromCollection() {
    if (!state.collecting) return;
    const shown = state.nodes.map((node) => node?.id).filter(Boolean);
    if (!shown.length) return;
    for (const id of shown) {
      if (!state.collectionIds.has(id)) continue;
      state.collectionIds.delete(id);
      state.editScopeIds?.delete(id);
    }
    if (state.focusId && !state.collectionIds.has(state.focusId)) state.focusId = null;
    updateCollectionBar();
    if (state.collectMode === "edit") render();
    else draw();
    if (state.focusId) selectNode(state.focusId);
  }

  function clearCollectionSelection() {
    state.collectionIds = new Set();
    updateCollectionBar();
    draw();
    if (state.focusId) selectNode(state.focusId);
  }

  async function deleteChosenCollection() {
    const chosen = collectionBySlug(state.editingSlug);
    if (!chosen) return;
    const url = collectionUrlText(chosen);
    const ok = window.confirm(
      `Delete this collection?\n\n${chosen.name}\n${url}\n\nThis cannot be undone.`,
    );
    if (!ok) return;
    const res = await fetch(apiUrl(`/memory/graph/collections/${encodeURIComponent(chosen.slug)}`), {
      method: "DELETE",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Delete failed");
    state.collections = state.collections.filter((c) => c.slug !== chosen.slug);
    state.editingSlug = null;
    state.editScopeIds = null;
    state.collectionIds = new Set();
    if (!state.collections.length) {
      setCollecting(false);
      if (elStats) elStats.textContent = `Deleted ${url}`;
      return;
    }
    fillCollectionSelects("");
    if (state.collectMode === "edit") {
      const next = state.collections[0];
      if (next) await loadCollectionForEdit(next.slug);
    } else {
      updateCollectionBar();
      render();
    }
    if (elStats) elStats.textContent = `Deleted ${url}`;
  }

  function setCollecting(on, mode) {
    const wasEdit = state.collecting && state.collectMode === "edit";
    const nextMode = on ? mode || state.collectMode || "new" : null;
    state.collecting = !!on;
    state.collectMode = nextMode;
    if (!state.collecting) {
      state.collectionIds = new Set();
      state.editingSlug = null;
      state.editScopeIds = null;
    }
    updateCollectionBar();
    if (wasEdit && !state.editScopeIds) render();
    else draw();
    if (state.focusId) selectNode(state.focusId);
  }

  async function startCollectMode(mode) {
    if (state.collecting && state.collectMode === mode) {
      setCollecting(false);
      return;
    }
    const leavingEdit = state.collectMode === "edit" && mode !== "edit";
    const keepIds =
      mode === "add" || mode === "edit"
        ? new Set()
        : state.collecting && state.collectMode !== "edit"
          ? state.collectionIds
          : new Set();
    state.collecting = true;
    state.collectMode = mode;
    state.collectionIds = keepIds;
    if (mode === "new") state.editingSlug = null;
    if (mode !== "edit") state.editScopeIds = null;
    updateCollectionBar();
    if (leavingEdit) render();
    else draw();
    if (state.focusId) selectNode(state.focusId);
    if (mode === "add" || mode === "edit") {
      try {
        await loadCollections();
        if (!state.collections.length) {
          setCollecting(false);
          if (elStats) elStats.textContent = "No collections yet. Use New Collection first.";
          return;
        }
        if (mode === "edit") {
          const slug = state.editingSlug || state.collections[0]?.slug;
          if (slug) await loadCollectionForEdit(slug);
        } else {
          fillCollectionSelects(state.editingSlug);
          updateCollectionBar();
        }
      } catch (err) {
        if (elStats) elStats.textContent = err.message || String(err);
      }
    }
  }

  function render() {
    const rawCount = state.raw?.nodes?.length || 0;
    if (!rawCount) {
      setEmpty(
        true,
        "No memory graph yet",
        "If you just ingested, click <strong>Rebuild index</strong>. Confirm the data root matches your ingest root.",
      );
      return;
    }
    setEmpty(false);
    restartSim();
    // Fit-ish: reset transform
    state.transform = { x: 0, y: 0, k: 1 };
    draw();
  }

  function noteCanBrief(note) {
    return (
      note?.processingStatus === "completed" &&
      Boolean((note.summary || "").trim() || (note.takeaways || []).length)
    );
  }

  function formatNoteMeta(note) {
    const when = note?.createdAt ? new Date(note.createdAt).toLocaleString() : "";
    return [note?.template, note?.processingStatus, note?.location, when].filter(Boolean).join(" · ");
  }

  function firstNoteRef(value) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      for (const item of value) {
        const id = firstNoteRef(item);
        if (id) return id;
      }
    }
    return "";
  }

  function parentEpisodeId(data) {
    const fromNeighbor = (data?.neighbors || []).find(
      (n) => n.type === "Episode" && n.predicate === "isPartOf" && n.direction === "out",
    );
    if (fromNeighbor?.id) return fromNeighbor.id;
    return firstNoteRef(data?.revision?.drefs?.isPartOf);
  }

  async function fetchNoteDto(id) {
    if (!id) return null;
    try {
      const res = await fetch(apiUrl(`/notes/${encodeURIComponent(id)}`));
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.note) return null;
      return noteFromApi(data.note);
    } catch {
      return null;
    }
  }

  async function resolveAudioNote(id, data) {
    const parsed = parseAudioNote(data);
    if (parsed) return (await fetchNoteDto(parsed.id)) || parsed;
    const parentId = parentEpisodeId(data);
    if (parentId && parentId !== id) return fetchNoteDto(parentId);
    if (String(data?.index?.record_type || data?.revision?.type || "") === "Episode") {
      return fetchNoteDto(id);
    }
    return null;
  }

  function renderNoteMedia(note) {
    const canBrief = noteCanBrief(note);
    return `<div class="note-media">
      <audio id="note-full-audio" class="note-audio" controls src="${escapeHtml(
        apiUrl(`/notes/${encodeURIComponent(note.id)}/audio`),
      )}"></audio>
      <div class="note-brief-row">
        <button type="button" class="note-brief-me" id="btn-brief-me" ${
          canBrief ? "" : "hidden"
        }>Brief Me</button>
        <span class="note-brief-status" id="note-brief-status"></span>
      </div>
      <audio id="note-brief-player" class="note-audio" controls hidden></audio>
    </div>`;
  }

  function renderNotePane(note, opts = {}) {
    const expanded = state.noteView === "expanded" && noteHasExpanded(note);
    const from = opts.fromLabel
      ? `<p class="note-from">From ${escapeHtml(opts.fromType || "memory")} · ${escapeHtml(opts.fromLabel)}</p>`
      : "";
    return `${from}
      <p class="meta" id="note-meta">${escapeHtml(formatNoteMeta(note))}</p>
      ${renderNoteMedia(note)}
      ${renderNoteBoxes(note, {
        expanded,
        wide: true,
        transcript: true,
        tabsId: "note-summary-tabs",
      })}`;
  }

  function bindNoteSummaryTabs(note) {
    elDetailBody.querySelectorAll("#note-summary-tabs [data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.noteView = btn.getAttribute("data-view") === "expanded" ? "expanded" : "brief";
        const boxes = elDetailBody.querySelector(".note-boxes");
        if (!boxes) return;
        const wrap = document.createElement("div");
        wrap.innerHTML = renderNoteBoxes(state.activeNote || note, {
          expanded: state.noteView === "expanded" && noteHasExpanded(state.activeNote || note),
          wide: true,
          transcript: true,
          tabsId: "note-summary-tabs",
        });
        const next = wrap.firstElementChild;
        if (next) boxes.replaceWith(next);
        bindNoteSummaryTabs(note);
      });
    });
  }

  async function playNoteBrief(note) {
    const btn = document.getElementById("btn-brief-me");
    const status = document.getElementById("note-brief-status");
    const briefPlayer = document.getElementById("note-brief-player");
    const full = document.getElementById("note-full-audio");
    if (!note?.id || !noteCanBrief(note)) return;
    if (btn) btn.disabled = true;
    if (status) {
      status.classList.remove("err", "ok");
      status.textContent = "Writing a spoken briefing…";
    }
    try {
      const view = state.noteView === "expanded" && noteHasExpanded(note) ? "expanded" : "brief";
      const res = await fetch(apiUrl(`/notes/${encodeURIComponent(note.id)}/brief-me`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ view }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Brief Me failed (${res.status})`);
      const hash = data.brief?.hash;
      if (!hash) throw new Error(data.error || "Brief Me did not return audio.");
      if (full && !full.paused) full.pause();
      if (!briefPlayer) throw new Error("Couldn't play the briefing.");
      briefPlayer.src = apiUrl(
        `/notes/${encodeURIComponent(note.id)}/brief-me/audio?hash=${encodeURIComponent(hash)}`,
      );
      briefPlayer.hidden = false;
      try {
        await briefPlayer.play();
        if (status) {
          status.classList.add("ok");
          status.textContent = "Playing briefing";
        }
      } catch {
        if (status) {
          status.classList.add("ok");
          status.textContent = "Briefing is ready — press play.";
        }
      }
    } catch (err) {
      if (status) {
        status.classList.add("err");
        status.textContent = err.message || String(err);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderFilePreview(file, fallbackName) {
    if (!file?.url) return "";
    const url = escapeHtml(apiUrl(file.url));
    const label = escapeHtml(file.filename || fallbackName || "original file");
    const kind = file.kind || (String(file.mimeType || "").startsWith("image/") ? "image" : "");
    const open = `<a class="detail-file-open" href="${url}" target="_blank" rel="noreferrer">Open original · ${label}</a>`;
    if (kind === "image") {
      return `<figure class="detail-photo"><img id="detail-photo" src="${url}" alt="${label}" /></figure>${open}`;
    }
    if (kind === "pdf") {
      return `<figure class="detail-file"><iframe id="detail-file" src="${url}" title="${label}"></iframe></figure>${open}`;
    }
    if (kind === "audio") {
      return `<figure class="detail-file"><audio id="detail-audio" controls src="${url}"></audio></figure>${open}`;
    }
    if (kind === "video") {
      return `<figure class="detail-file"><video id="detail-video" controls src="${url}"></video></figure>${open}`;
    }
    return `<figure class="detail-file"><pre class="detail-file-text" id="detail-file-text">Loading original…</pre></figure>${open}`;
  }

  async function fillTextFilePreview() {
    const pre = document.getElementById("detail-file-text");
    const link = elDetailBody.querySelector(".detail-file-open");
    if (!pre || !link?.href) return;
    try {
      const res = await fetch(link.href);
      const text = await res.text();
      pre.textContent = text || "(empty file)";
    } catch (err) {
      pre.textContent = err.message || "Could not load original file";
    }
    if (elOverlay?.classList.contains("open")) {
      syncDetailOverlay(document.getElementById("detail-title")?.textContent || "");
    }
  }

  function noteStrings(items) {
    return (items || [])
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") return String(item.name || item.text || "").trim();
        return "";
      })
      .filter(Boolean);
  }

  function formatNoteAction(step) {
    if (!step) return "";
    if (typeof step === "string") return step;
    const extra = [step.assignee && `→ ${step.assignee}`, step.dueDate && step.dueDate]
      .filter(Boolean)
      .join("  ");
    return extra ? `${step.text}  ${extra}` : String(step.text || "");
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

  function parseNoteActions(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((step) => {
        if (typeof step === "string") return { text: step };
        if (step && typeof step === "object") {
          return {
            text: String(step.text || step.task || step.action || ""),
            assignee: step.assignee ? String(step.assignee) : undefined,
            dueDate: step.dueDate ? String(step.dueDate) : undefined,
          };
        }
        return { text: "" };
      })
      .filter((step) => step.text.trim());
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
    const id = data.index?.id || rev.id;
    return {
      id,
      title: data.index?.name || rev.name || schema.name || "Audio note",
      template: typeof schema.template === "string" ? schema.template : "freeform",
      processingStatus: typeof schema.processingStatus === "string" ? schema.processingStatus : "completed",
      summary: (typeof schema.description === "string" && schema.description) || rev.text || "",
      takeaways: Array.isArray(schema.takeaways) ? schema.takeaways.map((t) => String(t)) : [],
      nextSteps: parseNoteActions(schema.nextSteps),
      openQuestions: Array.isArray(schema.openQuestions)
        ? schema.openQuestions.map((q) => String(q))
        : [],
      attendees: noteStrings(schema.attendees),
      location: typeof schema.location === "string" && schema.location.trim() ? schema.location.trim() : "",
      transcript: typeof schema.transcript === "string" ? schema.transcript : "",
      photos: Array.isArray(data.notePhotos) && data.notePhotos.length
        ? data.notePhotos
        : Array.isArray(schema.photos) ? schema.photos : [],
      videos: Array.isArray(schema.videos) ? schema.videos : [],
      expandedSummary:
        typeof schema.expandedSummary === "string" && schema.expandedSummary.trim()
          ? schema.expandedSummary.trim()
          : "",
      expandedTakeaways: Array.isArray(schema.expandedTakeaways)
        ? schema.expandedTakeaways.map((item) => String(item)).filter((item) => item.trim())
        : [],
      createdAt: rev.createdAt || "",
      durationSeconds: typeof schema.durationSeconds === "number" ? schema.durationSeconds : null,
    };
  }

  function noteFromApi(dto) {
    if (!dto) return null;
    return {
      id: dto.id,
      title: dto.title || "Audio note",
      template: dto.template || "freeform",
      processingStatus: dto.processingStatus || "completed",
      summary: dto.summary || "",
      takeaways: dto.takeaways || [],
      nextSteps: parseNoteActions(dto.nextSteps),
      openQuestions: dto.openQuestions || [],
      attendees: noteStrings(dto.attendees),
      location: dto.location || "",
      transcript: dto.transcript || "",
      photos: dto.photos || [],
      videos: dto.videos || [],
      expandedSummary: dto.expandedSummary || "",
      expandedTakeaways: dto.expandedTakeaways || [],
      createdAt: dto.createdAt || "",
      durationSeconds: dto.durationSeconds ?? null,
    };
  }

  function noteHasExpanded(note) {
    return Boolean((note?.expandedSummary || "").trim() || (note?.expandedTakeaways || []).length);
  }

  function noteBox(title, inner, span) {
    return `<article class="note-box${span ? " span" : ""}"><h4>${escapeHtml(title)}</h4>${inner}</article>`;
  }

  function noteListHtml(items, empty) {
    if (!items?.length) return `<p class="empty">${empty}</p>`;
    return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  }

  function noteMediaUrl(note, item, kind) {
    const id = encodeURIComponent(note.id);
    const itemId = encodeURIComponent(item?.id || item?.artifactId || "");
    if (itemId && (kind === "photos" || kind === "videos")) {
      return apiUrl(`/notes/${id}/${kind}/${itemId}`);
    }
    const url = String(item?.url || "");
    if (url && !url.startsWith("/api/")) return apiUrl(url);
    const artifactId = item?.artifactId || item?.id;
    if (artifactId && (kind === "photos" || String(item?.mimeType || "").startsWith("image/"))) {
      return apiUrl(`/memory/graph/artifact/${encodeURIComponent(artifactId)}`);
    }
    return apiUrl(`/notes/${id}/${kind}/${itemId}`);
  }

  function renderNoteStills(note, stacked) {
    const photos = note.photos || [];
    if (!photos.length) return "";
    const figures = photos
      .map((photo) => {
        const analysis = photo.analysis || {};
        const status =
          photo.analysisStatus === "completed"
            ? analysis.summary || "Analyzed"
            : photo.analysisStatus === "failed"
              ? photo.analysisError || "Analysis failed"
              : "Analyzing…";
        const ocr =
          stacked && analysis.fullText
            ? `<p class="ocr">${escapeHtml(analysis.fullText)}</p>`
            : "";
        return `<figure>
          <img src="${escapeHtml(noteMediaUrl(note, photo, "photos"))}" alt="${escapeHtml(photo.filename || "Still")}" />
          <figcaption>${escapeHtml(formatNoteOffset(photo.offsetSeconds))} · ${escapeHtml(status)}</figcaption>
          ${ocr}
        </figure>`;
      })
      .join("");
    return noteBox(
      "Stills",
      `<div class="note-stills${stacked ? " stack" : ""}">${figures}</div>`,
      true,
    );
  }

  function renderNoteVideos(note) {
    const videos = note.videos || [];
    if (!videos.length) return "";
    const figures = videos
      .map((video) => {
        const duration = video.durationSeconds ? ` · ${formatNoteOffset(video.durationSeconds)}` : "";
        return `<figure>
          <video controls src="${escapeHtml(noteMediaUrl(note, video, "videos"))}"></video>
          <figcaption>Video at ${escapeHtml(formatNoteOffset(video.offsetSeconds))}${escapeHtml(duration)}</figcaption>
        </figure>`;
      })
      .join("");
    return noteBox("Videos", `<div class="note-stills stack">${figures}</div>`, true);
  }

  function renderNoteBoxes(note, opts = {}) {
    const expanded = !!opts.expanded && noteHasExpanded(note);
    const wide = !!opts.wide;
    const summary = expanded ? note.expandedSummary || note.summary : note.summary;
    const takeaways = expanded ? note.expandedTakeaways || [] : note.takeaways || [];
    const actions = (note.nextSteps || []).map(formatNoteAction);
    const tabs =
      noteHasExpanded(note) && wide
        ? `<div class="summary-tabs" id="${opts.tabsId || "note-summary-tabs"}">
            <button type="button" data-view="brief" class="${expanded ? "" : "on"}">Brief</button>
            <button type="button" data-view="expanded" class="${expanded ? "on" : ""}">Expanded</button>
          </div>`
        : "";
    const summaryHtml = summary
      ? `<p>${escapeHtml(summary)}</p>`
      : `<p class="empty">No summary yet.</p>`;
    const transcriptHtml = opts.transcript
      ? noteBox(
          "Transcript",
          note.transcript
            ? `<p>${escapeHtml(note.transcript)}</p>`
            : `<p class="empty">No transcript yet.</p>`,
          true,
        )
      : "";
    return `<div class="note-boxes${wide ? " wide" : ""}">
      ${tabs}
      ${noteBox("Summary", summaryHtml, true)}
      ${noteBox("Key Takeaways", noteListHtml(takeaways, "None"))}
      ${noteBox("Action Items", noteListHtml(actions, "None"))}
      ${noteBox("Open Questions", noteListHtml(note.openQuestions, "None"))}
      ${noteBox("Place", note.location ? `<p>${escapeHtml(note.location)}</p>` : `<p class="empty">None</p>`)}
      ${noteBox("Attendees", noteListHtml(note.attendees, "None"))}
      ${opts.stills === false ? "" : renderNoteStills(note, wide)}
      ${renderNoteVideos(note)}
      ${transcriptHtml}
    </div>`;
  }

  function notePlainText(note, expanded) {
    const useExpanded = expanded && noteHasExpanded(note);
    const summary = useExpanded ? note.expandedSummary || note.summary : note.summary;
    const takeaways = useExpanded ? note.expandedTakeaways || [] : note.takeaways || [];
    const lines = [
      note.title,
      "",
      "Summary",
      summary || "None",
      "",
      "Key Takeaways",
      ...(takeaways.length ? takeaways.map((item) => `- ${item}`) : ["None"]),
      "",
      "Action Items",
      ...((note.nextSteps || []).length
        ? (note.nextSteps || []).map((step) => `- ${formatNoteAction(step)}`)
        : ["None"]),
      "",
      "Open Questions",
      ...((note.openQuestions || []).length
        ? (note.openQuestions || []).map((item) => `- ${item}`)
        : ["None"]),
      "",
      `Place: ${note.location || "None"}`,
      `Attendees: ${(note.attendees || []).join(", ") || "None"}`,
    ];
    if (note.transcript) {
      lines.push("", "Transcript", note.transcript);
    }
    return lines.join("\n");
  }

  async function selectNode(id) {
    state.focusId = id;
    draw();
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
      const color = typeColor(
        isOrganizationNode({
          type: data.index.record_type,
          schemaType: data.index.schema_type,
        })
          ? "Organization"
          : data.index.record_type,
      );
      const typeLabel = isOrganizationNode({
        type: data.index.record_type,
        schemaType: data.index.schema_type,
      })
        ? "Organization"
        : data.index.record_type;
      const isPerson =
        String(schema["@type"] || "").toLowerCase() === "person" ||
        String(data.index.schema_type || "").includes("Person");
      const isSelf = !!(data.revision?.alfred && data.revision.alfred.isSelf);
      const note = await resolveAudioNote(id, data);
      state.activeNote = note;
      if (!note) state.noteView = "brief";
      elDetail.classList.toggle("note-open", Boolean(note));
      const heading = note?.title || name;
      elDetailBody.innerHTML = [
        `<div class="type-pill" style="color:${color}">${escapeHtml(note ? "Audio note" : typeLabel)}${
          isSelf ? " · you" : ""
        }</div>`,
        `<h2 id="detail-title">${escapeHtml(heading)}</h2>`,
        note
          ? renderNotePane(note, {
              fromLabel: id !== note.id ? name : "",
              fromType: typeLabel,
            })
          : `<div class="meta">${escapeHtml(data.index.id)}${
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
          ? `<div class="contact-chip"><div>This is you — conversational facts (birthday, worksAt, …) attach here.</div></div>`
          : "",
        note ? "" : renderFilePreview(data.file || data.image, name),
        `<div class="edit-form" id="edit-form">
          <div>
            <label for="edit-name">Name</label>
            <input id="edit-name" name="name" type="text" value="${escapeHtml(name)}" autocomplete="off" />
          </div>
          ${
            note
              ? `<div>
            <div class="detail-label-row">
              <label>Audio note</label>
              <span>
                <button type="button" class="detail-expand" id="btn-copy-details">Copy</button>
                <button type="button" class="detail-expand" id="btn-download-details">Download</button>
                <button type="button" class="detail-expand" id="btn-expand-details">${
                  noteHasExpanded(note) ? "Expand" : "Expand on summary and takeaways"
                }</button>
              </span>
            </div>
          </div>`
              : `<div>
            <div class="detail-label-row">
              <label for="edit-text">Details</label>
              <span>
                <button type="button" class="detail-expand" id="btn-copy-details">Copy</button>
                <button type="button" class="detail-expand" id="btn-download-details">Download</button>
                <button type="button" class="detail-expand" id="btn-expand-details">Expand</button>
              </span>
            </div>
            <textarea id="edit-text" name="text">${escapeHtml(String(text))}</textarea>
          </div>`
          }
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
            ${
              state.collecting
                ? `<button type="button" id="btn-collect">${
                    state.collectionIds.has(id) ? "Remove from collection" : "Add to collection"
                  }</button>`
                : ""
            }
            <button type="button" id="btn-talk">Talk</button>
            <button type="button" id="btn-connections">${
              state.egoId === id ? "Show full graph" : "Show connections"
            }</button>
            ${
              isPerson && !isSelf
                ? `<button type="button" id="btn-set-self">This is Me</button>`
                : ""
            }
            <button type="button" id="btn-save">Save changes</button>
            <button type="button" id="btn-center">Center</button>
            <button type="button" id="btn-delete" class="danger">Delete</button>
          </div>
          <div class="edit-status" id="edit-status"></div>
        </div>`,
        `<h3>Connections (${data.neighbors.length})</h3>`,
        `<ul class="neighbors">${data.neighbors
          .slice(0, 40)
          .map(
            (n) =>
              `<li data-id="${escapeHtml(n.id)}"><span class="pred">${
                n.direction === "out" ? "→" : "←"
              } ${escapeHtml(n.predicate)}</span><span class="dir">${escapeHtml(
                n.type,
              )}</span><span class="n-label">${escapeHtml(n.label)}</span></li>`,
          )
          .join("")}</ul>`,
      ].join("");
      document.getElementById("btn-collect")?.addEventListener("click", () => {
        toggleCollectionNode(id);
        selectNode(id);
      });
      document.getElementById("btn-talk")?.addEventListener("click", () => {
        talkAboutNode(id, name);
      });
      document.getElementById("btn-center")?.addEventListener("click", () => {
        const node = state.nodes.find((n) => n.id === id);
        if (!node) return;
        state.transform.k = 1.8;
        state.transform.x = window.innerWidth / 2 - node.x * state.transform.k;
        state.transform.y = window.innerHeight / 2 - node.y * state.transform.k;
        draw();
      });
      document.getElementById("btn-connections")?.addEventListener("click", () => {
        if (state.egoId === id) {
          state.egoId = null;
        } else {
          state.egoId = id;
          state.focusId = id;
        }
        render();
        requestAnimationFrame(() => {
          const node = state.nodes.find((n) => n.id === id);
          if (!node) return;
          state.transform.k = 1.6;
          state.transform.x = window.innerWidth / 2 - node.x * state.transform.k;
          state.transform.y = window.innerHeight / 2 - node.y * state.transform.k;
          draw();
        });
        // Refresh the panel so the button label toggles
        selectNode(id);
      });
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
          const res = await fetch(apiUrl("/memory/graph/node/set-self"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            const hint =
              res.status === 404
                ? " API missing — restart the desktop server (pnpm desktop), then try again."
                : "";
            throw new Error((data.message || data.error || `Failed (${res.status})`) + hint);
          }
          await load(state.types.has("Artifact"), true);
          await selectNode(data.selfId || id);
          const st = document.getElementById("edit-status");
          if (st) {
            st.className = "edit-status ok";
            st.textContent = `You’re ${data.selfName || label}. Migrated ${data.migratedAssertions ?? 0} link(s).`;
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
        const ok = window.confirm(
          `Delete “${label}” permanently from memory?\n\nThis cannot be undone.`,
        );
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
            const hint =
              delRes.status === 404
                ? " Delete API missing — restart the desktop server (pnpm desktop), then try again."
                : "";
            throw new Error(
              (delData.message || delData.error || `Delete failed (${delRes.status})`) + hint,
            );
          }
          state.focusId = null;
          state.egoId = null;
          closeDetail();
          // Reload from disk so we don't keep ghost nodes from a stale in-memory graph.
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
        if (!nameInput || (!textInput && !state.activeNote)) return;
        const nextName = nameInput.value.trim();
        const nextText = textInput ? textInput.value.trim() : undefined;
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
          const body = { id, name: nextName };
          if (nextText != null) body.text = nextText;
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
              n.searchText = `${nextName} ${nextText || ""} ${nextEmail || ""} ${nextTel || ""}`.trim();
            }
          }
          const simNode = state.nodes.find((x) => x.id === id);
          if (simNode) simNode.label = nextName;
          state.focusId = id;
          draw();
          await selectNode(id);
        } catch (err) {
          if (status) {
            status.className = "edit-status err";
            status.textContent = err.message || String(err);
          }
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
      });
      elDetailBody.querySelectorAll(".neighbors li").forEach((li) => {
        li.addEventListener("click", () => selectNode(li.getAttribute("data-id")));
      });
      document.getElementById("btn-copy-details")?.addEventListener("click", () => {
        if (state.activeNote) {
          copyPlainText(
            notePlainText(state.activeNote, state.noteView === "expanded"),
            document.getElementById("btn-copy-details"),
          );
          return;
        }
        copyFieldText(document.getElementById("edit-text"), document.getElementById("btn-copy-details"));
      });
      document.getElementById("btn-download-details")?.addEventListener("click", () => {
        if (state.activeNote) {
          downloadTextFile(
            notePlainText(state.activeNote, state.noteView === "expanded"),
            txtFilename(name),
          );
          return;
        }
        downloadFieldText(document.getElementById("edit-text"));
      });
      document.getElementById("btn-brief-me")?.addEventListener("click", () => {
        playNoteBrief(state.activeNote);
      });
      if (note) bindNoteSummaryTabs(note);
      document.getElementById("btn-expand-details")?.addEventListener("click", () => {
        if (state.activeNote) {
          expandAudioNote(state.activeNote);
          return;
        }
        openDetailOverlay(name);
      });
      document.getElementById("detail-photo")?.addEventListener("click", () => {
        openDetailOverlay(name);
      });
      document.getElementById("detail-photo")?.addEventListener("error", (e) => {
        e.target.closest(".detail-photo")?.classList.add("missing");
      });
      fillTextFilePreview();
      const editText = document.getElementById("edit-text");
      editText?.addEventListener("input", () => {
        if (elOverlay?.classList.contains("open") && elOverlayText && editText) {
          elOverlayText.value = editText.value;
        }
      });
      if (elOverlay?.classList.contains("open")) {
        syncDetailOverlay(name);
      }
    } catch (e) {
      elDetail.classList.remove("note-open");
      elDetailBody.innerHTML = `<p class="meta">${escapeHtml(e.message || String(e))}</p>`;
    }
  }

  const elOverlay = document.getElementById("detail-overlay");
  const elOverlayPanel = elOverlay?.querySelector(".detail-overlay-panel");
  const elOverlayName = document.getElementById("detail-overlay-name");
  const elOverlayText = document.getElementById("detail-overlay-text");
  const elOverlayNote = document.getElementById("detail-overlay-note");
  const elOverlayPhoto = document.getElementById("detail-overlay-photo");
  const elOverlayImg = document.getElementById("detail-overlay-img");
  const elOverlayFile = document.getElementById("detail-overlay-file");
  const elOverlaySave = document.getElementById("detail-overlay-save");

  async function copyPlainText(text, btn) {
    if (!text || !btn) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
    }
    const previous = btn.textContent;
    btn.textContent = copied ? "Copied" : "Copy failed";
    window.setTimeout(() => {
      if (btn.isConnected) btn.textContent = previous;
    }, 1400);
  }

  function fillNoteOverlay(note, view) {
    if (!note || !elOverlayNote) return;
    state.activeNote = note;
    state.noteView = view === "expanded" && noteHasExpanded(note) ? "expanded" : "brief";
    const expanded = state.noteView === "expanded";
    elOverlayNote.hidden = false;
    elOverlayNote.innerHTML = renderNoteBoxes(note, {
      expanded,
      wide: true,
      transcript: true,
      tabsId: "overlay-summary-tabs",
    });
    elOverlayNote.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => fillNoteOverlay(note, btn.getAttribute("data-view")));
    });
    if (elOverlayText) elOverlayText.value = notePlainText(note, expanded);
    elOverlayPanel?.classList.add("note-open");
    if (elOverlayPhoto) elOverlayPhoto.hidden = true;
    if (elOverlayFile) {
      elOverlayFile.innerHTML = "";
      elOverlayFile.hidden = true;
    }
    if (elOverlaySave) elOverlaySave.hidden = true;
    if (elOverlayName) elOverlayName.textContent = note.title || "";
    const title = document.getElementById("detail-overlay-title");
    if (title) title.textContent = "Audio note";
  }

  function openNoteOverlay(note, view) {
    if (!elOverlay || !note) return;
    fillNoteOverlay(note, view);
    elOverlay.hidden = false;
    requestAnimationFrame(() => {
      elOverlay.classList.add("open");
    });
  }

  async function expandAudioNote(note) {
    if (!note) return;
    if (noteHasExpanded(note)) {
      openNoteOverlay(note, "expanded");
      return;
    }
    openNoteOverlay(note, "brief");
    const status = document.createElement("p");
    status.className = "note-status";
    status.id = "note-expand-status";
    status.textContent = "Writing a longer summary…";
    elOverlayNote?.prepend(status);
    try {
      const res = await fetch(apiUrl(`/notes/${encodeURIComponent(note.id)}/expand-details`), {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || "Expand failed");
      const next = noteFromApi(data.note) || note;
      state.activeNote = next;
      fillNoteOverlay(next, "expanded");
    } catch (err) {
      const live = document.getElementById("note-expand-status");
      if (live) {
        live.classList.add("err");
        live.textContent = err.message || String(err);
      }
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

  function safeFilename(name, ext) {
    const base = String(name || "memory")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const stem = base || "memory";
    const suffix = ext.startsWith(".") ? ext : `.${ext}`;
    return stem.toLowerCase().endsWith(suffix) ? stem : `${stem}${suffix}`;
  }

  function txtFilename(name) {
    return safeFilename(name, ".txt");
  }

  async function downloadTextFile(text, suggestedName, mimeType) {
    if (!text) return;
    const mime = mimeType || "text/plain;charset=utf-8";
    if (typeof window.showSaveFilePicker === "function") {
      try {
        const ext = suggestedName.includes(".") ? `.${suggestedName.split(".").pop()}` : ".txt";
        const handle = await window.showSaveFilePicker({
          suggestedName,
          types: [{ description: "Text file", accept: { [mime.split(";")[0]]: [ext] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = suggestedName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function requestTalk(name) {
    const payload = { channel: "alfred.shell", type: "talk-focus", name: name || "this memory" };
    if (window.parent !== window && typeof window.alfredRequestShellNavigate === "function") {
      window.alfredRequestShellNavigate("voice");
      window.parent.postMessage(payload, window.location.origin);
      return;
    }
    location.href = apiUrl("/#voice");
  }

  async function talkAboutNode(id, name) {
    const status = document.getElementById("edit-status") || document.getElementById("report-status");
    const btn = document.getElementById("btn-talk") || document.getElementById("report-talk");
    if (btn) btn.disabled = true;
    if (status) {
      status.classList.remove("err", "ok");
      status.textContent = "Opening Talk…";
    }
    try {
      const res = await fetch(apiUrl("/memory/graph/talk"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const hint =
          res.status === 404
            ? " API missing — restart the desktop server, then try again."
            : "";
        throw new Error((data.message || data.error || "Could not open Talk") + hint);
      }
      requestTalk(data.name || name);
    } catch (err) {
      if (status) {
        status.classList.add("err");
        status.textContent = err.message || String(err);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function downloadFieldText(field) {
    const text = field?.value || "";
    if (!text) return;
    await downloadTextFile(
      text,
      txtFilename(document.getElementById("detail-title")?.textContent),
    );
  }

  function syncDetailOverlay(title) {
    if (state.activeNote && elOverlayNote && !elOverlayNote.hidden) return;
    const editText = document.getElementById("edit-text");
    if (elOverlayName) elOverlayName.textContent = title || document.getElementById("detail-title")?.textContent || "";
    if (elOverlayText && editText) elOverlayText.value = editText.value;
    const photo = document.getElementById("detail-photo");
    if (elOverlayPhoto && elOverlayImg) {
      if (photo?.src && !photo.closest(".detail-photo")?.classList.contains("missing")) {
        elOverlayImg.src = photo.src;
        elOverlayImg.alt = photo.alt || "";
        elOverlayPhoto.hidden = false;
      } else {
        elOverlayImg.removeAttribute("src");
        elOverlayPhoto.hidden = true;
      }
    }
    if (elOverlayFile) {
      const frame = document.getElementById("detail-file");
      const pre = document.getElementById("detail-file-text");
      if (frame?.src) {
        elOverlayFile.innerHTML = `<iframe src="${escapeHtml(frame.src)}" title="${escapeHtml(frame.title || "original file")}"></iframe>`;
        elOverlayFile.hidden = false;
      } else if (pre) {
        elOverlayFile.innerHTML = `<pre>${escapeHtml(pre.textContent || "")}</pre>`;
        elOverlayFile.hidden = false;
      } else {
        elOverlayFile.innerHTML = "";
        elOverlayFile.hidden = true;
      }
    }
  }

  function openDetailOverlay(title) {
    if (!elOverlay) return;
    if (elOverlayNote) {
      elOverlayNote.hidden = true;
      elOverlayNote.innerHTML = "";
    }
    elOverlayPanel?.classList.remove("note-open");
    if (elOverlaySave) elOverlaySave.hidden = false;
    const heading = document.getElementById("detail-overlay-title");
    if (heading) heading.textContent = "Details";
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
    if (elOverlayText && editText && !state.activeNote) editText.value = elOverlayText.value;
    if (elOverlayNote) {
      elOverlayNote.hidden = true;
      elOverlayNote.innerHTML = "";
    }
    elOverlayPanel?.classList.remove("note-open");
    if (elOverlaySave) elOverlaySave.hidden = false;
    elOverlay.classList.remove("open");
    elOverlay.hidden = true;
  }

  function closeDetail() {
    closeDetailOverlay();
    elDetail.classList.remove("open", "note-open");
    state.activeNote = null;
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
    state.loadStats =
      `${s.nodes} nodes · ${s.links} links\n` +
      `${s.packagesOnDisk} packages on disk · ${s.recordsIndexed} indexed` +
      (s.rebuilt ? " · rebuilt" : "") +
      `\n${data.root}`;
    elStats.textContent = state.loadStats;
    if (elEmptyDiag) {
      const sampleTypes = [...new Set((data.nodes || []).slice(0, 40).map((n) => n.type))].join(
        ", ",
      );
      elEmptyDiag.textContent = `root: ${data.root}\npackagesOnDisk: ${s.packagesOnDisk}\nrecordsIndexed: ${s.recordsIndexed}\nnodes: ${s.nodes}\nsampleTypes: ${sampleTypes || "(none)"}`;
    }
    render();
    openLinkedNode();
  }

  function linkedNodeId() {
    try {
      return new URLSearchParams(location.search).get("node")?.trim() || "";
    } catch {
      return "";
    }
  }

  function centerNode(id) {
    const node = state.nodes.find((n) => n.id === id);
    if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) return false;
    state.transform.k = 1.8;
    state.transform.x = window.innerWidth / 2 - node.x * state.transform.k;
    state.transform.y = window.innerHeight / 2 - node.y * state.transform.k;
    draw();
    return true;
  }

  function openLinkedNode() {
    const id = linkedNodeId();
    if (!id) return;
    selectNode(id);
    if (!centerNode(id)) window.setTimeout(() => centerNode(id), 700);
  }

  // Pointer interactions
  canvas.addEventListener("pointerdown", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTest(sx, sy);
    if (hit) {
      state.dragging = hit;
      canvas.setPointerCapture(e.pointerId);
      if (state.sim) state.sim.alpha = Math.max(state.sim.alpha, 0.3);
      if (!state.raf) state.raf = requestAnimationFrame(loop);
    } else {
      state.panning = {
        x: e.clientX,
        y: e.clientY,
        tx: state.transform.x,
        ty: state.transform.y,
      };
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (state.dragging) {
      const p = screenToWorld(sx, sy);
      state.dragging.x = p.x;
      state.dragging.y = p.y;
      state.dragging.vx = 0;
      state.dragging.vy = 0;
      draw();
    } else if (state.panning) {
      state.transform.x = state.panning.tx + (e.clientX - state.panning.x);
      state.transform.y = state.panning.ty + (e.clientY - state.panning.y);
      draw();
    } else {
      const hit = hitTest(sx, sy);
      const nextId = hit?.id || null;
      canvas.style.cursor = hit ? "pointer" : "grab";
      if (nextId !== state.hoverId) {
        state.hoverId = nextId;
        draw();
      }
    }
  });

  canvas.addEventListener("pointerleave", () => {
    if (!state.hoverId) return;
    state.hoverId = null;
    canvas.style.cursor = "grab";
    draw();
  });

  canvas.addEventListener("pointerup", (e) => {
    const wasDrag = state.dragging;
    const pan = state.panning;
    state.dragging = null;
    state.panning = null;
    if (wasDrag && pan == null) {
      // treat as click if little movement — always select on pointerup from node
      selectNode(wasDrag.id);
    }
  });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const before = screenToWorld(sx, sy);
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      state.transform.k = Math.min(4, Math.max(0.25, state.transform.k * factor));
      state.transform.x = sx - before.x * state.transform.k;
      state.transform.y = sy - before.y * state.transform.k;
      draw();
    },
    { passive: false },
  );

  canvas.addEventListener("dblclick", (e) => {
    const rect = canvas.getBoundingClientRect();
    const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!hit) return;
    state.transform.k = 2;
    state.transform.x = window.innerWidth / 2 - hit.x * state.transform.k;
    state.transform.y = window.innerHeight / 2 - hit.y * state.transform.k;
    draw();
  });

  document.getElementById("filters").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-type]");
    if (!btn) return;
    const t = btn.getAttribute("data-type");
    if (state.types.has(t)) state.types.delete(t);
    else state.types.add(t);
    btn.classList.toggle("on", state.types.has(t));
    if (t === "Artifact" && state.types.has("Artifact")) {
      load(true, false).catch((err) => {
        elStats.textContent = err.message;
      });
    } else {
      render();
    }
  });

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
    render();
  });
  document.querySelectorAll("#obs-filters button").forEach((btn) => {
    btn.classList.toggle("on", state.observationKinds.has(btn.getAttribute("data-obs")));
  });

  let searchTimer;
  function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = elQ.value;
      state.queryB = elQ2?.value || "";
      state.queryDate = elQDate?.value || "";
      state.queryAddedFrom = elQAddedFrom?.value || "";
      state.queryAddedTo = elQAddedTo?.value || "";
      syncAddedModes();
      render();
    }, 160);
  }
  elQ.addEventListener("input", onSearchInput);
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
    render();
  });

  const elReportOverlay = document.getElementById("report-overlay");
  const elReportScope = document.getElementById("report-scope");
  const elReportCompose = document.getElementById("report-compose");
  const elReportPrompt = document.getElementById("report-prompt");
  const elReportStatus = document.getElementById("report-status");
  const elReportResult = document.getElementById("report-result");
  const elReportBody = document.getElementById("report-body");
  const elReportGenerate = document.getElementById("report-generate");
  let lastReport = null;

  function reportScopeText() {
    const n = state.nodes.length;
    const bits = [];
    if (state.egoId) bits.push("connections view");
    if (state.query.trim()) bits.push(`from “${state.query.trim()}”`);
    if (state.queryB.trim()) bits.push(`to “${state.queryB.trim()}”`);
    if (state.queryDate.trim()) bits.push(`date “${state.queryDate.trim()}”`);
    const addedLabel = addedRangeLabel(resolveAddedRange());
    if (addedLabel) bits.push(`added ${addedLabel}`);
    const lens = bits.length ? bits.join(" · ") : "the current graph view";
    return `${n} memor${n === 1 ? "y" : "ies"} currently shown (${lens}). All of them will be used.`;
  }

  function openReportOverlay() {
    if (!elReportOverlay) return;
    lastReport = null;
    if (elReportCompose) elReportCompose.hidden = false;
    if (elReportResult) elReportResult.hidden = true;
    if (elReportBody) elReportBody.textContent = "";
    if (elReportStatus) {
      elReportStatus.textContent = "";
      elReportStatus.classList.remove("err");
    }
    if (elReportScope) elReportScope.textContent = reportScopeText();
    elReportOverlay.hidden = false;
    requestAnimationFrame(() => {
      elReportOverlay.classList.add("open");
      elReportPrompt?.focus();
    });
  }

  function closeReportOverlay() {
    if (!elReportOverlay) return;
    elReportOverlay.classList.remove("open");
    elReportOverlay.hidden = true;
  }

  function showReportResult(data) {
    lastReport = data;
    if (elReportCompose) elReportCompose.hidden = true;
    if (elReportResult) elReportResult.hidden = false;
    if (elReportBody) elReportBody.textContent = data.markdown || "";
    const title = document.getElementById("report-overlay-title");
    if (title) title.textContent = data.title || "Report from this view";
    if (elReportScope) {
      const extra = data.truncated
        ? ` Used ${data.usedCount} of ${data.requestedCount} memories.`
        : ` Linked ${data.linkedCount} memories.`;
      elReportScope.textContent = reportScopeText() + extra;
    }
  }

  async function generateGraphReport() {
    const nodeIds = state.nodes.map((n) => n.id).filter(Boolean);
    if (!nodeIds.length) {
      if (elReportStatus) {
        elReportStatus.classList.add("err");
        elReportStatus.textContent = "No memories are shown in this view.";
      }
      return;
    }
    const prompt = elReportPrompt?.value || "";
    if (elReportGenerate) elReportGenerate.disabled = true;
    if (elReportStatus) {
      elReportStatus.classList.remove("err");
      elReportStatus.textContent = "Generating…";
    }
    showJobProgress("Graph report");
    try {
      const res = await fetch(apiUrl("/memory/graph/report"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({
          nodeIds,
          prompt,
          view: {
            from: state.query.trim(),
            to: state.queryB.trim(),
            date: state.queryDate.trim(),
            added: addedRangeLabel(resolveAddedRange()),
            addedFrom: resolveAddedRange()?.start || "",
            addedTo: resolveAddedRange()?.end || "",
          },
        }),
      });
      const data = await readSseJob(res, setJobProgress, "Report failed");
      setJobProgress({ label: "Done", percent: 100, current: 1, total: 1 });
      showReportResult(data);
      hideJobProgress();
    } catch (err) {
      const message = err.message || String(err);
      if (elReportStatus) {
        elReportStatus.classList.add("err");
        elReportStatus.textContent = message;
      }
      failJobProgress(message);
    } finally {
      if (elReportGenerate) elReportGenerate.disabled = false;
    }
  }

  document.getElementById("btn-report")?.addEventListener("click", () => {
    const title = document.getElementById("report-overlay-title");
    if (title) title.textContent = "Report from this view";
    openReportOverlay();
  });
  document.getElementById("report-overlay-close")?.addEventListener("click", closeReportOverlay);
  document.getElementById("report-cancel")?.addEventListener("click", closeReportOverlay);
  elReportGenerate?.addEventListener("click", () => {
    generateGraphReport();
  });
  document.getElementById("report-again")?.addEventListener("click", () => {
    const title = document.getElementById("report-overlay-title");
    if (title) title.textContent = "Report from this view";
    if (elReportCompose) elReportCompose.hidden = false;
    if (elReportResult) elReportResult.hidden = true;
    if (elReportStatus) {
      elReportStatus.textContent = "";
      elReportStatus.classList.remove("err");
    }
    if (elReportScope) elReportScope.textContent = reportScopeText();
    elReportPrompt?.focus();
  });
  document.getElementById("report-copy")?.addEventListener("click", () => {
    const text = lastReport?.markdown || elReportBody?.textContent || "";
    if (!text) return;
    const fake = { value: text };
    copyFieldText(fake, document.getElementById("report-copy"));
  });
  document.getElementById("report-download")?.addEventListener("click", () => {
    const text = lastReport?.markdown || elReportBody?.textContent || "";
    const name = lastReport?.filename || safeFilename(lastReport?.title || "graph-report", ".md");
    downloadTextFile(text, name, "text/markdown;charset=utf-8");
  });
  document.getElementById("report-talk")?.addEventListener("click", () => {
    const id = lastReport?.did;
    if (!id) return;
    talkAboutNode(id, lastReport?.title);
  });
  document.getElementById("report-open")?.addEventListener("click", async () => {
    const id = lastReport?.did;
    if (!id) return;
    closeReportOverlay();
    try {
      await load(state.types.has("Artifact"), false);
      selectNode(id);
      window.setTimeout(() => centerNode(id), 400);
    } catch (err) {
      elStats.textContent = err.message || String(err);
    }
  });
  elReportOverlay?.addEventListener("click", (e) => {
    if (e.target === elReportOverlay) closeReportOverlay();
  });

  const elPublishOverlay = document.getElementById("publish-overlay");
  const elPublishScope = document.getElementById("publish-scope");
  const elPublishCompose = document.getElementById("publish-compose");
  const elPublishResult = document.getElementById("publish-result");
  const elPublishName = document.getElementById("publish-name");
  const elPublishDescription = document.getElementById("publish-description");
  const elPublishStatus = document.getElementById("publish-status");
  const elPublishUrl = document.getElementById("publish-url");
  const elPublishConfirm = document.getElementById("publish-confirm");

  function closePublishOverlay() {
    if (!elPublishOverlay) return;
    elPublishOverlay.classList.remove("open");
    elPublishOverlay.hidden = true;
  }

  function openPublishOverlay() {
    if (!elPublishOverlay || !state.collecting || !state.collectionIds.size) return;
    if ((state.collectMode === "add" || state.collectMode === "edit") && !state.editingSlug) return;
    state.lastPublished = null;
    if (elPublishCompose) elPublishCompose.hidden = false;
    if (elPublishResult) elPublishResult.hidden = true;
    if (elPublishStatus) {
      elPublishStatus.textContent = "";
      elPublishStatus.classList.remove("err");
    }
    const existingWrap = document.getElementById("publish-existing");
    const newFields = document.getElementById("publish-new-fields");
    const title = document.getElementById("publish-overlay-title");
    const mode = state.collectMode || "new";
    if (existingWrap) existingWrap.hidden = mode === "new";
    if (newFields) newFields.hidden = mode === "add";
    if (title) {
      title.textContent =
        mode === "add" ? "Add to collection" : mode === "edit" ? "Save collection" : "Publish collection";
    }
    if (elPublishConfirm) {
      elPublishConfirm.textContent = mode === "add" ? "Add" : mode === "edit" ? "Save" : "Publish";
    }
    fillCollectionSelects(state.editingSlug);
    if (mode === "new" && elPublishName && !elPublishName.value) elPublishName.value = "";
    if (elPublishScope) {
      const n = state.collectionIds.size;
      const chosen = collectionBySlug(state.editingSlug);
      if (mode === "add") {
        elPublishScope.textContent = `${n} memor${n === 1 ? "y" : "ies"} will be added${chosen ? ` to ${chosen.name}` : ""}. Anyone with the link can read them.${n > 20 ? " Large adds can take a minute." : ""}`;
      } else if (mode === "edit") {
        elPublishScope.textContent = `${chosen ? `${chosen.name} will be updated with` : "Save"} ${n} memor${n === 1 ? "y" : "ies"}. Anyone with the link can read them.`;
      } else {
        elPublishScope.textContent = `${n} memor${n === 1 ? "y" : "ies"} will be published. Anyone with the link can read them.`;
      }
    }
    elPublishOverlay.hidden = false;
    requestAnimationFrame(() => {
      elPublishOverlay.classList.add("open");
      if (mode === "add") document.getElementById("publish-collection")?.focus();
      else elPublishName?.focus();
    });
  }

  function showPublishResult(collection) {
    state.lastPublished = collection;
    if (elPublishCompose) elPublishCompose.hidden = true;
    if (elPublishResult) elPublishResult.hidden = false;
    const publicUrl = collection.publicUrl || collection.localUrl;
    const localUrl = collection.localUrl;
    if (elPublishUrl) {
      const verb =
        state.collectMode === "add" ? "Added to" : state.collectMode === "edit" ? "Updated" : "Published as";
      elPublishUrl.innerHTML = `${verb} <strong>${escapeHtml(collection.name)}</strong>.<br><a href="${escapeHtml(localUrl)}" target="_blank" rel="noreferrer">${escapeHtml(publicUrl)}</a><br><span class="meta">On this machine: ${escapeHtml(localUrl)}</span>`;
    }
    const title = document.getElementById("publish-overlay-title");
    if (title) title.textContent = collection.name || "Published";
  }

  async function publishCollection() {
    const nodeIds = [...state.collectionIds];
    const name = elPublishName?.value || "";
    const description = elPublishDescription?.value || "";
    const overlaySlug = document.getElementById("publish-collection")?.value || "";
    const slug = overlaySlug || state.editingSlug || "";
    const mode = state.collectMode || "new";
    if (elPublishConfirm) elPublishConfirm.disabled = true;
    if (elPublishStatus) {
      elPublishStatus.classList.remove("err");
      elPublishStatus.textContent =
        mode === "add" ? "Adding…" : mode === "edit" ? "Saving…" : "Publishing…";
    }
    try {
      let res;
      if (mode === "add") {
        if (!slug) throw new Error("Choose a collection");
        res = await fetch(apiUrl(`/memory/graph/collections/${encodeURIComponent(slug)}/nodes`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeIds }),
        });
      } else if (mode === "edit") {
        if (!slug) throw new Error("Choose a collection");
        res = await fetch(apiUrl(`/memory/graph/collections/${encodeURIComponent(slug)}`), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, description, nodeIds }),
        });
      } else {
        res = await fetch(apiUrl("/memory/graph/collections"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, description, nodeIds }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Save failed");
      showPublishResult(data.collection);
      loadCollections().catch(() => {});
    } catch (err) {
      if (elPublishStatus) {
        elPublishStatus.classList.add("err");
        elPublishStatus.textContent = err.message || String(err);
      }
    } finally {
      if (elPublishConfirm) elPublishConfirm.disabled = false;
    }
  }

  document.getElementById("btn-new-collection")?.addEventListener("click", () => {
    void startCollectMode("new");
  });
  document.getElementById("btn-add-to-collection")?.addEventListener("click", () => {
    void startCollectMode("add");
  });
  document.getElementById("btn-edit-collection")?.addEventListener("click", () => {
    void startCollectMode("edit");
  });
  document.getElementById("collection-target")?.addEventListener("change", (event) => {
    const slug = event.target.value || "";
    state.editingSlug = slug || null;
    fillCollectionSelects(state.editingSlug);
    if (state.collectMode === "edit" && slug) {
      loadCollectionForEdit(slug).catch((err) => {
        if (elStats) elStats.textContent = err.message || String(err);
      });
    } else {
      updateCollectionBar();
    }
  });
  document.getElementById("publish-collection")?.addEventListener("change", (event) => {
    state.editingSlug = event.target.value || null;
    fillCollectionSelects(state.editingSlug);
    updateCollectionBar();
  });
  document.getElementById("btn-add-shown")?.addEventListener("click", () => {
    addShownToCollection();
  });
  document.getElementById("btn-remove-selected")?.addEventListener("click", () => {
    removeSelectedFromCollection();
  });
  document.getElementById("btn-clear-selection")?.addEventListener("click", () => {
    clearCollectionSelection();
  });
  document.getElementById("btn-delete-collection")?.addEventListener("click", () => {
    deleteChosenCollection().catch((err) => {
      if (elStats) elStats.textContent = err.message || String(err);
    });
  });
  document.getElementById("btn-publish")?.addEventListener("click", () => {
    openPublishOverlay();
  });
  document.getElementById("publish-confirm")?.addEventListener("click", () => {
    publishCollection();
  });
  document.getElementById("publish-cancel")?.addEventListener("click", closePublishOverlay);
  document.getElementById("publish-overlay-close")?.addEventListener("click", closePublishOverlay);
  document.getElementById("publish-done")?.addEventListener("click", () => {
    closePublishOverlay();
    setCollecting(false);
  });
  document.getElementById("publish-open")?.addEventListener("click", () => {
    const url = state.lastPublished?.localUrl;
    if (url) window.open(url, "_blank", "noreferrer");
  });
  document.getElementById("publish-copy")?.addEventListener("click", () => {
    const url = state.lastPublished?.publicUrl || state.lastPublished?.localUrl || "";
    if (!url) return;
    copyFieldText({ value: url }, document.getElementById("publish-copy"));
  });
  elPublishOverlay?.addEventListener("click", (e) => {
    if (e.target === elPublishOverlay) closePublishOverlay();
  });

  document.getElementById("btn-reload").addEventListener("click", () => {
    load(state.types.has("Artifact"), false).catch((err) => {
      elStats.textContent = err.message;
    });
  });
  document.getElementById("btn-rebuild").addEventListener("click", () => {
    load(state.types.has("Artifact"), true).catch((err) => {
      elStats.textContent = err.message;
    });
  });
  const elJob = document.getElementById("job-progress");
  const elJobTitle = document.getElementById("job-progress-title");
  const elJobLabel = document.getElementById("job-progress-label");
  const elJobBar = document.getElementById("job-progress-bar");
  const elJobFill = document.getElementById("job-progress-fill");
  const elJobCount = document.getElementById("job-progress-count");
  const elJobPct = document.getElementById("job-progress-pct");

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
    if (elJobCount) {
      elJobCount.textContent = total > 0 ? `${current} / ${total}` : "";
    }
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

  async function readSseJob(res, onProgress, failLabel) {
    const label = failLabel || "Job failed";
    const ctype = res.headers.get("content-type") || "";
    if (ctype.includes("application/json")) {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const hint =
          res.status === 404
            ? " API missing — restart the desktop server (pnpm desktop), then try again."
            : "";
        throw new Error((data.message || data.error || `${label} (${res.status})`) + hint);
      }
      return data;
    }
    if (!res.body) {
      throw new Error(`${label} (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let result = null;
    let streamError = null;
    const consumeBlock = (chunk) => {
      let event = "message";
      const dataLines = [];
      for (const line of chunk.split("\n")) {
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
      throw new Error(streamError.message || streamError.error || label);
    }
    if (!res.ok && !result) {
      throw new Error(`${label} (${res.status})`);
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
      const data = await readSseJob(res, setJobProgress, "Clean failed");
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
            from: state.query.trim(),
            to: state.queryB.trim(),
            date: state.queryDate.trim(),
            added: typeof addedRangeLabel === "function" ? addedRangeLabel(added) : "",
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
  document.getElementById("btn-reset").addEventListener("click", () => {
    state.focusId = null;
    state.egoId = null;
    state.query = "";
    state.queryB = "";
    state.queryDate = "";
    state.queryAddedFrom = "";
    state.queryAddedTo = "";
    state.addedMode = "day";
    state.bridge = null;
    state.matchA = new Set();
    state.matchB = new Set();
    state.matchDate = new Set();
    state.matchAdded = 0;
    elQ.value = "";
    if (elQ2) elQ2.value = "";
    if (elQDate) elQDate.value = "";
    if (elQAddedFrom) elQAddedFrom.value = "";
    if (elQAddedTo) elQAddedTo.value = "";
    syncAddedModes();
    updateBridgeHint();
    updateDateHint();
    updateAddedHint();
    closeDetail();
    state.transform = { x: 0, y: 0, k: 1 };
    render();
  });
  document.getElementById("btn-ingest").addEventListener("click", () => {
    if (window.parent !== window && typeof window.alfredRequestShellNavigate === "function") {
      window.alfredRequestShellNavigate("ingest");
      return;
    }
    location.href = apiUrl("/memory/ingest");
  });
  document.getElementById("detail-close").addEventListener("click", () => {
    state.focusId = null;
    closeDetail();
    draw();
  });
  elOverlayText?.addEventListener("input", () => {
    const editText = document.getElementById("edit-text");
    if (editText) editText.value = elOverlayText.value;
  });
  document.getElementById("detail-overlay-close")?.addEventListener("click", closeDetailOverlay);
  document.getElementById("detail-overlay-done")?.addEventListener("click", closeDetailOverlay);
  document.getElementById("detail-overlay-copy")?.addEventListener("click", () => {
    if (state.activeNote && elOverlayNote && !elOverlayNote.hidden) {
      copyPlainText(
        notePlainText(state.activeNote, state.noteView === "expanded"),
        document.getElementById("detail-overlay-copy"),
      );
      return;
    }
    copyFieldText(elOverlayText, document.getElementById("detail-overlay-copy"));
  });
  document.getElementById("detail-overlay-download")?.addEventListener("click", () => {
    if (state.activeNote && elOverlayNote && !elOverlayNote.hidden) {
      downloadTextFile(
        notePlainText(state.activeNote, state.noteView === "expanded"),
        txtFilename(state.activeNote.title),
      );
      return;
    }
    downloadFieldText(elOverlayText);
  });
  document.getElementById("detail-overlay-save")?.addEventListener("click", () => {
    if (state.activeNote && elOverlayNote && !elOverlayNote.hidden) return;
    const editText = document.getElementById("edit-text");
    if (elOverlayText && editText) editText.value = elOverlayText.value;
    document.getElementById("btn-save")?.click();
  });
  elOverlay?.addEventListener("click", (e) => {
    if (e.target === elOverlay) closeDetailOverlay();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (elReportOverlay?.classList.contains("open")) {
      e.preventDefault();
      closeReportOverlay();
      return;
    }
    if (elOverlay?.classList.contains("open")) {
      e.preventDefault();
      closeDetailOverlay();
    }
  });

  window.addEventListener("resize", resize);
  resize();

  load(false, false).catch((err) => {
    elStats.textContent = err.message;
    setEmpty(true, "Failed to load graph data", escapeHtml(err.message || String(err)));
  });
})();
