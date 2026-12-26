// Free the GPU memory of an object and everything below it.
export function disposeNode(node) {
  if (node.isInstancedMesh) node.dispose();
  if (node.geometry) node.geometry.dispose();
  for (const material of [node.material].flat().filter(Boolean)) {
    // satellite textures are by far the largest GPU allocation
    if (material.map) material.map.dispose();
    material.dispose();
  }
  if (node.children) {
    node.children.forEach(disposeNode);
  }
}
