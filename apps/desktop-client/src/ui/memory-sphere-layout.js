/**
 * Nested-sphere layout for the 3D memory graph.
 *
 * Three shells share one center. The most connected nodes sit on the outer
 * shell, the least connected on the inner shell. On each shell, tightly
 * linked nodes form a compact cluster, and those clusters are spaced evenly
 * so most of the shell is empty. Same-shell links are great-circle arcs on
 * that shell. Links between shells are straight.
 */
(function () {
  const SHELL_RADIUS = [92, 168, 262];
  const LOOSE_BUNDLE = 6;

  function hypot(v) {
    return Math.hypot(v.x, v.y, v.z);
  }

  function scale(v, s) {
    return { x: v.x * s, y: v.y * s, z: v.z * s };
  }

  function add(a, b) {
    return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
  }

  function dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  }

  function cross(a, b) {
    return {
      x: a.y * b.z - a.z * b.y,
      y: a.z * b.x - a.x * b.z,
      z: a.x * b.y - a.y * b.x,
    };
  }

  function norm(v) {
    const len = hypot(v) || 1;
    return { x: v.x / len, y: v.y / len, z: v.z / len };
  }

  function endId(end) {
    if (end == null) return "";
    return typeof end === "object" ? String(end.id || "") : String(end);
  }

  function degreesFromLinks(ids, links) {
    const deg = new Map(ids.map((id) => [id, 0]));
    for (const link of links) {
      const source = endId(link.source);
      const target = endId(link.target);
      if (!deg.has(source) || !deg.has(target) || source === target) continue;
      deg.set(source, (deg.get(source) || 0) + 1);
      deg.set(target, (deg.get(target) || 0) + 1);
    }
    return deg;
  }

  /** 2 = outer (most connected), 1 = middle, 0 = inner (least connected). */
  function assignShells(ranked) {
    const shellOf = new Map();
    const count = ranked.length;
    if (count === 1) {
      shellOf.set(ranked[0].id, 2);
      return shellOf;
    }
    if (count === 2) {
      shellOf.set(ranked[0].id, 2);
      shellOf.set(ranked[1].id, 1);
      return shellOf;
    }
    const outerCount = Math.ceil(count / 3);
    const midCount = Math.ceil((count - outerCount) / 2);
    ranked.forEach((node, index) => {
      const shell = index < outerCount ? 2 : index < outerCount + midCount ? 1 : 0;
      shellOf.set(node.id, shell);
    });
    return shellOf;
  }

  function undirectedPairs(ids, links) {
    const allow = new Set(ids);
    const seen = new Set();
    const pairs = [];
    for (const link of links) {
      const source = endId(link.source);
      const target = endId(link.target);
      if (!allow.has(source) || !allow.has(target) || source === target) continue;
      const key = source < target ? `${source}\0${target}` : `${target}\0${source}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push([source, target]);
    }
    return pairs;
  }

  /**
   * A bond is an edge inside a triangle, or a small pair whose whole
   * neighborhood is that edge. A single bridge between two hubs is not a bond,
   * so those hubs stay in separate clusters.
   */
  function clusterIds(ids, links, degreeOf) {
    const idList = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const adj = new Map(idList.map((id) => [id, new Set()]));
    for (const [source, target] of undirectedPairs(idList, links)) {
      adj.get(source).add(target);
      adj.get(target).add(source);
    }
    const parent = new Map(idList.map((id) => [id, id]));
    function find(id) {
      let cursor = id;
      while (parent.get(cursor) !== cursor) cursor = parent.get(cursor);
      let step = id;
      while (parent.get(step) !== cursor) {
        const next = parent.get(step);
        parent.set(step, cursor);
        step = next;
      }
      return cursor;
    }
    function unite(a, b) {
      const ra = find(a);
      const rb = find(b);
      if (ra === rb) return;
      parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
    }
    function sharesNeighbor(a, b) {
      const left = adj.get(a);
      const right = adj.get(b);
      const [small, large] = left.size <= right.size ? [left, right] : [right, left];
      for (const other of small) {
        if (other !== a && other !== b && large.has(other)) return true;
      }
      return false;
    }
    for (const [source, target] of undirectedPairs(idList, links)) {
      const smallPair = adj.get(source).size <= 2 && adj.get(target).size <= 2;
      if (sharesNeighbor(source, target) || smallPair) unite(source, target);
    }
    const groups = new Map();
    for (const id of idList) {
      const root = find(id);
      const group = groups.get(root) || [];
      group.push(id);
      groups.set(root, group);
    }
    const tight = [];
    const loose = [];
    for (const group of groups.values()) {
      group.sort((a, b) => (degreeOf(b) - degreeOf(a)) || (a < b ? -1 : a > b ? 1 : 0));
      if (group.length === 1 && degreeOf(group[0]) < 3) loose.push(group[0]);
      else tight.push(group);
    }
    loose.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const bundled = [];
    for (let i = 0; i < loose.length; i += LOOSE_BUNDLE) {
      bundled.push(loose.slice(i, i + LOOSE_BUNDLE));
    }
    const clusters = [...tight, ...bundled];
    clusters.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return clusters;
  }

  function sphereDirection(index, count) {
    if (count <= 1) return { x: 0, y: 1, z: 0 };
    const y = 1 - (2 * (index + 0.5)) / count;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = index * Math.PI * (3 - Math.sqrt(5));
    return { x: Math.cos(theta) * ring, y, z: Math.sin(theta) * ring };
  }

  function clusterSpread(clusterCount, memberCount) {
    const separation = clusterCount <= 1 ? 1.2 : Math.sqrt((4 * Math.PI) / clusterCount);
    const limit = clusterCount <= 1 ? 0.46 : separation * 0.22;
    const wanted = 0.075 * Math.sqrt(Math.max(1, memberCount));
    return Math.max(memberCount <= 1 ? 0 : 0.05, Math.min(limit, wanted));
  }

  function placeCluster(ids, center, radius, spread, degreeOf) {
    const dir = norm(center);
    const helper = Math.abs(dir.y) > 0.85 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const tangent = norm(cross(helper, dir));
    const bitangent = cross(dir, tangent);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const count = ids.length;
    return ids.map((id, index) => {
      const ang = count === 1 ? 0 : spread * Math.sqrt((index + 0.5) / count);
      const az = index * golden;
      const localX = Math.sin(ang) * Math.cos(az);
      const localY = Math.sin(ang) * Math.sin(az);
      const localZ = Math.cos(ang);
      const pointed = add(
        add(scale(tangent, localX), scale(bitangent, localY)),
        scale(dir, localZ),
      );
      const at = scale(norm(pointed), radius);
      return { id, x: at.x, y: at.y, z: at.z, radius, degree: degreeOf(id) };
    });
  }

  function layoutMemorySpheres(nodes, links) {
    const list = (nodes || []).map((node) => ({
      id: String(node.id),
      degree: Number(node.degree) || 0,
    }));
    const ids = list.map((node) => node.id);
    const given = list.some((node) => node.degree > 0);
    const counted = degreesFromLinks(ids, links || []);
    const givenDegree = new Map(list.map((node) => [node.id, node.degree]));
    const degreeOf = (id) => (given ? givenDegree.get(id) || 0 : counted.get(id) || 0);
    const ranked = [...list].sort(
      (a, b) => degreeOf(b.id) - degreeOf(a.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const shellOf = assignShells(ranked);
    const positions = {};
    for (let shell = 0; shell <= 2; shell++) {
      const members = ranked.filter((node) => shellOf.get(node.id) === shell).map((node) => node.id);
      if (!members.length) continue;
      const shellLinks = (links || []).filter((link) => {
        const source = endId(link.source);
        const target = endId(link.target);
        return shellOf.get(source) === shell && shellOf.get(target) === shell;
      });
      const clusters = clusterIds(members, shellLinks, degreeOf);
      const radius = SHELL_RADIUS[shell];
      clusters.forEach((cluster, index) => {
        const spread = clusterSpread(clusters.length, cluster.length);
        for (const placed of placeCluster(cluster, sphereDirection(index, clusters.length), radius, spread, degreeOf)) {
          positions[placed.id] = {
            x: placed.x,
            y: placed.y,
            z: placed.z,
            shell,
            radius,
            cluster: index,
          };
        }
      });
    }
    return { positions, radii: SHELL_RADIUS.slice() };
  }

  /**
   * Same shell: samples of the great-circle arc at that shell's radius.
   * Different shells, or a node dragged off its shell: the straight segment.
   */
  function linkPath(start, end, shellA, shellB) {
    const a = { x: start.x, y: start.y, z: start.z };
    const b = { x: end.x, y: end.y, z: end.z };
    if (shellA == null || shellB == null || shellA !== shellB) return [a, b];
    const ra = hypot(a);
    const rb = hypot(b);
    if (Math.abs(ra - rb) > 18) return [a, b];
    const radius = (ra + rb) / 2;
    if (radius < 1e-3) return [a, b];
    let dirA = norm(a);
    let dirB = norm(b);
    let cos = Math.min(1, Math.max(-1, dot(dirA, dirB)));
    if (cos > 0.9995) return [a, b];
    if (cos < -0.9995) {
      const helper = Math.abs(dirA.y) > 0.85 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      dirB = norm(add(dirB, scale(norm(cross(helper, dirA)), 0.08)));
      cos = Math.min(1, Math.max(-1, dot(dirA, dirB)));
    }
    const omega = Math.acos(cos);
    const steps = Math.max(8, Math.ceil(omega / 0.18));
    const sinOmega = Math.sin(omega) || 1;
    const points = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const s0 = Math.sin((1 - t) * omega) / sinOmega;
      const s1 = Math.sin(t * omega) / sinOmega;
      points.push(scale(add(scale(dirA, s0), scale(dirB, s1)), radius));
    }
    return points;
  }

  const api = { SHELL_RADIUS, layoutMemorySpheres, linkPath };
  globalThis.AlfredSphereLayout = api;
})();
