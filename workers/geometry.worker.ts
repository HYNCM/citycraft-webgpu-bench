import type {
  ChunkMetadata,
  MeshData,
  RoadNetworkData,
} from '../data/schemas/types.js';
import { rebuildDirtyChunkRoadMesh } from '../data/generators/roads.js';

export interface GeometryWorkerRequest {
  type: 'rebuild-chunk';
  network: RoadNetworkData;
  chunk: ChunkMetadata;
}

export interface GeometryWorkerResponse {
  type: 'chunk-rebuilt';
  chunkId: number;
  mesh: MeshData;
  rebuildMs: number;
}

self.onmessage = (event: MessageEvent<GeometryWorkerRequest>) => {
  const msg = event.data;
  if (msg.type !== 'rebuild-chunk') return;

  const t0 = performance.now();
  const mesh = rebuildDirtyChunkRoadMesh(msg.network, msg.chunk);
  const rebuildMs = performance.now() - t0;

  const resp: GeometryWorkerResponse = {
    type: 'chunk-rebuilt',
    chunkId: msg.chunk.id,
    mesh,
    rebuildMs,
  };

  self.postMessage(resp, {
    transfer: [
      mesh.positions.buffer,
      mesh.normals.buffer,
      mesh.uvs.buffer,
      mesh.indices.buffer,
    ],
  });
};
