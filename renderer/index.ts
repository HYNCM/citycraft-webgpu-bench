export {
  Camera,
  CameraTrajectory,
  INTEGRATED_CITY_LOOP_DURATION_SEC,
  INTEGRATED_CITY_SEGMENTS,
  OrbitCameraController,
  computeLookAtMatrix,
  computeOrthoZeroToOne,
  computePerspectiveZeroToOne,
  createCameraPose,
  multiplyMat4,
} from './camera/camera.js';
export type {
  CameraOptions,
  CameraPose,
  CameraTrajectoryOptions,
  IntegratedCitySegmentName,
  OrbitControlOptions,
  Scenario07Route,
  TrajectoryMode,
} from './camera/camera.js';

export {
  STANDARD_VERTEX_LAYOUT,
  createBoxMeshData,
  createBuildingFacadeTextures,
  createDefaultWhiteTexture,
  createFoliageLeafTexture,
  createProceduralTextureSet,
  createQuadMeshData,
  createRegisteredBuffer,
  createRoadTexture,
  resolveProceduralAtlasSizes,
  uploadMeshData,
} from './common/procedural-textures.js';
export type {
  BatchStrategy,
  GpuMeshBuffers,
  LodTier,
  ProceduralAtlasSizes,
  ProceduralTextureOptions,
  ProceduralTextureSet,
  RendererContext,
} from './common/procedural-textures.js';

export {
  ShadowMapSystem,
  createFallbackShadowResources,
} from './common/shadow-map.js';
export type {
  FallbackShadowResources,
  ShadowMapOptions,
  ShadowRenderMeshOptions,
} from './common/shadow-map.js';

export { BuildingRenderer } from './buildings/building-renderer.js';
export type { BuildingRenderOptions } from './buildings/building-renderer.js';

export { VegetationRenderer } from './vegetation/vegetation-renderer.js';
export type { VegetationRenderOptions } from './vegetation/vegetation-renderer.js';

export { RoadRenderer } from './roads/road-renderer.js';
export type { RoadRenderOptions } from './roads/road-renderer.js';

export { VehicleRenderer } from './vehicles/vehicle-renderer.js';
export type { VehicleRenderOptions } from './vehicles/vehicle-renderer.js';

export { PedestrianRenderer } from './pedestrians/pedestrian-renderer.js';
export type { PedestrianRenderOptions } from './pedestrians/pedestrian-renderer.js';

export { TerrainRenderer } from './terrain/terrain-renderer.js';
export type { TerrainRenderOptions } from './terrain/terrain-renderer.js';

export { ChunkManager } from './chunk/chunk-manager.js';
export type {
  ChunkGpuResidency,
  ChunkManagerOptions,
  ChunkManagerStats,
} from './chunk/chunk-manager.js';

export { default as triangleWgsl } from './shaders/triangle.wgsl?raw';
export { default as basicInstancedWgsl } from './shaders/basic-instanced.wgsl?raw';
export { default as buildingPbrWgsl } from './shaders/building-pbr.wgsl?raw';
export { default as vegetationCutoutWgsl } from './shaders/vegetation-cutout.wgsl?raw';
export { default as roadWgsl } from './shaders/road.wgsl?raw';
export { default as vehicleWgsl } from './shaders/vehicle.wgsl?raw';
export { default as pedestrianCrowdWgsl } from './shaders/pedestrian-crowd.wgsl?raw';
export { default as terrainWgsl } from './shaders/terrain.wgsl?raw';
export { default as shadowDepthWgsl } from './shaders/shadow-depth.wgsl?raw';
