import {
  VEHICLE_FLOATS,
  type RoadNetworkData,
  type VehicleStore,
} from '../data/schemas/types.js';
import { generateVehicles, stepVehicleStore } from '../data/generators/agents.js';

export type SimulationWorkerRequest =
  | {
      type: 'init';
      seed: number;
      vehicleCount: number;
      roadNetwork: RoadNetworkData;
    }
  | {
      type: 'step';
      dtSeconds: number;
      recycledBuffer?: ArrayBuffer;
    }
  | {
      type: 'dispose';
    };

export type SimulationWorkerResponse =
  | {
      type: 'initialized';
      count: number;
    }
  | {
      type: 'stepped';
      count: number;
      stepMs: number;
      packed: Float32Array;
    };

let store: VehicleStore | null = null;
let network: RoadNetworkData | null = null;
let spareBuffer: ArrayBuffer | null = null;

self.onmessage = (event: MessageEvent<SimulationWorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'init') {
    network = msg.roadNetwork;
    store = generateVehicles(msg.seed, msg.vehicleCount, network);
    spareBuffer = new ArrayBuffer(store.count * VEHICLE_FLOATS * 4);
    const resp: SimulationWorkerResponse = {
      type: 'initialized',
      count: store.count,
    };
    self.postMessage(resp);
    return;
  }

  if (msg.type === 'step') {
    if (!store || !network) return;
    if (msg.recycledBuffer) {
      spareBuffer = msg.recycledBuffer;
    }

    const t0 = performance.now();
    stepVehicleStore(store, network, msg.dtSeconds);
    const stepMs = performance.now() - t0;

    const neededBytes = store.count * VEHICLE_FLOATS * 4;
    const outBuf =
      spareBuffer && spareBuffer.byteLength >= neededBytes
        ? spareBuffer
        : new ArrayBuffer(neededBytes);
    spareBuffer = null;

    const outView = new Float32Array(outBuf, 0, store.count * VEHICLE_FLOATS);
    outView.set(store.packed.subarray(0, store.count * VEHICLE_FLOATS));

    const resp: SimulationWorkerResponse = {
      type: 'stepped',
      count: store.count,
      stepMs,
      packed: outView,
    };
    self.postMessage(resp, { transfer: [outBuf] });
    return;
  }

  if (msg.type === 'dispose') {
    store = null;
    network = null;
    spareBuffer = null;
  }
};
