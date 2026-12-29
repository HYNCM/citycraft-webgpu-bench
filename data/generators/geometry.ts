import type { Aabb3D, MeshData } from '../schemas/types.js';

export const BUILDING_ARCHETYPE_COUNT = 24;
export const TREE_SPECIES_COUNT = 4;
export const TREE_LOD_COUNT = 3;

/**
 * Compute tight axis-aligned bounding box for a flat XYZ position array.
 */
export function computeBounds(positions: Float32Array): Aabb3D {
  if (positions.length < 3) {
    return { min: [0, 0, 0], max: [0, 0, 0] };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

/**
 * Mutable indexed mesh builder used to assemble procedural archetypes cleanly.
 */
export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  addVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
  ): number {
    const idx = this.positions.length / 3;
    this.positions.push(px, py, pz);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    return idx;
  }

  addTriangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /**
   * Append an axis-aligned box centered at (cx, cy, cz) with given dimensions.
   * UV coordinates can be overridden to encode semantic metadata (e.g. limb ID).
   */
  addBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    uvOverride?: [number, number],
  ): void {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;

    const faces: Array<{
      n: [number, number, number];
      corners: Array<[number, number, number, number, number]>;
    }> = [
      // +Z front
      {
        n: [0, 0, 1],
        corners: [
          [cx - hx, cy - hy, cz + hz, 0, 0],
          [cx + hx, cy - hy, cz + hz, 1, 0],
          [cx + hx, cy + hy, cz + hz, 1, 1],
          [cx - hx, cy + hy, cz + hz, 0, 1],
        ],
      },
      // -Z back
      {
        n: [0, 0, -1],
        corners: [
          [cx + hx, cy - hy, cz - hz, 0, 0],
          [cx - hx, cy - hy, cz - hz, 1, 0],
          [cx - hx, cy + hy, cz - hz, 1, 1],
          [cx + hx, cy + hy, cz - hz, 0, 1],
        ],
      },
      // +X right
      {
        n: [1, 0, 0],
        corners: [
          [cx + hx, cy - hy, cz + hz, 0, 0],
          [cx + hx, cy - hy, cz - hz, 1, 0],
          [cx + hx, cy + hy, cz - hz, 1, 1],
          [cx + hx, cy + hy, cz + hz, 0, 1],
        ],
      },
      // -X left
      {
        n: [-1, 0, 0],
        corners: [
          [cx - hx, cy - hy, cz - hz, 0, 0],
          [cx - hx, cy - hy, cz + hz, 1, 0],
          [cx - hx, cy + hy, cz + hz, 1, 1],
          [cx - hx, cy + hy, cz - hz, 0, 1],
        ],
      },
      // +Y top
      {
        n: [0, 1, 0],
        corners: [
          [cx - hx, cy + hy, cz + hz, 0, 0],
          [cx + hx, cy + hy, cz + hz, 1, 0],
          [cx + hx, cy + hy, cz - hz, 1, 1],
          [cx - hx, cy + hy, cz - hz, 0, 1],
        ],
      },
      // -Y bottom
      {
        n: [0, -1, 0],
        corners: [
          [cx - hx, cy - hy, cz - hz, 0, 0],
          [cx + hx, cy - hy, cz - hz, 1, 0],
          [cx + hx, cy - hy, cz + hz, 1, 1],
          [cx - hx, cy - hy, cz + hz, 0, 1],
        ],
      },
    ];

    for (const face of faces) {
      const base = this.vertexCount;
      const [nx, ny, nz] = face.n;
      for (const [px, py, pz, u, v] of face.corners) {
        this.addVertex(
          px,
          py,
          pz,
          nx,
          ny,
          nz,
          uvOverride ? uvOverride[0] : u,
          uvOverride ? uvOverride[1] : v,
        );
      }
      this.addTriangle(base, base + 1, base + 2);
      this.addTriangle(base, base + 2, base + 3);
    }
  }

  /**
   * Append a pitched gable roof resting at baseY with ridge along Z.
   */
  addGableRoof(
    cx: number,
    baseY: number,
    cz: number,
    width: number,
    height: number,
    depth: number,
  ): void {
    const hw = width * 0.5;
    const hd = depth * 0.5;
    const topY = baseY + height;

    // Slope normals
    const len = Math.hypot(height, hw);
    const nx = height / len;
    const ny = hw / len;

    // Right slope (+X)
    const r0 = this.addVertex(cx + hw, baseY, cz + hd, nx, ny, 0, 0, 0);
    const r1 = this.addVertex(cx + hw, baseY, cz - hd, nx, ny, 0, 1, 0);
    const r2 = this.addVertex(cx, topY, cz - hd, nx, ny, 0, 1, 1);
    const r3 = this.addVertex(cx, topY, cz + hd, nx, ny, 0, 0, 1);
    this.addTriangle(r0, r1, r2);
    this.addTriangle(r0, r2, r3);

    // Left slope (-X)
    const l0 = this.addVertex(cx - hw, baseY, cz - hd, -nx, ny, 0, 0, 0);
    const l1 = this.addVertex(cx - hw, baseY, cz + hd, -nx, ny, 0, 1, 0);
    const l2 = this.addVertex(cx, topY, cz + hd, -nx, ny, 0, 1, 1);
    const l3 = this.addVertex(cx, topY, cz - hd, -nx, ny, 0, 0, 1);
    this.addTriangle(l0, l1, l2);
    this.addTriangle(l0, l2, l3);

    // Front gable (+Z)
    const f0 = this.addVertex(cx - hw, baseY, cz + hd, 0, 0, 1, 0, 0);
    const f1 = this.addVertex(cx + hw, baseY, cz + hd, 0, 0, 1, 1, 0);
    const f2 = this.addVertex(cx, topY, cz + hd, 0, 0, 1, 0.5, 1);
    this.addTriangle(f0, f1, f2);

    // Back gable (-Z)
    const b0 = this.addVertex(cx + hw, baseY, cz - hd, 0, 0, -1, 0, 0);
    const b1 = this.addVertex(cx - hw, baseY, cz - hd, 0, 0, -1, 1, 0);
    const b2 = this.addVertex(cx, topY, cz - hd, 0, 0, -1, 0.5, 1);
    this.addTriangle(b0, b1, b2);
  }

  /**
   * Append a vertical frustum/cone/cylinder with `segments` radial sides.
   */
  addConeOrCylinder(
    cx: number,
    baseY: number,
    cz: number,
    bottomRadius: number,
    topRadius: number,
    height: number,
    segments: number,
  ): void {
    const topY = baseY + height;
    const dr = bottomRadius - topRadius;
    const slopeLen = Math.hypot(dr, height) || 1;
    const ny = dr / slopeLen;
    const nr = height / slopeLen;

    const ringStart = this.vertexCount;
    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const angle = u * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      this.addVertex(
        cx + cos * bottomRadius,
        baseY,
        cz + sin * bottomRadius,
        cos * nr,
        ny,
        sin * nr,
        u,
        0,
      );
      this.addVertex(
        cx + cos * topRadius,
        topY,
        cz + sin * topRadius,
        cos * nr,
        ny,
        sin * nr,
        u,
        1,
      );
    }

    for (let i = 0; i < segments; i++) {
      const b0 = ringStart + i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      this.addTriangle(b0, t0, b1);
      this.addTriangle(b1, t0, t1);
    }

    // Bottom cap
    const botCenter = this.addVertex(cx, baseY, cz, 0, -1, 0, 0.5, 0.5);
    for (let i = 0; i < segments; i++) {
      const angle0 = (i / segments) * Math.PI * 2;
      const angle1 = ((i + 1) / segments) * Math.PI * 2;
      const v0 = this.addVertex(
        cx + Math.cos(angle0) * bottomRadius,
        baseY,
        cz + Math.sin(angle0) * bottomRadius,
        0,
        -1,
        0,
        0,
        0,
      );
      const v1 = this.addVertex(
        cx + Math.cos(angle1) * bottomRadius,
        baseY,
        cz + Math.sin(angle1) * bottomRadius,
        0,
        -1,
        0,
        1,
        0,
      );
      this.addTriangle(botCenter, v0, v1);
    }

    // Top cap if topRadius > 0
    if (topRadius > 1e-4) {
      const topCenter = this.addVertex(cx, topY, cz, 0, 1, 0, 0.5, 0.5);
      for (let i = 0; i < segments; i++) {
        const angle0 = (i / segments) * Math.PI * 2;
        const angle1 = ((i + 1) / segments) * Math.PI * 2;
        const v0 = this.addVertex(
          cx + Math.cos(angle0) * topRadius,
          topY,
          cz + Math.sin(angle0) * topRadius,
          0,
          1,
          0,
          0,
          1,
        );
        const v1 = this.addVertex(
          cx + Math.cos(angle1) * topRadius,
          topY,
          cz + Math.sin(angle1) * topRadius,
          0,
          1,
          0,
          1,
          1,
        );
        this.addTriangle(topCenter, v1, v0);
      }
    }
  }

  /**
   * Append a vertical double-sided quad centered at (cx, baseY + height/2, cz) rotated by rotY.
   */
  addCrossQuadPlane(
    cx: number,
    baseY: number,
    cz: number,
    width: number,
    height: number,
    rotY: number,
  ): void {
    const hw = width * 0.5;
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    const nx = -sin;
    const nz = cos;

    const base = this.vertexCount;
    this.addVertex(cx - hw * cos, baseY, cz - hw * sin, nx, 0, nz, 0, 0);
    this.addVertex(cx + hw * cos, baseY, cz + hw * sin, nx, 0, nz, 1, 0);
    this.addVertex(cx + hw * cos, baseY + height, cz + hw * sin, nx, 0, nz, 1, 1);
    this.addVertex(cx - hw * cos, baseY + height, cz - hw * sin, nx, 0, nz, 0, 1);

    this.addTriangle(base, base + 1, base + 2);
    this.addTriangle(base, base + 2, base + 3);
  }

  build(): MeshData {
    const positions = new Float32Array(this.positions);
    const normals = new Float32Array(this.normals);
    const uvs = new Float32Array(this.uvs);
    const vertexCount = positions.length / 3;
    const indices =
      vertexCount > 65535 ? new Uint32Array(this.indices) : new Uint16Array(this.indices);
    const indexCount = indices.length;
    return {
      positions,
      normals,
      uvs,
      indices,
      bounds: computeBounds(positions),
      vertexCount,
      indexCount,
      triangleCount: Math.floor(indexCount / 3),
    };
  }
}

/**
 * Simplified far-LOD box mesh (unit footprint 1x1x1 resting on y=0).
 */
export function createBuildingFarLodMesh(): MeshData {
  const b = new MeshBuilder();
  b.addBox(0, 0.5, 0, 1, 1, 1);
  return b.build();
}

/**
 * Generate one of 24 distinct procedural building archetypes (resting on y=0).
 */
export function createBuildingArchetype(archetypeIndex: number): MeshData {
  const idx = ((archetypeIndex % BUILDING_ARCHETYPE_COUNT) + BUILDING_ARCHETYPE_COUNT) % BUILDING_ARCHETYPE_COUNT;
  const b = new MeshBuilder();

  if (idx < 5) {
    // 0..4: High-rise office towers with rooftop mechanical penthouse
    const w = 1.0 + (idx % 3) * 0.12;
    const d = 1.0 + ((idx + 1) % 3) * 0.12;
    const h = 2.6 + idx * 0.45;
    b.addBox(0, h * 0.5, 0, w, h, d);
    b.addBox(0, h + 0.15, 0, w * 0.55, 0.3, d * 0.55);
  } else if (idx < 10) {
    // 5..9: Stepped skyscrapers (2-4 tapering tiers)
    const tiers = 2 + (idx % 3);
    let curY = 0;
    let w = 1.25;
    let d = 1.25;
    const baseTierH = 1.1 + (idx - 5) * 0.15;
    for (let t = 0; t < tiers; t++) {
      const th = baseTierH * (1 - t * 0.12);
      b.addBox(0, curY + th * 0.5, 0, w, th, d);
      curY += th;
      w *= 0.74;
      d *= 0.74;
    }
    // Spire on even indices
    if (idx % 2 === 0) {
      b.addBox(0, curY + 0.35, 0, 0.1, 0.7, 0.1);
    }
  } else if (idx < 15) {
    // 10..14: Pitched-roof residential houses & townhouses
    const v = idx - 10;
    const w = 0.9 + (v % 3) * 0.15;
    const d = 0.85 + ((v + 1) % 2) * 0.25;
    const wallH = 0.65 + (v % 2) * 0.25;
    const roofH = 0.35 + (v % 3) * 0.08;
    b.addBox(0, wallH * 0.5, 0, w, wallH, d);
    b.addGableRoof(0, wallH, 0, w * 1.06, roofH, d * 1.04);
  } else if (idx < 20) {
    // 15..19: L-shaped commercial / mixed-use blocks
    const v = idx - 15;
    const mainH = 1.0 + v * 0.22;
    const wingH = mainH * 0.68;
    b.addBox(-0.2, mainH * 0.5, 0, 0.65, mainH, 1.2);
    b.addBox(0.25, wingH * 0.5, 0.3, 0.75, wingH, 0.6);
  } else {
    // 20..23: Industrial warehouses & factories
    const v = idx - 20;
    const w = 1.5 + v * 0.12;
    const d = 1.1 + (v % 2) * 0.25;
    const h = 0.55 + (v % 2) * 0.15;
    b.addBox(0, h * 0.5, 0, w, h, d);
    b.addGableRoof(0, h, 0, w, 0.22, d);
    // Smokestack / vent
    b.addBox(w * 0.3, h + 0.25, -d * 0.25, 0.16, 0.5, 0.16);
  }

  return b.build();
}

export function createBuildingArchetypes(): MeshData[] {
  const result: MeshData[] = [];
  for (let i = 0; i < BUILDING_ARCHETYPE_COUNT; i++) {
    result.push(createBuildingArchetype(i));
  }
  return result;
}

/**
 * Generates a high-detail LOD0 building mesh (~550 triangles) with stepped podium,
 * lobby canopy, corner pilasters, vertical facade mullion fins, horizontal spandrel bands,
 * upper setback tier, rooftop parapet, mechanical penthouse, HVAC units, water tank, and twin spires.
 */
export function createHighPolyBuildingLod0Mesh(variant = 0): MeshData {
  const b = new MeshBuilder();
  const vOffset = (variant % 3) * 0.08;
  const podiumW = 1.24 + vOffset;
  const podiumD = 1.24 + vOffset;
  const podiumH = 0.42;

  // Stepped podium + lobby canopy + 4 corner columns
  b.addBox(0, podiumH * 0.5, 0, podiumW, podiumH, podiumD);
  b.addBox(0, 0.24, podiumD * 0.5 + 0.08, podiumW * 0.46, 0.06, 0.16);
  const colOffX = podiumW * 0.45;
  const colOffZ = podiumD * 0.45;
  b.addBox(-colOffX, podiumH * 0.5, colOffZ, 0.1, podiumH, 0.1);
  b.addBox(colOffX, podiumH * 0.5, colOffZ, 0.1, podiumH, 0.1);
  b.addBox(-colOffX, podiumH * 0.5, -colOffZ, 0.1, podiumH, 0.1);
  b.addBox(colOffX, podiumH * 0.5, -colOffZ, 0.1, podiumH, 0.1);

  // Main tower core
  const towerW = 1.0 + vOffset * 0.6;
  const towerD = 1.0 + vOffset * 0.6;
  const towerH = 2.2 + (variant % 4) * 0.22;
  const towerBaseY = podiumH;
  const towerCenterY = towerBaseY + towerH * 0.5;
  b.addBox(0, towerCenterY, 0, towerW, towerH, towerD);

  // 4 corner pilasters
  const pOffX = towerW * 0.5;
  const pOffZ = towerD * 0.5;
  b.addBox(-pOffX, towerCenterY, pOffZ, 0.09, towerH, 0.09);
  b.addBox(pOffX, towerCenterY, pOffZ, 0.09, towerH, 0.09);
  b.addBox(-pOffX, towerCenterY, -pOffZ, 0.09, towerH, 0.09);
  b.addBox(pOffX, towerCenterY, -pOffZ, 0.09, towerH, 0.09);

  // 4 vertical facade mullion fins per side (16 boxes)
  const finOffsets = [-0.3, -0.1, 0.1, 0.3];
  for (let i = 0; i < finOffsets.length; i++) {
    const f = finOffsets[i]!;
    b.addBox(f * towerW, towerCenterY, pOffZ + 0.018, 0.036, towerH * 0.96, 0.036);
    b.addBox(f * towerW, towerCenterY, -pOffZ - 0.018, 0.036, towerH * 0.96, 0.036);
    b.addBox(pOffX + 0.018, towerCenterY, f * towerD, 0.036, towerH * 0.96, 0.036);
    b.addBox(-pOffX - 0.018, towerCenterY, f * towerD, 0.036, towerH * 0.96, 0.036);
  }

  // 5 horizontal floor-slab spandrel bands
  for (let s = 1; s <= 5; s++) {
    const sy = towerBaseY + (towerH * s) / 6;
    b.addBox(0, sy, 0, towerW + 0.05, 0.05, towerD + 0.05);
  }

  // Upper setback tier
  const setbackBaseY = towerBaseY + towerH;
  const setbackW = towerW * 0.78;
  const setbackD = towerD * 0.78;
  const setbackH = 0.65;
  b.addBox(0, setbackBaseY + setbackH * 0.5, 0, setbackW, setbackH, setbackD);

  // 4 rooftop parapet walls
  const roofY = setbackBaseY + setbackH;
  const paraH = 0.09;
  b.addBox(0, roofY + paraH * 0.5, setbackD * 0.48, setbackW, paraH, 0.05);
  b.addBox(0, roofY + paraH * 0.5, -setbackD * 0.48, setbackW, paraH, 0.05);
  b.addBox(setbackW * 0.48, roofY + paraH * 0.5, 0, 0.05, paraH, setbackD);
  b.addBox(-setbackW * 0.48, roofY + paraH * 0.5, 0, 0.05, paraH, setbackD);

  // Mechanical penthouse + 2 HVAC units + cylindrical water tank + twin antenna spires
  const pentH = 0.28;
  b.addBox(-0.08, roofY + pentH * 0.5, 0, setbackW * 0.46, pentH, setbackD * 0.46);
  b.addBox(0.18, roofY + 0.09, -0.14, 0.16, 0.18, 0.14);
  b.addBox(0.18, roofY + 0.08, 0.14, 0.14, 0.16, 0.14);
  b.addConeOrCylinder(-0.22, roofY, 0.2, 0.1, 0.1, 0.22, 12);
  b.addBox(-0.14, roofY + pentH + 0.24, -0.06, 0.025, 0.48, 0.025);
  b.addBox(-0.02, roofY + pentH + 0.18, 0.06, 0.02, 0.36, 0.02);

  return b.build();
}

/**
 * Generates [LOD0, LOD1, LOD2] meshes for realistic-game building rendering.
 */
export function createHighPolyBuildingLodMeshes(): [MeshData, MeshData, MeshData] {
  const lod0 = createHighPolyBuildingLod0Mesh(0);

  // LOD1: medium-detail stepped tower (~84 tris)
  const b1 = new MeshBuilder();
  b1.addBox(0, 0.21, 0, 1.24, 0.42, 1.24);
  b1.addBox(0, 1.52, 0, 1.0, 2.2, 1.0);
  b1.addBox(0, 1.15, 0, 1.06, 0.06, 1.06);
  b1.addBox(0, 1.9, 0, 1.06, 0.06, 1.06);
  b1.addBox(0, 2.94, 0, 0.78, 0.65, 0.78);
  b1.addBox(0, 3.4, 0, 0.38, 0.28, 0.38);
  b1.addBox(0, 3.74, 0, 0.03, 0.4, 0.03);
  const lod1 = b1.build();

  // LOD2: simplified tower + penthouse (24 tris)
  const b2 = new MeshBuilder();
  b2.addBox(0, 1.6, 0, 1.05, 3.2, 1.05);
  b2.addBox(0, 3.35, 0, 0.45, 0.3, 0.45);
  const lod2 = b2.build();

  return [lod0, lod1, lod2];
}

/**
 * Generates [LOD0, LOD1, LOD2] high-detail tree meshes for realistic-game tier.
 */
export function createHighPolyTreeLodMeshes(): [MeshData, MeshData, MeshData] {
  // LOD0: 12-segment trunk + 3 stacked 12-segment canopy tiers + side bough (~220+ tris)
  const b0 = new MeshBuilder();
  b0.addConeOrCylinder(0, 0, 0, 0.22, 0.14, 1.65, 12);
  b0.addConeOrCylinder(0, 1.35, 0, 1.35, 1.05, 1.05, 12);
  b0.addConeOrCylinder(0, 2.2, 0, 1.15, 0.65, 1.0, 12);
  b0.addConeOrCylinder(0, 3.0, 0, 0.75, 0.12, 0.9, 12);
  b0.addConeOrCylinder(0.45, 1.6, 0.25, 0.7, 0.2, 0.75, 10);
  const lod0 = b0.build();

  // LOD1: 7-segment 2-tier tree
  const b1 = new MeshBuilder();
  b1.addConeOrCylinder(0, 0, 0, 0.2, 0.12, 1.5, 7);
  b1.addConeOrCylinder(0, 1.3, 0, 1.25, 0.7, 1.3, 7);
  b1.addConeOrCylinder(0, 2.4, 0, 0.85, 0.1, 1.1, 7);
  const lod1 = b1.build();

  // LOD2: cross-quad billboard (4 tris)
  const b2 = new MeshBuilder();
  b2.addCrossQuadPlane(0, 0, 0, 2.6, 4.2, 0);
  b2.addCrossQuadPlane(0, 0, 0, 2.6, 4.2, Math.PI * 0.5);
  const lod2 = b2.build();

  return [lod0, lod1, lod2];
}

/**
 * Generate a procedural tree mesh for a given species (0..3) and LOD (0=near, 1=mid, 2=far).
 */
export function createTreeMesh(speciesIndex: number, lod: 0 | 1 | 2): MeshData {
  const species = ((speciesIndex % TREE_SPECIES_COUNT) + TREE_SPECIES_COUNT) % TREE_SPECIES_COUNT;
  const b = new MeshBuilder();

  if (lod === 2) {
    // Far LOD: cross-quad billboard with UVs for alpha-cutout
    const h = species === 2 ? 1.3 : species === 3 ? 1.2 : 1.0;
    const w = species === 2 ? 0.65 : 0.9;
    b.addCrossQuadPlane(0, 0, 0, w, h, 0);
    b.addCrossQuadPlane(0, 0, 0, w, h, Math.PI * 0.5);
    return b.build();
  }

  const segs = lod === 0 ? 7 : 5;

  if (species === 0) {
    // Oak / Broadleaf: trunk + multi-tier broad canopy
    b.addConeOrCylinder(0, 0, 0, 0.08, 0.05, 0.42, segs);
    b.addConeOrCylinder(0, 0.35, 0, 0.42, 0.32, 0.28, segs);
    b.addConeOrCylinder(0, 0.58, 0, 0.34, 0.12, 0.26, segs);
    if (lod === 0) {
      b.addConeOrCylinder(0.14, 0.42, 0.08, 0.22, 0.06, 0.22, segs);
    }
  } else if (species === 1) {
    // Pine / Conifer: stacked tapered cones
    b.addConeOrCylinder(0, 0, 0, 0.07, 0.04, 0.28, segs);
    b.addConeOrCylinder(0, 0.22, 0, 0.38, 0.08, 0.42, segs);
    b.addConeOrCylinder(0, 0.48, 0, 0.28, 0.02, 0.42, segs);
    if (lod === 0) {
      b.addConeOrCylinder(0, 0.72, 0, 0.18, 0.005, 0.35, segs);
    }
  } else if (species === 2) {
    // Birch / Tall slender
    b.addConeOrCylinder(0, 0, 0, 0.055, 0.035, 0.55, segs);
    b.addConeOrCylinder(0, 0.46, 0, 0.24, 0.18, 0.42, segs);
    b.addConeOrCylinder(0, 0.82, 0, 0.19, 0.04, 0.35, segs);
  } else {
    // Palm / Ornamental park tree
    b.addConeOrCylinder(0, 0, 0, 0.06, 0.04, 0.85, segs);
    b.addConeOrCylinder(0, 0.8, 0, 0.08, 0.44, 0.16, segs);
    if (lod === 0) {
      b.addConeOrCylinder(0, 0.94, 0, 0.42, 0.06, 0.14, segs);
    }
  }

  return b.build();
}

export function createTreeSpeciesLods(): MeshData[][] {
  const result: MeshData[][] = [];
  for (let s = 0; s < TREE_SPECIES_COUNT; s++) {
    result.push([createTreeMesh(s, 0), createTreeMesh(s, 1), createTreeMesh(s, 2)]);
  }
  return result;
}

/**
 * Low-poly vehicle mesh centered at origin, resting on y=0, facing +Z.
 */
export function createVehicleMesh(): MeshData {
  const b = new MeshBuilder();
  // Lower chassis
  b.addBox(0, 0.35, 0, 1.85, 0.52, 4.2);
  // Upper cabin
  b.addBox(0, 0.82, -0.2, 1.52, 0.48, 2.1);
  return b.build();
}

/**
 * Low-poly pedestrian mesh with limb/height info encoded in UV:
 * - u: 0.0 = torso/head, 0.25 = left leg, 0.5 = right leg, 0.75 = left arm, 1.0 = right arm
 * - v: normalized height [0, 1]
 */
export function createPedestrianMesh(): MeshData {
  const b = new MeshBuilder();
  // Left leg
  b.addBox(-0.11, 0.4, 0, 0.14, 0.8, 0.16, [0.25, 0.25]);
  // Right leg
  b.addBox(0.11, 0.4, 0, 0.14, 0.8, 0.16, [0.5, 0.25]);
  // Torso
  b.addBox(0, 1.08, 0, 0.38, 0.56, 0.22, [0.0, 0.65]);
  // Left arm
  b.addBox(-0.26, 1.06, 0, 0.11, 0.5, 0.12, [0.75, 0.6]);
  // Right arm
  b.addBox(0.26, 1.06, 0, 0.11, 0.5, 0.12, [1.0, 0.6]);
  // Head
  b.addBox(0, 1.52, 0, 0.22, 0.24, 0.22, [0.0, 0.95]);
  return b.build();
}

/**
 * Single centered vertical quad [-0.5, 0.5] x [0, 1] for billboard rendering.
 */
export function createBillboardQuadMesh(): MeshData {
  const b = new MeshBuilder();
  b.addCrossQuadPlane(0, 0, 0, 1, 1, 0);
  return b.build();
}

/**
 * Minimal unit triangle for Scenario 00/01 baseline.
 */
export function createUnitTriangleMesh(): MeshData {
  const positions = new Float32Array([
    0.0, 0.5, 0.0,
    -0.5, -0.5, 0.0,
    0.5, -0.5, 0.0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0.5, 1.0,
    0.0, 0.0,
    1.0, 0.0,
  ]);
  const indices = new Uint16Array([0, 1, 2]);
  return {
    positions,
    normals,
    uvs,
    indices,
    bounds: computeBounds(positions),
    vertexCount: 3,
    indexCount: 3,
    triangleCount: 1,
  };
}
