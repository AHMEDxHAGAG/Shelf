import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

export function roomLoader() {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}
