import * as THREE from 'three';

// Free the GPU memory of an object and everything below it.
export function disposeNode(node: THREE.Object3D) {
  if (node instanceof THREE.InstancedMesh) node.dispose();
  if (node instanceof THREE.Mesh || node instanceof THREE.Points) {
    node.geometry.dispose();
    for (const material of [node.material].flat()) {
      // satellite textures are by far the largest GPU allocation
      if (material.map) material.map.dispose();
      material.dispose();
    }
  }
  node.children.forEach(disposeNode);
}
