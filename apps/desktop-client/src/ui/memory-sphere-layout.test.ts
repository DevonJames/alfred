import { createContext, runInContext } from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Spot = {
  x: number;
  y: number;
  z: number;
  shell: number;
  radius: number;
  cluster: number;
};

type LayoutApi = {
  SHELL_RADIUS: number[];
  layoutMemorySpheres: (
    nodes: { id: string; degree?: number }[],
    links: { source: string; target: string }[],
  ) => { positions: Record<string, Spot>; radii: number[] };
  linkPath: (
    start: { x: number; y: number; z: number },
    end: { x: number; y: number; z: number },
    shellA: number | null,
    shellB: number | null,
  ) => { x: number; y: number; z: number }[];
};

function loadLayout(): LayoutApi {
  const sandbox: { AlfredSphereLayout?: LayoutApi } = {};
  createContext(sandbox);
  const file = join(dirname(fileURLToPath(import.meta.url)), "memory-sphere-layout.js");
  runInContext(readFileSync(file, "utf8"), sandbox);
  if (!sandbox.AlfredSphereLayout) throw new Error("layout did not load");
  return sandbox.AlfredSphereLayout;
}

const layout = loadLayout();

function len(v: { x: number; y: number; z: number }) {
  return Math.hypot(v.x, v.y, v.z);
}

function angle(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  const c = (a.x * b.x + a.y * b.y + a.z * b.z) / (len(a) * len(b) || 1);
  return Math.acos(Math.min(1, Math.max(-1, c)));
}

function clique(prefix: string, size: number) {
  const ids = Array.from({ length: size }, (_, i) => `${prefix}${i}`);
  const links: { source: string; target: string }[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) links.push({ source: ids[i]!, target: ids[j]! });
  }
  return { ids, links };
}

describe("nested memory spheres", () => {
  it("puts the most connected nodes on the outer shell and the least connected inside", () => {
    const nodes = [
      { id: "hub", degree: 12 },
      { id: "mid-a", degree: 4 },
      { id: "mid-b", degree: 3 },
      { id: "leaf", degree: 1 },
      { id: "alone", degree: 0 },
      { id: "quiet", degree: 0 },
    ];
    const { positions, radii } = layout.layoutMemorySpheres(nodes, []);
    expect(radii[2]).toBeGreaterThan(radii[1]!);
    expect(radii[1]).toBeGreaterThan(radii[0]!);
    expect(positions.hub?.shell).toBe(2);
    expect(positions.hub?.radius).toBe(radii[2]);
    expect(positions["mid-a"]?.shell).toBe(2);
    expect(positions.leaf?.shell).toBe(1);
    expect(positions.alone?.shell).toBe(0);
    expect(positions.quiet?.shell).toBe(0);
    expect(positions.alone?.radius).toBe(radii[0]);
    for (const spot of Object.values(positions)) {
      expect(len(spot)).toBeCloseTo(spot.radius, 5);
    }
  });

  it("keeps a bridged pair of cliques as separate clusters with a gap between them", () => {
    const left = clique("L", 4);
    const right = clique("R", 4);
    const links = [...left.links, ...right.links, { source: "L0", target: "R0" }];
    const isolates = Array.from({ length: 16 }, (_, i) => ({ id: `i${i}`, degree: 0 }));
    const nodes = [
      ...left.ids.map((id) => ({ id, degree: id === "L0" ? 4 : 3 })),
      ...right.ids.map((id) => ({ id, degree: id === "R0" ? 4 : 3 })),
      ...isolates,
    ];
    const { positions } = layout.layoutMemorySpheres(nodes, links);
    const outer = Object.values(positions).filter((spot) => spot.shell === 2);
    expect(outer).toHaveLength(8);
    const clusters = new Set(outer.map((spot) => spot.cluster));
    expect(clusters.size).toBe(2);
    const groups = [...clusters].map((cluster) => outer.filter((spot) => spot.cluster === cluster));
    const centroid = (group: Spot[]) => {
      const sum = group.reduce((acc, spot) => ({ x: acc.x + spot.x, y: acc.y + spot.y, z: acc.z + spot.z }), {
        x: 0,
        y: 0,
        z: 0,
      });
      return { x: sum.x / group.length, y: sum.y / group.length, z: sum.z / group.length };
    };
    const centers = groups.map(centroid);
    const between = angle(centers[0]!, centers[1]!);
    const reach = groups.map((group, index) =>
      Math.max(...group.map((spot) => angle(spot, centers[index]!))),
    );
    expect(between).toBeGreaterThan(reach[0]! + reach[1]! + 0.2);
  });

  it("spaces several clusters around the shell", () => {
    const groups = ["A", "B", "C", "D"].map((name) => clique(name, 5));
    const links = groups.flatMap((group) => group.links);
    const nodes = [
      ...groups.flatMap((group) => group.ids.map((id) => ({ id, degree: 4 }))),
      ...Array.from({ length: 40 }, (_, i) => ({ id: `z${i}`, degree: 0 })),
    ];
    const { positions } = layout.layoutMemorySpheres(nodes, links);
    const outer = Object.values(positions).filter((spot) => spot.shell === 2);
    expect(outer).toHaveLength(20);
    const byCluster = new Map<number, Spot[]>();
    for (const spot of outer) {
      const list = byCluster.get(spot.cluster) || [];
      list.push(spot);
      byCluster.set(spot.cluster, list);
    }
    expect(byCluster.size).toBe(4);
    const centers = [...byCluster.values()].map((group) => {
      const sum = group.reduce((acc, spot) => ({ x: acc.x + spot.x, y: acc.y + spot.y, z: acc.z + spot.z }), {
        x: 0,
        y: 0,
        z: 0,
      });
      return { x: sum.x / group.length, y: sum.y / group.length, z: sum.z / group.length };
    });
    const nearest: number[] = [];
    for (let i = 0; i < centers.length; i++) {
      let best = Infinity;
      for (let j = 0; j < centers.length; j++) {
        if (i === j) continue;
        best = Math.min(best, angle(centers[i]!, centers[j]!));
      }
      nearest.push(best);
    }
    const min = Math.min(...nearest);
    const max = Math.max(...nearest);
    expect(min).toBeGreaterThan(0.7);
    expect(max / min).toBeLessThan(2.2);
  });

  it("draws a same-shell arc on the sphere and a straight line between shells", () => {
    const radius = layout.SHELL_RADIUS[2]!;
    const arc = layout.linkPath({ x: radius, y: 0, z: 0 }, { x: 0, y: 0, z: radius }, 2, 2);
    expect(arc.length).toBeGreaterThan(2);
    for (const point of arc) expect(len(point)).toBeCloseTo(radius, 4);
    const mid = arc[Math.floor(arc.length / 2)]!;
    const chord = { x: radius / 2, y: 0, z: radius / 2 };
    expect(len(mid)).toBeGreaterThan(len(chord) + 10);

    const inner = layout.SHELL_RADIUS[0]!;
    const straight = layout.linkPath({ x: radius, y: 0, z: 0 }, { x: inner, y: 0, z: 0 }, 2, 0);
    expect(straight).toEqual([
      { x: radius, y: 0, z: 0 },
      { x: inner, y: 0, z: 0 },
    ]);
  });
});
